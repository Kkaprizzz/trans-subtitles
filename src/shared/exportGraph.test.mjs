import assert from 'node:assert/strict'
import { buildAudioExport, buildExport, filterPath } from './exportGraph.ts'
import { addMedia, addSubtitles, applyRecognized, insertMedia, moveItem, newProject, setTrack, videoTracks } from './project.ts'

const V = (path, duration, extra = {}) => ({ path, name: path, duration, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false, ...extra })
const MUSIC = { path: '/m.mp3', name: 'm', duration: 30, hasVideo: false, hasAudio: true, needsPreview: false }
const argsOf = (cmd) => cmd.args
// все графы команды (видео и звук идут отдельными -filter_complex)
const graphOf = (cmd) => cmd.args.filter((a, i) => cmd.args[i - 1] === '-filter_complex').join(';')
const inputsOf = (cmd) => cmd.args.flatMap((x, i) => (x === '-i' ? [cmd.args[i + 1]] : []))

let p = newProject('E')
p = addMedia(p, V('/a.mp4', 10)).p
p = addMedia(p, V('/b.mp4', 4, { hasAudio: false })).p
p = addMedia(p, MUSIC).p
const [ma, mb, mm] = p.media.map((m) => m.id)
const [topT, lowT] = videoTracks(p).map((t) => t.id)
const ia = insertMedia(p, ma, 0)
p = ia.p
const ib = insertMedia(p, mb, 5) // внахлёст с a → верхняя дорожка
p = ib.p
p = insertMedia(p, mm, 2).p
assert.equal(ib.p.items.find((i) => i.id === ib.id).trackId, topT)

const opts = { W: 1081, H: 1920, fps: 30, format: 'h264', quality: 'medium', subLayers: [] }
let cmd = buildExport(p, opts, '/out.mp4')
let g = graphOf(cmd)
assert.equal(cmd.total, 32, 'длина = самая длинная дорожка (музыка 2..32)')
assert.match(g, /^color=c=black:s=1080x1920:r=30:d=32\.000/, 'чёрный холст чётного размера')
assert.equal(inputsOf(cmd).length, 4, 'по входу на кусок и отдельный вход под звук куска с картинкой (a)')
// видео- и звук-граф не читают один и тот же вход: иначе ffmpeg ждёт сам себя и зависает
{
  const [vg, ag] = argsOf(cmd).filter((x, i, a) => a[i - 1] === '-filter_complex')
  const nums = (g, kind) => new Set([...g.matchAll(new RegExp(`\\[(\\d+):${kind}\\]`, 'g'))].map((m) => m[1]))
  for (const n of nums(ag, 'a')) assert.ok(!nums(vg, 'v').has(n), `вход ${n} не должен быть общим`)
  assert.equal(argsOf(cmd).filter((x) => x === '-vn').length, 1, 'у звукового входа картинка не декодируется')
  // метки времени после смешивания пересчитываются с нуля: иначе при первом входе с задержкой пропадало начало звука
  assert.match(ag, /amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0\.98[^,]*,asetpts=N\/SR\/TB,apad,atrim=0:32\.000/)
}
assert.equal(argsOf(cmd).at(-1), '/out.mp4')
// слои: нижний (a) кладётся раньше верхнего (b), b включён только с 5 до 9
assert.ok(g.indexOf('[base][v') < g.indexOf("enable='between(t,5.000,9.000)'"), 'верхний слой позже нижнего')
const ov = [...g.matchAll(/overlay=x=\(W-w\)\/2[^;]*enable='between\(t,([\d.]+),/g)].map((m) => m[1])
assert.deepEqual(ov, ['0.000', '5.000'], 'сначала нижняя дорожка, потом верхняя')
assert.match(g, /adelay=2000:all=1/, 'звук музыки с задержкой 2 с')
assert.match(g, /amix=inputs=2:normalize=0/, 'у b звука нет — свёрнуты звук a и музыка')
assert.ok(argsOf(cmd).includes('libx264') && argsOf(cmd).includes('aac'))

// скрытая дорожка: картинки нет, звук есть; заглушённая: звука нет
const hidTop = setTrack(p, topT, { hidden: true })
cmd = buildExport(hidTop, opts, '/o.mp4')
g = graphOf(cmd)
assert.equal((g.match(/overlay=x=\(W-w\)\/2/g) ?? []).length, 1, 'скрытый слой не рисуется')
assert.equal(inputsOf(cmd).length, 3, 'вход для b (без звука и скрыт) не нужен: картинка a, звук a, музыка')
const mutedLow = setTrack(p, lowT, { muted: true })
cmd = buildExport(mutedLow, opts, '/o.mp4')
assert.match(graphOf(cmd), /amix=inputs=1/, 'заглушена дорожка a — остался только звук музыки')
const both = setTrack(setTrack(p, topT, { hidden: true, muted: true }), lowT, { hidden: true })
assert.doesNotThrow(() => buildExport(both, opts, '/o.mp4'))
// громкость
const quiet = { ...p, items: p.items.map((i) => (i.mediaId === ma ? { ...i, volume: 0.5 } : i)) }
assert.match(graphOf(buildExport(quiet, opts, '/o.mp4')), /volume=0\.500/)

// вход: -ss in -t длина перед файлом
const a = argsOf(buildExport(p, opts, '/o.mp4'))
const iA = a.indexOf('/a.mp4')
assert.deepEqual(a.slice(iA - 5, iA), ['-ss', '0.000', '-t', '10.000', '-i'])

// ProRes
cmd = buildExport(p, { ...opts, format: 'prores422' }, '/o.mov')
assert.match(graphOf(cmd), /format=yuv422p10le\[vout\]/)
assert.ok(argsOf(cmd).includes('prores_ks') && argsOf(cmd).includes('pcm_s16le'))

// субтитры: слой встаёт на место своей дорожки среди видеослоёв
let sp = p
sp = applyRecognized(sp, ma, 0, 10, [{ id: 0, text: 'раз', start: 1, end: 1.5 }])
sp = addSubtitles(sp, [ia.id])
const subTrack = sp.items.find((i) => i.kind === 'subs').trackId
assert.equal(subTrack, videoTracks(sp)[0].id, 'субтитры на самой верхней дорожке')
const L = (trackId, start, end, ass = '/tmp/sub1.ass') => ({ trackId, ass, fontsDir: '/opt/Бобина/fonts', start, end })
cmd = buildExport(sp, { ...opts, subLayers: [L(subTrack, 0, 10)] }, '/o.mp4')
g = graphOf(cmd)
assert.ok(!inputsOf(cmd).includes('/tmp/sub1.ass'), 'субтитры не отдельный вход: их рисует фильтр ass на собранном кадре')
assert.match(g, /ass=filename='\/tmp\/sub1\.ass':fontsdir='\/opt\/Бобина\/fonts'\[sub0\]/)
// порядок: видео a (низ), затем видео b и субтитры на верхней дорожке — субтитры рисуются после нижнего видео
const steps = (gr) => [...gr.matchAll(/(overlay=[^;]*\[(o\d)\]|ass=[^;]*\[(sub\d)\])/g)].map((m) => m[2] ?? m[3])
const order = steps(g)
assert.equal(order.length, 3)
assert.ok(order.indexOf('sub0') > order.indexOf('o0'), 'субтитры выше нижнего видео')
// субтитры под оверлеем: слой субтитров на нижней дорожке, оверлей наверху — субтитры раньше верхнего видео
let under = moveItem(sp, sp.items.find((i) => i.kind === 'subs').id, lowT, 20) // 20..30 на нижней, где a кончился на 10
const subItem = under.items.find((i) => i.kind === 'subs')
assert.equal(subItem.trackId, lowT)
const g2 = graphOf(buildExport(under, { ...opts, subLayers: [L(lowT, 20, 30)] }, '/o.mp4'))
// по шагам графа: что рисуется — видео a (0–10), субтитры, видео b (5–9)
const what = [...g2.matchAll(/overlay=[^;]*enable='between\(t,([\d.]+),([\d.]+)\)'\[o\d\]|ass=[^;]*\[sub\d\]/g)].map((m) => (m[1] ? `${m[1]}-${m[2]}` : 'субтитры'))
assert.deepEqual(what, ['0.000-10.000', 'субтитры', '5.000-9.000'], 'слои: нижняя дорожка (a, субтитры), затем верхняя (b)')
// слой на скрытой дорожке не добавляется
assert.doesNotMatch(graphOf(buildExport(setTrack(sp, subTrack, { hidden: true }), { ...opts, subLayers: [L(subTrack, 0, 10)] }, '/o.mp4')), /ass=/, 'слой скрытой дорожки пропускается')
// путь Windows с диском и кавычкой — экранирован для фильтра
assert.equal(filterPath("C:\\Users\\O'Neil\\a.ass"), "'C\\:/Users/O'\\''Neil/a.ass'")

// без звука вообще — тишина нужной длины
let s = newProject('S')
s = addMedia(s, V('/silent.mp4', 3, { hasAudio: false })).p
s = insertMedia(s, s.media[0].id, 0).p
assert.match(graphOf(buildExport(s, opts, '/s.mp4')), /anullsrc=r=48000:cl=stereo,atrim=0:3\.000\[aout\]/)

assert.throws(() => buildExport(newProject('Пусто'), opts, '/x.mp4'), /пуст/)

// прозрачный WebM (VP9 с альфой): картинка читается через libvpx, иначе в ролике вместо оверлея чёрный прямоугольник
{
  let w = newProject('W')
  w = addMedia(w, V('/bg.mp4', 5, { hasAudio: false })).p
  w = addMedia(w, V('/ov.webm', 5, { hasAudio: false, videoCodec: 'vp9', hasAlpha: true })).p
  w = addMedia(w, V('/plain.webm', 5, { hasAudio: false, videoCodec: 'vp9' })).p
  const [bg, ov, plain] = w.media.map((m) => m.id)
  const [top, low] = videoTracks(w).map((t) => t.id)
  w = insertMedia(w, bg, 0, low).p
  w = insertMedia(w, ov, 0, top).p
  w = insertMedia(w, plain, 5, low).p
  const a = buildExport(w, opts, '/o.mp4').args
  const before = (path) => a.slice(a.indexOf(path) - 3, a.indexOf(path) - 1)
  assert.deepEqual(before('/ov.webm'), ['-c:v', 'libvpx-vp9'], 'прозрачный VP9 — через libvpx')
  assert.notEqual(before('/plain.webm')[0], '-c:v', 'обычный VP9 — встроенным декодером')
  assert.notEqual(before('/bg.mp4')[0], '-c:v')
}

console.log('exportGraph.ts: все проверки прошли')

// --- экспорт только звука ---
{
  const au = buildAudioExport(p, { format: 'mp3', quality: 'medium' }, '/o.mp3')
  const g = graphOf(au)
  assert.ok(au.args.includes('-vn') && au.args.includes('-map'))
  assert.ok(au.args.includes('libmp3lame') && au.args.includes('192k'), 'MP3 192 кбит/с на среднем')
  assert.ok(!au.args.includes('libx264'))
  assert.equal(inputsOf(au).length, 2, 'в микс идут a.mp4 и музыка; b без звука не берётся')
  assert.ok(g.includes('amix=inputs=2') && g.includes('[aout]'))
  assert.equal(au.args.filter((a) => a === '-filter_complex').length, 1, 'графа картинки нет')
  assert.equal(buildAudioExport(p, { format: 'mp3', quality: 'high' }, '/o.mp3').args.includes('320k'), true)
  assert.equal(buildAudioExport(p, { format: 'mp3', quality: 'small' }, '/o.mp3').args.includes('128k'), true)
  const wav = buildAudioExport(p, { format: 'wav', quality: 'high' }, '/o.wav')
  assert.ok(wav.args.includes('pcm_s16le') && !wav.args.includes('-b:a'))
  // выключенные дорожки не входят, пусто — понятная ошибка
  const allMuted = { ...p, tracks: p.tracks.map((t) => ({ ...t, muted: true })) }
  assert.throws(() => buildAudioExport(allMuted, { format: 'mp3', quality: 'high' }, '/o.mp3'), /нет звука/)
  const silent = addMedia(newProject('S'), V('/s.mp4', 5, { hasAudio: false }))
  assert.throws(() => buildAudioExport(insertMedia(silent.p, silent.id, 0).p, { format: 'wav', quality: 'high' }, '/o.wav'), /нет звука/)
  assert.throws(() => buildAudioExport(newProject('X'), { format: 'wav', quality: 'high' }, '/o.wav'), /пуст/)
}

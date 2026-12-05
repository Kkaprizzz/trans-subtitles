import test from 'node:test'
import assert from 'node:assert/strict'
import { addMedia, addSubtitles, insertMedia, itemDur, itemEnd, newProject, sanitizeProject, splitItem, subtitleLayers, trimItem, setTlWordTiming } from './project.ts'
import { detachAudio, insertFreeze, joinItems, setLoop } from './mix.ts'
import { fileTime, loopPieces, playbackItems, playbackIdAt } from './loop.ts'
import { buildAudioExport, buildExport, concatList, loopRun } from './exportGraph.ts'
import { placement, cropProject } from './cut.ts'
import { resolveTransitions, setTransition } from './transitions.ts'

const file = { path: '/v.mp4', name: 'v.mp4', duration: 60, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 30, needsPreview: false }

/** проект с куском 10–14 с файла, стоящим на 5-й секунде таймлайна */
function base() {
  const m = addMedia(newProject('t'), file)
  const r = insertMedia(m.p, m.id, 0)
  let p = trimItem(r.p, r.id, 'end', 14)
  p = trimItem(p, r.id, 'start', 10)
  p = { ...p, items: p.items.map((i) => ({ ...i, start: 5 })), words: { [m.id]: [{ id: 0, text: 'раз', start: 10.5, end: 11 }, { id: 1, text: 'два', start: 12, end: 12.5 }] } }
  return { p, id: r.id, mediaId: m.id }
}
const get = (p, id) => p.items.find((i) => i.id === id)
const looped = () => {
  const b = base()
  return { ...b, p: setLoop(b.p, [b.id], true).p }
}

test('включение цикла не меняет длину; обрезка за круг и за файл разрешена', () => {
  const { p, id } = looped()
  assert.deepEqual(get(p, id).loop, { from: 10, to: 14 })
  assert.equal(itemDur(get(p, id)), 4)
  const long = trimItem(p, id, 'end', 5 + 200)
  assert.equal(itemDur(get(long, id)), 200)
  assert.equal(loopPieces(get(long, id)).length, 50)
})

test('растяжка влево: стоящее не съезжает, in не отрицательный, перед началом — конец круга', () => {
  const { p, id } = looped()
  const l = trimItem(p, id, 'start', 0)
  const it = get(l, id)
  assert.equal(it.start, 0)
  assert.equal(itemEnd(it), 9)
  assert.ok(it.in >= 10)
  // на 5-й секунде таймлайна по-прежнему начало круга, секундой раньше — его последняя секунда
  assert.ok(Math.abs(fileTime(it, it.in + 5) - 10) < 0.002)
  assert.ok(Math.abs(fileTime(it, it.in + 4) - 13) < 0.002)
})

test('край упирается в соседа и ничего не двигает', () => {
  const { p, id, mediaId } = looped()
  const withNext = insertMedia(p, mediaId, 20, get(p, id).trackId)
  const l = trimItem(withNext.p, id, 'end', 40)
  assert.equal(itemEnd(get(l, id)), 20)
  assert.equal(get(l, withNext.id).start, 20)
})

test('выключение: растянутый сжимается до одного прохода, укороченный внутри круга не меняется', () => {
  const { p, id } = looped()
  const off = setLoop(trimItem(p, id, 'end', 35), [id], false).p
  assert.equal(get(off, id).loop ?? null, null)
  assert.deepEqual([get(off, id).start, get(off, id).in, get(off, id).out], [5, 10, 14])
  const short = setLoop(trimItem(p, id, 'end', 7), [id], false).p
  assert.deepEqual([get(short, id).in, get(short, id).out], [10, 12])
})

test('разрез: два зацикленных куска без скачка, склеиваются обратно', () => {
  const { p, id } = looped()
  const long = trimItem(p, id, 'end', 25)
  const s = splitItem(long, id, 15)
  const a = get(s.p, id)
  const b = get(s.p, s.id)
  assert.ok(a.loop && b.loop)
  assert.ok(Math.abs(fileTime(b, b.in) - 12) < 0.002)
  const j = joinItems(s.p, id, s.id)
  assert.equal(j.error, undefined)
  assert.equal(itemDur(get(j.p, id)), 20)
  // сдвинутая на целый круг правая половина всё равно продолжает левую
  const shifted = { ...s.p, items: s.p.items.map((i) => (i.id === s.id ? { ...i, in: i.in + 4, out: i.out + 4 } : i)) }
  assert.equal(joinItems(shifted, id, s.id).error, undefined)
  const jumped = { ...s.p, items: s.p.items.map((i) => (i.id === s.id ? { ...i, in: i.in + 1, out: i.out + 1 } : i)) }
  assert.match(joinItems(jumped, id, s.id).error, /прыгнет/)
})

test('субтитры повторяются каждый круг, правка тайминга попадает в слово файла', () => {
  const b = base()
  let p = addSubtitles(b.p, [b.id])
  p = setLoop(p, [b.id], true).p
  p = trimItem(p, b.id, 'end', 17)
  const words = subtitleLayers(p)[0].words
  assert.deepEqual(words.map((w) => [w.text, w.start]), [['раз', 5.5], ['два', 7], ['раз', 9.5], ['два', 11], ['раз', 13.5], ['два', 15]])
  const edited = setTlWordTiming(p, words[2], { start: 9.7 })
  assert.ok(Math.abs(edited.words[b.mediaId][0].start - 10.7) < 0.002)
})

test('отделённый звук крутится так же; стоп-кадр берёт настоящий кадр файла', () => {
  const { p, id } = looped()
  const long = trimItem(p, id, 'end', 25)
  const d = detachAudio(long, id)
  assert.deepEqual(get(d.p, d.id).loop, { from: 10, to: 14 })
  assert.equal(itemDur(get(d.p, d.id)), 20)
  const f = insertFreeze(long, id, 18, 2)
  const fz = get(f.p, f.id)
  assert.ok(Math.abs(fz.in - 11) < 0.002)
  assert.equal(fz.loop ?? null, null)
})

test('цикл переживает сохранение проекта', () => {
  const { p, id } = looped()
  const long = trimItem(p, id, 'end', 125)
  const q = sanitizeProject(JSON.parse(JSON.stringify(long)))
  assert.deepEqual(get(q, id).loop, { from: 10, to: 14 })
  assert.equal(itemDur(get(q, id)), 120)
})

test('плеер: текущий круг и соседние на чередующихся местах', () => {
  const { p, id } = looped()
  const long = trimItem(p, id, 'end', 45)
  const at = playbackItems(long, 18)
  assert.equal(at.project.items.length, 3)
  const cur = at.project.items.find((i) => i.id === playbackIdAt(get(long, id), 18))
  assert.deepEqual([cur.start, cur.in, cur.out], [17, 10, 14])
  assert.equal(at.origin.get(cur.id).id, id)
  assert.equal(new Set(at.project.items.map((i) => i.id)).size, 3)
})

test('рамка клипа и вырезка клипа видят круги', () => {
  const { p, id, mediaId } = looped()
  const long = trimItem(p, id, 'end', 17)
  const at = placement(long, { mediaId, start: 10, end: 14 })
  assert.deepEqual([at.start, at.end], [5, 17])
  const c = cropProject(long, 8, 16)
  assert.equal(itemDur(c.items[0]), 8)
  assert.ok(Math.abs(fileTime(c.items[0], c.items[0].in) - 13) < 0.002)
})

test('наплыв у зацикленного куска берёт запас из круга', () => {
  const { p, id, mediaId } = looped()
  const next = insertMedia(p, mediaId, 9, get(p, id).trackId)
  const l = setLoop(next.p, [next.id], true).p
  const t = setTransition(l, next.id, { type: 'dissolve', dur: 1 }).p
  const r = resolveTransitions(t)
  assert.equal(itemDur(get(r, id)), 4.5)
  assert.ok(get(r, next.id).in >= 0)
})

test('экспорт: один вход-список на картинку, звук повторяется, один проход — как обычный кусок', () => {
  const { p, id } = looped()
  const o = { W: 1280, H: 720, fps: 30, format: 'h264', quality: 'high', subLayers: [] }
  const plain = buildExport(p, o, '/o.mp4').args.join(' ')
  assert.ok(!plain.includes('concat') && !plain.includes('aloop'))
  const long = trimItem(p, id, 'end', 27)
  const run = loopRun(get(long, id))
  assert.deepEqual([run.from, run.len, run.offset, run.count], [10, 4, 0, 6])
  assert.throws(() => buildExport(long, o, '/o.mp4'), /круг/)
  const args = buildExport(long, { ...o, loops: { [id]: '/tmp/l.ffconcat' } }, '/o.mp4').args.join(' ')
  assert.ok(args.includes('-f concat -safe 0 -i /tmp/l.ffconcat'))
  assert.ok(args.includes('aloop=loop=6:size=192000'))
  assert.ok(buildAudioExport(long, { format: 'wav', quality: 'high' }, '/o.wav').args.join(' ').includes('aloop'))
  assert.equal(concatList('c.nut', 2, 4).match(/file 'c\.nut'/g).length, 2)
})

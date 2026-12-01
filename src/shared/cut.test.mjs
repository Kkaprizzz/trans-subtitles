import assert from 'node:assert/strict'
import {
  CLIP_H,
  CLIP_W,
  addClip,
  clipEffects,
  clipFade,
  clipFileBase,
  clipMaster,
  clipStyleFor,
  patchLook,
  withClipLook,
  clipSubtitleStyle,
  clipSourceProject,
  clipText,
  clipHasText,
  clipSpeech,
  duplicateClip,
  clipFrames,
  ownFraming,
  cropProject,
  deleteClip,
  framingChain,
  makeClip,
  moveClipBy,
  orderedClips,
  patchClip,
  placement,
  rememberPlaces,
  putClips,
  rulerStep,
  setClipEdge,
  slug,
  snapToWords,
  sourceAt,
  timeToX,
  xToTime,
  zoomAt
} from './cut.ts'
import { addMedia, addSubtitles, applyRecognized, insertMedia, moveItem, newProject, removeMedia, sanitizeProject, splitAt, subtitleLayers, deleteItems } from './project.ts'
import { buildExport } from './exportGraph.ts'

// видео и звук идут отдельными -filter_complex
const allGraphs = (args) => args.filter((a, i) => args[i - 1] === '-filter_complex').join(';')

const V = (path, duration) => ({ path, name: path, duration, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false })

let p = newProject('Н')
p = addMedia(p, V('/pod.mp4', 100)).p
p = addMedia(p, V('/ov.mov', 5)).p
const [pod, ov] = p.media.map((m) => m.id)
const ins = insertMedia(p, pod, 0)
p = ins.p
const podItem = ins.id

// --- создание и урезание
const a = addClip(p, pod, 10, 30)
assert.ok(a)
p = a.p
assert.deepEqual([p.clips[0].start, p.clips[0].end], [10, 40])
assert.equal(p.clips[0].framing, 'crop')
assert.equal(p.clips[0].offsetX, 0.5)
// точка внутри чужой рамки: рамки могут перекрываться, встаёт ровно на курсор
const b = addClip(p, pod, 20, 30)
assert.equal(b.p.clips[1].start, 20, 'на курсоре, поверх существующей')
assert.equal(b.p.clips[1].end, 50)
// перекрытие не обрезает длину, ограничивает только файл
const c = addClip(b.p, pod, 70, 40)
assert.equal(c.p.clips.find((x) => x.id === c.id).end, 100, 'урезана по концу файла')
p = deleteClip(deleteClip(c.p, c.id), b.id)
const head = addClip(p, pod, 0, 30)
assert.deepEqual([head.p.clips.at(-1).start, head.p.clips.at(-1).end], [0, 30], 'у начала файла тоже без урезания по соседу')
const tail = addClip(p, pod, 99.5, 30)
assert.deepEqual([tail.p.clips.at(-1).start, tail.p.clips.at(-1).end], [99, 100], 'в самом конце файла — минимальная секунда')
assert.equal(addClip(p, 'нет', 0, 30), null, 'нет файла — нет рамки')
assert.equal(addClip(p, 'нет', 0), null)
// второй клип для проверок краёв и сдвига: 40..70
p = addClip(p, pod, 40, 30).p

// --- края и сдвиг ограничены только файлом
const [c1, c2] = p.clips
let q = setClipEdge(p, c1.id, 'end', 200)
assert.equal(q.clips.find((x) => x.id === c1.id).end, 100, 'конец доходит до конца файла, соседей не касается')
q = setClipEdge(p, c1.id, 'end', 55)
assert.equal(q.clips.find((x) => x.id === c1.id).end, 55, 'конец может зайти на соседа')
q = setClipEdge(p, c1.id, 'start', -5)
assert.equal(q.clips.find((x) => x.id === c1.id).start, 0, 'начало не уходит за файл')
q = setClipEdge(p, c1.id, 'start', 39.9)
assert.equal(q.clips.find((x) => x.id === c1.id).start, c1.end - 1, 'не короче одной секунды')
q = moveClipBy(p, c2.id, -100)
assert.equal(q.clips.find((x) => x.id === c2.id).start, 0, 'сдвиг доходит до начала файла')
assert.equal(q.clips.find((x) => x.id === c2.id).end - q.clips.find((x) => x.id === c2.id).start, c2.end - c2.start, 'длина та же')
q = moveClipBy(p, c2.id, 500)
assert.equal(q.clips.find((x) => x.id === c2.id).end, 100, 'сдвиг упирается в конец файла')
q = patchClip(p, c1.id, { offsetX: 7, framing: 'fit-blur', title: 'Т' })
assert.equal(q.clips.find((x) => x.id === c1.id).offsetX, 1, 'сдвиг зажат в 0..1')
assert.equal(deleteClip(p, c1.id).clips.length, p.clips.length - 1)

// --- дубль рамки
const dupSrc = patchLook(patchClip(p, c1.id, { title: 'Лес', description: 'Д', hashtags: ['#а'] }), c1.id, { blur: 30 })
const dup = duplicateClip(dupSrc, c1.id)
assert.ok(dup)
assert.equal(dup.p.clips.length, dupSrc.clips.length + 1)
assert.equal(dup.p.clips.findIndex((x) => x.id === dup.id), dup.p.clips.findIndex((x) => x.id === c1.id) + 1, 'копия идёт сразу за оригиналом')
const copy = dup.p.clips.find((x) => x.id === dup.id)
assert.equal(copy.title, 'Лес (копия)')
assert.deepEqual([copy.start, copy.end, copy.description, copy.hashtags, copy.look], [c1.start, c1.end, 'Д', ['#а'], { blur: 30 }], 'границы, тексты и вид те же')
assert.notEqual(copy.hashtags, dup.p.clips.find((x) => x.id === c1.id).hashtags, 'массивы не общие')
assert.equal(duplicateClip(p, 'нет'), null)
assert.equal(duplicateClip(p, c1.id).p.clips.find((x) => x.title === '' && x.id !== c1.id)?.title, '', 'без названия копия тоже без названия')

// --- замена и добавление пачкой
const fresh = [makeClip(pod, 0, 5), makeClip(pod, 41, 50)]
const added = putClips(p, pod, fresh, false)
assert.ok(added.clips.some((x) => x.id === fresh[0].id), 'не пересекающаяся рамка добавлена')
assert.ok(!added.clips.some((x) => x.id === fresh[1].id), 'пересекающаяся с уже стоящей не добавлена')
const replaced = putClips(p, pod, fresh, true)
assert.deepEqual(replaced.clips.map((x) => x.id).sort(), fresh.map((x) => x.id).sort(), 'замена убирает старые')
const clash = putClips(p, pod, [makeClip(pod, 12, 20)], false)
assert.equal(clash.clips.length, p.clips.length, 'пересекающаяся с уже стоящей не добавляется')

// --- размещение на таймлайне
p = { ...p, clips: [p.clips.find((x) => x.start === 10)] } // 10..40
let at = placement(p, p.clips[0])
assert.deepEqual([at.start, at.end, at.itemId], [10, 40, podItem], 'видео с нуля: время таймлайна = времени исходника')
// сдвинули видео — рамка за ним
let moved = moveItem(p, podItem, p.tracks[1].id, 5)
at = placement(moved, moved.clips[0])
assert.deepEqual([at.start, at.end], [15, 45])
// резка: выделенный кусок режется, только если он под курсором; иначе режется всё под курсором (выделенная левая половина не мешает резать правую)
{
  const base = { ...p, clips: [] }
  const one = splitAt(base, 20, [base.items[0].id])
  assert.equal(one.items.filter((i) => i.kind === 'media').length, 2, 'выделенный кусок разрезан')
  const left = one.items.find((i) => i.id === base.items[0].id)
  const again = splitAt(one, 60, [left.id])
  assert.equal(again.items.filter((i) => i.kind === 'media').length, 3, 'выделена левая половина, курсор в правой: режется правая')
  assert.equal(splitAt(one, 60).items.filter((i) => i.kind === 'media').length, 3, 'без выделения режется всё под курсором')
  assert.equal(splitAt(one, 20, [left.id]), one, 'на самом стыке резать нечего')
}
// вырезали кусок из середины видео (по границе рамки): рамка охватывает оба куска
let cut = splitAt(p, 20)
cut = splitAt(cut, 25)
const mids = cut.items.filter((i) => i.in === 20)
cut = deleteItems(cut, mids.map((i) => i.id), true) // вырезано 20..25, хвост сдвинут
at = placement(cut, cut.clips[0])
assert.equal(at.start, 10)
assert.equal(at.end, 35, 'рамка стала короче на вырезанное')
// видео удалили — рамки на таймлайне нет
assert.equal(placement(deleteItems(p, [podItem]), p.clips[0]), null)
// рамка вне использованного отрезка
let trimmed = p
trimmed = { ...trimmed, items: trimmed.items.map((i) => ({ ...i, in: 50, out: 60 })) }
assert.equal(placement(trimmed, p.clips[0]), null, 'использован другой отрезок файла')

// порядок
let two = addClip(p, pod, 60, 10).p
const ord = orderedClips({ ...two, items: two.items.map((i) => ({ ...i, start: 100 - i.start })) })
assert.equal(ord.length, 2)

// sourceAt
assert.equal(sourceAt(p, pod, 12.5), 12.5)
assert.equal(sourceAt(moved, pod, 20), 15)
assert.equal(sourceAt(p, 'нет', 1), null)

// --- обрезка проекта под рамку, субтитры едут
let s = applyRecognized(p, pod, 0, 100, [
  { id: 0, text: 'до', start: 5, end: 5.4 },
  { id: 1, text: 'внутри', start: 12, end: 12.5 },
  { id: 2, text: 'после', start: 50, end: 50.5 }
])
s = addSubtitles(s, [podItem])
const ovIns = insertMedia(s, ov, 20) // оверлей внахлёст лежит выше
s = ovIns.p
const cp = cropProject(s, 10, 40)
assert.equal(cp.clips.length, 0)
assert.equal(cp.markers.length, 0)
assert.ok(cp.items.every((i) => i.start >= 0 && i.start + (i.out - i.in) <= 30 + 1e-6), 'всё внутри 0..30')
const vid = cp.items.find((i) => i.kind === 'media' && i.mediaId === pod)
assert.deepEqual([vid.start, vid.in, vid.out], [0, 10, 40])
const ovc = cp.items.find((i) => i.mediaId === ov)
assert.deepEqual([ovc.start, ovc.in, ovc.out], [10, 0, 5], 'оверлей сдвинут на начало рамки')
const lay = subtitleLayers(cp)
assert.deepEqual(lay.flatMap((l) => l.words.map((w) => [w.text, w.start])), [['внутри', 2]], 'в слоях только слова рамки, время от начала рамки')
// рамка обрезает кусок посередине
const half = cropProject(s, 12, 14)
assert.deepEqual([half.items.find((i) => i.kind === 'media' && i.mediaId === pod).in, half.items.find((i) => i.kind === 'media' && i.mediaId === pod).out], [12, 14])

// --- граф экспорта клипа
const opts = { W: CLIP_W, H: CLIP_H, fps: 30, format: 'h264', quality: 'medium', subLayers: [] }
let cmd = buildExport(cp, { ...opts, framing: { mediaId: pod, mode: 'crop', offsetX: 0.25 } }, '/o.mp4')
let g = allGraphs(cmd.args)
assert.equal(cmd.total, 30, 'длина ролика = длине рамки')
assert.match(g, /scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:\(iw-ow\)\*0\.2500/, 'подкаст обрезан в вертикаль со сдвигом')
assert.match(g, /scale=1080:1920:force_original_aspect_ratio=decrease,setsar=1,setpts=PTS-STARTPTS\+10\.000\/TB\[v1\];\[v1\]fps=30,tpad=stop_mode=clone:stop=2\[w1\]/, 'оверлей вписан как обычно, частота проекта — в конце цепочки')
assert.match(g, /\[0:v\]setpts=PTS-STARTPTS\+0\.000\/TB\[r0\];\[r0\]scale=1080:1920:force_original_aspect_ratio=increase/, 'кадрирование клипа идёт по кадрам файла, без размножения до частоты проекта')
// вертикальный проект, кусок с ручным «Кадром» (316 % — заполнить вертикаль горизонтальным видео): в клипе — как на таймлайне,
// кроп клипа поверх не ложится (иначе клип выходил втрое ближе, чем в редакторе)
{
  const vpod = cp.items.find((i) => i.kind === 'media' && i.mediaId === pod)
  const zoomed = { ...cp, canvas: { w: 1080, h: 1920 }, items: cp.items.map((i) => (i.id === vpod.id ? { ...i, frame: { ...i.frame, scale: 316 } } : i)) }
  assert.equal(ownFraming(zoomed, zoomed.items.find((i) => i.id === vpod.id)), true)
  assert.equal(clipFrames(zoomed, zoomed.items.find((i) => i.id === vpod.id), pod), false)
  const gz = allGraphs(buildExport(zoomed, { ...opts, framing: { mediaId: pod, mode: 'crop', offsetX: 0.5 } }, '/o.mp4').args)
  assert.doesNotMatch(gz, /force_original_aspect_ratio=increase/, 'ручной кадр в вертикальном проекте: без кропа клипа')
  assert.match(gz, /\[0:v\]scale=1080:1920:force_original_aspect_ratio=decrease/, 'вписан, как на таймлайне')
  // тот же кусок без ручного кадра — кадрируется клипом, как раньше
  const plain = { ...zoomed, items: cp.items }
  assert.equal(clipFrames(plain, vpod, pod), true)
  assert.match(allGraphs(buildExport(plain, { ...opts, framing: { mediaId: pod, mode: 'crop', offsetX: 0.5 } }, '/o.mp4').args), /force_original_aspect_ratio=increase/)
  // ключи положения — тоже ручной кадр; зеркало и прозрачность — нет
  assert.equal(ownFraming(zoomed, { ...vpod, keys: { ...vpod.keys, x: [{ t: 0, v: 10 }] } }), true)
  assert.equal(ownFraming(zoomed, { ...vpod, frame: { ...vpod.frame, flipH: 1, opacity: 50 } }), false)
  // горизонтальный проект: ручной кадр составлен под 16:9, кроп клипа нужен
  const wide = { ...zoomed, canvas: { w: 1920, h: 1080 } }
  assert.equal(clipFrames(wide, wide.items.find((i) => i.id === vpod.id), pod), true)
  assert.match(allGraphs(buildExport(wide, { ...opts, framing: { mediaId: pod, mode: 'crop', offsetX: 0.5 } }, '/o.mp4').args), /force_original_aspect_ratio=increase/)
}
cmd = buildExport(cp, { ...opts, framing: { mediaId: pod, mode: 'fit-blur', offsetX: 0.5 } }, '/o.mp4')
g = allGraphs(cmd.args)
assert.match(g, /boxblur/, 'блюр-фон')
assert.match(g, /split=2\[bg\d+\]\[fg\d+\]/)
assert.doesNotThrow(() => cmd)

// фильтр кадра сам по себе
const crop = framingChain('r0', 'v0', 'crop', 0.5, 1081, 1921, '0')
assert.equal(crop.length, 1)
assert.match(crop[0], /^\[r0\]scale=1080:1920/)
assert.equal(framingChain('r0', 'v0', 'fit-blur', 0.5, 1080, 1920, '0').length, 4)

// --- субтитры: стиль для 9:16
assert.deepEqual([clipSubtitleStyle({ posY: 90, blockWidth: 95, size: 7 }).posY, clipSubtitleStyle({ posY: 90, blockWidth: 95, size: 7 }).blockWidth], [72, 88])
assert.equal(clipSubtitleStyle({ posY: 10, blockWidth: 60, size: 7 }).blockWidth, 60, 'узкий блок не расширяется')

// --- удаление файла убирает его рамки
assert.equal(removeMedia(p, pod).clips.length, 0)

// --- сохранение и чтение: v5 сохраняет рамки, битые выбрасывает, нахлёст обрезает
const saved = JSON.parse(JSON.stringify(p))
const back = sanitizeProject(saved)
assert.equal(back.version, 12)
assert.deepEqual(back.clips.map((x) => [x.start, x.end]), [[10, 40]])
const dirty = sanitizeProject({
  ...saved,
  clips: [
    { id: 'a', mediaId: pod, start: 0, end: 20, title: 'А' },
    { id: 'b', mediaId: pod, start: 10, end: 30, hashtags: ['#х', 5] },
    { id: 'c', mediaId: pod, start: 28, end: 28.2 },
    { id: 'd', mediaId: 'нет', start: 0, end: 5 },
    { id: 'e', mediaId: pod, start: 90, end: 500, framing: 'zzz', offsetX: 9 },
    'мусор'
  ]
})
assert.deepEqual(dirty.clips.map((x) => [x.id, x.start, x.end]), [['a', 0, 20], ['b', 10, 30], ['e', 90, 100]], 'перекрытие сохраняется, слишком короткие, мусор и чужие файлы выброшены, конец в пределах файла')
assert.equal(dirty.clips[1].hashtags.length, 1)
assert.equal(dirty.clips[2].framing, 'crop')
assert.equal(dirty.clips[2].offsetX, 1)
// старый формат рамки (секунды таймлайна, без mediaId) не переносится
assert.equal(sanitizeProject({ ...saved, version: 4, clips: [{ id: 'x', start: 1, end: 9 }] }).clips.length, 0)

// --- привязка к словам
const W = [
  { id: 0, text: 'а', start: 1.0, end: 1.4 },
  { id: 1, text: 'б', start: 1.5, end: 2.0 },
  { id: 2, text: 'в', start: 5.0, end: 5.6 }
]
assert.equal(snapToWords(1.45, W, 'start', 0.1), 1.5)
assert.equal(snapToWords(1.45, W, 'end', 0.1), 1.4)
assert.equal(snapToWords(3.0, W, 'start', 0.1), 3.0)
assert.equal(snapToWords(5.62, W, 'end', 0.1), 5.6)
assert.equal(snapToWords(1.45, [], 'start', 0.1), 1.45)
assert.equal(snapToWords(1.45, W, 'start', 0), 1.45)

// --- имена и тексты
assert.equal(slug('Как мы: "выжили" в лесу?'), 'Как мы выжили в лесу')
assert.equal(slug('///'), '')
const t = makeClip(pod, 0, 5, { title: 'Страшный лес', description: 'О том, как...', hashtags: ['#лес', '#подкаст'] })
assert.equal(clipFileBase(0, t), '01 — Страшный лес')
assert.equal(clipFileBase(11, makeClip(pod, 0, 5)), '12 — клип')
assert.equal(clipText(t), 'Страшный лес\n\nО том, как...\n\n#лес #подкаст\n')
assert.equal(clipText(makeClip(pod, 0, 5)), '', 'у клипа без текста файла нет')
assert.equal(clipHasText(makeClip(pod, 0, 5)), false)
assert.equal(clipHasText(makeClip(pod, 0, 5, { title: '  ' })), false, 'пробелы — не текст')
assert.equal(clipHasText(makeClip(pod, 0, 5, { hashtags: ['#а'] })), true, 'одни теги — уже текст')
assert.equal(clipText(makeClip(pod, 0, 5, { description: 'Только описание' })), 'Только описание\n')
assert.equal(clipSpeech({ words: { [pod]: [{ text: 'до', start: 1, end: 2 }, { text: 'раз', start: 10, end: 11 }, { text: 'два', start: 11, end: 12 }, { text: 'после', start: 14, end: 16 }] } }, makeClip(pod, 9, 13)), 'раз два', 'только слова внутри границ')
assert.equal(clipSpeech({ words: {} }, makeClip(pod, 9, 13)), '')

// --- математика таймлайна
const v = { start: 10, pps: 20 }
assert.equal(timeToX(11, v), 20)
assert.equal(xToTime(20, v), 11)
assert.equal(rulerStep(100), 1)
const z = zoomAt(v, 2, 100, 1, 1000)
assert.equal(xToTime(100, z), xToTime(100, v), 'время под курсором на месте')

// --- рамка без видео: запоминает место, остаётся серой, режется из файла
{
  let q = newProject('r')
  const a = addMedia(q, V('/r.mp4', 60))
  q = insertMedia(a.p, a.id, 0).p
  const clip = makeClip(a.id, 10, 30)
  q = { ...q, clips: [clip], words: { [a.id]: [{ id: 0, text: 'раз', start: 11, end: 12 }, { id: 1, text: 'два', start: 20, end: 21 }, { id: 2, text: 'мимо', start: 40, end: 41 }] } }
  assert.deepEqual(placement(q, clip) && { s: placement(q, clip).start, e: placement(q, clip).end }, { s: 10, e: 30 })
  assert.equal(rememberPlaces(q, q), q, 'ничего не менялось — тот же проект')
  // видео убрали: рамка запомнила место
  const gone = rememberPlaces(q, deleteItems(q, [q.items[0].id]))
  assert.equal(placement(gone, gone.clips[0]), null, 'на таймлайне места нет')
  assert.deepEqual(gone.clips[0].lastAt, { start: 10, end: 30 }, 'но место запомнено')
  // правка проекта без видео память не стирает
  const edited = rememberPlaces(gone, { ...gone, name: 'другое' })
  assert.deepEqual(edited.clips[0].lastAt, { start: 10, end: 30 })
  // вернули видео: память стирается, рамка снова по видео
  const back = rememberPlaces(gone, insertMedia(gone, a.id, 5).p)
  assert.equal(back.clips[0].lastAt, null)
  assert.equal(placement(back, back.clips[0]).start, 15, 'встала по новому месту видео')
  // файл проекта: память читается и чистится
  const saved = sanitizeProject(JSON.parse(JSON.stringify(gone)))
  assert.deepEqual(saved.clips[0].lastAt, { start: 10, end: 30 })
  const junk = sanitizeProject(JSON.parse(JSON.stringify({ ...gone, clips: [{ ...gone.clips[0], lastAt: { start: 'x', end: -3 } }] })))
  assert.equal(junk.clips[0].lastAt, null)
  // клип из файла: видео 20 с в начале и субтитры из слов диапазона (время клипа от нуля), чужие слова не попадают
  const cp = clipSourceProject(gone, gone.clips[0])
  assert.equal(cp.items.filter((i) => i.kind === 'media').length, 1)
  assert.equal(cp.items.find((i) => i.kind === 'media').in, 10, 'диапазон из файла'); assert.equal(cp.items.find((i) => i.kind === 'media').out, 30, 'до конца клипа')
  assert.equal(cp.items.find((i) => i.kind === 'media').start, 0)
  assert.equal(cp.clips.length, 0, 'проект из одного клипа')
  const words = subtitleLayers(cp).flatMap((l) => l.words)
  assert.deepEqual(words.map((w) => [w.text, w.start]), [['раз', 1], ['два', 10]], 'слова клипа сдвинуты к нулю')
  // у файла нет слов: только видео
  const noWords = clipSourceProject({ ...gone, words: {} }, gone.clips[0])
  assert.equal(noWords.items.some((i) => i.kind === 'subs'), false)
  // файла в проекте уже нет — резать нечего
  assert.equal(clipSourceProject(removeMedia(gone, a.id), gone.clips[0]), null)
  // экспорт собирается как обычно: картинка и звук от 0 до 20 с
  const cmd = buildExport(cp, { W: 1080, H: 1920, fps: 30, format: 'h264', quality: 'small', subLayers: [], framing: { mediaId: a.id, mode: 'crop', offsetX: 0.5 } }, '/o.mp4')
  assert.equal(cmd.total, 20)
}

// --- свои настройки клипа
{
  let q = newProject('Н')
  q = addMedia(q, V('/pod.mp4', 100)).p
  const m = q.media[0].id
  q = insertMedia(q, m, 0).p
  q = addClip(q, m, 10, 20).p
  const id = q.clips[0].id
  assert.equal(q.clips[0].look ?? null, null, 'у нового клипа настроек нет')
  // правки зажимаются, нейтральные значения не хранятся
  q = patchLook(q, id, { blur: 140, brightness: -30, contrast: 0, volume: 100, fadeIn: 0.5 })
  assert.deepEqual(q.clips[0].look, { blur: 100, brightness: -30, fadeIn: 0.5 })
  q = patchLook(q, id, { volume: 40, blur: 0 })
  assert.deepEqual(q.clips[0].look, { brightness: -30, fadeIn: 0.5, volume: 40 })
  // стиль: только то, что отличается; сброс стиля не трогает остальное
  q = patchLook(q, id, { style: { size: 120, color: '#ff0000' } })
  q = patchLook(q, id, { style: { ...q.clips[0].look.style, uppercase: true } })
  assert.deepEqual(q.clips[0].look.style, { size: 120, color: '#ff0000', uppercase: true })
  const st = clipStyleFor(q.style, q.clips[0].look)
  assert.equal(st.size, 120)
  assert.equal(st.posY, 72, 'положение клипа остаётся как у клипов')
  assert.equal(st.mode, 'word', 'остальное — из стиля проекта')
  assert.equal(clipStyleFor(q.style, null).size, clipSubtitleStyle(clipStyleFor(q.style, undefined)).size)
  q = patchLook(q, id, { style: null })
  assert.equal(q.clips[0].look.style, undefined)
  // файл проекта: мусор и неизвестные поля выбрасываются, старые проекты без настроек читаются
  const back = sanitizeProject(JSON.parse(JSON.stringify({ ...q, clips: [{ ...q.clips[0], look: { blur: 'x', fadeOut: 99, junk: 1, style: { size: 'big', nope: 1, color: '#00ff00' } } }] })))
  assert.deepEqual(back.clips[0].look, { fadeOut: 10, style: { color: '#00ff00' } })
  const old = JSON.parse(JSON.stringify(q)); delete old.clips[0].look
  assert.equal(sanitizeProject(old).clips[0].look, null)
  // фильтры ложатся на куски с картинкой, исходный проект не меняется
  const fx = clipEffects({ blur: 30, bw: 100, brightness: 10 })
  assert.deepEqual(fx.map((e) => e.type), ['blur', 'bw', 'color'])
  const lp = withClipLook(q, { blur: 30 })
  assert.equal(lp.items[0].effects.length, 1)
  assert.equal(q.items[0].effects.length, 0)
  assert.equal(withClipLook(q, null), q)
  // громкость и появление/исчезновение
  assert.equal(clipMaster(null), undefined)
  assert.equal(clipMaster({ blur: 10 }), undefined)
  assert.deepEqual(clipMaster({ volume: 40, fadeIn: 1 }), { volume: 0.4, fadeIn: 1, fadeOut: 0 })
  const mm = clipMaster({ fadeIn: 1, fadeOut: 2 })
  assert.deepEqual([0, 0.5, 1, 5, 8, 9, 10].map((t) => clipFade(mm, 0, 10, t)), [0, 0.5, 1, 1, 1, 0.5, 0])
  assert.equal(clipFade(undefined, 0, 10, 0), 1)
  // граф экспорта: громкость и затемнение на готовом ролике
  const ex = buildExport(lp, { W: 1080, H: 1920, fps: 30, format: 'h264', quality: 'small', subLayers: [], master: { volume: 0.4, fadeIn: 1, fadeOut: 2 } }, '/o.mp4')
  const g = allGraphs(ex.args)
  assert.match(g, /format=yuv420p,fade=t=in:st=0:d=1\.000,fade=t=out:st=\d+\.\d{3}:d=2\.000\[vout\]/)
  assert.match(g, /volume=0\.400,afade=t=in:st=0:d=1\.000,afade=t=out:st=\d+\.\d{3}:d=2\.000\[aout\]/)
  const plain = buildExport(lp, { W: 1080, H: 1920, fps: 30, format: 'h264', quality: 'small', subLayers: [] }, '/o.mp4')
  assert.doesNotMatch(plain.args.join(' '), /fade|afade/)
}

console.log('cut.ts: все проверки прошли')

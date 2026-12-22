// Рамка клипа ходит по таймлайну свободно: через дырки, стоп-кадры и чужие видео — и едет за своими кусками.
import test from 'node:test'
import assert from 'node:assert/strict'
import { addClip, clipLengthIn, clipSpeech, makeClip, moveClipBy, openClipScene, placement, rememberPlaces, setClipEdge, setClipRange } from './cut.ts'
import { addMedia, deleteItems, insertMedia, itemEnd, newProject, projectDuration, sanitizeProject } from './project.ts'

const V = (path, duration) => ({ path, name: path, duration, hasVideo: true, hasAudio: true, width: 1920, height: 1080, fps: 30, needsPreview: false })

/** Как у пользователя: история кусками 0–33.8 и 40.1–82.7 (в файле подряд), в дырке — вставка на соседней дорожке, снизу длинный фон. */
function scene(bg = false) {
  let p = newProject('Истории')
  for (const m of [V('/story.mp4', 300), V('/insert.mp4', 20), V('/gta.mp4', 1500)]) p = addMedia(p, m).p
  const [story, insert, gta] = p.media.map((m) => m.id)
  const r = insertMedia(p, story, 0)
  p = r.p
  const it = p.items.find((i) => i.id === r.id)
  const [top, low] = p.tracks.filter((t) => t.kind === 'video').map((t) => t.id)
  const items = [
    { ...it, id: 'A', trackId: top, start: 0, in: 0, out: 33.8 },
    { ...it, id: 'B', trackId: top, start: 40.1, in: 33.8, out: 76.4 },
    { ...it, id: 'I', trackId: low, mediaId: insert, start: 34.5, in: 2, out: 7 }
  ]
  if (bg) items.push({ ...it, id: 'G', trackId: low, mediaId: gta, start: 100, in: 0, out: 1400 })
  p = { ...p, items, clips: [makeClip(story, 34, 64)] }
  return { p, id: p.clips[0].id, story, insert, gta }
}
const at = (p, id) => {
  const a = placement(p, p.clips.find((c) => c.id === id))
  return a && [a.start, a.end]
}
const shift = (p, id, d) => ({ ...p, items: p.items.map((i) => (i.id === id ? { ...i, start: i.start + d } : i)) })

test('край тянется через дырку и чужую вставку, рамка накрывает оба куска', () => {
  const { p, id } = scene()
  assert.deepEqual(at(p, id), [40.3, 70.3])
  for (const t of [38, 36, 34.2, 20, 5, 0]) {
    const q = setClipEdge(p, id, 'start', t)
    assert.deepEqual(at(q, id), [t, 70.3], `левый край на ${t}`)
    assert.ok(Math.abs(clipLengthIn(q, q.clips[0]) - (70.3 - t)) < 1e-6)
  }
})

test('перетаскивание: длина не меняется нигде, рамка встаёт ровно туда, куда тянут', () => {
  const { p, id } = scene(true)
  for (let t = 0; t <= 1400; t += t < 90 ? 0.7 : 97) {
    const q = moveClipBy(p, id, t - 40.3)
    const [a, b] = at(q, id)
    assert.ok(Math.abs(a - t) < 0.003 && Math.abs(b - a - 30) < 0.003, `на ${t}: ${a}–${b}`)
  }
  assert.deepEqual(at(moveClipBy(p, id, -500), id), [0, 30], 'упор в начало таймлайна')
  assert.deepEqual(at(moveClipBy(p, id, 5000), id), [projectDuration(p) - 30, projectDuration(p)], 'упор в конец таймлайна')
})

test('правый край уходит за своё видео до конца таймлайна, но не дальше', () => {
  const { p, id } = scene(true)
  assert.deepEqual(at(setClipEdge(p, id, 'end', 95), id), [40.3, 95], 'в пустое место за видео')
  assert.deepEqual(at(setClipEdge(p, id, 'end', 200), id), [40.3, 200], 'на чужое видео')
  assert.deepEqual(at(setClipEdge(p, id, 'end', 9999), id), [40.3, projectDuration(p)])
  assert.deepEqual(at(setClipEdge(p, id, 'end', 10), id), [40.3, 41.3], 'не короче секунды')
})

test('внутри одного места файла рамка хранится как раньше, без краёв', () => {
  const { p, id } = scene()
  const q = setClipEdge(setClipEdge(p, id, 'start', 10), id, 'start', 45)
  assert.equal(q.clips[0].span, null)
  assert.deepEqual([q.clips[0].start, q.clips[0].end], [38.7, 64])
})

test('рамка едет за видео: и целиком, и краями по отдельности', () => {
  const { p, id } = scene()
  const q = setClipRange(p, id, 20, 60)
  // всё сдвинули на 7 с
  assert.deepEqual(at({ ...q, items: q.items.map((i) => ({ ...i, start: i.start + 7 })) }, id), [27, 67])
  // раздвинули дырку: левый край остался на своём кадре, правый уехал за вторым куском
  assert.deepEqual(at(shift(q, 'B', 10), id), [20, 70])
  // вырезали из первого куска 5–10 с и закрыли дыру: края стоят на тех же кадрах
  const cut = { ...q, items: q.items.flatMap((i) => (i.id === 'A' ? [{ ...i, out: 5 }, { ...i, id: 'A2', start: 5, in: 10 }] : [{ ...i, start: i.start - 5 }])) }
  assert.deepEqual(at(cut, id), [15, 55])
})

test('край в пустоте держит расстояние до куска', () => {
  const { p, id } = scene()
  const q = setClipRange(p, id, 34.1, 60)
  assert.deepEqual(at(q, id), [34.1, 60])
  assert.deepEqual(at({ ...q, items: q.items.map((i) => ({ ...i, start: i.start + 3 })) }, id), [37.1, 63])
})

test('кадр под краем вырезали — край встаёт на ближайший оставшийся внутри рамки', () => {
  const { p, id } = scene()
  const q = setClipRange(p, id, 20, 60)
  const cut = { ...q, items: q.items.flatMap((i) => (i.id === 'A' ? [{ ...i, out: 18 }, { ...i, id: 'A2', start: 25, in: 25 }] : [i])) }
  assert.deepEqual(at(cut, id), [25, 60])
})

test('одно и то же место файла лежит дважды: рамка остаётся на той копии, куда её поставили', () => {
  const { p, id } = scene()
  const b = p.items.find((i) => i.id === 'B')
  const two = { ...p, items: [...p.items, { ...b, id: 'B2', start: 100 }] }
  assert.deepEqual(at(setClipRange(two, id, 110, 130), id), [110, 130])
  assert.deepEqual(at(setClipRange(two, id, 50, 70), id), [50, 70])
})

test('ускоренный кусок и стоп-кадр с края рамки', () => {
  const { p, id } = scene()
  const b = p.items.find((i) => i.id === 'B')
  const q = { ...p, items: [...p.items.map((i) => (i.id === 'B' ? { ...i, speed: 2 } : i)), { ...b, id: 'F', kind: 'freeze', start: 61.4, in: 76, out: 81, speed: 1 }] }
  assert.deepEqual(at(setClipRange(q, id, 20, 50), id), [20, 50])
  assert.deepEqual(at(setClipRange(q, id, 45, 66), id), [45, 66], 'конец на стоп-кадре')
})

test('клип открывается со всем, что под рамкой; речь — со всех кусков', () => {
  const { p, id, story } = scene()
  const q = setClipRange({ ...p, words: { [story]: [{ text: 'до', start: 10, end: 11 }, { text: 'раз', start: 25, end: 26 }, { text: 'два', start: 40, end: 41 }, { text: 'после', start: 70, end: 71 }] } }, id, 20, 60)
  const s = openClipScene(q, id).scene
  assert.deepEqual(s.items.map((i) => [i.id, +i.start.toFixed(3), +itemEnd(i).toFixed(3)]), [['A', 0, 13.8], ['B', 20.1, 40], ['I', 14.5, 19.5]])
  assert.equal(clipSpeech(q, q.clips[0]), 'раз два')
})

test('рамка на одном чужом видео становится его клипом; видео убрали — серая на своём месте', () => {
  const { p, id, gta } = scene(true)
  const q = setClipRange(p, id, 200, 230)
  assert.equal(q.clips[0].mediaId, gta)
  assert.deepEqual([q.clips[0].start, q.clips[0].end], [100, 130])
  const w = setClipRange(p, id, 20, 60)
  const gone = rememberPlaces(w, deleteItems(w, ['A', 'B', 'I', 'G'], false))
  assert.deepEqual(gone.clips[0].lastAt, { start: 20, end: 60 })
})

test('«+ Клип» с курсором в дырке: 30 с от курсора', () => {
  const { p } = scene()
  const r = addClip({ ...p, clips: [] }, 34, 30)
  assert.deepEqual(at(r.p, r.id), [34, 64])
})

test('края переживают сохранение; битые отбрасываются', () => {
  const { p, id } = scene()
  const q = setClipRange(p, id, 20, 60)
  const back = sanitizeProject(JSON.parse(JSON.stringify(q)))
  assert.deepEqual(at(back, id), [20, 60])
  const bad = JSON.parse(JSON.stringify(q))
  bad.clips[0].span.from.src = 'x'
  assert.equal(sanitizeProject(bad).clips[0].span, null)
})

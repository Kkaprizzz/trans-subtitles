import test from 'node:test'
import assert from 'node:assert/strict'
import { addMedia, insertMedia, newProject, refreshMedia } from './project.ts'
import { setLoop } from './mix.ts'

// Оверлей 9 с, потом перерендерен в 9,5 с под тем же именем.
const v9 = { path: '/banner.mov', name: 'banner.mov', duration: 9, hasVideo: true, hasAudio: false, width: 1920, height: 1080, fps: 60, videoCodec: 'prores', needsPreview: true, hasAlpha: true }
const v95 = { ...v9, duration: 9.5 }

function looped() {
  const m = addMedia(newProject('t'), v9)
  const r = insertMedia(m.p, m.id, 0)
  const l = setLoop(r.p, [r.id], true)
  assert.equal(l.error, undefined)
  return { p: l.p, id: r.id, mediaId: m.id }
}

test('повторный импорт того же пути обновляет длину и тянет круг до нового конца', () => {
  const { p, id, mediaId } = looped()
  assert.deepEqual(p.items.find((i) => i.id === id).loop, { from: 0, to: 9 })
  const r = addMedia(p, v95)
  assert.equal(r.id, mediaId)
  assert.equal(r.p.media.find((m) => m.id === mediaId).duration, 9.5)
  assert.deepEqual(r.p.items.find((i) => i.id === id).loop, { from: 0, to: 9.5 })
})

test('файл стал короче: круг обрезается по новому концу', () => {
  const { p, id, mediaId } = looped()
  const next = refreshMedia(p, mediaId, { ...v9, duration: 8 })
  assert.deepEqual(next.items.find((i) => i.id === id).loop, { from: 0, to: 8 })
})

test('круг, кончавшийся не на конце файла, остаётся как был', () => {
  const { p, id, mediaId } = looped()
  const inner = { ...p, items: p.items.map((i) => (i.id === id ? { ...i, loop: { from: 1, to: 5 } } : i)) }
  const next = refreshMedia(inner, mediaId, v95)
  assert.deepEqual(next.items.find((i) => i.id === id).loop, { from: 1, to: 5 })
})

test('тот же файл — проект не пересобирается', () => {
  const { p, mediaId } = looped()
  assert.equal(refreshMedia(p, mediaId, v9), p)
})

test('нулевая длина от ffprobe старую не затирает', () => {
  const { p, mediaId } = looped()
  const next = refreshMedia(p, mediaId, { ...v9, duration: 0, fps: 30 })
  const m = next.media.find((x) => x.id === mediaId)
  assert.equal(m.duration, 9)
  assert.equal(m.fps, 30)
})

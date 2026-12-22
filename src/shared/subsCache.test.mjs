// слова субтитров не пересчитываются зря: на трёхчасовом видео это лаг на каждый шаг мыши
import test from 'node:test'
import assert from 'node:assert/strict'
import { addMedia, insertMedia, newProject, subtitleLayers, timelineWordRefs } from './project.ts'

const make = () => {
  let p = newProject('т')
  const m = addMedia(p, { path: '/a.mp4', name: 'a.mp4', duration: 100, width: 1920, height: 1080, fps: 25, hasVideo: true, hasAudio: true })
  p = insertMedia(m.p ?? m, m.id ?? (m.p ?? m).media[0].id, 0).p
  const id = p.media[0].id
  const it = p.items.find((i) => i.kind === 'media')
  const words = [0, 1, 2].map((k) => ({ id: k, text: `с${k}`, start: k * 2 + 1, end: k * 2 + 2 }))
  return { ...p, words: { [id]: words }, tracks: [{ ...p.tracks[0], id: 'st', kind: 'subs' }, ...p.tracks], items: [...p.items, { ...it, id: 'sub', kind: 'subs', trackId: 'st' }] }
}

test('куски и слова те же — слой тот же объект', () => {
  const p = make()
  const a = subtitleLayers(p)[0]
  assert.equal(a.words.length, 3)
  const moved = { ...p, items: p.items.map((i) => (i.kind === 'media' ? { ...i, start: i.start + 5 } : i)) }
  assert.equal(subtitleLayers(moved)[0], a)
})

test('кусок или слова поменялись — слой свежий, прежний не испорчен', () => {
  const p = make()
  const before = JSON.stringify(subtitleLayers(p))
  const moved = { ...p, items: p.items.map((i) => (i.kind === 'subs' ? { ...i, start: i.start + 5 } : i)) }
  assert.deepEqual(timelineWordRefs(moved).map((w) => w.start), [6, 8, 10])
  const [id] = Object.keys(p.words)
  const edited = { ...p, words: { [id]: p.words[id].map((w) => ({ ...w, text: 'новое' })) } }
  assert.deepEqual(timelineWordRefs(edited).map((w) => w.text), ['новое', 'новое', 'новое'])
  assert.equal(JSON.stringify(subtitleLayers(p)), before)
})

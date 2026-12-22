// проект из старой версии открывается в новой: связи субтитров со звуком целы или починены, остальное не тронуто
import assert from 'node:assert/strict'
import test from 'node:test'
import { adaptProject } from './adapt.ts'
import { detachAudio, setSpeed } from './mix.ts'
import { addMedia, addSubtitles, deleteItems, insertMedia, itemEnd, lostLinks, moveItem, moveItems, newProject, relinkSubs, sanitizeProject, splitAt, subsOf, trimItem, unlinkSubs } from './project.ts'

const base = () => {
  let p = addMedia(newProject('Т'), { path: '/a.mp4', name: 'a', duration: 60, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false }).p
  p = insertMedia(p, p.media[0].id, 0).p
  p = { ...p, words: { [p.media[0].id]: Array.from({ length: 50 }, (_, k) => ({ id: k, text: `с${k}`, start: k + 0.1, end: k + 0.8 })) } }
  return addSubtitles(p, [p.items[0].id])
}
const of = (p, kind) => p.items.filter((i) => i.kind === 'media' && p.tracks.find((t) => t.id === i.trackId).kind === kind).sort((a, b) => a.start - b.start)
const subs = (p) => p.items.filter((i) => i.kind === 'subs').sort((a, b) => a.start - b.start)
const detached = () => {
  const p = base()
  return detachAudio(p, of(p, 'video')[0].id).p
}
/** так связывала 0.4.0: после «Отделить звук» субтитры оставались на картинке */
const old = (p) => {
  const v = of(p, 'video')
  return { ...p, items: p.items.map((i) => (i.kind === 'subs' ? { ...i, link: (v.find((x) => x.start <= i.start && itemEnd(x) > i.start) ?? v[0]).id } : i)) }
}
const file = (p) => JSON.parse(JSON.stringify(p))
const heard = (p) => subs(p).map((s) => [s.start, itemEnd(s), !!p.items.find((i) => i.id === s.link)?.audio])

test('0.4.0: звук отделён и подрезан — субтитры переходят с немого видео на звук', async () => {
  let p = detached()
  p = old(trimItem(p, of(p, 'audio')[0].id, 'end', 50))
  const r = await adaptProject(file(p), '0.9.3')
  assert.deepEqual(heard(r.project), [[0, 50, true]])
  assert.equal(r.notes.length, 1)
  assert.equal(r.project.app, '0.9.3')
})

test('0.4.0: подрезано видео — субтитры берут весь звук', async () => {
  let p = detached()
  p = trimItem(p, of(p, 'video')[0].id, 'end', 50)
  p = old({ ...p, items: p.items.map((i) => (i.kind === 'subs' ? { ...i, out: 50 } : i)) })
  assert.deepEqual(heard((await adaptProject(file(p), '0.9.3')).project), [[0, 60, true]])
})

test('0.4.0: звук разрезан, видео целое — субтитры у каждой части', async () => {
  let p = detached()
  const s0 = subs(p)[0]
  const a = of(p, 'audio')[0]
  p = splitAt({ ...p, items: p.items.filter((i) => i.kind !== 'subs') }, 20, [a.id])
  p = { ...p, items: [...p.items, { ...s0, link: of(p, 'video')[0].id }] }
  assert.deepEqual(heard((await adaptProject(file(p), '0.9.3')).project), [[0, 20, true], [20, 60, true]])
})

test('связь потеряна, но субтитры лежат ровно под звуком — возвращается; сдвинутые и подрезанные не трогаем', async () => {
  const p = detached()
  const id = subs(p)[0].id
  assert.deepEqual(heard((await adaptProject(file(unlinkSubs(p, id)), '0.9.3')).project), [[0, 60, true]])
  const moved = await adaptProject(file(moveItem(p, id, subs(p)[0].trackId, 0.5)), '0.9.3')
  assert.deepEqual(heard(moved.project), [[0.5, 60.5, false]])
  assert.deepEqual(moved.notes, [])
  assert.deepEqual(heard((await adaptProject(file(trimItem(p, id, 'end', 40)), '0.9.3')).project), [[0, 40, false]])
})

test('шаг выполняется один раз: разгруппированное в этой версии остаётся разгруппированным', async () => {
  const p = { ...detached(), app: '0.9.3' }
  const r = await adaptProject(file(unlinkSubs(p, subs(p)[0].id)), '0.9.4')
  assert.deepEqual(heard(r.project), [[0, 60, false]])
  assert.deepEqual(r.notes, [])
})

test('целый проект не меняется', async () => {
  for (const p of [base(), detached(), splitAt(detached(), 20)]) {
    const r = await adaptProject(file(p), '0.9.3')
    const { app: _a, ...rest } = r.project
    assert.deepEqual(file(rest), file(sanitizeProject(file(p))))
    assert.deepEqual(r.notes, [])
  }
})

test('мини-таймлайн клипа чинится тоже', async () => {
  let p = detached()
  const bad = old(trimItem(p, of(p, 'audio')[0].id, 'end', 50))
  p = { ...p, clips: [{ id: 'c1', mediaId: p.media[0].id, start: 0, end: 60, title: 'к', description: '', hashtags: [], reason: '', score: null, approx: false, note: '', framing: 'crop', offsetX: 0.5, enabled: true, seq: { tracks: bad.tracks, items: bad.items, markers: [] } }] }
  const r = await adaptProject(file(p), '0.9.3')
  assert.deepEqual(heard(r.project.clips[0].seq), [[0, 50, true]])
})

test('проект из более новой версии открывается с предупреждением, битый — нет', async () => {
  assert.match((await adaptProject(file({ ...base(), app: '9.0.0' }), '0.9.3')).notes[0], /9\.0\.0/)
  assert.equal(await adaptProject({ version: 99 }, '0.9.3'), null)
})

test('кнопка «Привязать к звуку»: сдвинутые и подрезанные встают под звук', () => {
  const p = detached()
  const s = subs(p)[0]
  for (const q of [moveItem(p, s.id, s.trackId, 0.1), trimItem(p, s.id, 'end', 50), moveItem(p, s.id, s.trackId, 200), moveItems(p, [of(p, 'video')[0].id, s.id], 7, 0)]) {
    assert.deepEqual(lostLinks(p, q), [s.id])
    const r = relinkSubs(q, [s.id])
    assert.deepEqual(heard(r.p), [[0, 60, true]])
    const a = of(r.p, 'audio')[0]
    assert.equal(subs(moveItem(r.p, a.id, a.trackId, 5))[0].start, 5, 'снова едут за звуком')
  }
})

test('«Привязать к звуку» объясняет отказ, чужие субтитры не трогает', () => {
  const p = splitAt(detached(), 20)
  const [s1, s2] = subs(p)
  // вторые потеряли связь: первые остаются при своём звуке
  const r = relinkSubs(moveItem(p, s2.id, s2.trackId, 21), [s2.id])
  assert.deepEqual(heard(r.p), [[0, 20, true], [20, 60, true]])
  assert.equal(subsOf(r.p, of(r.p, 'audio')[0].id)[0].id, s1.id)
  const alone = deleteItems(unlinkSubs(p, s1.id), of(p, 'audio').map((i) => i.id), false)
  assert.match(relinkSubs(alone, [s1.id]).error, /нет звука/)
  assert.equal(relinkSubs(p, [s1.id]).p, p, 'связанные не меняются')
})

test('переезд вместе со звуком и удаление звука — не «потеря связи»', () => {
  const p = detached()
  const [a] = of(p, 'audio')
  assert.deepEqual(lostLinks(p, moveItem(p, a.id, a.trackId, 5)), [])
  assert.deepEqual(lostLinks(p, deleteItems(p, [a.id], false)), [])
})

test('отвязанные субтитры ускоренного видео не растягиваются после сохранения и открытия', () => {
  let p = base()
  p = setSpeed(p, [of(p, 'video')[0].id], 2).p
  p = unlinkSubs(p, subs(p)[0].id)
  assert.deepEqual(subs(sanitizeProject(file(p))).map((s) => [s.start, itemEnd(s)]), [[0, 30]])
})

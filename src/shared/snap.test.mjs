import assert from 'node:assert/strict'
import { addMedia, addMarker, addSubtitles, insertMedia, newProject, applyRecognized, splitAt, moveItem, NEW_TRACK } from './project.ts'
import { exceptFor, pickTarget, snapPoint, snapSpan, snapTargets } from './snap.ts'

const file = (p, name, dur) => addMedia(p, { path: `/${name}.mp4`, name, duration: dur, hasVideo: true, hasAudio: true, needsPreview: false })
let p = newProject('t')
const a = file(p, 'a', 10)
const b = file(a.p, 'b', 10)
p = insertMedia(b.p, a.id, 0).p // 0–10, дорожка 1
p = insertMedia(p, b.id, 20, NEW_TRACK).p // 20–30 на другой дорожке
const A = p.items.find((i) => i.mediaId === a.id)
const B = p.items.find((i) => i.mediaId === b.id)
assert.notEqual(A.trackId, B.trackId)

// края кусков на ДРУГОЙ дорожке притягивают
const tg = snapTargets(p, { except: [A.id] })
assert.deepEqual(snapPoint(19.8, tg, 0.5), { t: 20, hit: 20 }, 'к началу куска с другой дорожки')
assert.deepEqual(snapPoint(30.3, tg, 0.5), { t: 30, hit: 30 })
assert.deepEqual(snapPoint(15, tg, 0.5), { t: 15, hit: null }, 'вне радиуса — без привязки')

// тянутый кусок: липнет и началом, и концом
const sp = snapSpan(10.2, 9.8, tg, 0.5) // конец 20.0 → к началу B (20); начало 10.2 ничему не соседствует
assert.ok(Math.abs(sp.start + 9.8 - 20) < 1e-9 && sp.hit === 20)
assert.equal(snapSpan(50, 5, tg, 0.5).hit, null)

// ранги: край куска важнее курсора и метки, даже если они ближе
let q = addMarker(p, A.trackId, 19.95).p
const t3 = snapTargets(q, { except: [A.id], cursor: 19.9 })
assert.equal(pickTarget(19.92, t3, 0.5).t, 20, 'край куска, а не метка/курсор рядом')
// без края в радиусе — метка/курсор/рамка работают
assert.equal(pickTarget(5.1, snapTargets(q, { cursor: 5 }), 0.5).t, 5)
assert.equal(pickTarget(41.9, snapTargets(p, { clips: [{ start: 42, end: 50 }] }), 0.5).t, 42, 'рамка клипа')

// ноль
assert.equal(pickTarget(0.2, snapTargets(p, { except: [A.id] }), 0.5).t, 0)

// связанные субтитры тянутого видео не держат его на месте
let s = applyRecognized(p, a.id, 0, 10, [{ id: 0, text: 'раз', start: 1, end: 2 }])
s = addSubtitles(s, [A.id])
const ex = exceptFor(s, A.id)
assert.equal(ex.length, 2)
const withSelf = snapTargets(s, { except: [A.id] }) // субтитры не исключены
const without = snapTargets(s, { except: ex })
assert.ok(withSelf.filter((x) => x.rank === 0 && x.t === 10).length >= 1, 'без исключения субтитры дают цель на месте самого куска')
assert.ok(!without.some((x) => x.rank === 0 && x.t === 10) , 'с исключением цели на месте самого куска нет')

// слова: низший ранг, слова исключённого куска не берутся
const tw = [{ id: 0, text: 'x', start: 5, end: 5.5, mediaId: a.id, itemId: 'S1', trackId: 'T', idx: 0 }]
assert.equal(pickTarget(5.1, snapTargets(p, { words: tw }), 0.3).rank, 2)
assert.equal(pickTarget(5.1, snapTargets(p, { words: tw, except: ['S1'] }), 0.3), null)
// слово проигрывает краю куска, если оба в радиусе
const tw2 = [{ id: 0, text: 'x', start: 20.05, end: 20.4, mediaId: a.id, itemId: 'S1', trackId: 'T', idx: 0 }]
assert.equal(pickTarget(20.04, snapTargets(p, { words: tw2 }), 0.3).rank, 0)
console.log('snap.ts: все проверки прошли')

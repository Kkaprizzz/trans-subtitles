import assert from 'node:assert/strict'
import { addMedia, addSubtitles, applyRecognized, insertMedia, itemEnd, newProject, projectDuration } from './project.ts'
import { DEFAULT_PAUSE_OPTS, applyCuts, cutTotal, findCuts, isFiller } from './pauses.ts'

assert.ok(['э', 'Эм', 'эээ', 'мм', 'Хм...', 'эх'].every(isFiller), 'паразиты')
assert.ok(!['это', 'ем', 'мир', 'а', 'ну'].some(isFiller), 'обычные слова не паразиты')

const words = [
  { id: 0, text: 'раз', start: 0, end: 1 },
  { id: 1, text: 'два', start: 3, end: 4 },
  { id: 2, text: 'эм', start: 4.1, end: 4.3 },
  { id: 3, text: 'три', start: 4.4, end: 5 },
  { id: 4, text: 'четыре', start: 5.2, end: 6 }
]
let p = newProject('t')
const v = addMedia(p, { path: '/v.mp4', name: 'v', duration: 20, hasVideo: true, hasAudio: true, needsPreview: false })
const m = addMedia(v.p, { path: '/m.mp3', name: 'm', duration: 20, hasVideo: false, hasAudio: true, needsPreview: false })
p = insertMedia(m.p, v.id, 0).p
p = insertMedia(p, m.id, 0).p
p = applyRecognized(p, v.id, 0, 20, words)
p = addSubtitles(p, [p.items.find((i) => i.mediaId === v.id).id])
const video = p.items.find((i) => i.kind === 'media' && i.mediaId === v.id)
const music = p.items.find((i) => i.mediaId === m.id)

const cuts = findCuts(p, [video], DEFAULT_PAUSE_OPTS)
assert.deepEqual(cuts.map((c) => [c.kind, c.a, c.b]), [['pause', 1.15, 2.85], ['filler', 4.1, 4.3]], 'пауза с дыханием и паразит целиком; пауза 0,2 с не тронута')
assert.equal(findCuts(p, [video], { minPause: 0.15, keep: 0.05 }).filter((c) => c.kind === 'pause').length, 2, 'порог ниже — пауза 0,2 с тоже находится')
assert.equal(findCuts(p, [video], { minPause: 5, keep: 0.15 }).length, 1, 'порог выше — остаётся только паразит')

const out = applyCuts(p, cuts)
const rest = out.items.filter((i) => i.kind === 'media' && i.mediaId === v.id).sort((a, b) => a.start - b.start)
assert.equal(rest.length, 3, 'видео разрезано на три куска')
assert.ok(Math.abs(rest[0].start) < 1e-6 && Math.abs(itemEnd(rest[0]) - 1.15) < 1e-6)
assert.ok(Math.abs(rest[1].start - 1.15) < 1e-6, 'второй кусок встал вплотную: дыра закрыта')
assert.ok(Math.abs(rest[2].start - itemEnd(rest[1])) < 1e-6)
const total = rest.reduce((s, i) => s + (itemEnd(i) - i.start), 0)
assert.ok(Math.abs(total - (20 - cutTotal(cuts))) < 1e-6, 'длина уменьшилась на сумму вырезов')
const subs = out.items.filter((i) => i.kind === 'subs')
assert.equal(subs.length, 3, 'субтитры режутся вместе с видео')
assert.ok(subs.every((s) => s.link && rest.some((r) => r.id === s.link && Math.abs(r.start - s.start) < 1e-6)), 'субтитры связаны и стоят там же')
const m2 = out.items.find((i) => i.mediaId === m.id)
assert.deepEqual([m2.start, m2.out - m2.in], [music.start, music.out - music.in], 'музыка на другой дорожке не тронута')
assert.ok(projectDuration(out) >= 20 - 1e-6, 'музыка длиннее видео: длина проекта по ней')
console.log('pauses.ts: все проверки прошли')

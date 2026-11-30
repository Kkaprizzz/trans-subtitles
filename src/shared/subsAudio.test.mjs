import assert from 'node:assert/strict'
import { addMedia, addSubtitles, applyRecognized, deleteItems, insertMedia, itemEnd, moveItem, newProject, sanitizeProject, splitAt, subsOf, subsCarrier } from './project.ts'
import { attachAudio, detachAudio } from './mix.ts'

let p = newProject('t')
const m = addMedia(p, { path: '/v.mp4', name: 'v', duration: 30, hasVideo: true, hasAudio: true, needsPreview: false })
p = insertMedia(m.p, m.id, 0).p
p = applyRecognized(p, m.id, 0, 30, [{ id: 0, text: 'раз', start: 1, end: 2 }])
const V = p.items.find((i) => i.kind === 'media')
p = addSubtitles(p, [V.id])
assert.equal(subsOf(p, V.id).length, 1, 'пока звук с видео — субтитры у видео')

// отделили звук: субтитры идут за звуком
const d = detachAudio(p, V.id)
const S = d.p.items.find((i) => i.id === d.id)
assert.equal(subsOf(d.p, d.id).length, 1)
assert.equal(subsOf(d.p, V.id).length, 0)

// сдвинули звук — субтитры за ним; картинку — нет
const moved = moveItem(d.p, S.id, S.trackId, 5)
assert.equal(subsOf(moved, S.id)[0].start, 5, 'субтитры за звуком')
const picMoved = moveItem(d.p, V.id, V.trackId, 7)
assert.equal(subsOf(picMoved, S.id)[0].start, 0, 'сдвиг картинки субтитры не двигает')

// режем звук (выбран кусок звука): субтитры режутся вместе с ним
const cut = splitAt(d.p, 10, [S.id])
assert.equal(cut.items.filter((i) => i.kind === 'subs').length, 2)
assert.ok(cut.items.filter((i) => i.kind === 'subs').every((s) => s.link))

// удалили видеоряд — субтитры остались и повторяют звук
const noVideo = deleteItems(d.p, [V.id])
assert.equal(noVideo.items.filter((i) => i.kind === 'subs').length, 1)
assert.equal(subsOf(noVideo, S.id).length, 1)
// удалили звук — субтитры ушли с ним
assert.equal(deleteItems(d.p, [S.id]).items.filter((i) => i.kind === 'subs').length, 0)

// вернули звук — субтитры снова у видео
const back = attachAudio(d.p, S.id)
assert.equal(back.error, undefined)
assert.equal(subsOf(back.p, V.id).length, 1)

// кнопка «Субтитры» на видео с отделённым звуком привязывает к звуку
let q = d.p
q = { ...q, items: q.items.filter((i) => i.kind !== 'subs') }
q = addSubtitles(q, [V.id])
assert.equal(subsOf(q, S.id).length, 1, 'привязка к звуковому куску')
assert.equal(subsCarrier(q, q.items.find((i) => i.id === V.id)).id, S.id)

// старый проект: субтитры привязаны к видео без звука — при загрузке уходят к его звуку
const old = JSON.parse(JSON.stringify(d.p))
old.items.find((i) => i.kind === 'subs').link = V.id
const loaded = sanitizeProject(old)
assert.equal(subsOf(loaded, S.id).length, 1, 'миграция старой связи')
console.log('субтитры за звуком: все проверки прошли')

import assert from 'node:assert/strict'
import { addMedia, addSubtitles, applyRecognized, insertMedia, moveItems, newProject, planGroupMove, setTrack } from './project.ts'

const V = (path, duration, extra = {}) => ({ path, name: path, duration, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false, ...extra })
let p = newProject('G')
const ids = []
for (const n of ['a', 'b', 'c', 'd']) {
  const r = addMedia(p, V(`/${n}.mp4`, 4))
  p = r.p
  ids.push(r.id)
}
// a: 0–4, b: 5–9 на одной дорожке; c: 2–6 на второй (внахлёст) ; d: 20–24
let ia = insertMedia(p, ids[0], 0)
p = ia.p
let ib = insertMedia(p, ids[1], 5)
p = ib.p
let ic = insertMedia(p, ids[2], 2) // внахлёст с a → верхняя дорожка
p = ic.p
let id = insertMedia(p, ids[3], 20)
p = id.p
const it = (pp, x) => pp.items.find((i) => i.id === x)
const [A, B, C, D] = [ia.id, ib.id, ic.id, id.id]
const trackA = it(p, A).trackId
const trackC = it(p, C).trackId
assert.notEqual(trackA, trackC)

// сдвиг группы по времени: все на одну величину
let q = moveItems(p, [A, B], 1.5, 0)
assert.equal(it(q, A).start, 1.5)
assert.equal(it(q, B).start, 6.5)

// левее нуля не уходит: общий предел по самому левому
q = moveItems(p, [A, B], -10, 0)
assert.equal(it(q, A).start, 0)
assert.equal(it(q, B).start, 5, 'расстояние между кусками сохранилось')

// упирается в невыделенный кусок на той же дорожке: останавливается у него (b: 5–9, d: 20–24)
q = moveItems(p, [A, B], 50, 0)
assert.equal(it(q, B).start, 16, 'b встал вплотную к d (20 − 4)')
assert.equal(it(q, A).start, 11)

// не перепрыгивает через преграду, даже если за ней свободно: a+b, преграда d на 20–24, хотим сдвиг 30
assert.equal(planGroupMove(p, [A, B], 30, 0).dt, 11)

// сдвиг на дорожку: a и c на разных дорожках, едут вместе, порядок дорожек сохраняется
// вниз можно, только если у всех есть дорожка; у нижней дорожки нет — сдвиг урезается до 0
assert.equal(planGroupMove(p, [A, C], 0, 5).rows, 0, 'нижняя дорожка не двигается ниже, группа остаётся')

// на дорожку выше: d (20–24) свободно встаёт наверх; вместе с d сдвиг на дорожку выше a упёрся бы в c — a встаёт вплотную к c? нет: общий сдвиг по времени остаётся 0, но a на занятом месте, ищется ближайшее свободное
q = moveItems(p, [D], 0, -1)
assert.equal(it(q, D).trackId, trackC)
assert.equal(it(q, D).start, 20)
const both = planGroupMove(p, [A, D], 0, -1)
assert.equal(both.rows, -1)
const mA = both.moves.find((m) => m.id === A)
const mD = both.moves.find((m) => m.id === D)
assert.equal(mD.start - mA.start, 20, 'расстояние между a и d сохранилось')
assert.ok(mA.start >= 6 - 1e-6 || mA.start + 4 <= 2 + 1e-6, 'a не налез на c (2–6)')

// запертая дорожка: кусок на ней остаётся
const locked = setTrack(p, trackC, { locked: true })
q = moveItems(locked, [A, C], 1, 0)
assert.equal(it(q, A).start, 1)
assert.equal(it(q, C).start, 2, 'c на запертой дорожке не двинулся')

// один кусок среди выделенных в пустое место: как обычный перенос
q = moveItems(p, [D, A], 3, 0) // a упирается в b (5): общий сдвиг урезается до 1
assert.equal(it(q, D).start, 21)
assert.equal(it(q, A).start, 1)

// ничего не изменилось — тот же объект
assert.equal(moveItems(p, [A, B], 0, 0), p)

// субтитры: выделены вместе с несущим куском — связь остаётся; выделены сами — связь рвётся
let s = newProject('S')
const sm = addMedia(s, V('/s.mp4', 10))
s = sm.p
const si = insertMedia(s, sm.id, 0)
s = si.p
const words = [{ id: 0, text: 'раз', start: 0.1, end: 0.5 }, { id: 1, text: 'два', start: 1, end: 1.5 }]
s = applyRecognized(s, sm.id, 0, 10, words)
s = addSubtitles(s, [si.id])
const subItem = s.items.find((i) => i.kind === 'subs')
assert.ok(subItem, 'субтитры созданы')
{
  const withBoth = moveItems(s, [si.id, subItem.id], 2, 0)
  assert.equal(withBoth.items.find((i) => i.id === subItem.id).link, si.id, 'связь с несущим куском сохранилась')
  assert.equal(withBoth.items.find((i) => i.id === subItem.id).start, 2)
  // двигается только видео: связанные субтитры едут за ним (finish)
  const videoOnly = moveItems(s, [si.id], 3, 0)
  assert.equal(videoOnly.items.find((i) => i.id === subItem.id).start, 3)
}
console.log('groupMove: все проверки прошли')

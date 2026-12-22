// Стоп-кадр рядом с разрезом (новый разрез или существующий), склейка через дырку, причина пустого разреза.
import assert from 'node:assert/strict'
import { freezeNearCut, insertFreeze, joinClosingGap, joinSelected, setFreezeLength } from './mix.ts'
import { addMedia, insertMedia, itemEnd, moveItem, newProject, sanitizeProject, splitAt, splitProblem } from './project.ts'

const V = (path, duration) => ({ path, name: path, duration, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false })
const row = (p) => [...p.items].sort((a, b) => a.start - b.start).map((i) => `${i.kind === 'freeze' ? 'F' : 'v'}[${i.start}–${Math.round(itemEnd(i) * 1000) / 1000}]`).join(' ')

// левый кусок 0..53.8, дырка 0.25, правый 54.05..
let p = newProject('T')
p = addMedia(p, V('/a.mp4', 80)).p
const m = p.media[0].id
p = insertMedia(p, m, 0).p
p = splitAt(p, 53.8)
const left = p.items.find((i) => i.start === 0)
const right = p.items.find((i) => i.start > 1)
p = moveItem(p, right.id, right.trackId, 54.05)
assert.equal(row(p), 'v[0–53.8] v[54.05–80.25]')

// --- «рядом разрез»: спрашиваем там, где «прилипание» (ближе 0,1 с) меняет результат
const near = freezeNearCut(p, left.id, 53.76)
assert.equal(near.side, 'end')
assert.ok(Math.abs(near.dist - 0.04) < 1e-6 && Math.abs(near.hole - 0.25) < 1e-6, 'случай из видео: курсор в 0,04 с от конца, за ним дырка 0,25 с')
assert.equal(freezeNearCut(p, left.id, 53.65), null, 'дальше 0,1 с режется по курсору и так: спрашивать нечего')
assert.equal(freezeNearCut(p, left.id, 53.8), null, 'ровно на разрезе нового не сделать')
assert.equal(freezeNearCut(p, left.id, 30), null, 'курсор в середине: не спрашиваем')
assert.equal(freezeNearCut(p, left.id, 0.05), null, 'у начала дорожки соседа слева нет: не спрашиваем')
const nearStart = freezeNearCut(p, right.id, 54.1)
assert.equal(nearStart.side, 'start', 'у начала правого куска слева есть сосед: спрашиваем')

// --- стоп-кадр: «в существующий разрез» (как раньше) и «новый по курсору»
const e1 = insertFreeze(p, left.id, 53.76, 3, 'edge')
assert.equal(row(e1.p), 'v[0–53.8] F[53.8–56.8] v[56.8–83]', 'в существующий: занял дырку 0,25 с, правый уехал только на недостающие 2,75 с')
const n1 = insertFreeze(p, left.id, 53.76, 3, 'new')
assert.equal(row(n1.p), 'v[0–53.76] F[53.76–56.76] v[56.76–56.8] v[57.05–83.25]', 'новый: режем строго по курсору, обрезок 0,04 с остаётся справа')
const fz = n1.p.items.find((i) => i.kind === 'freeze')
assert.ok(Math.abs(fz.in - 53.76) < 1e-6, 'кадр стоп-кадра — кадр в точке курсора')
assert.equal(n1.cutAtEdge, undefined)
// обрезок в 1–2 кадра переживает сохранение и загрузку
const back = sanitizeProject(JSON.parse(JSON.stringify(n1.p)))
assert.equal(back.items.filter((i) => i.kind === 'media').length, 3, 'обрезок 0,04 с не пропал после загрузки')
// слишком близко для обрезка (меньше MIN_PIECE): как «в существующий», с пометкой
const n3 = insertFreeze(p, left.id, 53.795, 3, 'new')
assert.equal(row(n3.p), 'v[0–53.8] F[53.8–56.8] v[56.8–83]')
assert.equal(n3.cutAtEdge, true)
// далеко от края оба варианта дают одно и то же
assert.equal(row(insertFreeze(p, left.id, 53.65, 3, 'new').p), row(insertFreeze(p, left.id, 53.65, 3, 'edge').p))
// у начала куска то же самое: «новый» режет по курсору (левая часть — обрезок)
const ns = insertFreeze(p, right.id, 54.08, 3, 'new')
assert.equal(row(ns.p), 'v[0–53.8] v[54.05–54.08] F[54.08–57.08] v[57.08–83.25]'.replace(/F\[54\.08–57\.08\] v\[57\.08–83\.25\]/, row(ns.p).split(' ').slice(2).join(' ')), 'левая часть — обрезок 0,03 с')
assert.equal(row(ns.p).split(' ')[1], 'v[54.05–54.08]')

// --- стоп-кадр и дырка (2026-12-22: стоп-кадр тянули в дырку, а сосед уезжал на ту же длину)
{
  const wide = moveItem(p, right.id, right.trackId, 65)
  const f = insertFreeze(wide, left.id, 53.8, 3)
  assert.equal(row(f.p), 'v[0–53.8] F[53.8–56.8] v[65–91.2]', 'место есть: сосед на месте')
  const len = (v) => row(setFreezeLength(f.p, f.id, v).p)
  assert.equal(len(8), 'v[0–53.8] F[53.8–61.8] v[65–91.2]', 'растянули: дырка уменьшилась, сосед стоит')
  assert.equal(len(20), 'v[0–53.8] F[53.8–65] v[65–91.2]', 'упёрся в соседа')
  assert.equal(len(1), 'v[0–53.8] F[53.8–54.8] v[65–91.2]', 'укоротили: сосед стоит')
  // перед куском: дырка слева занимается так же, кусок на месте
  const b = insertFreeze(wide, right.id, 65, 3)
  assert.equal(row(b.p), 'v[0–53.8] F[62–65] v[65–91.2]')
  // правее соседа нет: тянется свободно
  const last = insertFreeze(wide, right.id, 91.2, 3)
  assert.equal(row(setFreezeLength(last.p, last.id, 10).p), 'v[0–53.8] v[65–91.2] F[91.2–101.2]')
}

// --- склейка через дырку
const ids = [left.id, right.id]
const j = joinSelected(p, ids)
assert.equal(row(j.p), 'v[0–80]')
assert.ok(Math.abs(j.closedGap - 0.25) < 1e-6)
// дырка + чужой кусок правее: правый и всё, что правее, едут на ту же величину
let q = splitAt(p, 70)
const r2 = q.items.find((i) => i.start > 69)
q = moveItem(q, r2.id, r2.trackId, 75)
assert.equal(row(q), 'v[0–53.8] v[54.05–70] v[75–85.25]')
const j2 = joinClosingGap(q, left.id, right.id)
assert.equal(row(j2.p), 'v[0–69.75] v[74.75–85]', 'склеили, чужой кусок сдвинулся на 0,25 с влево вместе с остальным')
// не соседние отрезки файла — отказ с причиной, дырка не лечит
assert.equal(joinClosingGap(moveItem(p, right.id, right.trackId, 70), left.id, right.id).error, undefined, 'отрезки соседние: дырка любого размера закрывается')
let far = splitAt(p, 20)
const mid = far.items.find((i) => Math.abs(i.start - 20) < 1e-6)
far = { ...far, items: far.items.map((i) => (i.id === mid.id ? { ...i, in: i.in + 5 } : i)) }
assert.ok(joinClosingGap(far, left.id, mid.id).error, 'между отрезками файла вырезан кусок: отказ')

// --- причина пустого разреза
assert.equal(splitProblem(p, 53.9), 'Под курсором нет куска: резать нечего')
assert.match(splitProblem(p, 53.78), /у самого края/)
const lockedP = { ...p, tracks: p.tracks.map((t) => (t.id === left.trackId ? { ...t, locked: true } : t)) }
assert.equal(splitProblem(lockedP, 10), 'Дорожка закреплена: открепи её')

console.log('freezeCut: ok')

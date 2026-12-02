// Что плеер держит наготове: соседи курсора на каждой дорожке и ограничение пула.
import assert from 'node:assert/strict'
import { insertFreeze } from './mix.ts'
import { AUDIO_MAX, keepSlots, neighbours, VIDEO_MAX } from './preload.ts'
import { addMedia, insertMedia, itemEnd, newProject, splitAt } from './project.ts'

const V = (path, duration) => ({ path, name: path, duration, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false })

let p = newProject('T')
p = addMedia(p, V('/a.mp4', 80)).p
const m = p.media[0].id
p = insertMedia(p, m, 0).p
p = splitAt(p, 20)
p = splitAt(p, 40)
const [a, b, c] = [...p.items].sort((x, y) => x.start - y.start)

// курсор в середине второго куска: слева и справа по одному
let near = neighbours(p, 30)
assert.deepEqual(near.map((n) => [n.item.id, n.side]), [[c.id, 'next'], [a.id, 'prev']], 'равное расстояние: сначала следующий')
assert.ok(Math.abs(near[0].want - 40) < 1e-6, 'следующий ждёт на первом кадре')
assert.ok(Math.abs(near[1].want - 19.96) < 1e-6, 'предыдущий ждёт на последнем кадре')

// ближний край идёт первым
assert.equal(neighbours(p, 21)[0].item.id, a.id)
assert.equal(neighbours(p, 39)[0].item.id, c.id)

// дальше соседа не берём: из первого куска виден только второй
assert.deepEqual(neighbours(p, 5).map((n) => n.item.id), [b.id])
// ровно на стыке: кусок, что закончился, — предыдущий
assert.deepEqual(neighbours(p, 20).map((n) => [n.item.id, n.side]), [[a.id, 'prev'], [c.id, 'next']])
// после конца: только последний
assert.deepEqual(neighbours(p, 1000).map((n) => n.item.id), [c.id])

// стоп-кадр ждёт всегда на своём кадре, с какой стороны ни подходи
const fz = insertFreeze(p, b.id, 30, 2, 'new').p
const freeze = fz.items.find((i) => i.kind === 'freeze')
const after = neighbours(fz, itemEnd(freeze) + 0.01).find((n) => n.item.id === freeze.id)
assert.equal(after.side, 'prev')
assert.equal(after.want, freeze.in)

// ограничение пула: нужное остаётся всегда, потом соседи, потом свежие из недавних
const v = (id) => ({ id, video: true })
const au = (id) => ({ id, video: false })
const recent = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((id, i) => ({ ...v(id), used: i + 1 }))
const keep = keepSlots([v('w1'), v('w2')], [v('n1'), v('n2')], recent)
assert.equal(keep.size, VIDEO_MAX)
assert.deepEqual([...keep], ['w1', 'w2', 'n1', 'n2', 'r6', 'r5'])
const many = Array.from({ length: VIDEO_MAX + 2 }, (_, i) => v(`w${i}`))
assert.equal(keepSlots(many, [v('n')], recent).size, VIDEO_MAX + 2, 'всё играющее остаётся, соседям места нет')
const mixed = keepSlots([v('w')], [au('x'), v('n')], Array.from({ length: 10 }, (_, i) => ({ ...au(`s${i}`), used: i })))
assert.equal([...mixed].filter((id) => id.startsWith('s') || id === 'x').length, AUDIO_MAX, 'звуки считаются отдельно от видео')
assert.ok(mixed.has('n'))
// один и тот же кусок не считается дважды
assert.equal(keepSlots([v('w')], [v('w')], [{ ...v('w'), used: 1 }]).size, 1)

console.log('preload: ок')

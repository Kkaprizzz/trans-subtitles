import assert from 'node:assert/strict'
import { addMedia, insertMedia, itemEnd, moveItem, newProject, projectDuration, sanitizeProject, splitItem } from './project.ts'
import { before, halfOf, joins, resolveTransitions, setTransition } from './transitions.ts'
import { gainAt } from './audio.ts'
import { buildExport } from './exportGraph.ts'
import { addEffect } from './mix.ts'
import { animExpr } from './anim.ts'

const file = (p, name, dur) => addMedia(p, { path: `/${name}.mp4`, name, duration: dur, hasVideo: true, hasAudio: true, needsPreview: false })
let p = newProject('t')
const v = file(p, 'v', 20)
p = insertMedia(v.p, v.id, 0).p
const first = p.items[0]
p = splitItem(p, first.id, 10).p
const [A, B] = [...p.items].sort((x, y) => x.start - y.start)
assert.equal(before(p, B).id, A.id, 'стык найден')
assert.deepEqual(joins(p).map((j) => [j.a, j.b, j.tr]), [[A.id, B.id, null]])

// наплыв 0,5 с: по центру шва, куски дотягиваются на 0,25 с, длина прежняя
let q = setTransition(p, B.id, { type: 'dissolve', dur: 0.5 }).p
const dur0 = projectDuration(q)
const r = resolveTransitions(q)
const ra = r.items.find((i) => i.id === A.id)
const rb = r.items.find((i) => i.id === B.id)
assert.equal(ra.out, 10.25)
assert.equal(rb.in, 9.75)
assert.equal(rb.start, 9.75)
assert.ok(Math.abs(projectDuration(r) - dur0) < 1e-6, 'длина ролика прежняя')
assert.ok(Math.abs(itemEnd(rb) - itemEnd(B)) < 1e-6, 'конец второго куска не сдвинулся')
const fin = rb.effects.find((e) => e.id === 'tr-in')
assert.ok(fin && fin.type === 'fadeIn' && fin.values.dur === 0.5, 'появление на всю длину перехода')
assert.ok(Math.abs(gainAt(ra.gain, ra.volume, 10) - 0.5) < 0.02, 'в центре шва звук первого вдвое тише')
assert.ok(Math.abs(gainAt(rb.gain, rb.volume, 10) - 0.5) < 0.02, 'в центре шва звук второго вдвое тише')
assert.equal(gainAt(ra.gain, ra.volume, 5), 1, 'вдали от шва звук не тронут')
assert.equal(q.items.find((i) => i.id === B.id).in, 10, 'исходный проект не изменён')

// через чёрное: без дотягивания
const d = resolveTransitions(setTransition(p, B.id, { type: 'dip', dur: 0.6 }).p)
const da = d.items.find((i) => i.id === A.id)
const db = d.items.find((i) => i.id === B.id)
assert.equal(da.out, 10)
assert.equal(db.in, 10)
assert.ok(da.effects.some((e) => e.type === 'fadeOut' && e.values.dur === 0.3))
assert.ok(db.effects.some((e) => e.type === 'fadeIn' && e.values.dur === 0.3))
assert.ok(gainAt(da.gain, da.volume, 10) < 0.05 && gainAt(db.gain, db.volume, 10) < 0.05, 'на шве тишина')

// запаса нет: кусок до конца файла и кусок с начала другого файла — наплыв невозможен
let z = newProject('z')
const f1 = file(z, 'f1', 10)
const f2 = file(f1.p, 'f2', 10)
z = insertMedia(f2.p, f1.id, 0).p
z = insertMedia(z, f2.id, 10).p
const zb = z.items.find((i) => i.mediaId === f2.id)
const za = z.items.find((i) => i.mediaId === f1.id)
assert.equal(halfOf(z, za, zb, { type: 'dissolve', dur: 1 }), 0)
z = setTransition(z, zb.id, { type: 'dissolve', dur: 1 }).p
assert.equal(resolveTransitions(z), z, 'без запаса проект не меняется')
assert.ok(halfOf(z, za, zb, { type: 'dip', dur: 1 }) > 0, 'через чёрное запаса не требует')

// ставить можно только на стык
const far = moveItem(q, B.id, B.trackId, 15)
assert.ok(setTransition(far, B.id, { type: 'dip', dur: 0.5 }).error, 'не на стыке — ошибка')
assert.equal(resolveTransitions(far), far, 'стык разрушен — переход молчит')
// вернули вплотную — ожил
assert.ok(resolveTransitions(moveItem(far, B.id, B.trackId, 10)) !== far)

// разрезание: правая половина перехода не получает, левая сохраняет
const cut = splitItem(q, B.id, 15).p
const halves = cut.items.filter((i) => i.mediaId === v.id).sort((x, y) => x.start - y.start)
assert.ok(halves[1].tin && halves[2].tin === null)

// файл проекта: переход переживает загрузку, мусор отбрасывается, длительность зажата
const back = sanitizeProject(JSON.parse(JSON.stringify(q)))
assert.deepEqual(back.items.find((i) => i.id === B.id).tin, { type: 'dissolve', dur: 0.5 })
const bad = JSON.parse(JSON.stringify(q))
bad.items.find((i) => i.id === B.id).tin = { type: 'zig', dur: 1 }
assert.equal(sanitizeProject(bad).items.find((i) => i.id === B.id).tin, null)
const long = JSON.parse(JSON.stringify(q))
long.items.find((i) => i.id === B.id).tin = { type: 'dip', dur: 99 }
assert.equal(sanitizeProject(long).items.find((i) => i.id === B.id).tin.dur, 2)
// экспорт: видео и звук — отдельные графы, маска прозрачности без scale2ref (он вешает ffmpeg на слое с соседями)
{
  const opts = { W: 640, H: 360, fps: 30, format: 'h264', quality: 'medium', subLayers: [], textLayers: [] }
  const withMedia = (pp) => ({ ...pp, media: pp.media.map((m) => ({ ...m, width: 640, height: 360 })) })
  const cmd = buildExport(withMedia(resolveTransitions(setTransition(p, B.id, { type: 'dissolve', dur: 1 }).p)), opts, '/o.mp4')
  const graphs = cmd.args.filter((a, i) => cmd.args[i - 1] === '-filter_complex')
  assert.equal(graphs.length, 2, 'два графа: видео и звук')
  assert.ok(!/\[\d+:a\]/.test(graphs[0]) && /amix/.test(graphs[1]), 'звук только во втором графе')
  assert.ok(!/scale2ref/.test(graphs.join(';')), 'у слоя с известным размером нет scale2ref')
  assert.match(graphs[0], /alphamerge/, 'появление второго куска идёт маской')
  // то же у обычного «Исчезновения» на куске, за которым есть другие
  const fo = buildExport(withMedia(addEffect(p, [A.id], 'fadeOut').p), opts, '/o.mp4')
  assert.ok(!/scale2ref/.test(fo.args.filter((a, i) => fo.args[i - 1] === '-filter_complex').join(';')))
  // линейный ход перехода: в середине перехода 50%
  const rb2 = resolveTransitions(setTransition(p, B.id, { type: 'dissolve', dur: 1 }).p).items.find((i) => i.id === B.id)
  const ex = animExpr(rb2, itemEnd(rb2) - rb2.start, rb2.start, 'T')
  assert.ok(ex.opacity.e && !/pow/.test(ex.opacity.e), 'линейная кривая без степени')
}

console.log('transitions.ts: все проверки прошли')

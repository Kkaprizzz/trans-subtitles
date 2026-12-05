// «Раскрытие» и «Закрытие»: открытая доля по времени, геометрия окна, резка и маска в графе экспорта
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { animAt, animExpr, noKeys, sliceEffects } from './anim.ts'
import { cleanEffects, newEffect } from './effects.ts'
import { buildExport } from './exportGraph.ts'
import { DEFAULT_FRAME } from './frame.ts'
import { revealClip, visibleBox } from './reveal.ts'
import { shapeBox, newShape } from './shape.ts'
import { addMedia, insertMedia, newProject } from './project.ts'
import { addEffect } from './mix.ts'

const fx = (type, values = {}) => {
  const e = newEffect(type)
  return { ...e, values: { ...e.values, ...values } }
}
const src = (...effects) => ({ frame: DEFAULT_FRAME, keys: noKeys(), effects })
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ''} ${a} ≠ ${b}`)

test('раскрытие: каждая форма открывает свои стороны, мягкий старт и мягкая посадка', () => {
  const sides = [['h'], ['w'], ['w', 'h'], ['r']]
  sides.forEach((open, shape) => {
    const s = src(fx('reveal', { shape, dur: 1 }))
    const w = animAt(s, 5, 0.25).win
    for (const k of ['w', 'h', 'r']) near(w[k], open.includes(k) ? 0.0625 : 1, `форма ${shape}, ${k}`)
    for (const k of open) near(animAt(s, 5, 0.5).win[k], 0.5, 'середина')
    for (const k of open) near(animAt(s, 5, 0.75).win[k], 0.9375)
    for (const k of open) near(animAt(s, 5, 0).win[k], 0, 'в начале не видно')
    assert.equal(animAt(s, 5, 1).win, undefined, 'дальше видно всё')
  })
})

test('закрытие зеркально раскрытию; вместе берётся меньшее окно', () => {
  const s = src(fx('conceal', { shape: 1, dur: 1 }))
  assert.equal(animAt(s, 5, 3.9).win, undefined)
  near(animAt(s, 5, 4.25).win.w, 0.9375)
  near(animAt(s, 5, 5).win.w, 0)
  const both = src(fx('reveal', { shape: 1, dur: 1 }), fx('conceal', { shape: 2, dur: 1 }))
  const w = animAt(both, 1, 0.25).win
  near(w.w, 0.0625)
  near(w.h, 0.9375)
})

test('резка: раскрытие остаётся у левой половины, закрытие — у правой, без скачка', () => {
  const list = [fx('reveal', { dur: 1 }), fx('conceal', { dur: 1 })]
  const left = sliceEffects(list, 4, 0, 0.4)
  const right = sliceEffects(list, 4, 0.4, 4)
  assert.deepEqual(left.map((e) => e.type), ['reveal'])
  assert.deepEqual(right.map((e) => e.type), ['reveal', 'conceal'])
  near(animAt(src(...right), 3.6, 0.1).win.h, animAt(src(...list), 4, 0.5).win.h)
  assert.deepEqual(cleanEffects(JSON.parse(JSON.stringify(right))), right)
})

test('геометрия: окно растёт из центра видимой части', () => {
  const full = { x0: 0, y0: 0, x1: 100, y1: 100 }
  const at = { W: 100, H: 100, tx: 0, ty: 0, sx: 3, sy: 3, px: 50, py: 50 }
  const vis = visibleBox(full, at)
  near(vis.x1 - vis.x0, 100 / 3, 'увеличенное втрое: в кадре треть картинки')
  const c = revealClip(full, vis, { w: 0.5, h: 1, r: 1, k: 0 })
  near(c.rect.x1 - c.rect.x0, 100 / 6)
  near(c.rect.y0, 0, 'другая сторона не обрезается')
  assert.equal(revealClip(full, vis, { w: 0, h: 1, r: 1, k: 0 }).rect, null)
  const soft = revealClip(full, vis, { w: 0.5, h: 1, r: 1, k: 1 })
  near(soft.rect.y1 - soft.rect.y0, 100 / 3, 'у скруглённого окна обе стороны по видимой части')
  near(soft.round, 100 / 12, 'радиус — половина меньшей стороны окна')
  const mirrored = visibleBox(full, { ...at, tx: 40, sx: -1 })
  assert.deepEqual([mirrored.x0, mirrored.x1], [40, 100])
  near(revealClip(full, full, { w: 1, h: 1, r: 1 - 1e-9, k: 0 }).circle.r, Math.hypot(100, 100) / 2 * (1 - 1e-9))
  const box = shapeBox({ ...newShape('rect'), x: 50, y: 50, w: 20, h: 10, rot: 90 }, 1000, 1000)
  assert.deepEqual([Math.round(box.x0), Math.round(box.x1), Math.round(box.y0), Math.round(box.y1)], [450, 550, 400, 600])
})

test('скругление: держится в начале, выпрямляется к концу, у круга и без настройки его нет', () => {
  const s = src(fx('reveal', { dur: 1, round: 40 }))
  near(animAt(s, 5, 0.25).win.k, 0.4)
  near(animAt(s, 5, 0.5).win.k, 0.4)
  assert.ok(animAt(s, 5, 0.75).win.k < 0.04, 'на трёх четвертях времени почти прямые')
  near(animAt(src(fx('reveal', { dur: 1 })), 5, 0.25).win.k, 0)
  near(animAt(src(fx('reveal', { dur: 1, round: 40, shape: 3 })), 5, 0.25).win.k, 0)
  near(animAt(src(fx('conceal', { dur: 1, round: 40 })), 5, 4.75).win.k, 0.4, 'в конце закрытия')
  assert.equal(animExpr(s, 5, 0, 'T').win.k === null, false)
  assert.equal(animExpr(src(fx('reveal', { dur: 1, round: 40, shape: 3 })), 5, 0, 'T').win.k, null)
  assert.equal(cleanEffects([{ type: 'reveal', values: { dur: 1 } }])[0].values.round, 0, 'старый проект')
})

test('экспорт: маска только у кусков с раскрытием и считается, пока что-то закрыто', () => {
  let p = newProject('R')
  p = addMedia(p, { path: '/a.mp4', name: 'a', duration: 10, hasVideo: true, hasAudio: false, width: 1280, height: 720, fps: 25, needsPreview: false }).p
  const r = insertMedia(p, p.media[0].id, 2)
  p = r.p
  const opts = { W: 1280, H: 720, fps: 30, format: 'h264', quality: 'medium', subLayers: [] }
  const graph = (q) => buildExport(q, opts, '/o.mp4').args.find((a, i, all) => all[i - 1] === '-filter_complex')
  assert.ok(!graph(p).includes('alphamerge'))
  const q = addEffect(p, [r.id], 'reveal').p
  const g = graph(q)
  assert.match(g, /color=c=white:s=2x720:r=30:d=10\.500,format=gray,setpts=PTS\+60,geq=.*:enable='lt\(t,2\.5\)',scale=1280:720:flags=neighbor\[rm0\]/)
  assert.match(g, /\[rp0\]\[rm0\]alphamerge/)
  const ex = animExpr(q.items[0], 10, 2, 'T')
  assert.equal(ex.win.w, null)
  assert.equal(ex.win.r, null)
  assert.equal(ex.win.k, null)
  const rounded = { ...q, items: q.items.map((i) => ({ ...i, effects: i.effects.map((e) => ({ ...e, values: { ...e.values, round: 50 } })) })) }
  assert.match(graph(rounded), /color=c=white:s=320x180:.*scale=1280:720:flags=bilinear,lut=.*\[rm0\]/)
})

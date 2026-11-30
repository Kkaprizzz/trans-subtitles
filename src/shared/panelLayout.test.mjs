import assert from 'node:assert/strict'
import { clampLayout, edgeCovers, gridAreas, normalizeLayout, PANEL_DEFAULT, swapPanels } from './panelLayout.ts'

// старая запись без order/cl/cr читается, размеры сохраняются
const old = normalizeLayout({ mw: 300, iw: 360, th: 280 })
assert.deepEqual(old.order, ['media', 'player', 'insp'])
assert.equal(old.mw, 300)
assert.equal(old.cl, true)
assert.equal(old.cr, true)

// мусор → умолчания; битый order → умолчание
assert.deepEqual(normalizeLayout(null), PANEL_DEFAULT)
assert.deepEqual(normalizeLayout({ order: ['media', 'media', 'insp'] }).order, ['media', 'player', 'insp'])
assert.deepEqual(normalizeLayout({ order: ['insp', 'player', 'media'], cl: false }).order, ['insp', 'player', 'media'])
assert.equal(normalizeLayout({ cl: false, mw: 'x' }).cl, false)
assert.equal(normalizeLayout({ mw: 'x' }).mw, PANEL_DEFAULT.mw)

// обмен: любая пара, размеры (mw/iw) не трогаются
assert.deepEqual(swapPanels(['media', 'player', 'insp'], 'player', 'insp'), ['media', 'insp', 'player'])
assert.deepEqual(swapPanels(['media', 'player', 'insp'], 'insp', 'media'), ['insp', 'player', 'media'])
assert.deepEqual(swapPanels(['media', 'player', 'insp'], 'media', 'media'), ['media', 'player', 'insp'])

// пределы: центру остаётся 420, боковые не уже 280, таймлайн в границах
const c = clampLayout({ ...PANEL_DEFAULT, mw: 900, iw: 900, th: 5000 }, 1600, 900)
assert.ok(c.mw >= 280 && c.iw >= 280)
assert.ok(1600 - c.mw - c.iw >= 420 - 1)
assert.ok(c.th <= 900 - 44 - 200)
assert.equal(clampLayout({ ...PANEL_DEFAULT, mw: 10, iw: 10, th: 10 }, 1600, 900).mw, 280)
// плеер на боковом месте можно тянуть шире 560
assert.ok(clampLayout({ ...PANEL_DEFAULT, order: ['player', 'media', 'insp'], mw: 900 }, 1800, 900).mw > 560)
assert.ok(clampLayout({ ...PANEL_DEFAULT, mw: 900 }, 1800, 900).mw <= 560)

// край таймлайна: у левого края закрывает, у центра — нет
assert.equal(edgeCovers('l', 10, 1600), true)
assert.equal(edgeCovers('l', 400, 1600), false)
assert.equal(edgeCovers('r', 1590, 1600), true)
assert.equal(edgeCovers('r', 1200, 1600), false)

// сетка: таймлайн под всеми тремя
let g = gridAreas(PANEL_DEFAULT)
assert.equal(g.tl, '3 / 1 / 4 / 6')
assert.equal(g.sh, '2 / 1 / 3 / 6')
assert.equal(g.media, '1 / 1 / 2 / 2')
assert.equal(g.player, '1 / 3 / 2 / 4')
assert.equal(g.insp, '1 / 5 / 2 / 6')
// левое место свободно: растянуто на всю высоту, таймлайн начинается с центра
g = gridAreas({ ...PANEL_DEFAULT, cl: false })
assert.equal(g.media, '1 / 1 / 4 / 2')
assert.equal(g.tl, '3 / 3 / 4 / 6')
assert.equal(g.sh, '2 / 3 / 3 / 6')
assert.equal(g.sv1, '1 / 2 / 3 / 3')
assert.equal(g.sv1b, '3 / 2 / 4 / 3')
assert.equal(g.insp, '1 / 5 / 2 / 6')
// только под центром; плеер слева, медиа в центре
g = gridAreas({ ...PANEL_DEFAULT, order: ['player', 'media', 'insp'], cl: false, cr: false })
assert.equal(g.player, '1 / 1 / 4 / 2')
assert.equal(g.media, '1 / 3 / 2 / 4')
assert.equal(g.insp, '1 / 5 / 4 / 6')
assert.equal(g.tl, '3 / 3 / 4 / 4')

console.log('panelLayout ok')

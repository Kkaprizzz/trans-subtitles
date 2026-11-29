import assert from 'node:assert/strict'
import { PRESETS, SAFE_ZONE, matchesPreset, presetPatch, safeWarning } from './stylePresets.ts'
import { DEFAULT_STYLE, normalizeStyle } from './timeline.ts'

assert.equal(PRESETS.length, 6)
assert.equal(new Set(PRESETS.map((p) => p.id)).size, 6, 'id уникальны')
for (const p of PRESETS) {
  const patch = presetPatch(p.style)
  for (const k of ['posY', 'blockWidth', 'customFontPath', 'customFontName']) assert.ok(!(k in patch), `${p.id}: пресет не трогает ${k}`)
  assert.ok(['word', 'highlight', 'typewriter'].includes(patch.mode), `${p.id}: режим`)
}

// применение пресета не двигает положение и ширину блока
const mine = normalizeStyle({ posY: 70, blockWidth: 60 })
const applied = { ...mine, ...presetPatch(PRESETS[1].style) }
assert.equal(applied.posY, 70)
assert.equal(applied.blockWidth, 60)
assert.equal(applied.plateOn, true)
assert.ok(matchesPreset(applied, PRESETS[1].style), 'применённый пресет распознаётся')
assert.ok(!matchesPreset(applied, PRESETS[0].style), 'другой пресет не совпадает')
assert.ok(matchesPreset(DEFAULT_STYLE, PRESETS[0].style), 'стиль по умолчанию = «Жёлтый»')

// безопасная зона
assert.equal(safeWarning(63.5), null)
assert.equal(safeWarning(100 - SAFE_ZONE.bottom), 'Ниже безопасной зоны')
assert.equal(safeWarning(8), 'Выше безопасной зоны')
console.log('stylePresets.ts: все проверки прошли')

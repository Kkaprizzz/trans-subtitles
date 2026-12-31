import assert from 'node:assert/strict'
import { PRESETS, SAFE_ZONE, matchesPreset, newProjectStyle, presetPatch, safeWarning } from './stylePresets.ts'
import { DEFAULT_STYLE, normalizeStyle } from './timeline.ts'

assert.equal(PRESETS.length, 7)
assert.equal(new Set(PRESETS.map((p) => p.id)).size, 7, 'id уникальны')
for (const p of PRESETS) {
  const patch = presetPatch(p.style)
  for (const k of ['posY', 'blockWidth', 'customFontPath', 'customFontName']) assert.ok(!(k in patch), `${p.id}: пресет не трогает ${k}`)
  assert.ok(['word', 'highlight', 'typewriter'].includes(patch.mode), `${p.id}: режим`)
}

// применение пресета не двигает положение и ширину блока
const mine = normalizeStyle({ posY: 70, blockWidth: 60 })
const preset = (id) => PRESETS.find((p) => p.id === id).style
const applied = { ...mine, ...presetPatch(preset('plate')) }
assert.equal(applied.posY, 70)
assert.equal(applied.blockWidth, 60)
assert.equal(applied.plateOn, true)
assert.ok(matchesPreset(applied, preset('plate')), 'применённый пресет распознаётся')
assert.ok(!matchesPreset(applied, preset('yellow')), 'другой пресет не совпадает')
assert.ok(matchesPreset(DEFAULT_STYLE, preset('yellow')), 'стиль по умолчанию = «Жёлтый»')

// новый проект открывается с «Мультом» на 72 %, а проект без записанного стиля остаётся жёлтым
assert.equal(PRESETS[0].id, 'cartoon')
assert.ok(matchesPreset(newProjectStyle(), preset('cartoon')))
assert.equal(newProjectStyle().posY, 72)
assert.equal(normalizeStyle(null).font, 'montserrat')

// прежний стиль и пресет прежней версии (новых полей нет) после «Мульта» возвращают прежнее поведение
const NEW_FIELDS = { keepMarks: false, punctBreak: false, maxChars: 0, holdActive: false }
for (const p of PRESETS.slice(1)) for (const [k, v] of Object.entries(NEW_FIELDS)) assert.equal(presetPatch(p.style)[k], v, `${p.id}: ${k}`)
const saved = { ...preset('karaoke') }
for (const k of Object.keys(NEW_FIELDS)) delete saved[k]
const back = { ...newProjectStyle(), ...presetPatch(normalizeStyle(saved)) }
for (const [k, v] of Object.entries(NEW_FIELDS)) assert.equal(back[k], v, `свой старый пресет: ${k}`)
assert.ok(matchesPreset(back, normalizeStyle(saved)))

// безопасная зона
assert.equal(safeWarning(63.5), null)
assert.equal(safeWarning(100 - SAFE_ZONE.bottom), 'Ниже безопасной зоны')
assert.equal(safeWarning(8), 'Выше безопасной зоны')
console.log('stylePresets.ts: все проверки прошли')

/** Стиль «Мульт»: разбивка на строки сверяется со словами серии, для которой стиль нарисован (fixtures/cartoon-words.json). */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assFontOf, buildAss, withFallback, wordBoxesAt } from './ass.ts'
import { cleanLook } from './project.ts'
import { newProjectStyle } from './stylePresets.ts'
import { buildPhrases, captionAt, displayText, normalizeStyle } from './timeline.ts'

const ref = JSON.parse(readFileSync(new URL('./fixtures/cartoon-words.json', import.meta.url), 'utf8'))
const words = ref.words.map((w, id) => ({ ...w, id }))
const style = newProjectStyle()
const pairs = (list) => list.map((p) => [p.first, p.last])

// --- строки как в серии
assert.deepEqual(pairs(buildPhrases(words, style)), pairs(ref.phrases))

// --- без знаков препинания (GigaAM их не ставит): строки делят паузы, длина и число слов
{
  const bare = words.map((w) => ({ ...w, text: w.text.replace(/[^\p{L}\p{N}-]/gu, '') }))
  const ph = buildPhrases(bare, style)
  assert.equal(ph[0].first, 0)
  assert.equal(ph.at(-1).last, bare.length - 1)
  for (const [i, p] of ph.entries()) {
    if (i > 0) assert.equal(p.first, ph[i - 1].last + 1, 'слова не теряются')
    const line = bare.slice(p.first, p.last + 1).map((w) => w.text)
    assert.ok(line.length <= 3)
    assert.ok(line.length === 1 || [...line.join(' ')].length <= 15, line.join(' '))
  }
}

// --- длина: ровно предел помещается, слово длиннее предела стоит одно
{
  const mk = (...t) => t.map((text, id) => ({ id, text, start: id, end: id + 1 }))
  const s = normalizeStyle({ mode: 'highlight', maxWords: 8, maxChars: 7 })
  assert.deepEqual(pairs(buildPhrases(mk('раз', 'два', 'три'), s)), [[0, 1], [2, 2]])
  assert.deepEqual(pairs(buildPhrases(mk('я', 'достопримечательность', 'и', 'ты'), s)), [[0, 0], [1, 1], [2, 3]])
  assert.deepEqual(pairs(buildPhrases(mk('да,', 'нет'), normalizeStyle({ mode: 'highlight' }))), [[0, 1]], 'по умолчанию знаки не рвут')
}

// --- keepMarks
for (const [from, to] of [['«Я', 'Я'], ['прячусь».', 'прячусь'], ['домой?', 'домой?'], ['сдаюсь!»', 'сдаюсь!'], ['(да)', 'да'], ['50%,', '50%'], ['100₽.', '100₽'], ['что-то', 'что-то'], ['—', '']]) {
  assert.equal(displayText(from, style), to)
}
assert.equal(displayText('домой?', { stripPunct: true, keepMarks: false }), 'домой')
assert.equal(displayText('«Я', { stripPunct: false, keepMarks: true }), '«Я', 'без stripPunct ничего не убирается')

// --- holdActive: подсветка до исчезновения строки
{
  const w = [{ id: 0, text: 'раз', start: 1, end: 1.4 }]
  const at = (s, t) => captionAt(w, buildPhrases(w, s), s, t)
  assert.equal(at(style, 1.8).active, 0)
  assert.equal(at({ ...style, holdActive: false }, 1.8).active, -1)
  assert.equal(at(style, 1.95), null, 'после hold строки нет')
}

// --- punch: первый кадр 92 %, без прозрачности и подъёма
{
  const w = [{ id: 0, text: 'раз', start: 1, end: 1.4 }]
  const phrases = buildPhrases(w, style)
  const layouts = [{ fontPx: 104, cx: 540, cy: 1382, plate: null, words: [{ idx: 0, text: 'РАЗ', x: 540, y: 1382, w: 200, h: 116 }] }]
  const metrics = { upm: 1000, winAscent: 900, winDescent: 300, ascender: 900, descender: -300 }
  const ass = buildAss({ words: w, phrases, layouts, style, W: 1080, H: 1920, fps: 30, duration: 3, font: { family: 'Russo One', weight: 400, metrics } })
  const ev = ass.split('\n').filter((l) => l.startsWith('Dialogue:'))
  assert.ok(ev[0].includes('\\fscx92\\fscy92'), ev[0])
  assert.ok(ev.at(-1).includes('\\fscx100\\fscy100'))
  assert.ok(ev.every((l) => l.includes('\\1a&H00&\\3a&H00&')), 'строка всё время непрозрачна')
  assert.ok(ev.every((l) => l.includes('\\pos(540,1382)')), 'без подъёма')
  const [b] = wordBoxesAt({ words: w, phrases, layouts, style }, 1)
  assert.deepEqual([b.x, b.y, Math.round(b.w)], [540, 1382, 184], 'рамка для щелчка идёт за буквами')
}

// --- новые поля переживают запись в настройки клипа
{
  const own = { enter: 'punch', keepMarks: true, punctBreak: true, maxChars: 15, holdActive: true }
  assert.deepEqual(cleanLook({ style: own }), { style: own })
}
// --- знаков, которых нет в Russo One, рисует Montserrat: ₽ не пропадает и в плеере
{
  const file = JSON.parse(readFileSync(new URL('../../resources/fonts/metrics.json', import.meta.url), 'utf8'))
  const font = assFontOf(file, style)
  assert.deepEqual([font.family, font.weight, font.fallback.family, font.fallback.weight], ['Russo One', 400, 'Montserrat', 900])
  assert.equal(withFallback(font, 'СТОИТ', 100), null)
  assert.match(withFallback(font, '100₽!', 100).text, /^100\{\\fnMontserrat\\b900\\fs156\.2\}₽\{\\fnRusso One\\b400\\fs120\.5\}!$/)
  assert.equal(assFontOf(file, normalizeStyle(null)).fallback, undefined, 'у остальных шрифтов запасного нет')
}
console.log('cartoon: ok')

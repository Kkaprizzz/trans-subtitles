import assert from 'node:assert/strict'
import { assAlpha, assColor, assText, assTime, buildAss, fontFit, roundedRectPath } from './ass.ts'
import { buildPhrases, DEFAULT_STYLE, normalizeStyle } from './timeline.ts'

const near = (a, b, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`)

// --- мелочи формата
assert.equal(assColor('#FFE500'), '&H00E5FF&', 'порядок BGR')
assert.equal(assColor('#000000'), '&H000000&')
assert.equal(assAlpha(1), '&H00&')
assert.equal(assAlpha(0), '&HFF&')
assert.equal(assAlpha(0.5), '&H80&')
assert.equal(assTime(0), '0:00:00.00')
assert.equal(assTime(3725.456), '1:02:05.46')
assert.equal(assText('a{b}c\\d'), 'a(b)c∖d', 'служебные символы ASS не ломают событие')
assert.match(roundedRectPath(100, 40, 10), /^m 10 0 l 90 0 b /)
assert.equal(roundedRectPath(100, 40, 0), 'm 0 0 l 100 0 100 40 0 40')
assert.match(roundedRectPath(20, 10, 50), /^m 5 0/, 'радиус не больше половины стороны')

// --- кегль: libass меряет по winAscent+winDescent; центр строки сдвигается на разницу метрик
const mont = { upm: 1000, winAscent: 1109, winDescent: 453, ascender: 968, descender: -251 }
const ff = fontFit(mont, 100)
near(ff.fs, 156.2, 1e-9, 'кегль Montserrat')
near(ff.dy, ((968 - 251 - (1109 - 453)) / 2) * 0.1, 1e-9, 'сдвиг центра')
const same = fontFit({ upm: 1000, winAscent: 900, winDescent: 300, ascender: 900, descender: -300 }, 50)
near(same.dy, 0, 1e-9, 'одинаковые метрики — без сдвига')

// --- сборка: события по отрезкам одинаковых кадров, анимация покадрово, плашка и тень на своих слоях
const words = ['раз', 'два', 'три', 'четыре'].map((text, id) => ({ id, text, start: 0.5 + id * 0.5, end: 0.9 + id * 0.5 }))
const style = normalizeStyle({ ...DEFAULT_STYLE, mode: 'highlight', maxWords: 4, plateOn: true, shadowOn: true, enter: 'pop', enterDur: 0.2, pop: 1.2 })
const phrases = buildPhrases(words, style)
assert.equal(phrases.length, 1)
const layouts = [{ fontPx: 96, cx: 540, cy: 1200, plate: { x: 200, y: 1150, w: 680, h: 100, r: 12 }, words: words.map((w, i) => ({ idx: i, text: w.text, x: 300 + i * 160, y: 1200, w: 140, h: 108 })) }]
const ass = buildAss({ words, phrases, layouts, style, W: 1080, H: 1920, fps: 30, duration: 3, font: { family: 'Montserrat', weight: 800, metrics: mont } })
assert.match(ass, /PlayResX: 1080\nPlayResY: 1920/)
const ev = ass.split('\n').filter((l) => l.startsWith('Dialogue:'))
assert.ok(ev.length > 0)
assert.ok(ev.some((l) => l.startsWith('Dialogue: 0,') && l.includes('\\p1')), 'плашка — рисунок на нижнем слое')
assert.ok(ev.some((l) => l.startsWith('Dialogue: 1,') && l.includes('\\bord0') && l.includes('\\blur')), 'тень — без обводки, на своём слое')
assert.ok(ev.some((l) => l.startsWith('Dialogue: 2,') && l.includes('\\fnMontserrat\\b800')), 'текст — шрифт и насыщенность')
// до первого слова пусто; после конца фразы + hold — пусто
const starts = ev.map((l) => l.split(',')[1])
assert.ok(starts.every((t) => t >= '0:00:00.48'), 'ничего раньше первого слова')
// покой между анимациями склеивается в длинные события, появление идёт покадрово
const textEv = ev.filter((l) => l.startsWith('Dialogue: 2,') && l.includes('}раз'))
const dur = (l) => { const [, a, b] = l.split(','); const s = (t) => { const [h, m, x] = t.split(':'); return +h * 3600 + +m * 60 + +x }; return s(b) - s(a) }
assert.ok(textEv.some((l) => dur(l) <= 0.04), 'анимация — короткие события по кадру')
assert.ok(textEv.some((l) => dur(l) >= 0.15), 'покой — одно длинное событие')
// активное слово подсвечено и увеличено на пике «попа»
assert.ok(ev.some((l) => l.includes('\\fscx120') && l.includes(assColor(style.accent))), 'пик «попа» = 120 % и цвет акцента')
// границы событий — посередине между кадрами (кадр n попадает строго внутрь)
assert.ok(ev.every((l) => { const t = l.split(',')[1]; const s = +t.split(':')[2]; return Math.abs(((s * 30) % 1) - 0.5) < 0.31 || s === 0 }), 'начала событий между кадрами')

console.log('ass: ok')

// --- окно (плеер): события только с from до duration
{
  const t = (l) => { const [h, m, x] = l.split(',')[1].split(':'); return +h * 3600 + +m * 60 + +x }
  const win = buildAss({ words, phrases, layouts, style, W: 1080, H: 1920, fps: 30, duration: 2.0, from: 1.2, font: { family: 'Montserrat', weight: 800, metrics: mont } })
  const evw = win.split('\n').filter((l) => l.startsWith('Dialogue:'))
  assert.ok(evw.length > 0 && evw.length < ev.length, 'окно меньше целого')
  assert.ok(evw.every((l) => t(l) >= 1.18), 'ничего раньше начала окна')
}
console.log('ass window: ok')

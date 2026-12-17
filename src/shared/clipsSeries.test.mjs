// Режим «Серии»: разбор ответа, точные границы подряд, строгое сравнение, весь конвейер на подставном ИИ.
import assert from 'node:assert/strict'
import { buildSegments, emptyStats } from './clips.ts'
import { analyzeClips } from './clipsAnalyze.ts'
import { autoSeriesCap, parseSeries, resolveSeries, seriesSystem } from './clipsSeries.ts'

const word = (i) => ({ id: i, text: `w${i}${i % 10 === 9 ? '.' : ''}`, start: i * 0.5, end: i * 0.5 + 0.4 })
const words = Array.from({ length: 700 }, (_, i) => word(i))
const segs = buildSegments(words)
const seg = (w) => segs.findIndex((s) => s.first <= w && s.last >= w)
const q = (a, b) => words.slice(a, b).map((w) => w.text.replace('.', '')).join(' ')
const part = (endWord, cliff = 'что он сказал') => ({ end_segment: seg(endWord), end_words: q(endWord - 3, endWord + 1), cliff })
const series = (start, ends, score = 8, title = `история ${start}`) => ({
  start_segment: seg(start),
  start_words: q(start, start + 4),
  parts: ends.map((e) => part(e)),
  score,
  title,
  reason: 'держит',
  description: 'подпись',
  hashtags: ['а', '#б']
})
const o = { minDur: 45, maxDur: 90, leadPad: 0.12, tailPad: 0.3 }

// --- разбор ответа ---
{
  const ok = series(0, [119, 239, 359])
  const r = parseSeries(JSON.stringify({ series: [ok] }), 0, segs.length - 1)
  assert.equal(r.length, 1)
  assert.equal(r[0].parts.length, 3)
  assert.deepEqual(r[0].hashtags, ['#а', '#б'])
  assert.equal(r[0].parts[0].cliff, 'что он сказал')
  assert.equal(parseSeries(JSON.stringify({ series: [series(0, [119])] }), 0, 99).length, 0, 'одна часть — не серия')
  assert.equal(parseSeries(JSON.stringify({ series: [{ ...ok, start_segment: 9999 }] }), 0, segs.length - 1).length, 0, 'чужой номер куска')
  // конец части раньше конца предыдущей обрывает цепочку: остаётся то, что до него
  const bad = { ...ok, parts: [ok.parts[0], ok.parts[1], { ...ok.parts[2], end_segment: 0 }] }
  assert.equal(parseSeries(JSON.stringify({ series: [bad] }), 0, segs.length - 1)[0].parts.length, 2)
  assert.throws(() => parseSeries('{"x":1}', 0, 5))
  assert.equal(parseSeries('```json\n{"series":[]}\n```', 0, 5).length, 0)
  assert.ok(seriesSystem(45, 90).includes('ДО развязки') && seriesSystem(45, 90).includes('от 45 до 90 секунд'))
  assert.equal(autoSeriesCap(600), 2)
  assert.equal(autoSeriesCap(4 * 3600), 6)
}

// --- границы: части идут подряд без пропусков ---
{
  const st = emptyStats()
  const raws = parseSeries(JSON.stringify({ series: [series(0, [119, 239, 359])] }), 0, segs.length - 1)
  const [c] = resolveSeries(words, segs, raws, o, st)
  assert.equal(c.parts.length, 3)
  assert.deepEqual(c.parts.map((p) => [p.firstWord, p.lastWord]), [[0, 119], [120, 239], [240, 359]], 'следующая часть начинается со слова после конца предыдущей')
  for (let k = 0; k + 1 < 3; k++) assert.ok(c.parts[k].end <= c.parts[k + 1].start + 1e-9, 'части не наезжают друг на друга')
  for (let k = 0; k + 1 < 3; k++) assert.ok(c.parts[k + 1].start - c.parts[k].end < 0.2, 'и между ними нет дыры')
  assert.deepEqual(c.parts.map((p) => p.title), ['история 0 · 1/3', 'история 0 · 2/3', 'история 0 · 3/3'])
  assert.ok(c.parts[0].reason.includes('Обрыв: что он сказал'))
  assert.equal(c.start, c.parts[0].start)
  assert.equal(c.end, c.parts[2].end)
}

// --- длина: часть вне лимита обрывает цепочку, короткая серия выбрасывается ---
{
  const st = emptyStats()
  // третья часть 200 слов = 100 с > 90 + 8: цепочка остаётся из двух частей
  const raws = parseSeries(JSON.stringify({ series: [series(0, [119, 239, 439])] }), 0, segs.length - 1)
  const [c] = resolveSeries(words, segs, raws, o, st)
  assert.equal(c.parts.length, 2)
  assert.equal(st.tooLong, 1)
  assert.equal(c.parts[1].title, 'история 0 · 2/2', 'нумерация по оставшимся частям')
  // первая часть слишком длинная — цепочки нет
  const st2 = emptyStats()
  const none = resolveSeries(words, segs, parseSeries(JSON.stringify({ series: [series(0, [299, 419])] }), 0, segs.length - 1), o, st2)
  assert.equal(none.length, 0)
  assert.equal(st2.tooLong, 1)
  // участки таймлайна: серия через дыру отбрасывается
  const st3 = emptyStats()
  const runs = [{ start: 0, end: 100 }, { start: 110, end: 400 }]
  const split = resolveSeries(words, segs, parseSeries(JSON.stringify({ series: [series(0, [119, 239])] }), 0, segs.length - 1), { ...o, runs }, st3)
  assert.equal(split.length, 0)
  assert.equal(st3.split, 1)
}

// --- весь конвейер на подставном ИИ ---
{
  // A — сильная серия из трёх частей, B — слабая из двух
  const found = [series(0, [119, 239, 359], 8, 'сильная'), series(400, [519, 639], 8, 'слабая')]
  const make = () => {
    const log = []
    const chat = async (m) => {
      const sys = m[0].content
      const user = m[m.length - 1].content
      if (sys.includes('строгий редактор')) {
        log.push('rank')
        const ids = [...user.matchAll(/\[Цепочка (\d+), (\d+):(\d+)/g)].map((x) => ({ id: Number(x[1]), t: Number(x[2]) * 60 + Number(x[3]) }))
        const score = (t) => (t < 100 ? 9 : 5)
        return { text: JSON.stringify({ verdicts: ids.sort((a, b) => score(b.t) - score(a.t)).map((x) => ({ id: x.id, score: score(x.t), why: 'x' })) }) }
      }
      if (sys.includes('сериальных нарезок')) {
        log.push('find')
        return { text: JSON.stringify({ series: found }) }
      }
      throw new Error(`неожиданный запрос: ${sys.slice(0, 40)}`)
    }
    return { chat, log }
  }
  const opts = { series: true, minDur: 45, maxDur: 90, maxClips: 2 }

  {
    const { chat, log } = make()
    const r = await analyzeClips(words, chat, opts)
    assert.deepEqual(log, ['find', 'rank'], 'поиск и одно сравнение; ни жанра, ни склейки, ни «холодного зрителя»')
    assert.equal(r.clips.length, 5, '3 + 2 клипа')
    assert.deepEqual(r.clips.map((c) => c.id), [0, 1, 2, 3, 4])
    assert.deepEqual(r.clips.map((c) => c.title), ['сильная · 1/3', 'сильная · 2/3', 'сильная · 3/3', 'слабая · 1/2', 'слабая · 2/2'])
    assert.deepEqual(r.clips.map((c) => c.score), [9, 9, 9, 5, 5], 'оценка строгого сравнения у всех частей цепочки')
    assert.ok(r.clips.every((c, k) => k === 0 || r.clips[k - 1].start <= c.start), 'по порядку времени')
    assert.equal(r.series.kept, 2)
    assert.equal(r.series.ranked, true)
    assert.deepEqual(r.notes, {})
  }
  // «Авто»: слабая серия (5 < 7) не добивает число
  {
    const { chat } = make()
    const r = await analyzeClips(words, chat, { ...opts, auto: true })
    assert.equal(r.clips.length, 3)
    assert.equal(r.series.weak, 1)
    assert.equal(r.series.kept, 1)
    assert.ok(r.clips.every((c) => c.score >= 7))
  }
  // «Своё число» 1: берётся лучшая серия целиком, а не часть
  {
    const { chat } = make()
    const r = await analyzeClips(words, chat, { ...opts, maxClips: 1 })
    assert.equal(r.clips.length, 3)
    assert.ok(r.clips[0].title.startsWith('сильная'))
  }
  // сбой сравнения не роняет поиск: остаются оценки первого поиска
  {
    const { chat } = make()
    const broken = async (m) => {
      if (m[0].content.includes('строгий редактор')) throw new Error('сеть упала')
      return chat(m)
    }
    const r = await analyzeClips(words, broken, opts)
    assert.equal(r.clips.length, 5)
    assert.equal(r.series.ranked, false)
    assert.ok(r.warnings.some((x) => x.includes('Строгое сравнение не удалось')))
  }
  // ответ ИИ не разбирается ни разу — понятная ошибка
  await assert.rejects(analyzeClips(words, async () => ({ text: 'не json' }), opts), /ни разу не вернул/)
  // отмена
  {
    const { chat } = make()
    let n = 0
    await assert.rejects(analyzeClips(words, chat, opts, undefined, () => ++n > 1), /Отменено/)
  }
}

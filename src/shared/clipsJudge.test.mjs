// Строгий отбор клипов: жанр, склейка соседних клипов, сравнение между собой, починка краёв, весь конвейер на подставном ИИ.
import assert from 'node:assert/strict'
import { buildSegments } from './clips.ts'
import { analyzeClips } from './clipsAnalyze.ts'
import { adjacentGroups, applyFix, applyMerges, elide, genreSample, packBatches, parseFixes, parseGenre, parseMerges, parseRanks } from './clipsJudge.ts'
import { normWord } from './clips.ts'

const word = (i) => ({ id: i, text: `w${i}${i % 10 === 9 ? '.' : ''}`, start: i * 0.5, end: i * 0.5 + 0.4 })
const words = Array.from({ length: 700 }, (_, i) => word(i))
const cand = (id, a, b, score = 8, extra = {}) => ({
  id,
  start: a * 0.5,
  end: b * 0.5 + 0.4,
  firstWord: a,
  lastWord: b,
  score,
  title: `клип ${id}`,
  reason: '',
  description: '',
  hashtags: [],
  overlayAt: null,
  approx: false,
  ...extra
})
const bounds = { maxDur: 60, durTolerance: 3, leadPad: 0.12, tailPad: 0.3 }

// --- разбор ответов ---
{
  assert.equal(parseGenre('{"genre":"humor"}'), 'humor')
  assert.equal(parseGenre('```json\n{"genre":"talk"}\n```'), 'talk')
  assert.equal(parseGenre('не json'), 'talk', 'непонятный ответ — разговор')
  assert.deepEqual(parseMerges('{"merges":[{"ids":[3,4],"best":4,"title":"Т"},{"ids":[5]}]}'), [{ ids: [3, 4], best: 4, title: 'Т' }])
  assert.throws(() => parseMerges('{"x":1}'))
  assert.deepEqual(
    parseRanks('{"verdicts":[{"id":2,"score":11},{"id":9,"score":5},{"id":2,"score":1},{"id":1,"score":"7"}]}', [1, 2]),
    [{ id: 2, score: 10 }, { id: 1, score: 7 }],
    'чужие и повторные id пропущены, оценка зажата в 0–10'
  )
  assert.throws(() => parseRanks('{"verdicts":[]}', [1]))
  const f = parseFixes('{"fixes":[{"id":3,"start_words":"⟦01:05⟧ w1 w2","end_words":"w9","drop":false},{"id":8}]}', [3])
  assert.deepEqual(f, [{ id: 3, startWords: 'w1 w2', endWords: 'w9', drop: false }], 'метки времени из цитаты убраны')
}

// --- вспомогательное ---
{
  assert.equal(elide('а б в', 100), 'а б в')
  const long = Array.from({ length: 200 }, (_, i) => `слово${i}`).join(' ')
  const e = elide(long, 300)
  assert.ok(e.length <= 330 && e.includes('[…]') && e.startsWith('слово0 ') && e.endsWith('слово199'))
  const b = packBatches([{ chars: 40 }, { chars: 40 }, { chars: 40 }, { chars: 500 }, { chars: 10 }], 100)
  assert.deepEqual(b.map((x) => x.length), [2, 1, 1, 1], 'одиночный элемент больше лимита идёт отдельно')
  assert.ok(genreSample(words).includes('[Отрывок 6]'))
  const groups = adjacentGroups([cand(0, 0, 39), cand(1, 40, 79), cand(2, 300, 339), cand(3, 340, 360), cand(4, 500, 520)])
  assert.deepEqual(groups.map((g) => g.map((c) => c.id)), [[0, 1], [2, 3]], 'соседи — меньше 30 с между клипами')
}

// --- склейка ---
{
  const cands = [cand(0, 0, 39), cand(1, 40, 79, 9), cand(2, 300, 339)]
  const groups = adjacentGroups(cands)
  const r = applyMerges(words, cands, groups, [{ ids: [0, 1], best: 1, title: 'Целиком' }], bounds)
  assert.equal(r.merged, 1)
  assert.equal(r.cands.length, 2)
  const m = r.cands.find((c) => c.firstWord === 0)
  assert.ok(m && m.lastWord === 79 && m.title === 'Целиком' && m.score === 9 && m.end - m.start > 39, 'одна история — один клип от начала первого до конца второго')

  // не влезает в лимит: остаётся один самый сильный, а не две половинки
  const t = applyMerges(words, cands, groups, [{ ids: [0, 1], best: 1, title: '' }], { ...bounds, maxDur: 30 })
  assert.equal(t.trimmed, 1)
  assert.deepEqual(t.cands.map((c) => c.id).sort(), [1, 2], 'остался best')

  // best не назван — берётся сильнейший по оценке
  const t2 = applyMerges(words, cands, groups, [{ ids: [0, 1], best: null, title: '' }], { ...bounds, maxDur: 30 })
  assert.deepEqual(t2.cands.map((c) => c.id).sort(), [1, 2])

  // нельзя склеивать через фрагмент на другую тему
  const three = [cand(0, 0, 19), cand(1, 20, 39), cand(2, 40, 59)]
  const g3 = adjacentGroups(three)
  const skip = applyMerges(words, three, g3, [{ ids: [0, 2], best: null, title: '' }], bounds)
  assert.equal(skip.cands.length, 3, 'через середину не склеивается')
  // чужие id и id из разных групп игнорируются
  const x = applyMerges(words, cands, groups, [{ ids: [1, 2], best: null, title: '' }, { ids: [7, 8], best: null, title: '' }], bounds)
  assert.equal(x.cands.length, 3)
  // склеенное не выходит за участок таймлайна
  const runs = [{ start: 0, end: 20 }, { start: 20, end: 400 }]
  const cut = applyMerges(words, [cand(0, 0, 19), cand(1, 41, 59)], adjacentGroups([cand(0, 0, 19), cand(1, 41, 59)]), [{ ids: [0, 1], best: 1, title: '' }], { ...bounds, runs })
  assert.equal(cut.merged, 0, 'клипы из разных участков не склеиваются')
}

// --- починка краёв ---
{
  const norm = words.map((w) => normWord(w.text))
  const c = cand(5, 200, 259)
  const o = { minDur: 10, maxDur: 60, durTolerance: 3, leadPad: 0.12, tailPad: 0.3 }
  const ok = applyFix(words, norm, c, { id: 5, startWords: 'w190 w191 w192 w193', endWords: 'w256 w257 w258 w259', drop: false }, o)
  assert.ok(ok && ok.firstWord === 190 && ok.lastWord === 259 && ok.start < 95.1 && !ok.approx, 'новое начало по цитате')
  assert.equal(applyFix(words, norm, c, { id: 5, startWords: 'w190 w191', endWords: 'w259', drop: true }, o), null, 'drop — убрать')
  assert.equal(applyFix(words, norm, c, { id: 5, startWords: 'такого нет вообще', endWords: 'w259', drop: false }, o), null, 'цитата не нашлась')
  assert.equal(applyFix(words, norm, c, { id: 5, startWords: 'w100 w101 w102', endWords: 'w259', drop: false }, o), null, 'за пределами окна вокруг клипа или длиннее лимита')
  assert.equal(applyFix(words, norm, c, { id: 5, startWords: 'w250 w251 w252', endWords: 'w253 w254 w255', drop: false }, o), null, 'короче минимума')
}

// --- весь конвейер на подставном ИИ ---
{
  const segs = buildSegments(words)
  const seg = (w) => segs.findIndex((s) => s.first <= w && s.last >= w)
  const q = (a, b) => words.slice(a, b).map((w) => w.text.replace('.', '')).join(' ')
  const raw = (a, b, score) => ({ start_segment: seg(a), start_words: q(a, a + 4), end_segment: seg(b), end_words: q(b - 3, b + 1), score, title: `клип ${a}`, reason: 'потому', description: '', hashtags: [] })
  // A и B — одна история подряд, C — отдельный номер с плохим началом, D — слабый
  const found = [raw(0, 39, 9), raw(40, 79, 9), raw(200, 259, 9), raw(400, 439, 9)]

  const make = (over = {}) => {
    const log = []
    const calls = { find: 0 }
    const chat = async (m) => {
      const sys = m[0].content
      const user = m[m.length - 1].content
      if (sys.includes('Определи жанр')) {
        log.push('genre')
        return { text: JSON.stringify({ genre: over.genre ?? 'humor' }) }
      }
      if (sys.includes('Ты монтажёр коротких вертикальных видео')) {
        log.push(`find${/юмористическое шоу/.test(sys) ? ':humor' : ''}`)
        calls.find++
        return { text: JSON.stringify({ clips: found }) }
      }
      if (sys.includes('группы фрагментов')) {
        log.push('merge')
        const ids = [...user.matchAll(/Фрагмент (\d+) /g)].map((x) => Number(x[1]))
        return { text: JSON.stringify({ merges: over.merge === false ? [] : [{ ids: ids.slice(0, 2), best: ids[1], title: 'Склейка' }] }) }
      }
      if (sys.includes('строгий редактор')) {
        log.push('rank')
        const items = [...user.matchAll(/\[Кандидат (\d+), (\d+):(\d+)/g)].map((x) => ({ id: Number(x[1]), t: Number(x[2]) * 60 + Number(x[3]) }))
        // оценка по месту: склейка в начале — 9, номер на 100-й секунде — 8, на 200-й — 5
        const score = (t) => (t < 20 ? 9 : t < 150 ? 8 : 5)
        return { text: JSON.stringify({ verdicts: items.sort((a, b) => score(b.t) - score(a.t)).map((x) => ({ id: x.id, score: score(x.t), why: 'x' })) }) }
      }
      if (sys.includes('зритель, который листает')) {
        log.push('cold')
        const ids = [...user.matchAll(/\[Ролик (\d+),/g)].map((x) => ({ id: Number(x[1]), text: user.split(`[Ролик ${x[1]},`)[1] }))
        // плох тот, чей текст начинается со слова w200 (до починки)
        return { text: JSON.stringify({ verdicts: ids.map((x) => (/^[^\n]*\n\s*w200 /.test(x.text) ? { id: x.id, ok: false, issue: 'не ясно, о чём речь', fix: 'начать раньше' } : { id: x.id, ok: true })) }) }
      }
      if (sys.includes('Передвинь границы')) {
        log.push('repair')
        const id = Number(/\[Ролик (\d+)\]/.exec(user)[1])
        if (over.repair === 'drop') return { text: JSON.stringify({ fixes: [{ id, drop: true }] }) }
        return { text: JSON.stringify({ fixes: [{ id, start_words: 'w190 w191 w192 w193', end_words: 'w256 w257 w258 w259', drop: false }] }) }
      }
      throw new Error(`неожиданный запрос: ${sys.slice(0, 40)}`)
    }
    return { chat, log, calls }
  }
  const opts = { minDur: 10, maxDur: 60, maxClips: 3, coldViewer: true, judge: true }

  // 1. полный путь: жанр → поиск → склейка A+B → сравнение → зритель → починка C → проверка
  {
    const { chat, log } = make()
    const r = await analyzeClips(words, chat, opts)
    assert.deepEqual(log, ['genre', 'find:humor', 'merge', 'rank', 'cold', 'repair', 'cold'], 'порядок шагов')
    assert.equal(r.judge.genre, 'humor')
    assert.equal(r.judge.merged, 1)
    assert.equal(r.judge.fixed, 1)
    assert.equal(r.judge.removed, 0)
    assert.equal(r.clips.length, 3)
    const first = r.clips[0]
    assert.ok(first.firstWord === 0 && first.lastWord === 79 && first.score === 9, 'A и B склеены в один клип')
    assert.ok(r.clips[1].firstWord === 190 && r.clips[1].lastWord === 259, 'начало C поправлено')
    assert.equal(r.clips[2].firstWord, 400)
    assert.deepEqual(r.clips.map((c) => c.id), [0, 1, 2])
    assert.deepEqual(r.notes, {})
  }

  // 2. «Авто»: слабый клип (оценка 5 < 7) отсеивается и не добивает число
  {
    const { chat } = make()
    const r = await analyzeClips(words, chat, { ...opts, auto: true })
    assert.equal(r.clips.length, 2)
    assert.equal(r.judge.weak, 1)
    assert.equal(r.stats.weak, 1)
    assert.ok(r.clips.every((c) => c.score >= 7))
  }

  // 3. починить нельзя — клип убирается, а не остаётся с обрывом
  {
    const { chat, log } = make({ repair: 'drop' })
    const r = await analyzeClips(words, chat, opts)
    assert.equal(r.judge.removed, 1)
    assert.equal(r.clips.length, 2)
    assert.ok(r.clips.every((c) => c.firstWord !== 200))
    assert.equal(log.filter((x) => x === 'cold').length, 1, 'нечего проверять повторно — второй проверки нет')
  }

  // 4. сбой запроса на шаге не роняет отбор
  {
    const { chat } = make()
    const broken = async (m) => {
      if (m[0].content.includes('строгий редактор')) throw new Error('сеть упала')
      return chat(m)
    }
    const r = await analyzeClips(words, broken, opts)
    assert.ok(r.clips.length > 0)
    assert.ok(r.warnings.some((x) => x.includes('Строгое сравнение не удалось')), 'предупреждение вместо падения')
  }

  // 5. отмена
  {
    const { chat } = make()
    let n = 0
    await assert.rejects(analyzeClips(words, chat, opts, undefined, () => ++n > 6), /Отменено/)
  }

  // 6. без строгого отбора всё работает как раньше (нет запросов про жанр и сравнение)
  {
    const { chat, log } = make()
    const r = await analyzeClips(words, chat, { ...opts, judge: false, coldViewer: false })
    assert.deepEqual(log, ['find'])
    assert.ok(r.clips.length > 0 && r.judge === undefined)
  }
}

console.log('clipsJudge.ts: строгий отбор — все проверки прошли')

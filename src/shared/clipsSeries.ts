/**
 * Режим «Серии»: одна история режется на 2–5 роликов подряд, каждый кончается на крючке (до ответа), чтобы зритель
 * пошёл искать продолжение. Это отдельная ветка рядом с обычной «Нарезкой» (законченные мини-сюжеты): её промпты
 * и логика сюда не заходят. Сеть передаётся снаружи (chat), поэтому всё тестируется.
 */
import { findQuote, mmss, normWord, padBounds, runIndexOf, type ClipCandidate, type FinalizeStats, type Run, type Segment, type TextWindow } from './clips.ts'
import type { Chat } from './clipsAnalyze.ts'
import { askJson, elide, packBatches } from './clipsJudge.ts'
import type { ChatMessage } from './clipsPrompt.ts'
import type { Word } from './types.ts'

type Usage = { prompt: number; completion: number }

/** Длина одной части по умолчанию, с. */
export const SERIES_MIN = 45
export const SERIES_MAX = 90
/** Частей в цепочке. */
export const SERIES_MIN_PARTS = 2
export const SERIES_MAX_PARTS = 5
/** Больше стольких цепочек «Авто» не отдаёт: не больше одной на 10 минут видео, от 2 до 12. */
export const AUTO_MAX_SERIES = 12
export const autoSeriesCap = (seconds: number): number => Math.min(AUTO_MAX_SERIES, Math.max(2, Math.floor(seconds / 600)))
/** «Авто» отбрасывает только цепочки с оценкой ниже этой: это явный мусор (порога «сильных» у серий нет). */
export const SERIES_MIN_SCORE = 3
/** Насколько часть может выйти за лимиты длины, с. */
const TOLERANCE = 8
/** Общий список цепочек, из которого строгое сравнение выберет лучшие. */
const POOL_MAX = 36

// --- промпты ---

export const seriesSystem = (minDur: number, maxDur: number): string => `Ты монтажёр сериальных нарезок для коротких вертикальных видео (Shorts, Reels, TikTok). Работаешь с расшифровкой русскоязычного видео: подкаст, шоу, интервью, фильм или сериал (только то, что говорят). Нужно нарезать видео «по сериям»: одна история, спор или тема режется на ${SERIES_MIN_PARTS}–${SERIES_MAX_PARTS} роликов подряд, и каждый ролик кончается на самом интересном, ДО ответа. Зритель досмотрел и пошёл на профиль искать продолжение.

Расшифровка машинная: без знаков препинания и заглавных букв, с ошибками распознавания, реплики разных людей не разделены. Она разбита на куски вида «[S12 03:05-03:21] текст»: S12 — номер куска, дальше время его начала и конца в записи. Границы кусков случайные и могут проходить посреди фразы.

Цепочка — непрерывный отрезок видео без пропусков: часть 2 начинается сразу после конца части 1, часть 3 сразу после части 2. Поэтому для цепочки указывай начало первой части и конец каждой части.

Правила цепочки:
- Начало первой части цепляет с первой секунды: сильная фраза (вопрос, неожиданное утверждение, конфликт, признание), из которой незнакомому зрителю сразу ясно, о чём и о ком речь. Не начинай со слов «ну», «так вот», приветствия, отсылки к сказанному раньше («как я говорил», «он», «это» без пояснения).
- Каждая часть кончается на полной фразе, но ДО развязки: вопрос задан, а ответа ещё нет; признание сделано, а подробностей нет; в споре сказана провокация, а реакции нет; «и тогда он сказал…», а что сказал, будет дальше. Не обрывай на полуслове.
- Не заканчивай часть на выводе, итоге, финальной шутке, благодарности, прощании или вялой фразе: там зрителю нечего искать дальше.
- Каждая следующая часть должна начинаться интересно (ответ, поворот, новый удар), а не с болтовни: подбирай конец предыдущей так, чтобы после него шла сильная фраза.
- Длина каждой части от ${minDur} до ${maxDur} секунд по таймкодам кусков. Частей от ${SERIES_MIN_PARTS} до ${SERIES_MAX_PARTS}; сначала реши, сколько частей даёт история, и не растягивай слабое.
- Вся цепочка — ОДНА история, один спор или одна тема от начала до конца. Не склеивай в цепочку разные вопросы, разные шутки или номера, разные сюжеты: если часть начинается с нового вопроса, нового гостя или новой темы, это уже другая цепочка (или конец этой). Нет истории, которая тянется на несколько частей, — не предлагай цепочку.
- Цепочки не пересекаются между собой.

Не выбирай: представление гостей, рекламные интеграции, организационные фразы, подводки, пустую болтовню.

Копируй слова ДОСЛОВНО из текста, как они записаны, включая ошибки распознавания; не исправляй и не пересказывай.

Ответ — только JSON, без пояснений вокруг:
{"series":[{"start_segment":12,"start_words":"а ты знаешь почему","parts":[{"end_segment":19,"end_words":"и вот тогда он мне говорит","cliff":"что он сказал — до 12 слов"},{"end_segment":27,"end_words":"...","cliff":"..."}],"score":8,"title":"...","reason":"...","description":"...","hashtags":["...","..."]}]}

Поля:
- start_segment, start_words: где начинается первая часть (первые 4–6 слов);
- parts: части по порядку; end_segment, end_words — где часть кончается (последние 4–6 слов); cliff — что остаётся неизвестным после конца части;
- score: от 1 до 10, насколько цепочка заставит незнакомого зрителя смотреть часть за частью и искать продолжение; 7 и выше — только если действительно хочется узнать, чем кончилось;
- title: до 60 символов, цепляющий заголовок всей истории без обмана и без номера части, нормальным русским языком;
- reason: одна фраза, чем эта история держит;
- description: 1–2 предложения для подписи под видео;
- hashtags: 3–6 хэштегов на русском, без символа #.

Если в этой части выпуска нет подходящих историй, верни {"series":[]}. Используй только номера кусков и слова из текста, ничего не выдумывай.`

export function seriesUser(w: TextWindow, total: number, count: number): string {
  const part = total > 1 ? `Это часть ${w.index + 1} из ${total} длинного выпуска, куски S${w.firstSeg}–S${w.lastSeg}. ` : ''
  return `${part}Найди до ${count} самых сильных цепочек. Их потом строго сравнят между собой, поэтому предлагай только то, что считаешь хорошим: если в этой части ничего достойного нет, верни меньше или {"series":[]}.\n\n${w.text}`
}

export const seriesRankSystem = (): string => `Ты строгий редактор сериальных нарезок для коротких вертикальных видео (Shorts, Reels, TikTok). Тебе показывают цепочки: одна история разрезана на ролики подряд, и каждый ролик обрывается на крючке, чтобы зритель пошёл искать продолжение. Оцени КАЖДУЮ цепочку так, как её оценил бы незнакомый зритель из ленты, который не знает остального видео.

Что смотреть:
- начало первой части (первые две-три фразы): цепляет ли с первой секунды, ясно ли без контекста, о чём и о ком речь; пустые слова, приветствие или отсылка к неизвестному — слабо;
- конец каждой части: остаётся ли вопрос, ответ на который очень хочется узнать; если часть кончается итогом, выводом, шуткой-развязкой, прощанием или просто вяло — слабо;
- начало каждой следующей части: сразу сильное, а не болтовня;
- сама история: стоит ли идти за продолжением; все части должны быть про одно и то же, а цепочка из разных вопросов, шуток или сюжетов подряд не получает больше 4.

Шкала жёсткая, оценки ставь с разбросом:
- 9–10: исключительное, смотрят всё подряд и идут искать продолжение; на десять цепочек не больше одной такой;
- 7–8: сильное, часть за частью держит;
- 5–6: нормальное, но крючки слабые или история проходная;
- 1–4: слабое: непонятно без контекста, обрыв ничего не обещает, болтовня.
Большинство цепочек заслуживает 4–6.

Перечисли ВСЕ цепочки от лучшей к худшей. Ответ — только JSON: {"verdicts":[{"id":3,"score":8,"why":"до 12 слов"}]}.`

// --- разбор ответа ---

export interface RawPart {
  endSeg: number
  endWords: string
  cliff: string
}

export interface RawSeries {
  startSeg: number
  startWords: string
  parts: RawPart[]
  score: number
  title: string
  reason: string
  description: string
  hashtags: string[]
}

function jsonObject(text: string): unknown {
  const t = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)
  const body = fenced ? fenced[1] : t
  const a = body.indexOf('{')
  const b = body.lastIndexOf('}')
  if (a === -1 || b <= a) throw new Error('в ответе нет JSON')
  return JSON.parse(body.slice(a, b + 1))
}

const clip = (s: unknown, max: number): string => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').slice(0, max) : '')
const quote = (s: unknown): string => clip(Array.isArray(s) ? s.filter((x) => typeof x === 'string').join(' ') : s, 200)
const asInt = (x: unknown): number | null => {
  if (typeof x === 'number' && Number.isInteger(x)) return x
  if (typeof x === 'string' && /^\s*\d+\s*$/.test(x)) return Number(x)
  return null
}

/** Разбор ответа ИИ. Бросает, если JSON не разобрался (вызывающий повторит запрос); битые цепочки молча отбрасывает. */
export function parseSeries(text: string, lo: number, hi: number): RawSeries[] {
  const root = jsonObject(text) as { series?: unknown }
  if (!Array.isArray(root.series)) throw new Error('в JSON нет списка series')
  const out: RawSeries[] = []
  for (const item of root.series) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const a = asInt(r.start_segment)
    if (a === null || a < lo || a > hi || !Array.isArray(r.parts)) continue
    const parts: RawPart[] = []
    let prev = a
    for (const p of r.parts) {
      if (!p || typeof p !== 'object') break
      const q = p as Record<string, unknown>
      const e = asInt(q.end_segment)
      // конец части не раньше конца предыдущей и в пределах окна; дальше цепочку не читаем
      if (e === null || e < prev || e > hi) break
      parts.push({ endSeg: e, endWords: quote(q.end_words), cliff: clip(q.cliff, 160) })
      prev = e
      if (parts.length >= SERIES_MAX_PARTS) break
    }
    if (parts.length < SERIES_MIN_PARTS) continue
    const score = typeof r.score === 'number' && Number.isFinite(r.score) ? Math.min(10, Math.max(0, r.score)) : 5
    const tags = Array.isArray(r.hashtags) ? r.hashtags : []
    const hashtags = [
      ...new Set(
        tags
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.replace(/[#\s]+/g, '').slice(0, 30))
          .filter(Boolean)
          .map((x) => `#${x}`)
      )
    ].slice(0, 8)
    out.push({ startSeg: a, startWords: quote(r.start_words), parts, score, title: clip(r.title, 80), reason: clip(r.reason, 300), description: clip(r.description, 400), hashtags })
  }
  return out
}

// --- точные границы ---

export interface Chain {
  id: number
  score: number
  title: string
  reason: string
  description: string
  hashtags: string[]
  /** секунды от начала файла: начало первой части и конец последней */
  start: number
  end: number
  /** части по порядку, id внутри — порядковый номер части в цепочке (с нуля) */
  parts: Array<ClipCandidate & { cliff: string }>
}

export interface ResolveOpts {
  minDur: number
  maxDur: number
  leadPad: number
  tailPad: number
  mediaDuration?: number
  runs?: Run[]
}

/**
 * Превращает ответ ИИ в цепочки с точными границами. Часть k+1 начинается со слова после конца части k, поэтому
 * цепочка идёт подряд без пропусков; там, где между частями тишина, она делится пополам или срезается. Часть вне
 * лимита длины обрывает цепочку (остаётся то, что до неё); короче двух частей цепочка выбрасывается.
 */
export function resolveSeries(words: Word[], segs: Segment[], raws: RawSeries[], o: ResolveOpts, st: FinalizeStats): Chain[] {
  const norm = words.map((w) => normWord(w.text))
  const runs = o.runs && o.runs.length > 0 ? o.runs : null
  const runOf = runs ? runIndexOf(words, runs) : null
  const near = (seg: number): [number, number] => [segs[Math.max(0, seg - 1)].first, segs[Math.min(segs.length - 1, seg + 1)].last]
  const chains: Chain[] = []

  for (const r of raws) {
    if (r.startSeg < 0 || r.startSeg >= segs.length) {
      st.broken++
      continue
    }
    const s = r.startWords ? findQuote(norm, ...near(r.startSeg), r.startWords) : null
    let first = s ? s.first : segs[r.startSeg].first
    const spans: Array<{ first: number; last: number; approx: boolean; cliff: string }> = []
    for (const p of r.parts) {
      if (p.endSeg < 0 || p.endSeg >= segs.length || first >= words.length) break
      const e = p.endWords ? findQuote(norm, ...near(p.endSeg), p.endWords) : null
      const last = e ? e.last : segs[p.endSeg].last
      if (last <= first) break
      const dur = words[last].end - words[first].start
      if (dur > o.maxDur + TOLERANCE) {
        st.tooLong++
        break
      }
      if (dur < o.minDur - TOLERANCE) {
        st.tooShort++
        break
      }
      spans.push({ first, last, approx: !e || (spans.length === 0 && !s), cliff: p.cliff })
      first = last + 1
    }
    if (spans.length < SERIES_MIN_PARTS) {
      st.broken++
      continue
    }
    const run = runOf && runs ? runs[runOf[spans[0].first]] : null
    if (runOf && (runOf[spans[0].first] < 0 || runOf[spans[0].first] !== runOf[spans[spans.length - 1].last])) {
      st.split++
      continue
    }

    const bounds = spans.map((sp) => padBounds(words, sp.first, sp.last, o, run ?? null))
    // соседние части не наезжают друг на друга: граница — середина общего зазора
    for (let k = 0; k + 1 < bounds.length; k++) {
      if (bounds[k].end > bounds[k + 1].start) {
        const m = Math.round(((bounds[k].end + bounds[k + 1].start) / 2) * 1000) / 1000
        bounds[k].end = m
        bounds[k + 1].start = m
      }
    }
    const n = spans.length
    const parts = spans.map((sp, k) => {
      if (sp.approx) st.approx++
      return {
        id: k,
        start: bounds[k].start,
        end: bounds[k].end,
        firstWord: sp.first,
        lastWord: sp.last,
        score: r.score,
        title: `${r.title} · ${k + 1}/${n}`,
        reason: sp.cliff ? `${r.reason}${r.reason ? '. ' : ''}Обрыв: ${sp.cliff}` : r.reason,
        description: r.description,
        hashtags: r.hashtags,
        overlayAt: null,
        approx: sp.approx,
        cliff: sp.cliff
      }
    })
    chains.push({ id: 0, score: r.score, title: r.title, reason: r.reason, description: r.description, hashtags: r.hashtags, start: parts[0].start, end: parts[n - 1].end, parts })
  }
  return chains.map((c, id) => ({ ...c, id }))
}

/** Оставляет цепочки, которые не пересекаются с более сильными (список по убыванию оценки). */
export function dropOverlappingChains(list: Chain[], maxOverlap: number): Chain[] {
  const kept: Chain[] = []
  for (const c of list) {
    const clash = kept.some((k) => Math.min(k.end, c.end) - Math.max(k.start, c.start) > maxOverlap * Math.min(k.end - k.start, c.end - c.start))
    if (!clash) kept.push(c)
  }
  return kept
}

// --- строгое сравнение ---

const textOf = (words: Word[], first: number, last: number): string =>
  words
    .slice(first, last + 1)
    .map((w) => w.text)
    .join(' ')

export function seriesRankUser(items: Array<{ id: number; start: number; parts: Array<{ seconds: number; text: string }> }>): string {
  return items
    .map((c) => `[Цепочка ${c.id}, ${mmss(c.start)}, частей: ${c.parts.length}]\n${c.parts.map((p, k) => `Часть ${k + 1} (${p.seconds} с): ${p.text}`).join('\n')}`)
    .join('\n\n')
}

function parseRanks(text: string, ids: number[]): Array<{ id: number; score: number }> {
  const root = jsonObject(text) as { verdicts?: unknown }
  if (!Array.isArray(root.verdicts)) throw new Error('в JSON нет списка verdicts')
  const known = new Set(ids)
  const seen = new Set<number>()
  const out: Array<{ id: number; score: number }> = []
  for (const v of root.verdicts) {
    if (!v || typeof v !== 'object') continue
    const r = v as Record<string, unknown>
    const id = asInt(r.id)
    const score = typeof r.score === 'number' ? r.score : typeof r.score === 'string' && r.score.trim() !== '' ? Number(r.score) : NaN
    if (id === null || !Number.isFinite(score) || !known.has(id) || seen.has(id)) continue
    seen.add(id)
    out.push({ id, score: Math.min(10, Math.max(0, score)) })
  }
  if (out.length === 0) throw new Error('в ответе нет ни одной оценки')
  return out
}

/** Оценивает цепочки заново и строго, всеми вместе (при нехватке места — партиями); результат по убыванию оценки. */
export async function rankChains(words: Word[], chains: Chain[], chat: Chat, budget: number, usage: Usage): Promise<Chain[]> {
  const cap = Math.max(900, Math.floor(budget / 4))
  const items = chains.map((c) => {
    const each = Math.max(500, Math.floor(cap / c.parts.length))
    const parts = c.parts.map((p) => ({ seconds: Math.round(p.end - p.start), text: elide(textOf(words, p.firstWord, p.lastWord), each) }))
    return { c, parts, chars: parts.reduce((n, p) => n + p.text.length + 30, 60) }
  })
  const place = new Map<number, { score: number; key: number }>()
  for (const batch of packBatches(items, budget)) {
    const r = await askJson(
      chat,
      [
        { role: 'system', content: seriesRankSystem() },
        { role: 'user', content: seriesRankUser(batch.map((b) => ({ id: b.c.id, start: b.c.start, parts: b.parts }))) }
      ],
      (t) => parseRanks(t, batch.map((b) => b.c.id)),
      usage
    )
    r.forEach((v, k) => place.set(v.id, { score: v.score, key: k / Math.max(1, batch.length) }))
  }
  return chains
    .map((c) => ({ ...c, score: place.get(c.id)?.score ?? 0 }))
    .sort((a, b) => b.score - a.score || (place.get(a.id)?.key ?? 1) - (place.get(b.id)?.key ?? 1) || a.start - b.start)
}

// --- весь режим ---

// --- начало первой части: «холодный зритель» и починка ---

export const seriesStartSystem = (): string => `Ты зритель, который листает ленту коротких видео. Ты не слышал остального видео и не знаешь его участников. Тебе показывают первые фразы первого ролика каждой серии (машинная расшифровка, без знаков препинания). Для каждой серии реши, зацепит ли такое начало с первой секунды и понятно ли оно без контекста.

Проблемы, которые нужно ловить: из начала не ясно, о чём и о ком речь; фраза ссылается на то, чего не было в ролике («она говорит», «этот человек», «как я уже сказал») без пояснения, кто это; в начале пустые слова («ну», «так вот», приветствие, благодарность); начало — середина чужой реплики. Конец ролика не оценивай: он нарочно обрывается.

Ответ — только JSON: {"verdicts":[{"id":3,"ok":false,"issue":"не ясно, кто «она» и о чём спор","fix":"начать раньше, с фразы, где называется тема"}]}. id — номер серии из запроса. ok=true, если начало цепляет и понятно; тогда issue и fix пустые. issue — одна короткая фраза по-русски; fix — один совет, как поправить начало.`

const CTX_BEFORE = 120
const START_WORDS = 70
const MARK = /⟦[^⟧]*⟧/g

/** Слова вокруг начала с метками времени ⟦мм:сс⟧ через каждые 10 слов. */
function context(words: Word[], from: number, to: number): string {
  const out: string[] = []
  for (let i = from; i <= to; i++) {
    if ((i - from) % 10 === 0) out.push(`⟦${mmss(words[i].start)}⟧`)
    out.push(words[i].text)
  }
  return out.join(' ')
}

/** Подсказки зрителя по серии: только у тех, чьё начало он забраковал. */
export function parseStartVerdicts(text: string, ids: number[]): Map<number, string> {
  const root = jsonObject(text) as { verdicts?: unknown }
  if (!Array.isArray(root.verdicts)) throw new Error('в JSON нет списка verdicts')
  const known = new Set(ids)
  const out = new Map<number, string>()
  for (const v of root.verdicts) {
    if (!v || typeof v !== 'object') continue
    const r = v as Record<string, unknown>
    const id = asInt(r.id)
    if (id === null || !known.has(id) || r.ok === true) continue
    const issue = clip(r.issue, 200)
    if (!issue) continue
    const fix = clip(r.fix, 200)
    out.set(id, fix ? `${issue}. ${fix}` : issue)
  }
  return out
}

async function checkStarts(words: Word[], chains: Chain[], chat: Chat, budget: number, usage: Usage): Promise<Map<number, string>> {
  const items = chains.map((c) => {
    const p = c.parts[0]
    const text = words.slice(p.firstWord, Math.min(p.lastWord, p.firstWord + START_WORDS - 1) + 1).map((w) => w.text).join(' ')
    return { c, text: `[Серия ${c.id}]\n${text}`, chars: text.length + 20 }
  })
  const notes = new Map<number, string>()
  for (const batch of packBatches(items, budget)) {
    const r = await askJson(
      chat,
      [
        { role: 'system', content: seriesStartSystem() },
        { role: 'user', content: batch.map((b) => b.text).join('\n\n') }
      ],
      (t) => parseStartVerdicts(t, batch.map((b) => b.c.id)),
      usage
    )
    for (const [id, note] of r) notes.set(id, note)
  }
  return notes
}

export const seriesRepairSystem = (minDur: number, maxDur: number): string => `Ты монтажёр сериальных нарезок. Первый ролик серии вырезан из длинного видео, и его начало не цепляет или непонятно без контекста. Передвинь ТОЛЬКО НАЧАЛО ролика: конец менять нельзя. Тебе дан текст вокруг начала до конца ролика (машинная расшифровка без знаков препинания); метки ⟦мм:сс⟧ показывают время, в ответе их не повторяй.

Верни start_words — первые 4–6 слов нового начала, ДОСЛОВНО из текста. Новое начало — сильная фраза, из которой незнакомому зрителю сразу ясно, о чём и о ком речь: тезис, вопрос, конфликт, признание; не «ну», не «так вот», не ответ на вопрос, которого зритель не слышал. Начало может быть раньше или позже нынешнего. Длина ролика после правки (до его прежнего конца) — от ${minDur} до ${maxDur} секунд по меткам. Если нормально поправить нельзя, верни "drop":true.

Ответ — только JSON: {"fixes":[{"id":3,"start_words":"...","drop":false}]}.`

export interface StartFix {
  id: number
  startWords: string
  drop: boolean
}

export function parseStartFixes(text: string, ids: number[]): StartFix[] {
  const root = jsonObject(text) as { fixes?: unknown }
  if (!Array.isArray(root.fixes)) throw new Error('в JSON нет списка fixes')
  const known = new Set(ids)
  const out: StartFix[] = []
  for (const f of root.fixes) {
    if (!f || typeof f !== 'object') continue
    const r = f as Record<string, unknown>
    const id = asInt(r.id)
    if (id === null || !known.has(id)) continue
    out.push({ id, startWords: clip(r.start_words, 200).replace(MARK, '').trim(), drop: r.drop === true })
  }
  return out
}

/** Новое начало первой части по цитате ИИ; конец остаётся. null — отказ, цитата не нашлась или длина вне лимита. */
export function applyStartFix(words: Word[], norm: string[], c: Chain, fix: StartFix, o: ResolveOpts): Chain | null {
  if (fix.drop || !fix.startWords) return null
  const part = c.parts[0]
  const from = Math.max(0, part.firstWord - CTX_BEFORE)
  const q = findQuote(norm, from, part.lastWord, fix.startWords)
  if (!q || q.first >= part.lastWord) return null
  const dur = words[part.lastWord].end - words[q.first].start
  if (dur > o.maxDur + TOLERANCE || dur < o.minDur - TOLERANCE) return null
  const runs = o.runs && o.runs.length > 0 ? o.runs : null
  const runOf = runs ? runIndexOf(words, runs) : null
  if (runOf && (runOf[q.first] < 0 || runOf[q.first] !== runOf[part.lastWord])) return null
  const b = padBounds(words, q.first, part.lastWord, o, runs && runOf ? runs[runOf[q.first]] : null)
  const first = { ...part, firstWord: q.first, start: b.start, end: part.end, approx: false }
  return { ...c, start: b.start, parts: [first, ...c.parts.slice(1)] }
}

async function repairStarts(words: Word[], flagged: Array<{ chain: Chain; note: string }>, chat: Chat, budget: number, o: ResolveOpts, usage: Usage): Promise<Map<number, Chain>> {
  const norm = words.map((w) => normWord(w.text))
  const items = flagged.map((f) => {
    const p = f.chain.parts[0]
    const body = words.slice(p.firstWord, p.lastWord + 1).map((w) => w.text)
    const from = Math.max(0, p.firstWord - CTX_BEFORE)
    const text = `[Серия ${f.chain.id}] первый ролик сейчас ${mmss(p.start)}–${mmss(p.end)}. Замечание зрителя: ${f.note}
Сейчас начинается словами: «${body.slice(0, 6).join(' ')}», кончается словами: «${body.slice(-6).join(' ')}».
Текст вокруг:
${context(words, from, p.lastWord)}`
    return { ...f, text, chars: text.length }
  })
  const fixed = new Map<number, Chain>()
  for (const batch of packBatches(items, budget)) {
    const fixes = await askJson(
      chat,
      [
        { role: 'system', content: seriesRepairSystem(o.minDur, o.maxDur) },
        { role: 'user', content: batch.map((b) => b.text).join('\n\n') }
      ],
      (t) => parseStartFixes(t, batch.map((b) => b.chain.id)),
      usage
    )
    for (const fix of fixes) {
      const src = batch.find((b) => b.chain.id === fix.id)
      const next = src ? applyStartFix(words, norm, src.chain, fix, o) : null
      if (next) fixed.set(fix.id, next)
    }
  }
  return fixed
}

export interface SeriesInfo {
  /** сколько цепочек вышло из поиска и сколько из них прошли разбор границ */
  proposed: number
  found: number
  /** сколько цепочек отдано (клипов в них больше) */
  kept: number
  /** с оценкой ниже порога «Авто» */
  weak: number
  /** у скольких серий «холодный зритель» забраковал начало, сколько починено и сколько убрано */
  flagged: number
  fixed: number
  removed: number
  /** строгое сравнение прошло (иначе остались оценки первого поиска) */
  ranked: boolean
}

export interface SeriesCtx {
  words: Word[]
  segments: Segment[]
  windows: TextWindow[]
  chat: Chat
  /** модель для сравнения; по умолчанию та же */
  strongChat?: Chat
  minDur: number
  maxDur: number
  /** сколько цепочек отдать (при «Авто» — потолок) */
  maxChains: number
  auto: boolean
  /** сколько цепочек просить на окно не больше (лимит ответа) */
  maxPerWindow?: number
  /** сколько символов отдать ИИ в одном запросе сравнения */
  judgeChars: number
  leadPad: number
  tailPad: number
  maxOverlap: number
  mediaDuration?: number
  runs?: Run[]
  usage: Usage
  warnings: string[]
  stats: FinalizeStats
  onProgress?: (p: { done: number; total: number; stage: 'find' | 'judge' | 'check' | 'fix' }) => void
  isCancelled: () => boolean
}

export interface SeriesOut {
  clips: ClipCandidate[]
  proposed: number
  info: SeriesInfo
}

export async function runSeries(c: SeriesCtx): Promise<SeriesOut> {
  const cancelled = (): void => {
    if (c.isCancelled()) throw new Error('Отменено')
  }
  const pool = Math.min(POOL_MAX, c.maxChains * 3)
  const perWindow = Math.min(c.maxPerWindow ?? 10, 10, Math.max(3, Math.ceil((pool * 1.3) / Math.max(1, c.windows.length))))
  const raws: RawSeries[] = []
  let ok = 0
  for (const w of c.windows) {
    cancelled()
    try {
      const msgs: ChatMessage[] = [
        { role: 'system', content: seriesSystem(c.minDur, c.maxDur) },
        { role: 'user', content: seriesUser(w, c.windows.length, perWindow) }
      ]
      raws.push(...(await askJson(c.chat, msgs, (t) => parseSeries(t, w.firstSeg, w.lastSeg), c.usage)))
      ok++
    } catch (e) {
      cancelled()
      c.warnings.push(`Часть ${w.index + 1} из ${c.windows.length} пропущена: ответ ИИ не разобрался (${e instanceof Error ? e.message : String(e)})`)
    }
    c.onProgress?.({ done: w.index + 1, total: c.windows.length, stage: 'find' })
  }
  if (ok === 0) throw new Error(`ИИ ни разу не вернул разбираемый ответ. ${c.warnings[0] ?? ''}`)

  let chains = resolveSeries(c.words, c.segments, raws, c, c.stats)
  chains.sort((a, b) => b.score - a.score || a.start - b.start)
  chains = dropOverlappingChains(chains, c.maxOverlap).slice(0, pool)
  const found = chains.length
  const info: SeriesInfo = { proposed: raws.length, found, kept: 0, weak: 0, flagged: 0, fixed: 0, removed: 0, ranked: false }

  if (chains.length > 0) {
    cancelled()
    c.onProgress?.({ done: 0, total: 1, stage: 'judge' })
    try {
      chains = await rankChains(c.words, chains, c.strongChat ?? c.chat, c.judgeChars, c.usage)
      info.ranked = true
    } catch (e) {
      cancelled()
      c.warnings.push(`Строгое сравнение не удалось, оставлены оценки первого поиска: ${e instanceof Error ? e.message : String(e)}`)
    }
    c.onProgress?.({ done: 1, total: 1, stage: 'judge' })
  }
  chains = dropOverlappingChains(chains, c.maxOverlap)
  // «Авто» берёт все найденные серии: подкаст выбрал сам пользователь, качество материала от нас не зависит; отсекается только явный мусор
  const floor = c.auto ? SERIES_MIN_SCORE : -1
  const strong = chains.filter((x) => x.score >= floor)
  info.weak = chains.length - strong.length
  c.stats.weak += info.weak

  // начало первой части: «холодный зритель» с запасом на выбывших; забракованные чинятся, потом проверяются ещё раз
  const strongChat = c.strongChat ?? c.chat
  let alive = strong.slice(0, Math.ceil(c.maxChains * 1.5))
  const fail = (what: string, e: unknown): void => {
    cancelled()
    c.warnings.push(`${what}: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (alive.length > 0) {
    cancelled()
    c.onProgress?.({ done: 0, total: 1, stage: 'check' })
    try {
      const first = await checkStarts(c.words, alive, strongChat, c.judgeChars, c.usage)
      const flagged = alive.filter((x) => first.has(x.id))
      info.flagged = flagged.length
      if (flagged.length > 0) {
        cancelled()
        c.onProgress?.({ done: 0, total: 1, stage: 'fix' })
        try {
          const fixed = await repairStarts(c.words, flagged.map((x) => ({ chain: x, note: first.get(x.id) ?? '' })), strongChat, c.judgeChars, c, c.usage)
          cancelled()
          const again = fixed.size > 0 ? await checkStarts(c.words, [...fixed.values()], strongChat, c.judgeChars, c.usage) : new Map<number, string>()
          const next: Chain[] = []
          for (const x of alive) {
            if (!first.has(x.id)) next.push(x)
            else {
              const f = fixed.get(x.id)
              if (f && !again.has(f.id)) {
                next.push(f)
                info.fixed++
              } else info.removed++
            }
          }
          alive = dropOverlappingChains(next, c.maxOverlap)
        } catch (e) {
          // починить не вышло: серии остаются как были
          fail('Починить начала серий не удалось', e)
        }
      }
    } catch (e) {
      fail('Проверка начал серий не удалась', e)
    }
    c.onProgress?.({ done: 1, total: 1, stage: 'check' })
  }

  const kept = alive.slice(0, c.maxChains).sort((a, b) => a.start - b.start)
  info.kept = kept.length
  const clips: ClipCandidate[] = []
  for (const [n, ch] of kept.entries()) {
    for (const p of ch.parts) {
      const { cliff, ...clipFields } = p
      void cliff
      clips.push({ ...clipFields, score: ch.score, id: clips.length, chain: n })
    }
  }
  return { clips, proposed: raws.length, info }
}

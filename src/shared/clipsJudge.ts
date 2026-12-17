/**
 * Строгий отбор клипов после поиска: жанр видео, склейка клипов, идущих почти подряд, сравнение кандидатов между собой
 * и починка краёв. Сеть передаётся снаружи (chat), поэтому всё тестируется. Промпты — здесь же, рядом с разбором ответов.
 */
import { findQuote, mmss, normWord, padBounds, runIndexOf, type ClipCandidate, type FinalizeOpts, type Run } from './clips.ts'
import { retryPrompt, type ChatMessage } from './clipsPrompt.ts'
import type { Chat } from './clipsAnalyze.ts'
import type { Word } from './types.ts'

export type Genre = 'talk' | 'humor'

type Usage = { prompt: number; completion: number }

/** Клипы ближе друг к другу, чем на столько секунд, считаются соседями: возможно, это одна история. */
export const NEAR_GAP = 30

const textOf = (words: Word[], first: number, last: number): string =>
  words
    .slice(first, last + 1)
    .map((w) => w.text)
    .join(' ')

const secs = (c: ClipCandidate): number => Math.round(c.end - c.start)

function jsonObject(text: string): unknown {
  const t = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)
  const body = fenced ? fenced[1] : t
  const a = body.indexOf('{')
  const b = body.lastIndexOf('}')
  if (a === -1 || b <= a) throw new Error('в ответе нет JSON')
  return JSON.parse(body.slice(a, b + 1))
}

const num = (x: unknown): number | null => {
  const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN
  return Number.isFinite(n) ? n : null
}
const str = (x: unknown, max: number): string => (typeof x === 'string' ? x.trim().replace(/\s+/g, ' ').slice(0, max) : '')

/** Запрос с двумя попытками: если ответ не разобрался, ИИ просят повторить. */
export async function askJson<T>(chat: Chat, messages: ChatMessage[], parse: (text: string) => T, usage: Usage): Promise<T> {
  const msgs = [...messages]
  let last = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await chat(msgs)
    usage.prompt += reply.usage?.prompt ?? 0
    usage.completion += reply.usage?.completion ?? 0
    try {
      return parse(reply.text)
    } catch (e) {
      last = e instanceof Error ? e.message : String(e)
      msgs.push({ role: 'assistant', content: reply.text }, { role: 'user', content: retryPrompt(last) })
    }
  }
  throw new Error(last)
}

/** Сокращает длинный текст до cap символов: начало, «[…]», конец. Так кандидаты влезают в лимит запроса. */
export function elide(text: string, cap: number): string {
  if (text.length <= cap) return text
  const w = text.split(' ')
  const head: string[] = []
  let n = 0
  for (const x of w) {
    if (n + x.length + 1 > cap * 0.6) break
    head.push(x)
    n += x.length + 1
  }
  const tail: string[] = []
  n = 0
  for (let i = w.length - 1; i >= head.length; i--) {
    if (n + w[i].length + 1 > cap * 0.4) break
    tail.unshift(w[i])
    n += w[i].length + 1
  }
  return `${head.join(' ')} […] ${tail.join(' ')}`
}

/** Раскладывает элементы по запросам: в каждом не больше budget символов (кроме одиночного элемента, который сам больше). */
export function packBatches<T extends { chars: number }>(items: T[], budget: number): T[][] {
  const out: T[][] = []
  let cur: T[] = []
  let n = 0
  for (const it of items) {
    if (cur.length > 0 && n + it.chars > budget) {
      out.push(cur)
      cur = []
      n = 0
    }
    cur.push(it)
    n += it.chars
  }
  if (cur.length > 0) out.push(cur)
  return out
}

// --- жанр ---

/** Шесть отрывков из равных мест видео: по ним ИИ решает, юмор это или разговор. */
export function genreSample(words: Word[], parts = 6, take = 110): string {
  if (words.length <= parts * take) return words.map((w) => w.text).join(' ')
  const out: string[] = []
  for (let k = 0; k < parts; k++) {
    const from = Math.floor(((words.length - take) * (k + 0.5)) / parts)
    out.push(`[Отрывок ${k + 1}] ${textOf(words, from, from + take - 1)}`)
  }
  return out.join('\n\n')
}

export const genreSystem = (): string => `Определи жанр видео по отрывкам машинной расшифровки (без знаков препинания, реплики разных людей не разделены).
humor — юмористическое шоу: стендап, скетчи, сборник номеров, КВН, пародии, шутки и истории с развязкой-шуткой;
talk — разговор: подкаст, интервью, лекция, обсуждение, влог, обзор.
Если сомневаешься, выбери talk. Ответ — только JSON: {"genre":"humor"} или {"genre":"talk"}.`

export function parseGenre(text: string): Genre {
  try {
    const g = (jsonObject(text) as { genre?: unknown }).genre
    return g === 'humor' ? 'humor' : 'talk'
  } catch {
    return 'talk'
  }
}

// --- соседние клипы ---

/** Группы клипов, идущих почти подряд (меньше gap секунд между концом одного и началом следующего). */
export function adjacentGroups(cands: ClipCandidate[], gap = NEAR_GAP): ClipCandidate[][] {
  const sorted = [...cands].sort((a, b) => a.start - b.start)
  const out: ClipCandidate[][] = []
  let cur: ClipCandidate[] = []
  let curEnd = -Infinity
  for (const c of sorted) {
    if (cur.length > 0 && c.start - curEnd <= gap) {
      cur.push(c)
      curEnd = Math.max(curEnd, c.end)
    } else {
      if (cur.length > 1) out.push(cur)
      cur = [c]
      curEnd = c.end
    }
  }
  if (cur.length > 1) out.push(cur)
  return out
}

export const mergeSystem = (maxDur: number): string => `Ты монтажёр коротких видео. Тебе показывают группы фрагментов, которые в записи идут почти подряд (между ними текст-перемычка). Для каждой группы реши, какие фрагменты на самом деле одна история, один номер или одна мысль, которую нельзя резать пополам: например, вопрос в одном фрагменте и ответ в соседнем, завязка в одном и развязка в другом, один монолог на одну тему.

Что склеивать: только фрагменты, которые зритель должен увидеть вместе, чтобы понять и посмеяться. Фрагменты на разные темы, даже стоящие рядом, не склеивай.

Если склеенное длиннее ${maxDur} секунд (длины и перемычки указаны), всё равно перечисли эти фрагменты и укажи best — номер того одного фрагмента, который сам по себе самый законченный и сильный: остальные тогда уберут. Две половинки одной истории рядом не оставляют.

Ответ — только JSON: {"merges":[{"ids":[34,35],"best":35,"title":"короткий заголовок склеенного ролика, до 60 символов"}]}. ids — подряд идущие фрагменты одной группы, по возрастанию. Если склеивать нечего, верни {"merges":[]}.`

export function mergeUser(words: Word[], groups: ClipCandidate[][], cap: number): string {
  return groups
    .map((g, gi) => {
      const lines = g.map((c, k) => {
        const head = `Фрагмент ${c.id} (${mmss(c.start)}, ${secs(c)} с): ${elide(textOf(words, c.firstWord, c.lastWord), cap)}`
        const next = g[k + 1]
        if (!next) return head
        const between = next.firstWord > c.lastWord + 1 ? elide(textOf(words, c.lastWord + 1, next.firstWord - 1), 400) : '—'
        const gap = Math.round(next.start - c.end)
        return `${head}\n(перемычка ${gap} с: ${between})`
      })
      return `[Группа ${gi + 1}]\n${lines.join('\n')}`
    })
    .join('\n\n')
}

export interface Merge {
  ids: number[]
  best: number | null
  title: string
}

export function parseMerges(text: string): Merge[] {
  const root = jsonObject(text) as { merges?: unknown }
  if (!Array.isArray(root.merges)) throw new Error('в JSON нет списка merges')
  const out: Merge[] = []
  for (const m of root.merges) {
    if (!m || typeof m !== 'object') continue
    const r = m as Record<string, unknown>
    const ids = Array.isArray(r.ids) ? r.ids.map(num).filter((x): x is number => x !== null) : []
    if (ids.length < 2) continue
    out.push({ ids, best: num(r.best), title: str(r.title, 80) })
  }
  return out
}

interface MergeOpts extends Pick<FinalizeOpts, 'maxDur' | 'durTolerance' | 'leadPad' | 'tailPad' | 'mediaDuration' | 'runs'> {}

/**
 * Применяет ответ о соседях. Одна история и она влезает в лимит — клипы склеиваются вместе с перемычкой. Не влезает —
 * остаётся один самый сильный клип (best), остальные убираются. Две половинки рядом не остаются никогда.
 */
export function applyMerges(words: Word[], cands: ClipCandidate[], groups: ClipCandidate[][], merges: Merge[], o: MergeOpts): { cands: ClipCandidate[]; merged: number; trimmed: number } {
  const byId = new Map(cands.map((c) => [c.id, c]))
  const groupOf = new Map<number, number>()
  groups.forEach((g, i) => g.forEach((c) => groupOf.set(c.id, i)))
  const runs: Run[] | null = o.runs && o.runs.length > 0 ? o.runs : null
  const runOf = runs ? runIndexOf(words, runs) : null
  const drop = new Set<number>()
  const used = new Set<number>()
  const add: ClipCandidate[] = []
  let merged = 0
  let trimmed = 0
  for (const m of merges) {
    const ids = [...new Set(m.ids)].filter((id) => byId.has(id) && !used.has(id))
    if (ids.length < 2) continue
    const gi = groupOf.get(ids[0])
    if (gi === undefined || ids.some((id) => groupOf.get(id) !== gi)) continue
    const grp = groups[gi]
    const order = grp.filter((c) => ids.includes(c.id))
    const at = order.map((c) => grp.indexOf(c))
    // только подряд идущие внутри группы: нельзя склеить через фрагмент на другую тему
    if (at.some((v, k) => k > 0 && v !== at[k - 1] + 1)) continue
    order.forEach((c) => used.add(c.id))
    const firstWord = Math.min(...order.map((c) => c.firstWord))
    const lastWord = Math.max(...order.map((c) => c.lastWord))
    const best = order.reduce((a, b) => (b.score > a.score ? b : a))
    const sameRun = !runOf || runOf[firstWord] === runOf[lastWord]
    const dur = words[lastWord].end - words[firstWord].start
    if (sameRun && dur <= o.maxDur + o.durTolerance) {
      const run = runs && runOf ? runs[runOf[firstWord]] : null
      const b = padBounds(words, firstWord, lastWord, o, run)
      order.forEach((c) => drop.add(c.id))
      add.push({ ...best, id: order[0].id, firstWord, lastWord, start: b.start, end: b.end, title: m.title || best.title, approx: order.some((c) => c.approx), overlayAt: null })
      merged++
    } else {
      const keep = (m.best !== null && order.find((c) => c.id === m.best)) || best
      for (const c of order) if (c !== keep) drop.add(c.id)
      trimmed += order.length - 1
    }
  }
  return { cands: [...cands.filter((c) => !drop.has(c.id)), ...add], merged, trimmed }
}

/** Склейка соседей: запросы по группам (с учётом лимита запроса) и применение ответов. */
export async function mergeNeighbours(
  words: Word[],
  cands: ClipCandidate[],
  chat: Chat,
  budget: number,
  o: MergeOpts,
  usage: Usage
): Promise<{ cands: ClipCandidate[]; merged: number; trimmed: number }> {
  const groups = adjacentGroups(cands)
  if (groups.length === 0) return { cands, merged: 0, trimmed: 0 }
  const cap = Math.max(1500, Math.floor(budget / 4))
  const items = groups.map((g) => ({ g, chars: g.reduce((n, c) => n + Math.min(cap, (c.lastWord - c.firstWord + 1) * 7) + 450, 0) }))
  const merges: Merge[] = []
  for (const batch of packBatches(items, budget)) {
    const gs = batch.map((b) => b.g)
    const r = await askJson(chat, [{ role: 'system', content: mergeSystem(o.maxDur) }, { role: 'user', content: mergeUser(words, gs, cap) }], parseMerges, usage)
    const valid = new Set(gs.flat().map((c) => c.id))
    merges.push(...r.filter((m) => m.ids.every((id) => valid.has(id))))
  }
  return applyMerges(words, cands, groups, merges, o)
}

// --- строгое сравнение ---

export const rankSystem = (genre: Genre): string => `Ты строгий редактор коротких вертикальных видео (Shorts, Reels, TikTok). Тебе показывают кандидатов в ролики из одного длинного видео (машинная расшифровка, без знаков препинания). Оцени КАЖДОГО как самостоятельный ролик для незнакомого зрителя, который листает ленту и не знает остального видео.${
  genre === 'humor'
    ? ' Это юмористическое шоу: смех зала в тексте не виден, поэтому оценивай, смешно ли это и законченно ли как номер само по себе.'
    : ''
}

Шкала жёсткая, оценки ставь с разбросом:
- 9–10: исключительное, такое смотрят до конца и пересылают; на десять кандидатов не больше одного такого;
- 7–8: сильное, зритель досмотрит и может переслать;
- 5–6: нормальное, но ничем не выделяется;
- 1–4: слабое: непонятно без контекста, провисает, проходная шутка, подводка, реплика ведущего, разговор без итога.
Большинство кандидатов заслуживает 4–6. Не ставь высокую оценку за то, что фрагмент «смешной по теме» или «узнаваемый»: нужна конкретная сильная шутка или история, которая работает сама.

Перечисли ВСЕХ кандидатов в порядке от лучшего к худшему. Ответ — только JSON: {"verdicts":[{"id":3,"score":8,"why":"до 12 слов"}]}.`

export function rankUser(items: Array<{ id: number; start: number; seconds: number; text: string }>): string {
  return items.map((c) => `[Кандидат ${c.id}, ${mmss(c.start)}, ${c.seconds} с]\n${c.text}`).join('\n\n')
}

export function parseRanks(text: string, ids: number[]): Array<{ id: number; score: number }> {
  const root = jsonObject(text) as { verdicts?: unknown }
  if (!Array.isArray(root.verdicts)) throw new Error('в JSON нет списка verdicts')
  const known = new Set(ids)
  const seen = new Set<number>()
  const out: Array<{ id: number; score: number }> = []
  for (const v of root.verdicts) {
    if (!v || typeof v !== 'object') continue
    const r = v as Record<string, unknown>
    const id = num(r.id)
    const score = num(r.score)
    if (id === null || score === null || !known.has(id) || seen.has(id)) continue
    seen.add(id)
    out.push({ id, score: Math.min(10, Math.max(0, score)) })
  }
  if (out.length === 0) throw new Error('в ответе нет ни одной оценки')
  return out
}

/**
 * Оценивает кандидатов заново и строго, всех вместе (при нехватке места в запросе — партиями) и возвращает их по убыванию
 * оценки; при равных оценках — в порядке, который назвал ИИ. Кого ИИ не назвал, получает 0.
 */
export async function rankCandidates(words: Word[], cands: ClipCandidate[], genre: Genre, chat: Chat, budget: number, usage: Usage): Promise<ClipCandidate[]> {
  const cap = Math.max(1500, Math.floor(budget / 3))
  const items = cands.map((c) => ({ c, text: elide(textOf(words, c.firstWord, c.lastWord), cap) })).map((x) => ({ ...x, chars: x.text.length + 60 }))
  const place = new Map<number, { score: number; key: number }>()
  for (const batch of packBatches(items, budget)) {
    const r = await askJson(
      chat,
      [
        { role: 'system', content: rankSystem(genre) },
        { role: 'user', content: rankUser(batch.map((b) => ({ id: b.c.id, start: b.c.start, seconds: secs(b.c), text: b.text }))) }
      ],
      (t) => parseRanks(t, batch.map((b) => b.c.id)),
      usage
    )
    r.forEach((v, k) => place.set(v.id, { score: v.score, key: k / Math.max(1, batch.length) }))
  }
  return cands
    .map((c) => ({ ...c, score: place.get(c.id)?.score ?? 0 }))
    .sort((a, b) => b.score - a.score || (place.get(a.id)?.key ?? 1) - (place.get(b.id)?.key ?? 1) || a.start - b.start)
}

/** Оставляет клипы, которые не пересекаются с более сильными (список уже по убыванию оценки). */
export function dropOverlaps(list: ClipCandidate[], maxOverlap: number): ClipCandidate[] {
  const kept: ClipCandidate[] = []
  for (const c of list) {
    const clash = kept.some((k) => Math.min(k.end, c.end) - Math.max(k.start, c.start) > maxOverlap * Math.min(k.end - k.start, c.end - c.start))
    if (!clash) kept.push(c)
  }
  return kept
}

// --- починка краёв ---

const MARK = /⟦[^⟧]*⟧/g
const CTX_BEFORE = 120
const CTX_AFTER = 80

/** Слова вокруг клипа с метками времени ⟦мм:сс⟧ через каждые 10 слов. */
function context(words: Word[], from: number, to: number): string {
  const out: string[] = []
  for (let i = from; i <= to; i++) {
    if ((i - from) % 10 === 0) out.push(`⟦${mmss(words[i].start)}⟧`)
    out.push(words[i].text)
  }
  return out.join(' ')
}

const range = (words: Word[], c: ClipCandidate): [number, number] => [Math.max(0, c.firstWord - CTX_BEFORE), Math.min(words.length - 1, c.lastWord + CTX_AFTER)]

export const repairSystem = (minDur: number, maxDur: number): string => `Ты монтажёр коротких видео. Ролик вырезан из длинного видео, и зритель без контекста его не поймёт: начало ссылается на то, чего в ролике нет, или конец обрывается. Передвинь границы ролика. Тебе дан текст вокруг ролика (машинная расшифровка без знаков препинания); метки ⟦мм:сс⟧ показывают время, в ответе их не повторяй.

Верни start_words — первые 4–6 слов нового начала и end_words — последние 4–6 слов нового конца, ДОСЛОВНО из текста. Новое начало — там, где зрителю станет ясно, о чём речь: завязка, вопрос, подводка к шутке. Новый конец — на законченной мысли или финальной шутке. Длина после правки — от ${minDur} до ${maxDur} секунд по меткам. Если нормально поправить нельзя, верни "drop":true.

Ответ — только JSON: {"fixes":[{"id":3,"start_words":"...","end_words":"...","drop":false}]}.`

export function repairText(words: Word[], c: ClipCandidate, note: string): string {
  const [from, to] = range(words, c)
  const body = textOf(words, c.firstWord, c.lastWord).split(' ')
  return `[Ролик ${c.id}] сейчас ${mmss(c.start)}–${mmss(c.end)}, ${secs(c)} с. Замечание зрителя: ${note}
Сейчас начинается словами: «${body.slice(0, 6).join(' ')}», кончается словами: «${body.slice(-6).join(' ')}».
Текст вокруг:
${context(words, from, to)}`
}

export interface Fix {
  id: number
  startWords: string
  endWords: string
  drop: boolean
}

export function parseFixes(text: string, ids: number[]): Fix[] {
  const root = jsonObject(text) as { fixes?: unknown }
  if (!Array.isArray(root.fixes)) throw new Error('в JSON нет списка fixes')
  const known = new Set(ids)
  const out: Fix[] = []
  for (const f of root.fixes) {
    if (!f || typeof f !== 'object') continue
    const r = f as Record<string, unknown>
    const id = num(r.id)
    if (id === null || !known.has(id)) continue
    out.push({ id, startWords: str(r.start_words, 200).replace(MARK, '').trim(), endWords: str(r.end_words, 200).replace(MARK, '').trim(), drop: r.drop === true })
  }
  return out
}

type FixOpts = Pick<FinalizeOpts, 'minDur' | 'maxDur' | 'durTolerance' | 'leadPad' | 'tailPad' | 'mediaDuration' | 'runs'>

/** Новые границы по цитатам ИИ. null — ИИ отказался, цитаты не нашлись, ролик вышел вне лимита длины или перескочил участок. */
export function applyFix(words: Word[], norm: string[], c: ClipCandidate, fix: Fix, o: FixOpts): ClipCandidate | null {
  if (fix.drop || !fix.startWords || !fix.endWords) return null
  const [from, to] = range(words, c)
  const s = findQuote(norm, from, to, fix.startWords)
  const e = findQuote(norm, from, to, fix.endWords)
  if (!s || !e) return null
  const firstWord = s.first
  const lastWord = e.last
  if (lastWord <= firstWord) return null
  const dur = words[lastWord].end - words[firstWord].start
  if (dur > o.maxDur + o.durTolerance || dur < o.minDur - o.durTolerance) return null
  const runs: Run[] | null = o.runs && o.runs.length > 0 ? o.runs : null
  const runOf = runs ? runIndexOf(words, runs) : null
  if (runOf && (runOf[firstWord] < 0 || runOf[firstWord] !== runOf[lastWord])) return null
  const b = padBounds(words, firstWord, lastWord, o, runs && runOf ? runs[runOf[firstWord]] : null)
  return { ...c, firstWord, lastWord, start: b.start, end: b.end, approx: false, overlayAt: null }
}

/** Просит ИИ подвинуть границы клипов с замечаниями. Возвращает исправленные клипы по id; нет записи — чинить не вышло. */
export async function repairClips(words: Word[], flagged: Array<{ clip: ClipCandidate; note: string }>, chat: Chat, budget: number, o: FixOpts, usage: Usage): Promise<Map<number, ClipCandidate>> {
  const norm = words.map((w) => normWord(w.text))
  const items = flagged.map((f) => ({ ...f, text: repairText(words, f.clip, f.note) })).map((x) => ({ ...x, chars: x.text.length }))
  const fixed = new Map<number, ClipCandidate>()
  for (const batch of packBatches(items, budget)) {
    const fixes = await askJson(
      chat,
      [
        { role: 'system', content: repairSystem(o.minDur, o.maxDur) },
        { role: 'user', content: batch.map((b) => b.text).join('\n\n') }
      ],
      (t) => parseFixes(t, batch.map((b) => b.clip.id)),
      usage
    )
    for (const fix of fixes) {
      const src = batch.find((b) => b.clip.id === fix.id)
      const next = src ? applyFix(words, norm, src.clip, fix, o) : null
      if (next) fixed.set(fix.id, next)
    }
  }
  return fixed
}

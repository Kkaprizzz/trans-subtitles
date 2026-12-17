/** Анализ подкаста: окна -> запросы к ИИ -> разбор -> точные границы. Сеть передаётся снаружи (chat), поэтому всё тестируется. */
import {
  buildSegments,
  buildWindows,
  emptyStats,
  estimateTokens,
  finalizeClips,
  parseClips,
  FINALIZE_DEFAULTS,
  WINDOW_DEFAULTS,
  type ClipCandidate,
  type FinalizeOpts,
  type FinalizeStats,
  type RawClip,
  type Segment,
  type WindowOpts
} from './clips.ts'
import { coldViewerSystem, coldViewerUser, retryPrompt, systemPrompt, userPrompt, type ChatMessage } from './clipsPrompt.ts'
import { askJson, dropOverlaps, genreSample, genreSystem, mergeNeighbours, packBatches, parseGenre, rankCandidates, repairClips, type Genre } from './clipsJudge.ts'
import { runSeries, type SeriesInfo } from './clipsSeries.ts'
import type { Word } from './types.ts'

export interface ChatReply {
  text: string
  usage?: { prompt: number; completion: number }
}
export type Chat = (messages: ChatMessage[]) => Promise<ChatReply>

export interface AnalyzeOpts extends Partial<FinalizeOpts> {
  windows?: Partial<WindowOpts>
  /** сколько клипов просить у ИИ на окно; по умолчанию считается от maxClips */
  perWindow?: number
  /** потолок числа клипов на одно окно: ответ должен влезть в лимит токенов ответа (у Groq он маленький) */
  maxPerWindow?: number
  /** после поиска проверить каждый клип «холодным зрителем» (ещё один запрос) */
  coldViewer?: boolean
  /** ИИ сам решает, сколько клипов: maxClips — потолок, берутся только сильные (minScore) */
  auto?: boolean
  /** длину клипа выбирает ИИ в пределах minDur–maxDur */
  freeLength?: boolean
  /** строгий отбор: жанр, склейка соседних клипов, сравнение кандидатов между собой, починка краёв (см. clipsJudge.ts) */
  judge?: boolean
  /** модель для сравнения и починки (думает дольше); по умолчанию та же, что chat */
  strongChat?: Chat
  /** сколько символов текста можно отдать ИИ в одном запросе при сравнении; у моделей с лимитом токенов в минуту — меньше */
  judgeChars?: number
  /** жанр известен заранее (тесты); иначе его определит ИИ */
  genre?: Genre
  /** режим «Серии»: цепочки роликов подряд, каждый кончается на крючке (см. clipsSeries.ts); maxClips — число цепочек */
  series?: boolean
}

/** Окна для моделей без лимита токенов в минуту: около получаса речи на запрос, чтобы ИИ читал внимательно. */
export const CLOUD_WINDOWS = { maxChars: 40_000, overlapChars: 3_000 }
/** Сколько символов текста ИИ получает за один запрос при сравнении, если лимита токенов в минуту нет. */
export const JUDGE_CHARS = 150_000

/** Оценка, начиная с которой момент считается сильным (режим «Авто»). */
export const AUTO_MIN_SCORE = 7

/** Потолок числа клипов в режиме «Авто»: примерно один на 4 минуты, не меньше 3 и не больше 15. */
export const autoClipCap = (seconds: number): number => Math.min(AUTO_MAX_CLIPS, Math.max(3, Math.floor(seconds / 240)))
/** Больше стольких клипов «Авто» не отдаёт, как бы длинно ни было видео. */
export const AUTO_MAX_CLIPS = 15

/** Сколько клипов просить у ИИ на одно окно: с запасом на отсев. cap — сколько влезет в ответ (40 при большом лимите, 12 у Groq). */
export const perWindowCount = (maxClips: number, windows: number, cap = 40): number => Math.min(cap, Math.max(3, Math.ceil((maxClips * 1.5) / Math.max(1, windows))))

export interface AnalyzeProgress {
  done: number
  total: number
  /** find — поиск моментов, judge — склейка и сравнение, check — проверка «холодным зрителем», fix — починка краёв */
  stage: 'find' | 'judge' | 'check' | 'fix'
}

export interface AnalyzeResult {
  clips: ClipCandidate[]
  segments: Segment[]
  windows: number
  usage: { prompt: number; completion: number }
  /** окна, которые не удалось разобрать, и прочие замечания */
  warnings: string[]
  /** сколько кандидатов ИИ предложил и почему часть отсеяна */
  proposed: number
  stats: FinalizeStats
  /** подсказки «холодного зрителя» по id клипа; нет записи — всё в порядке или проверка не удалась */
  notes: Record<number, string>
  /** что сделал строгий отбор (только при judge) */
  judge?: JudgeInfo
  /** что нашёл режим «Серии» (только при series) */
  series?: SeriesInfo
}

export interface JudgeInfo {
  genre: Genre
  /** сколько кандидатов вышло из поиска и сколько осталось после склейки соседей */
  candidates: number
  afterMerge: number
  merged: number
  trimmed: number
  /** с оценкой ниже порога «Авто» */
  weak: number
  /** у скольких клипов «холодный зритель» нашёл обрыв, сколько починено и сколько убрано */
  flagged: number
  fixed: number
  removed: number
}

export interface Estimate {
  requests: number
  /** оценка токенов на вход всего прогона (транскрипт + инструкция); не точный подсчёт */
  inputTokens: number
  outputTokens: number
}

const OUTPUT_PER_WINDOW = 1800

/**
 * Размер окна под лимит «токенов в минуту» (у Groq на бесплатном/базовом плане 8000):
 * инструкция + окно + ответ (вместе с рассуждением модели) должны влезть в лимит с запасом 10%.
 * charsPerToken зависит от токенизатора модели; для русского 2.6 — осторожная оценка.
 */
export function windowCharsForTpm(tpm: number, outputReserve: number, charsPerToken = 2.6): number {
  const sys = estimateTokens(systemPrompt({ minDur: 15, maxDur: 60 }).length) + 120
  return Math.max(2_000, Math.floor((tpm * 0.9 - sys - outputReserve) * charsPerToken))
}

/** Оценка объёма до запуска, чтобы показать пользователю расход. */
export function estimateRun(words: Word[], opts: AnalyzeOpts = {}): Estimate {
  const windows = buildWindows(buildSegments(words, undefined, opts.runs), { ...WINDOW_DEFAULTS, ...opts.windows })
  const sys = estimateTokens(systemPrompt({ minDur: 15, maxDur: 60 }).length)
  const input = windows.reduce((n, w) => n + estimateTokens(w.chars) + sys + 60, 0)
  return { requests: windows.length, inputTokens: input, outputTokens: windows.length * OUTPUT_PER_WINDOW }
}

export async function analyzeClips(
  words: Word[],
  chat: Chat,
  opts: AnalyzeOpts = {},
  onProgress?: (p: AnalyzeProgress) => void,
  isCancelled: () => boolean = () => false
): Promise<AnalyzeResult> {
  if (words.length === 0) throw new Error('Нет слов: сначала распознай речь')
  const fin = { ...FINALIZE_DEFAULTS, ...opts }
  const segments = buildSegments(words, undefined, fin.runs)
  const windows = buildWindows(segments, { ...WINDOW_DEFAULTS, ...opts.windows })
  if (opts.series) {
    const usage = { prompt: 0, completion: 0 }
    const warnings: string[] = []
    const stats: FinalizeStats = emptyStats()
    const r = await runSeries({
      words,
      segments,
      windows,
      chat,
      strongChat: opts.strongChat,
      minDur: fin.minDur,
      maxDur: fin.maxDur,
      maxChains: fin.maxClips,
      auto: opts.auto === true,
      maxPerWindow: opts.maxPerWindow,
      judgeChars: opts.judgeChars ?? JUDGE_CHARS,
      leadPad: fin.leadPad,
      tailPad: fin.tailPad,
      maxOverlap: fin.maxOverlap,
      mediaDuration: fin.mediaDuration,
      runs: fin.runs,
      usage,
      warnings,
      stats,
      onProgress,
      isCancelled
    })
    return { clips: r.clips, segments, windows: windows.length, usage, warnings, proposed: r.proposed, stats, notes: {}, series: r.info }
  }
  const judge = opts.judge === true
  // строгий отбор: сперва щедрый список кандидатов (втрое больше нужного), потом сравнение и сокращение
  const pool = judge ? Math.min(POOL_MAX, fin.maxClips * 3) : fin.maxClips
  const perWindow = opts.perWindow ?? (judge ? poolPerWindow(pool, windows.length, opts.maxPerWindow) : perWindowCount(fin.maxClips, windows.length, opts.maxPerWindow))
  if (!judge && opts.auto && fin.minScore === undefined) fin.minScore = AUTO_MIN_SCORE
  const usage = { prompt: 0, completion: 0 }
  const warnings: string[] = []
  const raws: RawClip[] = []
  let genre: Genre = opts.genre ?? 'talk'
  if (judge && !opts.genre) {
    if (isCancelled()) throw new Error('Отменено')
    try {
      genre = await askJson(chat, [{ role: 'system', content: genreSystem() }, { role: 'user', content: genreSample(words) }], parseGenre, usage)
    } catch (e) {
      if (isCancelled()) throw new Error('Отменено')
      warnings.push(`Жанр видео определить не удалось, ищу как в разговоре: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const promptOpts = { minDur: fin.minDur, maxDur: fin.maxDur, freeLength: opts.freeLength, genre }

  for (const w of windows) {
    if (isCancelled()) throw new Error('Отменено')
    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt(promptOpts) },
      { role: 'user', content: userPrompt(w, windows.length, perWindow, opts.auto, judge) }
    ]
    let parsed: RawClip[] | null = null
    let lastError = ''
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      const reply = await chat(messages)
      usage.prompt += reply.usage?.prompt ?? 0
      usage.completion += reply.usage?.completion ?? 0
      try {
        parsed = parseClips(reply.text, w.firstSeg, w.lastSeg)
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e)
        messages.push({ role: 'assistant', content: reply.text }, { role: 'user', content: retryPrompt(lastError) })
      }
    }
    if (parsed) raws.push(...parsed)
    else warnings.push(`Часть ${w.index + 1} из ${windows.length} пропущена: ответ ИИ не разобрался (${lastError})`)
    onProgress?.({ done: w.index + 1, total: windows.length, stage: 'find' })
  }

  if (warnings.filter((x) => x.startsWith('Часть')).length === windows.length) throw new Error(`ИИ ни разу не вернул разбираемый ответ. ${warnings[0]}`)
  const stats: FinalizeStats = emptyStats()
  if (judge) return judgeTail({ words, segments, windows: windows.length, raws, fin, opts, chat, usage, warnings, stats, genre, pool, onProgress, isCancelled })
  const clips = finalizeClips(words, segments, raws, fin, stats)
  let notes: Record<number, string> = {}
  if (opts.coldViewer && clips.length > 0) {
    if (isCancelled()) throw new Error('Отменено')
    try {
      const r = await coldViewer(words, clips, chat)
      notes = r.notes
      usage.prompt += r.usage.prompt
      usage.completion += r.usage.completion
    } catch (e) {
      // подсказки — не главное: без них рамки всё равно годятся
      if (isCancelled()) throw new Error('Отменено')
      warnings.push(`Проверка «холодным зрителем» не удалась: ${e instanceof Error ? e.message : String(e)}`)
    }
    onProgress?.({ done: 1, total: 1, stage: 'check' })
  }
  return { clips, segments, windows: windows.length, usage, warnings, proposed: raws.length, stats, notes }
}

/** Текст клипа: слова, середина которых внутри границ. */
export function wordsText(words: Word[], c: { start: number; end: number }): string {
  return words
    .filter((w) => (w.start + w.end) / 2 >= c.start && (w.start + w.end) / 2 <= c.end)
    .map((w) => w.text)
    .join(' ')
}

/** Разбор ответа «холодного зрителя»; непонятное молча пропускаем (проверка только подсказывает). */
export function parseVerdicts(text: string, ids: number[]): Record<number, string> {
  const t = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)
  const body = fenced ? fenced[1] : t
  const a = body.indexOf('{')
  const b = body.lastIndexOf('}')
  if (a === -1 || b <= a) throw new Error('в ответе нет JSON')
  const root = JSON.parse(body.slice(a, b + 1)) as { verdicts?: unknown }
  if (!Array.isArray(root.verdicts)) throw new Error('в JSON нет списка verdicts')
  const known = new Set(ids)
  const str = (x: unknown): string => (typeof x === 'string' ? x.trim().replace(/\s+/g, ' ').slice(0, 200) : '')
  const out: Record<number, string> = {}
  for (const v of root.verdicts) {
    if (!v || typeof v !== 'object') continue
    const r = v as Record<string, unknown>
    const id = typeof r.id === 'number' ? r.id : Number(r.id)
    if (!known.has(id) || r.ok === true) continue
    const issue = str(r.issue)
    if (!issue) continue
    const fix = str(r.fix)
    out[id] = fix ? `${issue}. ${fix}` : issue
  }
  return out
}

async function coldViewer(
  words: Word[],
  clips: ClipCandidate[],
  chat: Chat
): Promise<{ notes: Record<number, string>; usage: { prompt: number; completion: number } }> {
  const items = clips.map((c) => ({ id: c.id, seconds: c.end - c.start, text: wordsText(words, c) }))
  const messages: ChatMessage[] = [
    { role: 'system', content: coldViewerSystem() },
    { role: 'user', content: coldViewerUser(items) }
  ]
  const usage = { prompt: 0, completion: 0 }
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await chat(messages)
    usage.prompt += reply.usage?.prompt ?? 0
    usage.completion += reply.usage?.completion ?? 0
    try {
      return { notes: parseVerdicts(reply.text, items.map((i) => i.id)), usage }
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      messages.push({ role: 'assistant', content: reply.text }, { role: 'user', content: retryPrompt(lastError) })
    }
  }
  throw new Error(lastError)
}

// --- строгий отбор ---

/** Больше стольких кандидатов в общий список не берём: их все читает судья. */
const POOL_MAX = 60

/** Сколько кандидатов просить на одно окно, чтобы в сумме набрался общий список. cap — сколько влезет в ответ. */
const poolPerWindow = (pool: number, windows: number, cap = 40): number => Math.min(cap, Math.max(4, Math.ceil((pool * 1.3) / Math.max(1, windows))))

interface Tail {
  words: Word[]
  segments: Segment[]
  windows: number
  raws: RawClip[]
  fin: FinalizeOpts & AnalyzeOpts
  opts: AnalyzeOpts
  chat: Chat
  usage: { prompt: number; completion: number }
  warnings: string[]
  stats: FinalizeStats
  genre: Genre
  pool: number
  onProgress?: (p: AnalyzeProgress) => void
  isCancelled: () => boolean
}

/** «Холодный зритель» по всем клипам, партиями по лимиту запроса. notes — только у клипов, которые он забраковал. */
async function coldAll(words: Word[], clips: ClipCandidate[], chat: Chat, budget: number, usage: { prompt: number; completion: number }): Promise<Record<number, string>> {
  const items = clips.map((c) => ({ c, chars: (c.lastWord - c.firstWord + 1) * 7 + 40 }))
  const notes: Record<number, string> = {}
  for (const batch of packBatches(items, budget)) {
    const r = await coldViewer(words, batch.map((b) => b.c), chat)
    usage.prompt += r.usage.prompt
    usage.completion += r.usage.completion
    Object.assign(notes, r.notes)
  }
  return notes
}

/**
 * Хвост анализа со строгим отбором: склейка соседей, сравнение кандидатов между собой, проверка «холодным зрителем»,
 * починка краёв (одна попытка, потом ещё проверка), отбор лучших. Любой сбой запроса не роняет отбор: он идёт дальше
 * без этого шага и пишет предупреждение.
 */
async function judgeTail(t: Tail): Promise<AnalyzeResult> {
  const { words, opts, fin, usage, warnings, stats, genre } = t
  const strong = opts.strongChat ?? t.chat
  const budget = opts.judgeChars ?? JUDGE_CHARS
  const cancelled = (): void => {
    if (t.isCancelled()) throw new Error('Отменено')
  }
  const step = (stage: AnalyzeProgress['stage'], done: number, total: number): void => t.onProgress?.({ done, total, stage })
  const fail = (what: string, e: unknown): void => {
    cancelled()
    warnings.push(`${what}: ${e instanceof Error ? e.message : String(e)}`)
  }

  let cands = finalizeClips(words, t.segments, t.raws, { ...fin, maxClips: t.pool, minScore: undefined }, stats)
  const candidates = cands.length
  const info: JudgeInfo = { genre, candidates, afterMerge: candidates, merged: 0, trimmed: 0, weak: 0, flagged: 0, fixed: 0, removed: 0 }
  const bounds = { minDur: fin.minDur, maxDur: fin.maxDur, durTolerance: fin.durTolerance, leadPad: fin.leadPad, tailPad: fin.tailPad, mediaDuration: fin.mediaDuration, runs: fin.runs }

  // 1. клипы, идущие почти подряд: одна история склеивается, длиннее лимита — остаётся самый сильный кусок
  if (cands.length > 1) {
    cancelled()
    step('judge', 0, 2)
    try {
      const r = await mergeNeighbours(words, cands, strong, budget, bounds, usage)
      cands = r.cands
      info.merged = r.merged
      info.trimmed = r.trimmed
    } catch (e) {
      fail('Склеить соседние клипы не удалось', e)
    }
  }
  info.afterMerge = cands.length

  // 2. сравнение всех кандидатов между собой по жёсткой шкале
  let ranked = [...cands].sort((a, b) => b.score - a.score || a.start - b.start)
  if (cands.length > 0) {
    cancelled()
    step('judge', 1, 2)
    try {
      ranked = await rankCandidates(words, cands, genre, strong, budget, usage)
    } catch (e) {
      fail('Строгое сравнение не удалось, оставлены оценки первого поиска', e)
    }
  }
  step('judge', 2, 2)
  ranked = dropOverlaps(ranked, fin.maxOverlap)
  const floor = opts.auto ? AUTO_MIN_SCORE : -1
  const strongOnes = ranked.filter((c) => c.score >= floor)
  info.weak = ranked.length - strongOnes.length
  stats.weak += info.weak

  // 3. проверка «холодным зрителем» с запасом на выбывших; забракованные чинятся, потом проверяются ещё раз
  let alive = strongOnes.slice(0, Math.ceil(fin.maxClips * 1.5))
  let notes: Record<number, string> = {}
  if (opts.coldViewer && alive.length > 0) {
    cancelled()
    step('check', 0, 1)
    try {
      const first = await coldAll(words, alive, strong, budget, usage)
      const flagged = alive.filter((c) => first[c.id] !== undefined)
      info.flagged = flagged.length
      if (flagged.length > 0) {
        cancelled()
        step('fix', 0, 1)
        try {
          const fixed = await repairClips(words, flagged.map((c) => ({ clip: c, note: first[c.id] })), strong, budget, bounds, usage)
          cancelled()
          const again = fixed.size > 0 ? await coldAll(words, [...fixed.values()], strong, budget, usage) : {}
          const next: ClipCandidate[] = []
          for (const c of alive) {
            if (first[c.id] === undefined) next.push(c)
            else {
              const f = fixed.get(c.id)
              if (f && again[f.id] === undefined) {
                next.push(f)
                info.fixed++
              } else info.removed++
            }
          }
          alive = dropOverlaps(next, fin.maxOverlap)
        } catch (e) {
          // починить не вышло: клипы остаются, как были, с подсказкой зрителя
          fail('Починить края клипов не удалось', e)
          notes = first
        }
      }
    } catch (e) {
      fail('Проверка «холодным зрителем» не удалась', e)
    }
    step('check', 1, 1)
  }

  const clips = alive
    .slice(0, fin.maxClips)
    .sort((a, b) => a.start - b.start)
    .map((c, id) => ({ ...c, id }))
  // подсказки зрителя были по прежним id: переносим по границам
  const outNotes: Record<number, string> = {}
  for (const c of clips) {
    const old = alive.find((a) => a.start === c.start && a.end === c.end)
    if (old && notes[old.id] !== undefined) outNotes[c.id] = notes[old.id]
  }
  return { clips, segments: t.segments, windows: t.windows, usage, warnings, proposed: t.raws.length, stats, notes: outNotes, judge: info }
}

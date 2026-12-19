/**
 * Что «Нарезка» отдаёт ИИ: все куски одного файла на таймлайне (или только выделенные). Слова переводятся во время таймлайна,
 * поэтому вырезанное (паузы, «эээ», лишнее) ИИ не видит и длина клипа считается без него. Куски, лежащие впритык и идущие
 * по файлу вперёд, образуют участок; клип не выходит за свой участок — не перескакивает через дыру или переставленный кусок.
 * Найденный клип (время таймлайна) переводится обратно в секунды файла: рамка клипа хранит именно их.
 */
import { fromCandidates, placement, type Clip } from './cut.ts'
import { itemEnd, itemTrackKind, mediaOf, srcToTl, tlToSrc, videoTracks, type Item, type Project } from './project.ts'
import { unloop } from './loop.ts'
import type { ClipCandidate, Run } from './clips.ts'
import type { Word } from './types.ts'
import { r3 } from './num.ts'

export interface ClipsSource {
  mediaId: string
  /** куски файла на таймлайне как есть: по ним распознаётся речь и ставятся субтитры */
  items: Item[]
  /** куски по порядку на таймлайне без наложений: круги развёрнуты, стоп-кадры файла между кусками тоже здесь */
  pieces: Item[]
  /** участки таймлайна, внутри которых может стоять клип */
  runs: Run[]
  /** сколько секунд таймлайна занимает всё это */
  duration: number
}

/** шаг между кусками, который ещё считается «впритык», с */
const TOUCH = 0.05

/** Видео со звуком на видеодорожке: такие куски «Нарезка» и берёт. */
function usable(p: Project, i: Item): boolean {
  if (i.kind !== 'media' || itemTrackKind(p, i) !== 'video') return false
  const m = mediaOf(p, i.mediaId)
  return !!m?.hasVideo && !!m.hasAudio
}

/**
 * Куски для «Нарезки». Выделено видео — только выделенные куски файла первого из них. Иначе — файл, который больше всех
 * занимает самую нижнюю видеодорожку с видео, и все его куски на видеодорожках. null — подходящего видео нет.
 */
export function clipsSource(p: Project, selected: string[]): ClipsSource | null {
  const sel = p.items.filter((i) => selected.includes(i.id) && usable(p, i)).sort((a, b) => a.start - b.start)
  let mediaId: string
  let items: Item[]
  if (sel.length > 0) {
    mediaId = sel[0].mediaId
    items = sel.filter((i) => i.mediaId === mediaId)
  } else {
    const track = [...videoTracks(p)].reverse().find((t) => p.items.some((i) => i.trackId === t.id && usable(p, i)))
    if (!track) return null
    const share = new Map<string, number>()
    for (const i of p.items) if (i.trackId === track.id && usable(p, i)) share.set(i.mediaId, (share.get(i.mediaId) ?? 0) + (itemEnd(i) - i.start))
    mediaId = [...share.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0]
    items = p.items.filter((i) => i.mediaId === mediaId && usable(p, i)).sort((a, b) => a.start - b.start)
  }
  // стоп-кадры этого файла на тех же дорожках: стоят между кусками и не рвут участок
  const tracks = new Set(items.map((i) => i.trackId))
  const freezes = p.items.filter((i) => i.kind === 'freeze' && i.mediaId === mediaId && tracks.has(i.trackId))
  // при равных краях первым идёт кусок с нижней дорожки (основное видео), копия поверх — пропускается
  const depth = new Map(p.tracks.map((t, i) => [t.id, i]))
  const all = [...items.flatMap(unloop), ...freezes].sort((a, b) => a.start - b.start || itemEnd(a) - itemEnd(b) || (depth.get(b.trackId) ?? 0) - (depth.get(a.trackId) ?? 0))
  // один и тот же момент может лежать на двух дорожках (например, копия поверх): берём то, что раньше, наложение пропускаем
  const pieces: Item[] = []
  for (const it of all) {
    const last = pieces[pieces.length - 1]
    if (last && it.start < itemEnd(last) - TOUCH) continue
    pieces.push(it)
  }
  const runs: Run[] = []
  let lastMedia: Item | null = null
  for (const it of pieces) {
    const run = runs[runs.length - 1]
    const touches = !!run && Math.abs(it.start - run.end) <= TOUCH
    // идёт по файлу вперёд: следующий кусок начинается не раньше, чем кончился предыдущий (иначе это перестановка)
    const forward = it.kind === 'freeze' || !lastMedia || it.in >= lastMedia.out - TOUCH
    if (touches && forward) run.end = r3(itemEnd(it))
    else runs.push({ start: r3(it.start), end: r3(itemEnd(it)) })
    if (it.kind === 'media') lastMedia = it
    else if (!touches) lastMedia = null
  }
  // участок из одних стоп-кадров клипа не даст
  const withMedia = runs.filter((r) => pieces.some((i) => i.kind === 'media' && i.start < r.end - 1e-6 && itemEnd(i) > r.start + 1e-6))
  return { mediaId, items, pieces, runs: withMedia, duration: r3(withMedia.reduce((n, r) => n + r.end - r.start, 0)) }
}

/**
 * Куски, по которым «Нарезка» распознаёт речь и ставит субтитры: те, что попали в pieces. Копия того же места на другой
 * дорожке (наложение) сюда не входит — иначе субтитры встали бы дважды и текст на экране задвоился.
 */
export function shownItems(src: ClipsSource): Item[] {
  const ids = new Set(src.pieces.filter((i) => i.kind === 'media').map((i) => i.id))
  return src.items.filter((i) => ids.has(i.id))
}

/** Слова файла во времени таймлайна: только те, что видны в кусках (середина слова внутри куска). */
export function sourceWords(p: Project, src: ClipsSource): Word[] {
  // слова по середине, по возрастанию: для каждого куска — двоичный поиск первого (после «Пауз» кусков бывает под тысячу)
  const all = (p.words[src.mediaId] ?? []).map((w) => ({ w, mid: (w.start + w.end) / 2 })).sort((x, y) => x.mid - y.mid)
  const firstFrom = (t: number): number => {
    let lo = 0
    let hi = all.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (all[m].mid < t) lo = m + 1
      else hi = m
    }
    return lo
  }
  const out: Word[] = []
  for (const it of src.pieces) {
    if (it.kind !== 'media') continue
    const a = it.start
    const b = itemEnd(it)
    for (let k = firstFrom(it.in); k < all.length && all[k].mid < it.out; k++) {
      const w = all[k].w
      const s = Math.min(b, Math.max(a, srcToTl(it, w.start)))
      const e = Math.min(b, Math.max(a, srcToTl(it, w.end)))
      if (e > s) out.push({ id: 0, text: w.text, start: r3(s), end: r3(e) })
    }
  }
  return out.sort((x, y) => x.start - y.start).map((w, id) => ({ ...w, id }))
}

/**
 * Время таймлайна → секунды файла. edge: у начала клипа берётся кусок, который с этой точки идёт, у конца — который в ней кончается.
 * Точка на стоп-кадре: начало — с начала следующего куска, конец — по концу предыдущего. null — точка вне кусков.
 */
export function toSource(src: ClipsSource, t: number, edge: 'start' | 'end'): number | null {
  const media = src.pieces.filter((i) => i.kind === 'media')
  const eps = 1e-6
  const hit = media.find((i) => (edge === 'start' ? t >= i.start - eps && t < itemEnd(i) - eps : t > i.start + eps && t <= itemEnd(i) + eps))
  if (hit) return r3(Math.min(hit.out, Math.max(hit.in, tlToSrc(hit, t))))
  if (edge === 'start') {
    const next = media.find((i) => i.start >= t - eps)
    return next && next.start - t < 30 ? r3(next.in) : null
  }
  const prev = [...media].reverse().find((i) => itemEnd(i) <= t + eps)
  return prev && t - itemEnd(prev) < 30 ? r3(prev.out) : null
}

/**
 * Клипы от ИИ (время таймлайна) — в рамки (секунды файла). Рамка, которую таймлайн показал бы не там, где её нашёл ИИ
 * (кусок того же места файла лежит ещё где-то), отбрасывается: dropped — сколько таких.
 */
export function clipsFromSource(
  p: Project,
  src: ClipsSource,
  cands: ClipCandidate[],
  notes: Record<number, string> = {},
  canvas: { w: number; h: number } | null = null
): { clips: Clip[]; dropped: number; chainOf: number[] } {
  const mapped: ClipCandidate[] = []
  const wanted = new Map<number, { start: number; end: number }>()
  /** цепочки («Серии»), у которых хоть одна часть не встала: остальные части без неё не нужны */
  const broken = new Set<number>()
  let dropped = 0
  for (const c of cands) {
    const s = toSource(src, c.start, 'start')
    const e = toSource(src, c.end, 'end')
    if (s === null || e === null || e - s < 1) {
      dropped++
      if (c.chain !== undefined) broken.add(c.chain)
      continue
    }
    mapped.push({ ...c, start: s, end: e })
    wanted.set(c.id, { start: c.start, end: c.end })
  }
  const built = fromCandidates(src.mediaId, mapped, notes, canvas)
  const clips: Clip[] = []
  const chainOf: number[] = []
  built.forEach((clip, k) => {
    const want = wanted.get(mapped[k].id)
    const at = placement(p, clip)
    if (!want || !at || Math.abs(at.start - want.start) > 0.3 || Math.abs(at.end - want.end) > 0.3) {
      dropped++
      if (mapped[k].chain !== undefined) broken.add(mapped[k].chain as number)
    } else {
      clips.push(clip)
      chainOf.push(mapped[k].chain ?? -1)
    }
  })
  if (broken.size === 0) return { clips, dropped, chainOf }
  // серия с дырой хуже её отсутствия: оставшиеся части выбрасываем вместе с упавшими
  const whole = clips.filter((_, k) => !broken.has(chainOf[k]))
  return { clips: whole, dropped: dropped + clips.length - whole.length, chainOf: chainOf.filter((ch) => !broken.has(ch)) }
}

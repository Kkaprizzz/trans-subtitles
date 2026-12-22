/**
 * «Нарезка»: рамки-клипы (Clip из project.ts) — чистые операции. Рамка хранит отрезок файла (время исходника),
 * поэтому едет за видео; рамка, накрывающая не одно место файла, помнит ещё и края (Clip.span). Где она стоит на таймлайне, считает placement. Для экспорта проект обрезается под рамку
 * (cropProject), и дальше работает обычный экспорт таймлайна.
 */
import { shiftAll, cleanLook, removeMedia, projectDuration, type ClipLook, type ClipScene } from './project.ts'
import { DEFAULT_FRAME, fitSize, patchFrameValues, type Frame as ItemFrame } from './frame.ts'
import { newEffect, type Effect } from './effects.ts'
import { evalKeys, noKeys, sliceEffects } from './anim.ts'
import { applyFaceTrack } from './mix.ts'
import { unloop } from './loop.ts'
import { addSubtitles, insertMedia, isLayer, itemEnd, itemTrackKind, mediaOf, MIN_CLIP, MIN_ITEM, newProject, srcToTl, tlToSrc, uid, type Clip, type ClipEdge, type Framing, type Item, type Project, type Track } from './project.ts'
import type { ClipCandidate } from './clips.ts'
import { DEFAULT_STYLE, normalizeStyle, type SubtitleStyle } from './timeline.ts'
import type { Word } from './types.ts'
import { clamp, r3, even } from './num.ts'

export type { Clip, Framing }

const sameFile = (a: Clip, b: Clip): boolean => a.mediaId === b.mediaId

export const DEFAULT_CLIP_LEN = 30

export function makeClip(mediaId: string, start: number, end: number, extra: Partial<Clip> = {}): Clip {
  return {
    id: uid('c'),
    mediaId,
    start: r3(start),
    end: r3(end),
    title: '',
    description: '',
    hashtags: [],
    reason: '',
    score: null,
    approx: false,
    note: '',
    framing: 'crop',
    offsetX: 0.5,
    enabled: true,
    ...extra
  }
}

export function fromCandidates(mediaId: string, cands: ClipCandidate[], notes: Record<number, string> = {}, canvas: { w: number; h: number } | null = null): Clip[] {
  return cands.map((c) =>
    makeClip(mediaId, c.start, c.end, {
      title: c.title,
      description: c.description,
      hashtags: c.hashtags,
      reason: c.reason,
      score: c.score,
      approx: c.approx,
      note: notes[c.id] ?? '',
      canvas: canvas ? { ...canvas } : null
    })
  )
}

// --- где рамка стоит на таймлайне ---

export interface Placement {
  /** секунды таймлайна */
  start: number
  end: number
  /** кусок, на котором лежит большая часть рамки */
  itemId: string
}

/** Куски файла, из которых рамка берёт картинку: звук, отделённый от видео, лежит на звуковой дорожке и не в счёт. */
function mediaItems(p: Project, mediaId: string): Item[] {
  const hasVideo = !!mediaOf(p, mediaId)?.hasVideo
  // зацикленный кусок — по кругам: рамке нужны настоящие секунды файла
  return p.items.filter((i) => i.kind === 'media' && i.mediaId === mediaId && (!hasVideo || itemTrackKind(p, i) === 'video')).flatMap(unloop)
}

/**
 * Куски файла рамки, которых она касается. Если файл лежит на таймлайне несколькими отдельными местами,
 * берём то место (цепочку впритык лежащих кусков), где пересечение с рамкой больше всего.
 */
export function placement(p: Project, c: Clip): Placement | null {
  return spanPlacement(p, c) ?? filePlacement(p, c)
}

/** Куски, за которые держатся края свободной рамки: картинка любого файла (у клипа из звукового файла — и его звук). */
const edgePieces = (p: Project, ownId: string): Item[] =>
  p.items.filter((i) => i.kind === 'media' && (itemTrackKind(p, i) === 'video' ? !!mediaOf(p, i.mediaId)?.hasVideo : i.mediaId === ownId && !mediaOf(p, ownId)?.hasVideo))

const EDGE_EPS = 2e-3

/** Где сейчас край свободной рамки. Кусок разрезали — берётся половина с этой секундой; секунду вырезали — ближайшая оставшаяся внутри рамки. */
function edgeAt(pieces: Item[], e: ClipEdge, side: 'from' | 'to'): number | null {
  const list = pieces.filter((i) => i.mediaId === e.mediaId)
  if (list.length === 0) return null
  const own = list.find((i) => i.id === e.itemId)
  const holds = list.filter((i) => e.src >= i.in - EDGE_EPS && e.src <= i.out + EDGE_EPS)
  const pos = (i: Item): number => srcToTl(i, clamp(e.src, i.in, i.out)) + e.d
  // секунда ровно на стыке двух кусков принадлежит тому, что внутри рамки (кроме края, стоящего в пустоте: он держится за свой кусок)
  const seam = (i: Item): number => Math.abs(e.d) <= EDGE_EPS && (side === 'from' ? e.src > i.out - EDGE_EPS : e.src < i.in + EDGE_EPS) ? 1 : 0
  if (holds.length > 0) {
    if (own && holds.includes(own) && (seam(own) === 0 || holds.length === 1)) return pos(own)
    const near = own ? own.start : 0
    return pos(holds.reduce((a, b) => (seam(b) - seam(a) || Math.abs(b.start - near) - Math.abs(a.start - near)) < 0 ? b : a))
  }
  if (side === 'from') {
    const next = list.filter((i) => i.in > e.src)
    return next.length > 0 ? next.reduce((a, b) => (b.in < a.in ? b : a)).start + e.d : pos(list.reduce((a, b) => (b.out > a.out ? b : a)))
  }
  const prev = list.filter((i) => i.out < e.src)
  return prev.length > 0 ? itemEnd(prev.reduce((a, b) => (b.out > a.out ? b : a))) + e.d : pos(list.reduce((a, b) => (b.in < a.in ? b : a)))
}

/** Место свободной рамки (Clip.span); null — рамка обычная или держаться больше не за что. */
function spanPlacement(p: Project, c: Clip): Placement | null {
  if (!c.span) return null
  const pieces = edgePieces(p, c.mediaId)
  const f = edgeAt(pieces, c.span.from, 'from')
  const t = edgeAt(pieces, c.span.to, 'to')
  if (f === null && t === null) return null
  const start = Math.max(0, f ?? (t as number) - c.span.len)
  const dur = projectDuration(p)
  let end = t ?? start + c.span.len
  // куски переставили местами: край «до» оказался левее края «от» — остаётся длина
  if (end - start < MIN_CLIP / 2) end = start + c.span.len
  end = Math.min(end, dur)
  if (end - start < MIN_ITEM) return null
  const over = (i: Item): number => Math.min(itemEnd(i), end) - Math.max(i.start, start)
  const main = [...pieces].sort((a, b) => Number(b.mediaId === c.mediaId && over(b) > 0) - Number(a.mediaId === c.mediaId && over(a) > 0) || over(b) - over(a))[0]
  return { start: r3(start), end: r3(end), itemId: main?.id ?? '' }
}

function filePlacement(p: Project, c: Clip): Placement | null {
  const media = mediaItems(p, c.mediaId).filter((i) => i.in < c.end - 1e-6 && i.out > c.start + 1e-6)
  if (media.length === 0) return null
  // стоп-кадры этого файла внутри рамки — её часть: лежат между кусками видео и склеивают их в одну цепочку
  const spanFrom = Math.min(...media.map((i) => i.start))
  const spanTo = Math.max(...media.map(itemEnd))
  const freezes = p.items.filter((i) => i.kind === 'freeze' && i.mediaId === c.mediaId && i.start >= spanFrom - 0.05 && itemEnd(i) <= spanTo + 0.05)
  const hit = [...media, ...freezes].sort((a, b) => a.start - b.start)
  const overlap = (i: Item): number => (i.kind === 'freeze' ? 0 : Math.min(i.out, c.end) - Math.max(i.in, c.start))
  const chains: Item[][] = []
  for (const i of hit) {
    const last = chains[chains.length - 1]
    if (last && i.start <= itemEnd(last[last.length - 1]) + 0.05) last.push(i)
    else chains.push([i])
  }
  const best = chains.reduce((a, b) => (b.reduce((n, i) => n + overlap(i), 0) > a.reduce((n, i) => n + overlap(i), 0) ? b : a))
  const first = best[0]
  // конец — по куску, который кончается последним, а не начинается: копия поверх («наезд» на V2) короче основного куска
  const last = best.reduce((a, b) => (itemEnd(b) > itemEnd(a) ? b : a))
  const start = first.kind === 'freeze' ? first.start : srcToTl(first, Math.max(first.in, c.start))
  const end = last.kind === 'freeze' ? itemEnd(last) : srcToTl(last, Math.min(last.out, c.end))
  const main = best.reduce((a, b) => (overlap(b) > overlap(a) ? b : a))
  return { start: r3(start), end: r3(Math.max(start, end)), itemId: main.id }
}

/**
 * Рамка, у которой видео убрали с таймлайна, запоминает, где стояла, и остаётся там серой. Вызывается при каждой правке проекта
 * (prev → next): запоминается место из prev, если в next у клипа места уже нет. Вернулось видео — память стирается.
 * Если ничего не изменилось, возвращается тот же next.
 */
export function rememberPlaces(prev: Project, next: Project): Project {
  if (next.clips.length === 0) return next
  let changed = false
  const clips = next.clips.map((c) => {
    const now = placement(next, c)
    if (now) {
      if (c.lastAt) {
        changed = true
        return { ...c, lastAt: null }
      }
      return c
    }
    if (c.lastAt) return c
    const before = prev.clips.find((x) => x.id === c.id)
    const was = before ? placement(prev, before) : null
    if (!was) return c
    changed = true
    return { ...c, lastAt: { start: was.start, end: was.end } }
  })
  return changed ? { ...next, clips } : next
}

/**
 * Клип прямо из файла, когда видео убрано с таймлайна: свой маленький проект из диапазона клипа (видео со звуком) и, если у файла
 * есть распознанные слова, субтитров. Размеры, стиль и слова — как у проекта. null — файла уже нет в проекте.
 */
export function clipSourceProject(p: Project, c: Clip): Project | null {
  const m = mediaOf(p, c.mediaId)
  if (!m) return null
  const base: Project = { ...p, items: [], markers: [], clips: [], tracks: newProject(p.name).tracks }
  const ins = insertMedia(base, c.mediaId, 0)
  if (!ins.id) return null
  const withSubs = (p.words[c.mediaId]?.length ?? 0) > 0 ? addSubtitles(ins.p, [ins.id]) : ins.p
  return cropProject(withSubs, c.start, c.end)
}

/** Рамки в порядке на таймлайне (потом те, что без видео — по времени исходника). */
export function orderedClips(p: Project): Array<{ clip: Clip; at: Placement | null }> {
  return p.clips
    .map((clip) => ({ clip, at: placement(p, clip) }))
    .sort((a, b) => {
      if (a.at && b.at) return a.at.start - b.at.start || a.clip.start - b.clip.start
      if (a.at) return -1
      if (b.at) return 1
      return a.clip.start - b.clip.start
    })
}

const clampTo = (t: number, i: Item): number => clamp(t, i.start, itemEnd(i))

// --- операции над рамками ---

const fileDuration = (p: Project, mediaId: string): number => p.media.find((m) => m.id === mediaId)?.duration ?? 0

/** За что держится край рамки в точке t: кусок под краем, иначе ближайший кусок внутри рамки, иначе ближайший вообще. */
function makeEdge(pieces: Item[], ownId: string, side: 'from' | 'to', a: number, b: number): ClipEdge | null {
  const t = side === 'from' ? a : b
  const on = (i: Item, at: number): ClipEdge => {
    const src = r3(tlToSrc(i, at))
    return { mediaId: i.mediaId, itemId: i.id, src, d: r3(t - srcToTl(i, src)) }
  }
  const under = pieces.filter((i) => (side === 'from' ? i.start <= t + EDGE_EPS && itemEnd(i) > t + EDGE_EPS : i.start < t - EDGE_EPS && itemEnd(i) >= t - EDGE_EPS))
  const best = under.find((i) => i.mediaId === ownId) ?? under[0]
  if (best) return on(best, clampTo(t, best))
  const inside = pieces.filter((i) => i.start < b && itemEnd(i) > a)
  if (inside.length > 0) {
    if (side === 'from') {
      const first = inside.reduce((x, y) => (y.start < x.start ? y : x))
      return on(first, first.start)
    }
    const last = inside.reduce((x, y) => (itemEnd(y) > itemEnd(x) ? y : x))
    return on(last, itemEnd(last))
  }
  if (pieces.length === 0) return null
  const near = pieces.reduce((x, y) => (Math.abs(clampTo(t, y) - t) < Math.abs(clampTo(t, x) - t) ? y : x))
  return on(near, clampTo(t, near))
}

/** Отрезок файла под рамкой a–b: самое длинное непрерывное место файла (по нему ИИ читает речь, из него клип берётся, если видео убрали). null — файла под рамкой нет. */
function fileRange(p: Project, mediaId: string, a: number, b: number): { start: number; end: number; shown: number } | null {
  const cut = (i: Item): number => Math.min(itemEnd(i), b) - Math.max(i.start, a)
  const list = mediaItems(p, mediaId).filter((i) => cut(i) > EDGE_EPS).sort((x, y) => x.start - y.start)
  if (list.length === 0) return null
  const chains: Item[][] = []
  for (const i of list) {
    const last = chains.at(-1)
    const prev = last?.at(-1)
    // вперемешку или с пропуском по таймлайну — уже другое место
    if (last && prev && i.start <= itemEnd(prev) + 0.05 && i.in >= prev.out - 0.05) last.push(i)
    else chains.push([i])
  }
  const sum = (ch: Item[]): number => ch.reduce((n, i) => n + cut(i), 0)
  const best = chains.reduce((x, y) => (sum(y) > sum(x) ? y : x))
  const last = best[best.length - 1]
  let start = tlToSrc(best[0], Math.max(best[0].start, a))
  let end = tlToSrc(last, Math.min(itemEnd(last), b))
  // короче секунды клип не хранится: добираем соседние секунды файла
  end = Math.max(end, Math.min(fileDuration(p, mediaId), start + MIN_CLIP))
  start = Math.max(0, Math.min(start, end - MIN_CLIP))
  return { start: r3(start), end: r3(end), shown: list.reduce((n, i) => n + cut(i), 0) }
}

/**
 * Рамка ставится на отрезок таймлайна a–b: через дырки, стоп-кадры и чужие видео. Если это одно место файла, рамка хранится
 * как обычно (секунды файла), иначе запоминаются края (Clip.span). Рамка открывавшегося клипа заморожена.
 */
export function setClipRange(p: Project, id: string, a: number, b: number): Project {
  const c = p.clips.find((x) => x.id === id)
  if (!c || c.seq) return p
  const from = r3(Math.max(0, a))
  const to = r3(Math.max(from + MIN_CLIP, b))
  const pieces = edgePieces(p, c.mediaId)
  let mediaId = c.mediaId
  let range = fileRange(p, mediaId, from, to)
  if (!range) {
    // своего видео под рамкой больше нет — клип переходит к тому, которого под ней больше всего
    for (const m of new Set(pieces.map((i) => i.mediaId))) {
      const r = fileRange(p, m, from, to)
      if (r && (!range || r.shown > range.shown)) {
        range = r
        mediaId = m
      }
    }
  }
  const base: Clip = { ...c, mediaId, start: range?.start ?? c.start, end: range?.end ?? c.end, span: null }
  const at = filePlacement(p, base)
  let next = base
  if (!at || Math.abs(at.start - from) > EDGE_EPS || Math.abs(at.end - to) > EDGE_EPS) {
    const f = makeEdge(pieces, mediaId, 'from', from, to)
    const t = makeEdge(pieces, mediaId, 'to', from, to)
    if (!f || !t) return p
    next = { ...base, span: { from: f, to: t, len: r3(to - from) } }
  }
  return { ...p, clips: p.clips.map((x) => (x.id === id ? next : x)) }
}

/** Новая рамка вручную: len секунд таймлайна от t, что бы там ни лежало; урезается только концом таймлайна. null — видео нет или места меньше секунды. */
export function addClip(p: Project, t: number, len = DEFAULT_CLIP_LEN, extra: Partial<Clip> = {}): { p: Project; id: string } | null {
  const end = Math.min(t + len, projectDuration(p))
  if (end - t < MIN_CLIP) return null
  const pieces = p.items.filter((i) => i.kind === 'media' && itemTrackKind(p, i) === 'video' && mediaOf(p, i.mediaId)?.hasVideo)
  // дорожка выше — раньше в списке: клип считается клипом того видео, что видно под курсором, иначе — которого под рамкой больше
  const row = (i: Item): number => p.tracks.findIndex((x) => x.id === i.trackId)
  const under = pieces.filter((i) => i.start <= t && itemEnd(i) > t).sort((a, b) => row(a) - row(b))[0]
  const most = [...pieces].sort((a, b) => Math.min(itemEnd(b), end) - Math.max(b.start, t) - (Math.min(itemEnd(a), end) - Math.max(a.start, t)))[0]
  const it = under ?? most
  if (!it) return null
  const c = makeClip(it.mediaId, 0, MIN_CLIP, extra)
  const next = setClipRange({ ...p, clips: [...p.clips, c] }, c.id, t, end)
  return { p: next, id: c.id }
}

/** Край рамки на секунду таймлайна t: упирается в начало и конец таймлайна, длина не меньше MIN_CLIP. С другими рамками можно пересекаться. */
export function setClipEdge(p: Project, id: string, edge: 'start' | 'end', t: number): Project {
  const c = p.clips.find((x) => x.id === id)
  const at = c && placement(p, c)
  if (!at) return p
  return edge === 'start' ? setClipRange(p, id, clamp(t, 0, Math.max(0, at.end - MIN_CLIP)), at.end) : setClipRange(p, id, at.start, Math.min(t, projectDuration(p)))
}

/** Сдвиг всей рамки на delta секунд таймлайна: длина та же, упирается в начало и конец таймлайна. */
export function moveClipBy(p: Project, id: string, delta: number): Project {
  const c = p.clips.find((x) => x.id === id)
  const at = c && placement(p, c)
  if (!at) return p
  const len = at.end - at.start
  const start = clamp(at.start + delta, 0, Math.max(0, projectDuration(p) - len))
  return setClipRange(p, id, start, start + len)
}

/** Копия рамки на том же месте (сразу после оригинала в списке): те же границы, тексты и настройки; к названию добавляется «(копия)». */
export function duplicateClip(p: Project, id: string): { p: Project; id: string } | null {
  const i = p.clips.findIndex((x) => x.id === id)
  if (i < 0) return null
  const src = p.clips[i]
  const copy: Clip = { ...src, id: uid('c'), title: src.title ? `${src.title} (копия)`.slice(0, 120) : '', hashtags: [...src.hashtags], lastAt: src.lastAt ? { ...src.lastAt } : null, look: src.look ? (JSON.parse(JSON.stringify(src.look)) as ClipLook) : null, canvas: src.canvas ? { ...src.canvas } : null, seq: src.seq ? (JSON.parse(JSON.stringify(src.seq)) as ClipScene) : null }
  const clips = [...p.clips]
  clips.splice(i + 1, 0, copy)
  return { p: { ...p, clips }, id: copy.id }
}

export function patchClip(p: Project, id: string, patch: Partial<Pick<Clip, 'title' | 'description' | 'hashtags' | 'framing' | 'offsetX' | 'enabled' | 'note' | 'canvas'>>): Project {
  const safe = { ...patch }
  if (safe.offsetX !== undefined) safe.offsetX = clamp(safe.offsetX, 0, 1)
  return { ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...safe } : c)) }
}

/** Правка своих настроек клипа: пустые и нейтральные значения не хранятся; style: null — вернуть стиль проекта. */
export function patchLook(p: Project, id: string, patch: Omit<Partial<ClipLook>, 'style'> & { style?: Partial<SubtitleStyle> | null }): Project {
  return {
    ...p,
    clips: p.clips.map((c) => {
      if (c.id !== id) return c
      const merged = { ...(c.look ?? {}), ...patch } as Record<string, unknown>
      if (patch.style === null) delete merged.style
      return { ...c, look: cleanLook(merged) }
    })
  }
}

/** Фильтры клипа как эффекты куска (блюр, чёрно-белый, цветокоррекция) — те же, что в инспекторе куска. */
export function clipEffects(look: ClipLook | null | undefined): Effect[] {
  const out: Effect[] = []
  if (!look) return out
  if (look.blur) out.push({ ...newEffect('blur'), values: { strength: look.blur } })
  if (look.bw) out.push({ ...newEffect('bw'), values: { strength: look.bw } })
  if (look.brightness || look.contrast || look.saturation) {
    out.push({ ...newEffect('color'), values: { brightness: look.brightness ?? 0, contrast: look.contrast ?? 0, saturation: look.saturation ?? 0 } })
  }
  return out
}

/** Стиль субтитров клипа: стиль проекта (в вертикальном кадре — ниже и уже, мимо плашек соцсетей), поверх него — свои правки клипа. */
export function clipStyleFor(projectStyle: SubtitleStyle | null | undefined, look: ClipLook | null | undefined, portrait = true): SubtitleStyle {
  const base = normalizeStyle(projectStyle ?? DEFAULT_STYLE)
  return normalizeStyle({ ...(portrait ? clipSubtitleStyle(base) : base), ...(look?.style ?? {}) })
}

/** Общая громкость и появление/исчезновение готового ролика; undefined — ничего не меняется. */
export interface ClipMaster {
  volume: number
  fadeIn: number
  fadeOut: number
}
export function clipMaster(look: ClipLook | null | undefined): ClipMaster | undefined {
  if (!look) return undefined
  const m = { volume: (look.volume ?? 100) / 100, fadeIn: look.fadeIn ?? 0, fadeOut: look.fadeOut ?? 0 }
  return m.volume !== 1 || m.fadeIn > 0 || m.fadeOut > 0 ? m : undefined
}

/** Множитель появления/исчезновения в момент t (секунды таймлайна) для клипа на отрезке start–end: 0 — чёрный, 1 — как есть. */
export function clipFade(m: ClipMaster | undefined, start: number, end: number, t: number): number {
  if (!m) return 1
  let f = 1
  if (m.fadeIn > 0) f = Math.min(f, (t - start) / m.fadeIn)
  if (m.fadeOut > 0) f = Math.min(f, (end - t) / m.fadeOut)
  return Math.min(1, Math.max(0, f))
}

/** Фильтры клипа ложатся на картинку всех его кусков (субтитры и надписи рисуются отдельно и остаются чистыми). */
export function withClipLook(p: Project, look: ClipLook | null | undefined): Project {
  const fx = clipEffects(look)
  if (fx.length === 0) return p
  return { ...p, items: p.items.map((i) => (i.kind === 'media' || i.kind === 'freeze' ? { ...i, effects: [...i.effects, ...fx] } : i)) }
}

export function deleteClip(p: Project, id: string): Project {
  return { ...p, clips: p.clips.filter((c) => c.id !== id) }
}

/**
 * Рамки от ИИ в проект. replace — сперва убрать все рамки этого файла; иначе добавить к текущим,
 * пропуская те, что пересекаются с уже стоящими (чтобы не плодить дубли). Новые между собой не сравниваются:
 * наложения среди них уже убрал отбор (clips.ts), а соседние клипы касаются краями с запасом.
 */
export function putClips(p: Project, mediaId: string, add: Clip[], replace: boolean): Project {
  const base = replace ? p.clips.filter((c) => c.mediaId !== mediaId) : p.clips
  const clash = new Set(clashingClips(p, mediaId, add, replace).map((c) => c.id))
  const kept = [...base, ...add.filter((c) => !clash.has(c.id))]
  return { ...p, clips: kept.sort((a, b) => (a.mediaId === b.mediaId ? a.start - b.start : 0)) }
}

/** Какие из новых рамок putClips пропустит: они пересекаются с уже стоящими (при замене старые рамки файла не в счёт). */
export function clashingClips(p: Project, mediaId: string, add: Clip[], replace: boolean): Clip[] {
  const base = replace ? p.clips.filter((c) => c.mediaId !== mediaId) : p.clips
  const NEAR = 0.1
  return add.filter((c) => base.some((k) => sameFile(k, c) && c.start < k.end - NEAR && k.start < c.end - NEAR))
}

/**
 * Привязка к границе слова: начало тянется к началам слов, конец — к концам (tol — секунды).
 * Слова отсортированы.
 */
export function snapToWords(t: number, words: Word[], edge: 'start' | 'end', tol: number): number {
  if (words.length === 0 || tol <= 0) return t
  let lo = 0
  let hi = words.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (words[mid].end < t) lo = mid + 1
    else hi = mid
  }
  let best = t
  let bestD = tol
  for (let i = Math.max(0, lo - 2); i <= Math.min(words.length - 1, lo + 2); i++) {
    const b = edge === 'start' ? words[i].start : words[i].end
    const d = Math.abs(b - t)
    if (d <= bestD) {
      best = b
      bestD = d
    }
  }
  return best
}

// --- проект под рамку ---

/**
 * Оставляет в проекте только отрезок таймлайна [a, b] и сдвигает его к нулю: куски обрезаются по краям,
 * дальние отбрасываются, метки и рамки не нужны. Связь субтитров с видео сохраняется (обрезаются одинаково).
 */
export function cropProject(p: Project, a: number, b: number): Project {
  const items: Item[] = []
  for (const it of p.items) {
    const end = itemEnd(it)
    const s = Math.max(it.start, a)
    const e = Math.min(end, b)
    if (e - s < MIN_ITEM / 2) continue
    // ключи и анимации едут вместе с куском: подрезка слева сдвигает ключи (finish оставит ключи в пределах длины)
    const keys = shiftAll(it.keys, s - it.start)
    // анимации продолжаются так, будто кусок не резали: до рамки они «уже прошли», после неё «ещё не начались»
    const effects = sliceEffects(it.effects, end - it.start, s - it.start, e - it.start)
    if (it.kind === 'freeze' || isLayer(it)) items.push({ ...it, start: r3(s - a), out: r3(it.in + (e - s)), keys, effects })
    else items.push({ ...it, start: r3(s - a), in: r3(tlToSrc(it, s)), out: r3(tlToSrc(it, e)), keys, effects })
  }
  return { ...p, items, markers: [], clips: [] }
}

// --- кадр 9:16 ---


/**
 * Цепочка фильтров, превращающая вход label в кадр W×H для кусков файла рамки.
 * crop: заполняем кадр (масштаб с запасом) и режем со сдвигом offsetX по горизонтали.
 * fit-blur: фон — та же картинка, уменьшенная, размытая и растянутая; сверху видео целиком.
 */
/** Окно кропа, идущее за лицом, как выражения ffmpeg от времени t: центр (доли картинки) и приближение (1 — «заполнить кадр»; нет — без приближения). */
export interface FaceFollow {
  x: string
  y?: string
  z?: string
  /** размеры картинки файла, px: нужны при приближении, чтобы считать размер приближённой картинки без iw/ih (crop помнит их с момента настройки) */
  srcW?: number
  srcH?: number
}

/**
 * Кусок уже скадрирован вручную под вертикаль: проект вертикальный, а у куска свой «Кадр» — масштаб, сдвиг, кроп или ключи
 * масштаба/положения (зеркало, прозрачность и эффекты не в счёт). Такой кусок идёт в клип ровно как на таймлайне:
 * кроп или блюр клипа и трекинг лица его не трогают (иначе кроп растягивал картинку на весь кадр, а сверху ложились
 * ещё и его 316 % — клип выходил втрое ближе, чем в редакторе).
 */
export function ownFraming(p: Pick<Project, 'canvas'>, it: Pick<Item, 'frame' | 'keys'>): boolean {
  if (!p.canvas || p.canvas.h <= p.canvas.w) return false
  const f = it.frame
  return f.scale !== 100 || f.x !== 0 || f.y !== 0 || f.cl !== 0 || f.cr !== 0 || f.ct !== 0 || f.cb !== 0 || it.keys.x.length > 0 || it.keys.y.length > 0 || it.keys.scale.length > 0
}

/** Кадрируется ли кусок кадром клипа (кроп/блюр): он из файла клипа и не скадрирован вручную (см. ownFraming). */
export const clipFrames = (p: Pick<Project, 'canvas'>, it: Pick<Item, 'mediaId' | 'frame' | 'keys'>, mediaId: string): boolean => it.mediaId === mediaId && !ownFraming(p, it)

export function framingChain(input: string, output: string, framing: Framing, offsetX: number, W: number, H: number, tag: string, follow?: FaceFollow): string[] {
  const w = even(W)
  const h = even(H)
  if (framing === 'crop') {
    // follow — выражение от времени t: где лицо (доля ширины картинки). Окно кропа ставится лицом в центр, ручной сдвиг клипа
    // (offsetX, 0.5 — без сдвига) добавляется поверх; за края картинки окно не выходит
    const manual = (clamp(offsetX, 0, 1) - 0.5).toFixed(4)
    if (follow?.z && follow.y && follow.srcW && follow.srcH) {
      // общий план: кадр приближается к лицу (масштаб меняется по времени, пересчитывается на каждом кадре), окно ходит и по высоте.
      // Размер приближённой картинки считаем сами: crop помнит iw/ih с момента настройки и при меняющемся размере ошибался бы.
      const k = `(max(${w}/${follow.srcW},${h}/${follow.srcH})*(${follow.z}))`
      const sw = `(2*trunc(${follow.srcW}*${k}/2))`
      const sh = `(2*trunc(${follow.srcH}*${k}/2))`
      return [
        `[${input}]scale=w='${sw}':h='${sh}':eval=frame,crop=${w}:${h}:'clip((${follow.x})*${sw}-ow/2+${manual}*(${sw}-ow),0,${sw}-ow)':'clip((${follow.y})*${sh}-oh/2,0,${sh}-oh)',setsar=1[${output}]`
      ]
    }
    const x = follow
      ? `'clip((${follow.x})*iw-ow/2+${manual}*(iw-ow),0,iw-ow)'`
      : `(iw-ow)*${clamp(offsetX, 0, 1).toFixed(4)}`
    return [`[${input}]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}:${x}:(ih-oh)/2,setsar=1[${output}]`]
  }
  const bw = even(w / 4)
  const bh = even(h / 4)
  return [
    `[${input}]split=2[bg${tag}][fg${tag}]`,
    `[bg${tag}]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},boxblur=12:2,scale=${w}:${h},setsar=1[bb${tag}]`,
    `[fg${tag}]scale=${w}:${h}:force_original_aspect_ratio=decrease,setsar=1[ff${tag}]`,
    `[bb${tag}][ff${tag}]overlay=(W-w)/2:(H-h)/2[${output}]`
  ]
}

/** Размер кадра клипа и стиль субтитров под него: тот же стиль, но блок уже и в нижней трети (мимо плашек соцсетей). */
export const CLIP_W = 1080
export const CLIP_H = 1920
export function clipSubtitleStyle(s: SubtitleStyle): SubtitleStyle {
  return { ...s, posY: 72, blockWidth: Math.min(s.blockWidth, 88) }
}

// --- имена и тексты ---

/** Часть имени файла из заголовка: кириллица остаётся, запрещённые символы убираются. */
export function slug(title: string, max = 60): string {
  return title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, max)
    .trim()
}

export function clipFileBase(index: number, clip: Clip): string {
  const n = String(index + 1).padStart(2, '0')
  const s = slug(clip.title)
  return s ? `${n} — ${s}` : `${n} — клип`
}

/** Есть ли у клипа хоть что-то из заголовка, описания и хэштегов. */
export function clipHasText(clip: Pick<Clip, 'title' | 'description' | 'hashtags'>): boolean {
  return clip.title.trim() !== '' || clip.description.trim() !== '' || clip.hashtags.length > 0
}

/** Текстовый файл рядом с роликом: заголовок, описание, хэштеги — для копипасты при заливке. Пустой клип — пустая строка (файл не пишем). */
export function clipText(clip: Clip): string {
  if (!clipHasText(clip)) return ''
  return [clip.title, '', clip.description, '', clip.hashtags.join(' ')].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

/** Речь клипа: слова файла, целиком попавшие в границы рамки (для подсказок ИИ и публикации). У свободной рамки — со всех кусков файла под ней. */
export function clipSpeech(p: Pick<Project, 'words' | 'items' | 'tracks' | 'media'>, clip: Clip): string {
  const words = p.words[clip.mediaId] ?? []
  const said = (start: number, end: number): string[] => words.filter((w) => w.start >= start - 0.01 && w.end <= end + 0.01).map((w) => w.text)
  const at = clip.span ? placement(p as Project, clip) : null
  if (!at) return said(clip.start, clip.end).join(' ')
  return mediaItems(p as Project, clip.mediaId)
    .filter((i) => i.start < at.end && itemEnd(i) > at.start)
    .sort((a, b) => a.start - b.start)
    .flatMap((i) => said(tlToSrc(i, Math.max(i.start, at.start)), tlToSrc(i, Math.min(itemEnd(i), at.end))))
    .join(' ')
}

// --- свой мини-таймлайн клипа ---

/** Кадр клипа, пока формат не выбирали: 9:16. */
export const LEGACY_CANVAS = { w: CLIP_W, h: CLIP_H }

/** Кадр, в котором выходит клип (старые клипы — 9:16). */
export function clipCanvas(c: Pick<Clip, 'canvas'>): { w: number; h: number } {
  return c.canvas ?? LEGACY_CANVAS
}

/** Новый клип выходит в кадре проекта; у проекта кадра ещё нет (нет видео) — 16:9. */
export const newClipCanvas = (p: Pick<Project, 'canvas'>): { w: number; h: number } => (p.canvas ? { ...p.canvas } : { w: 1920, h: 1080 })

export const isPortrait = (c: { w: number; h: number }): boolean => c.h > c.w

/** Длина клипа в секундах: у клипа со своим таймлайном — его длина, иначе длина рамки. */
export function clipLength(c: Pick<Clip, 'start' | 'end' | 'seq'>): number {
  return c.seq ? projectDuration({ items: c.seq.items } as Project) : c.end - c.start
}

/** Длина клипа, какой он выйдет: без вырезанного внутри рамки и с учётом скорости (рамка на таймлайне), иначе как clipLength. */
export function clipLengthIn(p: Project, c: Clip): number {
  if (c.seq) return clipLength(c)
  const at = placement(p, c)
  return at ? at.end - at.start : c.end - c.start
}

/** Своя геометрия куска: масштаб, сдвиг, кроп или ключи положения и масштаба (зеркало и прозрачность — не геометрия). */
const ownGeometry = (it: Pick<Item, 'frame' | 'keys'>): boolean => {
  const f = it.frame
  return f.scale !== 100 || f.x !== 0 || f.y !== 0 || f.cl !== 0 || f.cr !== 0 || f.ct !== 0 || f.cb !== 0 || it.keys.x.length > 0 || it.keys.y.length > 0 || it.keys.scale.length > 0
}

/**
 * Старый «Кроп» клипа как «Кадр» куска. Раньше экспорт сначала вырезал из картинки окно кадра клипа (по сдвигу offsetX,
 * с заполнением), а уже на него клал свой «Кадр» куска (масштаб, сдвиг, кроп, зеркало, прозрачность). Здесь то же самое
 * собирается в один «Кадр» относительно вписанной картинки: масштаб умножается на заполнение, сдвиг окна добавляется к X,
 * а при своей геометрии всё за окном срезается кропом. Зеркало — до кропа, поэтому окно у отзеркаленного куска с другой стороны.
 */
export function cropToFrame(it: Item, mw: number, mh: number, cv: { w: number; h: number }, offsetX: number): Item {
  const fit = fitSize(mw, mh, cv.w, cv.h)
  const k = Math.max(cv.w / fit.w, cv.h / fit.h)
  if (!(k > 1.0005)) return it
  const f = it.frame
  const off = f.flipH ? 1 - clamp(offsetX, 0, 1) : clamp(offsetX, 0, 1)
  const pw = fit.w * k
  const ph = fit.h * k
  const exX = pw - cv.w
  const exY = ph - cv.h
  // сдвиг, ставящий окно в центр кадра, при масштабе куска s (доля)
  const shift = (s: number): number => ((0.5 - off) * exX * s * 100) / cv.w
  const geo = ownGeometry(it)
  const patch: Partial<ItemFrame> = { scale: f.scale * k, x: f.x + shift(f.scale / 100) }
  if (geo) {
    const ww = cv.w / pw
    const wh = cv.h / ph
    patch.cl = ((exX * off) / pw + (ww * f.cl) / 100) * 100
    patch.cr = ((exX * (1 - off)) / pw + (ww * f.cr) / 100) * 100
    patch.ct = (exY / 2 / ph + (wh * f.ct) / 100) * 100
    patch.cb = (exY / 2 / ph + (wh * f.cb) / 100) * 100
  }
  const frame = patchFrameValues(f, patch)
  let keys = it.keys
  if (keys.scale.length > 0 || keys.x.length > 0) {
    const sAt = (t: number): number => evalKeys(it.keys.scale, f.scale, t)
    const times = [...new Set([...keys.scale.map((q) => q.t), ...keys.x.map((q) => q.t)])].sort((a, b) => a - b)
    const easeAt = (t: number): boolean => (keys.x.find((q) => q.t === t) ?? keys.scale.find((q) => q.t === t))?.ease ?? true
    keys = {
      ...keys,
      scale: keys.scale.map((q) => ({ ...q, v: q.v * k })),
      x: times.map((t) => ({ t, v: evalKeys(it.keys.x, f.x, t) + shift(sAt(t) / 100), ease: easeAt(t) }))
    }
  }
  return { ...it, frame, keys }
}

/** Кадр, который заполняет холст W×H без полос; окно кропа по горизонтали стоит по offsetX (0 — левый край, 1 — правый), как «Кроп» старых клипов. null — и так заполняет. */
export function fillFrame(mw: number, mh: number, W: number, H: number, offsetX: number): ItemFrame | null {
  const fit = fitSize(mw, mh, W, H)
  const k = Math.max(W / fit.w, H / fit.h)
  if (!(k > 1.0005)) return null
  const excess = fit.w * k - W
  return patchFrameValues(DEFAULT_FRAME, { scale: k * 100, x: ((0.5 - offsetX) * excess * 100) / W })
}

/** Сила размытого фона у старого клипа «Целиком на блюре» после переноса в мини-таймлайн. */
export const LEGACY_BG_BLUR = 60

/** Ручной сдвиг клипа (offsetX) поверх ключей X, построенных по лицу: окно кропа смещается на ту же долю, что и раньше. */
function shiftByOffset(it: Item, mw: number, mh: number, cv: { w: number; h: number }, offsetX: number): Item {
  if (Math.abs(offsetX - 0.5) < 1e-3 || it.keys.x.length === 0) return it
  const fit = fitSize(mw, mh, cv.w, cv.h)
  const x = it.keys.x.map((k) => {
    const pw = (fit.w * (it.keys.scale.length > 0 ? evalKeys(it.keys.scale, it.frame.scale, k.t) : it.frame.scale)) / 100
    const lim = (Math.max(0, pw - cv.w) / 2 / cv.w) * 100
    return { ...k, v: Math.min(lim, Math.max(-lim, k.v + (((0.5 - offsetX) * (pw - cv.w)) / cv.w) * 100)) }
  })
  return { ...it, keys: { ...it.keys, x } }
}

/**
 * Что кладётся в мини-таймлайн клипа при первом открытии: всё, что лежит на общем таймлайне в границах рамки
 * (или, если видео с таймлайна убрано, — кусок самого файла с субтитрами). Старое кадрирование клипа становится обычным «Кадром»
 * его кусков: «Кроп» с ручным сдвигом заполняет кадр клипа, слежение за лицом — ключи положения и масштаба. («Целиком на блюре»
 * кадр не трогает: куски лежат целиком, а размытый фон включается в настройках клипа, см. openClipScene.)
 */
export function sceneFromMain(p: Project, c: Clip): ClipScene | null {
  const at = placement(p, c)
  const base = at ? cropProject(p, at.start, at.end) : clipSourceProject(p, c)
  if (!base) return null
  const cv = clipCanvas(c)
  const media = mediaOf(p, c.mediaId)
  let work = base
  if (media?.hasVideo && c.framing === 'crop') {
    const mw = media.width ?? cv.w
    const mh = media.height ?? cv.h
    for (const it of base.items) {
      // кусок, скадрированный вручную под вертикальный проект, старый экспорт не трогал (ownFraming) — и здесь не трогаем
      if (!clipFrames(p, it, c.mediaId) || (it.kind !== 'media' && it.kind !== 'freeze')) continue
      if (it.kind === 'media' && it.face && it.face.length > 0 && !ownGeometry(it)) {
        const r = applyFaceTrack(work, it.id, it.face, cv)
        if (r.keyed) {
          // у отзеркаленного куска лицо на экране с другой стороны: сдвиги по X меняют знак
          const mirror = (x: Item): Item => (x.frame.flipH ? { ...x, keys: { ...x.keys, x: x.keys.x.map((q) => ({ ...q, v: -q.v })) }, frame: { ...x.frame, x: -x.frame.x } } : x)
          work = { ...r.p, items: r.p.items.map((x) => (x.id === it.id ? shiftByOffset(mirror(x), mw, mh, cv, x.frame.flipH ? 1 - c.offsetX : c.offsetX) : x)) }
          continue
        }
      }
      const cur = work.items.find((x) => x.id === it.id)
      if (cur) work = { ...work, items: work.items.map((x) => (x.id === it.id ? cropToFrame(cur, mw, mh, cv, c.offsetX) : x)) }
    }
  }
  return { tracks: work.tracks, items: work.items, markers: [] }
}

/**
 * Первое открытие клипа: его мини-таймлайн (копия общего) записывается в клип вместе с кадром (старые клипы — 9:16) и
 * размытым фоном (у «Целиком на блюре»). Уже открывавшийся клип остаётся как есть. null — клип не открыть (файла нет в проекте).
 */
export function openClipScene(p: Project, id: string): { p: Project; scene: ClipScene } | null {
  const c = p.clips.find((x) => x.id === id)
  if (!c) return null
  if (c.seq) return { p, scene: c.seq }
  const scene = sceneFromMain(p, c)
  if (!scene) return null
  const look = c.framing === 'fit-blur' && c.look?.bgBlur === undefined ? cleanLook({ ...(c.look ?? {}), bgBlur: LEGACY_BG_BLUR }) : (c.look ?? null)
  return { p: { ...p, clips: p.clips.map((k) => (k.id === id ? { ...k, seq: scene, canvas: { ...clipCanvas(k) }, look } : k)) }, scene }
}

/** Размытый фон клипа: у каждого куска-картинки на видеодорожке — копия без звука, растянутая на весь кадр и размытая, на отдельной дорожке под всеми. Только для показа и экспорта, в сцене клипа её нет. */
export const BG_TRACK = '__clip-bg__'
export function withClipBackground(p: Project, bgBlur: number | undefined): Project {
  if (!bgBlur || bgBlur <= 0 || !p.canvas) return p
  const cv = p.canvas
  const copies: Item[] = []
  for (const it of p.items) {
    if ((it.kind !== 'media' && it.kind !== 'freeze') || itemTrackKind(p, it) !== 'video') continue
    const m = mediaOf(p, it.mediaId)
    if (!m?.hasVideo) continue
    const fill = fillFrame(m.width ?? cv.w, m.height ?? cv.h, cv.w, cv.h, 0.5)
    copies.push({ ...it, id: `bg-${it.id}`, trackId: BG_TRACK, audio: false, gain: [], volume: 1, link: null, tin: null, face: null, frame: fill ?? { ...DEFAULT_FRAME }, keys: noKeys(), effects: [{ ...newEffect('blur'), values: { strength: bgBlur } }] })
  }
  if (copies.length === 0) return p
  const bg: Track = { id: BG_TRACK, kind: 'video', muted: true, hidden: false, locked: false }
  const lastVideo = p.tracks.map((t) => t.kind).lastIndexOf('video')
  const tracks = [...p.tracks.slice(0, lastVideo + 1), bg, ...p.tracks.slice(lastVideo + 1)]
  return { ...p, tracks, items: [...p.items, ...copies] }
}

/**
 * Предпросмотр клипа, который ещё не открывали (или открывали, но сейчас открыт общий таймлайн): проект клипа, сдвинутый
 * во время общего таймлайна — туда, где стоит рамка. Плеер показывает его на месте курсора: кадр клипа, кроп/блюр, стиль.
 * start/end — где клип на общем таймлайне. null — клип не показать (файла нет).
 */
export function clipPreview(p: Project, c: Clip): { project: Project; start: number; end: number } | null {
  const at = placement(p, c)
  const shift = at?.start ?? c.lastAt?.start ?? 0
  let scene = c.seq ?? null
  let look = c.look ?? null
  if (!scene) {
    scene = sceneFromMain(p, c)
    if (!scene) return null
    if (c.framing === 'fit-blur' && look?.bgBlur === undefined) look = cleanLook({ ...(look ?? {}), bgBlur: LEGACY_BG_BLUR })
  }
  const moved: ClipScene = { ...scene, items: scene.items.map((i) => ({ ...i, start: r3(i.start + shift) })) }
  const view = clipView(p, { ...c, look }, moved)
  return { project: withClipBackground(view, look?.bgBlur), start: shift, end: r3(Math.max(shift, projectDuration(view))) }
}

/** Проект, каким его видят таймлайн, плеер и инспектор, пока открыт клип: кадр и куски клипа, файлы, слова и стиль — общие. */
export function clipView(p: Project, c: Clip, scene: ClipScene): Project {
  const cv = clipCanvas(c)
  return { ...p, name: c.title || 'Клип', canvas: { ...cv }, tracks: scene.tracks, items: scene.items, markers: scene.markers, clips: [], style: clipStyleFor(p.style, c.look, isPortrait(cv)) }
}

/**
 * Правка проекта клипа (next — то, что вернули операции над clipView) обратно в проект: сцена и кадр — в клип, новые файлы,
 * слова и покрытие — общие, стиль и название — в настройки и заголовок клипа. Убранные из «Медиа» файлы уходят и из проекта.
 */
export function writeClipView(main: Project, id: string, next: Project, shown: Project): Project {
  const c0 = main.clips.find((c) => c.id === id)
  if (!c0) return main
  let m = main
  for (const x of main.media) if (!next.media.some((y) => y.id === x.id)) m = removeMedia(m, x.id)
  const c = m.clips.find((k) => k.id === id)
  if (!c) return m
  let look = c.look ?? null
  if (next.style !== shown.style && next.style) {
    const diff: Partial<SubtitleStyle> = {}
    const a = next.style as unknown as Record<string, unknown>
    const b = (shown.style ?? {}) as unknown as Record<string, unknown>
    for (const k of Object.keys(a)) if (a[k] !== b[k]) (diff as Record<string, unknown>)[k] = a[k]
    look = cleanLook({ ...(look ?? {}), style: { ...(look?.style ?? {}), ...diff } })
  }
  const title = next.name !== shown.name ? (next.name === 'Клип' ? '' : next.name.slice(0, 120)) : c.title
  const upd: Clip = { ...c, title, look, canvas: next.canvas ? { ...next.canvas } : c.canvas, seq: { tracks: next.tracks, items: next.items, markers: next.markers } }
  return { ...m, words: next.words, covered: next.covered, media: next.media, clips: m.clips.map((k) => (k.id === id ? upd : k)) }
}

// --- математика таймлайна ---

export interface TimelineView {
  /** время у левого края, с */
  start: number
  /** пикселей в секунде */
  pps: number
}

export const timeToX = (t: number, v: TimelineView): number => (t - v.start) * v.pps
export const xToTime = (x: number, v: TimelineView): number => v.start + x / v.pps

const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]

/** Шаг подписей линейки: самый мелкий, при котором подписи не ближе minPx друг к другу. */
export function rulerStep(pps: number, minPx = 80): number {
  for (const s of STEPS) if (s * pps >= minPx) return s
  return STEPS[STEPS.length - 1]
}

/** Масштаб вокруг точки под курсором: время под курсором остаётся на месте. */
export function zoomAt(v: TimelineView, factor: number, x: number, minPps: number, maxPps: number): TimelineView {
  const pps = clamp(v.pps * factor, minPps, maxPps)
  const t = xToTime(x, v)
  return { pps, start: Math.max(0, t - x / pps) }
}

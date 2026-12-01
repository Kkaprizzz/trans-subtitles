/**
 * «Нарезка»: рамки-клипы (Clip из project.ts) — чистые операции. Рамка хранит отрезок файла (время исходника),
 * поэтому едет за видео; где она стоит на таймлайне, считает placement. Для экспорта проект обрезается под рамку
 * (cropProject), и дальше работает обычный экспорт таймлайна.
 */
import { shiftAll, cleanLook, type ClipLook } from './project.ts'
import { newEffect, type Effect } from './effects.ts'
import { sliceEffects } from './anim.ts'
import { addSubtitles, insertMedia, isLayer, itemEnd, itemTrackKind, mediaOf, MIN_CLIP, MIN_ITEM, newProject, srcToTl, tlToSrc, uid, type Clip, type Framing, type Item, type Project } from './project.ts'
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

export function fromCandidates(mediaId: string, cands: ClipCandidate[], notes: Record<number, string> = {}): Clip[] {
  return cands.map((c) =>
    makeClip(mediaId, c.start, c.end, {
      title: c.title,
      description: c.description,
      hashtags: c.hashtags,
      reason: c.reason,
      score: c.score,
      approx: c.approx,
      note: notes[c.id] ?? ''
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
  return p.items.filter((i) => i.kind === 'media' && i.mediaId === mediaId && (!hasVideo || itemTrackKind(p, i) === 'video'))
}

/**
 * Куски файла рамки, которых она касается. Если файл лежит на таймлайне несколькими отдельными местами,
 * берём то место (цепочку впритык лежащих кусков), где пересечение с рамкой больше всего.
 */
export function placement(p: Project, c: Clip): Placement | null {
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
  const last = best[best.length - 1]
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

/** Время таймлайна -> время исходника для файла: берём кусок, под которым точка, иначе ближайший по краю. */
export function sourceAt(p: Project, mediaId: string, t: number): number | null {
  const items = mediaItems(p, mediaId)
  if (items.length === 0) return null
  const under = items.find((i) => t >= i.start && t <= itemEnd(i))
  if (under) return r3(tlToSrc(under, t))
  const near = items.reduce((a, b) => (Math.abs(clampTo(t, b) - t) < Math.abs(clampTo(t, a) - t) ? b : a))
  return r3(tlToSrc(near, clampTo(t, near)))
}
const clampTo = (t: number, i: Item): number => clamp(t, i.start, itemEnd(i))

// --- операции над рамками ---

const fileDuration = (p: Project, mediaId: string): number => p.media.find((m) => m.id === mediaId)?.duration ?? 0

/** Новая рамка вручную: len секунд от start, урезанная только по файлу. Рамки могут перекрываться. null — места нет. */
export function addClip(p: Project, mediaId: string, start: number, len = DEFAULT_CLIP_LEN, extra: Partial<Clip> = {}): { p: Project; id: string } | null {
  const dur = fileDuration(p, mediaId)
  if (dur <= 0) return null
  const s = clamp(start, 0, Math.max(0, dur - MIN_CLIP))
  const e = Math.min(s + len, dur)
  if (e - s < MIN_CLIP) return null
  const c = makeClip(mediaId, s, e, extra)
  return { p: { ...p, clips: [...p.clips, c] }, id: c.id }
}

/** Края: не заходят за файл, длина не меньше MIN_CLIP. С другими рамками можно пересекаться. */
export function setClipEdge(p: Project, id: string, edge: 'start' | 'end', t: number): Project {
  const c = p.clips.find((x) => x.id === id)
  if (!c) return p
  const dur = fileDuration(p, c.mediaId)
  const next = edge === 'start' ? { ...c, start: r3(clamp(t, 0, c.end - MIN_CLIP)) } : { ...c, end: r3(clamp(t, c.start + MIN_CLIP, dur)) }
  return { ...p, clips: p.clips.map((x) => (x.id === id ? next : x)) }
}

/** Сдвиг всей рамки: длина та же, упирается в начало и конец файла. */
export function moveClipBy(p: Project, id: string, delta: number): Project {
  const c = p.clips.find((x) => x.id === id)
  if (!c) return p
  const len = c.end - c.start
  const start = clamp(c.start + delta, 0, Math.max(0, fileDuration(p, c.mediaId) - len))
  return { ...p, clips: p.clips.map((x) => (x.id === id ? { ...x, start: r3(start), end: r3(start + len) } : x)) }
}

/** Копия рамки на том же месте (сразу после оригинала в списке): те же границы, тексты и настройки; к названию добавляется «(копия)». */
export function duplicateClip(p: Project, id: string): { p: Project; id: string } | null {
  const i = p.clips.findIndex((x) => x.id === id)
  if (i < 0) return null
  const src = p.clips[i]
  const copy: Clip = { ...src, id: uid('c'), title: src.title ? `${src.title} (копия)`.slice(0, 120) : '', hashtags: [...src.hashtags], lastAt: src.lastAt ? { ...src.lastAt } : null, look: src.look ? (JSON.parse(JSON.stringify(src.look)) as ClipLook) : null }
  const clips = [...p.clips]
  clips.splice(i + 1, 0, copy)
  return { p: { ...p, clips }, id: copy.id }
}

export function patchClip(p: Project, id: string, patch: Partial<Pick<Clip, 'title' | 'description' | 'hashtags' | 'framing' | 'offsetX' | 'enabled' | 'note'>>): Project {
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

/** Стиль субтитров клипа: стиль проекта в кадре 9:16, поверх него — свои правки клипа. */
export function clipStyleFor(projectStyle: SubtitleStyle | null | undefined, look: ClipLook | null | undefined): SubtitleStyle {
  return normalizeStyle({ ...clipSubtitleStyle(normalizeStyle(projectStyle ?? DEFAULT_STYLE)), ...(look?.style ?? {}) })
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
  return m.volume < 1 || m.fadeIn > 0 || m.fadeOut > 0 ? m : undefined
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
 * пропуская те, что пересекаются с уже стоящими (чтобы не плодить дубли).
 */
export function putClips(p: Project, mediaId: string, add: Clip[], replace: boolean): Project {
  const base = replace ? p.clips.filter((c) => c.mediaId !== mediaId) : p.clips
  const kept = [...base]
  for (const c of add) if (!kept.some((k) => sameFile(k, c) && c.start < k.end - 1e-6 && k.start < c.end - 1e-6)) kept.push(c)
  return { ...p, clips: kept.sort((a, b) => (a.mediaId === b.mediaId ? a.start - b.start : 0)) }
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

/** Речь клипа: слова файла, целиком попавшие в границы рамки (для подсказок ИИ и публикации). */
export function clipSpeech(p: Pick<Project, 'words'>, clip: Pick<Clip, 'mediaId' | 'start' | 'end'>): string {
  return (p.words[clip.mediaId] ?? [])
    .filter((w) => w.start >= clip.start - 0.01 && w.end <= clip.end + 0.01)
    .map((w) => w.text)
    .join(' ')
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

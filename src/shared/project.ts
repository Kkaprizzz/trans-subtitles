/**
 * Модель проекта монтажки (формат v12).
 * Надпись — кусок вида 'text' на видеодорожке: mediaId пустой, in = 0, out = длина, параметры в plate. Фигура — так же, вид 'shape',
 * параметры в shape. Надпись и фигура вместе — «слои» (isLayer): рисуются приложением, а не берутся из файла.
 * Кадр куска (frame): масштаб, положение, кроп и прозрачность картинки; эффекты (effects) — список с параметрами, среди них
 * готовые анимации (появление, зум, выезд…). Ключевые кадры (keys): положение, масштаб, прозрачность по времени куска (anim.ts).
 * Стоп-кадр — кусок вида 'freeze': in — секунда файла, кадр которой показывается, out = in + длина; звука у него нет.
 * Скорость куска (speed, 0.25–4): на таймлайне он занимает (out − in) ÷ speed секунд; in/out — секунды файла (у зацикленного
 * куска — «развёрнутые», см. loop.ts). Чистые функции: каждая операция возвращает новый проект (для отмены/повтора).
 *
 * Дорожки — массив сверху вниз: сначала видеодорожки (выше дорожка — выше слой в кадре), потом звуковые.
 * Все видеодорожки одинаковые: нет «основной» и нет авто-сдвига кусков. Кусок (Item) — отрезок in..out файла
 * (секунды исходника), start — где он стоит на таймлайне. Субтитры — тоже кусок (kind 'subs') на видеодорожке:
 * слова лежат у файла (во времени исходника), кусок показывает отрезок in..out. Кусок субтитров может быть
 * связан с видеокуском (link): тогда он повторяет его границы и едет, режется и удаляется вместе с ним.
 * Метки — флажки на дорожке для удобства, на результат не влияют.
 * Клипы «Нарезки» — рамки на отдельной строке сверху: привязаны к файлу и времени исходника (не к таймлайну),
 * поэтому едут за видео; где они стоят на таймлайне, считает cut.ts.
 */
import { MAX_GAIN, clampGain, cleanPoints, splitGain, type GainPoint } from './audio.ts'
import { clampKeys, cleanKeys, KEY_PROPS, noKeys, shiftKeys, sliceEffects, splitKeys, type Keys } from './anim.ts'
import { cleanEffects, isAnimType, type Effect } from './effects.ts'
import { FONTS } from './fonts.ts'
import { cleanFrame, DEFAULT_FRAME, type Frame } from './frame.ts'
import { cleanPlate, type Plate } from './plate.ts'
import { cleanFace, type FaceTrack } from './face.ts'
import { cleanShape, type Shape } from './shape.ts'
import * as E from './edit.ts'
import { fileSpan, MAX_LOOPED, rebaseLoop, sameLoop, unloop, fileTime, type Loop } from './loop.ts'
import { DEFAULT_STYLE, type SubtitleStyle } from './timeline.ts'
import type { Word } from './types.ts'
import { r3, even, clamp } from './num.ts'

export interface MediaRef {
  id: string
  path: string
  name: string
  duration: number
  hasVideo: boolean
  hasAudio: boolean
  width?: number
  height?: number
  fps?: number
  videoCodec?: string
  /** окно не покажет этот формат напрямую — для предпросмотра нужна копия */
  needsPreview: boolean
  /** в видео есть прозрачность (оверлеи) */
  hasAlpha?: boolean
}

export type TrackKind = 'video' | 'audio'

export interface Track {
  id: string
  kind: TrackKind
  /** заглушить звук дорожки */
  muted: boolean
  /** скрыть слой: картинка дорожки пропадает в предпросмотре и экспорте (звук остаётся) */
  hidden: boolean
  /** закрепить: кусками дорожки нельзя двигать, резать, тянуть и удалять */
  locked: boolean
}

export type ItemKind = 'media' | 'subs' | 'freeze' | 'text' | 'shape'

/** Надпись или фигура: картинку рисует приложение (mediaId пустой, in = 0, out = длина). */
export const isLayer = (it: { kind: ItemKind }): boolean => it.kind === 'text' || it.kind === 'shape'

/** Переход на стыке кусков: «наплыв» или «через чёрное», длительность в секундах (логика — transitions.ts). */
export interface Transition {
  type: 'dissolve' | 'dip'
  dur: number
}

/** Переход из файла проекта: мусор отбрасывается, длительность зажата в 0,1–2 с. */
export const cleanTransition = (raw: unknown): Transition | null => {
  if (!raw || typeof raw !== 'object') return null
  const t = raw as Partial<Transition>
  if (t.type !== 'dissolve' && t.type !== 'dip') return null
  return { type: t.type, dur: r3(clamp(Number(t.dur) || 0.5, 0.1, 2)) }
}

export interface Item {
  id: string
  kind: ItemKind
  /** файл: для kind 'media' — что показываем, для 'subs' — чьи слова */
  mediaId: string
  trackId: string
  /** секунды таймлайна */
  start: number
  /** отрезок исходника, секунды */
  in: number
  out: number
  /** цикл: этот отрезок файла повторяется по кругу, а in/out — развёрнутые секунды (loop.ts); нет — обычный кусок */
  loop?: Loop | null
  /** Звук куска прикреплён к нему и звучит вместе с ним. Отделили — у видеокуска false, а звук лежит отдельным куском на звуковой дорожке. */
  audio: boolean
  /** громкость куска без точек, 0..1 (1 — как в файле); с точками линия громкости главнее */
  /** скорость воспроизведения, 1 — как в файле; тон звука сохраняется */
  speed: number
  volume: number
  /** линия громкости: точки во времени ИСХОДНИКА, между ними линейно */
  gain: GainPoint[]
  /** эффекты картинки (блюр…), действуют на весь кусок */
  effects: Effect[]
  /** масштаб, положение, кроп и прозрачность картинки в кадре проекта */
  frame: Frame
  /** ключевые кадры положения, масштаба и прозрачности (время — секунды таймлайна от начала куска) */
  keys: Keys
  /** для kind 'text': параметры надписи; у остальных null */
  plate: Plate | null
  /** для kind 'shape': параметры фигуры; у остальных null */
  shape: Shape | null
  /** трек лица (время исходника): ключи X в вертикальном проекте и кроп клипа «Нарезки» едут за ним; null — не отслежено */
  face: FaceTrack | null
  /** для kind 'subs': id видеокуска, за которым едут субтитры; null — живут сами */
  link: string | null
  /** переход на стыке с предыдущим куском дорожки (transitions.ts); действует, пока этот кусок стоит вплотную */
  tin?: Transition | null
  /** картинку отразило зеркало клипа (clipPace.ts): по этой отметке его выключают */
  mirrored?: boolean
}

/** crop — кадр обрезается до вертикали; fit-blur — видео целиком поверх размытой копии самого себя */
export type Framing = 'crop' | 'fit-blur'

/** Рамка клипа «Нарезки»: отрезок файла (секунды исходника) + тексты и способ кадрирования в 9:16. */
/**
 * Свои настройки клипа. Все поля необязательные: чего нет — как у проекта (стиль) или без изменений (остальное).
 * Фильтры лежат на картинке клипа (не на субтитрах и надписях), появление и исчезновение — на готовом ролике целиком.
 */
export interface ClipLook {
  /** только то, что отличается от стиля проекта (поверх него) */
  style?: Partial<SubtitleStyle>
  /** блюр и чёрно-белый, 0–100 % */
  blur?: number
  bw?: number
  /** цветокоррекция, −100…100 */
  brightness?: number
  contrast?: number
  saturation?: number
  /** плавно из чёрного / в чёрный: длительность, с (картинка и звук) */
  fadeIn?: number
  fadeOut?: number
  /** громкость клипа, 0–200 % (нет — 100) */
  volume?: number
  /** размытая копия видео на заднем плане (там, где картинка не закрывает кадр), сила 0–100; нет — фон чёрный */
  bgBlur?: number
}

export const LOOK_RANGES: Record<Exclude<keyof ClipLook, 'style'>, [number, number]> = {
  blur: [0, 100],
  bw: [0, 100],
  brightness: [-100, 100],
  contrast: [-100, 100],
  saturation: [-100, 100],
  fadeIn: [0, 10],
  fadeOut: [0, 10],
  volume: [0, 100 * MAX_GAIN],
  bgBlur: [0, 100]
}

/** Настройки из файла проекта: неизвестное выбрасывается, числа зажимаются, нейтральные значения не хранятся; пусто — null. */
export function cleanLook(raw: unknown): ClipLook | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const out: ClipLook = {}
  for (const k of Object.keys(LOOK_RANGES) as Array<keyof typeof LOOK_RANGES>) {
    const v = Number(r[k])
    if (r[k] === undefined || r[k] === null || !Number.isFinite(v)) continue
    const [a, b] = LOOK_RANGES[k]
    const x = Math.round(Math.min(b, Math.max(a, v)) * 100) / 100
    if (k === 'volume' ? x !== 100 : x !== 0) out[k] = x
  }
  if (r.style && typeof r.style === 'object') {
    const st: Record<string, unknown> = {}
    const def = DEFAULT_STYLE as unknown as Record<string, unknown>
    for (const [k, v] of Object.entries(r.style as Record<string, unknown>)) {
      if (k in def && typeof v === typeof def[k] && (typeof v !== 'number' || Number.isFinite(v))) st[k] = typeof v === 'string' ? v.slice(0, 300) : v
    }
    if (Object.keys(st).length > 0) out.style = st as Partial<SubtitleStyle>
  }
  return Object.keys(out).length > 0 ? out : null
}

export interface Clip {
  id: string
  mediaId: string
  start: number
  end: number
  title: string
  description: string
  hashtags: string[]
  /** почему ИИ выбрал этот момент */
  reason: string
  /** оценка ИИ; null — рамку поставили вручную */
  score: number | null
  /** границы ИИ приблизительные (цитата не нашлась) */
  approx: boolean
  /** подсказка «холодного зрителя»: что может быть непонятно без контекста; пусто — всё в порядке */
  note: string
  framing: Framing
  /** куда сдвинут кадр при обрезке: 0 — левый край исходника, 0.5 — центр, 1 — правый */
  offsetX: number
  /** попадает ли клип в экспорт папкой */
  enabled: boolean
  /** где рамка стояла на таймлайне, когда видео с него убрали (секунды таймлайна); рамка остаётся серой на этом месте */
  lastAt?: { start: number; end: number } | null
  /** рамка, которая не укладывается в одно место своего файла (накрывает дырку, стоп-кадр с края, чужое видео): где её края; нет — место считается по start/end */
  span?: ClipSpan | null
  /** свои настройки ролика (стиль субтитров, фильтры, появление/исчезновение, громкость); нет — клип экспортируется как обычно */
  look?: ClipLook | null
  /** кадр ролика; нет — 9:16 (так выходили все клипы, пока формат не стал выбираться) */
  canvas?: Canvas | null
  /** свой мини-таймлайн клипа: появляется при первом открытии (копия того, что лежало на общем таймлайне в границах рамки); нет — клип режется из общего */
  seq?: ClipScene | null
  /** скорость клипа целиком (clipPace.ts): во столько раз мини-таймлайн уже ускорен; нет — 1 */
  speed?: number
  /** баннеры, которые скорость клипа отодвинула от своего места */
  shifts?: ClipShift[]
}

/**
 * Баннер не ускоряется вместе с клипом: у конца он сдвинут раньше, на занятом месте — переложен на другую дорожку. Где он
 * оказался (at, out, track) и где стоял бы сам (home…): при следующей смене скорости он вернётся, если его не трогали руками.
 */
export interface ClipShift {
  id: string
  at: number
  out: number
  track: string
  homeAt: number
  homeOut: number
  homeTrack: string
  /** дорожку track завели под этот баннер: вернётся — она уберётся */
  fresh?: boolean
}

/** Край свободной рамки: держится за секунду файла на куске и поэтому едет вместе с ним. */
export interface ClipEdge {
  mediaId: string
  itemId: string
  /** секунда файла (у зацикленного куска — развёрнутая) */
  src: number
  /** на сколько секунд таймлайна край стоит от неё: не 0, когда под краем пусто */
  d: number
}
export interface ClipSpan {
  from: ClipEdge
  to: ClipEdge
  /** длина рамки, с: нужна, если от одного из краёв не осталось куска */
  len: number
}

/** Мини-таймлайн клипа: дорожки, куски и метки. Файлы, слова и стиль — общие с проектом. */
export interface ClipScene {
  tracks: Track[]
  items: Item[]
  markers: Marker[]
}

export const MARKER_COLORS = 6

export interface Marker {
  id: string
  trackId: string
  /** секунды таймлайна */
  t: number
  /** номер цвета 0..MARKER_COLORS-1 */
  color: number
  text: string
}

export type Range = [number, number]

export interface Canvas {
  w: number
  h: number
}

export interface Project {
  version: 12
  /** версия Бобины, под которую проект уже приведён (adapt.ts); нет — сделан до 0.9.3 */
  app?: string
  id: string
  name: string
  createdAt: string
  updatedAt: string
  /** размер кадра; null — ещё не задан (берётся у первого видео) */
  canvas: Canvas | null
  fps: number
  media: MediaRef[]
  tracks: Track[]
  items: Item[]
  markers: Marker[]
  /** слова по id файла, во времени исходника */
  words: Record<string, Word[]>
  /** какие отрезки файла уже распознаны (секунды исходника) — чтобы не распознавать дважды */
  covered: Record<string, Range[]>
  /** рамки «Нарезки», время исходника */
  clips: Clip[]
  style: SubtitleStyle | null
}

/** Короче этого кусок не сделать: его не схватить мышью. */
export const MIN_ITEM = 0.1
/**
 * Допуск «куски стоят впритык», с. Времена хранятся до миллисекунды, и у куска со скоростью конец после разреза расходится
 * с началом соседа на доли миллисекунды (при ×0,25 — до 2,5 мс). Без допуска такой сосед переставал быть преградой.
 */
export const TOUCH = 3e-3
/** Самый короткий кусок, который переживёт сохранение (новый разрез стоп-кадра у самого края даёт обрезок в 1–2 кадра). */
export const MIN_PIECE = 0.01
/** Короче этого рамку клипа не сделать: иначе её не схватить мышью и не посмотреть. */
export const MIN_CLIP = 1
/** «Новая дорожка»: при вставке/переносе туда заводится свежая дорожка нужного вида. */
export const NEW_TRACK = '__new__'


let seq = 0
export const uid = (p: string): string => `${p}${Date.now().toString(36)}${(seq++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`

export const MIN_SPEED = 0.25
export const MAX_SPEED = 4
/** Длина куска на таймлайне, с: отрезок файла ÷ скорость. */
export const itemDur = (it: Item): number => (it.out - it.in) / it.speed
export const itemEnd = (it: Item): number => it.start + itemDur(it)
/** Время таймлайна -> секунды файла для куска. */
export const tlToSrc = (it: Item, t: number): number => it.in + (t - it.start) * it.speed
/** Секунды файла -> время таймлайна для куска. */
export const srcToTl = (it: Item, s: number): number => it.start + (s - it.in) / it.speed

const newTrack = (kind: TrackKind): Track => ({ id: uid('t'), kind, muted: false, hidden: false, locked: false })

export function newProject(name: string, now = new Date().toISOString()): Project {
  return {
    version: 12,
    id: uid('p'),
    name,
    createdAt: now,
    updatedAt: now,
    canvas: null,
    fps: 30,
    media: [],
    tracks: [newTrack('video'), newTrack('video'), newTrack('audio')],
    items: [],
    markers: [],
    words: {},
    covered: {},
    clips: [],
    style: null
  }
}

export const trackOf = (p: Project, id: string): Track | undefined => p.tracks.find((t) => t.id === id)
export const mediaOf = (p: Project, id: string): MediaRef | undefined => p.media.find((m) => m.id === id)
export const itemsOn = (p: Project, trackId: string): Item[] =>
  p.items.filter((i) => i.trackId === trackId).sort((a, b) => a.start - b.start)
export const videoTracks = (p: Project): Track[] => p.tracks.filter((t) => t.kind === 'video')
export const audioTracks = (p: Project): Track[] => p.tracks.filter((t) => t.kind === 'audio')

/**
 * На какие дорожки годится кусок: картинка (видео и субтитры) — на видеодорожки, чистый звук — на звуковые.
 * Кусок, уже лежащий на дорожке, остаётся на дорожках её вида: звук, отделённый от видео, — звуковой кусок,
 * хотя файл видео. Новый (ещё без дорожки) — по файлу.
 */
export function itemTrackKind(p: Project, it: Item): TrackKind {
  if (it.kind === 'subs' || isLayer(it)) return 'video'
  const own = p.tracks.find((t) => t.id === it.trackId)
  if (own) return own.kind
  return mediaOf(p, it.mediaId)?.hasVideo ? 'video' : 'audio'
}

export function projectDuration(p: Project): number {
  let d = 0
  for (const it of p.items) d = Math.max(d, itemEnd(it))
  return r3(d)
}

/** Свободно ли место на дорожке (кроме кусков except). */
export function fits(p: Project, trackId: string, start: number, end: number, except?: string | string[]): boolean {
  const skip = Array.isArray(except) ? except : except ? [except] : []
  return !p.items.some((i) => i.trackId === trackId && !skip.includes(i.id) && start < itemEnd(i) - TOUCH && i.start < end - TOUCH)
}

// --- дорожки ---

/** Видеодорожки всегда выше звуковых; порядок внутри групп сохраняется. */
function normalizeTracks(p: Project): Project {
  const sorted = [...p.tracks.filter((t) => t.kind === 'video'), ...p.tracks.filter((t) => t.kind === 'audio')]
  return sorted.every((t, i) => t === p.tracks[i]) ? p : { ...p, tracks: sorted }
}

/** Название дорожки: видео считаются снизу вверх («Видео 1» — самая нижняя), звуковые — сверху вниз. */
export function trackName(p: Project, id: string): string {
  const t = trackOf(p, id)
  if (!t) return ''
  const same = p.tracks.filter((x) => x.kind === t.kind)
  const i = same.findIndex((x) => x.id === id)
  // дорожка, на которой лежат только субтитры, так и называется
  const onlySubs = (tr: Track): boolean => {
    const on = p.items.filter((it) => it.trackId === tr.id)
    return on.length > 0 && on.every((it) => it.kind === 'subs')
  }
  if (t.kind === 'video' && onlySubs(t)) {
    const subsTracks = same.filter(onlySubs)
    return subsTracks.length > 1 ? `Субтитры ${subsTracks.length - subsTracks.indexOf(t)}` : 'Субтитры'
  }
  return t.kind === 'video' ? `Видео ${same.length - i}` : `Звук ${i + 1}`
}

/** Новая дорожка: видео — над всеми видео (самый верхний слой), звук — под всеми звуковыми. */
export function addTrackOf(p: Project, kind: TrackKind): { p: Project; id: string } {
  const t = newTrack(kind)
  return { p: normalizeTracks({ ...p, tracks: kind === 'video' ? [t, ...p.tracks] : [...p.tracks, t] }), id: t.id }
}

/** Удалить можно только пустую дорожку; одна видео- и одна звуковая остаются всегда. */
export function removeTrack(p: Project, id: string): Project {
  const t = trackOf(p, id)
  if (!t || p.items.some((i) => i.trackId === id)) return p
  if (p.tracks.filter((x) => x.kind === t.kind).length <= 1) return p
  return { ...p, tracks: p.tracks.filter((x) => x.id !== id), markers: p.markers.filter((m) => m.trackId !== id) }
}

/**
 * Удаляет дорожки вместе с их кусками (и связанными субтитрами) и метками. Закреплённые дорожки не трогаем. Одна видео- и одна
 * звуковая дорожки остаются всегда: если выбраны все дорожки вида, самая нижняя из них не исчезает, а очищается.
 */
export function deleteTracks(p: Project, ids: string[]): Project {
  const want = new Set(ids.filter((id) => {
    const t = trackOf(p, id)
    return !!t && !t.locked
  }))
  if (want.size === 0) return p
  const drop = new Set<string>()
  for (const kind of ['video', 'audio'] as const) {
    const list = p.tracks.filter((t) => t.kind === kind)
    const picked = list.filter((t) => want.has(t.id))
    if (picked.length === 0) continue
    const keep = picked.length === list.length ? (kind === 'video' ? list[list.length - 1] : list[0]) : undefined
    for (const t of picked) if (t !== keep) drop.add(t.id)
  }
  const gone = new Set(p.items.filter((i) => want.has(i.trackId)).map((i) => i.id))
  for (const s of p.items) if (s.kind === 'subs' && s.link && gone.has(s.link)) gone.add(s.id)
  return finish({
    ...p,
    tracks: p.tracks.filter((t) => !drop.has(t.id)),
    items: p.items.filter((i) => !gone.has(i.id) && !drop.has(i.trackId)),
    markers: p.markers.filter((m) => !want.has(m.trackId))
  })
}

export function setTrack(p: Project, id: string, patch: Partial<Pick<Track, 'muted' | 'hidden' | 'locked'>>): Project {
  return { ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }
}

/**
 * Ищем место для куска: сначала желаемая дорожка, затем ближайшие выше (в пределах вида), иначе заводим новую.
 * Закреплённые дорожки не годятся. prefer по умолчанию: видео — самая нижняя, звук — первая звуковая.
 */
export function placeFree(p: Project, kind: TrackKind, start: number, end: number, prefer?: string, except?: string[]): { p: Project; id: string } {
  const list = p.tracks.filter((t) => t.kind === kind)
  let from = prefer ? list.findIndex((t) => t.id === prefer) : -1
  if (from < 0) from = kind === 'video' ? list.length - 1 : 0
  for (let i = from; i >= 0; i--) {
    if (!list[i].locked && fits(p, list[i].id, start, end, except)) return { p, id: list[i].id }
  }
  return addTrackOf(p, kind)
}

/** Ключи не выходят за длину своего куска: лишние убираются, на краю остаётся ключ с тем же значением линии. */
function fitKeys(p: Project): Project {
  let changed = false
  const items = p.items.map((it) => {
    const len = itemDur(it)
    let keys = it.keys
    for (const k of KEY_PROPS) {
      const c = clampKeys(it.keys[k], len)
      if (c !== it.keys[k]) {
        if (keys === it.keys) keys = { ...it.keys }
        keys[k] = c
      }
    }
    if (keys === it.keys) return it
    changed = true
    return { ...it, keys }
  })
  return changed ? { ...p, items } : p
}

/**
 * Приводит проект в порядок после любой правки: видеодорожки над звуковыми, а связанные субтитры
 * повторяют границы своего видео (нет видео — нет и субтитров). Если на дорожке субтитров стало тесно, они переезжают.
 */
export function finish(p0: Project): Project {
  let p = normalizeTracks(fitKeys(p0))
  const byId = new Map(p.items.map((i) => [i.id, i]))
  const stale: Item[] = []
  const dropped = new Set<string>()
  for (const it of p.items) {
    if (it.kind !== 'subs' || !it.link) continue
    const v = byId.get(it.link)
    if (!v || v.kind !== 'media') {
      dropped.add(it.id)
      continue
    }
    if (it.mediaId !== v.mediaId || it.start !== v.start || it.in !== v.in || it.out !== v.out || it.speed !== v.speed || !sameLoop(it.loop, v.loop)) stale.push(it)
  }
  if (dropped.size === 0 && stale.length === 0) return p
  // отставшие снимаем с дорожек все сразу: иначе половинка на новом месте натыкалась бы на соседку, которая ещё лежит
  // на старом, и после каждого разреза субтитры расползались по новым дорожкам
  const moving = new Set(stale.map((i) => i.id))
  p = { ...p, items: p.items.filter((i) => !dropped.has(i.id) && !moving.has(i.id)) }
  for (const it of stale) {
    const v = byId.get(it.link as string) as Item
    const synced: Item = { ...it, mediaId: v.mediaId, start: v.start, in: v.in, out: v.out, speed: v.speed, loop: v.loop ?? null }
    const end = itemEnd(synced)
    const placed = fits(p, it.trackId, synced.start, end) ? { p, id: it.trackId } : placeFree(p, 'video', synced.start, end, it.trackId)
    p = { ...placed.p, items: [...placed.p.items, { ...synced, trackId: placed.id }] }
  }
  return normalizeTracks(p)
}

// --- файлы и вставка ---

/** Поля записи медиа, которые даёт ffprobe: по ним видно, что файл на том же пути стал другим. */
const PROBED = ['duration', 'hasVideo', 'hasAudio', 'width', 'height', 'fps', 'videoCodec', 'needsPreview', 'hasAlpha'] as const
type Probed = Pick<MediaRef, (typeof PROBED)[number]>

/**
 * Файл на том же пути поменялся (например, перерендер под тем же именем): запись медиа получает свежие данные
 * ffprobe. Без этого проект навсегда помнит старую длину, и зацикленный кусок крутит только её часть.
 * Круг, который кончался на старом конце файла, тянется до нового конца. Остальные круги, обычные куски и клипы не трогаются,
 * даже если вылезли за конец (см. beyondFile): вернётся прежний файл — и всё на месте.
 */
export function refreshMedia(p: Project, id: string, info: Probed): Project {
  const m = p.media.find((x) => x.id === id)
  if (!m) return p
  // ffprobe не смог прочитать длину — старую не затираем
  const dur = info.duration > 0 ? r3(info.duration) : m.duration
  const fresh: Probed = { ...info, duration: dur }
  const changed = PROBED.some((k) => (k === 'duration' ? Math.abs(m.duration - dur) > 1e-3 : m[k] !== fresh[k]))
  if (!changed) return p
  const old = m.duration
  const media = p.media.map((x) => {
    if (x.id !== id) return x
    const next: MediaRef = { ...x }
    const rec = next as unknown as Record<string, unknown>
    for (const k of PROBED) {
      if (fresh[k] === undefined) delete rec[k]
      else rec[k] = fresh[k]
    }
    return next
  })
  if (Math.abs(old - dur) <= 1e-3) return { ...p, media }
  const items = p.items.map((it) => {
    if (it.mediaId !== id || !it.loop) return it
    const { from, to } = it.loop
    const atEnd = Math.abs(to - old) <= 1e-3
    if (!atEnd || dur - from < MIN_ITEM) return it
    return { ...it, loop: { from, to: dur } }
  })
  return { ...p, media, items }
}

/** На столько кусок может выходить за конец файла, и это ещё не «файл стал короче»: длины звука и видео в файле расходятся. */
const BEYOND = 0.5

/** Файлы, которые стали короче, чем нужно проекту: сколько кусков и клипов выходит за конец каждого. */
export function beyondFile(p: Project): Array<{ name: string; items: number; clips: number }> {
  const past = (i: Item, d: number): boolean => (i.kind === 'media' ? (i.loop ? i.loop.to : i.out) : i.kind === 'freeze' ? i.in : 0) > d + BEYOND
  return p.media
    .map((m) => ({
      name: m.name,
      items: p.items.filter((i) => i.mediaId === m.id && past(i, m.duration)).length,
      clips: p.clips.filter((c) => (c.seq ? c.seq.items.some((i) => i.mediaId === m.id && past(i, m.duration)) : c.mediaId === m.id && c.end > m.duration + BEYOND)).length
    }))
    .filter((x) => x.items + x.clips > 0)
}

/** То же словами для человека; пусто — говорить не о чем. */
export function beyondNotes(p: Project): string[] {
  return beyondFile(p).map((x) => {
    const what = [x.items > 0 ? `кусков — ${x.items}` : '', x.clips > 0 ? `клипов — ${x.clips}` : ''].filter(Boolean).join(', ')
    return `Файл «${x.name}» стал короче, за его концом: ${what}. Ничего не удалено: верни прежний файл или подрежь их`
  })
}

export function addMedia(p: Project, m: Omit<MediaRef, 'id'> & { id?: string }): { p: Project; id: string } {
  const have = p.media.find((x) => x.path === m.path)
  // тот же путь — та же запись, но с тем, что ffprobe видит в файле сейчас
  if (have) return { p: refreshMedia(p, have.id, m), id: have.id }
  const ref: MediaRef = { ...m, id: m.id ?? uid('m') }
  let next: Project = { ...p, media: [...p.media, ref] }
  // кадр и fps проекта — по первому видео
  if (!next.canvas && ref.hasVideo && ref.width && ref.height) {
    next = { ...next, canvas: { w: capSide(ref.width), h: capSide(ref.height) }, fps: ref.fps && ref.fps >= 1 ? Math.round(ref.fps * 1000) / 1000 : 30 }
  }
  return { p: next, id: ref.id }
}

/**
 * Кладёт файл на таймлайн в точку at. trackId — желаемая дорожка (NEW_TRACK — новая); не подошла или занята —
 * ближайшая свободная выше или новая.
 */
export function insertMedia(p: Project, mediaId: string, at: number, trackId?: string): { p: Project; id: string } {
  const m = mediaOf(p, mediaId)
  if (!m || m.duration < MIN_ITEM) return { p, id: '' }
  const kind: TrackKind = m.hasVideo ? 'video' : 'audio'
  const it: Item = { id: uid('i'), kind: 'media', mediaId, trackId: '', start: Math.max(0, r3(at)), in: 0, out: r3(m.duration), audio: m.hasAudio, speed: 1, volume: 1, gain: [], effects: [], frame: { ...DEFAULT_FRAME }, keys: noKeys(), plate: null, shape: null, face: null, link: null }
  const end = it.start + m.duration
  let placed: { p: Project; id: string }
  if (trackId === NEW_TRACK) placed = addTrackOf(p, kind)
  else {
    const target = trackId ? trackOf(p, trackId) : undefined
    placed = placeFree(p, kind, it.start, end, target && target.kind === kind && !target.locked ? target.id : undefined)
  }
  return { p: finish({ ...placed.p, items: [...placed.p.items, { ...it, trackId: placed.id }] }), id: it.id }
}

/** Первые файлы в пустом проекте: видео друг за другом, звуковые файлы с начала на своих дорожках. */
export function placeNewMedia(p: Project, ids: string[]): Project {
  let next = p
  for (const id of ids) if (mediaOf(next, id)?.hasVideo) next = insertMedia(next, id, projectDuration(next)).p
  for (const id of ids) if (mediaOf(next, id) && !mediaOf(next, id)?.hasVideo) next = insertMedia(next, id, 0).p
  return next
}

// --- правка кусков ---

const lockedItem = (p: Project, it: Item): boolean => !!trackOf(p, it.trackId)?.locked
/** Прямое действие над связанным куском субтитров разрывает связь. */
const unlinked = (it: Item): Item => (it.kind === 'subs' && it.link ? { ...it, link: null } : it)

/** Перенос куска на дорожку trackId в точку start; занято — на ближайшую свободную выше или новую. */
export function moveItem(p: Project, id: string, trackId: string, start: number): Project {
  const it0 = p.items.find((i) => i.id === id)
  if (!it0 || lockedItem(p, it0)) return p
  const kind = itemTrackKind(p, it0)
  start = Math.max(0, r3(start))
  const it = unlinked(it0)
  const end = start + itemDur(it)
  const rest: Project = { ...p, items: p.items.filter((i) => i.id !== id) }
  let placed: { p: Project; id: string }
  if (trackId === NEW_TRACK) placed = addTrackOf(rest, kind)
  else {
    const target = trackOf(rest, trackId)
    if (!target || target.kind !== kind || target.locked) return p
    // свои субтитры не преграда: видео встаёт, куда тянули, а они переезжают выше
    placed = fits(rest, target.id, start, end, subsOf(rest, id).map((s) => s.id)) ? { p: rest, id: target.id } : placeFree(rest, kind, start, end, target.id)
  }
  return liftSubs(finish({ ...placed.p, items: [...placed.p.items, { ...it, trackId: placed.id, start }] }), [id])
}

/** Связанные субтитры, на дорожку которых встало их же видео, переезжают на свободную дорожку выше него. */
function liftSubs(p: Project, hosts: string[]): Project {
  const own = new Set(hosts)
  let next = p
  for (const s of p.items) {
    if (s.kind !== 'subs' || !s.link || !own.has(s.link) || fits(next, s.trackId, s.start, itemEnd(s), s.id)) continue
    const rest = { ...next, items: next.items.filter((i) => i.id !== s.id) }
    const placed = placeFree(rest, 'video', s.start, itemEnd(s), s.trackId)
    next = { ...placed.p, items: [...placed.p.items, { ...s, trackId: placed.id }] }
  }
  return next === p ? p : normalizeTracks(next)
}

/** Куда встаёт каждый кусок группы при переносе: сдвиг по времени, сдвиг по дорожкам и новые места. */
export interface GroupMove {
  dt: number
  rows: number
  /** только двигающиеся куски (на запертых дорожках остаются на месте) */
  moves: Array<{ id: string; trackId: string; start: number }>
}

/**
 * Перенос группы кусков за раз: все едут на одну величину по времени и на столько же дорожек (внутри своего вида дорожек).
 * Группа не заезжает на куски, которых нет в выделении, и не уходит левее нуля: желаемый сдвиг (dt, rows) урезается.
 * Куски на запертых дорожках стоят на месте. Связанные субтитры невыделенного несущего куска подтягивает finish.
 */
export function planGroupMove(p: Project, ids: string[], dt: number, rows: number): GroupMove {
  const picked = new Set(ids)
  const moving = p.items.filter((i) => picked.has(i.id) && !lockedItem(p, i))
  const none: GroupMove = { dt: 0, rows: 0, moves: [] }
  if (moving.length === 0) return none
  const movingIds = new Set(moving.map((i) => i.id))
  // невыделенные субтитры, привязанные к едущему куску, поедут за ним сами: преградой не считаются
  const followers = new Set(p.items.filter((s) => s.kind === 'subs' && s.link && movingIds.has(s.link) && !movingIds.has(s.id)).map((s) => s.id))
  const lists = new Map<TrackKind, Track[]>()
  const listOf = (k: TrackKind): Track[] => {
    let l = lists.get(k)
    if (!l) lists.set(k, (l = p.tracks.filter((t) => t.kind === k)))
    return l
  }
  const idx = new Map(moving.map((i) => [i.id, listOf(itemTrackKind(p, i)).findIndex((t) => t.id === i.trackId)]))
  const targetOf = (it: Item, r: number): Track | undefined => listOf(itemTrackKind(p, it))[(idx.get(it.id) ?? -1) + r]
  // дорожки: уменьшаем сдвиг к нулю, пока каждому куску есть куда встать (нужный вид, не заперта)
  let r = Math.trunc(rows)
  while (r !== 0 && !moving.every((i) => { const t = targetOf(i, r); return !!t && !t.locked })) r += r > 0 ? -1 : 1
  // время: преграды — невыделенные куски на целевых дорожках
  const eps = TOUCH
  const lo = -Math.min(...moving.map((i) => i.start))
  const forb: Array<[number, number]> = []
  for (const it of moving) {
    const t = targetOf(it, r)
    if (!t) continue
    const d = itemDur(it)
    for (const o of p.items) {
      if (o.trackId !== t.id || movingIds.has(o.id) || followers.has(o.id)) continue
      forb.push([o.start - (it.start + d), itemEnd(o) - it.start])
    }
  }
  const valid = (x: number): boolean => x >= lo - eps && !forb.some(([a, b]) => x > a + eps && x < b - eps)
  let out: number
  if (valid(0)) {
    // идём от нуля к желаемому месту и встаём у первой преграды (через куски не перепрыгиваем)
    if (dt > 0) out = Math.max(0, Math.min(dt, ...forb.filter(([a]) => a >= -eps).map(([a]) => a)))
    else out = Math.min(0, Math.max(dt, lo, ...forb.filter(([, b]) => b <= eps).map(([, b]) => b)))
  } else if (valid(dt)) out = dt
  else {
    // на новой дорожке в исходной точке занято: ближайшее свободное место к желаемому
    const cand = [lo, ...forb.flat()].filter(valid)
    out = cand.length ? cand.reduce((best, c) => (Math.abs(c - dt) < Math.abs(best - dt) ? c : best)) : 0
  }
  out = r3(out)
  const moves = moving.map((i) => ({ id: i.id, trackId: targetOf(i, r)?.id ?? i.trackId, start: Math.max(0, r3(i.start + out)) }))
  return { dt: out, rows: r, moves }
}

/** Перенести выделенные куски разом по плану planGroupMove. Субтитры, чей несущий кусок не едет вместе с ними, теряют связь. */
export function moveItems(p: Project, ids: string[], dt: number, rows: number): Project {
  const plan = planGroupMove(p, ids, dt, rows)
  if (plan.moves.length === 0 || (plan.dt === 0 && plan.rows === 0)) return p
  const to = new Map(plan.moves.map((m) => [m.id, m]))
  const items = p.items.map((it) => {
    const m = to.get(it.id)
    if (!m) return it
    const keep = it.kind === 'subs' && it.link && to.has(it.link)
    return { ...(keep ? it : unlinked(it)), trackId: m.trackId, start: m.start }
  })
  return liftSubs(finish({ ...p, items }), [...to.keys()])
}

/**
 * Перетаскивание края куска в точку t таймлайна. Левый край меняет in и start, правый — out.
 * Край не выходит за файл, за другой край ближе MIN_ITEM и за соседей по дорожке.
 */
export function trimItem(p: Project, id: string, edge: 'start' | 'end', t: number): Project {
  const it0 = p.items.find((i) => i.id === id)
  // длину стоп-кадра меняет setFreezeLength
  if (!it0 || it0.kind === 'freeze' || lockedItem(p, it0)) return p
  const it = unlinked(it0)
  // файл могли заменить более коротким: кусок, который уже длиннее файла, остаётся как есть и тянется только внутрь
  const dur = Math.max(mediaOf(p, it.mediaId)?.duration ?? 0, it.out)
  const neighbors = itemsOn(p, it.trackId).filter((x) => x.id !== id)
  let next: Item
  // надпись и фигура не привязаны к файлу: края свободны, длина = out
  if (isLayer(it)) {
    if (edge === 'start') {
      const prev = neighbors.filter((x) => itemEnd(x) <= it.start + TOUCH).pop()
      const lo = prev ? itemEnd(prev) : 0
      const nt = Math.min(itemEnd(it) - MIN_ITEM, Math.max(lo, t))
      next = { ...it, start: r3(nt), out: r3(itemEnd(it) - nt), keys: shiftAll(it.keys, nt - it.start) }
    } else {
      const nxt = neighbors.find((x) => x.start >= itemEnd(it) - TOUCH)
      const nt = Math.min(nxt ? nxt.start : Infinity, 3600 + it.start, Math.max(it.start + MIN_ITEM, t))
      next = { ...it, out: r3(nt - it.start) }
    }
    return finish({ ...p, items: p.items.map((x) => (x.id === id ? next : x)) })
  }
  // зацикленный кусок тянется за края файла: круг повторяется, поэтому преграда — только соседи
  if (it.loop) {
    const room = (MAX_LOOPED - (it.out - it.in)) / it.speed
    if (edge === 'start') {
      const prev = neighbors.filter((x) => itemEnd(x) <= it.start + TOUCH).pop()
      const lo = Math.max(0, it.start - room, prev ? itemEnd(prev) : 0)
      const nt = Math.min(itemEnd(it) - MIN_ITEM, Math.max(lo, t))
      // ушли левее начала круга — переносим развёрнутые секунды на целое число кругов: картинка та же, in не отрицательный
      next = rebaseLoop({ ...it, in: r3(tlToSrc(it, nt)), start: r3(nt), keys: shiftAll(it.keys, nt - it.start) }, it.loop.from)
    } else {
      const nxt = neighbors.find((x) => x.start >= itemEnd(it) - TOUCH)
      const nt = Math.min(nxt ? nxt.start : Infinity, itemEnd(it) + room, Math.max(it.start + MIN_ITEM, t))
      next = { ...it, out: r3(tlToSrc(it, nt)) }
    }
    return finish({ ...p, items: p.items.map((x) => (x.id === id ? next : x)) })
  }
  if (edge === 'start') {
    let lo = Math.max(0, it.start - it.in / it.speed)
    const prev = neighbors.filter((x) => itemEnd(x) <= it.start + TOUCH).pop()
    if (prev) lo = Math.max(lo, itemEnd(prev))
    const hi = itemEnd(it) - MIN_ITEM
    // у куска в MIN_ITEM границы могут поменяться местами на доли миллисекунды: главнее начало файла и сосед
    const nt = Math.max(lo, Math.min(hi, t))
    next = { ...it, in: Math.max(0, r3(tlToSrc(it, nt))), start: r3(nt), keys: shiftAll(it.keys, nt - it.start) }
  } else {
    let hi = it.start + (dur - it.in) / it.speed
    const nxt = neighbors.find((x) => x.start >= itemEnd(it) - TOUCH)
    if (nxt) hi = Math.min(hi, nxt.start)
    const nt = Math.min(hi, Math.max(it.start + MIN_ITEM, t))
    next = { ...it, out: r3(tlToSrc(it, nt)) }
  }
  return finish({ ...p, items: p.items.map((x) => (x.id === id ? next : x)) })
}

/** Сдвиг всех линий ключей при подрезке левого края на delta секунд. */
export function shiftAll(keys: Keys, delta: number): Keys {
  const out = noKeys()
  for (const k of KEY_PROPS) out[k] = shiftKeys(keys[k], delta)
  return out
}

/** Эффекты половин при резке в точке c (секунды от начала куска длиной len): анимации продолжаются без скачка, ненужные уходят. */
function splitEffects(effects: Effect[], len: number, c: number): { left: Effect[]; right: Effect[] } {
  return { left: sliceEffects(effects, len, 0, c), right: sliceEffects(effects, len, c, len) }
}

/** Разрезает кусок в точке t таймлайна; правая часть получает новый id. Связанные субтитры режутся вместе с видео. */
export function splitItem(p: Project, id: string, t: number, minPiece = MIN_ITEM): { p: Project; id: string } {
  const it0 = p.items.find((i) => i.id === id)
  if (!it0 || lockedItem(p, it0) || t <= it0.start + minPiece || t >= itemEnd(it0) - minPiece) return { p, id: '' }
  const it = unlinked(it0)
  const cut = r3(tlToSrc(it, t))
  // надпись и фигура делятся по длине: параметры те же у обеих половин
  if (isLayer(it)) {
    const k = splitKeys(it.keys, t - it.start)
    const fx = splitEffects(it.effects, itemDur(it), t - it.start)
    const l: Item = { ...it, out: r3(t - it.start), keys: k.left, effects: fx.left }
    const r: Item = { ...it, id: uid('i'), start: r3(t), out: r3(itemEnd(it) - t), keys: k.right, effects: fx.right, tin: null }
    return { p: finish({ ...p, items: [...p.items.filter((x) => x.id !== id), l, r] }), id: r.id }
  }
  // стоп-кадр делится по длине: кадр (in) у обеих половин тот же
  if (it.kind === 'freeze') {
    const k = splitKeys(it.keys, t - it.start)
    const fx = splitEffects(it.effects, itemDur(it), t - it.start)
    const l: Item = { ...it, out: r3(it.in + (t - it.start)), keys: k.left, effects: fx.left }
    const r: Item = { ...it, id: uid('i'), start: r3(t), out: r3(it.in + (itemEnd(it) - t)), keys: k.right, effects: fx.right, tin: null }
    return { p: finish({ ...p, items: [...p.items.filter((x) => x.id !== id), l, r] }), id: r.id }
  }
  const g = splitGain(it.gain, it.volume, cut)
  const k = splitKeys(it.keys, t - it.start)
  const fx = splitEffects(it.effects, itemDur(it), t - it.start)
  const left: Item = { ...it, out: cut, gain: g.left, keys: k.left, effects: fx.left }
  const right: Item = { ...it, id: uid('i'), start: r3(t), in: cut, gain: g.right, keys: k.right, effects: fx.right, tin: null }
  // правая половина субтитров, связанных с этим видео, привязывается к правой половине видео
  const rightSubs: Item[] =
    it.kind === 'media'
      ? p.items.filter((s) => s.kind === 'subs' && s.link === id).map((s) => ({ ...s, id: uid('i'), link: right.id }))
      : []
  const items = [...p.items.filter((x) => x.id !== id), left, right, ...rightSubs]
  return { p: finish({ ...p, items }), id: right.id }
}

/**
 * Разрезает куски под курсором. Выделенные куски, которые лежат под курсором, режутся одни; если из выделенных под курсором
 * нечего резать (выделена другая половина, закреплённая дорожка) или ничего не выделено — режется всё, что под курсором.
 */
export function splitAt(p: Project, t: number, onlyIds?: string[]): Project {
  let next = p
  const cuttable = (it: Item): boolean => !lockedItem(p, it) && t > it.start + MIN_ITEM && t < itemEnd(it) - MIN_ITEM
  // связанные субтитры режутся вместе с видео: прямая резка разорвала бы связь и субтитры уехали бы при сдвиге
  const ids = onlyIds && onlyIds.map((id) => { const s = p.items.find((i) => i.id === id); return s?.kind === 'subs' && s.link && p.items.some((v) => v.id === s.link) ? s.link : id })
  const hit = ids && p.items.some((it) => ids.includes(it.id) && cuttable(it))
  const wanted = hit && ids ? new Set(ids) : null
  for (const it of p.items) {
    if (it.kind === 'subs' && it.link && p.items.some((v) => v.id === it.link)) continue
    if (wanted && !wanted.has(it.id)) continue
    if (cuttable(it)) next = splitItem(next, it.id, t).p
  }
  return next
}

/**
 * Почему «Разрезать» в точке t ничего не сделало (null — резать было что). Учитывает те же куски, что и splitAt: под курсором,
 * не ближе MIN_ITEM к краю, не на закреплённой дорожке.
 */
export function splitProblem(p: Project, t: number): string | null {
  const under = p.items.filter((i) => !(i.kind === 'subs' && i.link) && t > i.start + 1e-6 && t < itemEnd(i) - 1e-6)
  if (under.length === 0) return 'Под курсором нет куска: резать нечего'
  if (under.every((i) => lockedItem(p, i))) return 'Дорожка закреплена: открепи её'
  return 'Курсор у самого края куска: отодвинь его, чтобы осталось не меньше 0,1 с'
}

/**
 * Удаляет куски (кроме лежащих на закреплённых дорожках) вместе со связанными субтитрами.
 * ripple — закрыть дыру: всё правее удалённого на той же дорожке сдвигается влево.
 */
export function deleteItems(p: Project, ids: string[], ripple = false): Project {
  const direct = p.items.filter((i) => ids.includes(i.id) && !lockedItem(p, i))
  if (direct.length === 0) return p
  const gone = new Set(direct.map((i) => i.id))
  for (const s of p.items) if (s.kind === 'subs' && s.link && gone.has(s.link)) gone.add(s.id)
  let items = p.items.filter((i) => !gone.has(i.id))
  let markers = p.markers
  if (ripple) {
    const byTrack = new Map<string, Range[]>()
    for (const it of direct) byTrack.set(it.trackId, [...(byTrack.get(it.trackId) ?? []), [it.start, itemEnd(it)]])
    const shift = (trackId: string, t: number): number => {
      let d = 0
      for (const [a, b] of mergeRanges(byTrack.get(trackId) ?? [])) if (t >= b - TOUCH) d += b - a
      return d
    }
    items = items.map((i) => (byTrack.has(i.trackId) ? { ...i, start: r3(Math.max(0, i.start - shift(i.trackId, i.start))) } : i))
    markers = markers.map((m) => (byTrack.has(m.trackId) ? { ...m, t: r3(Math.max(0, m.t - shift(m.trackId, m.t))) } : m))
  }
  return finish({ ...p, items, markers })
}

/** Подменяет файл в проекте (пропавший нашёлся в другом месте): все куски, слова и клипы остаются на месте. */
export function relinkMedia(p: Project, mediaId: string, ref: Omit<MediaRef, 'id'>): { p: Project; error?: string } {
  const m = p.media.find((x) => x.id === mediaId)
  if (!m) return { p }
  if (p.media.some((x) => x.id !== mediaId && x.path === ref.path)) return { p, error: 'Этот файл уже есть в проекте' }
  if ((m.hasVideo && !ref.hasVideo) || (m.hasAudio && !ref.hasAudio)) return { p, error: 'В этом файле нет видео или звука, которые были в прежнем' }
  if (ref.duration < m.duration - 0.5) return { p, error: 'Этот файл короче прежнего' }
  return { p: finish({ ...p, media: p.media.map((x) => (x.id === mediaId ? { ...ref, id: mediaId } : x)) }) }
}

/** Убирает файл из проекта вместе с его кусками (и субтитрами), словами и покрытием. */
export function removeMedia(p: Project, mediaId: string): Project {
  const words = { ...p.words }
  delete words[mediaId]
  const covered = { ...p.covered }
  delete covered[mediaId]
  // из мини-таймлайнов клипов файл тоже уходит (вместе со связанными субтитрами)
  const clips = p.clips
    .filter((c) => c.mediaId !== mediaId)
    .map((c) => (c.seq ? { ...c, seq: { ...c.seq, items: c.seq.items.filter((i) => i.mediaId !== mediaId) } } : c))
  return finish({ ...p, media: p.media.filter((m) => m.id !== mediaId), items: p.items.filter((i) => i.mediaId !== mediaId), clips, words, covered })
}

/** Разорвать связь субтитров с видео: дальше они живут сами. */
export function unlinkSubs(p: Project, subsId: string): Project {
  return { ...p, items: p.items.map((i) => (i.id === subsId && i.kind === 'subs' ? { ...i, link: null } : i)) }
}

/** Субтитры сами по себе: связи нет или она ведёт на кусок без звука (звук отделили, а связь осталась на картинке). */
export function subsLoose(p: Project, s: Item): boolean {
  if (s.kind !== 'subs') return false
  const v = s.link ? p.items.find((i) => i.id === s.link) : undefined
  return !v?.audio
}

/**
 * Возвращает субтитрам связь со звуком того же файла: они встают точно под него и дальше едут за ним. Звук разрезан на части —
 * субтитры получает каждая. Звук, у которого субтитры уже есть, не трогаем. near: не нашлось звука под самими субтитрами —
 * взять ближайший на таймлайне.
 */
export function relinkSubs(p: Project, ids: string[], near = true): { p: Project; done: string[]; error?: string } {
  let next = p
  const done: string[] = []
  let error: string | undefined
  for (const id of ids) {
    const s = next.items.find((i) => i.id === id)
    if (!s || !subsLoose(next, s)) continue
    if (lockedItem(next, s)) {
      error = 'Дорожка субтитров закреплена: открепи её'
      continue
    }
    const own = fileSpan(s)
    const common = (x: Item): number => Math.min(fileSpan(x).to, own.to) - Math.max(fileSpan(x).from, own.from)
    const sounds = next.items.filter((x) => x.kind === 'media' && x.audio && x.mediaId === s.mediaId && common(x) >= MIN_ITEM)
    const free = sounds.filter((x) => subsOf(next, x.id).length === 0)
    if (free.length === 0) {
      error = sounds.length > 0 ? 'У этого звука уже есть свои субтитры' : 'На таймлайне нет звука, к которому относятся эти субтитры'
      continue
    }
    const cross = (a: Item, b: Item): boolean => Math.min(itemEnd(a), itemEnd(b)) - Math.max(a.start, b.start) > 1e-3
    const picked: Item[] = []
    // копия того же звука на другой дорожке вторых субтитров не получает
    for (const x of free.filter((f) => cross(f, s)).sort((a, b) => common(b) - common(a))) if (!picked.some((q) => cross(q, x))) picked.push(x)
    if (picked.length === 0 && near) picked.push(free.reduce((a, b) => (Math.abs(b.start - s.start) < Math.abs(a.start - s.start) ? b : a)))
    if (picked.length === 0) continue
    picked.sort((a, b) => a.start - b.start)
    const linked = picked.map((x, k) => ({ ...s, id: k === 0 ? s.id : uid('i'), link: x.id }))
    next = finish({ ...next, items: next.items.flatMap((i) => (i.id === s.id ? linked : [i])) })
    done.push(s.id)
  }
  return { p: next, done, error }
}

/** Субтитры, которые от этой правки потеряли связь (сами на месте, а звук остался или поехал без них). */
export function lostLinks(prev: Project, next: Project): string[] {
  if (prev.items === next.items) return []
  const now = new Map(next.items.map((i) => [i.id, i]))
  return prev.items.filter((i) => i.kind === 'subs' && i.link && now.get(i.id)?.link === null && now.has(i.link)).map((i) => i.id)
}

/**
 * Кусок, к которому привязываются субтитры видеокуска v: сам v, пока звук с ним; после «Отделить звук» — звуковой кусок
 * того же файла и отрезка (на звуковой дорожке).
 */
export function subsCarrier(p: Project, v: Item): Item {
  if (v.kind !== 'media' || v.audio) return v
  const sound = p.items.find(
    (x) => x.kind === 'media' && x.id !== v.id && x.audio && x.mediaId === v.mediaId && itemTrackKind(p, x) === 'audio' && Math.abs(x.in - v.in) < 1e-3 && Math.abs(x.out - v.out) < 1e-3
  )
  return sound ?? v
}

/**
 * То же, но звук мог быть подрезан, разрезан или сдвинут: все куски звука того же файла под этим видео; под ним ничего нет —
 * ближайший на таймлайне. Звука на таймлайне не осталось — само видео.
 */
export function subsCarriers(p: Project, v: Item): Item[] {
  if (v.kind !== 'media' || v.audio) return [v]
  const exact = subsCarrier(p, v)
  if (exact.id !== v.id && Math.abs(exact.start - v.start) < TOUCH) return [exact]
  const own = fileSpan(v)
  const sounds = p.items.filter((x) => {
    if (x.kind !== 'media' || !x.audio || x.mediaId !== v.mediaId || itemTrackKind(p, x) !== 'audio') return false
    const sp = fileSpan(x)
    return Math.min(sp.to, own.to) - Math.max(sp.from, own.from) >= MIN_ITEM - TOUCH
  })
  const under = sounds.filter((x) => Math.min(itemEnd(x), itemEnd(v)) - Math.max(x.start, v.start) > TOUCH).sort((a, b) => a.start - b.start)
  if (under.length > 0) return under
  if (exact.id !== v.id) return [exact]
  return sounds.length > 0 ? [sounds.reduce((a, b) => (Math.abs(b.start - v.start) < Math.abs(a.start - v.start) ? b : a))] : [v]
}

/** Связанные с видеокуском субтитры. */
export const subsOf = (p: Project, itemId: string): Item[] => p.items.filter((i) => i.kind === 'subs' && i.link === itemId)

/**
 * Добавляет кусок субтитров к каждому из видеокусков (kind 'media'): связанный, на самой верхней свободной
 * видеодорожке (не хватает места — новая сверху). Тем, у кого субтитры уже есть, ничего не добавляется.
 */
export function addSubtitles(p: Project, itemIds: string[]): Project {
  let next = p
  const targets = p.items.filter((i) => itemIds.includes(i.id) && i.kind === 'media').sort((a, b) => a.start - b.start)
  // субтитры, оставшиеся на картинке без звука, сначала переходят к звуку: иначе рядом появились бы вторые такие же
  const wanted = new Set(targets.flatMap((t) => subsCarriers(p, t)).map((x) => x.id))
  for (const s of p.items) {
    const host = s.kind === 'subs' && s.link ? p.items.find((i) => i.id === s.link) : undefined
    if (host && !host.audio && subsCarriers(p, host).some((x) => x.id !== host.id && wanted.has(x.id))) next = relinkSubs(next, [s.id], false).p
  }
  // субтитры идут за тем, что несёт звук: у видео с отделённым звуком — за звуковыми кусками
  for (const v of targets.flatMap((t) => subsCarriers(next, t))) {
    if (subsOf(next, v.id).length > 0) continue
    const top = videoTracks(next).find((x) => !x.locked)
    const placed = placeFree(next, 'video', v.start, itemEnd(v), top?.id)
    const s: Item = { id: uid('i'), kind: 'subs', mediaId: v.mediaId, trackId: placed.id, start: v.start, in: v.in, out: v.out, audio: false, speed: v.speed, volume: 1, gain: [], effects: [], frame: { ...DEFAULT_FRAME }, keys: noKeys(), plate: null, shape: null, face: null, link: v.id, loop: v.loop ?? null }
    next = { ...placed.p, items: [...placed.p.items, s] }
  }
  return finish(next)
}

/** Что показывается и звучит в момент t: куски по дорожкам, снизу вверх (порядок наложения). */
export function activeAt(p: Project, t: number): Item[] {
  const order = new Map(p.tracks.map((tr, i) => [tr.id, i]))
  return p.items
    .filter((i) => t >= i.start - 1e-6 && t < itemEnd(i) - 1e-6)
    .sort((a, b) => (order.get(b.trackId) ?? 0) - (order.get(a.trackId) ?? 0))
}

export const sourceTime = tlToSrc

// --- метки ---

const sortMarkers = (ms: Marker[]): Marker[] => [...ms].sort((a, b) => a.t - b.t)

export function addMarker(p: Project, trackId: string, t: number, color = 0, text = ''): { p: Project; id: string } {
  if (!trackOf(p, trackId)) return { p, id: '' }
  const m: Marker = { id: uid('k'), trackId, t: Math.max(0, r3(t)), color: Math.min(MARKER_COLORS - 1, Math.max(0, Math.floor(color))), text: text.slice(0, 80) }
  return { p: { ...p, markers: sortMarkers([...p.markers, m]) }, id: m.id }
}

export function moveMarker(p: Project, id: string, t: number): Project {
  return { ...p, markers: sortMarkers(p.markers.map((m) => (m.id === id ? { ...m, t: Math.max(0, r3(t)) } : m))) }
}

export function patchMarker(p: Project, id: string, patch: Partial<Pick<Marker, 'color' | 'text'>>): Project {
  return {
    ...p,
    markers: p.markers.map((m) =>
      m.id === id
        ? {
            ...m,
            color: patch.color === undefined ? m.color : Math.min(MARKER_COLORS - 1, Math.max(0, Math.floor(patch.color))),
            text: patch.text === undefined ? m.text : patch.text.slice(0, 80)
          }
        : m
    )
  }
}

export function deleteMarker(p: Project, id: string): Project {
  return { ...p, markers: p.markers.filter((m) => m.id !== id) }
}

// --- слова субтитров на таймлайне ---

/** Слово на таймлайне вместе с «адресом» слова файла, из которого оно получено. */
export interface TlWord extends Word {
  mediaId: string
  /** кусок субтитров, который это слово показывает */
  itemId: string
  trackId: string
  /** индекс в p.words[mediaId] */
  idx: number
}

/** Куски субтитров на видимых дорожках. */
function visibleSubs(p: Project): Item[] {
  return p.items.filter((i) => i.kind === 'subs' && !trackOf(p, i.trackId)?.hidden)
}

/** Слова куска уже посчитаны: куски и списки слов не правят на месте, а заменяют, поэтому тот же кусок — те же слова. */
const itemWords = new WeakMap<Item, { ws: Word[] | undefined; out: TlWord[] }>()

function wordsOfItem(p: Project, it: Item): TlWord[] {
  const ws = p.words[it.mediaId]
  const hit = itemWords.get(it)
  if (hit && hit.ws === ws) return hit.out
  // зацикленный кусок показывает слова своего круга заново на каждом повторе
  const out = unloop(it).flatMap((q) => wordsOfPass(p, q))
  itemWords.set(it, { ws, out })
  return out
}

function wordsOfPass(p: Project, it: Item): TlWord[] {
  const out: TlWord[] = []
  const ws = p.words[it.mediaId]
  if (!ws) return out
  const end = itemEnd(it)
  ws.forEach((w, idx) => {
    const mid = (w.start + w.end) / 2
    if (mid < it.in || mid >= it.out) return
    const s = Math.max(it.start, srcToTl(it, w.start))
    const e = Math.min(end, srcToTl(it, w.end))
    if (e - s < 0.02) return
    out.push({ id: 0, text: w.text, start: r3(s), end: r3(e), mediaId: it.mediaId, itemId: it.id, trackId: it.trackId, idx })
  })
  return out
}

/** Слова одного слоя (дорожки): по порядку, без наложений друг на друга. */
function layerWords(p: Project, items: Item[]): TlWord[] {
  // край, за которым субтитров нет: куски впритык — одна цепочка, подпись на их стыке не мигает
  const until = new Map<string, number>()
  const row = [...items].sort((a, b) => b.start - a.start)
  row.forEach((it, k) => {
    const next = row[k - 1]
    const end = itemEnd(it)
    until.set(it.id, next && next.start - end <= 0.05 ? Math.max(end, until.get(next.id) as number) : end)
  })
  const out: TlWord[] = []
  for (const it of items) {
    const u = until.get(it.id)
    for (const w of wordsOfItem(p, it)) out.push({ id: 0, text: w.text, start: w.start, end: w.end, until: u, mediaId: w.mediaId, itemId: w.itemId, trackId: w.trackId, idx: w.idx })
  }
  out.sort((a, b) => a.start - b.start)
  for (let i = 1; i < out.length; i++) if (out[i].start < out[i - 1].end) out[i - 1].end = Math.max(out[i - 1].start + 0.02, out[i].start)
  out.forEach((w, id) => (w.id = id))
  return out
}

export interface SubLayer {
  trackId: string
  /** слова слоя; id — номер внутри слоя */
  words: TlWord[]
  start: number
  end: number
}

/** Готовые слои по первому куску дорожки: пока куски и слова те же, слой тот же самый объект и плеер его не пересобирает. */
const builtLayers = new WeakMap<Item, { items: Item[]; words: Array<Word[] | undefined>; layer: SubLayer | null }>()

/** Слои субтитров по дорожкам, сверху вниз (скрытые дорожки не входят). */
export function subtitleLayers(p: Project): SubLayer[] {
  const subs = visibleSubs(p)
  const out: SubLayer[] = []
  for (const t of p.tracks) {
    const items = subs.filter((i) => i.trackId === t.id)
    if (items.length === 0) continue
    const src = items.map((i) => p.words[i.mediaId])
    let built = builtLayers.get(items[0])
    if (!built || built.items.length !== items.length || built.items.some((i, k) => i !== items[k]) || built.words.some((w, k) => w !== src[k])) {
      const words = layerWords(p, items)
      const layer = words.length === 0 ? null : { trackId: t.id, words, start: Math.min(...items.map((i) => i.start)), end: Math.max(...items.map(itemEnd)) }
      built = { items, words: src, layer }
      builtLayers.set(items[0], built)
    }
    if (built.layer) out.push(built.layer)
  }
  return out
}

/** Все слова субтитров списком по времени (для правки); id — номер в этом списке. */
export function timelineWordRefs(p: Project): TlWord[] {
  const layers = subtitleLayers(p)
  // один слой уже стоит по порядку со своими номерами
  if (layers.length === 1) return layers[0].words
  const all = layers.flatMap((l) => l.words)
  return all.sort((a, b) => a.start - b.start).map((w, id) => ({ ...w, id }))
}

/** То же чистыми словами, без наложений между слоями (для общего файла «только субтитры»). */
export function timelineWords(p: Project): Word[] {
  const all = subtitleLayers(p).flatMap((l) => l.words).sort((a, b) => a.start - b.start)
  const out = all.map((w) => ({ ...w }))
  for (let i = 1; i < out.length; i++) if (out[i].start < out[i - 1].end) out[i - 1].end = Math.max(out[i - 1].start + 0.02, out[i].start)
  return out.map((w, id) => ({ id, text: w.text, start: w.start, end: w.end }))
}

/**
 * Куски, к которым применяются субтитры: выделенные со звуком; без выделения — видео со звуком на самой нижней
 * видеодорожке, где что-то лежит (там обычно основной ролик).
 */
export function subsTargets(p: Project, selected: string[]): Item[] {
  const hasAudio = (i: Item): boolean => i.kind === 'media' && !!mediaOf(p, i.mediaId)?.hasAudio
  // видео с отделённым звуком заменяется своим звуком: распознавать и подписывать надо то, что слышно
  const heard = (list: Item[]): Item[] => [...new Map(list.flatMap((i) => subsCarriers(p, i)).map((i) => [i.id, i])).values()]
  const sel = p.items.filter((i) => selected.includes(i.id) && hasAudio(i))
  if (sel.length > 0) return heard(sel)
  const vt = [...videoTracks(p)].reverse().find((t) => itemsOn(p, t.id).some(hasAudio))
  return vt ? heard(itemsOn(p, vt.id).filter(hasAudio)) : []
}

// --- распознавание: что уже распознано и что осталось ---

/** Склеивает пересекающиеся и ближе gap друг к другу отрезки. */
export function mergeRanges(rs: Range[], gap = 0): Range[] {
  const sorted = rs.filter((r) => r[1] > r[0]).map((r) => [r[0], r[1]] as Range).sort((a, b) => a[0] - b[0])
  const out: Range[] = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + gap) last[1] = Math.max(last[1], r[1])
    else out.push(r)
  }
  return out
}

/** Что останется от отрезков rs, если убрать cut. */
export function subtractRanges(rs: Range[], cut: Range[]): Range[] {
  const cuts = mergeRanges(cut)
  const out: Range[] = []
  for (const r of mergeRanges(rs)) {
    let from = r[0]
    for (const c of cuts) {
      if (c[1] <= from) continue
      if (c[0] >= r[1]) break
      if (c[0] > from) out.push([from, c[0]])
      from = Math.max(from, c[1])
    }
    if (from < r[1]) out.push([from, r[1]])
  }
  return out
}

export interface RecogJob {
  mediaId: string
  /** секунды исходника */
  from: number
  to: number
}

/** Какие отрезки файлов ещё нужно распознать, чтобы покрыть использованные части кусков (с запасом pad по краям). */
export function neededRanges(p: Project, items: Item[], pad = 1): RecogJob[] {
  const byMedia = new Map<string, Range[]>()
  for (const it of items) {
    const m = mediaOf(p, it.mediaId)
    if (!m) continue
    const span = fileSpan(it)
    const r: Range = [Math.max(0, span.from - pad), Math.min(m.duration, span.to + pad)]
    byMedia.set(it.mediaId, [...(byMedia.get(it.mediaId) ?? []), r])
  }
  const jobs: RecogJob[] = []
  for (const [mediaId, rs] of byMedia) {
    // близкие отрезки распознаём одним куском: меньше запусков и нет разрывов слов на стыках
    const todo = subtractRanges(mergeRanges(rs, 2), p.covered[mediaId] ?? [])
    for (const [from, to] of mergeRanges(todo, 0.3)) if (to - from >= 0.3) jobs.push({ mediaId, from: r3(from), to: r3(to) })
  }
  return jobs
}

/** Кладёт результат распознавания отрезка [from, to] файла: старые слова с серединой в отрезке заменяются. */
export function applyRecognized(p: Project, mediaId: string, from: number, to: number, words: Word[]): Project {
  const old = (p.words[mediaId] ?? []).filter((w) => {
    const mid = (w.start + w.end) / 2
    return mid < from || mid >= to
  })
  const fresh = words.filter((w) => w.end > w.start).map((w) => ({ id: 0, text: w.text, start: r3(w.start), end: r3(w.end) }))
  const merged = [...old, ...fresh].sort((a, b) => a.start - b.start).map((w, id) => ({ ...w, id }))
  return {
    ...p,
    words: { ...p.words, [mediaId]: merged },
    covered: { ...p.covered, [mediaId]: mergeRanges([...(p.covered[mediaId] ?? []), [from, to]], 0.05) }
  }
}

// --- правка слов, показанных на таймлайне: пересчёт обратно в слова файла ---

const withMediaWords = (p: Project, mediaId: string, words: Word[]): Project => ({ ...p, words: { ...p.words, [mediaId]: words } })

export function editTlText(p: Project, w: TlWord, text: string): Project | null {
  const r = E.setText(p.words[w.mediaId] ?? [], w.idx, text)
  return r ? withMediaWords(p, w.mediaId, r.words) : null
}

export function deleteTlWord(p: Project, w: TlWord): Project | null {
  const r = E.deleteWord(p.words[w.mediaId] ?? [], w.idx)
  return r ? withMediaWords(p, w.mediaId, r.words) : null
}

export function mergeTlWord(p: Project, w: TlWord): Project | null {
  const r = E.mergeWithNext(p.words[w.mediaId] ?? [], w.idx)
  return r ? withMediaWords(p, w.mediaId, r.words) : null
}

/** Двигает начало/конец слова; время patch — таймлайна, внутри пересчитывается во время файла. */
export function setTlWordTiming(p: Project, w: TlWord, patch: { start?: number; end?: number }): Project | null {
  const it = p.items.find((i) => i.id === w.itemId)
  const m = mediaOf(p, w.mediaId)
  if (!it || !m) return null
  // у зацикленного куска время пересчитывается в тот круг, на котором стоит это слово
  const shift = it.loop ? fileTime(it, tlToSrc(it, w.start) + 0.001) - (tlToSrc(it, w.start) + 0.001) : 0
  const toSrc = (t: number): number => tlToSrc(it, t) + shift
  const next = E.setTiming(
    p.words[w.mediaId] ?? [],
    w.idx,
    { start: patch.start === undefined ? undefined : toSrc(patch.start), end: patch.end === undefined ? undefined : toSrc(patch.end) },
    m.duration
  )
  return next ? withMediaWords(p, w.mediaId, next) : null
}

/** Края кусков и ноль — точки привязки для перетаскивания. */
export function snapPoints(p: Project, exceptId?: string): number[] {
  const pts = new Set<number>([0])
  for (const it of p.items) {
    if (it.id === exceptId) continue
    pts.add(it.start)
    pts.add(r3(itemEnd(it)))
  }
  return [...pts].sort((a, b) => a - b)
}

export function snapTo(t: number, points: number[], tol: number): number {
  let best = t
  let d = tol
  for (const x of points) {
    const dd = Math.abs(x - t)
    if (dd <= d) {
      best = x
      d = dd
    }
  }
  return best
}


const num = (x: unknown, d: number): number => (typeof x === 'number' && Number.isFinite(x) ? x : d)
const str = (x: unknown, d = ''): string => (typeof x === 'string' ? x : d)

const r4 = (x: number): number => Math.round(x * 1000) / 1000

/** Рамки из файла: битые выбрасываем, поля приводим к типам, границы — в пределах файла, без пересечений в одном файле. */
function sanitizeLastAt(raw: unknown): { start: number; end: number } | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const start = num(r.start, -1)
  const end = num(r.end, -1)
  return start >= 0 && end > start ? { start: r4(start), end: r4(end) } : null
}

function sanitizeSpan(raw: unknown, dur: Map<string, number>): ClipSpan | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const edge = (x: unknown): ClipEdge | null => {
    if (!x || typeof x !== 'object') return null
    const e = x as Record<string, unknown>
    if (typeof e.mediaId !== 'string' || !dur.has(e.mediaId) || typeof e.src !== 'number' || !Number.isFinite(e.src) || typeof e.d !== 'number' || !Number.isFinite(e.d)) return null
    return { mediaId: e.mediaId, itemId: typeof e.itemId === 'string' ? e.itemId.slice(0, 40) : '', src: r4(e.src), d: r4(e.d) }
  }
  const from = edge(r.from)
  const to = edge(r.to)
  const len = num(r.len, 0)
  return from && to && len > 0 ? { from, to, len: r4(len) } : null
}

/** Круг из файла проекта: не короче самого короткого куска, иначе кусок становится обычным. За конец файла он выходить может: файл заменили более коротким. */
function sanitizeLoop(raw: unknown): Loop | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const from = num(r.from, -1)
  const to = num(r.to, -1)
  return from >= 0 && to - from >= MIN_PIECE ? { from: r4(from), to: r4(to) } : null
}

function sanitizeCanvas(raw: unknown): Canvas | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Record<string, unknown>
  return num(c.w, 0) >= 16 && num(c.h, 0) >= 16 ? { w: capSide(num(c.w, 0)), h: capSide(num(c.h, 0)) } : null
}

/** Скорость клипа и сдвинутые ею баннеры; без своего мини-таймлайна смысла не имеют. */
function sanitizePace(raw: unknown, scene: Project): Pick<Clip, 'speed' | 'shifts'> {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, num(c.speed, 1)))
  const shifts: ClipShift[] = []
  for (const x of Array.isArray(c.shifts) ? (c.shifts as Array<Record<string, unknown>>) : []) {
    if (!x || typeof x !== 'object' || !scene.items.some((i) => i.id === x.id)) continue
    const [at, out, homeAt, homeOut] = [x.at, x.out, x.homeAt, x.homeOut].map((v) => num(v, -1))
    if (at < 0 || out <= 0 || homeAt < 0 || homeOut <= 0 || typeof x.track !== 'string' || typeof x.homeTrack !== 'string') continue
    shifts.push({ id: x.id as string, at, out, track: x.track, homeAt, homeOut, homeTrack: x.homeTrack, ...(x.fresh === true ? { fresh: true } : {}) })
  }
  return { ...(speed !== 1 ? { speed } : {}), ...(shifts.length > 0 ? { shifts } : {}) }
}

function sanitizeClips(raw: unknown, media: MediaRef[]): Clip[] {
  if (!Array.isArray(raw)) return []
  const dur = new Map(media.map((m) => [m.id, m.duration]))
  const text = (x: unknown, max: number): string => (typeof x === 'string' ? x.slice(0, max) : '')
  const out: Clip[] = []
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue
    const c = x as Record<string, unknown>
    const d = dur.get(c.mediaId as string)
    if (d === undefined) continue
    const start = num(c.start, -1)
    // клип за концом файла не теряем: файл могли заменить более коротким, а потом вернуть (об этом скажет beyondFile)
    const end = Math.min(Math.max(d, MAX_LOOPED), num(c.end, -1))
    if (start < 0 || end - start < MIN_CLIP / 2) continue
    out.push({
      id: typeof c.id === 'string' && c.id ? c.id.slice(0, 40) : uid('c'),
      mediaId: c.mediaId as string,
      start: r4(start),
      end: r4(end),
      title: text(c.title, 120),
      description: text(c.description, 1000),
      hashtags: Array.isArray(c.hashtags) ? c.hashtags.filter((h): h is string => typeof h === 'string').slice(0, 12) : [],
      reason: text(c.reason, 400),
      score: typeof c.score === 'number' && Number.isFinite(c.score) ? c.score : null,
      approx: c.approx === true,
      note: text(c.note, 400),
      framing: c.framing === 'fit-blur' ? 'fit-blur' : 'crop',
      offsetX: Math.min(1, Math.max(0, num(c.offsetX, 0.5))),
      enabled: c.enabled !== false,
      lastAt: sanitizeLastAt(c.lastAt),
      span: sanitizeSpan(c.span, dur),
      look: cleanLook(c.look),
      canvas: sanitizeCanvas(c.canvas)
    })
  }
  // рамки одного файла могут перекрываться (короткая и длинная версия одного момента); порядок — по файлу и началу
  out.sort((a, b) => (a.mediaId === b.mediaId ? a.start - b.start : a.mediaId < b.mediaId ? -1 : 1))
  return out
}

/** Проверка проекта из файла: битое выбрасываем, инварианты восстанавливаем. Формат v3 (с «Основной» дорожкой) переносится. */
/** Пределы при загрузке проекта: чужой или битый файл не должен класть экспорт кадром в миллиард пикселей или миллионом кусков. */
export const MAX_SIDE = 8192
export const MAX_MEDIA = 2000
export const MAX_ITEMS = 20000
export const MAX_WORDS = 300000
const capSide = (v: number): number => Math.min(MAX_SIDE, Math.max(16, even(v)))

/** Формат проекта. Больше — проект сохранён в более новой Бобине. */
export const FORMAT = 12
export const isNewerFormat = (raw: unknown): boolean => {
  const v = raw && typeof raw === 'object' ? (raw as { version?: unknown }).version : 0
  return typeof v === 'number' && v > FORMAT
}
export const NEWER_FORMAT_TEXT = 'Проект сделан в более новой Бобине: обнови приложение'

export function sanitizeProject(raw: unknown): Project | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const ver = typeof r.version === 'number' ? r.version : 0
  if (ver < 3 || ver > FORMAT) return null
  const media: MediaRef[] = Array.isArray(r.media)
    ? (r.media as Array<Record<string, unknown>>)
        .slice(0, MAX_MEDIA)
        .filter((m) => m && typeof m.path === 'string' && typeof m.id === 'string' && num(m.duration, 0) > 0)
        .map((m) => ({
          id: m.id as string,
          path: m.path as string,
          name: str(m.name, (m.path as string).split(/[\\/]/).pop()),
          duration: num(m.duration, 0),
          hasVideo: m.hasVideo === true,
          hasAudio: m.hasAudio === true,
          width: typeof m.width === 'number' ? m.width : undefined,
          height: typeof m.height === 'number' ? m.height : undefined,
          fps: typeof m.fps === 'number' ? m.fps : undefined,
          videoCodec: typeof m.videoCodec === 'string' ? m.videoCodec : undefined,
          needsPreview: m.needsPreview === true,
          hasAlpha: m.hasAlpha === true ? true : undefined
        }))
    : []
  const mediaIds = new Set(media.map((m) => m.id))
  const mediaOf1 = (id: string): MediaRef | undefined => media.find((m) => m.id === id)
  let tracks: Track[] = Array.isArray(r.tracks)
    ? (r.tracks as Array<Record<string, unknown>>)
        .filter((t) => t && typeof t.id === 'string' && (t.kind === 'video' || t.kind === 'audio'))
        .map((t) => ({ id: t.id as string, kind: t.kind as TrackKind, muted: t.muted === true, hidden: t.kind === 'video' && t.hidden === true, locked: t.locked === true }))
    : []
  if (!tracks.some((t) => t.kind === 'video')) tracks.unshift(newTrack('video'))
  if (!tracks.some((t) => t.kind === 'audio')) tracks.push(newTrack('audio'))
  tracks = [...tracks.filter((t) => t.kind === 'video'), ...tracks.filter((t) => t.kind === 'audio')]
  const trackIds = new Set(tracks.map((t) => t.id))

  const legacySubs: string[] = []
  const items: Item[] = Array.isArray(r.items)
    ? (r.items as Array<Record<string, unknown>>)
        .slice(0, MAX_ITEMS)
        .filter((i) => i && typeof i.id === 'string' && (mediaIds.has(i.mediaId as string) || i.kind === 'text' || i.kind === 'shape') && trackIds.has(i.trackId as string))
        .map((i) => {
          const kind: ItemKind = i.kind === 'subs' ? 'subs' : i.kind === 'freeze' ? 'freeze' : i.kind === 'text' ? 'text' : i.kind === 'shape' ? 'shape' : 'media'
          const layer = kind === 'text' || kind === 'shape'
          // v3: у куска был флаг «показывать субтитры» — теперь это связанный кусок субтитров
          if (ver === 3 && i.subs === true) legacySubs.push(i.id as string)
          const media = mediaOf1(i.mediaId as string)
          const loop = kind === 'media' || kind === 'subs' ? sanitizeLoop(i.loop) : null
          return {
            ...(loop ? { loop } : {}),
            id: i.id as string,
            kind,
            mediaId: layer ? '' : (i.mediaId as string),
            trackId: i.trackId as string,
            start: Math.max(0, num(i.start, 0)),
            in: layer ? 0 : Math.max(0, num(i.in, 0)),
            out: layer ? Math.min(3600, num(i.out, 0)) : loop ? Math.min(num(i.out, 0), Math.max(0, num(i.in, 0)) + MAX_LOOPED) : num(i.out, 0),
            // до v6 звук всегда играл вместе с видео; у субтитров звука нет
            audio: kind === 'media' && !!media?.hasAudio && i.audio !== false,
            // у надписи — только анимации (без блюра и цвета) и «Кадр» без кропа
            effects: kind === 'subs' ? [] : layer ? cleanEffects(i.effects).filter((e) => isAnimType(e.type)) : cleanEffects(i.effects),
            frame: kind === 'subs' ? { ...DEFAULT_FRAME } : layer ? { ...cleanFrame(i.frame), cl: 0, cr: 0, ct: 0, cb: 0 } : cleanFrame(i.frame),
            keys: kind === 'subs' ? noKeys() : cleanKeys(i.keys),
            plate: kind === 'text' ? cleanPlate(i.plate, FONTS.map((f) => f.id)) : null,
            shape: kind === 'shape' ? cleanShape(i.shape) : null,
            face: kind === 'media' ? cleanFace(i.face) : null,
            // у субтитров темп свой: без него отвязанные субтитры ускоренного видео после открытия проекта растягивались
            speed: kind === 'media' || kind === 'subs' ? Math.min(MAX_SPEED, Math.max(MIN_SPEED, num(i.speed, 1))) : 1,
            volume: clampGain(num(i.volume, 1)),
            gain: kind === 'media' ? cleanPoints(i.gain) : [],
            link: kind === 'subs' && typeof i.link === 'string' ? i.link : null,
            tin: kind === 'media' ? cleanTransition(i.tin) : null,
            ...(i.mirrored === true && (kind === 'media' || kind === 'freeze') ? { mirrored: true } : {})
          }
        })
        .filter((i) => i.out - i.in >= MIN_PIECE)
    : []
  // кусок субтитров может лежать только на видеодорожке
  const videoIds = new Set(tracks.filter((t) => t.kind === 'video').map((t) => t.id))
  // кусок субтитров и стоп-кадр — только на видеодорожке; стоп-кадр — только из файла с видео, длина разумная (кадр может
  // оказаться за концом файла: файл заменили коротким, об этом скажет beyondFile)
  const okItems = items
    .filter((i) => i.kind === 'media' || videoIds.has(i.trackId))
    .filter((i) => i.kind !== 'freeze' || (!!mediaOf1(i.mediaId)?.hasVideo && i.out - i.in <= 3600))

  const words: Record<string, Word[]> = {}
  if (r.words && typeof r.words === 'object') {
    for (const [k, v] of Object.entries(r.words as Record<string, unknown>)) {
      if (!mediaIds.has(k) || !Array.isArray(v)) continue
      words[k] = (v as Array<Record<string, unknown>>)
        .slice(0, MAX_WORDS)
        .filter((w) => typeof w?.text === 'string' && num(w.end, -1) > num(w.start, 0))
        .map((w, id) => ({ id, text: w.text as string, start: num(w.start, 0), end: num(w.end, 0) }))
    }
  }
  const covered: Record<string, Range[]> = {}
  if (r.covered && typeof r.covered === 'object') {
    for (const [k, v] of Object.entries(r.covered as Record<string, unknown>)) {
      if (!mediaIds.has(k) || !Array.isArray(v)) continue
      covered[k] = mergeRanges(
        (v as unknown[]).flatMap((x) => (Array.isArray(x) && num(x[0], -1) >= 0 && num(x[1], -1) > num(x[0], 0) ? [[num(x[0], 0), num(x[1], 0)] as Range] : []))
      )
    }
  }
  const markers: Marker[] = Array.isArray(r.markers)
    ? sortMarkers(
        (r.markers as Array<Record<string, unknown>>)
          .filter((m) => m && typeof m.id === 'string' && trackIds.has(m.trackId as string) && num(m.t, -1) >= 0)
          .map((m) => ({
            id: m.id as string,
            trackId: m.trackId as string,
            t: num(m.t, 0),
            color: Math.min(MARKER_COLORS - 1, Math.max(0, Math.floor(num(m.color, 0)))),
            text: str(m.text).slice(0, 80)
          }))
      )
    : []
  const canvas =
    r.canvas && typeof r.canvas === 'object' && num((r.canvas as Canvas).w, 0) >= 16 && num((r.canvas as Canvas).h, 0) >= 16
      ? { w: capSide((r.canvas as Canvas).w), h: capSide((r.canvas as Canvas).h) }
      : null
  let p: Project = {
    version: 12,
    ...(typeof r.app === 'string' && r.app ? { app: r.app.slice(0, 20) } : {}),
    id: str(r.id) || uid('p'),
    name: str(r.name, 'Проект').slice(0, 120) || 'Проект',
    createdAt: str(r.createdAt),
    updatedAt: str(r.updatedAt),
    canvas,
    fps: Math.min(120, Math.max(1, num(r.fps, 30))),
    media,
    tracks,
    items: okItems,
    markers,
    words,
    covered,
    // в v3/v4 рамок в этом виде не было (там лежали рамки старого режима в секундах таймлайна) — их не переносим
    clips: ver >= 5 ? sanitizeClips(r.clips, media) : [],
    style: r.style && typeof r.style === 'object' ? (r.style as SubtitleStyle) : null
  }
  if (legacySubs.length > 0) p = addSubtitles(p, legacySubs)
  // старые проекты: субтитры, привязанные к видео с отделённым звуком, переходят к звуковому куску
  p = {
    ...p,
    items: p.items.map((i) => {
      if (i.kind !== 'subs' || !i.link) return i
      const t = p.items.find((x) => x.id === i.link)
      const carrier = t && subsCarrier(p, t)
      return carrier && carrier.id !== i.link ? { ...i, link: carrier.id } : i
    })
  }
  const done = finish(p)
  // свои сцены клипов проходят ту же проверку, что и проект (файлы общие, слова для этого не нужны)
  const scenes = new Map<string, Record<string, unknown>>()
  const paces = new Map<string, unknown>()
  if (Array.isArray(r.clips)) {
    for (const x of r.clips as Array<Record<string, unknown>>) {
      if (x && typeof x === 'object' && typeof x.id === 'string' && x.seq && typeof x.seq === 'object') {
        scenes.set(x.id, x.seq as Record<string, unknown>)
        paces.set(x.id, x)
      }
    }
  }
  if (scenes.size === 0) return done
  const clips = done.clips.map((c) => {
    const sc = scenes.get(c.id)
    if (!sc) return c
    const sp = sanitizeProject({ ...done, clips: [], words: {}, covered: {}, tracks: sc.tracks, items: sc.items, markers: sc.markers })
    return sp ? { ...c, seq: { tracks: sp.tracks, items: sp.items, markers: sp.markers }, ...sanitizePace(paces.get(c.id), sp) } : c
  })
  return { ...done, clips }
}

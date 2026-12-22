/**
 * Сборка команды ffmpeg для экспорта таймлайна. Чистая функция — проверяется тестами без ffmpeg.
 *
 * Каждый кусок — отдельный вход (-ss in -t длина -i файл). Видео: чёрный холст W×H, поверх по очереди
 * снизу вверх (от нижней дорожки к верхней) каждый кусок, вписанный в кадр и включённый только на своём отрезке.
 * Скрытая дорожка картинки не даёт. Субтитры — готовые прозрачные ролики по слоям (по одному на дорожку),
 * они встают в тот же порядок слоёв, что и видео. Звук: все куски со звуком (кроме заглушённых дорожек)
 * задерживаются на свой start и сводятся без нормализации.
 * Зацикленный кусок остаётся одним куском: картинка — вход-список, где его круг (заранее вырезанный в отдельный файл)
 * стоит столько раз, сколько нужно; звук крутит фильтр aloop.
 */
import { animExpr, isAnimated, keysExpr, type Expr } from './anim.ts'
import { gainExpr, gainPeak } from './audio.ts'
import { effectFilters } from './effects.ts'
import { fitSize, flipFilters, frameFilters, isStillFrame } from './frame.ts'
import { clipFrames, framingChain, type FaceFollow } from './cut.ts'
import { faceKeys, type CropGeom } from './face.ts'
import { maskChains, type Box, type MaskPlace, type WinExpr } from './reveal.ts'
import { fileTime, loopLen, plainIfOnePass, unrolledTrack } from './loop.ts'
import { itemDur, itemEnd, itemTrackKind, mediaOf, projectDuration, type Framing, type Project } from './project.ts'
import { even } from './num.ts'
import { MP3_KBPS } from './types.ts'
import { alphaDecoder } from './formats.ts'

export type ExportFormat = 'h264' | 'prores422'
export type ExportQuality = 'high' | 'medium' | 'small'

/** Готовый прозрачный ролик одного слоя субтитров (рисуется заранее) и его место на таймлайне. */
/** Слой субтитров: ASS-файл, который рисует сам ffmpeg (libass) прямо на собранном кадре. */
export interface SubLayerInput {
  trackId: string
  /** ASS-файл слоя (время событий — время таймлайна) */
  ass: string
  /** папка шрифтов для libass */
  fontsDir: string
  start: number
  end: number
}

/**
 * Путь как значение параметра фильтра ffmpeg: косые черты прямые, двоеточие (диск Windows) экранировано,
 * всё в одинарных кавычках; кавычка внутри пути — закрыть, экранировать, открыть снова.
 */
export function filterPath(p: string): string {
  return `'${p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "'\\''")}'`
}

/** Кусок файла рамки заполняет кадр 9:16 по-своему (обрезка или блюр-фон); остальные куски вписываются как обычно. */
export interface FramingOpt {
  mediaId: string
  mode: Framing
  offsetX: number
}

/** Готовая картинка надписи (PNG на весь кадр) и её время на таймлайне. */
export interface TextLayerInput {
  /** кусок-надпись или фигура: из него берутся «Кадр», ключи и анимации (положение, масштаб, прозрачность) */
  itemId?: string
  /** прямоугольник вокруг нарисованного, пиксели кадра: по нему идёт «Раскрытие» (нет — весь кадр) */
  box?: Box
  trackId: string
  path: string
  start: number
  end: number
}

export interface GraphOpts {
  W: number
  H: number
  fps: number
  format: ExportFormat
  quality: ExportQuality
  /** слои субтитров; пусто — без субтитров */
  subLayers: SubLayerInput[]
  /** кадрирование файла рамки (экспорт клипа) */
  framing?: FramingOpt
  /** картинки надписей; они встают в слои по высоте своих дорожек */
  textLayers?: TextLayerInput[]
  /** зацикленные куски с картинкой: id куска → файл-список ffmpeg (concat) с его кругом, повторённым на всю длину */
  loops?: Record<string, string>
  /** запасной декодер AV1 (ffmpeg без libdav1d): им читаются видео с кодеком av1, остальные — как обычно */
  av1Decoder?: string
  /** как читать AV1 целиком (важнее av1Decoder): ['-hwaccel','d3d11va'] — видеокартой, ['-c:v','libaom-av1'] — запасным декодером */
  av1Args?: string[]
  /** H.264 на видеокарте этим же ffmpeg (Windows): pre — до входов, video — вместо libx264 */
  gpu?: { pre: string[]; video: string[] }
  /**
   * Отдать готовые кадры и звук без сжатия в stdout (nut: rawvideo + pcm) — их кодирует другой ffmpeg (Linux: системный,
   * со своей видеокартой). Прогресс тогда пишет тот, второй процесс.
   */
  pipeRaw?: boolean
  /** клип: общая громкость и плавное появление/исчезновение готового ролика (картинка и звук) */
  master?: { volume: number; fadeIn: number; fadeOut: number }
}

export interface ExportCommand {
  args: string[]
  /** длина результата, с */
  total: number
}

/** Звук куска идёт в микс: кусок-файл со звуком, дорожка не выключена, звук прикреплён и громкость не нулевая. */
const hasMixAudio = (it: Project['items'][number], m: { hasAudio?: boolean }, muted: Set<string>): boolean =>
  it.kind === 'media' && !!m.hasAudio && it.audio && !muted.has(it.trackId) && gainPeak(it.gain, it.volume, it.in, it.out) > 0

/** Сколько кругов нужно крутящемуся куску и с какой секунды первого круга он начинается. */
export function loopRun(it: Project['items'][number]): { from: number; len: number; offset: number; count: number } {
  const l = it.loop as NonNullable<Project['items'][number]['loop']>
  const len = loopLen(l)
  const offset = Math.max(0, fileTime(it, it.in) - l.from)
  return { from: l.from, len, offset, count: Math.ceil((offset + (it.out - it.in)) / len - 1e-6) }
}

/** Список для concat: один и тот же файл круга count раз; duration держит круги ровно по сетке, без накопления сдвига. */
export const concatList = (file: string, count: number, len: number): string =>
  `ffconcat version 1.0\n${`file '${file}'\nduration ${len.toFixed(6)}\n`.repeat(count)}`

/** Входные аргументы звука куска: у крутящегося читается один круг. */
const audioInput = (it: Project['items'][number], path: string, extra: string[] = []): string[] =>
  it.loop ? ['-ss', f3(it.loop.from), '-t', f3(loopLen(it.loop)), ...extra, '-i', path] : ['-ss', f3(it.in), '-t', f3(it.out - it.in), ...extra, '-i', path]

/** Повтор звука круга: круг доводится ровно до своей длины в отсчётах, крутится и обрезается по куску. */
function loopAudio(it: Project['items'][number]): string {
  if (!it.loop) return ''
  const r = loopRun(it)
  const n = Math.round(r.len * 48000)
  return `,apad,atrim=end_sample=${n},aloop=loop=${r.count}:size=${n},asetpts=N/SR/TB,atrim=start=${f3(r.offset)}:end=${f3(r.offset + it.out - it.in)},asetpts=PTS-STARTPTS`
}

/** Цепочка звука одного куска из входа k: громкость, темп, сдвиг на своё место таймлайна; метка результата — label. */
const audioChain = (it: Project['items'][number], k: number, label = `a${k}`): string =>
  `[${k}:a]aresample=48000,aformat=channel_layouts=stereo${loopAudio(it)},${volumeFilter(it)}${tempoFilter(it.speed) ? `,${tempoFilter(it.speed)}` : ''},adelay=${Math.round(it.start * 1000)}:all=1[${label}]`

/**
 * Ограничитель громкости: дорожки складываются без нормализации, и сумма выше максимума хрипела бы. Срезаются только пики
 * выше предела, всё, что тише, проходит как есть (level=0 — без подтягивания громкости, latency=1 — звук не съезжает).
 */
const LIMITER = 'alimiter=limit=0.98:attack=5:release=50:level=0:latency=1'

/** Сведение кусков в один звук ровно нужной длины; без кусков — тишина. volume — громкость всего клипа: стоит до ограничителя, иначе усиление срезало бы пики. */
const mixLine = (labels: string[], total: number, tail: string, volume = 1): string =>
  labels.length > 0
    ? // asetpts: amix берёт метки времени у первого входа в списке; если первым идёт кусок, начинающийся позже (так бывает после
      // резки и перестановок), atrim выбрасывал весь звук до него. Метки пересчитываются по номеру отсчёта — с нуля
      `${labels.map((l) => `[${l}]`).join('')}amix=inputs=${labels.length}:normalize=0:duration=longest${volume !== 1 ? `,volume=${volume.toFixed(3)}` : ''},${LIMITER},asetpts=N/SR/TB,apad,atrim=0:${f3(total)}${tail}`
    : `anullsrc=r=48000:cl=stereo,atrim=0:${f3(total)}${tail}`

/** Громкость куска: число без точек, иначе выражение по времени куска (звук к этому месту уже обрезан и начинается с нуля). */
const volumeFilter = (it: Project['items'][number]): string =>
  // громкость считается до смены темпа, поэтому время в выражении — секунды файла от начала отрезка
  it.gain.length === 0 ? `volume=${it.volume.toFixed(3)}` : `volume='${gainExpr(it.gain, it.volume, it.in, it.out - it.in)}':eval=frame`

/**
 * Время кадров куска: при скорости 1 — как раньше (fps, затем сдвиг на старт); иначе сначала растягиваем время,
 * потом fps повторяет кадры до нужной частоты (без интерполяции).
 */
const retime = (speed: number, start: string, fps: number): string =>
  Math.abs(speed - 1) < 1e-6
    ? `fps=${fps},setpts=PTS-STARTPTS+${start}/TB`
    : `setpts=(PTS-STARTPTS)/${speed.toFixed(4)}+${start}/TB,fps=${fps}`

/**
 * То же время без fps: частота кадров проекта выставляется в конце цепочки куска (lateFps), чтобы масштаб, кроп и эффекты
 * считались на кадрах файла, а не на размноженных до частоты проекта (30 к/с в проекте на 60 — вдвое меньше работы).
 */
const shiftOnly = (speed: number, start: string): string =>
  Math.abs(speed - 1) < 1e-6 ? `setpts=PTS-STARTPTS+${start}/TB` : `setpts=(PTS-STARTPTS)/${speed.toFixed(4)}+${start}/TB`

/** Продление куска за его край на два кадра (повтор последнего), см. buildExport. */
const TAIL_PAD = 'tpad=stop_mode=clone:stop=2'

/** Стоп-кадр: один кадр размножается на всю длину куска (len секунд) и встаёт на своё время. */
const freezeTiming = (len: number, start: string, fps: number): string => {
  const n = Math.max(1, Math.round(len * fps))
  // сначала повтор кадра, потом частота проекта: fps на одном кадре из видео с частотой вдвое выше проекта (60 → 25) выдавал
  // ноль кадров, и стоп-кадр выходил чёрным
  return `trim=end_frame=1,loop=loop=${n - 1}:size=1:start=0,setpts=N/${fps}/TB+${start}/TB,fps=${fps}`
}

/** Цепочка atempo для скорости (один фильтр держит 0.5–2; тон сохраняется). Пусто при скорости 1. */
export function tempoFilter(speed: number): string {
  if (Math.abs(speed - 1) < 1e-6) return ''
  const parts: number[] = []
  let s = speed
  while (s < 0.5) {
    parts.push(0.5)
    s /= 0.5
  }
  while (s > 2) {
    parts.push(2)
    s /= 2
  }
  parts.push(s)
  return parts.map((x) => `atempo=${x.toFixed(4)}`).join(',')
}

/** Положение лица (доля ширины картинки) как выражение ffmpeg от времени t таймлайна: плавно между точками трека, за краями — крайняя. */
export function faceExpr(it: Project['items'][number]): string {
  const track = unrolledTrack(it, it.face ?? [])
  // выражение не бесконечной длины: у долгого куска точек не больше 150 (берём ровными шагами)
  const step = Math.max(1, Math.ceil(track.length / 150))
  const pts = track.filter((_, i) => i % step === 0 || i === track.length - 1)
  const keys = pts.map((q) => ({ t: Math.round((it.start + (q.t - it.in) / it.speed) * 1000) / 1000, v: q.x, ease: true }))
  return keysExpr(keys, 't')
}

/**
 * Окно кропа клипа вокруг лица как выражения ffmpeg от времени t таймлайна: центр окна x и y (доли картинки) и приближение z
 * (1 — «заполнить кадр»). y и z есть, только если на каком-то плане лицо маленькое и кадр приближается; иначе окно ходит
 * одним x, как раньше. g — размеры картинки файла и кадра клипа.
 */
export function faceFollow(it: Project['items'][number], g: CropGeom): FaceFollow | undefined {
  const track = unrolledTrack(it, it.face ?? [])
  if (track.length === 0) return undefined
  const step = Math.max(1, Math.ceil(track.length / 150))
  const pts = track.filter((_, i) => i % step === 0 || i === track.length - 1)
  const frames = faceKeys(pts, g)
  const at = (t: number): number => Math.round((it.start + (t - it.in) / it.speed) * 1000) / 1000
  const line = (pick: (f: (typeof frames)[number]) => number): string => keysExpr(frames.map((f) => ({ t: at(f.t), v: pick(f), ease: true })), 't')
  const zoomed = frames.some((f) => f.z > 1.001)
  return zoomed ? { x: line((f) => f.wx), y: line((f) => f.wy), z: line((f) => f.z), srcW: g.srcW, srcH: g.srcH } : { x: faceExpr(it) }
}

/** Чем читать картинку файла: прозрачный VP8/VP9 — libvpx (иначе альфа теряется), AV1 — как решила сборка ffmpeg. */
export function videoDecodeArgs(m: { videoCodec?: string; hasAlpha?: boolean }, o: Pick<GraphOpts, 'av1Args' | 'av1Decoder'>): string[] {
  const alpha = alphaDecoder(m.videoCodec, m.hasAlpha)
  if (alpha) return ['-c:v', alpha]
  if (m.videoCodec === 'av1') return o.av1Args ?? (o.av1Decoder ? ['-c:v', o.av1Decoder] : [])
  return []
}

const f3 = (x: number): string => (Math.round(x * 1000) / 1000).toFixed(3)

/** Число или выражение ffmpeg одной строкой. */
const exprStr = (e: Expr): string => (e.e !== undefined ? e.e : String(Math.round(e.c * 1e6) / 1e6))

/** Нужна ли прозрачность: не 100% или меняется по времени. */
const needsOpacity = (e: Expr): boolean => e.e !== undefined || e.c < 1 - 1e-6

/**
 * Прозрачность куска: значение (0..1) — число или выражение от T (время таймлайна). Маленький серый ролик 64×64 с яркостью
 * 255·значение растягивается до размера картинки и становится её альфой (у картинок со своей прозрачностью — умножается
 * на неё). Считать выражение на каждый пиксель не приходится, поэтому это быстро.
 * from — метка картинки (размер уже окончательный до масштаба), to — метка результата.
 */
function opacityStage(graph: string[], from: string, to: string, tag: string, op: Expr, fps: number, until: number, hasAlpha: boolean, size?: { w: number; h: number }): void {
  // С известным размером маска растягивается обычным scale. Без него — scale2ref: он подгоняет маску под картинку сам,
  // но на слое, за которым в графе идут другие, он вешает ffmpeg.
  const ps = size ? `pa${tag}` : `ps${tag}`
  const ms = `ms${tag}`
  graph.push(
    `[${from}]format=${hasAlpha ? 'rgba' : 'yuva420p'}[pa${tag}]`,
    `color=c=white:s=64x64:r=${fps}:d=${f3(until)},format=gray,geq=lum='255*(${exprStr(op)})'${size ? `,scale=${size.w}:${size.h}` : ''}[mk${tag}]`
  )
  if (size) graph.push(`[mk${tag}]null[${ms}]`)
  else graph.push(`[mk${tag}][pa${tag}]scale2ref=w=iw:h=ih[${ms}][ps${tag}]`)
  if (hasAlpha) {
    graph.push(
      `[${ps}]split[pb${tag}][pc${tag}]`,
      `[pc${tag}]alphaextract[ax${tag}]`,
      `[ax${tag}][${ms}]blend=all_mode=multiply[am${tag}]`,
      `[pb${tag}][am${tag}]alphamerge[${to}]`
    )
  } else graph.push(`[${ps}][${ms}]alphamerge[${to}]`)
}

/**
 * Раскрытие и закрытие: маска окна (белое — видно) становится альфой картинки; если у той уже есть своя прозрачность,
 * маски перемножаются. format — во что перевести картинку до этого ('' — уже с альфой).
 */
function revealStage(graph: string[], from: string, to: string, tag: string, win: WinExpr, place: MaskPlace, size: { w: number; h: number }, fps: number, start: number, len: number, format: string, multiply: boolean): void {
  let pic = from
  if (format) {
    graph.push(`[${from}]format=${format}[rp${tag}]`)
    pic = `rp${tag}`
  }
  graph.push(...maskChains(win, place, size.w, size.h, fps, start, len, tag, `rm${tag}`))
  if (multiply) {
    graph.push(`[${pic}]split[rb${tag}][rc${tag}]`, `[rc${tag}]alphaextract[ra${tag}]`, `[ra${tag}][rm${tag}]blend=all_mode=multiply[rn${tag}]`, `[rb${tag}][rn${tag}]alphamerge[${to}]`)
  } else graph.push(`[${pic}][rm${tag}]alphamerge[${to}]`)
}

/** Размер кадра после scale=W:H:force_original_aspect_ratio=decrease — так же, как считает ffmpeg (округление до ближайшего). */
function scaledSize(iw: number, ih: number, W: number, H: number): { w: number; h: number } {
  const tw = Math.round((H * iw) / ih)
  const th = Math.round((W * ih) / iw)
  return { w: Math.min(tw, W), h: Math.min(th, H) }
}
const CRF: Record<ExportQuality, number> = { high: 16, medium: 20, small: 25 }

/** Зацикленные куски, не выходящие за один круг, собираются как обычные. */
const withPlainPasses = (p: Project): Project => (p.items.some((i) => i.loop) ? { ...p, items: p.items.map(plainIfOnePass) } : p)

export function buildExport(project: Project, o: GraphOpts, outPath: string): ExportCommand {
  const p = withPlainPasses(project)
  const W = even(o.W)
  const H = even(o.H)
  const total = projectDuration(p)
  if (total <= 0) throw new Error('Таймлайн пуст: положи на него хотя бы одно видео')
  const trackIdx = new Map(p.tracks.map((t, i) => [t.id, i]))
  const muted = new Set(p.tracks.filter((t) => t.muted).map((t) => t.id))
  const hidden = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id))
  // снизу вверх: больший индекс дорожки — ниже; в пределах дорожки по времени
  const items = p.items
    .filter((i) => i.kind === 'media' || i.kind === 'freeze')
    .sort((a, b) => (trackIdx.get(b.trackId) ?? 0) - (trackIdx.get(a.trackId) ?? 0) || a.start - b.start)

  const inputs: string[] = []
  const graph: string[] = [`color=c=black:s=${W}x${H}:r=${o.fps}:d=${f3(total)},format=yuv420p[base]`]
  /** звук — отдельным графом: видео и звук в одном графе вешают ffmpeg, когда слои перекрываются дольше ≈0,5 с */
  const agraph: string[] = []
  const aLabels: string[] = []
  /** куски с картинкой и звуком: звуку нужен свой вход того же файла (добавляются после всех остальных входов) */
  const ownSound: Array<{ it: Project['items'][number]; k: number; path: string }> = []
  let inputCount = 0
  let last = 'base'

  type Layer = { z: number; sort: number; apply: () => void }
  const layers: Layer[] = []

  for (const it of items) {
    const m = mediaOf(p, it.mediaId)
    if (!m) continue
    // картинку даёт только кусок на видеодорожке (звук, отделённый от видео, лежит на звуковой); звук — если он прикреплён и не нулевой
    const useV = itemTrackKind(p, it) === 'video' && m.hasVideo && !hidden.has(it.trackId)
    const useA = hasMixAudio(it, m, muted)
    if (!useV && !useA) continue
    const k = inputCount++
    // вход режется по файлу (секунды исходника); скорость применяется фильтрами ниже
    // стоп-кадр берёт из файла один кадр с секунды in
    // крутящийся кусок: картинка — из списка кругов (начало первого круга отрезает trim), звук — свой вход одного круга
    const looped = it.loop && useV ? loopRun(it) : null
    let head = ''
    if (looped) {
      const list = o.loops?.[it.id]
      if (!list) throw new Error('Не подготовлен круг зацикленного куска')
      inputs.push('-t', f3(looped.offset + it.out - it.in), '-f', 'concat', '-safe', '0', '-i', list)
      if (looped.offset > 5e-4) head = `trim=start=${f3(looped.offset)},`
    } else if (it.loop) inputs.push(...audioInput(it, m.path))
    else inputs.push('-ss', f3(it.in), '-t', it.kind === 'freeze' ? '0.5' : f3(it.out - it.in), ...(useV ? videoDecodeArgs(m, o) : []), '-i', m.path)
    const s = f3(it.start)
    const e = f3(itemEnd(it))
    if (useV) {
      layers.push({
        z: trackIdx.get(it.trackId) ?? 0,
        sort: it.start,
        apply: () => {
          const framed = !!o.framing && clipFrames(p, it, o.framing.mediaId)
          // эффекты кладутся на готовый кадр куска (после вписывания/кадрирования): сила блюра считается от высоты кадра
          const fx = effectFilters(it.effects, H)
          // размер вписанной картинки в кадре (для кропа и положения); у кадрированного клипа картинка занимает весь кадр
          const fit = framed ? { w: W, h: H } : fitSize(m.width ?? 0, m.height ?? 0, W, H)
          // анимация: положение и масштаб — выражения от t (одни и те же формулы, что в превью), прозрачность — маска
          const len = itemDur(it)
          const ex = animExpr(it, len, it.start, 't')
          const moving = ex.x.e !== undefined || ex.y.e !== undefined || ex.scale.e !== undefined
          const op = animExpr(it, len, it.start, 'T').opacity
          const ff = frameFilters(it.frame, fit.w, fit.h, moving ? ex : undefined, { W, H })
          // цепочка: вписывание/кадрирование → эффекты → кроп → прозрачность → масштаб → наложение (положение от центра кадра)
          // зеркало — сразу после эффектов, до кропа: кроп считается по тому, что видно на экране
          const pre = [...fx, ...flipFilters(it.frame), ...(ff ? ff.crop : [])]
          const opaque = needsOpacity(op)
          const maskSize = framed ? { w: W, h: H } : (m.width ?? 0) > 0 && (m.height ?? 0) > 0 ? scaledSize(m.width as number, m.height as number, W, H) : undefined
          // раскрытие и закрытие — тоже маска: она ложится на вписанную картинку (до кропа и масштаба)
          const atT = animExpr(it, len, it.start, 'T')
          const reveal = maskSize ? atT.win : undefined
          const masked = opaque || !!reveal
          // с маской прозрачности частота нужна сразу (маска идёт с частотой проекта и сводится с картинкой покадрово)
          const lateFps = !masked && it.kind !== 'freeze'
          const timing = it.kind === 'freeze' ? freezeTiming(itemDur(it), s, o.fps) : lateFps ? shiftOnly(it.speed, s) : retime(it.speed, s, o.fps)
          const hasAlpha = !!m.hasAlpha
          const scaleSteps = ff ? ff.scale : []
          // без прозрачности вся цепочка идёт одним куском (как раньше); с ней масштаб переносится после маски
          // с прозрачностью маске нужен известный размер картинки, поэтому кроп (меняет размер) идёт после неё
          const first = masked ? [...fx, ...flipFilters(it.frame)] : [...pre, ...scaleSteps]
          const tail = masked ? [...(ff ? ff.crop : []), ...scaleSteps] : []
          const vOut = first.length || masked ? `f${k}` : `v${k}`
          if (framed && o.framing) {
            // кроп клипа едет за лицом, если у куска есть трек: точки трека переводятся во время таймлайна (скорость учтена)
            const follow = it.face && o.framing.mode === 'crop' && it.face.length > 0 ? faceFollow(it, { srcW: m.width ?? 0, srcH: m.height ?? 0, outW: W, outH: H }) : undefined
            graph.push(`[${k}:v]${head}${timing}[r${k}]`, ...framingChain(`r${k}`, vOut, o.framing.mode, o.framing.offsetX, W, H, String(k), follow))
          } else {
            graph.push(`[${k}:v]${head}scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1,${timing}[${vOut}]`)
          }
          let cur = vOut
          if (first.length) {
            const nx = masked ? `g${k}` : `v${k}`
            graph.push(`[${cur}]${first.join(',')}[${nx}]`)
            cur = nx
          }
          const done = tail.length ? `h${k}` : `v${k}`
          if (opaque) {
            const nx = reveal ? `q${k}` : done
            opacityStage(graph, cur, nx, String(k), op, o.fps, itemEnd(it) + 1, hasAlpha, maskSize)
            cur = nx
          }
          if (reveal && maskSize) {
            const { w: fw, h: fh } = maskSize
            const f = it.frame
            const place: MaskPlace = {
              content: { x0: (fw * f.cl) / 100, x1: fw * (1 - f.cr / 100), y0: (fh * f.ct) / 100, y1: fh * (1 - f.cb / 100) },
              W,
              H,
              // картинка стоит по центру кадра: сдвиг считается между центрами картинки и кадра плюс положение куска
              tx: `${(W - fw) / 2}+${W}*(${exprStr(atT.x)})/100`,
              ty: `${(H - fh) / 2}+${H}*(${exprStr(atT.y)})/100`,
              s: exprStr(atT.scale),
              px: fw / 2,
              py: fh / 2
            }
            revealStage(graph, cur, done, String(k), reveal, place, maskSize, o.fps, it.start, len, opaque ? '' : hasAlpha ? 'rgba' : 'yuva420p', opaque || hasAlpha)
            cur = done
          }
          if (tail.length) graph.push(`[${cur}]${tail.join(',')}[v${k}]`)
          // Последний кадр куска повторяется ещё TAIL_PAD раз: поток иначе кончается на долю кадра раньше своего окна
          // (стоп-кадр — ровно на кадр, кусок с частотой ниже проекта — на долю кадра), и в эту щель на стыке
          // проглядывал чёрный фон. Лишнее за краем отсекает enable — картинка в пределах куска та же.
          graph.push(`[v${k}]${lateFps ? `fps=${o.fps},` : ''}${TAIL_PAD}[w${k}]`)
          const layerOut = `w${k}`
          const pos = ff ? `x='${ff.x}':y='${ff.y}'` : 'x=(W-w)/2:y=(H-h)/2'
          graph.push(`[${last}][${layerOut}]overlay=${pos}:eof_action=pass:enable='between(t,${s},${e})'[o${k}]`)
          last = `o${k}`
        }
      })
    }
    if (useA) {
      aLabels.push(`a${k}`)
      if (useV) ownSound.push({ it, k, path: m.path })
      else agraph.push(audioChain(it, k))
    }
  }

  // слои субтитров встают на свои места среди видеослоёв (нижний — раньше)
  o.subLayers.forEach((sl, i) => {
    if (hidden.has(sl.trackId)) return
    layers.push({
      z: trackIdx.get(sl.trackId) ?? 0,
      sort: sl.start,
      apply: () => {
        // субтитры рисует сам ffmpeg (libass) на собранном кадре — без отдельного ролика-слоя и без наложения
        graph.push(`[${last}]ass=filename=${filterPath(sl.ass)}:fontsdir=${filterPath(sl.fontsDir)}[sub${i}]`)
        last = `sub${i}`
      }
    })
  })
  // надписи: готовые картинки на всё время куска, слой по высоте дорожки. Сдвиг, масштаб (от центра блока) и прозрачность
  // берутся у куска-надписи, если они заданы или меняются по времени
  for (const tl of o.textLayers ?? []) {
    if (hidden.has(tl.trackId)) continue
    const k = inputCount++
    inputs.push('-loop', '1', '-framerate', String(o.fps), '-t', f3(tl.end - tl.start), '-i', tl.path)
    const s = f3(tl.start)
    const e = f3(tl.end)
    const it = tl.itemId ? p.items.find((x) => x.id === tl.itemId) : undefined
    layers.push({
      z: trackIdx.get(tl.trackId) ?? 0,
      sort: tl.start,
      apply: () => {
        graph.push(`[${k}:v]format=rgba,setpts=PTS-STARTPTS+${s}/TB[x${k}]`)
        let cur = `x${k}`
        let pos = 'x=0:y=0'
        // зеркало надписи и фигуры уже нарисовано в самой картинке слоя; здесь только движение, масштаб и прозрачность
        const pivot = it?.plate ?? it?.shape
        if (it && pivot && (isAnimated(it) || !isStillFrame(it.frame))) {
          const len = itemDur(it)
          const ex = animExpr(it, len, it.start, 't')
          const op = animExpr(it, len, it.start, 'T').opacity
          if (needsOpacity(op)) {
            opacityStage(graph, cur, `xo${k}`, `x${k}`, op, o.fps, tl.end + 1, true, { w: W, h: H })
            cur = `xo${k}`
          }
          const atT = animExpr(it, len, it.start, 'T')
          if (atT.win) {
            const place: MaskPlace = {
              content: tl.box ?? { x0: 0, y0: 0, x1: W, y1: H },
              W,
              H,
              tx: `${W}*(${exprStr(atT.x)})/100`,
              ty: `${H}*(${exprStr(atT.y)})/100`,
              s: exprStr(atT.scale),
              px: (W * pivot.x) / 100,
              py: (H * pivot.y) / 100
            }
            revealStage(graph, cur, `xr${k}`, `x${k}`, atT.win, place, { w: W, h: H }, o.fps, tl.start, len, '', true)
            cur = `xr${k}`
          }
          const S = ex.scale.e !== undefined ? `(${ex.scale.e})` : String(Math.round(ex.scale.c * 1e6) / 1e6)
          if (ex.scale.e !== undefined || Math.abs(ex.scale.c - 1) > 1e-6) {
            graph.push(`[${cur}]scale=w='max(2,trunc(iw*${S}))':h='max(2,trunc(ih*${S}))'${ex.scale.e !== undefined ? ':eval=frame' : ''}[xs${k}]`)
            cur = `xs${k}`
          }
          // слой во весь кадр, масштаб от центра блока (px, py — его доли кадра): левый верхний угол = центр·(1−масштаб) + сдвиг
          const px = (pivot.x / 100).toFixed(4)
          const py = (pivot.y / 100).toFixed(4)
          const dx = ex.x.e !== undefined ? `(${ex.x.e})/100` : String((ex.x.c ?? 0) / 100)
          const dy = ex.y.e !== undefined ? `(${ex.y.e})/100` : String((ex.y.c ?? 0) / 100)
          pos = `x='W*${px}*(1-${S})+W*${dx}':y='H*${py}*(1-${S})+H*${dy}'`
        }
        graph.push(`[${last}][${cur}]overlay=${pos}:format=auto:eof_action=pass:enable='between(t,${s},${e})'[o${k}]`)
        last = `o${k}`
      }
    })
  }
  layers.sort((a, b) => b.z - a.z || a.sort - b.sort).forEach((l) => l.apply())
  // когда видео- и звук-граф читают один и тот же вход, они ждут друг друга, и ffmpeg зависает намертво: звуку — отдельный вход
  for (const s of ownSound) {
    inputs.push(...audioInput(s.it, s.path, ['-vn']))
    agraph.push(audioChain(s.it, inputCount++, `a${s.k}`))
  }

  const mst = o.master
  const fadeIn = mst ? Math.min(mst.fadeIn, total) : 0
  const fadeOut = mst ? Math.min(mst.fadeOut, total) : 0
  const vFades = [
    ...(fadeIn > 0 ? [`fade=t=in:st=0:d=${f3(fadeIn)}`] : []),
    ...(fadeOut > 0 ? [`fade=t=out:st=${f3(total - fadeOut)}:d=${f3(fadeOut)}`] : [])
  ]
  graph.push(`[${last}]format=${o.format === 'prores422' ? 'yuv422p10le' : 'yuv420p'}${vFades.map((f) => `,${f}`).join('')}[vout]`)

  const aTail = [
    ...(fadeIn > 0 ? [`afade=t=in:st=0:d=${f3(fadeIn)}`] : []),
    ...(fadeOut > 0 ? [`afade=t=out:st=${f3(total - fadeOut)}:d=${f3(fadeOut)}`] : [])
  ]
  const aEnd = `${aTail.map((f) => `,${f}`).join('')}[aout]`
  agraph.push(mixLine(aLabels, total, aEnd, mst?.volume))

  const h264 = o.format !== 'prores422'
  const enc = !h264
    ? ['-c:v', 'prores_ks', '-profile:v', o.quality === 'small' ? '2' : '3', '-vendor', 'apl0', '-c:a', 'pcm_s16le']
    : o.pipeRaw
      ? ['-c:v', 'rawvideo', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le']
      : [...(o.gpu ? o.gpu.video : ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(CRF[o.quality]), '-profile:v', 'high']), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart']
  const pipe = h264 && !!o.pipeRaw

  const args = [
    '-hide_banner', '-loglevel', 'error', '-y', '-nostats',
    // при выдаче кадров в stdout он занят данными — прогресс тогда пишет кодирующий процесс
    ...(pipe ? [] : ['-progress', 'pipe:1']),
    ...(h264 && o.gpu && !pipe ? o.gpu.pre : []),
    ...inputs,
    '-filter_complex', graph.join(';'),
    '-filter_complex', agraph.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-r', String(o.fps), '-t', f3(total),
    ...enc,
    '-ar', '48000',
    ...(pipe ? ['-f', 'nut', 'pipe:1'] : ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', outPath])
  ]
  return { args, total }
}

/** Экспорт только звука: тот же микс, что в видео (громкость, линии, темп, переходы), без картинки. */
export function buildAudioExport(project: Project, o: { format: 'mp3' | 'wav'; quality: ExportQuality }, outPath: string): ExportCommand {
  const p = withPlainPasses(project)
  const total = projectDuration(p)
  if (total <= 0) throw new Error('Таймлайн пуст: положи на него звук или видео')
  const muted = new Set(p.tracks.filter((t) => t.muted).map((t) => t.id))
  const inputs: string[] = []
  const agraph: string[] = []
  const labels: string[] = []
  for (const it of p.items) {
    const m = mediaOf(p, it.mediaId)
    if (!m || !hasMixAudio(it, m, muted)) continue
    const k = labels.length
    inputs.push(...audioInput(it, m.path))
    agraph.push(audioChain(it, k))
    labels.push(`a${k}`)
  }
  if (labels.length === 0) throw new Error('На таймлайне нет звука')
  agraph.push(mixLine(labels, total, '[aout]'))
  const enc = o.format === 'mp3' ? ['-c:a', 'libmp3lame', '-b:a', `${MP3_KBPS[o.quality]}k`] : ['-c:a', 'pcm_s16le']
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-nostats', '-progress', 'pipe:1', ...inputs, '-filter_complex', agraph.join(';'), '-map', '[aout]', '-vn', '-t', f3(total), ...enc, '-ar', '48000', '-ac', '2', outPath]
  return { args, total }
}

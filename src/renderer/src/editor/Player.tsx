/**
 * Плеер таймлайна. Единые часы таймлайна (time), под ними — пул <video>/<audio> для кусков,
 * которые играют сейчас или скоро начнутся, плюс соседи курсора и недавно показанные (shared/preload):
 * так переход через стык не открывает файл заново. Элементы создаются и двигаются напрямую, мимо React: так дешевле.
 * Картинка вписывается в кадр по центру — так же, как в экспорте (scale decrease + overlay по центру).
 */
import FrameWorld from './FrameWorld'
import { SAFE_ZONE } from '../../../shared/stylePresets'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clipEffects, clipFade, clipMaster } from '../../../shared/cut'
import { animAt, isAnimated, propAt, type Anim } from '../../../shared/anim'
import { revealClip, visibleBox, type Box, type Place } from '../../../shared/reveal'
import { gainAt, gainPeak } from '../../../shared/audio'
import { dropBoost, setBoost, wireBoost } from './boost'
import { BLUR_EDGE_FILTER_ID, blurActive, cssFilter } from '../../../shared/effects'
import AssLayer, { type WordLocator } from './AssLayer'
import { fitSize, frameRect, isDefaultFrame, type Frame } from '../../../shared/frame'
import { fillPlate, loadPlateFont, plateBox } from '../plateDom'
import { fillShape } from '../shapeDom'
import { shapeBox, type Shape } from '../../../shared/shape'
import { keepSlots, neighbours, WARM_RANGE, type Slot } from '../../../shared/preload'
import { playbackIdAt, playbackItems } from '../../../shared/loop'
import { activeAt, itemDur, itemEnd, itemTrackKind, mediaOf, sourceTime, type ClipLook, type Item, type Project, type SubLayer, type TlWord } from '../../../shared/project'
import { DEFAULT_STYLE, normalizeStyle } from '../../../shared/timeline'
import EditPop from '../EditPop'
import { OpenBar } from './EditorSkeleton'

interface Props {
  project: Project
  /** рамка безопасной зоны (только в вертикальном кадре) */
  safeZone?: boolean
  time: number
  playing: boolean
  /** id файла -> путь копии для предпросмотра (для форматов, которые окно не показывает) */
  previews: Record<string, string>
  /** пути файлов, которых сейчас нет на диске: не открываем, а вернётся файл — откроется сам */
  missing: Set<string>
  fontTick: number
  /** слои субтитров (по дорожкам, сверху вниз) */
  layers: SubLayer[]
  /** общая громкость предпросмотра 0…1 (на экспорт не влияет) */
  masterVolume: number
  /** слово, которое сейчас правят окошком, и обработчики */
  editWord: TlWord | null
  onWordClick(w: TlWord): void
  /** воспроизведение ждёт подгрузки файла (часы таймлайна должны стоять) */
  onBuffering?(waiting: boolean): void
  onEditCommit(text: string, move: -1 | 0 | 1): void
  onEditCancel(): void
  /** мини-таймлайн клипа: его фильтры, громкость и затемнение (start–end — длина клипа); null — обычное превью */
  clipView?: { look: ClipLook | null; start: number; end: number } | null
  /** мини-таймлайн клипа: переключатель «Кадр | Итог» и быстрые кнопки над плеером; null — обычный проект */
  clipTools?: { mode: 'frame' | 'result'; onMode(m: 'frame' | 'result'): void; onFit(): void; onFill(): void; bg: boolean; onBg(): void } | null
  /** выделенный кусок, у которого можно двигать и масштабировать кадр мышью в превью (null — нет) */
  frameItemId?: string | null
  onFrameDrag?(id: string, patch: Partial<Frame>): void
  /** выделенная надпись: её можно таскать мышью в превью */
  plateItemId?: string | null
  /** надпись потянули мышью: сдвиг в % кадра и значения в начале движения (положение плашки и ключевые значения сдвига) */
  onPlateMove?(id: string, dx: number, dy: number, start: PlateStart): void
  /** выделенная фигура: тащить, тянуть за ручки, поворачивать за углом */
  shapeItemId?: string | null
  onShapeMove?(id: string, dx: number, dy: number, start: PlateStart): void
  onShapeEdit?(id: string, edit: ShapeEdit): void
}

/** Что мышь меняет у фигуры: центр, размер, поворот. */
export type ShapeEdit = Partial<Pick<Shape, 'x' | 'y' | 'w' | 'h' | 'rot'>>

/** Значения в момент, когда надпись схватили: положение плашки (px, py) и сдвиг по ключам/«Кадру» (x, y). */
export interface PlateStart {
  px: number
  py: number
  x: number
  y: number
}

/** z-index слоя по положению дорожки: выше дорожка — выше слой. */
export const layerZ = (trackIdx: number): number => 1000 - trackIdx * 10

/**
 * Стили раскрытия для элемента во весь кадр: прямоугольное окно — обрезкой, круг — маской. content — вся картинка внутри
 * элемента (px), at — как элемент стоит в кадре. base — обрезка, когда раскрытие ничего не закрывает.
 */
function revealStyle(anim: Anim, content: Box, at: Place, base: string): { clipPath: string; maskImage: string } {
  if (!anim.win) return { clipPath: base, maskImage: '' }
  const c = revealClip(content, visibleBox(content, at), anim.win)
  if (!c.rect) return { clipPath: 'inset(50% 50% 50% 50%)', maskImage: '' }
  const { x0, y0, x1, y1 } = c.rect
  const px = (v: number): string => `${v.toFixed(2)}px`
  const clipPath = `inset(${px(y0)} ${px(at.W - x1)} ${px(at.H - y1)} ${px(x0)}${c.round > 0 ? ` round ${px(c.round)}` : ''})`
  if (!c.circle) return { clipPath, maskImage: '' }
  // край круга сглажен на один пиксель экрана (элемент ещё растягивается масштабом куска)
  const half = 0.5 / Math.max(0.05, Math.abs(at.sx))
  const maskImage = `radial-gradient(circle at ${px(c.circle.x)} ${px(c.circle.y)}, #000 ${px(Math.max(0, c.circle.r - half))}, transparent ${px(c.circle.r + half)})`
  return { clipPath, maskImage }
}

/** Раскрытие надписи или фигуры: content — прямоугольник вокруг нарисованного, pivot — центр блока, % кадра. */
function layerReveal(anim: Anim, content: Box | null, pivot: { x: number; y: number }, W: number, H: number): React.CSSProperties | undefined {
  if (!anim.win || !content) return undefined
  const s = revealStyle(anim, content, { W, H, tx: (anim.x / 100) * W, ty: (anim.y / 100) * H, sx: anim.scale, sy: anim.scale, px: (pivot.x / 100) * W, py: (pivot.y / 100) * H }, '')
  return { clipPath: s.clipPath, maskImage: s.maskImage || undefined, WebkitMaskImage: s.maskImage || undefined }
}

/** Одна надпись в кадре: рисуется тем же кодом, что и в экспорте; выделенную можно таскать. anim — сдвиг, масштаб и прозрачность в этот момент. */
function PlateView(p: { item: Item; z: number; W: number; H: number; selected: boolean; anim: Anim; startAt: PlateStart; onMove?(dx: number, dy: number, start: PlateStart): void }): React.JSX.Element | null {
  const plate = p.item.plate
  const ref = useRef<HTMLDivElement>(null)
  const [tick, setTick] = useState(0)
  const drag = useRef<{ x: number; y: number; start: PlateStart } | null>(null)
  const [textBox, setTextBox] = useState<Box | null>(null)
  useEffect(() => {
    if (!plate) return
    let alive = true
    void loadPlateFont(plate).then(() => alive && setTick((n) => n + 1))
    return () => {
      alive = false
    }
  }, [plate?.font, plate?.weight, plate?.text]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !plate) return
    fillPlate(el, plate, p.W, p.H, { h: p.item.frame.flipH === 1, v: p.item.frame.flipV === 1 })
    // элемент переживает смену выделения, поэтому без выделения обводку и курсор надо снимать
    const grab = p.selected && !!p.onMove
    el.style.pointerEvents = grab ? 'auto' : 'none'
    el.style.cursor = grab ? 'move' : ''
    el.style.outline = grab ? '1.5px solid var(--accent)' : ''
    el.style.touchAction = grab ? 'none' : ''
    setTextBox(plateBox(el, plate, p.W, p.H))
  }, [plate, p.item.frame.flipH, p.item.frame.flipV, p.W, p.H, p.selected, tick]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!plate) return null
  const a = p.anim
  // обёртка во весь кадр: сдвиг в % кадра, масштаб от центра блока, прозрачность — те же значения, что считает экспорт
  const moving = a.x !== 0 || a.y !== 0 || a.scale !== 1
  return (
    <div
      className="pl-anim"
      style={{
        zIndex: p.z,
        transformOrigin: `${plate.x}% ${plate.y}%`,
        transform: moving ? `translate(${a.x}%, ${a.y}%) scale(${a.scale})` : undefined,
        opacity: a.opacity < 1 ? a.opacity : undefined
      }}
    >
      <div className="pl-anim" style={layerReveal(a, textBox, plate, p.W, p.H)}>
      <div
        ref={ref}
        className="pl-plate"
        onPointerDown={(e) => {
          if (!p.selected || !p.onMove || e.button !== 0) return
          e.stopPropagation()
          ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, y: e.clientY, start: p.startAt }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || !p.onMove) return
          // курсор движется по экрану, а блок — в его же масштабе: переводим пиксели в % кадра
          p.onMove(((e.clientX - d.x) / p.W) * 100, ((e.clientY - d.y) / p.H) * 100, d.start)
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      />
      </div>
    </div>
  )
}

const HANDLES: Array<{ id: string; sx: number; sy: number; cursor: string; style: React.CSSProperties }> = [
  { id: 'nw', sx: -1, sy: -1, cursor: 'nwse-resize', style: { left: 0, top: 0 } },
  { id: 'n', sx: 0, sy: -1, cursor: 'ns-resize', style: { left: '50%', top: 0 } },
  { id: 'ne', sx: 1, sy: -1, cursor: 'nesw-resize', style: { left: '100%', top: 0 } },
  { id: 'e', sx: 1, sy: 0, cursor: 'ew-resize', style: { left: '100%', top: '50%' } },
  { id: 'se', sx: 1, sy: 1, cursor: 'nwse-resize', style: { left: '100%', top: '100%' } },
  { id: 's', sx: 0, sy: 1, cursor: 'ns-resize', style: { left: '50%', top: '100%' } },
  { id: 'sw', sx: -1, sy: 1, cursor: 'nesw-resize', style: { left: 0, top: '100%' } },
  { id: 'w', sx: -1, sy: 0, cursor: 'ew-resize', style: { left: 0, top: '50%' } }
]
const ROT_ZONES: Array<{ id: string; style: React.CSSProperties }> = [
  { id: 'r-nw', style: { left: 0, top: 0 } },
  { id: 'r-ne', style: { left: '100%', top: 0 } },
  { id: 'r-se', style: { left: '100%', top: '100%' } },
  { id: 'r-sw', style: { left: 0, top: '100%' } }
]
const MIN_SHAPE_PX = 4

type ShapeDrag =
  | { mode: 'move'; x: number; y: number; start: PlateStart }
  | { mode: 'size'; x: number; y: number; sx: number; sy: number; shape: Shape; theta: number; scale: number }
  | { mode: 'rot'; cx: number; cy: number; a0: number; theta0: number; mirrored: boolean }

/** Одна фигура в кадре: рисуется тем же кодом, что и в экспорте; у выделенной — рамка с ручками размера и зонами поворота у углов. */
function ShapeView(p: {
  item: Item
  z: number
  W: number
  H: number
  selected: boolean
  anim: Anim
  startAt: PlateStart
  onMove?(dx: number, dy: number, start: PlateStart): void
  onEdit?(edit: ShapeEdit): void
}): React.JSX.Element | null {
  const sh = p.item.shape
  const ref = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const drag = useRef<ShapeDrag | null>(null)
  const flipH = p.item.frame.flipH === 1
  const flipV = p.item.frame.flipV === 1
  useLayoutEffect(() => {
    if (ref.current && sh) fillShape(ref.current, sh, p.W, p.H, { h: flipH, v: flipV })
  }, [sh, flipH, flipV, p.W, p.H])
  if (!sh) return null
  const a = p.anim
  const moving = a.x !== 0 || a.y !== 0 || a.scale !== 1
  // зеркало по одной оси переворачивает направление поворота на экране
  const mirrored = flipH !== flipV
  const theta = mirrored ? -sh.rot : sh.rot
  const editable = p.selected && !!p.onEdit

  const down = (e: React.PointerEvent, mode: 'move' | 'size' | 'rot', h?: { sx: number; sy: number }): void => {
    if (!editable || e.button !== 0) return
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    if (mode === 'move') drag.current = { mode, x: e.clientX, y: e.clientY, start: p.startAt }
    else if (mode === 'size' && h) drag.current = { mode, x: e.clientX, y: e.clientY, sx: h.sx, sy: h.sy, shape: sh, theta, scale: a.scale }
    else {
      const r = boxRef.current?.getBoundingClientRect()
      if (!r) return
      const cx = (r.left + r.right) / 2
      const cy = (r.top + r.bottom) / 2
      drag.current = { mode: 'rot', cx, cy, a0: Math.atan2(e.clientY - cy, e.clientX - cx), theta0: theta, mirrored }
    }
  }
  const move = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    if (d.mode === 'move') {
      p.onMove?.(((e.clientX - d.x) / p.W) * 100, ((e.clientY - d.y) / p.H) * 100, d.start)
    } else if (d.mode === 'size') {
      // сдвиг мыши в осях самой фигуры (с учётом поворота и масштаба куска)
      const rad = (d.theta * Math.PI) / 180
      const dx = e.clientX - d.x
      const dy = e.clientY - d.y
      const lx = (dx * Math.cos(rad) + dy * Math.sin(rad)) / d.scale
      const ly = (-dx * Math.sin(rad) + dy * Math.cos(rad)) / d.scale
      const bw0 = (d.shape.w / 100) * p.W
      const bh0 = (d.shape.h / 100) * p.H
      const bw = d.sx === 0 ? bw0 : Math.max(MIN_SHAPE_PX, bw0 + d.sx * lx)
      const bh = d.sy === 0 ? bh0 : Math.max(MIN_SHAPE_PX, bh0 + d.sy * ly)
      // противоположная сторона стоит на месте: центр сдвигается на половину изменения размера
      const cx = (d.sx * (bw - bw0) * d.scale) / 2
      const cy = (d.sy * (bh - bh0) * d.scale) / 2
      const sx = cx * Math.cos(rad) - cy * Math.sin(rad)
      const sy = cx * Math.sin(rad) + cy * Math.cos(rad)
      p.onEdit?.({ w: (bw / p.W) * 100, h: (bh / p.H) * 100, x: d.shape.x + (sx / p.W) * 100, y: d.shape.y + (sy / p.H) * 100 })
    } else {
      let t = d.theta0 + ((Math.atan2(e.clientY - d.cy, e.clientX - d.cx) - d.a0) * 180) / Math.PI
      if (e.shiftKey) t = Math.round(t / 15) * 15
      let rot = d.mirrored ? -t : t
      rot = ((((rot + 180) % 360) + 360) % 360) - 180
      p.onEdit?.({ rot })
    }
  }
  const up = (): void => {
    drag.current = null
  }
  return (
    <div
      className="pl-anim"
      style={{
        zIndex: p.z,
        transformOrigin: `${sh.x}% ${sh.y}%`,
        transform: moving ? `translate(${a.x}%, ${a.y}%) scale(${a.scale})` : undefined,
        opacity: a.opacity < 1 ? a.opacity : undefined
      }}
    >
      <div className="pl-anim" style={layerReveal(a, shapeBox(sh, p.W, p.H), sh, p.W, p.H)}>
        <div ref={ref} className="pl-shape" />
      </div>
      {editable && (
        <div
          ref={boxRef}
          className="pl-shape-box"
          style={{ left: `${sh.x}%`, top: `${sh.y}%`, width: (sh.w / 100) * p.W, height: (sh.h / 100) * p.H, transform: `translate(-50%, -50%) rotate(${theta}deg)` }}
          onPointerDown={(e) => down(e, 'move')}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        >
          {ROT_ZONES.map((z) => (
            <span key={z.id} className="pl-rot" style={z.style} onPointerDown={(e) => down(e, 'rot')} onPointerMove={move} onPointerUp={up} onPointerCancel={up} title="Повернуть (Shift — по 15°)" />
          ))}
          {HANDLES.map((h) => (
            <span key={h.id} className="pl-handle" style={{ ...h.style, cursor: h.cursor }} onPointerDown={(e) => down(e, 'size', h)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
          ))}
        </div>
      )}
    </div>
  )
}

const PRELOAD = 2
const DRIFT = 0.25
/** Дольше этого (мс) воспроизведение не ждёт подгрузки файла. */
const WAIT_MAX = 10000
/** прежний кадр держится на экране, пока новый не готов, но не дольше этого */
const LINGER_MAX = 3000
/** как часто перепроверять готовность, пока держим прежний кадр */
const LINGER_TICK = 40
/** соседи готовятся, только когда курсор задержался на паузе (быстрая протяжка не должна открывать всё подряд) или игра пошла */
const SETTLE_MS = 200
/** как часто перепроверять, догрузилось ли предыдущее; на паузе дольше BUSY_MAX соседи не ждут */
const SETTLE_STEP = 60
const BUSY_MAX = 3000
/** простоявшее дольше этого (мс) видео браузер может усыпить (замер: после 20 с старт запаздывает на 0,15–0,4 с) */
const IDLE_MS = 8000
/** кружок загрузки появляется, только если ждём дольше (часы встают сразу) */
const SPIN_DELAY = 400
/** проект только открыли: дольше этого заготовку вместо первого кадра не держим */
const FIRST_MAX = 8000
/** видео не выдаёт кадров дольше этого времени при идущем воспроизведении — считаем, что декодер завис (после перемотки в длинный файл звук уже идёт, а картинка стоит) */
const STALL_MS = 1500
/** только что вышедшему на экран куску даётся столько мс: заранее открытый на миг сообщает «мало данных», пока разгоняется */
const SEAM_GRACE = 300
/**
 * За столько секунд до стыка следующий кусок уже запускается — скрытым и неслышным, чтобы к стыку идти ровно со шкалой.
 * Это замеренное время разгона play(): звучащему элементу ~0,1 с, немому ~0,04 с. Скорость и mute на стыке не меняются:
 * и то и другое само даёт заминку ~50 мс. Видео без звуковой дорожки заранее не запускается: его часы трогаются сразу,
 * а кадры от разгона ровнее не становятся
 */
const PREROLL_SOUND = 0.1
const PREROLL_SILENT = 0.04
/** неслышная, но не нулевая громкость: с нуля (как и из mute) браузер заново подключает звук и элемент встаёт на ~45 мс */
const VOL_FLOOR = 1e-5

type El = HTMLVideoElement | HTMLAudioElement

interface Rec {
  el: El
  src: string
  lastFrame: number
  /** когда кусок последний раз был нужен; 0 — открыт заранее и ещё не показывался */
  used: number
  /** когда элемент открывали, перематывали или он был на экране: по этому видно, не успел ли браузер его усыпить */
  touched: number
  /** с какого момента кусок на экране (0 — сейчас не на экране): сторож картинки считает тишину только с него */
  activeSince: number
  /** куда уже перемотали заранее (чтобы не перематывать на каждом проходе) */
  warmedAt?: number
  /** leftAt — когда кусок перестал быть нужен (кадр ещё держим), readySeen — на прошлой проверке новая картинка уже была готова */
  leftAt?: number
  readySeen?: boolean
}

export default function Player(p: Props): React.JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const views = useRef(new Map<string, WordLocator>())
  const pool = useRef(new Map<string, Rec>())
  const lingerTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** с какого момента стоит курсор (или идёт игра), пока есть неподготовленные соседи */
  const settle = useRef({ key: '', since: 0 })
  useEffect(
    () => () => {
      clearTimeout(lingerTimer.current)
      clearTimeout(settleTimer.current)
    },
    []
  )
  const [box, setBox] = useState({ w: 0, h: 0 })
  /** Ждём подгрузки: нужный кусок ещё перематывается или не набрал данных. Часы таймлайна на это время стоят. */
  const [waiting, setWaiting] = useState(false)
  const holdRef = useRef(false)
  /** когда начали ждать; дольше WAIT_MAX не ждём (файл не грузится — играем как раньше, без зависания) */
  const waitSince = useRef(0)
  const gaveUp = useRef(false)
  const [waitTick, setWaitTick] = useState(0)

  const cv = p.clipView ?? null
  const canvas = p.project.canvas ?? { w: 1920, h: 1080 }
  const aspect = canvas.w / canvas.h
  const frameW = Math.max(0, Math.min(box.w - 24, (box.h - 24) * aspect))
  const frameH = frameW / aspect

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setBox({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // свои настройки клипа в фокусе: фильтры на картинку, громкость и появление/исчезновение
  const clipFx = useMemo(() => clipEffects(cv?.look), [cv?.look])
  const clipMst = useMemo(() => clipMaster(cv?.look), [cv?.look])
  const fadeBlack = cv ? 1 - clipFade(clipMst, cv.start, cv.end, p.time) : 0

  // --- синхронизация элементов с часами ---
  const trackOrder = useMemo(() => new Map(p.project.tracks.map((t, i) => [t.id, i])), [p.project.tracks])
  const muted = useMemo(() => new Set(p.project.tracks.filter((t) => t.muted).map((t) => t.id)), [p.project.tracks])
  const hidden = useMemo(() => new Set(p.project.tracks.filter((t) => t.hidden).map((t) => t.id)), [p.project.tracks])

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const t = p.time
    // зацикленный кусок играется по кругам, как обычные куски со стыками; кадр, эффекты и громкость — от самого куска
    const { project: play, origin } = playbackItems(p.project, t)
    const wholeOf = (i: Item): Item => origin.get(i.id) ?? i
    // куски субтитров — не медиа: для них элементов не заводим
    const isPic = (i: Item): boolean => i.kind === 'media' || i.kind === 'freeze'
    const active = activeAt(play, t).filter(isPic)
    const activeIds = new Set(active.map((i) => i.id))
    const upcoming = p.playing ? play.items.filter((i) => isPic(i) && !activeIds.has(i.id) && i.start > t && i.start - t < PRELOAD) : []
    const wanted = new Map<string, Item>([...active, ...upcoming].map((i) => [i.id, i]))

    const srcOf = (it: Item): string | null => {
      const m = mediaOf(p.project, it.mediaId)
      if (!m) return null
      if (p.missing.has(m.path)) return ''
      const path = p.previews[m.id] ?? (m.needsPreview ? '' : m.path)
      return path ? window.api.mediaUrl(path) : ''
    }
    // картинка — только у кусков на видеодорожке; звук, отделённый от видео, играет через <audio>
    const isVideo = (it: Item): boolean => !!mediaOf(p.project, it.mediaId)?.hasVideo && itemTrackKind(p.project, it) === 'video'
    const open = (it: Item): Rec => {
      const el: El = isVideo(it) ? document.createElement('video') : document.createElement('audio')
      el.preload = 'auto'
      if (el instanceof HTMLVideoElement) {
        el.playsInline = true
        el.className = 'pl-video'
        el.style.visibility = 'hidden'
      }
      frame.appendChild(el)
      const rec: Rec = { el, src: '', lastFrame: performance.now(), used: 0, touched: performance.now(), activeSince: 0 }
      pool.current.set(it.id, rec)
      // отметка каждого показанного кадра: по ней сторож видит, что картинка встала
      if (el instanceof HTMLVideoElement && 'requestVideoFrameCallback' in el) {
        const tick = (): void => {
          rec.lastFrame = performance.now()
          el.requestVideoFrameCallback(tick)
        }
        el.requestVideoFrameCallback(tick)
      }
      return rec
    }
    const setSrc = (rec: Rec, src: string): void => {
      if (rec.src === src) return
      rec.src = src
      rec.warmedAt = undefined
      if (src) rec.el.src = src
      else rec.el.removeAttribute('src')
    }

    /** Громче 100% элемент сам не умеет: такой кусок подключается к усилению (для этого файл загружается с crossOrigin заново). */
    const boostIfLoud = (rec: Rec, whole: Item): void => {
      if (rec.el.crossOrigin !== null || whole.kind !== 'media' || gainPeak(whole.gain, whole.volume, whole.in, whole.out) * (clipMst?.volume ?? 1) <= 1) return
      rec.el.crossOrigin = 'anonymous'
      rec.src = ''
      wireBoost(rec.el)
    }

    // ждём ли подгрузки: хоть один играющий сейчас кусок не готов (перематывается или мало данных)
    let stall = false
    for (const it of wanted.values()) {
      const m = mediaOf(p.project, it.mediaId)
      if (!m) continue
      const src = srcOf(it) ?? ''
      const rec = pool.current.get(it.id) ?? open(it)
      const whole = wholeOf(it)
      const el = rec.el
      boostIfLoud(rec, whole)
      setSrc(rec, src)
      if (el instanceof HTMLVideoElement) {
        el.style.objectFit = 'contain'
        el.style.objectPosition = '50% 50%'
        // эффекты куска (блюр — в долях высоты кадра, как в экспорте)
        const allFx = clipFx.length > 0 ? [...whole.effects, ...clipFx] : whole.effects
        el.style.filter = cssFilter(allFx, frameH)
        // у размытого слоя край кадра иначе полупрозрачный и пропускает нижний слой (стоп-кадр): обрезаем по границе картинки, как в экспорте
        const blurred = blurActive(allFx, frameH)
        // кадр куска: кроп режет края вписанной картинки (clip-path в px элемента); положение, масштаб и прозрачность — по времени
        // куска (ключи и анимации, одна функция с экспортом), от центра кадра
        const fr = whole.frame
        const a = animAt(whole, itemDur(whole), Math.min(itemDur(whole), Math.max(0, t - whole.start)))
        const still = isDefaultFrame(fr) && !isAnimated(whole)
        if (still) {
          el.style.transform = ''
          el.style.opacity = ''
          el.style.maskImage = ''
          if (blurred) {
            const fit = fitSize(m.width ?? 0, m.height ?? 0, frameW, frameH)
            const mx = (frameW - fit.w) / 2
            const my = (frameH - fit.h) / 2
            el.style.clipPath = `inset(${my.toFixed(1)}px ${mx.toFixed(1)}px ${my.toFixed(1)}px ${mx.toFixed(1)}px)`
          } else el.style.clipPath = ''
        } else {
          const fit = fitSize(m.width ?? 0, m.height ?? 0, frameW, frameH)
          // кроп считается по экрану: при зеркале его стороны меняются местами (clip-path режет до отражения)
          const l = (frameW - fit.w) / 2 + (fit.w * (fr.flipH ? fr.cr : fr.cl)) / 100
          const r = (frameW - fit.w) / 2 + (fit.w * (fr.flipH ? fr.cl : fr.cr)) / 100
          const tp = (frameH - fit.h) / 2 + (fit.h * (fr.flipV ? fr.cb : fr.ct)) / 100
          const b = (frameH - fit.h) / 2 + (fit.h * (fr.flipV ? fr.ct : fr.cb)) / 100
          const crop = fr.cl || fr.cr || fr.ct || fr.cb || blurred ? `inset(${tp.toFixed(1)}px ${r.toFixed(1)}px ${b.toFixed(1)}px ${l.toFixed(1)}px)` : ''
          const sx = fr.flipH ? -a.scale : a.scale
          const sy = fr.flipV ? -a.scale : a.scale
          const shown = revealStyle(a, { x0: l, y0: tp, x1: frameW - r, y1: frameH - b }, { W: frameW, H: frameH, tx: (a.x / 100) * frameW, ty: (a.y / 100) * frameH, sx, sy, px: frameW / 2, py: frameH / 2 }, crop)
          el.style.clipPath = shown.clipPath
          el.style.maskImage = shown.maskImage
          el.style.transform = `translate(${a.x}%, ${a.y}%) scale(${fr.flipH ? -a.scale : a.scale}, ${fr.flipV ? -a.scale : a.scale})`
          el.style.opacity = a.opacity < 1 ? String(a.opacity) : ''
        }
      }
      const isActive = activeIds.has(it.id)
      // скорость куска; тон сохраняется (preservesPitch по умолчанию включён)
      if (el.playbackRate !== it.speed) el.playbackRate = it.speed
      el.muted = muted.has(it.trackId) || !it.audio
      // перед стыком готовый следующий кусок уже идёт: к стыку картинка и звук не тратят время на разгон play()
      const lead = it.start - t
      const preroll =
        p.playing && !holdRef.current && !isActive && it.kind === 'media' && m.hasAudio &&
        lead > 0 && lead <= (el.muted ? PREROLL_SILENT : PREROLL_SOUND) &&
        !el.seeking && el.readyState >= 2 && Math.abs(el.currentTime - it.in) < (PREROLL_SOUND + 0.05) * Math.max(1, it.speed)
      // громкость куска по его линии в этот момент × общая громкость предпросмотра
      const own = gainAt(whole.gain, whole.volume, sourceTime(whole, activeIds.has(it.id) ? t : it.start))
      const level = own * p.masterVolume * (clipMst?.volume ?? 1) * clipFade(clipMst, cv?.start ?? 0, cv?.end ?? 0, t)
      el.volume = preroll ? VOL_FLOOR : Math.min(1, Math.max(VOL_FLOOR, level))
      setBoost(el, Math.max(1, level))
      if (el instanceof HTMLVideoElement) {
        // скрытая дорожка картинки не даёт, а звук её куска продолжает играть
        el.style.visibility = isActive && !hidden.has(it.trackId) ? 'visible' : 'hidden'
        // ниже по списку дорожек — ниже по слоям
        el.style.zIndex = String(layerZ(trackOrder.get(it.trackId) ?? 0))
      }
      // стоп-кадр всегда показывает один кадр файла (секунда in) и никогда не играет
      const freeze = it.kind === 'freeze'
      const want = freeze ? it.in : isActive ? sourceTime(it, t) : it.in
      if (freeze) el.muted = true
      if (!src) continue
      rec.activeSince = isActive ? rec.activeSince || performance.now() : 0
      if (isActive) rec.touched = performance.now()
      else if (performance.now() - rec.touched > IDLE_MS && el.readyState >= 1 && !el.seeking) {
        // скоро стык, а кусок долго простоял наготове: перемотка на место будит его заранее, иначе «играть» запаздывает
        el.currentTime = want
        rec.touched = performance.now()
      }
      if (isActive && p.playing && !freeze) {
        // не готов — ждём: перематывать ещё раз, пока он перематывается, нельзя (каждая перемотка начинает загрузку заново)
        const starting = !holdRef.current && performance.now() - rec.activeSince < SEAM_GRACE
        // кусок идёт чуть впереди шкалы или кончается вместе с файлом: дальше данных нет — это не подгрузка
        const atEnd = el.ended || el.duration - el.currentTime < 0.1
        if (el.error || el.seeking || (!atEnd && el.readyState < (starting ? 2 : 3))) stall = true
        if (holdRef.current) {
          if (!el.paused) el.pause()
          if (!el.seeking && Math.abs(el.currentTime - want) > 0.05) el.currentTime = want
        } else {
          if (!el.seeking && Math.abs(el.currentTime - want) > DRIFT * Math.max(1, it.speed)) el.currentTime = want
          // доигравший файл play() запустил бы сначала
          if (el.paused && !el.ended) void el.play().catch(() => {})
        }
      } else if (preroll) {
        rec.touched = performance.now()
        if (el.paused) void el.play().catch(() => {})
      } else {
        if (!el.paused) el.pause()
        // на паузе курсор ходит по кадрам: допуск меньше кадра, иначе на 60 fps шаг не менял бы картинку. Кадр в файле начинается
        // чуть позже n/fps (время в нём округлено), поэтому ставим на 2 мс дальше: ровно на границе виден прошлый кадр
        const still = isActive && !freeze
        const at = still || freeze ? want + 0.002 : want
        if (Math.abs(el.currentTime - at) > (still ? Math.min(0.02, (0.4 * Math.min(1, it.speed)) / (p.project.fps || 30)) : freeze ? 0.01 : 0.2)) el.currentTime = at
      }
    }
    // кроме нужного сейчас держим соседей курсора и недавно показанные
    const now = performance.now()
    const near = neighbours(play, t).filter((n) => n.dist <= WARM_RANGE && !wanted.has(n.item.id) && !!srcOf(n.item))
    const slot = (it: Item): Slot => ({ id: it.id, video: isVideo(it) })
    const byId = new Map(play.items.filter(isPic).map((i) => [i.id, i]))
    const recent: Array<Slot & { used: number }> = []
    for (const [id, rec] of pool.current) {
      const it = byId.get(id)
      if (it && !wanted.has(id) && rec.used > 0 && rec.src && rec.src === srcOf(it)) recent.push({ ...slot(it), used: rec.used })
    }
    const keep = keepSlots([...wanted.values()].map(slot), near.map((n) => slot(n.item)), recent)

    // Лишние — убрать. Пока картинка кусков, которые сейчас на экране, не готова, прежний кадр остаётся: иначе на стыке
    // видна чёрная вспышка (старый элемент уже спрятан, а новый ещё не нарисовал первый кадр)
    const fresh = active.flatMap((i) => {
      const el = pool.current.get(i.id)?.el
      return el instanceof HTMLVideoElement && !hidden.has(i.trackId) ? [el] : []
    })
    const ready = fresh.every((el) => el.readyState >= 2 && !el.seeking)
    let lingering = false
    const held = new Set<string>()
    for (const [id, rec] of pool.current) {
      if (wanted.has(id)) {
        rec.used = now
        rec.warmedAt = undefined
        rec.leftAt = undefined
        rec.readySeen = false
        continue
      }
      const el = rec.el
      // держим на экране только то, что сейчас видно, и только если вместо него есть другая картинка (в пустом месте таймлайна — чёрное)
      const shown = el instanceof HTMLVideoElement && el.style.visibility === 'visible'
      const waitedEnough = rec.leftAt !== undefined && (now - rec.leftAt >= LINGER_MAX || (ready && rec.readySeen))
      if (shown && fresh.length > 0 && !waitedEnough) {
        // прежний кадр — поверх новой картинки той же дорожки, пока та не готова
        if (rec.leftAt === undefined) el.style.zIndex = String(Number(el.style.zIndex) + 1)
        rec.leftAt ??= now
        // убираем не в тот же миг, как новая стала готова, а на следующей проверке: кадр успевает нарисоваться
        rec.readySeen = ready
        el.pause()
        el.muted = true
        lingering = true
        held.add(id)
        continue
      }
      rec.leftAt = undefined
      rec.readySeen = false
      rec.activeSince = 0
      el.pause()
      el.muted = true
      if (el instanceof HTMLVideoElement) el.style.visibility = 'hidden'
      if (keep.has(id)) continue
      el.removeAttribute('src')
      el.load()
      dropBoost(el)
      el.remove()
      pool.current.delete(id)
    }
    clearTimeout(lingerTimer.current)
    if (lingering) lingerTimer.current = setTimeout(() => setWaitTick((n) => n + 1), LINGER_TICK)

    // Соседи: открываем и ставим на кадр у ближнего края, чтобы переход через стык был готов заранее. Строго по одному
    // и когда ничего не грузится: одновременные перемотки в длинном файле мешают друг другу и главной картинке.
    // На паузе — после того как курсор задержался (быстрая протяжка не должна открывать всё подряд)
    const pending = near.filter((n) => {
      const rec = pool.current.get(n.item.id)
      if (!keep.has(n.item.id) || held.has(n.item.id)) return false
      // предыдущий, который уже показывали, оставляем где стоял: туда обычно и возвращаются
      return !rec || (rec.warmedAt !== n.want && !(n.side === 'prev' && rec.used > 0))
    })
    const key = !pending.length ? '' : p.playing ? 'игра' : String(t)
    if (key !== settle.current.key) settle.current = { key, since: now }
    const waited = now - settle.current.since
    const loading = [...pool.current.values()].some((r) => !!r.src && !r.el.error && (r.el.seeking || r.el.readyState < 2))
    clearTimeout(settleTimer.current)
    if (pending.length) {
      const [n] = pending
      // на паузе дольше BUSY_MAX не ждём (вдруг какой-то файл так и не загрузится); в игре главная картинка важнее
      if (waited >= SETTLE_MS && (!loading || (!p.playing && waited >= BUSY_MAX))) {
        const rec = pool.current.get(n.item.id) ?? open(n.item)
        boostIfLoud(rec, wholeOf(n.item))
        setSrc(rec, srcOf(n.item) ?? '')
        rec.el.muted = true
        if (Math.abs(rec.el.currentTime - n.want) > 0.02) {
          rec.el.currentTime = n.want
          rec.touched = now
        }
        rec.warmedAt = n.want
      }
      settleTimer.current = setTimeout(() => setWaitTick((k) => k + 1), Math.max(SETTLE_STEP, SETTLE_MS - waited))
    }

    // решение об ожидании: останавливаем часы, пока нужное не готово; через WAIT_MAX сдаёмся
    if (!p.playing) gaveUp.current = false
    let hold = p.playing && stall && !gaveUp.current
    if (hold && !holdRef.current) waitSince.current = performance.now()
    if (hold && performance.now() - waitSince.current > WAIT_MAX) {
      gaveUp.current = true
      hold = false
    }
    if (hold !== holdRef.current) {
      holdRef.current = hold
      setWaiting(hold)
      p.onBuffering?.(hold)
    }
  }, [waiting, waitTick, p.time, p.playing, p.project, p.previews, p.missing, p.masterVolume, trackOrder, muted, hidden, frameH, clipFx, clipMst, cv?.start, cv?.end]) // eslint-disable-line react-hooks/exhaustive-deps

  // кружок — только если ждём заметно долго: короткая заминка им не мигает
  const [spin, setSpin] = useState(false)
  useEffect(() => {
    if (!waiting) return setSpin(false)
    const h = setTimeout(() => setSpin(true), SPIN_DELAY)
    return () => clearTimeout(h)
  }, [waiting])

  // проект только открыли: пока первый кадр не готов, вместо чёрного прямоугольника — заготовка
  const [fresh, setFresh] = useState(true)
  useEffect(() => {
    const since = performance.now()
    const h = setInterval(() => {
      const els = [...pool.current.values()].filter((r) => !!r.src && r.el instanceof HTMLVideoElement && !r.el.error)
      const waited = performance.now() - since
      // элементов ещё нет: плеер откроет их в ближайшие кадры, а если показывать нечего — и не откроет
      const ready = els.length > 0 ? els.some((r) => r.el.readyState >= 2 && !r.el.seeking) : waited > 200
      if (!ready && waited < FIRST_MAX) return
      clearInterval(h)
      setFresh(false)
    }, 40)
    return () => clearInterval(h)
  }, [])

  // пока ждём подгрузки, раз в 100 мс перепроверяем готовность (часы стоят, p.time не меняется)
  useEffect(() => {
    if (!waiting) return
    const h = setInterval(() => setWaitTick((n) => n + 1), 100)
    return () => clearInterval(h)
  }, [waiting])

  // Сторож зависшей картинки: идёт воспроизведение, видео не paused и не перематывается, а кадров нет дольше STALL_MS — ставим
  // декодер заново на текущую точку (повторная перемотка запускает его с ближайшего ключевого кадра)
  useEffect(() => {
    if (!p.playing) return
    const since = performance.now()
    for (const rec of pool.current.values()) rec.lastFrame = since
    const id = setInterval(() => {
      const now = performance.now()
      for (const rec of pool.current.values()) {
        const el = rec.el
        if (!(el instanceof HTMLVideoElement) || el.paused || el.seeking || el.readyState < 2 || el.style.visibility === 'hidden') continue
        // кусок, долго простоявший наготове, кадров не выдавал: отсчёт — с момента, как он вышел на экран
        if (now - Math.max(rec.lastFrame, since, rec.activeSince) > STALL_MS) {
          rec.lastFrame = now
          el.currentTime = el.currentTime
        }
      }
    }, 500)
    return () => clearInterval(id)
  }, [p.playing])

  // Ушли с проекта — освобождаем все элементы.
  useEffect(() => {
    const map = pool.current
    return () => {
      for (const rec of map.values()) {
        rec.el.pause()
        rec.el.removeAttribute('src')
        rec.el.load()
        dropBoost(rec.el)
        rec.el.remove()
      }
      map.clear()
    }
  }, [])

  // --- субтитры поверх кадра (тот же код, что в экспорте), по слою на дорожку ---
  // стиль клипа уже собран в проекте клипа (clipView): здесь он как у обычного проекта
  const style = useMemo(() => normalizeStyle(p.project.style ?? DEFAULT_STYLE), [p.project.style])
  const register = useMemo(
    () => (trackId: string, view: WordLocator | null) => {
      if (view) views.current.set(trackId, view)
      else views.current.delete(trackId)
    },
    []
  )

  // окошко правки встаёт под слово на кадре (или внизу кадра, если слово сейчас не нарисовано)
  const [pop, setPop] = useState<{ x: number; y: number } | null>(null)
  const editLayer = p.editWord ? p.layers.find((l) => l.trackId === p.editWord?.trackId) : undefined
  const editLayerIdx = editLayer && p.editWord ? editLayer.words.findIndex((w) => w.itemId === p.editWord?.itemId && w.idx === p.editWord?.idx) : -1
  useLayoutEffect(() => {
    if (!p.editWord || !stageRef.current) {
      setPop(null)
      return
    }
    const stage = stageRef.current.getBoundingClientRect()
    const r = editLayerIdx >= 0 ? views.current.get(p.editWord.trackId)?.wordRect(editLayerIdx) : null
    const next = r
      ? { x: Math.round(r.left + r.width / 2 - stage.left), y: Math.round(r.bottom - stage.top + 10) }
      : { x: Math.round(stage.width / 2), y: Math.round(stage.height * 0.78) }
    setPop((prev) => (prev && prev.x === next.x && prev.y === next.y ? prev : next))
  }, [p.editWord, editLayerIdx, p.time, frameW, frameH, p.fontTick])

  // рамка выделенного куска в предпросмотре: тянуть внутри — положение, за угол — масштаб (пропорционально)
  const selItem = p.frameItemId ? p.project.items.find((i) => i.id === p.frameItemId && p.time >= i.start && p.time < itemEnd(i)) : undefined
  const selMedia = selItem ? mediaOf(p.project, selItem.mediaId) : undefined
  // рамка идёт за картинкой: положение и масштаб — с учётом ключей и анимаций в этот момент
  const selAnim = selItem ? animAt(selItem, itemDur(selItem), Math.min(itemDur(selItem), Math.max(0, p.time - selItem.start))) : null
  const selFrame: Frame | null = selItem && selAnim ? { ...selItem.frame, x: selAnim.x, y: selAnim.y, scale: selAnim.scale * 100 } : null
  const selBox = (() => {
    if (!selItem || !selMedia || !selFrame || frameW <= 0) return null
    const r = frameRect(selFrame, selMedia.width ?? 0, selMedia.height ?? 0, frameW, frameH)
    const fr = selItem.frame
    return { x: r.x + (r.w * fr.cl) / 100, y: r.y + (r.h * fr.ct) / 100, w: r.w * (1 - (fr.cl + fr.cr) / 100), h: r.h * (1 - (fr.ct + fr.cb) / 100) }
  })()
  const dragRef = useRef<{ mode: string; x: number; y: number; frame: Frame; cx: number; cy: number; r0: number } | null>(null)
  const startFrameDrag = (e: React.PointerEvent, mode: string): void => {
    if (!selItem || e.button !== 0 || !stageRef.current) return
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    const fr0 = frameRef.current?.getBoundingClientRect()
    if (!fr0) return
    const rect = frameRect(selFrame ?? selItem.frame, selMedia?.width ?? 0, selMedia?.height ?? 0, frameW, frameH)
    const cx = fr0.left + rect.x + rect.w / 2
    const cy = fr0.top + rect.y + rect.h / 2
    // правка идёт от значения по ключам (без готовых анимаций): так ключ получает ровно то, что потянули
    const rel = Math.min(itemDur(selItem), Math.max(0, p.time - selItem.start))
    const start: Frame = { ...selItem.frame, x: propAt(selItem, 'x', rel), y: propAt(selItem, 'y', rel), scale: propAt(selItem, 'scale', rel) }
    dragRef.current = { mode, x: e.clientX, y: e.clientY, frame: start, cx, cy, r0: Math.max(8, Math.hypot(e.clientX - cx, e.clientY - cy)) }
  }
  const onFramePointerMove = (e: React.PointerEvent): void => {
    const d = dragRef.current
    if (!d || !p.frameItemId || !p.onFrameDrag) return
    if (d.mode === 'move') p.onFrameDrag(p.frameItemId, { x: d.frame.x + ((e.clientX - d.x) / frameW) * 100, y: d.frame.y + ((e.clientY - d.y) / frameH) * 100 })
    else p.onFrameDrag(p.frameItemId, { scale: d.frame.scale * (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) / d.r0) })
  }

  // вид «Кадр»: видео целиком и рамка кадра клипа поверх (только в мини-таймлайне клипа и пока выбран кусок видео)
  const tools = p.clipTools ?? null
  const worldItem = tools && tools.mode === 'frame' && selItem && selMedia?.hasVideo && selMedia.width && selMedia.height ? selItem : null
  const worldFrame = (() => {
    if (!worldItem) return null
    const rel = Math.min(itemDur(worldItem), Math.max(0, p.time - worldItem.start))
    return { x: propAt(worldItem, 'x', rel), y: propAt(worldItem, 'y', rel), scale: propAt(worldItem, 'scale', rel) }
  })()
  const empty = p.project.items.length === 0
  const nothingNow = !empty && !p.project.items.some((i) => p.time >= i.start && p.time < itemEnd(i))

  return (
    <div className="pl-stage" ref={stageRef}>
      <div
        className="pl-frame"
        ref={frameRef}
        style={{ width: frameW, height: frameH, visibility: worldItem ? 'hidden' : undefined }}
        onPointerMove={onFramePointerMove}
        onPointerUp={() => {
          dragRef.current = null
        }}
        onPointerCancel={() => {
          dragRef.current = null
        }}
      >
        {/* фильтр плотного края для блюра: поднимает прозрачность после размытия (цвета не трогает) */}
        <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true" focusable="false">
          <filter id={BLUR_EDGE_FILTER_ID} colorInterpolationFilters="sRGB">
            <feComponentTransfer>
              <feFuncA type="linear" slope="6" />
            </feComponentTransfer>
          </filter>
        </svg>
        {activeAt(p.project, p.time)
          .filter((i) => i.kind === 'text' && !hidden.has(i.trackId))
          .map((i) => {
            const rel = Math.min(itemDur(i), Math.max(0, p.time - i.start))
            return (
              <PlateView
                key={i.id}
                item={i}
                z={layerZ(trackOrder.get(i.trackId) ?? 0)}
                W={frameW}
                H={frameH}
                selected={p.plateItemId === i.id}
                anim={animAt(i, itemDur(i), rel)}
                startAt={{ px: i.plate?.x ?? 50, py: i.plate?.y ?? 50, x: propAt(i, 'x', rel), y: propAt(i, 'y', rel) }}
                onMove={p.onPlateMove ? (dx, dy, start) => p.onPlateMove?.(i.id, dx, dy, start) : undefined}
              />
            )
          })}
        {activeAt(p.project, p.time)
          .filter((i) => i.kind === 'shape' && !hidden.has(i.trackId))
          .map((i) => {
            const rel = Math.min(itemDur(i), Math.max(0, p.time - i.start))
            return (
              <ShapeView
                key={i.id}
                item={i}
                z={layerZ(trackOrder.get(i.trackId) ?? 0)}
                W={frameW}
                H={frameH}
                selected={p.shapeItemId === i.id}
                anim={animAt(i, itemDur(i), rel)}
                startAt={{ px: i.shape?.x ?? 50, py: i.shape?.y ?? 50, x: propAt(i, 'x', rel), y: propAt(i, 'y', rel) }}
                onMove={p.onShapeMove ? (dx, dy, start) => p.onShapeMove?.(i.id, dx, dy, start) : undefined}
                onEdit={p.onShapeEdit ? (edit) => p.onShapeEdit?.(i.id, edit) : undefined}
              />
            )
          })}
        {selBox && p.onFrameDrag && (
          <div
            className="pl-sel"
            style={{ left: selBox.x, top: selBox.y, width: selBox.w, height: selBox.h }}
            onPointerDown={(e) => startFrameDrag(e, 'move')}
          >
            {(['nw', 'ne', 'sw', 'se'] as const).map((c) => (
              <span key={c} className={`pl-handle ${c}`} onPointerDown={(e) => startFrameDrag(e, c)} />
            ))}
          </div>
        )}
        {p.layers.map((l) => (
          <AssLayer
            key={l.trackId}
            layer={l}
            style={style}
            time={p.time}
            z={layerZ(trackOrder.get(l.trackId) ?? 0)}
            fontTick={p.fontTick}
            W={canvas.w}
            H={canvas.h}
            fps={p.project.fps}
            register={register}
            onClick={p.onWordClick}
          />
        ))}
        {fadeBlack > 0 && <div className="pl-fade" style={{ opacity: fadeBlack }} />}
        {fresh && (
          <div className="pl-opening">
            <OpenBar label="Загружаю кадр" value={0.95} />
          </div>
        )}
        {waiting && spin && <div className="pl-wait" role="status" aria-label="Загрузка" />}
        {p.safeZone && canvas.h > canvas.w && (
          <div className="pl-safe" style={{ left: `${SAFE_ZONE.left}%`, right: `${SAFE_ZONE.right}%`, top: `${SAFE_ZONE.top}%`, bottom: `${SAFE_ZONE.bottom}%` }} aria-hidden="true" />
        )}
      </div>
      {worldItem && worldFrame && selMedia && (
        <FrameWorld
          w={box.w}
          h={box.h}
          canvas={canvas}
          media={{ w: selMedia.width ?? 16, h: selMedia.height ?? 9 }}
          frame={worldFrame}
          getEl={() => {
            const el = pool.current.get(playbackIdAt(worldItem, p.time))?.el
            return el instanceof HTMLVideoElement ? el : undefined
          }}
          onChange={(patch) => p.onFrameDrag?.(worldItem.id, patch)}
        />
      )}
      {tools && (
        <div className="pl-tools" onPointerDown={(e) => e.stopPropagation()}>
          <div className="seg" role="radiogroup" aria-label="Что показывать в плеере">
            <button role="radio" aria-checked={tools.mode === 'frame'} className={tools.mode === 'frame' ? 'on' : ''} onClick={() => tools.onMode('frame')} title="Всё видео и рамка кадра поверх: рамку можно двигать и тянуть">
              Кадр
            </button>
            <button role="radio" aria-checked={tools.mode === 'result'} className={tools.mode === 'result' ? 'on' : ''} onClick={() => tools.onMode('result')} title="Ровно то, что попадёт в ролик">
              Итог
            </button>
          </div>
          <button className="btn small" onClick={tools.onFit} disabled={!selItem || !selMedia?.hasVideo} title="Всё видео помещается в кадр целиком">
            Вписать целиком
          </button>
          <button className="btn small" onClick={tools.onFill} disabled={!selItem || !selMedia?.hasVideo} title="Видео заполняет кадр без полос">
            Заполнить кадр
          </button>
          <button className={`btn small${tools.bg ? ' on' : ''}`} onClick={tools.onBg} aria-pressed={tools.bg} title="Фон за видео: чёрный или размытая копия">
            Фон: {tools.bg ? 'размытие' : 'чёрный'}
          </button>
          {tools.mode === 'frame' && !worldItem && <span className="dim">Выбери кусок видео на таймлайне, чтобы двигать рамку</span>}
        </div>
      )}
      {nothingNow && <p className="pl-empty dim">Здесь на таймлайне пусто</p>}
      {p.editWord && pop && (
        <EditPop key={`${p.editWord.itemId}-${p.editWord.idx}`} text={p.editWord.text} x={pop.x} y={pop.y} stageW={box.w} onCommit={p.onEditCommit} onCancel={p.onEditCancel} />
      )}
    </div>
  )
}

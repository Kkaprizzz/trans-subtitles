/**
 * «Раскрытие» и «Закрытие»: картинка открывается из своего центра (в конце — схлопывается в него), край чёткий.
 * Окно меряется долями видимой части куска (то, что попало в кадр после кропа, положения и масштаба): увеличенное видео
 * с краями за кадром раскрывается ровно за заданную длительность. Здесь геометрия, общая для предпросмотра и экспорта.
 */

/** Открытая доля: w и h — по ширине и высоте, r — радиус круга (доля половины диагонали). 1 — не ограничивает. */
export interface Win {
  w: number
  h: number
  r: number
  /** скругление углов прямоугольного окна: доля половины его меньшей стороны (0 — острые) */
  k: number
}

export interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Преобразование картинки на экране: screen = pivot + shift + (local − pivot) × scale, по каждой оси. */
export interface Place {
  /** размер кадра */
  W: number
  H: number
  /** сдвиг */
  tx: number
  ty: number
  /** масштаб (отрицательный — зеркало) */
  sx: number
  sy: number
  /** точка, от которой считается масштаб */
  px: number
  py: number
}

/** Часть content (координаты картинки), которая попадает в кадр. Пустая — нулевой ширины или высоты. */
export function visibleBox(content: Box, at: Place): Box {
  const axis = (c0: number, c1: number, size: number, t: number, s: number, p: number): [number, number] => {
    const a = p + (0 - p - t) / s
    const b = p + (size - p - t) / s
    const lo = Math.max(c0, Math.min(a, b))
    return [lo, Math.max(lo, Math.min(c1, Math.max(a, b)))]
  }
  const [x0, x1] = axis(content.x0, content.x1, at.W, at.tx, at.sx, at.px)
  const [y0, y1] = axis(content.y0, content.y1, at.H, at.ty, at.sy, at.py)
  return { x0, y0, x1, y1 }
}

export interface RevealClip {
  /** прямоугольник, внутри которого картинка видна; null — не видно ничего */
  rect: Box | null
  /** радиус скругления углов прямоугольника (в тех же координатах) */
  round: number
  /** круг (в тех же координатах), если раскрытие круглое */
  circle: { x: number; y: number; r: number } | null
}

/** Что оставить видимым при открытой доле win: content — вся картинка, vis — её видимая часть. */
export function revealClip(content: Box, vis: Box, win: Win): RevealClip {
  if (win.w <= 0 || win.h <= 0 || win.r <= 0) return { rect: null, round: 0, circle: null }
  const cx = (vis.x0 + vis.x1) / 2
  const cy = (vis.y0 + vis.y1) / 2
  const vw = vis.x1 - vis.x0
  const vh = vis.y1 - vis.y0
  // скруглённые углы должны быть на виду: тогда и неподвижная сторона окна встаёт по видимой части (за ней всё равно кадра нет)
  const trimW = win.w < 1 || win.k > 0
  const trimH = win.h < 1 || win.k > 0
  const rect = {
    x0: trimW ? cx - (win.w * vw) / 2 : content.x0,
    x1: trimW ? cx + (win.w * vw) / 2 : content.x1,
    y0: trimH ? cy - (win.h * vh) / 2 : content.y0,
    y1: trimH ? cy + (win.h * vh) / 2 : content.y1
  }
  const round = (win.k * Math.min(win.w * vw, win.h * vh)) / 2
  return { rect, round, circle: win.r < 1 ? { x: cx, y: cy, r: (win.r * Math.hypot(vw, vh)) / 2 } : null }
}

// --- то же выражениями ffmpeg: маска альфы картинки ---

/** Открытая доля выражениями от времени таймлайна (T); null — эта сторона не ограничена. */
export interface WinExpr {
  w: string | null
  h: string | null
  r: string | null
  /** скругление углов прямоугольного окна (как Win.k); null — углы острые */
  k: string | null
  /** когда маска что-то закрывает: выражение для enable (t — время таймлайна) */
  when: string
}

export interface MaskPlace {
  /** вся картинка в координатах маски */
  content: Box
  W: number
  H: number
  /** сдвиг, пиксели кадра, и масштаб — выражения от T */
  tx: string
  ty: string
  s: string
  px: number
  py: number
}

const n = (x: number): string => {
  const s = (Math.round(x * 1000) / 1000).toString()
  return x < 0 ? `(${s})` : s
}

/** Во сколько раз уменьшена карта расстояний (круг, скруглённое окно) и сколько уровней серого в ней приходится на пиксель кадра. */
const MAP_SHRINK = 4
const MAP_LEVELS = 16

/**
 * Цепочки ffmpeg, дающие серую маску размера w×h с меткой [out]: белое — видно. Прямоугольное окно с острыми углами считается
 * полосками толщиной в два пикселя (вдоль ширины и вдоль высоты) и растягивается — это почти бесплатно. Круг и скруглённое
 * окно по всей площади считать дорого, поэтому считается уменьшенная карта расстояний до края (она растягивается без потери
 * формы), а край потом снова делается чётким. geq работает, только пока что-то закрыто: в остальное время проходит белый кадр.
 * len — длина куска, start — его начало на таймлайне (метки времени маски — времени таймлайна, на сетке кадров проекта).
 */
export function maskChains(win: WinExpr, at: MaskPlace, w: number, h: number, fps: number, start: number, len: number, tag: string, out: string): string[] {
  // видимая часть по оси: где кадр пересекает картинку (масштаб здесь всегда положительный — зеркало уже в самой картинке)
  const lo = (c0: number, t: string, p: number): string => `max(${n(c0)},${n(p)}+(0-${n(p)}-(${t}))/(${at.s}))`
  const hi = (c1: number, size: number, t: string, p: number): string => `min(${n(c1)},${n(p)}+(${n(size)}-${n(p)}-(${t}))/(${at.s}))`
  const x0 = lo(at.content.x0, at.tx, at.px)
  const x1 = hi(at.content.x1, at.W, at.tx, at.px)
  const y0 = lo(at.content.y0, at.ty, at.py)
  const y1 = hi(at.content.y1, at.H, at.ty, at.py)
  const source = (sw: number, sh: number, lum: string, after: string, label: string): string =>
    `color=c=white:s=${sw}x${sh}:r=${fps}:d=${(len + 0.5).toFixed(3)},format=gray,setpts=PTS+${Math.round(start * fps)},geq=lum='${lum}':enable='${win.when}'${after}[${label}]`
  // полоска вдоль одной оси: пиксель на краю окна закрашивается частично — край чёткий, но без лесенки
  const strip = (v: 'X' | 'Y', a: string, b: string, frac: string, sw: number, sh: number, label: string): string =>
    source(sw, sh, `st(0,${a});st(1,max(ld(0),${b}));st(2,(${frac})*(ld(1)-ld(0))/2);255*clip(ld(2)-abs(${v}+0.5-(ld(0)+ld(1))/2)+0.5,0,1)*gt(ld(2),0.01)`, `,scale=${w}:${h}:flags=neighbor`, label)
  // уменьшенная карта расстояний: dist считает расстояние до края внутрь (в регистр ld(d)), px и py — точка в координатах маски
  const sw = Math.max(2, Math.ceil(w / MAP_SHRINK))
  const sh = Math.max(2, Math.ceil(h / MAP_SHRINK))
  const range = 127 / MAP_LEVELS
  const px = `(X+0.5)*${n(w / sw)}`
  const py = `(Y+0.5)*${n(h / sh)}`
  const visible = `st(0,${x0});st(1,max(ld(0),${x1}));st(2,${y0});st(3,max(ld(2),${y1}));`
  const map = (dist: string, d: number, open: string, label: string): string =>
    source(sw, sh, `${visible}${dist}(128+${MAP_LEVELS}*clip(ld(${d}),-${range},${range}))*gt(${open},0.001)`, `,scale=${w}:${h}:flags=bilinear,lut=y='clip((val-128)*${n(255 / MAP_LEVELS)}+127.5,0,255)'`, label)
  const parts: Array<(label: string) => string> = []
  if (win.k !== null && (win.w !== null || win.h !== null)) {
    // скруглённое окно: ld(4) и ld(5) — половины ширины и высоты, ld(6) — радиус угла, ld(7) и ld(8) — выход за прямые части
    const dist = `st(4,(${win.w ?? '1'})*(ld(1)-ld(0))/2);st(5,(${win.h ?? '1'})*(ld(3)-ld(2))/2);st(6,(${win.k})*min(ld(4),ld(5)));` +
      `st(7,abs(${px}-(ld(0)+ld(1))/2)-ld(4)+ld(6));st(8,abs(${py}-(ld(2)+ld(3))/2)-ld(5)+ld(6));` +
      `st(9,ld(6)-hypot(max(ld(7),0),max(ld(8),0))-min(max(ld(7),ld(8)),0));`
    parts.push((label) => map(dist, 9, 'min(ld(4),ld(5))', label))
  } else {
    if (win.w !== null) {
      const f = win.w
      parts.push((label) => strip('X', x0, x1, f, w, 2, label))
    }
    if (win.h !== null) {
      const f = win.h
      parts.push((label) => strip('Y', y0, y1, f, 2, h, label))
    }
  }
  if (win.r !== null) {
    const dist = `st(4,${win.r});st(5,ld(4)*hypot(ld(1)-ld(0),ld(3)-ld(2))/2-hypot(${px}-(ld(0)+ld(1))/2,${py}-(ld(2)+ld(3))/2));`
    parts.push((label) => map(dist, 5, 'ld(4)', label))
  }
  if (parts.length === 1) return [parts[0](out)]
  // несколько окон сразу (раскрытие и закрытие разной формы) — маски перемножаются
  const graph = parts.map((make, i) => make(`r${i}${tag}`))
  let last = `r0${tag}`
  for (let i = 1; i < parts.length; i++) {
    const next = i === parts.length - 1 ? out : `m${i}${tag}`
    graph.push(`[${last}][r${i}${tag}]blend=all_mode=multiply[${next}]`)
    last = next
  }
  return graph
}

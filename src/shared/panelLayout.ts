// Раскладка редактора: три места сверху (левое, центр, правое), панели меняются местами,
// таймлайн внизу и не обязан закрывать боковые колонки. Чистые функции, без DOM.

export type PanelId = 'media' | 'player' | 'insp'
export type PanelOrder = [PanelId, PanelId, PanelId]

export interface PanelLayout {
  /** ширина левого места */
  mw: number
  /** ширина правого места */
  iw: number
  /** высота таймлайна */
  th: number
  /** кто стоит слева, в центре, справа */
  order: PanelOrder
  /** таймлайн под левым местом */
  cl: boolean
  /** таймлайн под правым местом */
  cr: boolean
}

export const PANEL_IDS: readonly PanelId[] = ['media', 'player', 'insp']
export const PANEL_NAMES: Record<PanelId, string> = { media: 'Медиа', player: 'Плеер', insp: 'Инспектор' }
export const PANEL_DEFAULT: PanelLayout = { mw: 280, iw: 340, th: 300, order: ['media', 'player', 'insp'], cl: true, cr: true }

/** Сколько пикселей от края окна надо протянуть край таймлайна, чтобы он закрыл или открыл боковое место. */
export const EDGE_REACH = 140
const GAP = 4

const isOrder = (v: unknown): v is PanelOrder => Array.isArray(v) && v.length === 3 && PANEL_IDS.every((id) => v.includes(id))

/** Сохранённое → полная раскладка: чего не хватает, берётся из умолчаний (старые записи без order/cl/cr тоже читаются). */
export function normalizeLayout(raw: unknown): PanelLayout {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof PanelLayout, unknown>>
  const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
  return {
    mw: num(r.mw, PANEL_DEFAULT.mw),
    iw: num(r.iw, PANEL_DEFAULT.iw),
    th: num(r.th, PANEL_DEFAULT.th),
    order: isOrder(r.order) ? [r.order[0], r.order[1], r.order[2]] : [...PANEL_DEFAULT.order],
    cl: typeof r.cl === 'boolean' ? r.cl : true,
    cr: typeof r.cr === 'boolean' ? r.cr : true
  }
}

/** Пределы: центру всегда остаётся не меньше 420px в ширину, таймлайну и верху — не меньше 150 и 200px в высоту. */
export function clampLayout(l: PanelLayout, W: number, H: number): PanelLayout {
  // у плеера на боковом месте потолок снят: его можно тянуть широко
  const capL = l.order[0] === 'player' ? Infinity : 560
  const capR = l.order[2] === 'player' ? Infinity : 600
  const mw = Math.min(Math.max(280, l.mw), Math.max(280, Math.min(capL, W - 420 - Math.max(280, l.iw))))
  const iw = Math.min(Math.max(280, l.iw), Math.max(280, Math.min(capR, W - 420 - mw)))
  const th = Math.min(Math.max(150, l.th), Math.max(150, H - 44 - 200))
  return { ...l, mw: Math.round(mw), iw: Math.round(iw), th: Math.round(th) }
}

/** Поменять два места местами. */
export function swapPanels(order: PanelOrder, a: PanelId, b: PanelId): PanelOrder {
  if (a === b) return order
  return order.map((id) => (id === a ? b : id === b ? a : id)) as PanelOrder
}

/** Край таймлайна у левого или правого края окна: должен ли он закрывать боковое место (x — позиция курсора). */
export function edgeCovers(side: 'l' | 'r', x: number, W: number): boolean {
  return side === 'l' ? x < GAP + EDGE_REACH : x > W - GAP - EDGE_REACH
}

/**
 * Сетка: колонки лево | щель | центр | щель | право, строки верх | щель | таймлайн.
 * Значения для `grid-area` (строка начала / колонка начала / строка конца / колонка конца).
 */
export function gridAreas(l: PanelLayout): Record<string, string> {
  const slotArea = (slot: number): string => {
    if (slot === 1) return '1 / 3 / 2 / 4'
    if (slot === 0) return `1 / 1 / ${l.cl ? 2 : 4} / 2`
    return `1 / 5 / ${l.cr ? 2 : 4} / 6`
  }
  const c0 = l.cl ? 1 : 3
  const c1 = l.cr ? 6 : 4
  const out: Record<string, string> = {
    sv1: `1 / 2 / ${l.cl ? 2 : 3} / 3`,
    sv1b: '3 / 2 / 4 / 3',
    sv2: `1 / 4 / ${l.cr ? 2 : 3} / 5`,
    sv2b: '3 / 4 / 4 / 5',
    sh: `2 / ${c0} / 3 / ${c1}`,
    tl: `3 / ${c0} / 4 / ${c1}`
  }
  l.order.forEach((id, slot) => {
    out[id] = slotArea(slot)
  })
  return out
}

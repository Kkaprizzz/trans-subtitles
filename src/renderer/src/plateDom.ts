/**
 * Рисование текстовой плашки: один код и для предпросмотра, и для экспорта (страница рендера), поэтому надпись выглядит
 * одинаково. Размер шрифта — доля высоты кадра H, положение и ширина — доли кадра; сам блок центрируется на (x, y).
 */
import { fontById } from '../../shared/fonts'
import type { Plate } from '../../shared/plate'

/** Применяет параметры надписи к элементу, лежащему внутри контейнера размером W×H (position: relative/absolute). */
export function fillPlate(el: HTMLElement, plate: Plate, W: number, H: number, flip?: { h: boolean; v: boolean }): void {
  void W
  const fs = (plate.size / 100) * H
  const s = el.style
  s.position = 'absolute'
  s.left = `${plate.x}%`
  s.top = `${plate.y}%`
  s.width = `${plate.width}%`
  // зеркало — вокруг центра блока, надпись остаётся на месте, буквы отражены
  s.transform = flip && (flip.h || flip.v) ? `translate(-50%, -50%) scale(${flip.h ? -1 : 1}, ${flip.v ? -1 : 1})` : 'translate(-50%, -50%)'
  s.fontFamily = fontById(plate.font).family
  s.fontWeight = String(plate.weight)
  s.fontSize = `${fs.toFixed(2)}px`
  s.lineHeight = '1.15'
  s.color = plate.color
  s.textAlign = plate.align
  s.whiteSpace = 'pre-wrap'
  s.overflowWrap = 'anywhere'
  s.pointerEvents = 'none'
  s.setProperty('paint-order', 'stroke fill')
  s.setProperty('-webkit-text-stroke', plate.strokeOn ? `${((plate.stroke / 100) * fs).toFixed(2)}px ${plate.strokeColor}` : '0')
  s.textShadow = plate.shadowOn ? `0 0.05em 0.16em ${plate.shadowColor}d9` : 'none'
  el.textContent = plate.text
}

/**
 * Прямоугольник вокруг нарисованного текста (с обводкой и тенью) в пикселях кадра W×H: сам блок надписи шире букв, а
 * «Раскрытие» должно идти по тому, что видно. el — уже заполненный fillPlate; растянут ли он вместе с обёрткой, неважно.
 */
export function plateBox(el: HTMLElement, plate: Plate, W: number, H: number): { x0: number; y0: number; x1: number; y1: number } {
  const range = document.createRange()
  range.selectNodeContents(el)
  const own = el.getBoundingClientRect()
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
  const k = el.offsetWidth > 0 && own.width > 0 ? own.width / el.offsetWidth : 1
  const list = rects.length > 0 ? rects : [own]
  const cx = (own.left + own.right) / 2
  const cy = (own.top + own.bottom) / 2
  const fs = (plate.size / 100) * H
  const pad = Math.max(plate.strokeOn ? (plate.stroke / 200) * fs : 0, plate.shadowOn ? fs * 0.25 : 0)
  const px = (plate.x / 100) * W
  const py = (plate.y / 100) * H
  return {
    x0: px + (Math.min(...list.map((r) => r.left)) - cx) / k - pad,
    y0: py + (Math.min(...list.map((r) => r.top)) - cy) / k - pad,
    x1: px + (Math.max(...list.map((r) => r.right)) - cx) / k + pad,
    y1: py + (Math.max(...list.map((r) => r.bottom)) - cy) / k + pad
  }
}

/** Дожидается шрифта надписи, чтобы первый кадр не вышел запасным шрифтом. */
export async function loadPlateFont(plate: Plate): Promise<void> {
  const family = fontById(plate.font).family
  await document.fonts.load(`${plate.weight} 40px ${family}`, plate.text + 'АаЯя')
}

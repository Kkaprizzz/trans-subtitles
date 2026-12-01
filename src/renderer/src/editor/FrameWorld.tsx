/**
 * Вид «Кадр» мини-таймлайна клипа: видео показано целиком и неподвижно, поверх него рамка кадра клипа (например, 9:16 поверх 16:9).
 * Рамку двигают мышью, за углы тянут (масштаб); всё за рамкой затемнено. Рамка — это положение и масштаб куска («Кадр» в инспекторе):
 * с ключами у куска правка ставит ключ на курсоре, как и в обычном превью.
 */
import { useEffect, useRef } from 'react'
import { fitSize, FRAME_LIMITS } from '../../../shared/frame'

interface Props {
  /** размер области под вид, px */
  w: number
  h: number
  /** кадр клипа в его единицах (холст) */
  canvas: { w: number; h: number }
  /** размер видеофайла */
  media: { w: number; h: number }
  /** положение и масштаб куска сейчас: x, y — % кадра, scale — % (100 — вписано) */
  frame: { x: number; y: number; scale: number }
  /** элемент видео, кадр которого показываем */
  getEl(): HTMLVideoElement | undefined
  onChange(patch: { x?: number; y?: number; scale?: number }): void
}

const MARGIN = 14

/** Рамка в долях картинки: центр (cx, cy) и размер (wf, hf). */
export function windowOf(canvas: { w: number; h: number }, media: { w: number; h: number }, f: { x: number; y: number; scale: number }): { cx: number; cy: number; wf: number; hf: number; pw: number; ph: number } {
  const fit = fitSize(media.w, media.h, canvas.w, canvas.h)
  const pw = (fit.w * f.scale) / 100
  const ph = (fit.h * f.scale) / 100
  return { cx: 0.5 - ((f.x / 100) * canvas.w) / pw, cy: 0.5 - ((f.y / 100) * canvas.h) / ph, wf: canvas.w / pw, hf: canvas.h / ph, pw, ph }
}

export default function FrameWorld(p: Props): React.JSX.Element {
  const cvs = useRef<HTMLCanvasElement>(null)
  const P = fitSize(p.media.w, p.media.h, Math.max(40, p.w - MARGIN * 2), Math.max(40, p.h - MARGIN * 2))
  const ox = (p.w - P.w) / 2
  const oy = (p.h - P.h) / 2
  const win = windowOf(p.canvas, p.media, p.frame)
  const rect = { left: (win.cx - win.wf / 2) * P.w, top: (win.cy - win.hf / 2) * P.h, w: win.wf * P.w, h: win.hf * P.h }

  // кадр видео рисуем в холст картинки: сам элемент лежит в скрытом кадре плеера
  const getEl = useRef(p.getEl)
  getEl.current = p.getEl
  useEffect(() => {
    let raf = 0
    const loop = (): void => {
      const c = cvs.current
      const el = getEl.current()
      if (c && el && el.readyState >= 2 && el.videoWidth > 0) {
        const tw = Math.min(1600, Math.max(2, Math.round(c.clientWidth * (window.devicePixelRatio || 1))))
        const th = Math.max(2, Math.round((tw * el.videoHeight) / el.videoWidth))
        if (c.width !== tw || c.height !== th) {
          c.width = tw
          c.height = th
        }
        c.getContext('2d')?.drawImage(el, 0, 0, tw, th)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])

  const drag = useRef<{ mode: 'move' | 'size'; x: number; y: number; f: { x: number; y: number; scale: number }; r0: number; cx: number; cy: number; win: ReturnType<typeof windowOf> } | null>(null)
  const start = (e: React.PointerEvent, mode: 'move' | 'size'): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    const host = (e.currentTarget as HTMLElement).closest('.pl-world')?.getBoundingClientRect()
    const centerX = (host?.left ?? 0) + ox + win.cx * P.w
    const centerY = (host?.top ?? 0) + oy + win.cy * P.h
    drag.current = { mode, x: e.clientX, y: e.clientY, f: { ...p.frame }, r0: Math.max(8, Math.hypot(e.clientX - centerX, e.clientY - centerY)), cx: centerX, cy: centerY, win }
  }
  const move = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    if (d.mode === 'move') {
      // рамка вправо — картинка в кадре влево: положение куска идёт в обратную сторону
      p.onChange({ x: d.f.x - (((e.clientX - d.x) / P.w) * d.win.pw * 100) / p.canvas.w, y: d.f.y - (((e.clientY - d.y) / P.h) * d.win.ph * 100) / p.canvas.h })
      return
    }
    // за угол: рамка больше — картинка в кадре мельче; центр рамки стоит на месте
    const S = Math.min(FRAME_LIMITS.scale[1], Math.max(FRAME_LIMITS.scale[0], d.f.scale / (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) / d.r0)))
    const fit = fitSize(p.media.w, p.media.h, p.canvas.w, p.canvas.h)
    const pw = (fit.w * S) / 100
    const ph = (fit.h * S) / 100
    p.onChange({ scale: S, x: (-(d.win.cx - 0.5) * pw * 100) / p.canvas.w, y: (-(d.win.cy - 0.5) * ph * 100) / p.canvas.h })
  }
  const end = (): void => {
    drag.current = null
  }

  return (
    <div className="pl-world">
      <div className="pl-world-pic" style={{ left: ox, top: oy, width: P.w, height: P.h }}>
        <canvas ref={cvs} className="pl-world-img" />
        <div className="pl-win" style={{ left: rect.left, top: rect.top, width: rect.w, height: rect.h }} onPointerDown={(e) => start(e, 'move')} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
          {(['nw', 'ne', 'sw', 'se'] as const).map((c) => (
            <span key={c} className={`pl-handle ${c}`} onPointerDown={(e) => start(e, 'size')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
          ))}
        </div>
      </div>
    </div>
  )
}

/** Значок «i»: полная подсказка появляется при наведении или фокусе. Выводится поверх всего окна (portal), поэтому её не обрезает окно с overflow. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const GAP = 6
const EDGE = 8

export default function InfoTip(p: { text: string; label?: string }): React.JSX.Element {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const tip = useRef<HTMLDivElement>(null)

  // по центру под значком; у края окна сдвигается, внизу не помещается — выходит наверх
  useLayoutEffect(() => {
    if (!open || !btn.current || !tip.current) {
      setPos(null)
      return
    }
    const b = btn.current.getBoundingClientRect()
    const t = tip.current.getBoundingClientRect()
    const x = Math.min(Math.max(EDGE, b.left + b.width / 2 - t.width / 2), window.innerWidth - t.width - EDGE)
    const below = b.bottom + GAP
    const y = below + t.height > window.innerHeight - EDGE ? b.top - GAP - t.height : below
    setPos({ x, y })
  }, [open, p.text])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <>
      <button
        ref={btn}
        type="button"
        className="info-btn"
        aria-label={p.label ?? 'Пояснение'}
        aria-describedby={open ? id : undefined}
        onPointerEnter={() => setOpen(true)}
        onPointerLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(e) => e.preventDefault()}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5.5" />
          <circle cx="12" cy="7.7" r="0.6" fill="currentColor" />
        </svg>
      </button>
      {open &&
        createPortal(
          <div ref={tip} id={id} role="tooltip" className="info-tip" data-ready={pos ? '' : undefined} style={{ left: pos?.x ?? 0, top: pos?.y ?? 0 }}>
            {p.text}
          </div>,
          document.body
        )}
    </>
  )
}

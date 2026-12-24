/** Мелкие части режима «Телефон»: иконки, поле числа, выбор эмодзи картинками Apple. */
import { useEffect, useRef, useState } from 'react'
import { clamp } from '../../../shared/num'
import { emojiCode } from '../../../shared/phone'
import { FILES } from './engine'

export const ICONS = {
  back: 'M14.5 6 8.5 12l6 6',
  in: 'M5 5h14v10H10l-4 4v-4H5z',
  out: 'M19 5H5v10h9l4 4v-4h1z',
  gift: 'M4 9h16v4H4zM5.500 13h13v7h-13zM12 9v11M12 9C9 9 7.500 7.700 7.500 6.300 7.500 5 9.200 4.300 10.300 5.300 11.300 6.200 12 9 12 9zM12 9c3 0 4.500-1.300 4.500-2.700 0-1.300-1.700-2-2.800-1C12.700 6.200 12 9 12 9z',
  nft: 'M12 3.500 19.500 8v8L12 20.500 4.500 16V8zM12 8.500 15.500 12 12 15.500 8.500 12z',
  stars: 'M12 4l2.400 5.100 5.600.7-4.100 3.800 1.100 5.500L12 16.400 7 19.100l1.100-5.500L4 9.800l5.600-.7z',
  premium: 'M4 9.500 7.500 5h9L20 9.500 12 19.500zM4 9.500h16M9 9.500l3 10 3-10',
  react: 'M12 19.500S4.500 15 4.500 9.700C4.500 7.200 6.400 5.500 8.500 5.500c1.500 0 2.800.8 3.500 2.100.7-1.300 2-2.100 3.500-2.100 2.100 0 4 1.700 4 4.200C19.500 15 12 19.500 12 19.500z',
  keyboard: 'M3.500 6.500h17v11h-17zM7 10h.01M10.300 10h.01M13.700 10h.01M17 10h.01M8 14h8',
  plus: 'M12 5v14M5 12h14',
  copy: 'M9 9h10.500v10.500H9zM15 9V4.500H4.500V15H9',
  trash: 'M5 7h14M10 7V4.500h4V7M7 7l.8 12.500h8.400L17 7',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  play: 'M8 5.500v13l10.500-6.500z',
  pause: 'M8.500 6v12M15.500 6v12',
  undo: 'M8.500 5 4.500 9l4 4M4.500 9H14a5 5 0 0 1 0 10H9',
  redo: 'M15.500 5l4 4-4 4M19.500 9H10a5 5 0 0 0 0 10h5',
  smile: 'M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17zM8.500 14c.8 1.300 2 2 3.500 2s2.700-.7 3.500-2M9 9.800h.01M15 9.800h.01',
  phone: 'M7.500 3.500h9A1.500 1.500 0 0 1 18 5v14a1.500 1.500 0 0 1-1.500 1.500h-9A1.500 1.500 0 0 1 6 19V5a1.500 1.500 0 0 1 1.500-1.500zM10.500 6h3'
} as const
export type IconName = keyof typeof ICONS

export function Icon({ name, size = 18 }: { name: IconName; size?: number }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={name === 'grip' ? 2 : 1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  )
}

/** Число с подписью: правится текстом, стрелками и протяжкой подписи, как поля инспектора монтажки. soft — где кончается ползунок (руками можно больше). */
export function Num(p: { label: string; value: number; min: number; max: number; soft?: number; step?: number; unit?: string; onChange(v: number): void }): React.JSX.Element {
  const step = p.step ?? 0.1
  const show = (v: number): string => String(Math.round(v * 100) / 100).replace('.', ',')
  const [text, setText] = useState<string | null>(null)
  const drag = useRef<{ x: number; v: number } | null>(null)
  const set = (v: number): void => p.onChange(Math.round(clamp(Math.round(v / step) * step, p.min, p.max) * 100) / 100)
  const commit = (): void => {
    const v = Number((text ?? '').replace(',', '.'))
    if (text !== null && text.trim() !== '' && Number.isFinite(v)) p.onChange(Math.round(clamp(v, p.min, p.max) * 100) / 100)
    setText(null)
  }
  const top = p.soft ?? p.max
  return (
    <div className={`fld nokf${p.soft === undefined ? '' : ' wide'}`}>
      <span
        className="fld-label"
        title="Потяни влево-вправо; Shift — медленнее"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, v: p.value }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d) set(d.v + (e.clientX - d.x) * ((top - p.min) / 300) * (e.shiftKey ? 0.2 : 1))
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {p.label}
      </span>
      {p.soft !== undefined && <input type="range" className="fld-range" min={p.min} max={p.soft} step={step} value={Math.min(p.soft, p.value)} aria-label={p.label} onChange={(e) => set(Number(e.target.value))} />}
      <span className="fld-num">
        <input
          type="text"
          inputMode="decimal"
          className="mono"
          aria-label={`${p.label}, число`}
          value={text ?? show(p.value)}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              setText(null)
              set(p.value + step * (e.key === 'ArrowUp' ? 1 : -1))
            }
          }}
        />
        {p.unit && <i>{p.unit}</i>}
      </span>
    </div>
  )
}

export function Seg<T extends string | number | boolean>(p: { value: T; items: Array<[T, string]>; onChange(v: T): void; label: string }): React.JSX.Element {
  return (
    <div className="seg" role="radiogroup" aria-label={p.label}>
      {p.items.map(([v, title]) => (
        <button key={String(v)} role="radio" aria-checked={p.value === v} className={p.value === v ? 'on' : ''} onClick={() => p.onChange(v)}>
          {title}
        </button>
      ))}
    </div>
  )
}

export const EmojiImg = ({ e, size = 22 }: { e: string; size?: number }): React.JSX.Element => <img src={`${FILES}emoji/${emojiCode(e)}.png`} alt={e} width={size} height={size} draggable={false} loading="lazy" />

/** Щелчок мимо или Esc закрывают всплывающее. */
export function useDismiss(open: boolean, close: () => void): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  return ref
}

const split = (s: string): string[] => s.split(' ')
/** Реакции, которые есть в Telegram, и ходовые эмодзи для текста. */
export const REACTIONS = split('❤️ 👍 🔥 🥰 👏 😁 🎉 🤩 🙏 👌 😍 💯 🤣 ⚡ 🏆 🍾 💋 😎 👀 🤝 🤗 😱 🤯 🤔 😢 😭 👎 💔 🤡 🗿 🦄 👾 🎄 🎅 🌚')
export const EMOJI = split('😀 😁 😂 🤣 😊 😍 🥰 😘 😎 🤩 🥳 😇 🤔 😏 😅 😉 😭 😢 😱 🤯 😡 🥺 🤗 🙃 👋 👍 👎 👌 🙏 👏 💪 🤝 ❤️ 💙 💛 💚 💜 🖤 💔 🔥 ✨ ⭐ 🌟 ⚡ 🎉 🎁 🧸 🌹 💐 🎂 🍾 🏆 💎 💍 🚀 👑 👀 💯 ✅ ❌ 💰 💸 🎮 🎄')

/** Кнопка со всплывающей сеткой эмодзи. */
export function EmojiPick(p: { list: string[]; onPick(e: string): void; children: React.ReactNode; title: string; className?: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useDismiss(open, () => setOpen(false))
  return (
    <div className="ph-pick" ref={ref}>
      <button className={p.className ?? 'btn icon small ghost'} onClick={() => setOpen(!open)} title={p.title} aria-label={p.title} aria-expanded={open}>
        {p.children}
      </button>
      {open && (
        <div className="ph-pop ph-emoji">
          {p.list.map((e) => (
            <button
              key={e}
              onClick={() => {
                p.onPick(e)
                setOpen(false)
              }}
              aria-label={e}
            >
              <EmojiImg e={e} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

import { memo, useEffect, useRef, useState } from 'react'
import type { Word } from '../../shared/types'
import { fmtTime } from './format'

interface RowProps {
  w: Word
  i: number
  active: boolean
  selected: boolean
  onPick(i: number): void
}

/** Строка перерисовывается только когда меняется её слово или подсветка. */
const Row = memo(function Row({ w, i, active, selected, onPick }: RowProps): React.JSX.Element {
  return (
    <button
      data-i={i}
      role="listitem"
      className={`word-row${active ? ' active' : ''}${selected ? ' selected' : ''}`}
      onClick={() => onPick(i)}
    >
      <span className="mono dim">{fmtTime(w.start)}</span>
      <span>{w.text}</span>
    </button>
  )
})

interface Props {
  words: Word[]
  /** слово, подсвеченное в подписи */
  shownIdx: number
  selected: number
  /** к какой строке прокручивать (последнее начавшееся слово) */
  scrollIdx: number
  emptyText: string
  /** стабильная ссылка: иначе memo бесполезен */
  onPick(i: number): void
}

/** Высота строки и запас строк за краем экрана: рисуется только видимая часть списка (на 85-минутной записи 15 тысяч слов). */
const ROW_H = 26
const OVERSCAN = 20
const PAD = 4

/**
 * Список слов отдельно от App: App перерисовывается на каждом кадре проигрывания, а список —
 * только при смене слова. Строки одной высоты, поэтому окно видимых строк считается по прокрутке.
 */
export default memo(function WordList(p: Props): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, h: 400 })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const read = (): void => setView({ top: el.scrollTop, h: el.clientHeight })
    read()
    el.addEventListener('scroll', read, { passive: true })
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', read)
      ro.disconnect()
    }
  }, [])

  // подсвеченное слово всегда в видимой части
  useEffect(() => {
    const el = ref.current
    if (!el || p.scrollIdx < 0) return
    const top = PAD + p.scrollIdx * ROW_H
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight
  }, [p.scrollIdx])

  const n = p.words.length
  const from = Math.max(0, Math.floor((view.top - PAD) / ROW_H) - OVERSCAN)
  const to = Math.min(n, Math.ceil((view.top + view.h) / ROW_H) + OVERSCAN)

  return (
    <div className="word-list" role="list" ref={ref}>
      {n === 0 && <p className="empty">{p.emptyText}</p>}
      <div style={{ height: from * ROW_H }} aria-hidden="true" />
      {p.words.slice(from, to).map((w, k) => (
        <Row key={w.id} w={w} i={from + k} active={from + k === p.shownIdx} selected={from + k === p.selected} onPick={p.onPick} />
      ))}
      <div style={{ height: Math.max(0, n - to) * ROW_H }} aria-hidden="true" />
    </div>
  )
})

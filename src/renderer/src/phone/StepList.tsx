/** Список этапов в виде переписки: собеседник слева, я справа, подарки карточкой по центру. Выбор — щелчком, порядок — перетаскиванием. Поля этапа — в инспекторе. Новый этап — через меню «+ Этап» внизу или «+» между этапами. */
import { Fragment, useEffect, useRef, useState } from 'react'
import { giftById, type PhoneScenario } from '../../../shared/phone'
import { giftArt, nftArt, premiumArt, starsArt } from './engine'
import GiftArt from './GiftArt'
import { choices, summary, type Choice } from './steps'
import { EmojiImg, Icon, useDismiss } from './ui'

interface Props {
  sc: PhoneScenario
  selected: string | null
  /** этап, который сейчас идёт в плеере */
  playing: string | null
  spans: Record<string, [number, number]>
  onSelect(id: string | null): void
  onChange(next: PhoneScenario): void
  onAddPast(): void
  /** новый этап на место at */
  onAdd(c: Choice, at: number): void
}

type Group = 'past' | 'steps'
/** с этого сдвига нажатие считается перетаскиванием */
const DRAG_PX = 5

/** Кнопка с меню «что это за этап». Пока не выбрали, в сценарии ничего не меняется. */
function AddStep(p: { sc: PhoneScenario; at: number; between?: boolean; onAdd: Props['onAdd'] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useDismiss(open, () => setOpen(false))
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) menu.current?.querySelector('button')?.focus()
  }, [open])
  const walk = (e: React.KeyboardEvent): void => {
    // стрелки и пробел здесь ходят по меню, а не по этапам и плееру
    e.stopPropagation()
    if (e.code !== 'ArrowDown' && e.code !== 'ArrowUp') return
    e.preventDefault()
    const all = [...menu.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    all[(i + (e.code === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
  }
  return (
    <div className={`ph-pick ${p.between ? 'ph-gap' : 'ph-new'}${open ? ' open' : ''}`} ref={ref} onPointerDown={(e) => e.stopPropagation()}>
      <button className={p.between ? '' : 'btn'} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} title={p.between ? 'Вставить этап сюда' : undefined} aria-label={p.between ? 'Вставить этап сюда' : undefined}>
        {p.between ? <Icon name="plus" size={14} /> : <><Icon name="plus" size={16} />Этап</>}
      </button>
      {open && (
        <div className="ph-pop ctx ph-kinds" role="menu" aria-label="Что это за этап" ref={menu} onKeyDown={walk} onKeyUp={(e) => e.stopPropagation()}>
          {choices(p.sc, p.at).map((group, i) => (
            <div key={i} role="group">
              {group.map((c) => (
                <button
                  key={c.label}
                  role="menuitem"
                  disabled={c.off !== undefined}
                  title={c.off}
                  onClick={() => {
                    setOpen(false)
                    p.onAdd(c, p.at)
                  }}
                >
                  <Icon name={c.icon} />
                  {c.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function StepList(p: Props): React.JSX.Element {
  const { sc } = p
  const box = useRef<HTMLDivElement>(null)
  /** перенос: что тащат, внутри какой группы и перед каким по счёту встанет */
  const [drag, setDrag] = useState<{ id: string; group: Group; to: number } | null>(null)
  const press = useRef<{ id: string; group: Group; y: number } | null>(null)

  // выбранный или идущий этап всегда на виду
  const shown = p.playing ?? p.selected
  useEffect(() => {
    if (shown) box.current?.querySelector(`[data-id="${shown}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [shown, sc.steps.length, sc.past.length])

  const overAt = (group: Group, y: number): number => {
    const rows = [...(box.current?.querySelectorAll<HTMLElement>(`[data-group="${group}"]`) ?? [])]
    const i = rows.findIndex((r) => {
      const b = r.getBoundingClientRect()
      return y < b.top + b.height / 2
    })
    return i < 0 ? rows.length : i
  }
  const move = <T extends { id: string }>(list: T[], d: { id: string; to: number }): T[] => {
    const from = list.findIndex((x) => x.id === d.id)
    const to = d.to > from ? d.to - 1 : d.to
    if (from < 0 || to === from) return list
    const next = list.filter((x) => x.id !== d.id)
    next.splice(to, 0, list[from])
    return next
  }
  const drop = (): void => {
    press.current = null
    if (!drag) return
    setDrag(null)
    if (drag.group === 'past') {
      const past = move(sc.past, drag)
      if (past !== sc.past) p.onChange({ ...sc, past })
    } else {
      const steps = move(sc.steps, drag)
      if (steps !== sc.steps) p.onChange({ ...sc, steps })
    }
  }

  const row = (id: string, group: Group, i: number, n: number, cls: string, title: string, body: React.ReactNode, time?: string): React.JSX.Element => {
    const mine = drag?.group === group ? drag : null
    const all = ['ph-step', cls, p.selected === id && 'sel', p.playing === id && 'now', mine?.id === id && 'moving', mine?.to === i && 'before', i === n - 1 && mine?.to === n && 'after'].filter(Boolean).join(' ')
    return (
      <div
        key={id}
        data-id={id}
        data-group={group}
        className={all}
        role="option"
        aria-selected={p.selected === id}
        aria-label={title}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.stopPropagation()
          e.currentTarget.setPointerCapture(e.pointerId)
          press.current = { id, group, y: e.clientY }
          p.onSelect(id)
        }}
        onPointerMove={(e) => {
          const d = press.current
          if (!d || (!drag && Math.abs(e.clientY - d.y) < DRAG_PX)) return
          const b = box.current!.getBoundingClientRect()
          if (e.clientY < b.top + 28) box.current!.scrollTop -= 10
          else if (e.clientY > b.bottom - 28) box.current!.scrollTop += 10
          setDrag({ id: d.id, group: d.group, to: overAt(d.group, e.clientY) })
        }}
        onPointerUp={drop}
        onPointerCancel={() => {
          press.current = null
          setDrag(null)
        }}
      >
        {body}
        {time !== undefined && <span className="ph-at mono">{time}</span>}
      </div>
    )
  }

  return (
    <div className={`ph-list${drag ? ' dragging' : ''}`} ref={box} role="listbox" aria-label="Этапы сценария" onPointerDown={() => p.onSelect(null)}>
      <div className="ph-divide">
        <span>Уже в чате</span>
        <button className="btn icon small ghost" onPointerDown={(e) => e.stopPropagation()} onClick={p.onAddPast} title="Добавить сообщение, которое уже было в чате" aria-label="Добавить сообщение, которое уже было в чате">
          <Icon name="plus" size={16} />
        </button>
      </div>
      {sc.past.map((m, i) => row(m.id, 'past', i, sc.past.length, `${m.side === 'me' ? 'out' : 'in'} past${m.text.trim() ? '' : ' blank'}`, m.text || 'Без текста', <span className="ph-bub">{m.text.trim() || 'Без текста'}</span>))}
      <div className="ph-divide">
        <span>Начало ролика</span>
      </div>
      {sc.steps.map((s, i) => {
        const sum = summary(s, sc, i)
        const side = s.kind === 'out' || (s.kind === 'react' && s.from === 'me') ? 'out' : s.kind === 'in' || s.kind === 'react' ? 'in' : 'mid'
        const body =
          s.kind === 'in' || s.kind === 'out' ? <span className="ph-bub">{sum.text}</span>
          : s.kind === 'keyboard' ? <span className="ph-line"><Icon name="keyboard" size={16} />{sum.text}</span>
          : s.kind === 'react' ? (
            <span className="ph-line ph-rx">
              <span className="ph-pill"><EmojiImg e={s.emoji} size={18} /></span>
              <span>{sum.empty ? sum.text : `на «${sum.text}»`}</span>
            </span>
          ) : (
            <span className="ph-gift" style={s.kind === 'nft' && s.nft ? { background: `radial-gradient(circle at 50% 38%, ${s.nft.inner}, ${s.nft.outer})`, color: '#fff' } : undefined}>
              <GiftArt path={s.kind === 'gift' ? giftArt(s.gift) : s.kind === 'stars' ? starsArt(s.amount) : s.kind === 'premium' ? premiumArt(s.months) : s.nft && nftArt(s.nft)} size={72}>
                {s.kind === 'gift' ? <EmojiImg e={giftById(s.gift).emoji} size={48} /> : s.kind === 'stars' ? <EmojiImg e="⭐" size={44} /> : <Icon name={s.kind} size={36} />}
              </GiftArt>
              <b>{sum.text}</b>
              {sum.note && <i>{sum.note}</i>}
            </span>
          )
        return (
          <Fragment key={s.id}>
            <AddStep sc={sc} at={i} between onAdd={p.onAdd} />
            {row(s.id, 'steps', i, sc.steps.length, `${side}${sum.empty ? ' blank' : ''}`, sum.text, body, p.spans[s.id] ? p.spans[s.id][0].toFixed(1).replace('.', ',') : '')}
          </Fragment>
        )
      })}
      <AddStep sc={sc} at={sc.steps.length} onAdd={p.onAdd} />
    </div>
  )
}

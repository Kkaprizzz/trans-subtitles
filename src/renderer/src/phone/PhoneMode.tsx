/**
 * Режим «Телефон»: ролики с экрана айфона с Telegram. Список сценариев и редактор: слева этапы, в середине живой экран, справа настройки.
 * Открывается поверх стартового экрана или проекта; из проекта готовый ролик ложится в «Медиа».
 */
import { createPortal } from 'react-dom'
import { memo, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { errorText } from '../../../shared/errors'
import { emptyHist, histReducer, type Hist, type HistAction } from '../../../shared/history'
import { buildTimeline, dropBlank, newId, newStep, PHONE, targetsBefore, type NftInfo, type PhoneScenario, type PhoneSummary } from '../../../shared/phone'
import { clamp, stepFrame } from '../../../shared/num'
import type { MediaInfo } from '../../../shared/types'
import { fmtTime } from '../format'
import Inspector, { type InspTab } from './Inspector'
import Preview from './Preview'
import type { Choice } from './steps'
import StepList from './StepList'
import { Icon } from './ui'
import './phone-mode.css'

const Steps = memo(StepList)
const Insp = memo(Inspector)

/** Ширина боковых карточек: тянется мышью и запоминается, как панели монтажки. */
const SIDES = { l: { def: 320, min: 260, max: 560 }, r: { def: 312, min: 280, max: 480 } } as const
type Side = keyof typeof SIDES
const LS_SIDES = 'ts.phoneSides'
function loadSides(): Record<Side, number> {
  const out = { l: SIDES.l.def as number, r: SIDES.r.def as number }
  try {
    const v = JSON.parse(localStorage.getItem(LS_SIDES) ?? '{}') as Partial<Record<Side, unknown>>
    for (const k of ['l', 'r'] as const) if (typeof v[k] === 'number' && Number.isFinite(v[k])) out[k] = clamp(v[k], SIDES[k].min, SIDES[k].max)
  } catch {
    /* размеры по умолчанию */
  }
  return out
}
const SAVE_MS = 500

interface Props {
  /** открыт из проекта: готовый ролик добавляется в его «Медиа» */
  onMedia: ((info: MediaInfo) => void) | null
  /** открыть готовый ролик в монтажке новым проектом */
  onProject(info: MediaInfo, name: string): Promise<void>
  onClose(): void
  onError(msg: string | null): void
  /** App сохраняет сценарий перед закрытием окна */
  flush: React.MutableRefObject<(() => Promise<boolean>) | null>
  /** место в верхней строке окна под кнопки экспорта */
  top: HTMLElement | null
  /** открыто окно настроек или справки — клавиши режима молчат */
  blocked: boolean
}

export default function PhoneMode(p: Props): React.JSX.Element {
  const [kit, setKit] = useState<'check' | 'install' | 'error' | 'ready'>('check')
  const [kitError, setKitError] = useState('')
  const [progress, setProgress] = useState<{ value: number; label: string } | null>(null)
  const [list, setList] = useState<PhoneSummary[] | null>(null)
  const [sc, setSc] = useState<PhoneScenario | null>(null)
  const started = useRef(false)

  useEffect(() => window.api.onProgress((e) => e.stage === 'phone' && setProgress({ value: e.value, label: e.label })), [])

  const run = useCallback(async (fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn()
    } catch (e) {
      p.onError(errorText(e))
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = useCallback(async (): Promise<PhoneSummary[]> => {
    const l = await window.api.phoneList()
    setList(l)
    return l
  }, [])
  const install = useCallback(async (): Promise<void> => {
    try {
      if (!(await window.api.phoneKit())) {
        setProgress(null)
        setKit('install')
        await window.api.phoneKitInstall()
      }
      setKit('ready')
    } catch (e) {
      setKitError(errorText(e))
      setKit('error')
      return
    }
    await run(async () => {
      if ((await refresh()).length === 0) setSc(await window.api.phoneCreate())
    })
  }, [refresh, run])
  useEffect(() => {
    if (started.current) return
    started.current = true
    void install()
  }, [install])

  const leave = (): void => {
    if (kit === 'install') void window.api.phoneKitCancel()
    p.onClose()
  }

  if (sc) {
    return (
      <PhoneEditor
        key={sc.id}
        {...p}
        initial={sc}
        onBack={() => {
          setSc(null)
          void run(refresh)
        }}
      />
    )
  }
  return (
    <main className="ph-root start">
      <header className="start-head">
        <button className="btn icon ghost" onClick={leave} title="Закрыть режим" aria-label="Закрыть режим">
          <Icon name="back" />
        </button>
        <h1>Телефон</h1>
        <span className="spacer" />
        {kit === 'ready' && (
          <button className="btn primary" onClick={() => void run(async () => setSc(await window.api.phoneCreate()))}>
            + Новый сценарий
          </button>
        )}
      </header>
      {kit === 'install' && (
        <div className="exp-progress ph-kit" role="status">
          <span>{progress?.label ?? 'Скачиваю шрифт и эмодзи Apple'}</span>
          <span className="note-bar">
            <span style={{ transform: `scaleX(${progress?.value ?? 0})` }} />
          </span>
        </div>
      )}
      {kit === 'error' && (
        <div className="ph-kit">
          <p role="alert">{kitError}</p>
          <button className="btn" onClick={() => void install()}>
            Повторить
          </button>
        </div>
      )}
      {kit === 'ready' && list && (
        <section className="start-list">
          {list.length === 0 && <p className="empty">Сценариев пока нет</p>}
          {list.map((s) => (
            <div key={s.id} className="start-row ph-srow" role="button" tabIndex={0} onClick={() => void run(async () => setSc(await window.api.phoneRead(s.id)))} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && void run(async () => setSc(await window.api.phoneRead(s.id)))}>
              <span className="start-name">{s.name}</span>
              <span className="dim mono">{new Date(s.updatedAt).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}</span>
              <span className="dim mono">{fmtTime(s.duration).replace(/\.\d+$/, '')}</span>
              <span className="start-actions" onClick={(e) => e.stopPropagation()}>
                <button className="link" onClick={() => void run(async () => { await window.api.phoneDuplicate(s.id); await refresh() })}>
                  Копия
                </button>
                <button className="link" onClick={() => window.confirm(`Удалить сценарий «${s.name}»?`) && void run(async () => { await window.api.phoneDelete(s.id); await refresh() })}>
                  Удалить
                </button>
              </span>
            </div>
          ))}
        </section>
      )}
    </main>
  )
}

const isField = (t: EventTarget | null): boolean => t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && !['range', 'checkbox'].includes(t.type))

function PhoneEditor(p: Props & { initial: PhoneScenario; onBack(): void }): React.JSX.Element {
  const [hist, dispatch] = useReducer(histReducer as (h: Hist<PhoneScenario>, a: HistAction<PhoneScenario>) => Hist<PhoneScenario>, p.initial, emptyHist<PhoneScenario>)
  const sc = hist.present
  const [selected, setSelected] = useState<string | null>(null)
  const selRef = useRef(selected)
  selRef.current = selected
  const [time, setTime] = useState(0)
  const [tab, setTab] = useState<InspTab>('screen')
  const [sides, setSides] = useState(loadSides)
  const [sizing, setSizing] = useState<Side | null>(null)
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState<{ value: number; label: string } | null>(null)
  const [done, setDone] = useState<{ path: string; media: boolean; info: MediaInfo | null } | null>(null)
  const [opening, setOpening] = useState(false)
  const timeline = useMemo(() => buildTimeline(sc), [sc])

  // --- сохранение: через полсекунды после правки и перед любым уходом ---
  const latest = useRef(sc)
  const saved = useRef(p.initial)
  latest.current = sc
  /** только что добавленный этап: если от него уйдут, ничего не заполнив, он исчезнет */
  const fresh = useRef<string | null>(null)
  const save = useCallback(async (): Promise<boolean> => {
    const now = latest.current
    if (now === saved.current) return true
    try {
      await window.api.phoneWrite(fresh.current ? dropBlank(now, fresh.current) : now)
      saved.current = now
      return true
    } catch (e) {
      p.onError(`Сценарий не сохранён: ${errorText(e)}`)
      return false
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const h = setTimeout(() => void save(), SAVE_MS)
    return () => clearTimeout(h)
  }, [sc, save])
  const { flush } = p
  useEffect(() => {
    flush.current = save
    const now = (): void => void save()
    window.addEventListener('beforeunload', now)
    return () => {
      flush.current = null
      window.removeEventListener('beforeunload', now)
      now()
    }
  }, [flush, save])

  // --- выбранный шаг держит экран на своём конце, пока не нажали «Смотреть» и не сдвинули время ---
  const follow = useRef(false)
  const spans = timeline.spans
  const end = selected ? spans[selected]?.[1] : undefined
  useEffect(() => {
    if (follow.current && !playing && end !== undefined) setTime(Math.max(0, end - 0.02))
  }, [end, selected]) // eslint-disable-line react-hooks/exhaustive-deps
  const select = useCallback((id: string | null) => {
    const left = fresh.current
    if (left && left !== id) {
      fresh.current = null
      dispatch({ type: 'amend', fn: (s) => dropBlank(s, left), same: (a, b) => JSON.stringify(a) === JSON.stringify(b) })
    }
    follow.current = id !== null
    setPlaying(false)
    setSelected(id)
    setTab(id ? 'step' : 'screen')
  }, [])
  const onTime = useCallback((t: number) => {
    follow.current = false
    setTime(t)
  }, [])
  const change = useCallback((words: PhoneScenario, key?: string) => {
    setPlaying(false)
    dispatch({ type: 'commit', words, key, now: Date.now() })
  }, [])
  // --- этапы: добавить, повторить, убрать ---
  const add = useCallback((c: Choice, i: number): void => {
    const cur = latest.current
    const step = newStep(c.kind, cur.steps.slice(0, i))
    if (step.kind === 'keyboard') step.open = c.open === true
    if (step.kind === 'react' && !step.to) step.to = targetsBefore(cur, i).at(-1)?.id ?? null
    change({ ...cur, steps: [...cur.steps.slice(0, i), step, ...cur.steps.slice(i)] })
    select(step.id)
    fresh.current = step.id
  }, [change, select])
  const keep = useCallback((id: string): void => {
    if (fresh.current === id) fresh.current = null
  }, [])
  const setNft = useCallback((id: string, was: string, link: string, nft: NftInfo): void => {
    const cur = latest.current
    if (cur.steps.some((s) => s.id === id && s.kind === 'nft' && s.link === was)) change({ ...cur, steps: cur.steps.map((s) => (s.id === id && s.kind === 'nft' ? { ...s, link, nft } : s)) })
  }, [change])
  const addPast = useCallback((): void => {
    const cur = latest.current
    const m = { id: newId(), side: 'peer' as const, text: '' }
    change({ ...cur, past: [...cur.past, m] })
    select(m.id)
    fresh.current = m.id
  }, [change, select])
  const duplicate = useCallback((): void => {
    const cur = latest.current
    const dup = <T extends { id: string }>(list: T[]): [T[], string] | null => {
      const i = list.findIndex((x) => x.id === selRef.current)
      if (i < 0) return null
      const copy = { ...list[i], id: newId() }
      return [[...list.slice(0, i + 1), copy, ...list.slice(i + 1)], copy.id]
    }
    const steps = dup(cur.steps)
    const past = steps ? null : dup(cur.past)
    if (steps) change({ ...cur, steps: steps[0] })
    else if (past) change({ ...cur, past: past[0] })
    const id = steps?.[1] ?? past?.[1]
    if (id) select(id)
  }, [change, select])
  const remove = useCallback((): void => {
    const cur = latest.current
    const id = selRef.current
    const near = (list: Array<{ id: string }>): string | null => {
      const i = list.findIndex((x) => x.id === id)
      return list[i + 1]?.id ?? list[i - 1]?.id ?? null
    }
    if (cur.steps.some((s) => s.id === id)) {
      change({ ...cur, steps: cur.steps.filter((s) => s.id !== id) })
      select(near(cur.steps))
    } else if (cur.past.some((m) => m.id === id)) {
      change({ ...cur, past: cur.past.filter((m) => m.id !== id) })
      select(near(cur.past))
    }
  }, [change, select])
  const undo = (type: 'undo' | 'redo'): void => {
    setPlaying(false)
    dispatch({ type })
  }
  const now = playing ? (sc.steps.find((s) => spans[s.id] && time >= spans[s.id][0] && time < spans[s.id][1])?.id ?? null) : null

  useEffect(() => {
    try {
      localStorage.setItem(LS_SIDES, JSON.stringify(sides))
    } catch {
      /* размеры просто не запомнятся */
    }
  }, [sides])

  // --- экспорт ---
  const exporting = busy !== null
  useEffect(() => {
    if (!exporting) return
    return window.api.onProgress((e) => (e.stage === 'phone' || e.stage === 'render') && setBusy({ value: e.value, label: e.label }))
  }, [exporting])
  const doExport = async (toMedia: boolean): Promise<void> => {
    if (exporting) return
    setPlaying(false)
    setDone(null)
    setBusy({ value: 0, label: 'Готовлю экран' })
    try {
      await save()
      const r = await window.api.phoneExport(latest.current, toMedia)
      if (!r) return
      if (toMedia && r.info) p.onMedia?.(r.info)
      setDone({ path: r.path, media: toMedia, info: r.info })
    } catch (e) {
      const msg = errorText(e)
      if (msg !== 'Отменено') p.onError(msg)
    } finally {
      setBusy(null)
    }
  }

  const toEditor = async (info: MediaInfo): Promise<void> => {
    setOpening(true)
    await p.onProject(info, latest.current.name)
    setOpening(false)
  }

  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined)
  keys.current = (e) => {
    if (done && e.code === 'Escape') setDone(null)
    if (p.blocked || exporting || done) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && (e.code === 'KeyZ' || e.code === 'KeyY')) {
      e.preventDefault()
      undo(e.shiftKey || e.code === 'KeyY' ? 'redo' : 'undo')
    } else if (mod && e.code === 'KeyE') {
      e.preventDefault()
      void doExport(p.onMedia !== null)
    } else if (isField(e.target)) return
    else if (mod && e.code === 'KeyD') {
      e.preventDefault()
      duplicate()
    } else if (mod) return
    else if (e.code === 'Space') {
      if (e.target instanceof HTMLInputElement && e.target.type === 'checkbox') return
      e.preventDefault()
      if (!e.repeat) setPlaying((v) => !v)
    } else if (e.code === 'Delete') remove()
    else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      e.preventDefault()
      setPlaying(false)
      onTime(clamp(stepFrame(time, PHONE.fps, e.code === 'ArrowLeft' ? -1 : 1), 0, timeline.duration))
    } else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
      e.preventDefault()
      const ids = [...sc.past, ...sc.steps].map((x) => x.id)
      const i = ids.indexOf(selected ?? '')
      const next = ids[e.code === 'ArrowUp' ? (i < 0 ? ids.length - 1 : i - 1) : i + 1]
      if (next) select(next)
    } else if (e.code === 'Escape') select(null)
  }
  useEffect(() => {
    const down = (e: KeyboardEvent): void => keys.current(e)
    // кнопка с фокусом нажимается на отпускании пробела: он уже потрачен на «Смотреть»
    const up = (e: KeyboardEvent): void => {
      if (e.code === 'Space' && e.target instanceof HTMLButtonElement) e.preventDefault()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  const canExport = sc.steps.some((s) => spans[s.id])
  const splitter = (side: Side): React.JSX.Element => (
    <div
      className={`splitter v${sizing === side ? ' drag' : ''}`}
      role="separator"
      aria-orientation="vertical"
      title="Тяни, чтобы изменить размер · двойной щелчок — как было"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        setSizing(side)
      }}
      onPointerMove={(e) => {
        if (sizing !== side) return
        const box = e.currentTarget.parentElement!.getBoundingClientRect()
        const w = side === 'l' ? e.clientX - box.left : box.right - e.clientX
        setSides((v) => ({ ...v, [side]: clamp(Math.round(w), SIDES[side].min, SIDES[side].max) }))
      }}
      onPointerUp={() => setSizing(null)}
      onPointerCancel={() => setSizing(null)}
      onDoubleClick={() => setSides((v) => ({ ...v, [side]: SIDES[side].def }))}
    />
  )
  const leave = (go: () => void): void => void save().then((ok) => (ok || window.confirm('Сценарий не сохранился. Всё равно выйти?')) && go())
  return (
    <main className="ph-root ph-edit" style={{ '--ph-l': `${sides.l}px`, '--ph-r': `${sides.r}px` } as React.CSSProperties}>
      {p.top &&
        createPortal(
          <>
            {p.onMedia && (
              <button className="btn" onClick={() => leave(p.onClose)}>
                К проекту
              </button>
            )}
            {p.onMedia && (
              <button className="btn" disabled={!canExport} onClick={() => void doExport(false)}>
                В файл
              </button>
            )}
            <button className="btn primary" disabled={!canExport} onClick={() => void doExport(p.onMedia !== null)} title={p.onMedia ? 'Добавить ролик в «Медиа» (Ctrl+E)' : 'Экспорт (Ctrl+E)'}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
                <path d="M12 15V3M7 8l5-5 5 5M5 14v6h14v-6" />
              </svg>
              {p.onMedia ? 'В медиа' : 'Экспорт'}
            </button>
          </>,
          p.top
        )}
      <section className="ph-card ph-left">
        <div className="pane-head">
          <button className="btn icon small ghost" onClick={() => leave(p.onBack)} title="К сценариям" aria-label="К сценариям">
            <Icon name="back" />
          </button>
          <input type="text" className="ph-title" value={sc.name} maxLength={80} aria-label="Название сценария" onChange={(e) => change({ ...sc, name: e.target.value }, 'name')} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          <button className="btn icon small ghost" disabled={hist.past.length === 0} onClick={() => undo('undo')} title="Отменить (Ctrl+Z)" aria-label="Отменить">
            <Icon name="undo" />
          </button>
          <button className="btn icon small ghost" disabled={hist.future.length === 0} onClick={() => undo('redo')} title="Повторить (Ctrl+Shift+Z)" aria-label="Повторить">
            <Icon name="redo" />
          </button>
        </div>
        <Steps sc={sc} selected={selected} playing={now} spans={spans} onSelect={select} onChange={change} onAddPast={addPast} onAdd={add} />
      </section>
      {splitter('l')}
      <Preview sc={sc} time={time} playing={playing} onTime={onTime} onPlaying={setPlaying} timeline={timeline} />
      {splitter('r')}
      <Insp sc={sc} selected={selected} tab={tab} onTab={setTab} onChange={change} onDuplicate={duplicate} onDelete={remove} onError={p.onError} onNft={setNft} onKeep={keep} />
      {done && (
        <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && setDone(null)}>
          <div className="modal" role="dialog" aria-label="Экспорт">
            <div className="pane-head">
              <span>{done.media ? 'Ролик в «Медиа»' : 'Ролик готов'}</span>
              <button className="btn icon small ghost" onClick={() => setDone(null)} title="Закрыть (Esc)" aria-label="Закрыть">
                ×
              </button>
            </div>
            <div className="modal-body">
              <span className="ph-file">{done.path.split(/[\\/]/).pop()}</span>
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => void window.api.revealFile(done.path)}>
                Показать в папке
              </button>
              {!done.media && done.info && (
                <button className="btn" onClick={() => setDone(null)}>
                  Готово
                </button>
              )}
              {!done.media && done.info ? (
                <button className="btn primary" autoFocus disabled={opening} onClick={() => void toEditor(done.info!)}>
                  Открыть в монтажке
                </button>
              ) : (
                <button className="btn primary" autoFocus onClick={done.media ? p.onClose : () => setDone(null)}>
                  {done.media ? 'К проекту' : 'Готово'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {busy && (
        <div className="modal-back">
          <div className="modal" role="dialog" aria-label="Экспорт">
            <div className="pane-head">
              <span>Экспорт</span>
            </div>
            <div className="modal-body">
              <div className="exp-progress" role="status">
                <span>{busy.label}</span>
                <span className="note-bar">
                  <span style={{ transform: `scaleX(${busy.value})` }} />
                </span>
              </div>
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => void window.api.cancelRender()}>
                Отменить
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}

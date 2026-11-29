/** Окно «Паузы»: что вырежется (паузы и слова-паразиты), галочки, переход к месту, удаление одним шагом. */
import { useMemo, useState } from 'react'
import { DEFAULT_PAUSE_OPTS, cutTotal, findCuts, type Cut, type PauseOpts } from '../../../shared/pauses'
import { clamp } from '../../../shared/num'
import type { Item, Project } from '../../../shared/project'
import { fmtTime } from '../format'

const KEY = 'pauses-params-v1'

function load(): PauseOpts {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '') as Partial<PauseOpts>
    return { minPause: clamp(Number(j.minPause) || DEFAULT_PAUSE_OPTS.minPause, 0.3, 2), keep: clamp(Number(j.keep ?? DEFAULT_PAUSE_OPTS.keep), 0, 0.4) }
  } catch {
    return DEFAULT_PAUSE_OPTS
  }
}

interface Props {
  project: Project
  targets: Item[]
  onSeek(t: number): void
  onApply(cuts: Cut[]): void
  onClose(): void
}

const sec = (x: number, d = 1): string => `${x.toFixed(d).replace('.', ',')} с`

export default function PausesDialog(p: Props): React.JSX.Element {
  const [o, setO] = useState<PauseOpts>(load)
  const [off, setOff] = useState<Set<string>>(new Set())
  const cuts = useMemo(() => findCuts(p.project, p.targets, o), [p.project, p.targets, o])
  const picked = cuts.filter((c) => !off.has(c.id))
  const set = (next: PauseOpts): void => {
    setO(next)
    try {
      localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      /* не критично */
    }
  }
  const toggle = (id: string, on: boolean): void =>
    setOff((x) => {
      const n = new Set(x)
      if (on) n.delete(id)
      else n.add(id)
      return n
    })

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="modal" role="dialog" aria-label="Паузы">
        <div className="pane-head">
          <span>Паузы</span>
          <button className="btn icon small" onClick={p.onClose} aria-label="Закрыть">
            ×
          </button>
        </div>
        <div className="modal-body">
          <label className="insp-row">
            <span>Пауза от</span>
            <span className="pause-slider">
              <input type="range" min={0.3} max={2} step={0.05} value={o.minPause} onChange={(e) => set({ ...o, minPause: Number(e.target.value) })} />
              <span className="mono">{sec(o.minPause)}</span>
            </span>
          </label>
          <label className="insp-row">
            <span>Оставлять</span>
            <span className="pause-slider">
              <input type="range" min={0} max={0.4} step={0.01} value={o.keep} onChange={(e) => set({ ...o, keep: Number(e.target.value) })} />
              <span className="mono">{sec(o.keep, 2)}</span>
            </span>
          </label>
          {cuts.length === 0 ? (
            <p className="hint">Ничего не найдено</p>
          ) : (
            <ul className="exp-clips pause-list">
              {cuts.map((c) => (
                <li key={c.id}>
                  <label className="check">
                    <input type="checkbox" checked={!off.has(c.id)} onChange={(e) => toggle(c.id, e.target.checked)} />
                    <span>{c.kind === 'filler' ? `«${c.text}»` : 'Пауза'}</span>
                  </label>
                  <span className="pause-meta">
                    <span className="mono dim">
                      {fmtTime(c.a).replace(/\.\d+$/, '')} · {sec(c.b - c.a)}
                    </span>
                    <button className="link" onClick={() => p.onSeek(c.a)}>
                      Перейти
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="modal-actions">
          <span className="pause-total mono dim">{picked.length > 0 ? `${picked.length} · ${sec(cutTotal(picked))}` : ''}</span>
          <button className="btn primary" onClick={() => p.onApply(picked)} disabled={picked.length === 0}>
            Удалить
          </button>
        </div>
      </div>
    </div>
  )
}

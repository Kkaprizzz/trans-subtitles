/** Группа «Звук» в инспекторе куска: «Выровнять голос» и «Приглушить под речь». Сами ничего не включаются. */
import { useState, type ReactNode } from 'react'
import { clamp } from '../../../shared/num'

const KEY = 'audio-params-v1'
interface Params {
  /** 0..1: 0 — естественнее, 1 — ровнее */
  strength: number
  /** уровень музыки под речью, % */
  duck: number
  /** плавность спуска и подъёма, с */
  smooth: number
}
const DEFAULTS: Params = { strength: 0.75, duck: 25, smooth: 0.3 }

function load(): Params {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '') as Partial<Params>
    return { strength: clamp(Number(j.strength ?? DEFAULTS.strength), 0, 1), duck: clamp(Number(j.duck ?? DEFAULTS.duck), 0, 100), smooth: clamp(Number(j.smooth ?? DEFAULTS.smooth), 0.05, 2) }
  } catch {
    return DEFAULTS
  }
}

interface Props {
  /** громкость куска: первой строкой группы */
  children?: ReactNode
  busy: boolean
  /** в проекте есть другие файлы со звуком, под речь которых можно приглушать */
  canDuck: boolean
  onLevel(strength: number): void
  onDuck(level: number, smooth: number): void
}

export default function AudioRows(p: Props): React.JSX.Element {
  const [s, setS] = useState<Params>(load)
  const set = (n: Params): void => {
    setS(n)
    try {
      localStorage.setItem(KEY, JSON.stringify(n))
    } catch {
      /* не критично */
    }
  }
  return (
    <>
      <div className="insp-sub">Звук</div>
      {p.children}
      <label className="insp-col">
        <span className="audio-ends dim">
          <span>Естественнее</span>
          <span>Ровнее</span>
        </span>
        <input type="range" min={0} max={1} step={0.05} value={s.strength} onChange={(e) => set({ ...s, strength: Number(e.target.value) })} disabled={p.busy} />
      </label>
      <button className="btn" onClick={() => p.onLevel(s.strength)} disabled={p.busy}>
        Выровнять голос
      </button>
      <label className="insp-row">
        <span>Под речью, %</span>
        <input type="number" min={0} max={100} value={s.duck} onChange={(e) => set({ ...s, duck: clamp(Number(e.target.value) || 0, 0, 100) })} disabled={p.busy} />
      </label>
      <label className="insp-row">
        <span>Плавность, с</span>
        <input type="number" min={0.05} max={2} step={0.05} value={s.smooth} onChange={(e) => set({ ...s, smooth: clamp(Number(e.target.value) || 0.3, 0.05, 2) })} disabled={p.busy} />
      </label>
      <button className="btn" onClick={() => p.onDuck(s.duck / 100, s.smooth)} disabled={p.busy || !p.canDuck}>
        Приглушить под речь
      </button>
    </>
  )
}

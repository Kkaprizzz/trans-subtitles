/**
 * Редактор, пока проект открывается: панели уже на своих местах, вместо содержимого серые заготовки, в кадре — что сейчас
 * делается и сколько осталось. Размеры те же, что у настоящего редактора, поэтому при появлении проекта ничего не прыгает.
 */
import type { OpenProgress } from '../../../shared/types'

/** Подпись и полоска: в скелетоне и на месте кадра, пока плеер ждёт первую картинку. */
export function OpenBar(p: { label: string; value: number }): React.JSX.Element {
  const pct = Math.round(Math.min(1, Math.max(0, p.value)) * 100)
  return (
    <div className="open-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={p.label}>
      <span className="open-label">{p.label}</span>
      <span className="open-track">
        <span style={{ transform: `scaleX(${pct / 100})` }} />
      </span>
    </div>
  )
}

const B = (p: { w: number | string; h?: number }): React.JSX.Element => <i className="sk" style={{ width: p.w, height: p.h ?? 10 }} />

/** заготовки дорожек: где лежат куски, % ширины */
const LANES: Array<{ h: number; parts: Array<[number, number]> }> = [
  { h: 54, parts: [[0, 22], [23, 41]] },
  { h: 78, parts: [[0, 34], [34.4, 30]] },
  { h: 54, parts: [[0, 64.4]] }
]

export default function EditorSkeleton(p: { style: React.CSSProperties; step: OpenProgress | null }): React.JSX.Element {
  const c = p.step?.canvas ?? { w: 16, h: 9 }
  return (
    <main className="editor skeleton" style={p.style} aria-busy="true">
      <aside className="media-panel">
        <div className="side-tabs">
          {[34, 40, 38, 42, 30, 36].map((w, i) => (
            <span key={i} className="sk-tab">
              <B w={20} h={20} />
              <B w={w} h={6} />
            </span>
          ))}
        </div>
        <div className="media-body">
          <div className="pane-head">
            <B w={52} h={12} />
          </div>
          <div className="media-list">
            {['80%', '62%', '74%'].map((w) => (
              <div key={w} className="media-row">
                <i className="sk media-thumb" />
                <span className="sk-lines">
                  <B w={w} />
                  <B w="45%" h={8} />
                </span>
              </div>
            ))}
          </div>
        </div>
      </aside>
      <section className="ed-center">
        <div className="pl-grip">Плеер</div>
        <div className="pl-stage sk-stage">
          <div className="sk-frame" style={{ '--ar': c.w / c.h } as React.CSSProperties}>
            <OpenBar label={p.step?.label ?? 'Открываю проект'} value={p.step?.value ?? 0.03} />
          </div>
        </div>
        <div className="ed-transport">
          <B w={28} h={28} />
          <B w={110} />
          <B w="100%" h={4} />
          <B w={90} />
        </div>
      </section>
      <aside className="inspector">
        <div className="pane-head">
          <B w={64} h={12} />
        </div>
        <div className="sk-props">
          {['60%', '85%', '70%', '85%'].map((w, i) => (
            <span key={i}>
              <B w={56} />
              <B w={w} h={28} />
            </span>
          ))}
        </div>
      </aside>
      <section className="ed-timeline">
        <div className="tl-tools sk-tools">
          {[92, 104, 96, 74, 86].map((w) => (
            <B key={w} w={w} h={14} />
          ))}
        </div>
        <div className="sk-lanes">
          {LANES.map((l, i) => (
            <div key={i} className="sk-lane" style={{ height: l.h }}>
              <span className="sk-head">
                <B w={72} />
              </span>
              <span className="sk-row">
                {l.parts.map(([x, w]) => (
                  <i key={x} className="sk" style={{ left: `${x}%`, width: `${w}%` }} />
                ))}
              </span>
            </div>
          ))}
        </div>
      </section>
    </main>
  )
}

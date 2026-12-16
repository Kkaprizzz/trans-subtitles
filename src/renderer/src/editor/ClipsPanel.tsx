/** Панель «Клипы»: список всех рамок; выбранная раскрывается, и название, описание и хэштеги правятся прямо в списке. */
import { useEffect, useMemo, useRef } from 'react'
import { clipHasText, clipLengthIn, orderedClips, patchClip } from '../../../shared/cut'
import type { Project } from '../../../shared/project'
import { ClipTextFields, RightSwitch, type UpdateMain } from './Inspector'

interface Props {
  project: Project
  selectedClip: string | null
  /** выбрать рамку (и поставить курсор на её начало) */
  onPick(id: string): void
  /** двойной щелчок или «Открыть клип»: мини-таймлайн клипа */
  onOpen(id: string): void
  /** перейти на вкладку «Инспектор»: вид, субтитры, кадр */
  onProps(): void
  onCommit(next: Project, key?: string): void
  updateMain?: UpdateMain
}

const fmtLen = (s: number): string => {
  const t = Math.round(s)
  return t >= 60 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : `${t} с`
}

export default function ClipsPanel(p: Props): React.JSX.Element {
  const list = useMemo(() => orderedClips(p.project), [p.project])
  const selRef = useRef<HTMLDivElement>(null)
  // выбрали рамку на таймлайне — строка в списке показывается целиком
  useEffect(() => {
    selRef.current?.scrollIntoView({ block: 'nearest' })
  }, [p.selectedClip])
  return (
    <aside className="inspector clips-panel">
      <div className="pane-head">
        <span>Клипы</span>
        <RightSwitch />
      </div>
      <div className="insp-body cl-list">
        {list.length === 0 && <p className="hint">Клипов пока нет. «Нарезка» найдёт их с помощью ИИ, а «+ Клип» ставит рамку на 30 с от курсора.</p>}
        {list.map(({ clip, at }, i) => {
          const sel = p.selectedClip === clip.id
          return (
            <div key={clip.id} ref={sel ? selRef : undefined} className={`cl-item${sel ? ' sel' : ''}${clip.enabled ? '' : ' off'}`}>
              <div className="cl-row" onClick={() => p.onPick(clip.id)} onDoubleClick={() => p.onOpen(clip.id)} title={at ? 'Щелчок — выбрать, двойной — открыть клип' : 'Видео убрано с таймлайна: клип открывается и экспортируется из файла'}>
                <input
                  type="checkbox"
                  checked={clip.enabled}
                  aria-label="Экспортировать этот клип"
                  title="Экспортировать этот клип"
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onChange={(e) => p.onCommit(patchClip(p.project, clip.id, { enabled: e.target.checked }))}
                />
                <span className="cl-n mono">{String(i + 1).padStart(2, '0')}</span>
                <span className={`cl-title${clip.title ? '' : ' empty'}`}>{clip.title || 'Без названия'}</span>
                {clip.score !== null && (
                  <span className={`cl-score mono${clip.score >= 7 ? ' hi' : ''}`} title={`Оценка ИИ: ${clip.score} из 10 — насколько момент зацепит зрителя`}>
                    {Math.round(clip.score)}
                  </span>
                )}
                <span className="cl-len mono">{fmtLen(clipLengthIn(p.project, clip))}</span>
                <i className={`cl-dot${clipHasText(clip) ? ' has' : ''}`} title={clipHasText(clip) ? 'Есть текст для .txt' : 'Нет ни названия, ни описания, ни хэштегов'} />
              </div>
              {sel && (
                <div className="cl-body">
                  <ClipTextFields key={clip.id} project={p.project} clip={clip} onCommit={p.onCommit} updateMain={p.updateMain} />
                  <div className="insp-link">
                    <button className="btn small" onClick={() => p.onOpen(clip.id)}>
                      Открыть клип
                    </button>
                    <button className="btn small" onClick={p.onProps}>
                      Вид и субтитры →
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </aside>
  )
}

/** Окно публикации на YouTube: готовые ролики, у каждого название, описание, хэштеги, каналы и время выхода. */
import { useMemo, useState } from 'react'
import { errorText as clean } from '../../../shared/errors'
import { jobProblems, schedulePlan, YT_DESC_MAX, YT_TITLE_MAX, type PublishEvent, type PublishFile, type YtAccount } from '../../../shared/youtube'
import { fmtTime } from '../format'
import type { SettingsSection } from './SettingsDialog'
import { addFile, buildJob, cancelPublish, patchDraft, removeFile, startPublish, usePublish, type Draft } from './publishStore'
import { useYt } from './ytStore'

interface Props {
  onClose(): void
  onOpenSettings(section: SettingsSection): void
}

/** «ГГГГ-ММ-ДДTЧЧ:ММ» по местному времени — формат поля datetime-local. */
const toInput = (ms: number): string => {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/** завтра в 12:00 — разумное начало для пачки */
const tomorrowNoon = (): number => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(12, 0, 0, 0)
  return d.getTime()
}

const STEPS: Array<[number, string]> = [
  [1, 'каждый час'],
  [3, 'каждые 3 часа'],
  [6, 'каждые 6 часов'],
  [12, 'каждые 12 часов'],
  [24, 'каждые сутки'],
  [48, 'через сутки']
]

export default function PublishDialog(p: Props): React.JSX.Element {
  const st = usePublish()
  const yt = useYt()
  const [start, setStart] = useState(() => toInput(tomorrowNoon()))
  const [step, setStep] = useState(24)

  const accounts = yt?.accounts ?? []
  const selectedIds = accounts.filter((a) => a.selected).map((a) => a.id)
  const known = useMemo(() => new Set(accounts.map((a) => a.id)), [accounts])
  const good = st.files.filter((f) => f.problem === null)
  const bad = st.files.filter((f) => f.problem !== null)
  const included = good.filter((f) => st.drafts[f.path]?.include)

  // что уйдёт на кнопку и что мешает
  const plan = included.map((f) => {
    const d = st.drafts[f.path]
    return { file: f, ...buildJob(f.path, d, selectedIds, known, st.status) }
  })
  const jobs = plan.filter((x) => !x.allDone && !x.noAccounts).map((x) => x.job)
  const now = Date.now()
  const problem = ((): string | null => {
    for (const x of plan) {
      const name = x.job.title.trim() || x.file.name
      if (x.noAccounts) return `«${name}»: не выбран канал`
      if (x.allDone) continue
      const pr = jobProblems(x.job, now)
      if (pr.length) return `«${name}»: ${pr.join(', ')}`
    }
    return null
  })()

  const ready = !!yt && yt.clientId !== '' && yt.hasSecret && accounts.length > 0
  const spread = (): void => {
    const first = new Date(start).getTime()
    if (!Number.isFinite(first)) return
    const times = schedulePlan(first, step * 3_600_000, included.length)
    included.forEach((f, i) => patchDraft(f.path, { at: toInput(times[i]) }))
  }

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="modal pub" role="dialog" aria-label="Публикация на YouTube">
        <div className="pane-head">
          <span>Публикация на YouTube</span>
          <button className="btn icon small" onClick={p.onClose} aria-label="Закрыть">
            ×
          </button>
        </div>
        <div className="modal-body pub-body">
          {!ready && (
            <p className="hint warn">
              {yt && yt.clientId && yt.hasSecret ? 'Не подключено ни одного канала. ' : 'Не заданы ключи Google. '}
              <button className="link" onClick={() => p.onOpenSettings('youtube')}>
                Настройки → YouTube
              </button>
            </p>
          )}

          {good.length === 0 && <p className="dim">Здесь появятся ролики, которые вы экспортируете: вертикальные, до 3 минут. Можно и добавить готовый файл кнопкой внизу.</p>}

          {included.length > 1 && (
            <div className="pub-batch">
              <span className="pub-batch-t">Расписание пачки</span>
              <span className="pub-batch-row">
                <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} aria-label="Начало" />
                <select value={step} onChange={(e) => setStep(Number(e.target.value))} aria-label="Интервал">
                  {STEPS.map(([h, label]) => (
                    <option key={h} value={h}>
                      {label}
                    </option>
                  ))}
                </select>
                <button className="btn small" onClick={spread} disabled={st.busy}>
                  Расставить по порядку
                </button>
              </span>
            </div>
          )}

          {good.map((f) => (
            <Row key={f.path} file={f} draft={st.drafts[f.path]} status={st.status[f.path] ?? {}} accounts={accounts} selectedIds={selectedIds} busy={st.busy} batchStart={start} />
          ))}

          {bad.length > 0 && (
            <ul className="pub-bad dim">
              {bad.map((f) => (
                <li key={f.path}>
                  <span>{f.name}</span>
                  <span>не подходит: {f.problem}</span>
                  <button className="link" onClick={() => void removeFile(f.path)}>
                    Убрать
                  </button>
                </li>
              ))}
            </ul>
          )}

          {st.error && <p className="hint warn">{st.error}</p>}
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={() => void addFile().catch(() => {})} disabled={st.busy}>
            Добавить файл…
          </button>
          <span className="pub-note dim">{problem ?? (jobs.length > 0 ? `${jobs.length} ${jobs.length === 1 ? 'ролик' : 'роликов'} · ${jobs.reduce((n, j) => n + j.accountIds.length, 0)} загрузок` : '')}</span>
          {st.busy ? (
            <button className="btn" onClick={cancelPublish}>
              Отменить загрузку
            </button>
          ) : (
            <button className="btn primary" onClick={() => void startPublish(jobs)} disabled={!ready || jobs.length === 0 || problem !== null}>
              Опубликовать
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function Row(p: { file: PublishFile; draft: Draft; status: Record<string, PublishEvent>; accounts: YtAccount[]; selectedIds: string[]; busy: boolean; batchStart: string }): React.JSX.Element {
  const { file: f, draft: d } = p
  const [suggesting, setSuggesting] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const patch = (x: Partial<Draft>): void => patchDraft(f.path, x)
  const chosen = d.accountIds ?? p.selectedIds
  const toggle = (id: string): void => patch({ accountIds: chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id] })
  const locked = p.busy

  const suggest = async (): Promise<void> => {
    setMsg(null)
    setSuggesting(true)
    try {
      const r = await window.api.suggestMeta(d.text)
      // то, что вы уже написали, не трогаем: подставляем только в пустые поля
      const next: Partial<Draft> = {}
      if (!d.title.trim()) next.title = r.title
      if (!d.description.trim()) next.description = r.description
      if (!d.tags.trim()) next.tags = r.hashtags.map((t) => `#${t}`).join(' ')
      if (Object.keys(next).length === 0) setMsg('Все поля уже заполнены: ИИ не перезаписывает ваш текст. Очистите то, что надо заменить')
      else patch(next)
    } catch (e) {
      setMsg(clean(e))
    } finally {
      setSuggesting(false)
    }
  }

  const done = p.accounts.length > 0 && chosen.length > 0 && chosen.every((id) => p.status[id]?.state === 'done')
  const titleOf = (id: string): string => p.accounts.find((a) => a.id === id)?.title ?? 'канал'
  const retry = (id: string): void => {
    // повтор одного канала: статус «готово» у остальных не мешает, id берём один
    const b = buildJob(f.path, { ...d, accountIds: [id] }, p.selectedIds, new Set(p.accounts.map((x) => x.id)), {})
    void startPublish([b.job])
  }

  return (
    <section className={`pub-row${d.include ? '' : ' off'}`}>
      <div className="pub-head">
        <label className="check">
          <input type="checkbox" checked={d.include} disabled={locked} onChange={(e) => patch({ include: e.target.checked })} />
          <span className="pub-name" title={f.path}>
            {f.name}
          </span>
        </label>
        <span className="mono dim">
          {fmtTime(f.duration)} · {f.width}×{f.height}
        </span>
        <button className="link" onClick={() => void removeFile(f.path)} disabled={locked}>
          Убрать
        </button>
      </div>

      <label className="insp-row">
        <span>Название</span>
        <input type="text" value={d.title} disabled={locked} onChange={(e) => patch({ title: e.target.value })} />
        <span className={`mono${d.title.length > YT_TITLE_MAX ? ' warn' : ' dim'}`}>
          {d.title.length}/{YT_TITLE_MAX}
        </span>
      </label>
      <label className="insp-row top">
        <span>Описание</span>
        <textarea rows={3} value={d.description} disabled={locked} onChange={(e) => patch({ description: e.target.value })} />
        <span className={`mono${d.description.length > YT_DESC_MAX ? ' warn' : ' dim'}`}>{d.description.length}</span>
      </label>
      <label className="insp-row">
        <span>Хэштеги</span>
        <input type="text" value={d.tags} disabled={locked} placeholder="#подкаст #интервью" onChange={(e) => patch({ tags: e.target.value })} />
        <button className="btn small" onClick={() => void suggest()} disabled={locked || suggesting || !d.text.trim()} title={d.text.trim() ? 'ИИ заполнит пустые поля по тексту ролика' : 'У этого ролика нет текста для ИИ'}>
          {suggesting ? 'Думаю…' : 'Предложить'}
        </button>
      </label>
      {msg && <p className="hint warn">{msg}</p>}

      <div className="insp-row">
        <span>Каналы</span>
        <span className="pub-accts">
          {p.accounts.length === 0 && <span className="dim">нет подключённых</span>}
          {p.accounts.map((a) => (
            <button key={a.id} className={`pub-acct${chosen.includes(a.id) ? ' on' : ''}`} aria-pressed={chosen.includes(a.id)} onClick={() => toggle(a.id)} disabled={locked} title={a.title}>
              {a.avatar ? <img src={a.avatar} alt="" /> : <i aria-hidden="true">{a.title.slice(0, 1).toUpperCase()}</i>}
              <span>{a.title}</span>
            </button>
          ))}
        </span>
      </div>

      <div className="insp-row">
        <span>Выход</span>
        <span className="pub-when">
          <span className="seg" role="radiogroup" aria-label="Когда выложить">
            <button role="radio" aria-checked={d.at === ''} className={d.at === '' ? 'on' : ''} disabled={locked} onClick={() => patch({ at: '' })}>
              Сразу
            </button>
            <button role="radio" aria-checked={d.at !== ''} className={d.at !== '' ? 'on' : ''} disabled={locked} onClick={() => patch({ at: d.at || p.batchStart })}>
              В срок
            </button>
          </span>
          {d.at !== '' && <input type="datetime-local" value={d.at} disabled={locked} onChange={(e) => patch({ at: e.target.value })} aria-label="Дата и время выхода" />}
        </span>
      </div>

      {Object.keys(p.status).length > 0 && (
        <ul className="pub-status">
          {chosen
            .filter((id) => p.status[id])
            .map((id) => {
              const e = p.status[id]
              return (
                <li key={id} className={e.state === 'error' ? 'err' : e.state === 'done' ? 'ok' : ''}>
                  <span>{titleOf(id)}</span>
                  {e.state === 'wait' && <span className="dim">в очереди</span>}
                  {e.state === 'upload' && (
                    <span className="pub-bar" role="progressbar" aria-valuenow={Math.round(e.value * 100)} aria-valuemin={0} aria-valuemax={100}>
                      <span style={{ transform: `scaleX(${e.value})` }} />
                    </span>
                  )}
                  {e.state === 'upload' && <span className="mono dim">{Math.round(e.value * 100)}%</span>}
                  {e.state === 'done' && (
                    <>
                      <span>{d.at ? 'загружено, выйдет в срок' : 'опубликовано'}</span>
                      {e.videoId && (
                        <button className="link" onClick={() => void window.api.openExternal(d.at ? `https://studio.youtube.com/video/${e.videoId}/edit` : `https://www.youtube.com/shorts/${e.videoId}`)}>
                          {d.at ? 'Открыть в Студии' : 'Открыть'}
                        </button>
                      )}
                    </>
                  )}
                  {e.state === 'error' && (
                    <>
                      <span className="pub-err">{e.message}</span>
                      <button className="link" onClick={() => retry(id)} disabled={p.busy}>
                        Повторить
                      </button>
                    </>
                  )}
                  {e.state === 'done' && e.message && <span className="hint warn pub-warn">{e.message}</span>}
                </li>
              )
            })}
        </ul>
      )}
      {done && <p className="hint">Это видео уже загружено на все выбранные каналы.</p>}
    </section>
  )
}

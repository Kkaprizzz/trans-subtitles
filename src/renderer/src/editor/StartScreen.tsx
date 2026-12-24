/** Стартовый экран: новый проект, импорт, список недавних (строками, не плиткой). */
import { errorText as clean } from '../../../shared/errors'
import { useCallback, useEffect, useState } from 'react'
import { addMedia, placeNewMedia } from '../../../shared/project'
import type { ProjectSummary } from '../../../shared/types'
import { toRef } from './mediaRef'
import { fmtTime } from '../format'

interface Props {
  onOpen(id: string): void
  onError(msg: string | null): void
  /** режим «Телефон» */
  onPhone(): void
}


export default function StartScreen(p: Props): React.JSX.Element {
  const [list, setList] = useState<ProjectSummary[] | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [covers, setCovers] = useState<Record<string, string | null>>({})

  const refresh = useCallback(async () => {
    try {
      setList(await window.api.listProjects())
    } catch (e) {
      p.onError(clean(e))
      setList([])
    }
  }, [p])
  useEffect(() => {
    void refresh()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // обложки догружаются по одной: список виден сразу
  useEffect(() => {
    let alive = true
    for (const pr of list ?? []) {
      if (pr.id in covers || pr.broken) continue
      void window.api.projectCover(pr.id).then((c) => alive && setCovers((x) => ({ ...x, [pr.id]: c })), () => {})
    }
    return () => {
      alive = false
    }
  }, [list]) // eslint-disable-line react-hooks/exhaustive-deps

  // файлы, брошенные на стартовый экран, открывают новый проект с ними на таймлайне
  useEffect(() => {
    return window.api.onMediaDropped((r) => {
      if (r.errors.length) p.onError(r.errors.join('; '))
      if (r.infos.length === 0) return
      void (async () => {
        try {
          const first = (r.infos.find((i) => i.hasVideo) ?? r.infos[0]).name.replace(/\.[^.]+$/, '')
          let pr = await window.api.createProject(first || 'Без названия')
          const ids: string[] = []
          for (const info of r.infos) {
            const added = addMedia(pr, toRef(info))
            pr = added.p
            ids.push(added.id)
          }
          await window.api.writeProject(placeNewMedia(pr, ids))
          p.onOpen(pr.id)
        } catch (e) {
          p.onError(clean(e))
        }
      })()
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (): Promise<void> => {
    try {
      const pr = await window.api.createProject(`Проект ${new Date().toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`)
      p.onOpen(pr.id)
    } catch (e) {
      p.onError(clean(e))
    }
  }
  const importFile = async (): Promise<void> => {
    try {
      const pr = await window.api.importProjectFile()
      if (pr) p.onOpen(pr.id)
    } catch (e) {
      p.onError(clean(e))
    }
  }
  const act = async (fn: () => Promise<unknown>, done?: string): Promise<void> => {
    try {
      await fn()
      if (done) setNote(done)
      await refresh()
    } catch (e) {
      p.onError(clean(e))
    }
  }

  return (
    <main className="start">
      <header className="start-head">
        <h1>Проекты</h1>
        <span className="spacer" />
        <button className="btn" onClick={p.onPhone} title="Ролик с экрана айфона с Telegram">
          Телефон
        </button>
        <button className="btn" onClick={() => void importFile()}>
          Импорт проекта
        </button>
        <button className="btn primary" onClick={() => void create()}>
          + Новый проект
        </button>
      </header>
      <section className="start-list">
        <div className="start-row head dim">
          <span />
          <span>Проект</span>
          <span>Изменён</span>
          <span>Длина</span>
          <span>Файлов</span>
          <span />
        </div>
        {list === null && <p className="empty">Загружаю…</p>}
        {list?.length === 0 && <p className="empty">Проектов пока нет</p>}
        {list?.map((pr) => pr.broken ? (
          <div key={pr.id} className="start-row broken">
            <span className="start-cover" />
            <span className="start-name">{pr.name}</span>
            <span className="start-broken">{pr.broken === 'newer' ? 'Сделан в более новой Бобине, обнови приложение' : pr.broken === 'restorable' ? 'Файл проекта повреждён, есть запасная копия' : 'Файл проекта повреждён, копии нет'}</span>
            <span className="start-actions">
              {pr.broken === 'restorable' && (
                <button className="link" onClick={() => void act(() => window.api.restoreProject(pr.id), `Проект «${pr.name}» восстановлен из запасной копии`)}>
                  Восстановить
                </button>
              )}
              <button
                className="link"
                onClick={() => {
                  if (window.confirm(`Удалить ${pr.broken === 'newer' ? '' : 'повреждённый '}проект «${pr.name}»${pr.broken === 'restorable' ? ' вместе с запасной копией' : ''}? Сами видеофайлы останутся на диске`)) void act(() => window.api.deleteProject(pr.id))
                }}
              >
                Удалить
              </button>
            </span>
          </div>
        ) : (
          <div key={pr.id} className="start-row" onClick={() => p.onOpen(pr.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && p.onOpen(pr.id)}>
            <span className="start-cover">{covers[pr.id] && <img src={window.api.mediaUrl(covers[pr.id] as string)} alt="" draggable={false} />}</span>
            <span className="start-name">{pr.name}</span>
            <span className="dim mono">{pr.updatedAt ? new Date(pr.updatedAt).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—'}</span>
            <span className="dim mono">{fmtTime(pr.duration).replace(/\.\d+$/, '')}</span>
            <span className="dim mono">{pr.files}</span>
            <span className="start-actions" onClick={(e) => e.stopPropagation()}>
              <button className="link" onClick={() => void act(() => window.api.duplicateProject(pr.id))}>
                Копия
              </button>
              <button className="link" onClick={() => void act(async () => (await window.api.exportProjectFile(pr.id)) ?? undefined, 'Файл проекта сохранён')}>
                В файл
              </button>
              <button
                className="link"
                onClick={() => {
                  if (window.confirm(`Удалить проект «${pr.name}»? Сами видеофайлы останутся на диске`)) void act(() => window.api.deleteProject(pr.id))
                }}
              >
                Удалить
              </button>
            </span>
          </div>
        ))}
        {note && <p className="hint">{note}</p>}
      </section>
    </main>
  )
}

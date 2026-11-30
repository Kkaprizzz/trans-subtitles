/** Кнопка «YouTube» в шапке рядом с «Экспортом»: каналы с галочками, вход в новый аккаунт, окно публикации. */
import { useEffect, useRef, useState } from 'react'
import { errorText as clean } from '../../../shared/errors'
import type { SettingsSection } from './SettingsDialog'
import { setYt, useYt } from './ytStore'

interface Props {
  onOpenSettings(section: SettingsSection): void
  onOpenPublish(): void
}

export default function YoutubeMenu(p: Props): React.JSX.Element {
  const yt = useYt()
  const [open, setOpen] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', down)
      window.removeEventListener('keydown', key)
    }
  }, [open])

  const accounts = yt?.accounts ?? []
  const picked = accounts.filter((a) => a.selected).length
  const hasKeys = !!yt && yt.clientId !== '' && yt.hasSecret

  const connect = async (): Promise<void> => {
    setErr(null)
    setConnecting(true)
    try {
      setYt(await window.api.ytConnect())
    } catch (e) {
      const m = clean(e)
      if (m !== 'Отменено') setErr(m)
    } finally {
      setConnecting(false)
    }
  }
  const select = (id: string, selected: boolean): void => void window.api.ytSelect(id, selected).then(setYt, (e) => setErr(clean(e)))

  return (
    <div className="yt-root" ref={root}>
      <button className={`btn yt-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="true" aria-expanded={open} title="Каналы YouTube для публикации после экспорта">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="6" width="18" height="12" rx="3.5" />
          <path d="M10.5 9.5v5l4-2.5z" />
        </svg>
        YouTube{picked > 0 ? ` · ${picked}` : ''}
      </button>
      {open && (
        <div className="yt-drop" role="menu">
          {!hasKeys ? (
            <>
              <p className="dim">Чтобы публиковать, нужны ключи вашего проекта Google Cloud: их вставляют один раз.</p>
              <button className="mb-item" onClick={() => (setOpen(false), p.onOpenSettings('youtube'))}>
                <span>Открыть Настройки → YouTube</span>
              </button>
            </>
          ) : (
            <>
              {accounts.length === 0 && <p className="dim">Каналов пока нет. Подключите первый.</p>}
              {accounts.map((a) => (
                <label key={a.id} className="yt-acct">
                  <input type="checkbox" checked={a.selected} onChange={(e) => select(a.id, e.target.checked)} />
                  {a.avatar ? <img src={a.avatar} alt="" /> : <i aria-hidden="true">{a.title.slice(0, 1).toUpperCase()}</i>}
                  <span>{a.title}</span>
                </label>
              ))}
              {accounts.length > 0 && <p className="yt-hint dim">Отмеченные каналы: после экспорта сразу откроется окно публикации.</p>}
              <div className="mb-sep" />
              {connecting ? (
                <button className="mb-item" onClick={() => void window.api.ytCancelConnect()}>
                  <span>Жду браузер… Отменить</span>
                </button>
              ) : (
                <button className="mb-item" onClick={() => void connect()}>
                  <span>Добавить аккаунт…</span>
                </button>
              )}
              {err && <p className="hint warn yt-err">{err}</p>}
            </>
          )}
          <div className="mb-sep" />
          <button className="mb-item" onClick={() => (setOpen(false), p.onOpenPublish())}>
            <span>Окно публикации…</span>
          </button>
          {hasKeys && (
            <button className="mb-item" onClick={() => (setOpen(false), p.onOpenSettings('youtube'))}>
              <span>Настройки YouTube…</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

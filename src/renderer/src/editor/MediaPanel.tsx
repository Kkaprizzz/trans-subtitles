/** Левая панель: «Медиа» (файлы проекта), «Баннеры» (общая библиотека), «Эффекты», «Текст», «Фигуры». Щелчок по файлу — просмотр, на таймлайн — только перетаскиванием. */
import { TRANS_MIME, TRANSITIONS, type TransitionType } from '../../../shared/transitions'
import { memo, useState } from 'react'
import { ANIM_TYPES, EFFECT_MIME, EFFECTS, FILTER_TYPES, type EffectType } from '../../../shared/effects'
import { PLATE_STYLES } from '../../../shared/plate'
import type { MediaRef } from '../../../shared/project'
import { SHAPE_KINDS, type ShapeKind } from '../../../shared/shape'
import type { BannerEntry } from '../../../shared/types'
import type { DlTask } from '../../../shared/download'
import { fmtBytes, fmtTime } from '../format'
import { BANNER_MIME, MEDIA_MIME, SHAPE_MIME } from './Tracks'
import { beginDrag, endDrag } from './dragState'
import type { ViewFile } from './FileView'
import { Icon } from '../phone/ui'

export type LeftTab = 'media' | 'banners' | 'fx' | 'trans' | 'text' | 'shapes'

interface Props {
  media: MediaRef[]
  thumbs: Record<string, string>
  missing: Set<string>
  /** id файла -> доля готовности копии для предпросмотра (нет ключа — не нужна или готова) */
  previewing: Record<string, number>
  usedIds: Set<string>
  onImport(): void
  /** скачать по ссылке: открыть окно */
  onDownload(): void
  /** режим «Телефон» */
  onPhone(): void
  /** идущие и упавшие загрузки этого проекта, картинки их превью, отмена / убрать */
  downloads: DlTask[]
  dlThumbs: Record<string, string>
  onDlCancel(id: string): void
  onRemove(id: string): void
  /** пропавший файл: выбрать новый на его место */
  onRelink(id: string): void
  tab: LeftTab
  onTab(t: LeftTab): void
  /** щелчок по файлу: показать его в главном окне просмотра */
  onView(f: ViewFile): void
  viewingPath: string | null
  /** библиотека баннеров */
  banners: BannerEntry[]
  bannerThumbs: Record<string, string>
  onBannerAdd(): void
  onBannerRemove(id: string): void
  onBannerRename(id: string, name: string): void
  /** щелчок по карточке фигуры: поставить на курсор */
  onShape(kind: ShapeKind): void
  /** карточка перехода: щелчок — на выделенный стык */
  onTransition(type: TransitionType): void
  /** щелчок по карточке стиля надписи: поставить на курсор */
  onText(styleId: string): void
  /** щелчок по карточке эффекта: наложить на выделенные куски */
  onEffect(t: EffectType): void
}

const TABS: Array<{ id: LeftTab; label: string; d: string }> = [
  { id: 'media', label: 'Медиа', d: 'M3 6h13v12H3zM16 10l5-3v10l-5-3' },
  { id: 'banners', label: 'Баннеры', d: 'M3 7h18v10H3zM7 12h6M7 15h3' },
  { id: 'fx', label: 'Эффекты', d: 'M12 3l1.8 4.7L18.5 9l-4.7 1.8L12 15.5l-1.8-4.7L5.5 9l4.7-1.8zM18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z' },
  { id: 'trans', label: 'Переходы', d: 'M3 7h8v10H3zM13 7h8v10h-8zM11 12h2' },
  { id: 'text', label: 'Текст', d: 'M5 6h14M12 6v13M9 19h6' },
  { id: 'shapes', label: 'Фигуры', d: 'M4 4h9v9H4zM15 11a4.5 4.5 0 100 9 4.5 4.5 0 000-9z' }
]

/** Подпись состояния загрузки под названием. */
function dlStatusText(t: DlTask): string {
  if (t.status === 'error') return t.error ?? 'Не скачалось'
  if (t.status === 'queued') return t.error ? `Повторю через пару секунд · ${t.error}` : 'Ждёт очереди'
  if (t.stage === 'post') return 'Собираю файл…'
  if (t.stage === 'wait') return 'Файл занят другой программой (антивирус?), жду…'
  const parts = [`${Math.round(t.value * 100)}%`]
  if (t.speed) parts.push(`${fmtBytes(t.speed)}/с`)
  if (t.eta) parts.push(`ещё ${fmtTime(t.eta).replace(/\.\d+$/, '')}`)
  return parts.join(' · ')
}

/** Строка загрузки в «Медиа»: пока файл качается, он здесь; готовый становится обычным файлом библиотеки. */
function DownloadRow(p: { t: DlTask; thumb?: string; onCancel(id: string): void }): React.JSX.Element {
  const { t } = p
  const failed = t.status === 'error'
  return (
    <li className={`media-row dl-row${failed ? ' failed' : ''}`} title={`${t.title} · ${t.label}\n${t.url}`}>
      <div className="media-thumb">
        {p.thumb ? (
          <img src={p.thumb} alt="" draggable={false} />
        ) : (
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
          </svg>
        )}
      </div>
      <div className="media-meta">
        <span className="media-name">
          {t.title} · {t.label}
        </span>
        <span className={`mono ${failed ? 'dl-err' : 'dim'}`}>{dlStatusText(t)}</span>
      </div>
      <button className="media-x on" onClick={() => p.onCancel(t.id)} title={failed ? 'Убрать' : 'Отменить загрузку'} aria-label={failed ? 'Убрать' : 'Отменить загрузку'}>
        ×
      </button>
      {!failed && (
        <span className="dl-bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${t.status === 'active' ? t.value : 0})` }} />
        </span>
      )}
    </li>
  )
}

/** Значок фигуры для карточки. */
function ShapeGlyph({ kind }: { kind: ShapeKind }): React.JSX.Element {
  const c = 'currentColor'
  return (
    <svg viewBox="0 0 46 34" width="46" height="34" aria-hidden="true">
      {kind === 'rect' && <rect x="8" y="7" width="30" height="20" fill={c} />}
      {kind === 'round' && <rect x="8" y="7" width="30" height="20" rx="7" fill={c} />}
      {kind === 'circle' && <ellipse cx="23" cy="17" rx="11" ry="11" fill={c} />}
      {kind === 'line' && <path d="M8 22 38 12" stroke={c} strokeWidth="3" strokeLinecap="round" />}
      {kind === 'arrow' && (
        <>
          <path d="M8 24 32 13" stroke={c} strokeWidth="3" />
          <path d="M28 8l11 4-7 9z" fill={c} />
        </>
      )}
      {kind === 'frame' && <rect x="9" y="8" width="28" height="18" fill="none" stroke={c} strokeWidth="2.5" />}
    </svg>
  )
}

/** Карточка баннера: превью на шахматке, длительность, название (двойной щелчок — переименовать), убрать из списка. */
function BannerRow(p: {
  b: BannerEntry
  thumb?: string
  viewing: boolean
  onView(f: ViewFile): void
  onRemove(id: string): void
  onRename(id: string, name: string): void
}): React.JSX.Element {
  const { b } = p
  const [edit, setEdit] = useState<string | null>(null)
  const commit = (): void => {
    if (edit !== null && edit.trim() && edit.trim() !== b.name) p.onRename(b.id, edit.trim())
    setEdit(null)
  }
  return (
    <li
      className={`media-row banner-row${b.missing ? ' lost' : ''}${p.viewing ? ' viewing' : ''}`}
      draggable={!b.missing}
      onDragStart={(e) => beginDrag(e, BANNER_MIME, { kind: 'banner', id: b.id, label: b.name })}
      onDragEnd={endDrag}
      onClick={() => !b.missing && p.onView(b)}
      title={b.missing ? `Файл не найден: ${b.path}` : `${b.path}\nЩелчок — просмотр, перетащи на таймлайн`}
    >
      <div className="media-thumb checker">
        {p.thumb && <img src={window.api.mediaUrl(p.thumb)} alt="" draggable={false} />}
        <span className="media-dur mono">{fmtTime(b.duration).replace(/\.\d+$/, '')}</span>
      </div>
      <div className="media-meta">
        {edit === null ? (
          <span className="media-name" onDoubleClick={() => setEdit(b.name)}>
            {b.name}
          </span>
        ) : (
          <input
            className="media-rename"
            autoFocus
            value={edit}
            onChange={(e) => setEdit(e.target.value)}
            onBlur={commit}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') commit()
              if (e.key === 'Escape') setEdit(null)
            }}
          />
        )}
        <span className="dim mono">{b.missing ? 'файл не найден' : `${b.width ? `${b.width}×${b.height}` : ''}${b.hasAlpha ? ' · прозрачный' : ''}${b.hasAudio ? ' · звук' : ''}`}</span>
      </div>
      <button
        className="media-x"
        onClick={(e) => {
          e.stopPropagation()
          p.onRemove(b.id)
        }}
        title="Убрать из библиотеки (файл не удаляется)"
        aria-label="Убрать из библиотеки"
      >
        ×
      </button>
    </li>
  )
}

function MediaPanel(p: Props): React.JSX.Element {
  return (
    <aside className="media-panel">
      {/* колонка вкладок слева: значок и подпись под ним */}
      <nav className="side-tabs" role="tablist" aria-orientation="vertical">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={p.tab === t.id} className={p.tab === t.id ? 'on' : ''} onClick={() => p.onTab(t.id)}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={t.d} />
            </svg>
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
      <div className="media-body">
      <div className="pane-head">
        <span>{TABS.find((t) => t.id === p.tab)?.label}</span>
        {p.tab === 'media' && (
          <span className="pane-btns">
            <button className="btn icon small" onClick={p.onPhone} title="Телефон: ролик с экрана айфона с Telegram" aria-label="Телефон">
              <Icon name="phone" size={16} />
            </button>
            <button className="btn small" onClick={p.onDownload} title="Скачать видео или музыку по ссылке">
              Скачать
            </button>
            <button className="btn small" onClick={p.onImport} title="Или перетащи файлы в окно">
              + Импорт
            </button>
          </span>
        )}
        {p.tab === 'banners' && (
          <button className="btn small" onClick={p.onBannerAdd} title="Или перетащи файлы в окно">
            + Добавить
          </button>
        )}
      </div>
      {p.tab === 'trans' && (
        <ul className="fx-list">
          {TRANSITIONS.map((t) => (
            <li
              key={t.id}
              className="fx-card"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(TRANS_MIME, t.id)
                e.dataTransfer.effectAllowed = 'copy'
              }}
              onClick={() => p.onTransition(t.id)}
              title="Щелчок — на выделенный стык, или перетащи на стык кусков"
            >
              <span className={`fx-swatch tr-${t.id}`} />
              <span className="fx-meta">
                <span className="fx-name">{t.label}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {p.tab === 'shapes' && (
        <ul className="fx-list">
          {SHAPE_KINDS.map((k) => (
            <li
              key={k.id}
              className="fx-card"
              draggable
              onDragStart={(e) => beginDrag(e, SHAPE_MIME, { kind: 'shape', id: k.id, label: k.title })}
              onDragEnd={endDrag}
              onClick={() => p.onShape(k.id)}
              title="Щёлкни — поставить на курсор, или перетащи на таймлайн"
            >
              <span className="fx-swatch shape-sw">
                <ShapeGlyph kind={k.id} />
              </span>
              <span className="fx-meta">
                <span className="fx-name">{k.title}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {p.tab === 'banners' && (
        <ul className="media-list">
          {p.banners.length === 0 && <li className="empty">Перетащи файлы сюда</li>}
          {p.banners.map((b) => (
            <BannerRow key={b.id} b={b} thumb={p.bannerThumbs[b.id]} viewing={p.viewingPath === b.path} onView={p.onView} onRemove={p.onBannerRemove} onRename={p.onBannerRename} />
          ))}
        </ul>
      )}
      {p.tab === 'text' && (
        <ul className="fx-list">
          {PLATE_STYLES.map((st) => (
            <li key={st.id} className="fx-card" onClick={() => p.onText(st.id)} title="Поставить надпись на курсор">
              <span className="fx-swatch text-sw" style={{ fontWeight: st.plate.weight, WebkitTextStroke: st.plate.strokeOn ? '1px #000' : undefined }}>
                Аа
              </span>
              <span className="fx-meta">
                <span className="fx-name">{st.title}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {p.tab === 'fx' && (
        <div className="fx-scroll">
          {[
            { title: 'Фильтры', types: FILTER_TYPES },
            { title: 'Анимации', types: ANIM_TYPES }
          ].map((g) => (
            <div key={g.title}>
              <div className="fx-group">{g.title}</div>
              <ul className="fx-list">
                {g.types.map((t) => (
                  <li
                    key={t}
                    className="fx-card"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(EFFECT_MIME, t)
                      e.dataTransfer.effectAllowed = 'copy'
                    }}
                    onClick={() => p.onEffect(t)}
                    title="Щелчок — на выделенное, или перетащи на кусок"
                  >
                    <span className={`fx-swatch ${t}`} />
                    <span className="fx-meta">
                      <span className="fx-name">{EFFECTS[t].title}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      <ul className="media-list" hidden={p.tab !== 'media'}>
        {p.media.length === 0 && p.downloads.length === 0 && <li className="empty">Перетащи файлы сюда</li>}
        {p.downloads.map((t) => (
          <DownloadRow key={t.id} t={t} thumb={p.dlThumbs[t.id]} onCancel={p.onDlCancel} />
        ))}
        {p.media.map((m) => {
          const lost = p.missing.has(m.path)
          const prog = p.previewing[m.id]
          return (
            <li
              key={m.id}
              className={`media-row${lost ? ' lost' : ''}${p.viewingPath === m.path ? ' viewing' : ''}`}
              draggable={!lost}
              onDragStart={(e) => beginDrag(e, MEDIA_MIME, { kind: 'media', id: m.id, label: m.name })}
              onDragEnd={endDrag}
              onClick={() => !lost && p.onView(m)}
              title={lost ? `Файл не найден: ${m.path}` : `${m.path}\nЩелчок — просмотр, перетащи на таймлайн`}
            >
              <div className="media-thumb">
                {m.hasVideo && p.thumbs[m.id] ? (
                  <img src={window.api.mediaUrl(p.thumbs[m.id])} alt="" draggable={false} />
                ) : (
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                    {m.hasVideo ? <path d="M3 6h13v12H3zM16 10l5-3v10l-5-3" /> : <path d="M9 18V6l10-2v12M9 18a3 3 0 11-3-3 3 3 0 013 3zM19 16a3 3 0 11-3-3 3 3 0 013 3z" />}
                  </svg>
                )}
                <span className="media-dur mono">{fmtTime(m.duration).replace(/\.\d+$/, '')}</span>
              </div>
              <div className="media-meta">
                <span className="media-name">
                  {p.usedIds.has(m.id) && (
                    <svg className="media-used" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-label="На таймлайне">
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  )}
                  {m.name}
                </span>
                <span className="dim mono">
                  {lost
                    ? 'файл не найден'
                    : prog !== undefined
                      ? `копия для просмотра ${Math.round(prog * 100)}%`
                      : m.hasVideo && m.width
                        ? `${m.width}×${m.height}${m.fps ? ` · ${Math.round(m.fps)} fps` : ''}`
                        : 'звук'}
                </span>
                {lost && (
                  <button
                    className="btn small media-relink"
                    onClick={(e) => {
                      e.stopPropagation()
                      p.onRelink(m.id)
                    }}
                  >
                    Найти файл…
                  </button>
                )}
              </div>
              {!p.usedIds.has(m.id) && (
                <button className="media-x" onClick={() => p.onRemove(m.id)} title="Убрать из проекта" aria-label="Убрать из проекта">
                  ×
                </button>
              )}
            </li>
          )
        })}
      </ul>
      </div>
    </aside>
  )
}

export default memo(MediaPanel)

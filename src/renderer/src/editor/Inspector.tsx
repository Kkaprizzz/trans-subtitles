/** Инспектор: свойства выделенного куска или, если ничего не выделено, — проекта. */
import { createContext, memo, useContext, useEffect, useRef, useState } from 'react'
import { clipSpeech, clipCanvas, clipLengthIn, clipStyleFor, deleteClip, isPortrait, patchClip, patchLook, placement } from '../../../shared/cut'
import { clipSpeed } from '../../../shared/clipPace'
import { errorText } from '../../../shared/errors'
import { hasKeys, KEY_PROPS, type KeyProp } from '../../../shared/anim'
import { EFFECTS, type Effect } from '../../../shared/effects'
import { FONTS, fontById } from '../../../shared/fonts'
import { FRAME_LIMITS, isDefaultFrame, type FrameKey } from '../../../shared/frame'
import { MAX_PLATE_TEXT, PLATE_LIMITS, plateLabel, type Plate } from '../../../shared/plate'
import { SHAPE_LIMITS, shapeLabel } from '../../../shared/shape'
import { canHaveEffects, canLoop, setLoop, MAX_FREEZE, clampSpeed, clearFace, disableKeys, enableKeys, frameValueAt, hasFrameCrop, patchEffect, patchFrame, patchPlate, patchShape, removeEffect, resetFrame, hasSound, setBaseVolume, setFreezeLength, setPropAt, setSpeed, SPEED_PRESETS, toggleFlip } from '../../../shared/mix'
import { itemDur, itemEnd, LOOK_RANGES, mediaOf, projectDuration, subsOf, trackName, trackOf, trimItem, unlinkSubs, type Clip, type ClipLook, type Item, type Project } from '../../../shared/project'
import StylePanel from '../StylePanel'
import AudioRows from './AudioRows'
import { MAX_GAIN } from '../../../shared/audio'
import { TRANSITION_DUR, TRANSITIONS, type Join, type TransitionType } from '../../../shared/transitions'
import { MARKER_PALETTE } from './Tracks'
import { fmtTime } from '../format'

interface Props {
  project: Project
  selected: string[]
  /** время курсора, если у выделенного куска есть ключи (поля идут за курсором); иначе −1 */
  time: number
  /** время курсора прямо сейчас (для ромбиков и правок) */
  getTime(): number
  onCommit(next: Project, key?: string): void
  onSeek(t: number): void
  /** открыть окошко метки на таймлайне */
  onMarkerPop(id: string | null): void
  /** выбранная рамка клипа (тогда показываем её свойства) */
  /** сообщение пользователю (почему не вышло) */
  onMessage(msg: string): void
  /** открыть окно «Следить за лицом» для куска */
  onFace(itemId: string): void
  clip: Clip | null
  /** правка общего проекта по его последнему состоянию (ответ ИИ пришёл позже, а проект за это время правили) */
  updateMain?: UpdateMain
  /** у неоткрытого клипа открыта вкладка «Вид»/«Субтитры» или тронули «Кроп/Сдвиг»: плеер показывает кадр клипа */
  onClipPreview?(on: boolean): void
  /** открыт мини-таймлайн клипа: «проект» здесь — сам клип (название, кадр, вид), частота кадров общая и не меняется. project — общий проект, onCommit правит его */
  clipEdit?: { project: Project; clip: Clip; onCommit(next: Project, key?: string): void } | null
  clipPace: ClipPace
  onFocusClip(id: string): void
  onClipGone(): void
  /** выбранный стык и действия над его переходом */
  join: Join | null
  onJoinType(type: TransitionType): void
  onJoinDuration(dur: number): void
  onJoinRemove(): void
  /** автолинии громкости куска: выровнять голос, приглушить под речь */
  onAutoLevel(itemId: string, strength: number): void
  onDuck(itemId: string, level: number, smooth: number): void
  audioBusy: boolean
}

/** Скорость и зеркало клипа целиком. setSpeed возвращает, сменилась ли скорость. */
export interface ClipPace {
  mirrored(c: Clip): boolean
  setSpeed(id: string, v: number): boolean
  setMirror(id: string, on: boolean): void
}

/** Правка общего проекта по его последнему состоянию: fn получает проект, null — ничего не менять. */
export type UpdateMain = (fn: (p: Project) => Project | null) => void

export const CANVASES = [
  { id: '1920x1080', label: '16:9 · 1920×1080' },
  { id: '1080x1920', label: '9:16 · 1080×1920' },
  { id: '1080x1080', label: '1:1 · 1080×1080' },
  { id: '1080x1350', label: '4:5 · 1080×1350' },
  { id: '1280x720', label: '16:9 · 1280×720' },
  { id: '3840x2160', label: '16:9 · 3840×2160' }
]
const FPS = [24, 25, 30, 50, 60]

/** Правая колонка: свойства выделенного или список клипов. Переключатель стоит в шапке каждой из панелей. */
export type RightTab = 'insp' | 'clips'
export const RightTabCtx = createContext<{ tab: RightTab; set(t: RightTab): void; clips: number } | null>(null)
export function RightSwitch(): React.JSX.Element | null {
  const c = useContext(RightTabCtx)
  if (!c) return null
  return (
    <div className="rt-switch" role="tablist" aria-label="Правая панель">
      <button role="tab" aria-selected={c.tab === 'insp'} className={c.tab === 'insp' ? 'on' : ''} onClick={() => c.set('insp')}>
        Инспектор
      </button>
      <button role="tab" aria-selected={c.tab === 'clips'} className={c.tab === 'clips' ? 'on' : ''} onClick={() => c.set('clips')}>
        Клипы{c.clips > 0 ? <i>{c.clips}</i> : null}
      </button>
    </div>
  )
}

const parseTags = (text: string): string[] =>
  [...new Set(text.split(/[\s,]+/).map((x) => x.replace(/^#+/, '').slice(0, 30)).filter(Boolean))].slice(0, 12).map((x) => `#${x}`)

/** Название, описание и хэштеги клипа, кнопка «ИИ предложит». Общие для инспектора и панели «Клипы». */
export function ClipTextFields(p: { project: Project; clip: Clip; onCommit(next: Project, key?: string): void; updateMain?: UpdateMain }): React.JSX.Element {
  const c = p.clip
  const pr = p.project
  const [tags, setTags] = useState(c.hashtags.join(' '))
  // после отмены правки или подсказки ИИ поле берёт теги из проекта; пока набираешь, строка остаётся как есть
  useEffect(() => {
    if (parseTags(tags).join(' ') !== c.hashtags.join(' ')) setTags(c.hashtags.join(' '))
  }, [c.hashtags]) // eslint-disable-line react-hooks/exhaustive-deps
  const patch = (x: Parameters<typeof patchClip>[2], key?: string): void => p.onCommit(patchClip(pr, c.id, x), key)
  const latest = useRef(p)
  latest.current = p
  const [suggesting, setSuggesting] = useState(false)
  const [aiMsg, setAiMsg] = useState<string | null>(null)
  const speech = clipSpeech(pr, c)
  /** ИИ по тексту речи клипа заполняет только пустые поля: написанное руками не трогаем. */
  const suggest = async (): Promise<void> => {
    setAiMsg(null)
    setSuggesting(true)
    try {
      const r = await window.api.suggestMeta(speech)
      // ответ ложится на проект, каким он стал за время ожидания (могли уйти на другой клип и что-то поправить)
      let full = false
      const apply = (m: Project): Project | null => {
        const now = m.clips.find((x) => x.id === c.id)
        if (!now) return null
        const next: Parameters<typeof patchClip>[2] = {}
        if (!now.title.trim()) next.title = r.title.slice(0, 120)
        if (!now.description.trim()) next.description = r.description.slice(0, 1000)
        if (now.hashtags.length === 0) next.hashtags = parseTags(r.hashtags.map((t) => `#${t}`).join(' '))
        if (Object.keys(next).length === 0) {
          full = true
          return null
        }
        return patchClip(m, c.id, next)
      }
      if (latest.current.updateMain) latest.current.updateMain(apply)
      else {
        const next = apply(latest.current.project)
        if (next) latest.current.onCommit(next)
      }
      if (full) setAiMsg('Все поля уже заполнены: ИИ не перезаписывает твой текст. Очисти то, что надо заменить')
    } catch (e) {
      setAiMsg(errorText(e))
    } finally {
      setSuggesting(false)
    }
  }
  return (
    <>
        <label className="insp-col">
          <span>Заголовок</span>
          <input type="text" value={c.title} maxLength={120} placeholder="Название ролика" onChange={(e) => patch({ title: e.target.value }, `ct-${c.id}`)} />
        </label>
        <label className="insp-col">
          <span>Описание</span>
          <textarea rows={3} value={c.description} maxLength={1000} onChange={(e) => patch({ description: e.target.value }, `cd-${c.id}`)} />
        </label>
        <label className="insp-col">
          <span>Хэштеги</span>
          <input
            type="text"
            value={tags}
            placeholder="#лес #подкаст"
            onChange={(e) => {
              setTags(e.target.value)
              patch({ hashtags: parseTags(e.target.value) }, `ch-${c.id}`)
            }}
          />
        </label>
        <div className="insp-link">
          <button className="btn small" onClick={() => void suggest()} disabled={suggesting || !speech.trim()} title={speech.trim() ? 'ИИ заполнит пустые название, описание и теги по тексту этого клипа' : 'У клипа нет распознанного текста: сначала нажми «Субтитры» на видео'}>
            {suggesting ? 'Думаю…' : 'ИИ предложит'}
          </button>
        </div>
        {aiMsg && <p className="hint warn">{aiMsg}</p>}
    </>
  )
}

/** Свойства рамки: тексты для публикации, способ кадрирования в 9:16, участие в экспорте. */
function ClipPanel(p: { project: Project; clip: Clip; pace: ClipPace; onCommit(next: Project, key?: string): void; onSeek(t: number): void; onFocus(id: string): void; onGone(): void; updateMain?: UpdateMain; onPreview?(on: boolean): void }): React.JSX.Element {
  const c = p.clip
  const pr = p.project
  const at = placement(pr, c)
  const media = mediaOf(pr, c.mediaId)
  const [tab, setTab] = useTab('clip', ['clip', 'look', 'subs'])
  // плеер показывает кадр клипа, пока настраиваешь то, что в нём видно: «Вид», «Субтитры», «Кроп/Сдвиг»
  const [touched, setTouched] = useState(false)
  useEffect(() => setTouched(false), [tab])
  const previewOn = tab === 'look' || tab === 'subs' || touched
  const onPreview = useRef(p.onPreview)
  onPreview.current = p.onPreview
  useEffect(() => onPreview.current?.(previewOn), [previewOn])
  useEffect(() => () => onPreview.current?.(false), [])
  const patch = (x: Parameters<typeof patchClip>[2], key?: string): void => {
    if (x.framing !== undefined || x.offsetX !== undefined) setTouched(true)
    p.onCommit(patchClip(pr, c.id, x), key)
  }
  const portraitClip = isPortrait(clipCanvas(c))
  return (
    <Shell
      name={c.title || 'Клип'}
      tabs={[
        { id: 'clip', label: 'Клип' },
        { id: 'look', label: 'Вид' },
        { id: 'subs', label: 'Субтитры' }
      ]}
      tab={tab}
      onTab={setTab}
    >
      {tab === 'look' && <ClipLookTab project={pr} clip={c} onCommit={p.onCommit} />}
      {tab === 'subs' && (
        <StylePanel
          style={clipStyleFor(pr.style, c.look, portraitClip)}
          onChange={(x) => p.onCommit(patchLook(pr, c.id, { style: { ...(c.look?.style ?? {}), ...x } }), `cs-${c.id}-${Object.keys(x).join(',')}`)}
          onReset={() => p.onCommit(patchLook(pr, c.id, { style: null }))}
          portrait={portraitClip}
        />
      )}
      {tab === 'clip' && (
      <>
        <ClipTextFields project={pr} clip={c} onCommit={p.onCommit} updateMain={p.updateMain} />
        <label className="insp-row">
          <span>Формат</span>
          <select
            value={`${clipCanvas(c).w}x${clipCanvas(c).h}`}
            onChange={(e) => {
              const [w, h] = e.target.value.split('x').map(Number)
              if (w && h) patch({ canvas: { w, h } })
            }}
          >
            {!CANVASES.some((k) => k.id === `${clipCanvas(c).w}x${clipCanvas(c).h}`) && <option value={`${clipCanvas(c).w}x${clipCanvas(c).h}`}>{`${clipCanvas(c).w}×${clipCanvas(c).h}`}</option>}
            {CANVASES.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <ClipPaceRows
          clip={c}
          pace={{
            ...p.pace,
            setSpeed: (id, v) => {
              setTouched(true)
              return p.pace.setSpeed(id, v)
            },
            setMirror: (id, on) => {
              setTouched(true)
              p.pace.setMirror(id, on)
            }
          }}
        />
        {!c.seq && (
          <>
            <div className="insp-col">
              <span>Кадр клипа</span>
              <div className="seg" role="radiogroup" aria-label="Способ кадрирования">
                <button role="radio" aria-checked={c.framing === 'crop'} className={c.framing === 'crop' ? 'on' : ''} onClick={() => patch({ framing: 'crop' })}>
                  Кроп
                </button>
                <button role="radio" aria-checked={c.framing === 'fit-blur'} className={c.framing === 'fit-blur' ? 'on' : ''} onClick={() => patch({ framing: 'fit-blur' })}>
                  Целиком на блюре
                </button>
              </div>
            </div>
            {c.framing === 'crop' && (
              <label className="insp-row">
                <span>Сдвиг кадра</span>
                <input type="range" min={0} max={1} step={0.01} value={c.offsetX} onChange={(e) => patch({ offsetX: Number(e.target.value) }, `co-${c.id}`)} />
                <span className="mono">{Math.round(c.offsetX * 100)}%</span>
              </label>
            )}
          </>
        )}
        <label className="check">
          <input type="checkbox" checked={c.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
          <span>Экспортировать этот клип</span>
        </label>
        {c.note && <p className="hint warn">Подсказка ИИ: {c.note}</p>}
        {c.approx && <p className="hint warn">Границы приблизительные: ИИ не нашёл точные слова. Проверь начало и конец.</p>}
        {c.reason && <p className="hint">Почему выбран: {c.reason}</p>}
        <dl className="insp-grid mono">
          <dt>Длина</dt>
          <dd>{clipLengthIn(pr, c).toFixed(1)} с</dd>
          <dt>Из файла</dt>
          <dd>
            {fmtTime(c.start)} – {fmtTime(c.end)}
          </dd>
          <dt>На таймлайне</dt>
          <dd>{at ? `${fmtTime(at.start)} – ${fmtTime(at.end)}` : 'видео убрано'}</dd>
          <dt>Файл</dt>
          <dd title={media?.name}>{media?.name ?? '—'}</dd>
          {c.score !== null && (
            <>
              <dt>Оценка ИИ</dt>
              <dd>{c.score}/10</dd>
            </>
          )}
        </dl>
        <div className="insp-link">
          <button className="btn small" onClick={() => p.onFocus(c.id)}>
            Открыть клип
          </button>
          <button
            className="btn small"
            onClick={() => {
              p.onCommit(deleteClip(pr, c.id))
              p.onGone()
            }}
          >
            Удалить рамку
          </button>
        </div>
      </>
      )}
    </Shell>
  )
}

const LOOK_ROWS: Array<{ key: Exclude<keyof ClipLook, 'style'>; title: string; unit: string; step?: number; max?: number }> = [
  { key: 'blur', title: 'Блюр', unit: '%' },
  { key: 'bw', title: 'Чёрно-белый', unit: '%' },
  { key: 'brightness', title: 'Яркость', unit: '' },
  { key: 'contrast', title: 'Контраст', unit: '' },
  { key: 'saturation', title: 'Насыщенность', unit: '' },
  { key: 'fadeIn', title: 'Из чёрного', unit: 'с', step: 0.1, max: 5 },
  { key: 'fadeOut', title: 'В чёрный', unit: 'с', step: 0.1, max: 5 },
  { key: 'volume', title: 'Громкость', unit: '%' },
  { key: 'bgBlur', title: 'Размытый фон', unit: '%' }
]

/** Вкладка «Вид» клипа: фильтры картинки, появление и исчезновение, громкость. */
export function ClipLookTab(p: { project: Project; clip: Clip; onCommit(next: Project, key?: string): void }): React.JSX.Element {
  const look = p.clip.look ?? {}
  const touched = LOOK_ROWS.some((r) => look[r.key] !== undefined)
  const row = (r: (typeof LOOK_ROWS)[number]): React.JSX.Element => {
    const val = look[r.key] ?? (r.key === 'volume' ? 100 : 0)
    return (
      <label key={r.key} className="fx-param">
        <span>{r.title}</span>
        <input
          type="range"
          min={LOOK_RANGES[r.key][0]}
          max={r.max ?? LOOK_RANGES[r.key][1]}
          step={r.step ?? 1}
          value={val}
          onChange={(e) => p.onCommit(patchLook(p.project, p.clip.id, { [r.key]: Number(e.target.value) }), `cl-${p.clip.id}-${r.key}`)}
          aria-label={r.title}
        />
        <span className="mono fx-val">
          {String(val).replace('.', ',')}
          {r.unit ? (r.unit === '%' ? '%' : ` ${r.unit}`) : ''}
        </span>
      </label>
    )
  }
  const reset = (): void => {
    const blank = Object.fromEntries(LOOK_ROWS.map((r) => [r.key, r.key === 'volume' ? 100 : 0]))
    p.onCommit(patchLook(p.project, p.clip.id, blank))
  }
  return (
    <>
      <h3 className="set-h">Картинка</h3>
      {LOOK_ROWS.slice(0, 5).map(row)}
      <h3 className="set-h">Начало и конец</h3>
      {LOOK_ROWS.slice(5, 7).map(row)}
      <h3 className="set-h">Звук</h3>
      {LOOK_ROWS.slice(7, 8).map(row)}
      <h3 className="set-h">Фон за кадром</h3>
      <p className="hint">Там, где картинка не закрывает кадр: 0 — чёрный, больше — размытая копия видео.</p>
      {LOOK_ROWS.slice(8).map(row)}
      <div className="insp-link">
        <button className="btn small" onClick={reset} disabled={!touched}>
          Сбросить
        </button>
      </div>
    </>
  )
}

/** Громкость выделенных кусков, 0–200%. Кусок с точками на линии громкости ползунок не трогает: его уровень задают точки. */
function VolumeRow(p: { project: Project; ids: string[]; onCommit(next: Project, key?: string): void }): React.JSX.Element | null {
  const items = p.project.items.filter((i) => p.ids.includes(i.id) && hasSound(p.project, i))
  if (items.length === 0) return null
  const flat = items.filter((i) => i.gain.length === 0)
  const levels = [...new Set(flat.map((i) => Math.round(i.volume * 100)))]
  if (flat.length === 0)
    return (
      <div className="fx-param">
        <span>Громкость</span>
        <span className="dim">задана точками на линии</span>
      </div>
    )
  return (
    <label className="fx-param">
      <span>Громкость</span>
      <input
        type="range"
        min={0}
        max={MAX_GAIN * 100}
        step={1}
        value={levels[0]}
        onChange={(e) => p.onCommit(flat.reduce((acc, i) => setBaseVolume(acc, i.id, Number(e.target.value) / 100), p.project), `vol-${p.ids.join(',')}`)}
        onDoubleClick={() => p.onCommit(flat.reduce((acc, i) => setBaseVolume(acc, i.id, 1), p.project))}
        title="Двойной щелчок — вернуть 100%"
        aria-label="Громкость"
      />
      <span className="mono fx-val">{levels.length > 1 ? 'разное' : `${levels[0]}%`}</span>
    </label>
  )
}

/** Поле и кнопки скорости: общие для кусков и клипа целиком. value null — «разное»; onApply возвращает, вышло ли. */
function SpeedField(p: { title: string; value: number | null; sig: string; onApply(v: number): boolean }): React.JSX.Element {
  const shown = p.value === null ? '' : String(p.value)
  const [text, setText] = useState(shown)
  // выделение или значение сменились снаружи — поле показывает актуальное
  const sig = `${p.sig}|${shown}`
  const [seen, setSeen] = useState(sig)
  if (seen !== sig) {
    setSeen(sig)
    setText(shown)
  }
  const apply = (v: number): void => setText(p.onApply(v) ? String(clampSpeed(v)) : shown)
  return (
    <div className="insp-col">
      <span>{p.title}</span>
      <div className="speed-row">
        <input
          type="text"
          inputMode="decimal"
          className="mono"
          value={text}
          placeholder="разное"
          aria-label={`${p.title}, от 0.25 до 4`}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const v = Number(text.replace(',', '.'))
            if (text.trim() === '' || !Number.isFinite(v)) setText(shown)
            else if (p.value === null || Math.abs(v - p.value) > 1e-9) apply(v)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            e.stopPropagation()
          }}
        />
        <span className="dim">×</span>
      </div>
      <div className="speed-presets" role="group" aria-label={`${p.title}, пресеты`}>
        {SPEED_PRESETS.map((v) => (
          <button key={v} className={p.value === v ? 'on' : ''} onClick={() => apply(v)}>
            {v}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Скорость выделенных кусков видео и звука: число 0.25–4× и пресеты; у нескольких разных кусков — «разное». */
function SpeedRow(p: { project: Project; ids: string[]; onCommit(next: Project, key?: string): void; onMessage(msg: string): void }): React.JSX.Element | null {
  const items = p.project.items.filter((i) => p.ids.includes(i.id) && i.kind === 'media')
  // после скорости клипа у куска бывает 1,425×: лишние знаки не показываем
  const speeds = [...new Set(items.map((i) => Math.round(i.speed * 1000) / 1000))]
  if (items.length === 0) return null
  const apply = (v: number): boolean => {
    const r = setSpeed(p.project, items.map((i) => i.id), v)
    if (r.error) p.onMessage(r.error)
    else p.onCommit(r.p)
    return !r.error
  }
  return <SpeedField title={`Скорость${speeds.length > 1 ? ' · у кусков разная' : ''}`} value={speeds.length === 1 ? speeds[0] : null} sig={p.ids.join(',')} onApply={apply} />
}

/** Скорость и зеркало клипа целиком; баннеры из библиотеки они не трогают (clipPace.ts). */
function ClipPaceRows(p: { clip: Clip; pace: ClipPace }): React.JSX.Element {
  const c = p.clip
  const mirrored = p.pace.mirrored(c)
  return (
    <>
      <SpeedField title="Скорость клипа" value={clipSpeed(c)} sig={c.id} onApply={(v) => p.pace.setSpeed(c.id, v)} />
      <button className={`btn loop-btn${mirrored ? ' on' : ''}`} aria-pressed={mirrored} onClick={() => p.pace.setMirror(c.id, !mirrored)}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v18M10 7l-6 5 6 5zM14 7l6 5-6 5z" />
        </svg>
        Зеркало клипа
      </button>
    </>
  )
}

/** Переключатель «Цикл»: отрезок куска повторяется по кругу, и кусок тянется на любую длину. */
function LoopRow(p: { project: Project; ids: string[]; onCommit(next: Project, key?: string): void; onMessage(msg: string): void }): React.JSX.Element | null {
  const items = p.project.items.filter((i) => p.ids.includes(i.id) && canLoop(p.project, i))
  if (items.length === 0) return null
  const on = items.every((i) => i.loop)
  const toggle = (): void => {
    const r = setLoop(p.project, items.map((i) => i.id), !on)
    if (r.error) p.onMessage(r.error)
    else p.onCommit(r.p)
  }
  return (
    <button className={`btn loop-btn${on ? ' on' : ''}`} aria-pressed={on} onClick={toggle}>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17 3l3 3-3 3M20 6H8a4 4 0 00-4 4v1M7 21l-3-3 3-3M4 18h12a4 4 0 004-4v-1" />
      </svg>
      Цикл
    </button>
  )
}

const FREEZE_PRESETS = [1, 2, 3, 5, 10]

/** Длительность стоп-кадра: длиннее свободного места до соседа справа он не станет. */
function FreezeRow(p: { project: Project; item: Item; onCommit(next: Project, key?: string): void; onMessage(msg: string): void }): React.JSX.Element {
  const len = Math.round((p.item.out - p.item.in) * 100) / 100
  const [text, setText] = useState(String(len))
  const [seen, setSeen] = useState(len)
  if (seen !== len) {
    setSeen(len)
    setText(String(len))
  }
  const apply = (v: number): void => {
    const r = setFreezeLength(p.project, p.item.id, v)
    if (r.error) return p.onMessage(r.error)
    const got = r.p.items.find((i) => i.id === p.item.id)
    if (got && v <= MAX_FREEZE && got.out - got.in < v - 0.005) p.onMessage('Дальше стоит другой кусок: отодвинь его, чтобы сделать стоп-кадр длиннее')
    setText(String(len))
    if (r.p !== p.project) p.onCommit(r.p)
  }
  return (
    <div className="insp-col">
      <span>Длительность стоп-кадра, с</span>
      <div className="speed-row">
        <input
          type="text"
          inputMode="decimal"
          className="mono"
          value={text}
          aria-label="Длительность стоп-кадра, секунды"
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const v = Number(text.replace(',', '.'))
            if (!Number.isFinite(v) || v <= 0) setText(String(len))
            else if (Math.abs(v - len) > 1e-9) apply(v)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            e.stopPropagation()
          }}
        />
      </div>
      <div className="speed-presets" role="group" aria-label="Длительность, пресеты">
        {FREEZE_PRESETS.map((v) => (
          <button key={v} className={len === v ? 'on' : ''} onClick={() => apply(v)}>
            {v}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Короткое значение эффекта для свёрнутой строки: «слева · 0,5 с», «50%». */
function effectSummary(e: Effect): string {
  const info = EFFECTS[e.type]
  const parts: string[] = []
  for (const pr of info.params) {
    const v = e.values[pr.key] ?? pr.default
    if (pr.shown && !pr.shown(e.values)) continue
    if (pr.options) parts.push(pr.options[v]?.toLowerCase() ?? '')
    else if ((e.type === 'color' || pr.short) && v === pr.default) continue
    else parts.push(`${pr.short ? `${pr.short} ` : ''}${fmtNum(v)}${pr.unit ? (pr.unit === '%' ? '%' : ` ${pr.unit}`) : ''}`)
  }
  return parts.filter(Boolean).join(' · ') || 'по умолчанию'
}

/**
 * Эффекты или анимации куска свёрнутыми строками: глаз «вкл/выкл», название, значение кратко, ×. Щелчок по строке раскрывает
 * настройки; раскрыта одна строка за раз.
 */
function EffectRows(p: { project: Project; item: Item; anim: boolean; onCommit(next: Project, key?: string): void }): React.JSX.Element {
  const [open, setOpen] = useState<string | null>(null)
  const list = p.item.effects.filter((e) => !!EFFECTS[e.type].anim === p.anim)
  return (
    <div className="fxr-list">
      {list.length === 0 && <p className="dim fx-none">Пока нет: вкладка «Эффекты» слева в панели медиа</p>}
      {list.map((e) => {
        const info = EFFECTS[e.type]
        const isOpen = open === e.id
        return (
          <div key={e.id} className={`fxr${e.on ? '' : ' off'}${isOpen ? ' open' : ''}`}>
            <div className="fxr-head">
              <button className="fx-eye" aria-pressed={!e.on} title={e.on ? 'Выключить' : 'Включить'} onClick={() => p.onCommit(patchEffect(p.project, p.item.id, e.id, { on: !e.on }))}>
                {e.on ? '●' : '○'}
              </button>
              <button className="fxr-main" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : e.id)}>
                <span className="fx-title">{info.title}</span>
                <span className="fxr-sum mono">{effectSummary(e)}</span>
              </button>
              <button className="fx-del" title="Убрать" aria-label="Убрать" onClick={() => p.onCommit(removeEffect(p.project, p.item.id, e.id))}>
                ×
              </button>
            </div>
            {isOpen && (
              <div className="fxr-body">
                {info.params.filter((pr) => !pr.shown || pr.shown(e.values)).map((pr) => {
                  const val = e.values[pr.key] ?? pr.default
                  if (pr.options) {
                    return (
                      <div key={pr.key} className="fx-param fx-choice">
                        <span>{pr.title}</span>
                        <div className={`seg${pr.key === 'shape' ? ' two' : ''}`} role="radiogroup" aria-label={`${info.title}: ${pr.title}`}>
                          {pr.options.map((o, i) => (
                            <button key={o} role="radio" aria-checked={val === i} className={val === i ? 'on' : ''} onClick={() => p.onCommit(patchEffect(p.project, p.item.id, e.id, { key: pr.key, value: i }))}>
                              {o}
                            </button>
                          ))}
                        </div>
                      </div>
                    )
                  }
                  return (
                    <label key={pr.key} className="fx-param">
                      <span>{pr.title}</span>
                      <input
                        type="range"
                        min={pr.min}
                        max={pr.max}
                        step={pr.step ?? 1}
                        value={val}
                        onChange={(ev) => p.onCommit(patchEffect(p.project, p.item.id, e.id, { key: pr.key, value: Number(ev.target.value) }), `fx-${e.id}-${pr.key}`)}
                        aria-label={`${info.title}: ${pr.title}`}
                      />
                      <span className="mono fx-val">
                        {fmtNum(val)}
                        {pr.unit ? (pr.unit === '%' ? '%' : ` ${pr.unit}`) : ''}
                      </span>
                    </label>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** Ромбик у поля: включён — свойство меняется по времени (правки ставят ключи), выключен — одно значение на весь кусок. */
function KeyDiamond(p: { on: boolean; title: string; onClick(): void }): React.JSX.Element {
  return (
    <button className={`kf-btn${p.on ? ' on' : ''}`} aria-pressed={p.on} title={p.title} aria-label={p.title} onClick={p.onClick}>
      <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
        <path d="M7 1.4 12.6 7 7 12.6 1.4 7Z" fill={p.on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    </button>
  )
}

const fmtNum = (v: number): string => String(Math.round(v * 100) / 100).replace('.', ',')

interface KeyedProp {
  on: boolean
  onToggle(): void
}

/**
 * Числовое поле: подпись можно тянуть мышью влево-вправо (Shift — медленнее), число вводится руками (Enter/уход из поля),
 * справа ромбик ключевых кадров, если свойство анимируется. slider — ещё и ползунок (масштаб, прозрачность).
 */
function Field(p: {
  title: string
  value: number
  lo: number
  hi: number
  step?: number
  unit?: string
  keyed?: KeyedProp
  slider?: boolean
  onChange(v: number, live: boolean): void
}): React.JSX.Element {
  const [text, setText] = useState(fmtNum(p.value))
  const [seen, setSeen] = useState(p.value)
  if (seen !== p.value) {
    setSeen(p.value)
    setText(fmtNum(p.value))
  }
  const step = p.step ?? 1
  const drag = useRef<{ x: number; v: number } | null>(null)
  const snap = (v: number): number => Math.min(p.hi, Math.max(p.lo, Math.round(v / step) * step))
  return (
    <div className={`fld${p.slider ? ' wide' : ''}${p.keyed ? '' : ' nokf'}`}>
      <span
        className="fld-label"
        title="Потяни влево-вправо; Shift — медленнее"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, v: p.value }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          const k = ((p.hi - p.lo) / 300) * (e.shiftKey ? 0.2 : 1)
          const v = snap(d.v + (e.clientX - d.x) * k)
          if (v !== p.value) p.onChange(v, true)
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {p.title}
      </span>
      {p.slider && <input type="range" className="fld-range" min={p.lo} max={p.hi} step={step} value={Math.min(p.hi, Math.max(p.lo, p.value))} onChange={(e) => p.onChange(Number(e.target.value), true)} aria-label={p.title} />}
      <span className="fld-num">
        <input
          type="text"
          inputMode="decimal"
          className="mono"
          value={text}
          aria-label={`${p.title}, число`}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const v = Number(text.replace(',', '.'))
            if (!Number.isFinite(v)) setText(fmtNum(p.value))
            else if (v !== p.value) p.onChange(v, false)
            else setText(fmtNum(p.value))
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            e.stopPropagation()
          }}
        />
        {p.unit && <i>{p.unit}</i>}
      </span>
      {p.keyed && <KeyDiamond on={p.keyed.on} title={p.keyed.on ? 'Убрать ключевые кадры' : 'Анимировать: ключевые кадры'} onClick={p.keyed.onToggle} />}
    </div>
  )
}

/** Подзаголовок внутри вкладки. */
const Sub = (p: { children: React.ReactNode }): React.JSX.Element => <div className="insp-sub">{p.children}</div>

/** Оболочка инспектора куска: название куска в шапке, вкладки, прокручиваемое тело. */
function Shell(p: { name: string; hint?: string; tabs: Array<{ id: string; label: string; n?: number }>; tab: string; onTab(id: string): void; children: React.ReactNode }): React.JSX.Element {
  return (
    <aside className="inspector">
      <div className="pane-head">
        <span className="insp-name" title={p.hint ?? p.name}>
          {p.name}
        </span>
        <RightSwitch />
      </div>
      <div className="insp-tabs" role="tablist">
        {p.tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={p.tab === t.id} className={p.tab === t.id ? 'on' : ''} onClick={() => p.onTab(t.id)}>
            {t.label}
            {t.n ? <i>{t.n}</i> : null}
          </button>
        ))}
      </div>
      <div className="insp-body">{p.children}</div>
    </aside>
  )
}

/** Открытая вкладка запоминается (отдельно для видео и для надписей и фигур); нет такой у куска — первая. */
function useTab(group: string, ids: string[]): [string, (t: string) => void] {
  const key = `insp-tab-${group}`
  const [saved, setSaved] = useState<string>(() => {
    try {
      return localStorage.getItem(key) ?? ''
    } catch {
      return ''
    }
  })
  const tab = ids.includes(saved) ? saved : ids[0]
  return [
    tab,
    (t) => {
      setSaved(t)
      try {
        localStorage.setItem(key, t)
      } catch {
        /* не страшно */
      }
    }
  ]
}

const isKeyProp = (k: FrameKey): k is KeyProp => (KEY_PROPS as string[]).includes(k)

/** Поля «Кадра», общие для всех кусков с картинкой: масштаб, прозрачность, положение или сдвиг (с ромбиками), зеркало, сброс. cropToo — ещё и кроп. */
function FrameTab(p: { project: Project; item: Item; time: number; getTime(): number; shift: boolean; crop: boolean; onFace?(itemId: string): void; onCommit(next: Project, key?: string): void }): React.JSX.Element {
  const f = p.item.frame
  const id = p.item.id
  const toggle = (k: KeyProp): void => {
    const n = p.item.keys[k].length
    if (n === 0) p.onCommit(enableKeys(p.project, id, k, p.getTime()))
    else if (n === 1 || window.confirm('Убрать все ключевые кадры этого свойства? Останется значение в текущей точке.')) p.onCommit(disableKeys(p.project, id, k, p.getTime()))
  }
  // одно поле кадра: ключи — значение линии в момент курсора; правка идёт через ключи, если они есть
  const fld = (k: FrameKey, title: string, extra: { slider?: boolean; unit?: string } = {}): React.JSX.Element => {
    const keyed = isKeyProp(k) && p.item.keys[k].length > 0
    const value = isKeyProp(k) && keyed ? frameValueAt(p.item, k, p.time) : f[k]
    const [lo, hi] = FRAME_LIMITS[k]
    return (
      <Field
        title={title}
        value={Math.round(value * 100) / 100}
        lo={lo}
        hi={hi}
        unit={extra.unit ?? '%'}
        slider={extra.slider}
        keyed={isKeyProp(k) ? { on: keyed, onToggle: () => toggle(k) } : undefined}
        onChange={(v, live) => p.onCommit(isKeyProp(k) ? setPropAt(p.project, id, k, p.getTime(), v) : patchFrame(p.project, id, { [k]: v }, k), live ? `fr-${id}-${k}` : undefined)}
      />
    )
  }
  return (
    <>
      {fld('scale', 'Масштаб', { slider: true })}
      {fld('opacity', 'Прозрачность', { slider: true })}
      <Sub>{p.shift ? 'Сдвиг' : 'Положение'}</Sub>
      <div className="fld-pair">
        {fld('x', 'X')}
        {fld('y', 'Y')}
      </div>
      <Sub>Зеркало</Sub>
      <div className="seg flip-seg" role="group" aria-label="Зеркало">
        <button className={f.flipH ? 'on' : ''} aria-pressed={f.flipH === 1} onClick={() => p.onCommit(toggleFlip(p.project, [id], 'h').p)} title="Отзеркалить по горизонтали">
          ⇄ Горизонтально
        </button>
        <button className={f.flipV ? 'on' : ''} aria-pressed={f.flipV === 1} onClick={() => p.onCommit(toggleFlip(p.project, [id], 'v').p)} title="Отзеркалить по вертикали">
          ⇅ Вертикально
        </button>
      </div>
      {p.crop && (
        <>
          <Sub>Кроп</Sub>
          <div className="fld-pair">
            {fld('cl', 'Слева')}
            {fld('cr', 'Справа')}
          </div>
          <div className="fld-pair">
            {fld('ct', 'Сверху')}
            {fld('cb', 'Снизу')}
          </div>
        </>
      )}
      {p.onFace && (
        <>
          <Sub>Лицо</Sub>
          <div className="insp-link row">
            <button className="btn small" onClick={() => p.onFace?.(id)} title="Найти лицо на кадре, выбрать щелчком и вести кадр за ним">
              {p.item.face ? 'Пересчитать' : 'Следить за лицом'}
            </button>
            {p.item.face && (
              <button className="btn small" onClick={() => p.onCommit(clearFace(p.project, id))} title="Убрать трек лица (ключи X останутся)">
                Убрать трек
              </button>
            )}
          </div>
          {p.item.face && <span className="dim fx-none">Лицо отслежено · {p.item.face.length} точек</span>}
        </>
      )}
      <div className="insp-link">
        <button className="btn small" disabled={isDefaultFrame(f) && !hasKeys(p.item.keys)} onClick={() => p.onCommit(resetFrame(p.project, id))}>
          Сбросить кадр
        </button>
      </div>
    </>
  )
}

/** Длительность надписи или фигуры, секунды: правка двигает правый край. */
function LenRow(p: { project: Project; item: Item; onCommit(next: Project, key?: string): void }): React.JSX.Element {
  const len = Math.round(itemDur(p.item) * 100) / 100
  return (
    <Field
      title="Длительность"
      value={len}
      lo={0.1}
      hi={60}
      step={0.1}
      unit="с"
      onChange={(v) => p.onCommit(trimItem(p.project, p.item.id, 'end', p.item.start + Math.max(0.1, v)))}
    />
  )
}

/** Надпись: вкладки «Текст», «Кадр», «Анимация». */
function TextPanel(p: { project: Project; item: Item; time: number; getTime(): number; onCommit(next: Project, key?: string): void }): React.JSX.Element | null {
  const pl = p.item.plate
  const anims = p.item.effects.filter((e) => EFFECTS[e.type].anim).length
  const [tab, setTab] = useTab('layer', ['content', 'frame', 'anim'])
  if (!pl) return null
  const id = p.item.id
  const patch = (x: Partial<Plate>, key?: string): void => p.onCommit(patchPlate(p.project, id, x), key)
  const font = fontById(pl.font)
  const L = PLATE_LIMITS
  return (
    <Shell name={plateLabel(pl)} tabs={[{ id: 'content', label: 'Текст' }, { id: 'frame', label: 'Кадр' }, { id: 'anim', label: 'Анимация', n: anims }]} tab={tab} onTab={setTab}>
      {tab === 'content' && (
        <>
          <textarea rows={3} value={pl.text} maxLength={MAX_PLATE_TEXT} aria-label="Текст надписи" onChange={(e) => patch({ text: e.target.value }, `pt-${id}`)} onKeyDown={(e) => e.stopPropagation()} />
          <LenRow project={p.project} item={p.item} onCommit={p.onCommit} />
          <div className="fld-pair">
            <select
              aria-label="Шрифт"
              value={pl.font}
              onChange={(e) => {
                const f = fontById(e.target.value)
                patch({ font: f.id, weight: f.weights.includes(pl.weight) ? pl.weight : (f.weights.find((w) => w >= pl.weight) ?? f.weights[f.weights.length - 1]) })
              }}
            >
              {FONTS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <select aria-label="Начертание" value={pl.weight} onChange={(e) => patch({ weight: Number(e.target.value) })}>
              {font.weights.map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>
          </div>
          <div className="fld-pair">
            <Field title="Размер" value={pl.size} lo={L.size[0]} hi={L.size[1]} step={0.5} unit="%" onChange={(v, live) => patch({ size: v }, live ? `ps-${id}` : undefined)} />
            <label className="fld color-fld">
              <span className="fld-label">Цвет</span>
              <input type="color" value={pl.color} onChange={(e) => patch({ color: e.target.value }, `pc-${id}`)} />
            </label>
          </div>
          <div className="seg" role="radiogroup" aria-label="Выравнивание текста">
            {(['left', 'center', 'right'] as const).map((a) => (
              <button key={a} role="radio" aria-checked={pl.align === a} className={pl.align === a ? 'on' : ''} onClick={() => patch({ align: a })}>
                {a === 'left' ? 'Слева' : a === 'center' ? 'По центру' : 'Справа'}
              </button>
            ))}
          </div>
          <label className="check">
            <input type="checkbox" checked={pl.strokeOn} onChange={(e) => patch({ strokeOn: e.target.checked })} />
            <span>Обводка</span>
          </label>
          {pl.strokeOn && (
            <div className="fld-pair">
              <label className="fld color-fld">
                <span className="fld-label">Цвет</span>
                <input type="color" value={pl.strokeColor} onChange={(e) => patch({ strokeColor: e.target.value }, `psc-${id}`)} />
              </label>
              <Field title="Толщина" value={pl.stroke} lo={L.stroke[0]} hi={L.stroke[1]} unit="%" onChange={(v, live) => patch({ stroke: v }, live ? `pst-${id}` : undefined)} />
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={pl.shadowOn} onChange={(e) => patch({ shadowOn: e.target.checked })} />
            <span>Тень</span>
          </label>
          {pl.shadowOn && (
            <label className="fld color-fld">
              <span className="fld-label">Цвет тени</span>
              <input type="color" value={pl.shadowColor} onChange={(e) => patch({ shadowColor: e.target.value }, `pshc-${id}`)} />
            </label>
          )}
        </>
      )}
      {tab === 'frame' && (
        <>
          <Sub>Положение блока</Sub>
          <div className="fld-pair">
            <Field title="X" value={pl.x} lo={L.x[0]} hi={L.x[1]} step={0.5} unit="%" onChange={(v, live) => patch({ x: v }, live ? `px-${id}` : undefined)} />
            <Field title="Y" value={pl.y} lo={L.y[0]} hi={L.y[1]} step={0.5} unit="%" onChange={(v, live) => patch({ y: v }, live ? `py-${id}` : undefined)} />
          </div>
          <Field title="Ширина" value={pl.width} lo={L.width[0]} hi={L.width[1]} unit="%" onChange={(v, live) => patch({ width: v }, live ? `pw-${id}` : undefined)} />
          <FrameTab project={p.project} item={p.item} time={p.time} getTime={p.getTime} shift crop={false} onCommit={p.onCommit} />
        </>
      )}
      {tab === 'anim' && <EffectRows project={p.project} item={p.item} anim onCommit={p.onCommit} />}
    </Shell>
  )
}

/** Фигура: вкладки «Фигура», «Кадр», «Анимация». */
function ShapePanel(p: { project: Project; item: Item; time: number; getTime(): number; onCommit(next: Project, key?: string): void }): React.JSX.Element | null {
  const sh = p.item.shape
  const anims = p.item.effects.filter((e) => EFFECTS[e.type].anim).length
  const [tab, setTab] = useTab('layer', ['content', 'frame', 'anim'])
  if (!sh) return null
  const id = p.item.id
  const patch = (x: Partial<typeof sh>, key?: string): void => p.onCommit(patchShape(p.project, id, x), key)
  const closed = sh.kind === 'rect' || sh.kind === 'round' || sh.kind === 'circle'
  const L = SHAPE_LIMITS
  return (
    <Shell name={shapeLabel(sh)} tabs={[{ id: 'content', label: 'Фигура' }, { id: 'frame', label: 'Кадр' }, { id: 'anim', label: 'Анимация', n: anims }]} tab={tab} onTab={setTab}>
      {tab === 'content' && (
        <>
          <LenRow project={p.project} item={p.item} onCommit={p.onCommit} />
          <label className="fld color-fld wide">
            <span className="fld-label">Цвет</span>
            <input type="color" value={sh.fill} onChange={(e) => patch({ fill: e.target.value }, `sf-${id}`)} />
          </label>
          {closed && (
            <>
              <label className="check">
                <input type="checkbox" checked={sh.strokeOn} onChange={(e) => patch({ strokeOn: e.target.checked })} />
                <span>Обводка</span>
              </label>
              {sh.strokeOn && (
                <div className="fld-pair">
                  <label className="fld color-fld">
                    <span className="fld-label">Цвет</span>
                    <input type="color" value={sh.strokeColor} onChange={(e) => patch({ strokeColor: e.target.value }, `ssc-${id}`)} />
                  </label>
                  <Field title="Толщина" value={sh.stroke} lo={L.stroke[0]} hi={L.stroke[1]} step={0.1} unit="%" onChange={(v, live) => patch({ stroke: v }, live ? `sst-${id}` : undefined)} />
                </div>
              )}
            </>
          )}
          {sh.kind === 'round' && <Field title="Скругление" value={sh.radius} lo={L.radius[0]} hi={L.radius[1]} unit="%" onChange={(v, live) => patch({ radius: v }, live ? `sr-${id}` : undefined)} />}
          {(sh.kind === 'line' || sh.kind === 'arrow') && <Field title="Толщина" value={sh.thick} lo={L.thick[0]} hi={L.thick[1]} step={0.1} unit="%" onChange={(v, live) => patch({ thick: v }, live ? `sth-${id}` : undefined)} />}
          {sh.kind === 'frame' && <Field title="Толщина" value={sh.stroke} lo={0.1} hi={L.stroke[1]} step={0.1} unit="%" onChange={(v, live) => patch({ stroke: v }, live ? `sst-${id}` : undefined)} />}
        </>
      )}
      {tab === 'frame' && (
        <>
          <Sub>Положение и размер</Sub>
          <div className="fld-pair">
            <Field title="X" value={sh.x} lo={0} hi={100} step={0.5} unit="%" onChange={(v, live) => patch({ x: v }, live ? `sx-${id}` : undefined)} />
            <Field title="Y" value={sh.y} lo={0} hi={100} step={0.5} unit="%" onChange={(v, live) => patch({ y: v }, live ? `sy-${id}` : undefined)} />
          </div>
          <div className="fld-pair">
            <Field title="Ширина" value={sh.w} lo={L.w[0]} hi={100} step={0.5} unit="%" onChange={(v, live) => patch({ w: v }, live ? `sw-${id}` : undefined)} />
            <Field title="Высота" value={sh.h} lo={L.h[0]} hi={100} step={0.5} unit="%" onChange={(v, live) => patch({ h: v }, live ? `sh-${id}` : undefined)} />
          </div>
          <Field title="Поворот" value={sh.rot} lo={L.rot[0]} hi={L.rot[1]} unit="°" onChange={(v, live) => patch({ rot: v }, live ? `srot-${id}` : undefined)} />
          <FrameTab project={p.project} item={p.item} time={p.time} getTime={p.getTime} shift crop={false} onCommit={p.onCommit} />
        </>
      )}
      {tab === 'anim' && <EffectRows project={p.project} item={p.item} anim onCommit={p.onCommit} />}
    </Shell>
  )
}

/** Видео, баннер, стоп-кадр: вкладки «Кусок», «Кадр», «Анимация», «Эффекты». */
function ItemPanel(p: { project: Project; item: Item; time: number; getTime(): number; onCommit(next: Project, key?: string): void; onMessage(msg: string): void; onFace(itemId: string): void; onAutoLevel(itemId: string, strength: number): void; onDuck(itemId: string, level: number, smooth: number): void; audioBusy: boolean }): React.JSX.Element | null {
  const pr = p.project
  const one = p.item
  const m = mediaOf(pr, one.mediaId)
  const track = trackOf(pr, one.trackId)
  const picture = canHaveEffects(pr, one)
  const ids = picture ? ['piece', 'frame', 'anim', 'fx'] : ['piece']
  const [tab, setTab] = useTab('media', ids)
  if (!m) return null
  const anims = one.effects.filter((e) => EFFECTS[e.type].anim).length
  const filters = one.effects.length - anims
  const tabs = [{ id: 'piece', label: 'Кусок' }, ...(picture ? [{ id: 'frame', label: 'Кадр' }, { id: 'anim', label: 'Анимация', n: anims }, { id: 'fx', label: 'Эффекты', n: filters }] : [])]
  return (
    <Shell name={m.name} hint={m.path} tabs={tabs} tab={tab} onTab={setTab}>
      {tab === 'piece' && (
        <>
          <dl className="insp-grid mono">
            <dt>На таймлайне</dt>
            <dd>
              {fmtTime(one.start)} – {fmtTime(itemEnd(one))}
            </dd>
            <dt>Длина</dt>
            <dd>{itemDur(one).toFixed(2)} с</dd>
            <dt>{one.kind === 'freeze' ? 'Кадр из файла' : one.loop ? 'Круг из файла' : 'Из файла'}</dt>
            <dd>{one.kind === 'freeze' ? fmtTime(one.in) : one.loop ? `${fmtTime(one.loop.from)} – ${fmtTime(one.loop.to)}` : `${fmtTime(one.in)} – ${fmtTime(one.out)}`}</dd>
            <dt>Дорожка</dt>
            <dd>{track ? trackName(pr, track.id) : '—'}</dd>
          </dl>
          <SpeedRow project={pr} ids={[one.id]} onCommit={p.onCommit} onMessage={p.onMessage} />
          <LoopRow project={pr} ids={[one.id]} onCommit={p.onCommit} onMessage={p.onMessage} />
          {one.kind === 'freeze' && <FreezeRow key={one.id} project={pr} item={one} onCommit={p.onCommit} onMessage={p.onMessage} />}
          {one.kind === 'media' && m.hasAudio && (
            <AudioRows busy={p.audioBusy} canDuck={pr.items.some((i) => i.kind === 'media' && i.id !== one.id && !!mediaOf(pr, i.mediaId)?.hasAudio)} onLevel={(s) => p.onAutoLevel(one.id, s)} onDuck={(l, sm) => p.onDuck(one.id, l, sm)}>
              <VolumeRow project={pr} ids={[one.id]} onCommit={p.onCommit} />
            </AudioRows>
          )}
          {subsOf(pr, one.id).length > 0 && (
            <div className="insp-link">
              <span className="dim">Субтитры едут вместе с этим куском</span>
              <button className="btn small" onClick={() => p.onCommit(subsOf(pr, one.id).reduce((acc, s) => unlinkSubs(acc, s.id), pr), 'unlink')}>
                Разгруппировать
              </button>
            </div>
          )}
        </>
      )}
      {tab === 'frame' && hasFrameCrop(pr, one) && (
        <FrameTab project={pr} item={one} time={p.time} getTime={p.getTime} shift={false} crop onFace={one.kind === 'media' && !!m.hasVideo ? p.onFace : undefined} onCommit={p.onCommit} />
      )}
      {tab === 'anim' && <EffectRows project={pr} item={one} anim onCommit={p.onCommit} />}
      {tab === 'fx' && <EffectRows project={pr} item={one} anim={false} onCommit={p.onCommit} />}
    </Shell>
  )
}

/** Стык двух кусков: тип и длительность перехода, «Убрать». */
function JoinPanel(p: { join: Join; onType(t: TransitionType): void; onDuration(d: number): void; onRemove(): void }): React.JSX.Element {
  const j = p.join
  const real = j.tr ? 2 * j.half : 0
  return (
    <aside className="inspector">
      <div className="pane-head">
        <span>Стык · {fmtTime(j.t)}</span>
        <RightSwitch />
      </div>
      <div className="insp-body">
        <div className="segmented" role="radiogroup" aria-label="Тип перехода">
          {TRANSITIONS.map((t) => (
            <button key={t.id} role="radio" aria-checked={j.tr?.type === t.id} className={j.tr?.type === t.id ? 'on' : ''} onClick={() => p.onType(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        {j.tr && (
          <>
            <label className="insp-row">
              <span>Длина, с</span>
              <input type="number" min={TRANSITION_DUR.min} max={TRANSITION_DUR.max} step={0.1} value={Math.round(j.tr.dur * 100) / 100} onChange={(e) => p.onDuration(Math.min(TRANSITION_DUR.max, Math.max(TRANSITION_DUR.min, Number(e.target.value) || TRANSITION_DUR.default)))} />
            </label>
            {real < j.tr.dur - 0.01 && <p className="hint">Выйдет {real.toFixed(1).replace('.', ',')} с: в файлах мало запаса</p>}
            <button className="btn" onClick={p.onRemove}>
              Убрать
            </button>
          </>
        )}
      </div>
    </aside>
  )
}

function Inspector(p: Props): React.JSX.Element {
  const pr = p.project
  if (p.join && p.selected.length === 0 && !p.clip) return <JoinPanel join={p.join} onType={p.onJoinType} onDuration={p.onJoinDuration} onRemove={p.onJoinRemove} />
  if (p.clip) return <ClipPanel key={p.clip.id} project={pr} clip={p.clip} pace={p.clipPace} onCommit={p.onCommit} onSeek={p.onSeek} onFocus={p.onFocusClip} onGone={p.onClipGone} updateMain={p.updateMain} onPreview={p.onClipPreview} />
  const one = p.selected.length === 1 ? pr.items.find((i) => i.id === p.selected[0]) : undefined
  const m = one ? mediaOf(pr, one.mediaId) : undefined
  if (one && one.kind === 'shape') return <ShapePanel key={one.id} project={pr} item={one} time={p.time} getTime={p.getTime} onCommit={p.onCommit} />
  if (one && one.kind === 'text') return <TextPanel key={one.id} project={pr} item={one} time={p.time} getTime={p.getTime} onCommit={p.onCommit} />

  if (one && m) return <ItemPanel key={one.id} project={pr} item={one} time={p.time} getTime={p.getTime} onCommit={p.onCommit} onMessage={p.onMessage} onFace={p.onFace} onAutoLevel={p.onAutoLevel} onDuck={p.onDuck} audioBusy={p.audioBusy} />

  const cv = pr.canvas
  const cvId = cv ? `${cv.w}x${cv.h}` : ''
  return (
    <aside className="inspector">
      <div className="pane-head">
        <span>{p.selected.length > 1 ? `Выделено кусков: ${p.selected.length}` : p.clipEdit ? 'Клип' : 'Проект'}</span>
        <RightSwitch />
      </div>
      <div className="insp-body">
        {p.selected.length > 1 && <SpeedRow project={pr} ids={p.selected} onCommit={p.onCommit} onMessage={p.onMessage} />}
        {p.selected.length > 1 && <VolumeRow project={pr} ids={p.selected} onCommit={p.onCommit} />}
        {p.selected.length > 1 && <LoopRow project={pr} ids={p.selected} onCommit={p.onCommit} onMessage={p.onMessage} />}
        <label className="insp-row">
          <span>Название</span>
          <input type="text" value={pr.name} onChange={(e) => p.onCommit({ ...pr, name: e.target.value.slice(0, 120) }, 'name')} />
        </label>
        <label className="insp-row">
          <span>Кадр</span>
          <select
            value={cvId}
            onChange={(e) => {
              const [w, h] = e.target.value.split('x').map(Number)
              if (w && h) p.onCommit({ ...pr, canvas: { w, h } })
            }}
          >
            {!cv && <option value="">по первому видео</option>}
            {cv && !CANVASES.some((c) => c.id === cvId) && <option value={cvId}>{`${cv.w}×${cv.h} (как у видео)`}</option>}
            {CANVASES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        {!p.clipEdit && (
          <label className="insp-row">
            <span>FPS</span>
            <select value={String(pr.fps)} onChange={(e) => p.onCommit({ ...pr, fps: Number(e.target.value) })}>
              {!FPS.includes(pr.fps) && <option value={String(pr.fps)}>{pr.fps}</option>}
              {FPS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        )}
        {p.clipEdit && p.selected.length === 0 && <ClipPaceRows clip={p.clipEdit.clip} pace={p.clipPace} />}
        <dl className="insp-grid mono">
          <dt>Длина</dt>
          <dd>{fmtTime(projectDuration(pr))}</dd>
          <dt>Файлов</dt>
          <dd>{pr.media.length}</dd>
          <dt>Кусков</dt>
          <dd>{pr.items.length}</dd>
        </dl>
        <div className="insp-markers">
          <span className="set-h">Метки · {pr.markers.length}</span>
          <ul>
            {pr.markers.map((m) => (
              <li
                key={m.id}
                onClick={() => {
                  p.onSeek(m.t)
                  p.onMarkerPop(m.id)
                }}
              >
                <span className="mk-dot" style={{ background: MARKER_PALETTE[m.color] }} />
                <span className="mono dim">{fmtTime(m.t).replace(/\.\d+$/, '')}</span>
                <span className="mk-text">{m.text || 'Без текста'}</span>
                <span className="dim mk-track">{trackName(pr, m.trackId)}</span>
              </li>
            ))}
          </ul>
        </div>
        {p.clipEdit && (
          <>
            <ClipLookTab project={p.clipEdit.project} clip={p.clipEdit.clip} onCommit={p.clipEdit.onCommit} />
          </>
        )}
      </div>
    </aside>
  )
}

export default memo(Inspector)

/** Окошко «Нарезка»: сколько клипов и какой длины, оценка расхода, ход работы и ошибки. */
import { useEffect, useMemo, useState } from 'react'
import { AUTO_MIN_SCORE, autoClipCap, CLOUD_WINDOWS, estimateRun } from '../../../shared/clipsAnalyze'
import { autoSeriesCap, SERIES_AUTO_SCORE, SERIES_MAX, SERIES_MAX_PARTS, SERIES_MIN, SERIES_MIN_PARTS } from '../../../shared/clipsSeries'
import { shownItems, sourceWords, type ClipsSource } from '../../../shared/clipsSource'
import { mediaOf, neededRanges, type Project } from '../../../shared/project'
import type { AiSettings, ProgressEvent } from '../../../shared/types'
import { fmtTime } from '../format'
import { CANVASES } from './Inspector'
import InfoTip from './InfoTip'

export interface ClipsParams {
  /** null — «Авто»: ИИ сам решает, сколько (только сильные) */
  count: number | null
  minDur: number
  maxDur: number
  /** длину выбирает ИИ (minDur–maxDur — пределы 15 с … 3 мин) */
  freeLength: boolean
  /** убрать старые рамки этого файла (иначе новые добавятся к ним) */
  replace: boolean
  /** кадр новых клипов */
  canvas: { w: number; h: number }
  /** режим «Серии»: цепочки роликов подряд, каждый кончается на крючке (count — число цепочек, minDur/maxDur — длина части) */
  series: boolean
}

interface Props {
  project: Project
  /** куски видео, по которым ищем (все куски файла или выделенные) */
  source: ClipsSource
  /** у этого файла уже есть рамки */
  hasClips: boolean
  busy: boolean
  progress: ProgressEvent | null
  error: string | null
  onRun(o: ClipsParams): void
  onCancel(): void
  onClose(): void
  onOpenSettings(): void
  /** поверх открыты настройки: после закрытия перечитываем состояние ключа */
  settingsOpen: boolean
}

const KEY = 'clips-params-v1'
interface Saved {
  count: number
  minDur: number
  maxDur: number
  /** формат клипов: «ширинаxвысота»; запоминается последний выбор */
  canvas: string
  /** «Авто» — ИИ сам решает, сколько клипов */
  auto: boolean
  /** длину выбирает ИИ */
  freeLength: boolean
  /** «Серии» вместо законченных мини-сюжетов */
  series: boolean
  /** длина одной части серии */
  sMin: number
  sMax: number
}
const DEFAULT: Saved = {
  count: 8,
  minDur: 30,
  maxDur: 60,
  canvas: '1080x1920',
  auto: true,
  freeLength: false,
  series: false,
  sMin: SERIES_MIN,
  sMax: SERIES_MAX
}
/** пределы длины, когда её выбирает ИИ */
export const FREE_MIN = 15
export const FREE_MAX = 180
function load(): Saved {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return { ...DEFAULT, ...(JSON.parse(raw) as Partial<Saved>) }
  } catch {
    /* умолчания */
  }
  return DEFAULT
}
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, Number.isFinite(x) ? x : a))

export default function ClipsDialog(p: Props): React.JSX.Element {
  const [s, setS] = useState<Saved>(load)
  const [replace, setReplace] = useState(false)
  const [ai, setAi] = useState<AiSettings | null>(null)
  useEffect(() => {
    if (!p.settingsOpen) void window.api.getAi().then(setAi, () => {})
  }, [p.settingsOpen])

  const media = mediaOf(p.project, p.source.mediaId)
  const shown = useMemo(() => shownItems(p.source), [p.source])
  const jobs = useMemo(() => neededRanges(p.project, shown), [p.project, shown])
  const recognized = jobs.length === 0
  const words = useMemo(() => sourceWords(p.project, p.source), [p.project, p.source])
  const est = useMemo(() => (recognized && words.length > 0 ? estimateRun(words, { runs: p.source.runs, windows: CLOUD_WINDOWS }) : null), [recognized, words, p.source.runs])
  const series = s.series
  const cap = series ? autoSeriesCap(p.source.duration) : autoClipCap(p.source.duration)
  const pieces = shown.length

  const minDur = clamp(s.minDur, 10, 170)
  const maxDur = clamp(s.maxDur, minDur + 5, 180)
  const count = Math.round(clamp(s.count, 1, series ? 10 : 20))
  const sMin = clamp(s.sMin, 20, 170)
  const sMax = clamp(s.sMax, sMin + 5, 180)
  const noKey = ai !== null && !ai.hasKey
  const stage = p.progress?.stage
  const pct = p.progress ? Math.round(p.progress.value * 100) : 0

  const run = (): void => {
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({
          count,
          minDur,
          maxDur,
          canvas: s.canvas,
          auto: s.auto,
          freeLength: s.freeLength,
          series,
          sMin,
          sMax
        })
      )
    } catch {
      /* не критично */
    }
    const [w, h] = (CANVASES.some((c) => c.id === s.canvas) ? s.canvas : DEFAULT.canvas).split('x').map(Number)
    p.onRun({
      count: s.auto ? null : count,
      minDur: series ? sMin : s.freeLength ? FREE_MIN : minDur,
      maxDur: series ? sMax : s.freeLength ? FREE_MAX : maxDur,
      freeLength: !series && s.freeLength,
      series,
      replace: p.hasClips && replace,
      canvas: { w, h }
    })
  }

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !p.busy && p.onClose()}>
      <div className="modal clips-dialog" role="dialog" aria-label="Нарезка">
        <div className="pane-head">
          <span>Нарезка</span>
          <button className="btn icon small" onClick={p.onClose} disabled={p.busy} aria-label="Закрыть">
            ×
          </button>
        </div>
        <div className="modal-body">
          <p className="clips-title">
            <span>«{media?.name ?? '—'}»</span>
            <span className="keep">
              · {fmtTime(p.source.duration)}
              {pieces > 1 ? ` · кусков: ${pieces}` : ''}
            </span>
            <InfoTip text="ИИ найдёт в видео самые цельные моменты и поставит рамки на строку «Клипы». Вырезанное ИИ не видит. Границы встанут по словам, края можно поправить." />
          </p>
          <div className="insp-row">
            <span>
              Режим
              <InfoTip
                text={`Мини-сюжеты: ИИ ищет законченные моменты, каждый клип сам по себе от завязки до развязки. Серии: одна история режется на ${SERIES_MIN_PARTS}–${SERIES_MAX_PARTS} клипов подряд, каждый кончается на самом интересном, до ответа, чтобы зритель пошёл искать продолжение у тебя в профиле. Серии идут без пропусков: следующий клип начинается там, где кончился предыдущий. Работает по расшифровке речи: картинку ИИ не видит.`}
              />
            </span>
            <div className="seg" role="radiogroup" aria-label="Режим нарезки">
              <button role="radio" aria-checked={!series} className={series ? '' : 'on'} onClick={() => setS({ ...s, series: false })} disabled={p.busy}>
                Мини-сюжеты
              </button>
              <button role="radio" aria-checked={series} className={series ? 'on' : ''} onClick={() => setS({ ...s, series: true })} disabled={p.busy}>
                Серии
              </button>
            </div>
          </div>
          <div className="insp-row">
            <span>
              {series ? 'Сколько серий' : 'Сколько клипов'}
              <InfoTip
                text={
                  series
                    ? `Серия — цепочка из ${SERIES_MIN_PARTS}–${SERIES_MAX_PARTS} клипов одной истории. Авто: ИИ сам решит, сколько серий. Берёт только сильные (оценка ${SERIES_AUTO_SCORE}+ из 10), не больше ${cap}. Своё число: возьмутся лучшие, столько, сколько попросишь.`
                    : `Авто: ИИ сам решит, сколько. Берёт только сильные моменты (оценка ${AUTO_MIN_SCORE}+ из 10), не больше ${cap}. Слабых не добавит: если сильных нет, скажет. Своё число: возьмутся лучшие из найденных, столько, сколько попросишь.`
                }
              />
            </span>
            <div className="seg" role="radiogroup" aria-label={series ? 'Сколько серий' : 'Сколько клипов'}>
              <button role="radio" aria-checked={s.auto} className={s.auto ? 'on' : ''} onClick={() => setS({ ...s, auto: true })} disabled={p.busy}>
                Авто
              </button>
              <button role="radio" aria-checked={!s.auto} className={s.auto ? '' : 'on'} onClick={() => setS({ ...s, auto: false })} disabled={p.busy}>
                Своё число
              </button>
            </div>
          </div>
          {!s.auto && (
            <label className="insp-row">
              <span>{series ? 'Число серий' : 'Число клипов'}</span>
              <input type="number" min={1} max={series ? 10 : 20} value={s.count} onChange={(e) => setS({ ...s, count: Number(e.target.value) })} disabled={p.busy} />
            </label>
          )}
          {series && (
            <>
              <label className="insp-row">
                <span>
                  Часть от, с
                  <InfoTip text="Длина одного клипа серии. ИИ может выйти за пределы на несколько секунд, но клип сильно длиннее или короче отбрасывается, и серия обрывается на нём." />
                </span>
                <input type="number" min={20} max={170} value={s.sMin} onChange={(e) => setS({ ...s, sMin: Number(e.target.value) })} disabled={p.busy} />
              </label>
              <label className="insp-row">
                <span>Часть до, с</span>
                <input type="number" min={25} max={180} value={s.sMax} onChange={(e) => setS({ ...s, sMax: Number(e.target.value) })} disabled={p.busy} />
              </label>
            </>
          )}
          {!series && (
            <div className="insp-row">
              <span>
                Длина
                <InfoTip text={`Свои рамки: клип длится от и до заданных секунд. ИИ решает: клип длится, сколько длится мысль, от ${FREE_MIN} с до ${FREE_MAX / 60} мин.`} />
              </span>
              <div className="seg" role="radiogroup" aria-label="Длина клипов">
                <button role="radio" aria-checked={!s.freeLength} className={s.freeLength ? '' : 'on'} onClick={() => setS({ ...s, freeLength: false })} disabled={p.busy}>
                  Свои рамки
                </button>
                <button role="radio" aria-checked={s.freeLength} className={s.freeLength ? 'on' : ''} onClick={() => setS({ ...s, freeLength: true })} disabled={p.busy}>
                  ИИ решает
                </button>
              </div>
            </div>
          )}
          {!series && !s.freeLength && (
            <>
              <label className="insp-row">
                <span>Длина от, с</span>
                <input type="number" min={10} max={170} value={s.minDur} onChange={(e) => setS({ ...s, minDur: Number(e.target.value) })} disabled={p.busy} />
              </label>
              <label className="insp-row">
                <span>Длина до, с</span>
                <input type="number" min={15} max={180} value={s.maxDur} onChange={(e) => setS({ ...s, maxDur: Number(e.target.value) })} disabled={p.busy} />
              </label>
            </>
          )}
          <label className="insp-row">
            <span>Формат клипов</span>
            <select value={CANVASES.some((c) => c.id === s.canvas) ? s.canvas : DEFAULT.canvas} onChange={(e) => setS({ ...s, canvas: e.target.value })} disabled={p.busy}>
              {CANVASES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {p.hasClips && (
            <div className="clips-mode" role="radiogroup" aria-label="Что делать со старыми рамками">
              <label className="check">
                <input type="radio" name="cm" checked={!replace} onChange={() => setReplace(false)} disabled={p.busy} />
                <span>Добавить</span>
                <InfoTip text="Новые рамки добавятся к текущим. Те, что пересекаются со старыми, будут пропущены." />
              </label>
              <label className="check">
                <input type="radio" name="cm" checked={replace} onChange={() => setReplace(true)} disabled={p.busy} />
                <span>Заменить</span>
                <InfoTip text="Старые рамки этого видео удалятся вместе с правками, на их место встанут новые." />
              </label>
            </div>
          )}
          <p className="hint">
            {recognized ? (est ? `Запрос к ИИ: ≈ ${Math.max(1, Math.round(est.inputTokens / 1000))} тыс. токенов` : 'В отрезке нет речи') : 'Речь будет распознана автоматически'}
          </p>
          {noKey && (
            <p className="hint warn">
              Не задан ключ ИИ.{' '}
              <button className="link" onClick={p.onOpenSettings}>
                Открыть настройки ИИ
              </button>
            </p>
          )}
          {p.busy && p.progress && (
            <div className="exp-progress">
              <span className="note-bar">
                <span style={{ transform: `scaleX(${p.progress.value})` }} />
              </span>
              <span className="mono dim">
                {p.progress.label}
                {stage === 'asr' ? ` — ${pct}%` : ''}
              </span>
            </div>
          )}
          {p.busy && !p.progress && <p className="hint">Готовлю…</p>}
          {p.error && <p className="hint warn">{p.error}</p>}
        </div>
        <div className="modal-actions">
          {p.busy ? (
            <button className="btn" onClick={p.onCancel}>
              Отменить
            </button>
          ) : (
            <button className="btn primary" onClick={run} disabled={noKey || (recognized && words.length === 0)}>
              {series ? 'Найти серии' : 'Найти моменты'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

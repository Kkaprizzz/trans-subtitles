/** Диалог экспорта таймлайна одним файлом. */
import { errorText as clean } from '../../../shared/errors'
import { useEffect, useMemo, useState } from 'react'
import { clipCanvas, clipLengthIn, clipSpeech, clipView, orderedClips } from '../../../shared/cut'
import { mediaOf, projectDuration, timelineWords, type Project } from '../../../shared/project'
import { isAudioFormat, MP3_KBPS, type ClipsExportResult, type ExportRequest, type ExportResult, type H264Quality, type ProgressEvent } from '../../../shared/types'
import { fmtTime } from '../format'
import { refreshFiles, seedDrafts, type Seed } from './publishStore'
import { setYt } from './ytStore'
import { useGpu } from './useGpu'
import { encoderSummary } from '../../../shared/gpu'

interface Props {
  project: Project
  progress: ProgressEvent | null
  onClose(): void
  onBusy(v: boolean): void
  /** экспорт одного клипа (из меню рамки): сразу «Папка клипов» с отмеченным только этим клипом */
  onlyClip?: string
  /** открыть окно публикации на YouTube (диалог экспорта закроется) */
  onPublish(): void
}

interface Saved {
  format: ExportRequest['format']
  quality: H264Quality
  /** короткая сторона кадра: 0 — как в проекте */
  side: number
  /** частота кадров: 0 — как в проекте */
  fps: number
}

/** Размеры и частоты не выше проектных: растягивать нечего. */
const SIDES = [2160, 1440, 1080, 720, 480]
const FPS_LIST = [60, 50, 30, 25, 24]
const evenPx = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/** Кадры выбранных клипов в одну строку: «1080×1920», «1080×1920, 1920×1080». */
const clipSizes = (pr: Project): string => [...new Set(pr.clips.map((c) => { const v = clipCanvas(c); return `${v.w}×${v.h}` }))].join(', ') || '—'

const fmtMB = (b: number): string => `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} МБ`

export default function ExportDialog(p: Props): React.JSX.Element {
  const [s, setS] = useState<Saved>({ format: 'h264', quality: 'medium', side: 0, fps: 0 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // файл с подробностями сбоя ffmpeg (если он был записан)
  const [log, setLog] = useState<string | null>(null)
  /** экспорт отменили: в окне «Экспорт отменён» и лог (по нему видно, где стоял зависший экспорт) */
  const [cancelled, setCancelled] = useState(false)
  const [result, setResult] = useState<ExportResult | null>(null)
  const [clipsResult, setClipsResult] = useState<ClipsExportResult | null>(null)
  // режим «Папка клипов»: список рамок с галочками (по умолчанию — включённые и стоящие на таймлайне)
  const list = useMemo(() => orderedClips(p.project), [p.project])
  const only = p.onlyClip && p.project.clips.some((c) => c.id === p.onlyClip) ? p.onlyClip : undefined
  const [mode, setMode] = useState<'timeline' | 'clips'>(only || p.project.items.length === 0 ? 'clips' : 'timeline')
  const [picked, setPicked] = useState<Set<string>>(() => (only ? new Set([only]) : new Set(orderedClips(p.project).filter((c) => c.clip.enabled && (c.at || mediaOf(p.project, c.clip.mediaId))).map((c) => c.clip.id))))
  const [writeText, setWriteText] = useState(true)
  // после экспорта есть ролики, которые можно выложить на YouTube
  const [canPublish, setCanPublish] = useState(false)
  const { gpu, refresh: refreshGpu } = useGpu()
  const cv = p.project.canvas ?? { w: 1920, h: 1080 }
  const short = Math.min(cv.w, cv.h)
  // выбранный размер, если он по-прежнему меньше проектного
  const side = s.side > 0 && s.side < short ? s.side : 0
  const out = side ? { w: evenPx((cv.w * side) / short), h: evenPx((cv.h * side) / short) } : cv
  const outFps = s.fps > 0 && s.fps < p.project.fps ? s.fps : p.project.fps
  // субтитры есть на таймлайне или у клипа без видео — слова его файла (клип режется из файла вместе с ними)
  const hasSubs = timelineWords(p.project).length > 0 || orderedClips(p.project).some((c) => (c.clip.seq ? timelineWords(clipView(p.project, c.clip, c.clip.seq)).length > 0 : !c.at && (p.project.words[c.clip.mediaId]?.length ?? 0) > 0))
  const dur = projectDuration(p.project)
  const audio = isAudioFormat(s.format)

  // значения по умолчанию — из настроек приложения (раздел «Экспорт»)
  useEffect(() => {
    void window.api.getAppSettings().then((st) => setS((x) => ({ ...x, format: st.exportFormat, quality: st.exportQuality })), () => {})
  }, [])

  /** Запомнить поля новых роликов; если отмечен хотя бы один канал — сразу открыть окно публикации. */
  const afterExport = async (seeds: Seed[]): Promise<void> => {
    try {
      seedDrafts(seeds)
      const files = await refreshFiles()
      const fit = seeds.some((x) => files.find((f) => f.path === x.path)?.problem === null)
      setCanPublish(fit)
      if (!fit) return
      const yt = await window.api.ytGet()
      setYt(yt)
      if (yt.accounts.some((a) => a.selected)) p.onPublish()
    } catch {
      /* публикация — необязательное продолжение: экспорт уже готов */
    }
  }

  /** Ошибка экспорта; для сбоя ffmpeg рядом появляется «Показать лог». */
  const fail = (e: unknown): void => {
    const msg = clean(e)
    if (msg === 'Отменено') {
      setCancelled(true)
      void window.api.exportLog().then(setLog, () => {})
      return
    }
    setError(msg)
    void window.api.exportLog().then(setLog, () => {})
  }

  const runClips = async (): Promise<void> => {
    setError(null)
    setCancelled(false)
    setLog(null)
    setCanPublish(false)
    setResult(null)
    setClipsResult(null)
    setBusy(true)
    p.onBusy(true)
    try {
      const ids = list.filter((c) => picked.has(c.clip.id) && (c.at || mediaOf(p.project, c.clip.mediaId))).map((c) => c.clip.id)
      const r = await window.api.exportClips(p.project, { clipIds: ids, quality: s.quality, burnSubtitles: hasSubs, writeText })
      if (r) {
        setClipsResult(r)
        if (r.gpuFailed) {
          void window.api.exportLog().then(setLog, () => {})
          void refreshGpu()
        }
        // какой ролик у какого клипа — по ответу экспорта (невышедшие клипы в него не попадают)
        const pathOf = new Map((r.items ?? []).map((x) => [x.clipId, x.path]))
        const seeds = list
          .filter((c) => pathOf.has(c.clip.id))
          .map(
            (c): Seed => ({
              path: pathOf.get(c.clip.id) as string,
              title: c.clip.title,
              description: c.clip.description,
              hashtags: c.clip.hashtags,
              text: clipSpeech(p.project, c.clip)
            })
          )
        void afterExport(seeds)
      }
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
      p.onBusy(false)
    }
  }

  const run = async (): Promise<void> => {
    setError(null)
    setCancelled(false)
    setLog(null)
    setCanPublish(false)
    setResult(null)
    setClipsResult(null)
    setBusy(true)
    p.onBusy(true)
    try {
      const r = await window.api.exportTimeline(p.project, {
        format: s.format,
        quality: s.quality,
        width: out.w,
        height: out.h,
        fps: outFps,
        burnSubtitles: hasSubs
      })
      if (r) {
        setResult(r)
        if (r.gpuFailed) {
          void window.api.exportLog().then(setLog, () => {})
          void refreshGpu()
        }
        if (s.format === 'h264') void afterExport([{ path: r.path, title: '', description: '', hashtags: [], text: timelineWords(p.project).map((w) => w.text).join(' ') }])
      }
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
      p.onBusy(false)
    }
  }

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && !busy && p.onClose()}>
      <div className="modal" role="dialog" aria-label="Экспорт">
        <div className="pane-head">
          <span>Экспорт</span>
          <button className="btn icon small" onClick={p.onClose} disabled={busy} aria-label="Закрыть">
            ×
          </button>
        </div>
        <div className="modal-body">
          {list.length > 0 && (
            <div className="seg" role="radiogroup" aria-label="Что экспортировать">
              <button role="radio" aria-checked={mode === 'timeline'} className={mode === 'timeline' ? 'on' : ''} onClick={() => setMode('timeline')} disabled={busy || p.project.items.length === 0}>
                Весь таймлайн
              </button>
              <button role="radio" aria-checked={mode === 'clips'} className={mode === 'clips' ? 'on' : ''} onClick={() => setMode('clips')} disabled={busy}>
                Папка клипов · {list.length}
              </button>
            </div>
          )}
          {mode === 'clips' ? (
            <>
              <p className="dim mono">{clipSizes(p.project)} · {p.project.fps} fps · MP4 · по ролику на клип · {encoderSummary(gpu)}</p>
              <ul className="exp-clips">
                {list.map(({ clip, at }, i) => (
                  <li key={clip.id}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={picked.has(clip.id) && (!!at || !!mediaOf(p.project, clip.mediaId))}
                        disabled={(!at && !mediaOf(p.project, clip.mediaId)) || busy}
                        onChange={(e) =>
                          setPicked((x) => {
                            const n = new Set(x)
                            if (e.target.checked) n.add(clip.id)
                            else n.delete(clip.id)
                            return n
                          })
                        }
                      />
                      <span>
                        {String(i + 1).padStart(2, '0')} · {clip.title || 'Без названия'}
                      </span>
                    </label>
                    <span className="mono dim">{at || clip.seq ? `${clipLengthIn(p.project, clip).toFixed(0)} с` : mediaOf(p.project, clip.mediaId) ? `${(clip.end - clip.start).toFixed(0)} с · из файла` : 'файла нет'}</span>
                  </li>
                ))}
              </ul>
              <label className="insp-row">
                <span>Качество</span>
                <select value={s.quality} onChange={(e) => setS({ ...s, quality: e.target.value as H264Quality })} disabled={busy}>
                  <option value="high">Высокое</option>
                  <option value="medium">Среднее</option>
                  <option value="small">Малый размер</option>
                </select>
              </label>
              <label className="check">
                <input type="checkbox" checked={writeText} disabled={busy} onChange={(e) => setWriteText(e.target.checked)} />
                <span>Файл .txt с описанием (только клипам, где есть текст)</span>
              </label>
              {busy && p.progress?.stage === 'render' && (
                <div className="exp-progress">
                  <span className="note-bar">
                    <span style={{ transform: `scaleX(${p.progress.value})` }} />
                  </span>
                  <span className="mono dim">{p.progress.label}</span>
                </div>
              )}
              {cancelled && (
                <p className="hint">
                  Экспорт отменён.
                  {log && (
                    <>
                      {' '}
                      <button className="link" onClick={() => void window.api.revealFile(log)}>
                        Показать лог
                      </button>
                    </>
                  )}
                </p>
              )}
              {error && (
                <p className="hint warn">
                  {error}
                  {log && (
                    <>
                      {' '}
                      <button className="link" onClick={() => void window.api.revealFile(log)}>
                        Показать лог
                      </button>
                    </>
                  )}
                </p>
              )}
              {clipsResult?.gpuFailed && <p className="hint warn">Видеокарта не справилась — клипы сделаны на процессоре.{' '}{log && (<button className="link" onClick={() => void window.api.revealFile(log)}>Показать лог</button>)}</p>}
              {clipsResult?.failed && (
                <div className="hint warn">
                  Не вышли: {clipsResult.failed.length}
                  <ul className="exp-failed">
                    {clipsResult.failed.map((f) => (
                      <li key={f.name}>
                        <span>{f.name}</span>
                        <span className="dim">{f.error}</span>
                        {f.log && (
                          <button className="link" onClick={() => void window.api.revealFile(f.log as string)}>
                            Показать лог
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {clipsResult && (
                <p className="render-result">
                  <span>
                    Готово: {clipsResult.clips} клипов за {clipsResult.seconds.toFixed(0)} с, {fmtMB(clipsResult.bytes)}
                    {clipsResult.parallel && clipsResult.parallel > 1 ? ` · по ${clipsResult.parallel} сразу` : ''}
                    {clipsResult.noText ? ` · без .txt (пустое название, описание и теги): ${clipsResult.noText}` : ''}
                  </span>
                  <span className="render-links">
                    {canPublish && (
                      <button className="link" onClick={p.onPublish}>
                        Опубликовать…
                      </button>
                    )}
                    <button className="link" onClick={() => void window.api.revealFile(clipsResult.files[0])}>
                      Показать папку
                    </button>
                  </span>
                </p>
              )}
            </>
          ) : (
            <>
          <p className="dim mono">
            {audio ? `${s.format === 'mp3' ? `MP3 · ${MP3_KBPS[s.quality]} кбит/с` : 'WAV · 48 кГц · 16 бит'} · ${fmtTime(dur)}` : `${out.w}×${out.h} · ${outFps} fps · ${fmtTime(dur)}${s.format === 'h264' ? ` · ${encoderSummary(gpu)}` : ''}`}
          </p>
          <label className="insp-row">
            <span>Формат</span>
            <select value={s.format} onChange={(e) => setS({ ...s, format: e.target.value as ExportRequest['format'] })} disabled={busy}>
              <option value="h264">MP4 · H.264</option>
              <option value="prores422">MOV · ProRes 422</option>
              <option value="mp3">MP3 · только звук</option>
              <option value="wav">WAV · только звук</option>
            </select>
          </label>
          {s.format !== 'wav' && (
            <label className="insp-row">
              <span>Качество</span>
              <select value={s.quality} onChange={(e) => setS({ ...s, quality: e.target.value as H264Quality })} disabled={busy}>
                <option value="high">{s.format === 'mp3' ? `Высокое · ${MP3_KBPS.high} кбит/с` : 'Высокое'}</option>
                <option value="medium">{s.format === 'mp3' ? `Среднее · ${MP3_KBPS.medium} кбит/с` : 'Среднее'}</option>
                <option value="small">{s.format === 'mp3' ? `Малый размер · ${MP3_KBPS.small} кбит/с` : s.format === 'prores422' ? 'ProRes 422 (не HQ)' : 'Малый размер'}</option>
              </select>
            </label>
          )}
          {!audio && (
            <>
          <label className="insp-row">
            <span>Размер</span>
            <select value={side} onChange={(e) => setS({ ...s, side: Number(e.target.value) })} disabled={busy}>
              <option value={0}>
                Как в проекте · {cv.w}×{cv.h}
              </option>
              {SIDES.filter((x) => x < short).map((x) => (
                <option key={x} value={x}>
                  {x}p · {evenPx((cv.w * x) / short)}×{evenPx((cv.h * x) / short)}
                </option>
              ))}
            </select>
          </label>
          <label className="insp-row">
            <span>Кадры в секунду</span>
            <select value={s.fps > 0 && s.fps < p.project.fps ? s.fps : 0} onChange={(e) => setS({ ...s, fps: Number(e.target.value) })} disabled={busy}>
              <option value={0}>Как в проекте · {p.project.fps}</option>
              {FPS_LIST.filter((x) => x < p.project.fps).map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </label>
            </>
          )}
          {busy && p.progress?.stage === 'render' && (
            <div className="exp-progress">
              <span className="note-bar">
                <span style={{ transform: `scaleX(${p.progress.value})` }} />
              </span>
              <span className="mono dim">{p.progress.label}</span>
            </div>
          )}
          {cancelled && (
            <p className="hint">
              Экспорт отменён.
              {log && (
                <>
                  {' '}
                  <button className="link" onClick={() => void window.api.revealFile(log)}>
                    Показать лог
                  </button>
                </>
              )}
            </p>
          )}
          {error && (
                <p className="hint warn">
                  {error}
                  {log && (
                    <>
                      {' '}
                      <button className="link" onClick={() => void window.api.revealFile(log)}>
                        Показать лог
                      </button>
                    </>
                  )}
                </p>
              )}
          {result?.gpuFailed && <p className="hint warn">Видеокарта не справилась — ролик сделан на процессоре.{' '}{log && (<button className="link" onClick={() => void window.api.revealFile(log)}>Показать лог</button>)}</p>}
          {result && (
            <p className="render-result">
              <span>
                Готово за {result.seconds.toFixed(0)} с, {fmtMB(result.bytes)}
              </span>
              <span className="render-links">
                {canPublish && (
                  <button className="link" onClick={p.onPublish}>
                    Опубликовать…
                  </button>
                )}
                <button className="link" onClick={() => void window.api.revealFile(result.path)}>
                  Показать файл
                </button>
              </span>
            </p>
          )}
            </>
          )}
        </div>
        <div className="modal-actions">
          {busy ? (
            <button className="btn" onClick={() => void window.api.cancelRender()}>
              Отменить
            </button>
          ) : mode === 'clips' ? (
            <button className="btn primary" onClick={() => void runClips()} disabled={!list.some((c) => picked.has(c.clip.id) && (c.at || mediaOf(p.project, c.clip.mediaId)))}>
              Экспортировать клипы
            </button>
          ) : (
            <button className="btn primary" onClick={() => void run()} disabled={dur <= 0}>
              Экспортировать
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

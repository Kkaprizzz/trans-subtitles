/**
 * Экспорт таймлайна одним файлом. Команда собирается в shared/exportGraph.ts. Каждый слой субтитров
 * (дорожка) сначала рисуется во временный прозрачный ролик тем же кодом, что и оверлей «для CapCut»,
 * потом ffmpeg вставляет эти ролики в свои слои среди видео и сводит звук.
 */
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CLIP_H, CLIP_W, clipFileBase, clipMaster, clipSourceProject, clipStyleFor, clipText, cropProject, orderedClips, withClipLook } from '../shared/cut'
import { resolveTransitions } from '../shared/transitions'
import { buildAudioExport, buildExport, type ExportCommand, type FramingOpt, type GraphOpts, type SubLayerInput, type TextLayerInput } from '../shared/exportGraph'
import { itemEnd, mediaOf, projectDuration, subtitleLayers, timelineWords, type Project } from '../shared/project'
import { DEFAULT_STYLE, normalizeStyle, type SubtitleStyle } from '../shared/timeline'
import { isAudioFormat, type ClipsExportRequest, type ClipsExportResult, type ExportRequest, type ExportResult, type ProgressEvent } from '../shared/types'
import { AV1_FALLBACK, ffmpegErrorText } from '../shared/ffmpeg'
import { av1Fallback, withCodecs } from './decoder'
import { FFMPEG } from './paths'
import { renderLayerPng, renderOverlay, type CancelToken } from './render'
import { writeExportLog } from './exportLog'
import { even } from '../shared/num'


interface Core {
  W: number
  H: number
  fps: number
  format: 'h264' | 'prores422'
  quality: ExportRequest['quality']
  burn: boolean
  style: SubtitleStyle
  framing?: FramingOpt
  master?: GraphOpts['master']
}

/** Запуск ffmpeg с прогрессом на шкале pre..1; при ошибке или отмене недописанный файл удаляется. */
async function runFfmpeg(cmd: ExportCommand, outPath: string, emit: (e: ProgressEvent) => void, cancel: CancelToken, pre = 0, prefix = '', diag?: { title: string; settings: string; inputs: string[] }): Promise<void> {
  const ff = spawn(FFMPEG, cmd.args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  ff.stderr.on('data', (d) => (err += d))
  ff.stdout.on('data', (d: Buffer) => {
    const m = /out_time_us=(\d+)/.exec(d.toString())
    if (m) {
      const v = Math.min(1, Number(m[1]) / 1e6 / cmd.total)
      emit({ stage: 'render', value: pre + v * (1 - pre), label: `${prefix}Экспорт: ${Math.round(v * 100)}%` })
    }
  })
  const exited = new Promise<number | null>((resolve) => ff.on('close', resolve))
  const spawnFailed = new Promise<never>((_, reject) => ff.on('error', reject))
  const watch = setInterval(() => {
    if (cancel.cancelled) ff.kill('SIGKILL')
  }, 200)
  try {
    const code = await Promise.race([exited, spawnFailed])
    if (cancel.cancelled) throw new Error('Отменено')
    if (code !== 0) throw new Error(`ffmpeg: ${ffmpegErrorText(err)}`)
  } catch (e) {
    // сбой (не отмена): полный лог в файл — по нему можно разобраться, не имея доступа к компьютеру пользователя
    if (!cancel.cancelled) {
      await writeExportLog({ title: diag?.title ?? (prefix.trim() || 'Экспорт'), error: e instanceof Error ? e.message : String(e), args: cmd.args, stderr: err, inputs: diag?.inputs ?? [], settings: diag?.settings ?? '' })
    }
    ff.kill('SIGKILL')
    await exited
    await rm(outPath, { force: true })
    throw e
  } finally {
    clearInterval(watch)
  }
}

/** Один проход: слои субтитров во временные ролики, затем ffmpeg собирает всё в outPath. Прогресс — на шкале 0..1. */
async function renderCore(project: Project, o: Core, outPath: string, emit: (e: ProgressEvent) => void, cancel: CancelToken, prefix = ''): Promise<number> {
  // переходы на стыках действуют в экспорте так же, как в предпросмотре
  const p = resolveTransitions(project)
  const layers = o.burn ? subtitleLayers(p) : []
  // надписи рисуются картинками (скрытая дорожка надпись скрывает)
  const hiddenTracks = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id))
  const texts = p.items.filter((i) => ((i.kind === 'text' && i.plate) || (i.kind === 'shape' && i.shape)) && !hiddenTracks.has(i.trackId))
  const tmp = layers.length > 0 || texts.length > 0 ? await mkdtemp(join(app.getPath('temp'), 'ts-subs-')) : null
  // доля шкалы прогресса, отданная на рисование слоёв субтитров
  const pre = layers.length > 0 ? 0.3 : 0
  const subLayers: SubLayerInput[] = []

  try {
    for (let k = 0; k < layers.length; k++) {
      const l = layers[k]
      const dur = Math.max(0.2, l.end - l.start)
      const file = join(tmp as string, `layer${k}.mov`)
      const label = layers.length > 1 ? `Субтитры: слой ${k + 1} из ${layers.length}` : 'Субтитры'
      await renderOverlay(
        {
          words: l.words.map((w, id) => ({ id, text: w.text, start: Math.max(0, w.start - l.start), end: Math.max(0.02, w.end - l.start) })),
          style: o.style,
          duration: dur,
          width: o.W,
          height: o.H,
          fps: o.fps,
          format: 'animation',
          quality: o.quality,
          greenColor: '#00FF00',
          withAudio: false,
          suggestedName: 'layer'
        },
        file,
        (e) => emit({ stage: 'render', value: ((k + e.value) / layers.length) * pre, label: `${prefix}${label} — ${Math.round(e.value * 100)}%` }),
        cancel
      )
      subLayers.push({ trackId: l.trackId, path: file, start: l.start, end: l.start + dur })
    }

    const textLayers: TextLayerInput[] = []
    for (let k = 0; k < texts.length; k++) {
      if (cancel.cancelled) throw new Error('Отменено')
      const it = texts[k]
      const file = join(tmp as string, `plate${k}.png`)
      emit({ stage: 'render', value: pre * (k / texts.length) * 0.2, label: `${prefix}Надписи: ${k + 1} из ${texts.length}` })
      await renderLayerPng({ plate: it.plate ?? undefined, shape: it.shape ?? undefined, flipH: it.frame.flipH === 1, flipV: it.frame.flipV === 1 }, o.W, o.H, file)
      textLayers.push({ itemId: it.id, trackId: it.trackId, path: file, start: it.start, end: itemEnd(it) })
    }
    // сборка ffmpeg без libdav1d (Windows): AV1 читаем запасным декодером, иначе поток пустой и экспорт падает
    const av1 = (await av1Fallback()) ? AV1_FALLBACK : undefined
    const cmd = buildExport(av1 ? await withCodecs(p) : p, { W: o.W, H: o.H, fps: o.fps, format: o.format, quality: o.quality, subLayers, framing: o.framing, master: o.master, textLayers, av1Decoder: av1 }, outPath)
    const inputs = p.media.map((m) => `${m.name} · ${m.videoCodec ?? (m.hasVideo ? 'видео' : 'звук')} · ${m.width ?? '?'}x${m.height ?? '?'} · ${Math.round(m.duration)} с${m.hasAlpha ? ' · альфа' : ''}`)
    const settings = `кадр ${o.W}x${o.H}, ${o.fps} к/с, ${o.format}, качество ${o.quality}, субтитры ${o.burn ? 'вшиваются' : 'нет'}${o.framing ? `, кадрирование ${o.framing.mode}` : ''}${av1 ? `, запасной декодер AV1 ${av1}` : ''}`
    await runFfmpeg(cmd, outPath, emit, cancel, pre, prefix, { title: prefix.trim() || 'Экспорт таймлайна', settings, inputs })
    return cmd.total
  } finally {
    if (tmp) await rm(tmp, { recursive: true, force: true })
  }
}

export async function exportTimeline(
  p: Project,
  req: ExportRequest,
  outPath: string,
  emit: (e: ProgressEvent) => void,
  cancel: CancelToken
): Promise<ExportResult> {
  const started = Date.now()
  if (req.format === 'overlay') return exportOverlayOnly(p, req, outPath, emit, cancel, started)
  if (isAudioFormat(req.format)) {
    // переходы действуют на звук так же, как в видео
    const cmd = buildAudioExport(resolveTransitions(p), { format: req.format, quality: req.quality }, outPath)
    await runFfmpeg(cmd, outPath, emit, cancel)
    emit({ stage: 'render', value: 1, label: 'Экспорт готов' })
    return { path: outPath, seconds: (Date.now() - started) / 1000, bytes: (await stat(outPath)).size, duration: cmd.total }
  }
  const duration = await renderCore(
    p,
    { W: even(req.width), H: even(req.height), fps: req.fps, format: req.format, quality: req.quality, burn: req.burnSubtitles, style: normalizeStyle(p.style ?? DEFAULT_STYLE) },
    outPath,
    emit,
    cancel
  )
  emit({ stage: 'render', value: 1, label: 'Экспорт готов' })
  return { path: outPath, seconds: (Date.now() - started) / 1000, bytes: (await stat(outPath)).size, duration }
}

/** Клипы «Нарезки» в папку: на каждую выбранную рамку — ролик 9:16 из того, что лежит на таймлайне в её границах, и .txt. */
export async function exportClips(
  p: Project,
  req: ClipsExportRequest,
  dir: string,
  emit: (e: ProgressEvent) => void,
  cancel: CancelToken
): Promise<ClipsExportResult> {
  const started = Date.now()
  const chosen = orderedClips(p).filter((c) => req.clipIds.includes(c.clip.id))
  if (chosen.length === 0) throw new Error('Не выбрано ни одного клипа')
  // клип без видео на таймлайне режется из своего файла; ошибка — только если и файла в проекте уже нет
  const missing = chosen.find((c) => !c.at && !mediaOf(p, c.clip.mediaId))
  if (missing) throw new Error(`Файла клипа «${missing.clip.title || 'без названия'}» уже нет в проекте — сними галочку`)
  await mkdir(dir, { recursive: true })
  const files: string[] = []
  let bytes = 0

  for (let k = 0; k < chosen.length; k++) {
    if (cancel.cancelled) throw new Error('Отменено')
    const { clip, at } = chosen[k]
    const base = clipFileBase(k, clip)
    const out = join(dir, `${base}.mp4`)
    const cp = withClipLook(at ? cropProject(p, at.start, at.end) : (clipSourceProject(p, clip) as Project), clip.look)
    await renderCore(
      cp,
      { W: CLIP_W, H: CLIP_H, fps: p.fps, format: 'h264', quality: req.quality, burn: req.burnSubtitles, style: clipStyleFor(p.style, clip.look), framing: { mediaId: clip.mediaId, mode: clip.framing, offsetX: clip.offsetX }, master: clipMaster(clip.look) },
      out,
      (e) => emit({ stage: 'render', value: (k + e.value) / chosen.length, label: e.label }),
      cancel,
      `Клип ${k + 1} из ${chosen.length}. `
    )
    files.push(out)
    bytes += (await stat(out)).size
    if (req.writeText) {
      const txt = join(dir, `${base}.txt`)
      await writeFile(txt, clipText(clip))
      files.push(txt)
    }
  }
  emit({ stage: 'render', value: 1, label: `Готово: ${chosen.length} клипов` })
  return { dir, files, clips: chosen.length, seconds: (Date.now() - started) / 1000, bytes }
}

/** Только субтитры: прозрачный (или зелёный) ролик на всю длину таймлайна — для наложения в другом редакторе. */
async function exportOverlayOnly(
  p: Project,
  req: ExportRequest,
  outPath: string,
  emit: (e: ProgressEvent) => void,
  cancel: CancelToken,
  started: number
): Promise<ExportResult> {
  const words = timelineWords(p)
  if (words.length === 0) throw new Error('На таймлайне нет субтитров: нажми «Субтитры»')
  const duration = projectDuration(p)
  const r = await renderOverlay(
    {
      words,
      style: normalizeStyle(p.style ?? DEFAULT_STYLE),
      duration,
      width: req.width,
      height: req.height,
      fps: req.fps,
      format: req.overlayFormat ?? 'animation',
      quality: req.quality,
      greenColor: req.greenColor ?? '#00FF00',
      withAudio: false,
      suggestedName: 'subs'
    },
    outPath,
    emit,
    cancel
  )
  return { path: r.path, seconds: (Date.now() - started) / 1000, bytes: r.bytes, duration }
}

/**
 * Экспорт таймлайна одним файлом. Команда собирается в shared/exportGraph.ts. Каждый слой субтитров
 * (дорожка) сначала рисуется во временный прозрачный ролик тем же кодом, что и оверлей «для CapCut»,
 * потом ffmpeg вставляет эти ролики в свои слои среди видео и сводит звук.
 */
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { CLIP_H, CLIP_W, clipFileBase, clipMaster, clipSourceProject, clipStyleFor, clipText, cropProject, orderedClips, withClipLook } from '../shared/cut'
import { resolveTransitions } from '../shared/transitions'
import { buildAudioExport, buildExport, type ExportCommand, type FramingOpt, type GraphOpts, type SubLayerInput, type TextLayerInput } from '../shared/exportGraph'
import { itemEnd, mediaOf, projectDuration, subtitleLayers, timelineWords, type Project } from '../shared/project'
import { DEFAULT_STYLE, normalizeStyle, type SubtitleStyle } from '../shared/timeline'
import { isAudioFormat, type ClipsExportRequest, type ClipsExportResult, type ExportRequest, type ExportResult, type ProgressEvent } from '../shared/types'
import { ffmpegErrorText } from '../shared/ffmpeg'
import { av1InputArgs, withCodecs } from './decoder'
import { exportEncoder, markGpuFailed } from './gpu'
import { externalEncodeArgs, GPU_API_TITLE, gpuVideoArgs } from '../shared/gpu'
import { FFMPEG } from './paths'
import { renderLayerPng, renderOverlay, type CancelToken } from './render'
import { builtinAssFont, subtitleFontsDir, writeAssLayer } from './assSubs'
import { readFontInfo } from './fontInfo'
import type { AssFont } from '../shared/ass'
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

/** Второй ffmpeg, который кодирует готовые кадры из stdin первого (Linux: системный, с видеокартой). */
interface Encoder {
  ffmpeg: string
  args: string[]
}

/**
 * Запуск ffmpeg с прогрессом на шкале pre..1; при ошибке или отмене недописанный файл удаляется.
 * С encoder: встроенный ffmpeg собирает кадры и отдаёт их без сжатия в канал, encoder кодирует и пишет файл.
 */
async function runFfmpeg(
  cmd: ExportCommand,
  outPath: string,
  emit: (e: ProgressEvent) => void,
  cancel: CancelToken,
  pre = 0,
  prefix = '',
  diag?: { title: string; settings: string; inputs: string[] },
  encoder?: Encoder
): Promise<void> {
  const ff = spawn(FFMPEG, cmd.args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const enc = encoder ? spawn(encoder.ffmpeg, encoder.args, { stdio: ['pipe', 'pipe', 'pipe'] }) : null
  let err = ''
  let encErr = ''
  ff.stderr.on('data', (d) => (err += d))
  // прогресс пишет тот, кто кодирует
  const progressOut = enc ? enc.stdout : ff.stdout
  progressOut.on('data', (d: Buffer) => {
    const m = /out_time_us=(\d+)/.exec(d.toString())
    if (m) {
      const v = Math.min(1, Number(m[1]) / 1e6 / cmd.total)
      emit({ stage: 'render', value: pre + v * (1 - pre), label: `${prefix}Экспорт: ${Math.round(v * 100)}%` })
    }
  })
  if (enc) {
    enc.stderr.on('data', (d) => (encErr += d))
    // кодировщик упал — первый получит EPIPE; это не повод ронять приложение, ошибку покажет код выхода
    enc.stdin.on('error', () => {})
    ff.stdout.pipe(enc.stdin)
    // Один из двух упал — второго останавливаем сразу: иначе сборщик кадров повиснет на полном канале, который никто
    // не читает (кодировщик умер), а кодировщик — дописывать обрывок ролика как будто всё в порядке.
    enc.on('close', (c) => {
      if (c !== 0) ff.kill('SIGKILL')
    })
    ff.on('close', (c) => {
      if (c !== 0) enc.kill('SIGKILL')
    })
  }
  const exited = new Promise<number | null>((resolve) => ff.on('close', resolve))
  const encExited = enc ? new Promise<number | null>((resolve) => enc.on('close', resolve)) : Promise.resolve(0)
  const spawnFailed = new Promise<never>((_, reject) => {
    ff.on('error', reject)
    enc?.on('error', reject)
  })
  const kill = (): void => {
    ff.kill('SIGKILL')
    enc?.kill('SIGKILL')
  }
  const watch = setInterval(() => {
    if (cancel.cancelled) kill()
  }, 200)
  try {
    const [code, encCode] = await Promise.race([Promise.all([exited, encExited]), spawnFailed])
    if (cancel.cancelled) throw new Error('Отменено')
    if (encCode !== 0) throw new Error(`ffmpeg (видеокарта): ${ffmpegErrorText(encErr || err)}`)
    if (code !== 0) throw new Error(`ffmpeg: ${ffmpegErrorText(err)}`)
  } catch (e) {
    // сбой (не отмена): полный лог в файл — по нему можно разобраться, не имея доступа к компьютеру пользователя
    if (!cancel.cancelled) {
      await writeExportLog({
        title: diag?.title ?? (prefix.trim() || 'Экспорт'),
        error: e instanceof Error ? e.message : String(e),
        args: encoder ? [...cmd.args, '|', encoder.ffmpeg, ...encoder.args] : cmd.args,
        stderr: encoder ? `${err}\n--- кодировщик (${encoder.ffmpeg}) ---\n${encErr}` : err,
        inputs: diag?.inputs ?? [],
        settings: diag?.settings ?? ''
      })
    }
    kill()
    await Promise.all([exited, encExited])
    await rm(outPath, { force: true })
    throw e
  } finally {
    clearInterval(watch)
  }
}

/** Один проход: слои субтитров во временные ролики, затем ffmpeg собирает всё в outPath. Прогресс — на шкале 0..1. */
/** Чем закодирован ролик и не пришлось ли откатиться с видеокарты на процессор. */
interface CoreResult {
  total: number
  encoder: string
  gpuFailed: boolean
}

const CPU_LABEL = 'процессор (x264)'

async function renderCore(project: Project, o: Core, outPath: string, emit: (e: ProgressEvent) => void, cancel: CancelToken, prefix = ''): Promise<CoreResult> {
  // переходы на стыках действуют в экспорте так же, как в предпросмотре
  const p = resolveTransitions(project)
  const layers = o.burn ? subtitleLayers(p) : []
  // надписи рисуются картинками (скрытая дорожка надпись скрывает)
  const hiddenTracks = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id))
  const texts = p.items.filter((i) => ((i.kind === 'text' && i.plate) || (i.kind === 'shape' && i.shape)) && !hiddenTracks.has(i.trackId))
  const tmp = layers.length > 0 || texts.length > 0 ? await mkdtemp(join(app.getPath('temp'), 'ts-subs-')) : null
  // доля шкалы прогресса на подготовку слоёв субтитров (раскладка и ASS — секунды)
  const pre = layers.length > 0 ? 0.03 : 0
  const subLayers: SubLayerInput[] = []

  try {
    // шрифт субтитров для libass: встроенный — из resources/fonts; свой — копия файла во временной папке
    let fontsDir = subtitleFontsDir()
    let font: AssFont | undefined
    if (layers.length > 0 && o.style.font === 'custom' && o.style.customFontPath) {
      const info = await readFontInfo(o.style.customFontPath)
      if (!info) throw new Error('Свой шрифт субтитров не читается: для экспорта нужен файл TTF или OTF')
      fontsDir = join(tmp as string, 'fonts')
      await mkdir(fontsDir, { recursive: true })
      await copyFile(o.style.customFontPath, join(fontsDir, `custom${extname(o.style.customFontPath).toLowerCase()}`))
      font = { family: info.family, weight: o.style.weight, metrics: info.metrics }
    }
    for (let k = 0; k < layers.length; k++) {
      if (cancel.cancelled) throw new Error('Отменено')
      const l = layers[k]
      const file = join(tmp as string, `layer${k}.ass`)
      emit({ stage: 'render', value: (k / layers.length) * pre, label: `${prefix}Субтитры${layers.length > 1 ? `: слой ${k + 1} из ${layers.length}` : ''}` })
      // время событий — время таймлайна: libass рисует их прямо на собранном кадре
      await writeAssLayer(
        { words: l.words.map((w, id) => ({ id, text: w.text, start: w.start, end: w.end })), style: o.style, W: o.W, H: o.H, fps: o.fps, duration: l.end },
        file,
        font ?? builtinAssFont(o.style)
      )
      subLayers.push({ trackId: l.trackId, ass: file, fontsDir, start: l.start, end: l.end })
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
    // сборка ffmpeg без libdav1d (Windows): AV1 читаем видеокартой (d3d11va) или запасным libaom, иначе поток пустой
    const av1 = await av1InputArgs()
    const pp = av1.length ? await withCodecs(p) : p
    const opts = { W: o.W, H: o.H, fps: o.fps, format: o.format, quality: o.quality, subLayers, framing: o.framing, master: o.master, textLayers, av1Args: av1.length ? av1 : undefined }
    const inputs = p.media.map((m) => `${m.name} · ${m.videoCodec ?? (m.hasVideo ? 'видео' : 'звук')} · ${m.width ?? '?'}x${m.height ?? '?'} · ${Math.round(m.duration)} с${m.hasAlpha ? ' · альфа' : ''}`)
    const settings = (enc: string): string =>
      `кадр ${o.W}x${o.H}, ${o.fps} к/с, ${o.format}, качество ${o.quality}, кодирует ${enc}, субтитры ${o.burn ? 'вшиваются' : 'нет'}${o.framing ? `, кадрирование ${o.framing.mode}` : ''}${av1.length ? `, AV1 читается: ${av1.join(' ')}` : ''}`
    const title = prefix.trim() || 'Экспорт таймлайна'

    // H.264 на видеокарте, если она есть и работает; упала — тот же ролик заново на процессоре (слои субтитров уже готовы)
    const gpu = o.format === 'h264' ? await exportEncoder() : null
    let gpuFailed = false
    if (gpu) {
      const label = `${gpu.card} · ${GPU_API_TITLE[gpu.api]}`
      // TS_GPU_BREAK=1 — для автотестов: заставить кодировщик видеокарты упасть и проверить откат на процессор
      const broken = process.env['TS_GPU_BREAK'] === '1' ? ['-this_option_breaks_gpu_encoding'] : []
      try {
        if (gpu.ffmpeg) {
          const cmd = buildExport(pp, { ...opts, pipeRaw: true }, outPath)
          await runFfmpeg(cmd, outPath, emit, cancel, pre, prefix, { title, settings: settings(label), inputs }, { ffmpeg: gpu.ffmpeg, args: [...broken, ...externalEncodeArgs(gpu, o.quality, outPath)] })
          return { total: cmd.total, encoder: label, gpuFailed: false }
        }
        const g = gpuVideoArgs(gpu, o.quality)
        const cmd = buildExport(pp, { ...opts, gpu: { pre: g.pre, video: [...broken, ...g.video] } }, outPath)
        await runFfmpeg(cmd, outPath, emit, cancel, pre, prefix, { title, settings: settings(label), inputs })
        return { total: cmd.total, encoder: label, gpuFailed: false }
      } catch (e) {
        if (cancel.cancelled) throw e
        // лог сбоя уже записан; до перезапуска приложения видеокарту больше не пробуем
        markGpuFailed()
        gpuFailed = true
        emit({ stage: 'render', value: pre, label: `${prefix}Видеокарта не справилась — повторяю на процессоре` })
      }
    }
    const cmd = buildExport(pp, opts, outPath)
    await runFfmpeg(cmd, outPath, emit, cancel, pre, prefix, { title, settings: settings(CPU_LABEL), inputs })
    return { total: cmd.total, encoder: CPU_LABEL, gpuFailed }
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
  const r = await renderCore(
    p,
    { W: even(req.width), H: even(req.height), fps: req.fps, format: req.format, quality: req.quality, burn: req.burnSubtitles, style: normalizeStyle(p.style ?? DEFAULT_STYLE) },
    outPath,
    emit,
    cancel
  )
  emit({ stage: 'render', value: 1, label: 'Экспорт готов' })
  return { path: outPath, seconds: (Date.now() - started) / 1000, bytes: (await stat(outPath)).size, duration: r.total, encoder: r.encoder, gpuFailed: r.gpuFailed }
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
  let encoder = CPU_LABEL
  let gpuFailed = false

  for (let k = 0; k < chosen.length; k++) {
    if (cancel.cancelled) throw new Error('Отменено')
    const { clip, at } = chosen[k]
    const base = clipFileBase(k, clip)
    const out = join(dir, `${base}.mp4`)
    const cp = withClipLook(at ? cropProject(p, at.start, at.end) : (clipSourceProject(p, clip) as Project), clip.look)
    const r = await renderCore(
      cp,
      { W: CLIP_W, H: CLIP_H, fps: p.fps, format: 'h264', quality: req.quality, burn: req.burnSubtitles, style: clipStyleFor(p.style, clip.look), framing: { mediaId: clip.mediaId, mode: clip.framing, offsetX: clip.offsetX }, master: clipMaster(clip.look) },
      out,
      (e) => emit({ stage: 'render', value: (k + e.value) / chosen.length, label: e.label }),
      cancel,
      `Клип ${k + 1} из ${chosen.length}. `
    )
    encoder = r.encoder
    gpuFailed ||= r.gpuFailed
    files.push(out)
    bytes += (await stat(out)).size
    if (req.writeText) {
      const txt = join(dir, `${base}.txt`)
      await writeFile(txt, clipText(clip))
      files.push(txt)
    }
  }
  emit({ stage: 'render', value: 1, label: `Готово: ${chosen.length} клипов` })
  return { dir, files, clips: chosen.length, seconds: (Date.now() - started) / 1000, bytes, encoder, gpuFailed }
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

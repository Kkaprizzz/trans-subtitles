import { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } from 'electron'
import { existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'

// Приложение переименовано в «Бобину», но данные (проекты, ключ ИИ, модели, кэш) остаются в прежней папке
// «Trans Subtitles»: Electron берёт папку от productName. Чужой --user-data-dir (тесты) не трогаем.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), 'Trans Subtitles'))
import { CUSTOM_EXT } from '../shared/fonts'
import { autoSeriesCap } from '../shared/clipsSeries'
import { analyzeClips, autoClipCap, CLOUD_WINDOWS, JUDGE_CHARS, windowCharsForTpm } from '../shared/clipsAnalyze'
import { slug } from '../shared/cut'
import { isAudioFormat, type AiSettingsPatch, type AnalyzeRequest, type ClipsExportRequest, type ExportRequest, type MediaInfo, type ModelId, type ProgressEvent } from '../shared/types'
import { getAiSettings, resolveAi, setAiSettings } from './aiConfig'
import { chat } from './llm'
import { getPeaks } from './peaks'
import { deleteProject, duplicateProject, exportProjectFile, importProjectFile, listProjects, projectCover, readProject, restoreProject, writeProject, openProject } from './projectStore'
import { exportClips, exportTimeline } from './exportTimeline'
import { cancelLogWritten, lastExportLog, resetExportLog, writeExportLog } from './exportLog'
import { gpuStatus, recheckGpu } from './gpu'
import { subtitleFontList } from './assSubs'
import { readFontInfo } from './fontInfo'
import { thumbnail } from './thumbs'
import { addBanners, listBanners, removeBanner, renameBanner } from './banners'
import { detectFaces, downloadFaceModel, facePreview, faceStatus } from './face'
import { FACE_FPS } from '../shared/face'
import { newProjectStyle } from '../shared/stylePresets'
import { beyondNotes, isNewerFormat, NEWER_FORMAT_TEXT, newProject, refreshMedia, sanitizeProject, type Project } from '../shared/project'
import { mkdir, readFile as readFileAsync } from 'node:fs/promises'
import { transcribe, transcribeRange } from './asr'
import { allowedFonts, allowFontFile } from './fontFiles'
import { probeMedia } from './media'
import { buildPreview } from './preview'
import { downloadModel, listModels } from './models'
import { checkNow, installUpdate, setupUpdater } from './updater'
import { cacheInfo, clearCache, getAppSettings, setAppSettings } from './appSettings'
import { Downloads } from './downloads'
import { extractInfo, maybeUpdateYtDlp, ytDlpStatus } from './ytdlp'
import { cleanUrl, type DlRequest } from '../shared/download'
import { disposeRenderWindow, type CancelToken } from './render'
import { serveFile } from './serveFile'
import { servePhoneFile } from './phone/files'
import { exportPhone } from './phone/export'
import { registerPhoneIpc } from './phone/ipc'
import { sanitizeScenario } from '../shared/phone'
import { cancelYtConnect, connectYtAccount, getYtSettings, removeYtAccount, selectYtAccount, setYtKeys } from './youtube'
import { cancelPublish, forgetPublishFile, publishing, listPublishFiles, pickPublishFile, publishJobs, registerPublishFiles } from './youtubeUpload'
import { parseSuggestion, suggestSystem, suggestUser, type PublishJob, type YtKeysPatch } from '../shared/youtube'

// Схема media:// отдаёт в <video> только те файлы, которые пользователь сам выбрал.
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: 'font', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  // режим «Телефон»: шрифты, эмодзи, подарки и картинки из его папки
  { scheme: 'phone', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
])

const allowedMedia = new Set<string>()
/** Файлы открытых проектов, которых не было на диске или они не читались: показывать их нельзя, а сохранять проект с ними — можно. */
const knownMedia = new Set<string>()

let win: BrowserWindow | null = null
let renderCancel: CancelToken | null = null
/** окно закрывают после подтверждения «прервать»: второй раз вопрос не задаём */
let closing = false

/** Живое окно или null: после закрытия переменная win ещё держит уничтоженный объект, а любое обращение к нему кидает исключение. */
const live = (): BrowserWindow | null => (win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win : null)

/** Отправить событие в окно, если оно ещё есть. */
const toWin = (channel: string, payload: unknown): void => {
  live()?.webContents.send(channel, payload)
}

/** последний шаг экспорта и он же в момент отмены: если отменят, пока ffmpeg не работает (завис другой шаг), он попадёт в лог */
let lastRenderStep: { label: string; at: number } | null = null
let cancelStep: string | null = null
const send = (e: ProgressEvent): void => {
  if (e.stage === 'render') lastRenderStep = { label: e.label, at: Date.now() }
  toWin('progress', e)
}

/** Отменить идущий экспорт (кнопка «Отменить» или закрытие окна). */
const cancelRender = (): void => {
  if (!renderCancel || renderCancel.cancelled) return
  renderCancel.cancelled = true
  cancelStep = lastRenderStep ? `«${lastRenderStep.label}», ${((Date.now() - lastRenderStep.at) / 1000).toFixed(1)} с назад` : 'шагов ещё не было'
}

/** Отмена, когда ffmpeg не работал (его лог не записан): короткий лог хотя бы с последним шагом экспорта. */
async function logCancelOutsideFfmpeg(title: string): Promise<void> {
  if (!renderCancel?.cancelled || cancelLogWritten()) return
  await writeExportLog({ title, error: 'Отменено пользователем', cancelled: true, args: [], stderr: '', inputs: [], settings: '', progress: `ffmpeg в момент отмены не работал\nпоследний шаг: ${cancelStep ?? 'неизвестно'}` })
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1360,
    height: 840,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0e0e10',
    // своя верхняя строка с кнопками окна (как в CapCut): системную рамку убираем
    frame: false,
    // показываем после первой отрисовки: сразу с заставкой, без пустого окна
    show: false,
    title: 'Бобина',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.setMenuBarVisibility(false)
  win.once('ready-to-show', () => {
    live()?.maximize()
    live()?.show()
  })
  const sendState = (): void => toWin('win-state', { maximized: !!live()?.isMaximized() })
  // закрыть окно посреди экспорта или загрузки на YouTube — потерять работу: спрашиваем
  win.on('close', (e) => {
    const w = live()
    if (!w || closing) return
    const exporting = renderCancel !== null
    const uploading = publishing()
    if (!exporting && !uploading) return
    const what = exporting ? 'экспорт' : 'загрузка на YouTube'
    // TS_CLOSE_CHOICE=0|1 — только для автотестов окна: ответ на вопрос без диалога (0 — остаться, 1 — закрыть и прервать)
    const forced = process.env['TS_CLOSE_CHOICE']
    const choice =
      forced !== undefined
        ? Number(forced)
        : dialog.showMessageBoxSync(w, {
            type: 'warning',
            buttons: ['Остаться', 'Закрыть и прервать'],
            defaultId: 0,
            cancelId: 0,
            title: exporting ? 'Идёт экспорт' : 'Идёт загрузка на YouTube',
            message: exporting ? 'Идёт экспорт' : 'Идёт загрузка на YouTube',
            detail: `Если закрыть Бобину сейчас, ${what} прервётся${exporting ? ', недописанные файлы будут удалены' : ': недогруженные ролики придётся отправлять заново'}.`
          })
    e.preventDefault()
    if (choice === 0) return
    closing = true
    if (uploading) cancelPublish()
    cancelRender()
    // ждём, пока ffmpeg остановится и недописанные файлы удалятся (не дольше 8 с), и закрываем окно по-настоящему
    void (async () => {
      for (let i = 0; i < 80 && (renderCancel !== null || publishing()); i++) await new Promise((r) => setTimeout(r, 100))
      live()?.close()
    })()
  })
  // Закрыли главное окно — выходим совсем. Иначе скрытое окно рендера удерживало бы процесс: он висел бы без окна,
  // а повторный запуск упирался в него и не открывался.
  win.on('closed', () => {
    win = null
    closing = false
    if (process.platform !== 'darwin') app.quit()
  })
  win.on('maximize', sendState)
  win.on('unmaximize', sendState)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Окно никуда не уходит со своей страницы: иначе перетащенный в окно файл откроется вместо
  // приложения и получит доступ к window.api (preload подключается к любой странице окна).
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== live()?.webContents.getURL()) e.preventDefault()
  })
  if (process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

/** Открыть файл: прочитать свойства и разрешить отдавать его окну через media://. */
async function openMedia(path: string): Promise<MediaInfo> {
  const info = await probeMedia(path)
  allowedMedia.add(info.path)
  return info
}

/**
 * Файлы проекта перед записью и экспортом: пропавший файл — понятная ошибка при экспорте; существующий обязан быть выбран
 * через приложение или уже лежать в открытом проекте. Файл мог побиться или вернуться на диск после открытия (флешка):
 * записи проекта это не мешает, иначе терялась бы вся работа.
 */
function checkMedia(p: Project, forExport: boolean): void {
  const used = new Set([...p.items.map((i) => i.mediaId), ...p.clips.map((c) => c.mediaId)])
  for (const m of p.media) {
    if (!existsSync(m.path)) {
      if (forExport && used.has(m.id)) throw new Error(`Файл не найден: ${m.name}. Найди его в «Медиа»`)
      continue
    }
    if (allowedMedia.has(m.path)) continue
    if (!knownMedia.has(m.path)) throw new Error(`Файл не был добавлен через приложение: ${m.name}`)
    if (forExport && used.has(m.id)) throw new Error(`Файл не читается: ${m.name}. Замени его в «Медиа»`)
  }
}

function registerIpc(): void {
  ipcMain.handle('media:pick', async () => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, {
      title: 'Выбери видео или аудио',
      properties: ['openFile'],
      filters: [
        {
          name: 'Видео и аудио',
          extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac']
        },
        { name: 'Все файлы', extensions: ['*'] }
      ]
    })
    if (r.canceled || !r.filePaths[0]) return null
    return openMedia(r.filePaths[0])
  })

  // Вызывается только из preload по настоящему перетаскиванию (страница сама сюда не достучится).
  ipcMain.handle('media:drop', (_e, path: unknown) => {
    if (typeof path !== 'string' || !path || !existsSync(path)) throw new Error('Перетащенный файл не найден')
    return openMedia(path)
  })

  ipcMain.handle('media:preview', async (_e, mediaPath: string) => {
    if (!allowedMedia.has(mediaPath)) throw new Error('Файл не был открыт в приложении')
    const info = await probeMedia(mediaPath)
    const out = await buildPreview(mediaPath, info.duration, (value) => toWin('preview-progress', { mediaPath, value }), !!info.hasAlpha)
    allowedMedia.add(out)
    return out
  })

  ipcMain.handle('media:dev-initial', async () => {
    const file = process.env['TS_OPEN']
    if (!file) return null
    return openMedia(file)
  })

  ipcMain.handle('render:cancel', () => cancelRender())
  ipcMain.handle('update:install', () => installUpdate())
  ipcMain.handle('app:reveal', (_e, path: string) => shell.showItemInFolder(path))

  // --- проекты монтажки ---
  /**
   * Файлы проекта разрешаем отдавать окну только после проверки ffprobe: это настоящие медиафайлы.
   * Проверка идёт при каждом открытии, и её данные попадают в проект: файл, перезаписанный под тем же именем
   * (новая длина, другой кодек), иначе так и остался бы в проекте со старой длиной.
   */
  const allowProjectMedia = async (p: Project, onFile?: (done: number, total: number) => void): Promise<{ project: Project; missing: string[] }> => {
    for (const m of p.media) knownMedia.add(m.path)
    const lost = new Set<string>()
    const infos = new Map<string, Awaited<ReturnType<typeof probeMedia>>>()
    let next = 0
    let done = 0
    const worker = async (): Promise<void> => {
      while (next < p.media.length) {
        const m = p.media[next++]
        if (!existsSync(m.path)) lost.add(m.id)
        else {
          const known = allowedMedia.has(m.path)
          try {
            const info = await probeMedia(m.path)
            if (!info.hasVideo && !info.hasAudio) throw new Error('не медиа')
            allowedMedia.add(m.path)
            infos.set(m.id, info)
          } catch {
            // уже проверенный файл, который сейчас не читается (например, его как раз перезаписывают), не теряем
            if (!known) lost.add(m.id)
          }
        }
        onFile?.(++done, p.media.length)
      }
    }
    // по нескольку сразу: в проекте с десятками файлов проверка по одному заметно держала открытие
    await Promise.all(Array.from({ length: 4 }, worker))
    let project = p
    for (const m of p.media) {
      const info = infos.get(m.id)
      if (info) project = refreshMedia(project, m.id, info)
    }
    return { project, missing: p.media.filter((m) => lost.has(m.id)).map((m) => m.path) }
  }

  ipcMain.handle('projects:list', () => listProjects())
  ipcMain.handle('projects:cover', async (_e, id: string) => {
    try {
      const c = await projectCover(id)
      if (!c || !existsSync(c.path)) return null
      const t = await thumbnail(c.path, c.duration, false)
      allowedMedia.add(t)
      return t
    } catch {
      return null
    }
  })
  ipcMain.handle('projects:create', async (_e, name: unknown) => {
    const st = await getAppSettings()
    const p = newProject(typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : 'Без названия')
    const [w, h] = st.newCanvas === 'first' ? [0, 0] : st.newCanvas.split('x').map(Number)
    return writeProject({ ...p, app: app.getVersion(), canvas: w && h ? { w, h } : null, fps: st.newFps || p.fps, style: newProjectStyle() })
  })

  // --- настройки приложения, кэш, справка ---
  ipcMain.handle('app:get-settings', () => getAppSettings())
  ipcMain.handle('app:set-settings', (_e, patch: unknown) => setAppSettings(patch && typeof patch === 'object' ? (patch as object) : {}))
  ipcMain.handle('app:pick-folder', async (_e, title: unknown) => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, { title: typeof title === 'string' ? title : 'Выбери папку', properties: ['openDirectory', 'createDirectory'] })
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
  })
  ipcMain.handle('cache:info', () => cacheInfo())
  ipcMain.handle('cache:clear', () => clearCache())
  ipcMain.handle('app:open-data', () => shell.openPath(app.getPath('userData')).then(() => undefined))
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), packaged: app.isPackaged, repo: 'https://github.com/Kkaprizzz/trans-subtitles' }))
  ipcMain.handle('update:check', () => checkNow((e) => toWin('update', e)))
  ipcMain.handle('app:external', (_e, url: unknown) => {
    // наружу — только наш репозиторий, страницы YouTube (загруженное видео, Студия) и консоль Google Cloud (инструкция по ключам)
    if (typeof url === 'string' && url.startsWith('https://github.com/Kkaprizzz/trans-subtitles')) return shell.openExternal(url)
    if (typeof url === 'string' && /^https:\/\/(www\.youtube\.com|studio\.youtube\.com|console\.cloud\.google\.com)\/[A-Za-z0-9_\-/?=&.]*$/.test(url)) return shell.openExternal(url)
  })

  // --- YouTube: ключи, каналы, публикация
  ipcMain.handle('yt:get', () => getYtSettings())
  ipcMain.handle('yt:set-keys', (_e, patch: YtKeysPatch) => setYtKeys(patch && typeof patch === 'object' ? patch : {}))
  ipcMain.handle('yt:connect', () => connectYtAccount())
  ipcMain.handle('yt:cancel-connect', () => cancelYtConnect())
  ipcMain.handle('yt:select', (_e, id: unknown, selected: unknown) => selectYtAccount(String(id), selected === true))
  ipcMain.handle('yt:remove', (_e, id: unknown) => removeYtAccount(String(id)))
  ipcMain.handle('pub:files', () => listPublishFiles())
  ipcMain.handle('pub:add-file', async () => (win ? pickPublishFile(win) : null))
  ipcMain.handle('pub:forget', (_e, path: unknown) => forgetPublishFile(String(path)))
  ipcMain.handle('pub:start', (_e, jobs: unknown) => {
    const list = (Array.isArray(jobs) ? jobs : []).map((j): PublishJob => {
      const o = (j && typeof j === 'object' ? j : {}) as Record<string, unknown>
      return {
        path: String(o.path ?? ''),
        title: String(o.title ?? ''),
        description: String(o.description ?? ''),
        hashtags: Array.isArray(o.hashtags) ? o.hashtags.map(String) : [],
        accountIds: Array.isArray(o.accountIds) ? o.accountIds.map(String) : [],
        publishAt: typeof o.publishAt === 'number' && Number.isFinite(o.publishAt) ? o.publishAt : null
      }
    })
    return publishJobs(list, (e) => toWin('pub-event', e))
  })
  ipcMain.handle('pub:cancel', () => cancelPublish())
  ipcMain.handle('pub:suggest', async (_e, text: unknown) => {
    const t = typeof text === 'string' ? text.trim() : ''
    if (!t) throw new Error('У этого ролика нет текста: ИИ не из чего предлагать')
    const ai = await resolveAi()
    const r = await chat(ai.cfg, [{ role: 'system', content: suggestSystem() }, { role: 'user', content: suggestUser(t) }], { extra: ai.extra, retries: 1, timeoutMs: 90_000, maxTokens: 2000, temperature: 0.5 })
    return parseSuggestion(r.text)
  })
  ipcMain.handle('app:quit', () => app.quit())
  ipcMain.handle('win:minimize', () => live()?.minimize())
  ipcMain.handle('win:toggle-max', () => {
    const w = live()
    if (!w) return false
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
    return w.isMaximized()
  })
  ipcMain.handle('win:close', () => live()?.close())
  ipcMain.handle('win:is-max', () => !!live()?.isMaximized())
  ipcMain.handle('projects:open', async (_e, id: string) => {
    const { project, notes } = await openProject(id, (e) => toWin('open-progress', e))
    const say = (done: number, total: number): void => {
      if (total > 0) toWin('open-progress', { id, name: project.name, canvas: project.canvas, label: `Проверяю файлы: ${done} из ${total}`, value: 0.5 + (0.4 * done) / total })
    }
    say(0, project.media.length)
    const opened = await allowProjectMedia(project, say)
    return { ...opened, notes: [...notes, ...beyondNotes(opened.project)] }
  })
  // пропавший файл мог вернуться при открытом проекте (подключили флешку): окно спрашивает об этом, когда на него переключаются
  ipcMain.handle('media:recheck', async (_e, paths: unknown) => {
    const out: MediaInfo[] = []
    for (const f of Array.isArray(paths) ? paths : []) {
      if (typeof f !== 'string' || !knownMedia.has(f) || !existsSync(f)) continue
      try {
        const info = await probeMedia(f)
        if (!info.hasVideo && !info.hasAudio) continue
        allowedMedia.add(f)
        out.push(info)
      } catch {
        /* ещё не читается: спросим в следующий раз */
      }
    }
    return out
  })
  ipcMain.handle('projects:write', async (_e, p: Project) => {
    // писать можно только проект, файлы которого уже разрешены (открыты через диалог или проверены)
    const clean = sanitizeProject(p)
    if (!clean) throw new Error('Некорректный проект')
    checkMedia(clean, false)
    return writeProject(clean)
  })
  ipcMain.handle('projects:delete', (_e, id: string) => deleteProject(id))
  ipcMain.handle('projects:restore', (_e, id: string) => restoreProject(id))
  ipcMain.handle('projects:duplicate', (_e, id: string) => duplicateProject(id))
  ipcMain.handle('projects:export-file', async (_e, id: string) => {
    if (!win) return null
    const p = await readProject(id)
    const r = await dialog.showSaveDialog(win, {
      title: 'Экспорт проекта',
      defaultPath: join(app.getPath('documents'), `${slug(p.name) || 'Проект'}.tsproj`),
      filters: [{ name: 'Проект Бобины', extensions: ['tsproj'] }]
    })
    if (r.canceled || !r.filePath) return null
    const out = r.filePath.endsWith('.tsproj') ? r.filePath : `${r.filePath}.tsproj`
    await exportProjectFile(id, out)
    return out
  })
  ipcMain.handle('projects:import-file', async () => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, {
      title: 'Импорт проекта',
      properties: ['openFile'],
      filters: [{ name: 'Проект Бобины', extensions: ['tsproj', 'json'] }]
    })
    if (r.canceled || !r.filePaths[0]) return null
    const raw = JSON.parse(await readFileAsync(r.filePaths[0], 'utf8')) as unknown
    if (!sanitizeProject(raw)) throw new Error(isNewerFormat(raw) ? NEWER_FORMAT_TEXT : 'Это не файл проекта Бобины или он повреждён')
    return importProjectFile(r.filePaths[0])
  })
  ipcMain.handle('media:import', async () => {
    if (!win) return []
    const r = await dialog.showOpenDialog(win, {
      title: 'Добавить видео и звук',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Видео и аудио', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac'] },
        { name: 'Все файлы', extensions: ['*'] }
      ]
    })
    if (r.canceled) return []
    const out: MediaInfo[] = []
    for (const f of r.filePaths) {
      try {
        out.push(await openMedia(f))
      } catch {
        /* нечитаемый файл пропускаем */
      }
    }
    return out
  })
  // --- скачивание по ссылке (yt-dlp): очередь живёт в главном процессе, окно только показывает и просит ---
  const downloads = new Downloads({
    folder: async () => (await getAppSettings()).downloadDir ?? join(app.getPath('videos'), 'Бобина'),
    openFile: openMedia
  })
  downloads.on('changed', (tasks) => toWin('downloads', tasks))
  downloads.on('done', (d) => toWin('download-done', d))
  app.on('before-quit', () => downloads.shutdown())
  ipcMain.handle('dl:status', async () => {
    const st = await ytDlpStatus()
    if (st.installed) void maybeUpdateYtDlp()
    return st
  })
  ipcMain.handle('dl:info', (_e, url: unknown) => extractInfo(String(url ?? ''), send))
  ipcMain.handle('dl:start', (_e, req: DlRequest) => {
    const url = cleanUrl(req?.url)
    const okKind = req?.kind === 'video' || req?.kind === 'audio'
    if (!url || !okKind || typeof req.formatId !== 'string' || !req.formatId || req.formatId.length > 400 || typeof req.projectKey !== 'string') throw new Error('Некорректный запрос на скачивание')
    return downloads.add({
      projectKey: req.projectKey,
      url,
      title: String(req.title ?? '').slice(0, 300),
      duration: typeof req.duration === 'number' && Number.isFinite(req.duration) ? req.duration : null,
      kind: req.kind,
      label: String(req.label ?? '').slice(0, 20),
      formatId: req.formatId,
      filesize: typeof req.filesize === 'number' && Number.isFinite(req.filesize) ? req.filesize : null
    })
  })
  ipcMain.handle('dl:cancel', (_e, id: unknown) => downloads.cancel(String(id)))
  ipcMain.handle('dl:list', () => downloads.list())
  // --- поиск лица: модель, кадр с рамками, трек по отрезку ---
  const faceAborts = new Set<AbortController>()
  ipcMain.handle('face:status', () => faceStatus())
  ipcMain.handle('face:download', () => downloadFaceModel(send))
  ipcMain.handle('face:preview', async (_e, mediaPath: string, t: number) => {
    if (!allowedMedia.has(mediaPath)) throw new Error('Файл не был выбран через диалог')
    const ac = new AbortController()
    faceAborts.add(ac)
    try {
      return await facePreview(mediaPath, Math.max(0, Number(t) || 0), ac.signal)
    } finally {
      faceAborts.delete(ac)
    }
  })
  ipcMain.handle('face:track', async (_e, mediaPath: string, from: number, to: number, speaker: unknown) => {
    if (!allowedMedia.has(mediaPath)) throw new Error('Файл не был выбран через диалог')
    const ac = new AbortController()
    faceAborts.add(ac)
    try {
      return await detectFaces(mediaPath, Math.max(0, Number(from) || 0), Math.max(0, Number(to) || 0), FACE_FPS, send, ac.signal, speaker === true)
    } finally {
      faceAborts.delete(ac)
    }
  })
  ipcMain.handle('face:cancel', () => {
    for (const ac of faceAborts) ac.abort()
  })

  // --- библиотека баннеров: общая для всех проектов, хранит ссылки на файлы ---
  /** Каждый файл из библиотеки разрешён к показу окну (после перезапуска приложения тоже). */
  const listAllowed = async (): Promise<Awaited<ReturnType<typeof listBanners>>> => {
    const list = await listBanners()
    for (const b of list) if (!b.missing) allowedMedia.add(b.path)
    return list
  }
  ipcMain.handle('banners:list', () => listAllowed())
  ipcMain.handle('banners:add', async () => {
    if (!win) return listAllowed()
    const r = await dialog.showOpenDialog(win, {
      title: 'Добавить баннеры',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Видео', extensions: ['mov', 'webm', 'mp4', 'mkv', 'avi', 'm4v'] },
        { name: 'Все файлы', extensions: ['*'] }
      ]
    })
    if (r.canceled) return listAllowed()
    const infos: MediaInfo[] = []
    for (const f of r.filePaths) {
      try {
        infos.push(await openMedia(f))
      } catch {
        /* нечитаемый файл пропускаем */
      }
    }
    await addBanners(infos)
    return listAllowed()
  })
  // файлы, брошенные в окно на вкладку «Баннеры»: путь уже прошёл через media:drop, значит разрешён
  ipcMain.handle('banners:add-files', async (_e, paths: unknown) => {
    const infos: MediaInfo[] = []
    for (const f of Array.isArray(paths) ? paths : []) {
      if (typeof f !== 'string' || !allowedMedia.has(f)) continue
      try {
        infos.push(await probeMedia(f))
      } catch {
        /* пропускаем */
      }
    }
    await addBanners(infos)
    return listAllowed()
  })
  ipcMain.handle('banners:remove', async (_e, id: unknown) => {
    await removeBanner(String(id))
    return listAllowed()
  })
  ipcMain.handle('banners:rename', async (_e, id: unknown, name: unknown) => {
    await renameBanner(String(id), String(name ?? ''))
    return listAllowed()
  })
  ipcMain.handle('media:thumb', async (_e, mediaPath: string, duration: number, alpha: unknown) => {
    if (!allowedMedia.has(mediaPath)) throw new Error('Файл не был выбран через диалог')
    const t = await thumbnail(mediaPath, Number(duration) || 0, alpha === true)
    allowedMedia.add(t)
    return t
  })
  ipcMain.handle('export:log', () => lastExportLog())
  // видеокарта: состояние (режим берём из настроек каждый раз — его могли только что поменять) и повторная проверка
  ipcMain.handle('gpu:status', async () => ({ ...gpuStatus(), mode: (await getAppSettings()).gpuEncode }))
  ipcMain.handle('gpu:recheck', () => recheckGpu())
  ipcMain.handle('export:timeline', async (_e, p: Project, req: ExportRequest) => {
    resetExportLog()
    if (!win) return null
    if (renderCancel) throw new Error('Экспорт уже идёт')
    const clean = sanitizeProject(p)
    if (!clean) throw new Error('Некорректный проект')
    checkMedia(clean, true)
    const audio = isAudioFormat(String(req?.format))
    const side = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 16 && v <= 8192
    if (!audio && (!side(req?.width) || !side(req?.height) || !(typeof req.fps === 'number' && req.fps >= 1 && req.fps <= 120))) throw new Error('Неверный размер или частота кадров')
    const ext = audio ? req.format : req.format === 'prores422' ? 'mov' : 'mp4'
    const suffix = ''
    const forced = process.env['TS_RENDER_OUT']
    let out = forced ? join(forced, `${slug(clean.name) || 'Проект'}${suffix}.${ext}`) : ''
    if (!out) {
      const r = await dialog.showSaveDialog(win, {
        title: audio ? 'Экспорт звука' : 'Экспорт видео',
        defaultPath: join((await getAppSettings()).exportDir ?? app.getPath(audio ? 'music' : 'videos'), `${slug(clean.name) || 'Проект'}${suffix}.${ext}`),
        filters: [{ name: ext === 'mov' ? 'QuickTime MOV' : ext === 'mp3' ? 'MP3' : ext === 'wav' ? 'WAV' : 'MP4', extensions: [ext] }]
      })
      if (r.canceled || !r.filePath) return null
      out = extname(r.filePath).toLowerCase() === `.${ext}` ? r.filePath : `${r.filePath}.${ext}`
    }
    renderCancel = { cancelled: false }
    lastRenderStep = null
    try {
      const r = await exportTimeline(clean, req, out, send, renderCancel)
      // на YouTube уходит только обычное видео: не звук, не оверлей субтитров и не мастер-копия ProRes
      if (req.format === 'h264') await registerPublishFiles([r.path])
      return r
    } catch (e) {
      await logCancelOutsideFfmpeg('Экспорт таймлайна')
      throw e
    } finally {
      renderCancel = null
    }
  })

  // --- режим «Телефон» ---
  registerPhoneIpc({ win: live, send })
  ipcMain.handle('phone:export', async (_e, raw: unknown, toMedia: unknown) => {
    resetExportLog()
    if (!win) return null
    if (renderCancel) throw new Error('Экспорт уже идёт')
    const sc = sanitizeScenario(raw)
    if (!sc) throw new Error('Некорректный сценарий')
    const name = slug(sc.name) || 'Телефон'
    const forced = process.env['TS_RENDER_OUT']
    let out: string
    if (toMedia === true) {
      // в «Медиа» ролик ложится сам, туда же, куда скачанное по ссылке, и прошлый не затирает
      const dir = forced ?? (await getAppSettings()).downloadDir ?? join(app.getPath('videos'), 'Бобина')
      await mkdir(dir, { recursive: true })
      out = freeFile(join(dir, `${name}.mp4`))
    } else if (forced) out = join(forced, `${name}.mp4`)
    else {
      const r = await dialog.showSaveDialog(win, { title: 'Экспорт видео', defaultPath: join((await getAppSettings()).exportDir ?? app.getPath('videos'), `${name}.mp4`), filters: [{ name: 'MP4', extensions: ['mp4'] }] })
      if (r.canceled || !r.filePath) return null
      out = extname(r.filePath).toLowerCase() === '.mp4' ? r.filePath : `${r.filePath}.mp4`
    }
    renderCancel = { cancelled: false }
    lastRenderStep = null
    try {
      const r = await exportPhone(sc, out, send, renderCancel)
      await registerPublishFiles([r.path])
      // ролик уже готов: не прочитался — его просто не предложим открыть в монтажке
      return { ...r, info: toMedia === true ? await openMedia(r.path) : await openMedia(r.path).catch(() => null) }
    } catch (e) {
      await logCancelOutsideFfmpeg('Экспорт телефона')
      throw e
    } finally {
      renderCancel = null
    }
  })

  // --- «Нарезка» ---
  ipcMain.handle('cut:peaks', (_e, mediaPath: string) => {
    if (!allowedMedia.has(mediaPath)) throw new Error('Файл не был выбран через диалог')
    return getPeaks(mediaPath)
  })
  ipcMain.handle('ai:get', () => getAiSettings())
  ipcMain.handle('ai:set', (_e, patch: AiSettingsPatch) => setAiSettings(patch && typeof patch === 'object' ? patch : {}))
  ipcMain.handle('ai:test', async () => {
    const ai = await resolveAi()
    const started = Date.now()
    const r = await chat(ai.cfg, [{ role: 'user', content: 'Ответь ровно этим JSON: {"ok":true}' }], {
      extra: ai.extra,
      retries: 0,
      timeoutMs: 60_000,
      maxTokens: 2000
    })
    let ok = false
    try {
      ok = (JSON.parse(r.text) as { ok?: unknown }).ok === true
    } catch {
      ok = false
    }
    const sec = ((Date.now() - started) / 1000).toFixed(1)
    if (!ok) throw new Error(`Модель ответила, но не тем, что просили (${sec} с): ${r.text.slice(0, 80)}`)
    return `Работает: ${ai.cfg.model}, ответ за ${sec} с`
  })
  ipcMain.handle('clips:analyze', async (_e, req: AnalyzeRequest) => {
    if (analyzeAbort) throw new Error('Поиск моментов уже идёт')
    if (!Array.isArray(req?.words) || req.words.length === 0) throw new Error('Нет слов: сначала распознай речь')
    const num = (v: unknown, lo: number, hi: number, name: string): number => {
      const n = Number(v)
      if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name}: от ${lo} до ${hi}`)
      return n
    }
    const minDur = num(req.minDur, 5, 600, 'Минимальная длина клипа')
    const maxDur = num(req.maxDur, minDur + 1, 900, 'Максимальная длина клипа')
    const runs = Array.isArray(req.runs)
      ? req.runs.filter((r) => r && Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start).map((r) => ({ start: Number(r.start), end: Number(r.end) }))
      : undefined
    const auto = req.count === null
    // «Авто»: потолок по длине того, что видит ИИ (без вырезанного), не меньше трёх
    const span = runs && runs.length > 0 ? runs.reduce((n, r) => n + r.end - r.start, 0) : req.words[req.words.length - 1].end - req.words[0].start
    const series = req.series === true
    const count = auto ? (series ? autoSeriesCap(span) : autoClipCap(span)) : Math.round(num(req.count, 1, series ? 10 : 50, series ? 'Число цепочек' : 'Число клипов'))
    const ai = await resolveAi()
    analyzeAbort = new AbortController()
    const signal = analyzeAbort.signal
    // с лимитом токенов в минуту — окна поменьше; без лимита весь подкаст идёт одним запросом
    const maxTokens = ai.tpm ? 2500 : 32_000
    const windows = ai.tpm
      ? { maxChars: windowCharsForTpm(ai.tpm, maxTokens), overlapChars: 1500 }
      : CLOUD_WINDOWS
    // у сравнения и починки модель думает дольше, чем при поиске (если провайдер это умеет)
    const strongExtra = ai.extra && 'reasoning_effort' in ai.extra ? { ...ai.extra, reasoning_effort: 'high' } : ai.extra
    const started = Date.now()
    send({ stage: 'ai', value: 0.02, label: 'ИИ читает расшифровку…' })
    try {
      const res = await analyzeClips(
        req.words,
        (m) => chat(ai.cfg, m, { signal, maxTokens, extra: ai.extra, retries: 6 }),
        {
          windows,
          minDur,
          maxDur,
          maxClips: count,
          maxPerWindow: ai.tpm ? 12 : 40,
          runs,
          auto,
          freeLength: !series && req.freeLength === true,
          series,
          mediaDuration: runs ? undefined : Number(req.mediaDuration) || undefined,
          coldViewer: !series,
          // строгий отбор: сравнение кандидатов, склейка соседних клипов, починка краёв; модель думает дольше
          judge: !series,
          judgeChars: ai.tpm ? windowCharsForTpm(ai.tpm, maxTokens) : JUDGE_CHARS,
          strongChat: (m) => chat(ai.cfg, m, { signal, maxTokens, extra: strongExtra, retries: 6, timeoutMs: 600_000 })
        },
        (p) =>
          send({
            stage: 'ai',
            value: p.done / p.total,
            label:
              p.stage === 'judge'
                ? series ? 'ИИ сравнивает серии между собой' : 'ИИ сравнивает моменты между собой'
                : p.stage === 'check'
                  ? series ? 'ИИ проверяет, цепляют ли начала серий' : 'ИИ проверяет, понятны ли клипы без контекста'
                  : p.stage === 'fix'
                    ? series ? 'ИИ поправляет начала серий' : 'ИИ поправляет начало и конец клипов'
                    : series
                      ? `ИИ ищет серии: часть ${p.done} из ${p.total}`
                      : `ИИ ищет моменты: часть ${p.done} из ${p.total}`
          }),
        () => signal.aborted
      )
      const seriesOut = res.series ? { chains: res.series.kept, weak: res.series.weak, proposed: res.series.proposed } : undefined
      return { clips: res.clips, warnings: res.warnings, proposed: res.proposed, weak: res.stats.weak, cap: count, notes: res.notes, usage: res.usage, seconds: (Date.now() - started) / 1000, series: seriesOut }
    } finally {
      analyzeAbort = null
    }
  })
  ipcMain.handle('clips:cancel', () => analyzeAbort?.abort())
  ipcMain.handle('export:clips', async (_e, p: Project, req: ClipsExportRequest) => {
    resetExportLog()
    if (!win) return null
    if (renderCancel) throw new Error('Экспорт уже идёт')
    const clean = sanitizeProject(p)
    if (!clean) throw new Error('Некорректный проект')
    checkMedia(clean, true)
    const ids = Array.isArray(req?.clipIds) ? req.clipIds.filter((x): x is string => typeof x === 'string') : []
    // TS_RENDER_OUT — только для автотестов окна: папка без диалога
    let parent = process.env['TS_RENDER_OUT']
    if (!parent) {
      const r = await dialog.showOpenDialog(win, {
        title: 'Куда положить клипы',
        defaultPath: (await getAppSettings()).exportDir ?? app.getPath('videos'),
        properties: ['openDirectory', 'createDirectory']
      })
      if (r.canceled || !r.filePaths[0]) return null
      parent = r.filePaths[0]
    }
    const dir = freeDir(join(parent, `${slug(clean.name) || 'Проект'} — клипы`))
    renderCancel = { cancelled: false }
    lastRenderStep = null
    try {
      const r = await exportClips(clean, { clipIds: ids, quality: req.quality, burnSubtitles: req.burnSubtitles !== false, writeText: req.writeText !== false }, dir, send, renderCancel)
      await registerPublishFiles(r.files)
      return r
    } catch (e) {
      await logCancelOutsideFfmpeg('Экспорт клипов')
      throw e
    } finally {
      renderCancel = null
    }
  })
  ipcMain.handle('font:pick', async () => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, {
      title: 'Выбери файл шрифта',
      properties: ['openFile'],
      filters: [{ name: 'Шрифты', extensions: CUSTOM_EXT.map((e) => e.slice(1)) }]
    })
    if (r.canceled || !r.filePaths[0] || !allowFontFile(r.filePaths[0])) return null
    return { path: r.filePaths[0], name: basename(r.filePaths[0]).replace(/\.[^.]+$/, '') }
  })
  ipcMain.handle('font:allow', (_e, path: string) => allowFontFile(path))
  // субтитры в плеере рисует libass (JASSUB): ему нужны те же шрифты и метрики, что экспорту
  ipcMain.handle('subs:fonts', () => subtitleFontList())
  ipcMain.handle('subs:font-info', (_e, path: unknown) => (typeof path === 'string' && allowedFonts.has(path) ? readFontInfo(path) : null))

  ipcMain.handle('models:list', () => listModels())
  ipcMain.handle('models:download', (_e, id: unknown) => {
    assertModelId(id)
    return downloadModel(id, (value) => send({ stage: 'download', value, label: 'Скачиваю модель' }))
  })
  ipcMain.handle('asr:transcribe-range', async (_e, mediaPath: string, id: unknown, start: unknown, end: unknown, label: unknown) => {
    assertModelId(id)
    if (!allowedMedia.has(mediaPath)) throw new Error('Файл не был выбран через диалог')
    const a = Number(start)
    const b = Number(end)
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b <= a) throw new Error('Неверный отрезок для распознавания')
    const ac = new AbortController()
    asrAborts.add(ac)
    try {
      return await transcribeRange(mediaPath, id, send, { start: a, end: b }, typeof label === 'string' ? label.slice(0, 80) : 'Распознаю речь', ac.signal)
    } finally {
      asrAborts.delete(ac)
    }
  })
  ipcMain.handle('asr:cancel', () => {
    for (const ac of asrAborts) ac.abort()
  })
  ipcMain.handle('asr:transcribe', (_e, mediaPath: string, id: unknown) => {
    assertModelId(id)
    if (!allowedMedia.has(mediaPath)) throw new Error('Файл не был выбран через диалог')
    const ac = new AbortController()
    asrAborts.add(ac)
    return transcribe(mediaPath, id, send, ac.signal).finally(() => asrAborts.delete(ac))
  })
}

let analyzeAbort: AbortController | null = null
/** Идущие распознавания речи: отмена прерывает их все (процесс распознавания и нарезку звука). */
const asrAborts = new Set<AbortController>()

/** Папка, которой ещё нет: «Имя», «Имя (2)», «Имя (3)»… — чтобы не перезаписать прошлый рендер. */
function freeDir(base: string): string {
  if (!existsSync(base)) return base
  for (let i = 2; ; i++) if (!existsSync(`${base} (${i})`)) return `${base} (${i})`
}

/** Файл, которого ещё нет: «Имя.mp4», «Имя (2).mp4»… */
function freeFile(path: string): string {
  if (!existsSync(path)) return path
  const ext = extname(path)
  const base = path.slice(0, -ext.length)
  for (let i = 2; ; i++) if (!existsSync(`${base} (${i})${ext}`)) return `${base} (${i})${ext}`
}

const MODEL_IDS: ModelId[] = ['gigaam-v3', 'whisper-small', 'whisper-turbo']
function assertModelId(id: unknown): asserts id is ModelId {
  if (!MODEL_IDS.includes(id as ModelId)) throw new Error(`Неизвестная модель: ${String(id)}`)
}

// Один экземпляр на профиль: два окна затирали бы друг другу настройки и проекты. Самотест живёт сам по себе.
const primary = process.env['TS_SELFTEST'] ? true : app.requestSingleInstanceLock()
if (!primary) app.quit()
else {
  app.on('second-instance', () => {
    const w = live()
    // окна нет (закрыто, процесс ещё жив) — открываем новое, а не падаем на уничтоженном
    if (!w) {
      if (app.isReady()) createWindow()
      return
    }
    if (w.isMinimized()) w.restore()
    w.focus()
  })
}

void app.whenReady().then(() => {
  if (!primary) return
  // Приложению не нужны камера, микрофон, геопозиция и т.п. — отказываем во всём.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  protocol.handle('media', async (req) => {
    const file = decodeURIComponent(new URL(req.url).pathname.slice(1))
    if (!allowedMedia.has(file)) return new Response('forbidden', { status: 403 })
    const range = req.headers.get('range')
    // TS_MEDIA_DELAY=<мс> — для проверки: перемотка отдаёт данные с задержкой, как медленный диск (так видно сбои при подгрузке)
    const delay = Number(process.env['TS_MEDIA_DELAY'] ?? 0)
    if (delay > 0 && range && !/^bytes=0-/.test(range)) await new Promise((r) => setTimeout(r, delay))
    // заголовок нужен звуку, который плеер усиливает через Web Audio
    return serveFile(file, range, { 'Access-Control-Allow-Origin': '*' })
  })
  protocol.handle('font', (req) => {
    const file = decodeURIComponent(new URL(req.url).pathname.slice(1))
    if (!allowedFonts.has(file)) return new Response('forbidden', { status: 403 })
    return serveFile(file, null, { 'Access-Control-Allow-Origin': '*' })
  })
  protocol.handle('phone', (req) => servePhoneFile(req.url))
  registerIpc()
  if (process.env['TS_SELFTEST']) {
    void import('./selftest').then((m) => m.runSelfTest(process.env['TS_SELFTEST']!))
    return
  }

  createWindow()
  live()?.webContents.once('did-finish-load', () => {
    void getAppSettings().then((st) => setupUpdater((e) => toWin('update', e), st.autoUpdate))
    // видеокарту проверяем в фоне заранее: к первому экспорту ответ уже готов
    gpuStatus()
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', disposeRenderWindow)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DlTask } from '../shared/download'
import { errorText } from '../shared/errors'
import type { Api, DlDone, MediaInfo, ProgressEvent, OpenProgress, UpdateEvent } from '../shared/types'
import type { PublishEvent } from '../shared/youtube'

type DropResult = { infos: MediaInfo[]; errors: string[] }
const dropListeners = new Set<(r: DropResult) => void>()

// Перетаскивание файла в окно. Путь к файлу узнаём здесь, в preload: странице он недоступен,
// и сама страница не может подсунуть произвольный путь (принимаем только настоящие события мыши).
window.addEventListener('dragover', (e) => e.preventDefault())
window.addEventListener('drop', (e) => {
  e.preventDefault()
  if (!e.isTrusted) return
  // один бросок — одна пачка, в порядке файлов (иначе быстрый файл обгонял медленный)
  const paths = Array.from(e.dataTransfer?.files ?? [])
    .map((f) => webUtils.getPathForFile(f))
    .filter(Boolean)
  if (paths.length === 0) return
  void Promise.allSettled(paths.map((p) => ipcRenderer.invoke('media:drop', p) as Promise<MediaInfo>)).then((rs) => {
    const infos = rs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    const errors = rs.flatMap((r) => (r.status === 'rejected' ? [errorText(r.reason)] : []))
    dropListeners.forEach((cb) => cb({ infos, errors }))
  })
})

const api: Api = {
  phoneKit: () => ipcRenderer.invoke('phone:kit'),
  phoneKitInstall: () => ipcRenderer.invoke('phone:kit-install'),
  phoneKitCancel: () => ipcRenderer.invoke('phone:kit-cancel'),
  phoneList: () => ipcRenderer.invoke('phone:list'),
  phoneCreate: () => ipcRenderer.invoke('phone:create'),
  phoneRead: (id) => ipcRenderer.invoke('phone:read', id),
  phoneWrite: (sc) => ipcRenderer.invoke('phone:write', sc),
  phoneDuplicate: (id) => ipcRenderer.invoke('phone:duplicate', id),
  phoneDelete: (id) => ipcRenderer.invoke('phone:delete', id),
  phoneNftGifts: () => ipcRenderer.invoke('phone:nft-gifts'),
  phoneNftKit: (gift) => ipcRenderer.invoke('phone:nft-kit', gift),
  phoneNftFiles: (gift, model, symbol) => ipcRenderer.invoke('phone:nft-files', gift, model, symbol),
  phoneNft: (link) => ipcRenderer.invoke('phone:nft', link),
  phoneImage: (kind) => ipcRenderer.invoke('phone:image', kind),
  phoneExport: (sc, toMedia) => ipcRenderer.invoke('phone:export', sc, toMedia),
  getAppSettings: () => ipcRenderer.invoke('app:get-settings'),
  setAppSettings: (patch) => ipcRenderer.invoke('app:set-settings', patch),
  pickFolder: (title) => ipcRenderer.invoke('app:pick-folder', title),
  cacheInfo: () => ipcRenderer.invoke('cache:info'),
  clearCache: () => ipcRenderer.invoke('cache:clear'),
  openDataDir: () => ipcRenderer.invoke('app:open-data'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  openExternal: (url) => ipcRenderer.invoke('app:external', url),
  quit: () => ipcRenderer.invoke('app:quit'),
  winMinimize: () => ipcRenderer.invoke('win:minimize'),
  winToggleMax: () => ipcRenderer.invoke('win:toggle-max'),
  winClose: () => ipcRenderer.invoke('win:close'),
  winIsMax: () => ipcRenderer.invoke('win:is-max'),
  onWinState: (cb) => {
    const h = (_e: unknown, s: { maximized: boolean }): void => cb(s)
    ipcRenderer.on('win-state', h)
    return () => ipcRenderer.removeListener('win-state', h)
  },
  listProjects: () => ipcRenderer.invoke('projects:list'),
  projectCover: (id) => ipcRenderer.invoke('projects:cover', id),
  createProject: (name) => ipcRenderer.invoke('projects:create', name),
  openProject: (id) => ipcRenderer.invoke('projects:open', id),
  recheckMedia: (paths) => ipcRenderer.invoke('media:recheck', paths),
  onOpenProgress: (cb) => {
    const h = (_e: unknown, p: OpenProgress): void => cb(p)
    ipcRenderer.on('open-progress', h)
    return () => ipcRenderer.removeListener('open-progress', h)
  },
  writeProject: (p) => ipcRenderer.invoke('projects:write', p),
  deleteProject: (id) => ipcRenderer.invoke('projects:delete', id),
  restoreProject: (id) => ipcRenderer.invoke('projects:restore', id),
  duplicateProject: (id) => ipcRenderer.invoke('projects:duplicate', id),
  exportProjectFile: (id) => ipcRenderer.invoke('projects:export-file', id),
  importProjectFile: () => ipcRenderer.invoke('projects:import-file'),
  importMedia: () => ipcRenderer.invoke('media:import'),
  thumbnail: (mediaPath, duration, alpha) => ipcRenderer.invoke('media:thumb', mediaPath, duration, !!alpha),
  faceStatus: () => ipcRenderer.invoke('face:status'),
  downloadFaceModel: () => ipcRenderer.invoke('face:download'),
  facePreview: (mediaPath, t) => ipcRenderer.invoke('face:preview', mediaPath, t),
  faceTrack: (mediaPath, from, to, speaker) => ipcRenderer.invoke('face:track', mediaPath, from, to, speaker),
  cancelFace: () => ipcRenderer.invoke('face:cancel'),
  listBanners: () => ipcRenderer.invoke('banners:list'),
  addBanners: () => ipcRenderer.invoke('banners:add'),
  addBannerFiles: (paths) => ipcRenderer.invoke('banners:add-files', paths),
  removeBanner: (id) => ipcRenderer.invoke('banners:remove', id),
  renameBanner: (id, name) => ipcRenderer.invoke('banners:rename', id, name),
  exportTimeline: (p, req) => ipcRenderer.invoke('export:timeline', p, req),
  pickMedia: () => ipcRenderer.invoke('media:pick'),
  preparePreview: (mediaPath) => ipcRenderer.invoke('media:preview', mediaPath),
  onPreviewProgress: (cb) => {
    const handler = (_e: unknown, p: { mediaPath: string; value: number }): void => cb(p)
    ipcRenderer.on('preview-progress', handler)
    return () => ipcRenderer.removeListener('preview-progress', handler)
  },
  onMediaDropped: (cb) => {
    dropListeners.add(cb)
    return () => dropListeners.delete(cb)
  },
  devInitialMedia: () => ipcRenderer.invoke('media:dev-initial'),
  listModels: () => ipcRenderer.invoke('models:list'),
  downloadModel: (id) => ipcRenderer.invoke('models:download', id),
  transcribe: (mediaPath, id) => ipcRenderer.invoke('asr:transcribe', mediaPath, id),
  transcribeRange: (mediaPath, id, start, end, label) => ipcRenderer.invoke('asr:transcribe-range', mediaPath, id, start, end, label),
  pickFont: () => ipcRenderer.invoke('font:pick'),
  allowFont: (path) => ipcRenderer.invoke('font:allow', path),
  subsFonts: () => ipcRenderer.invoke('subs:fonts'),
  subsFontInfo: (path) => ipcRenderer.invoke('subs:font-info', path),
  peaks: (mediaPath) => ipcRenderer.invoke('cut:peaks', mediaPath),
  getAi: () => ipcRenderer.invoke('ai:get'),
  setAi: (patch) => ipcRenderer.invoke('ai:set', patch),
  testAi: () => ipcRenderer.invoke('ai:test'),
  analyzeClips: (req) => ipcRenderer.invoke('clips:analyze', req),
  cancelAsr: () => ipcRenderer.invoke('asr:cancel'),
  cancelAnalyze: () => ipcRenderer.invoke('clips:cancel'),
  exportClips: (p, req) => ipcRenderer.invoke('export:clips', p, req),
  exportLog: () => ipcRenderer.invoke('export:log'),
  gpuStatus: () => ipcRenderer.invoke('gpu:status'),
  gpuRecheck: () => ipcRenderer.invoke('gpu:recheck'),
  cancelRender: () => ipcRenderer.invoke('render:cancel'),
  revealFile: (path) => ipcRenderer.invoke('app:reveal', path),
  mediaUrl: (path) => `media://local/${encodeURIComponent(path)}`,
  onUpdate: (cb) => {
    const handler = (_e: unknown, p: UpdateEvent): void => cb(p)
    ipcRenderer.on('update', handler)
    return () => ipcRenderer.removeListener('update', handler)
  },
  installUpdate: () => ipcRenderer.invoke('update:install'),
  dlStatus: () => ipcRenderer.invoke('dl:status'),
  dlInfo: (url) => ipcRenderer.invoke('dl:info', url),
  dlStart: (req) => ipcRenderer.invoke('dl:start', req),
  dlCancel: (id) => ipcRenderer.invoke('dl:cancel', id),
  dlList: () => ipcRenderer.invoke('dl:list'),
  onDownloads: (cb) => {
    const h = (_e: unknown, t: DlTask[]): void => cb(t)
    ipcRenderer.on('downloads', h)
    return () => ipcRenderer.removeListener('downloads', h)
  },
  onDownloadDone: (cb) => {
    const h = (_e: unknown, d: DlDone): void => cb(d)
    ipcRenderer.on('download-done', h)
    return () => ipcRenderer.removeListener('download-done', h)
  },
  ytGet: () => ipcRenderer.invoke('yt:get'),
  ytSetKeys: (patch) => ipcRenderer.invoke('yt:set-keys', patch),
  ytConnect: () => ipcRenderer.invoke('yt:connect'),
  ytCancelConnect: () => ipcRenderer.invoke('yt:cancel-connect'),
  ytSelect: (id, selected) => ipcRenderer.invoke('yt:select', id, selected),
  ytRemove: (id) => ipcRenderer.invoke('yt:remove', id),
  publishFiles: () => ipcRenderer.invoke('pub:files'),
  publishAddFile: () => ipcRenderer.invoke('pub:add-file'),
  publishForget: (path) => ipcRenderer.invoke('pub:forget', path),
  publishStart: (jobs) => ipcRenderer.invoke('pub:start', jobs),
  publishCancel: () => ipcRenderer.invoke('pub:cancel'),
  onPublish: (cb) => {
    const h = (_e: unknown, p: PublishEvent): void => cb(p)
    ipcRenderer.on('pub-event', h)
    return () => ipcRenderer.removeListener('pub-event', h)
  },
  suggestMeta: (text) => ipcRenderer.invoke('pub:suggest', text),
  onProgress: (cb) => {
    const handler = (_e: unknown, p: ProgressEvent): void => cb(p)
    ipcRenderer.on('progress', handler)
    return () => ipcRenderer.removeListener('progress', handler)
  }
}

contextBridge.exposeInMainWorld('api', api)

/** Общие типы для main / preload / renderer. */
import type { NftArt, NftInfo, NftKit, PhoneScenario, PhoneSummary } from './phone'
import type { ClipCandidate } from './clips'
import type { MetaSuggestion, PublishEvent, PublishFile, PublishJob, YtKeysPatch, YtSettings } from './youtube'
import type { GpuStatus } from './gpu'
import type { FontMetrics } from './ass'
import type { DlInfo, DlRequest, DlTask } from './download'
import type { FaceBox, FaceScan } from './face'
import type { Canvas, Project } from './project'

export interface Word {
  id: number
  text: string
  /** секунды от начала файла */
  start: number
  end: number
  /** слово на экране не дольше этой секунды: край куска субтитров, за которым пусто (только у слов таймлайна) */
  until?: number
}

export interface MediaInfo {
  path: string
  name: string
  duration: number
  hasVideo: boolean
  hasAudio: boolean
  /** кодек видео по ffprobe (h264, hevc, prores…) */
  videoCodec?: string
  /** окно не покажет картинку этого файла — нужна копия для превью */
  needsPreview: boolean
  /** в видео есть прозрачность (оверлеи): копия для превью делается с альфой */
  hasAlpha?: boolean
  width?: number
  height?: number
  fps?: number
}

/** Баннер в общей библиотеке: файл на диске + название; missing — файла больше нет. */
export interface BannerEntry extends MediaInfo {
  id: string
  missing: boolean
}

/** Модель поиска лиц (YuNet): скачана ли и сколько весит. */
export interface FaceStatus {
  installed: boolean
  sizeMB: number
}

/** Кадр для выбора лица: картинка (data URL), размеры исходника, найденные рамки (доли кадра) и момент кадра. */
export interface FacePreview {
  image: string
  width: number
  height: number
  boxes: FaceBox[]
  t: number
}

export type { FaceScan }

export type ModelId = 'gigaam-v3' | 'whisper-small' | 'whisper-turbo'

export interface ModelStatus {
  id: ModelId
  title: string
  note: string
  sizeMB: number
  installed: boolean
  engine: 'sherpa' | 'whisper'
  /** лучший выбор для русского */
  recommended: boolean
  /** модель тяжела для этого ПК (мало памяти или ядер) */
  heavy: boolean
}

export interface ProgressEvent {
  stage: 'audio' | 'asr' | 'download' | 'render' | 'ai' | 'face' | 'phone'
  /** 0..1 */
  value: number
  label: string
}

export type H264Quality = 'high' | 'medium' | 'small'

/** Строка списка проектов на стартовом экране. */
export interface ProjectSummary {
  id: string
  name: string
  updatedAt: string
  duration: number
  files: number
  canvas: Canvas | null
  /** проект не открыть: restorable — файл битый, но рядом целая запасная копия; lost — копии нет; newer — цел, но сделан в более новой Бобине */
  broken?: 'restorable' | 'lost' | 'newer'
}

export interface OpenedProject {
  project: Project
  /** файлы проекта, которых нет на диске (или они больше не читаются) */
  missing: string[]
  /** что исправлено при переходе проекта на эту версию; пусто — говорить не о чем */
  notes: string[]
}

/** Ход открытия проекта: для полоски в скелетоне редактора. */
export interface OpenProgress {
  id: string
  label: string
  /** 0..1 */
  value: number
  name?: string
  canvas?: { w: number; h: number } | null
}

export type VideoFormat = 'h264' | 'prores422'
/** Только звук: размер, кадры и субтитры не нужны */
export type AudioFormat = 'mp3' | 'wav'

export interface ExportRequest {
  format: VideoFormat | AudioFormat
  quality: H264Quality
  width: number
  height: number
  fps: number
  /** вшить субтитры кусков, у которых они включены */
  burnSubtitles: boolean
}

/** MP3: качество «Высокое / Среднее / Малый размер» → кбит/с */
export const MP3_KBPS: Record<H264Quality, number> = { high: 320, medium: 192, small: 128 }

export const isAudioFormat = (f: string): f is AudioFormat => f === 'mp3' || f === 'wav'

/** Экспорт клипов «Нарезки» в папку: по ролику 9:16 на выбранную рамку. */
export interface ClipsExportRequest {
  clipIds: string[]
  quality: H264Quality
  /** вшить субтитры (кусков субтитров на таймлайне в рамке) */
  burnSubtitles: boolean
  /** класть рядом .txt с заголовком, описанием и хэштегами (только тем клипам, где что-то из этого есть) */
  writeText: boolean
}

export interface ClipsExportResult {
  dir: string
  files: string[]
  clips: number
  seconds: number
  bytes: number
  /** чем кодировалось («NVIDIA GeForce RTX 2050 · NVENC», «процессор (x264)») */
  encoder?: string
  /** видеокарта упала, ролик переделан на процессоре */
  gpuFailed?: boolean
  /** какой ролик у какого клипа (порядок — как в списке; невышедших нет) */
  items?: Array<{ clipId: string; path: string }>
  /** клипы, которые не вышли: имя файла, причина, лог сбоя */
  failed?: Array<{ name: string; error: string; log: string | null }>
  /** клипы без .txt: нет ни заголовка, ни описания, ни хэштегов */
  noText?: number
  /** сколько клипов делалось одновременно */
  parallel?: number
}

export interface ExportResult {
  path: string
  seconds: number
  bytes: number
  /** длина ролика, с */
  duration: number
  /** чем кодировалось («NVIDIA GeForce RTX 2050 · NVENC», «процессор (x264)»); нет — звук или оверлей */
  encoder?: string
  /** видеокарта упала, ролик переделан на процессоре */
  gpuFailed?: boolean
}

/** Настройки приложения. */
export interface AppSettings {
  /** папка, которую по умолчанию предлагает экспорт; null — системная «Видео» */
  exportDir: string | null
  exportFormat: VideoFormat
  exportQuality: H264Quality
  /** кадр нового проекта: 'first' — по первому видео, иначе «ШxВ» */
  newCanvas: string
  /** FPS нового проекта; 0 — по первому видео */
  newFps: number
  autoUpdate: boolean
  /** папка для скачанных по ссылке файлов; null — «Видео/Бобина» */
  downloadDir: string | null
  /** кодировать H.264 на видеокарте: auto — если она есть и работает, off — всегда процессором */
  gpuEncode: 'auto' | 'off'
}

export interface CacheInfo {
  previews: number
  thumbs: number
  peaks: number
  dataDir: string
}

export interface AppInfo {
  version: string
  packaged: boolean
  repo: string
}

export type AiProvider = 'deepseek' | 'groq' | 'custom'

/** Настройки ИИ так, как их видит страница: сам ключ сюда не попадает. */
export interface AiSettings {
  provider: AiProvider
  baseUrl: string
  model: string
  tpm: number | null
  extra: string
  hasKey: boolean
  /** ключ хранится без системного хранилища ключей — предупредить */
  weakKeyStorage: boolean
}

export interface AiSettingsPatch {
  provider?: AiProvider
  baseUrl?: string
  model?: string
  tpm?: number | null
  extra?: string
  /** новый ключ; пустая строка — удалить */
  key?: string
}

export interface AnalyzeRequest {
  /** слова во времени таймлайна (см. clipsSource.ts) */
  words: Word[]
  /** участки таймлайна, внутри которых может стоять клип */
  runs?: Array<{ start: number; end: number }>
  minDur: number
  maxDur: number
  /** сколько клипов; null — «Авто»: ИИ сам решает, берёт только сильные */
  count: number | null
  /** длину клипа выбирает ИИ (minDur–maxDur — только пределы) */
  freeLength?: boolean
  /** режим «Серии»: цепочки роликов подряд, каждый кончается на крючке; count — число цепочек, minDur/maxDur — длина части */
  series?: boolean
  mediaDuration: number
}

export interface AnalyzeResponse {
  clips: ClipCandidate[]
  warnings: string[]
  proposed: number
  /** сколько из предложенного отсеяно как слабое (режим «Авто») */
  weak: number
  /** потолок числа клипов, который был у ИИ */
  cap: number
  /** подсказки «холодного зрителя» по id клипа */
  notes: Record<number, string>
  usage: { prompt: number; completion: number }
  seconds: number
  /** режим «Серии»: сколько цепочек нашлось и как они оценены (иначе поля нет) */
  series?: { chains: number; weak: number; proposed: number }
}

export interface UpdateEvent {
  state: 'downloading' | 'ready' | 'error'
  version?: string
  /** доля скачанного, 0..100 (только при downloading) */
  percent?: number
  message?: string
}

export interface Api {
  getAppSettings(): Promise<AppSettings>
  setAppSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  /** диалог выбора папки; null — отмена */
  pickFolder(title: string): Promise<string | null>
  cacheInfo(): Promise<CacheInfo>
  clearCache(): Promise<CacheInfo>
  openDataDir(): Promise<void>
  appInfo(): Promise<AppInfo>
  /** проверить обновления сейчас; ответ — подпись для пользователя */
  checkUpdates(): Promise<string>
  openExternal(url: string): Promise<void>
  quit(): Promise<void>
  winMinimize(): Promise<void>
  /** развернуть/вернуть; ответ — развёрнуто ли теперь */
  winToggleMax(): Promise<boolean>
  winClose(): Promise<void>
  winIsMax(): Promise<boolean>
  onWinState(cb: (s: { maximized: boolean }) => void): () => void
  listProjects(): Promise<ProjectSummary[]>
  /** картинка-обложка проекта (первый кадр первого видео) или null */
  projectCover(id: string): Promise<string | null>
  createProject(name: string): Promise<Project>
  openProject(id: string): Promise<OpenedProject>
  /** Пропавшие файлы открытого проекта: какие из них снова на месте (уже разрешены плееру) */
  recheckMedia(paths: string[]): Promise<MediaInfo[]>
  onOpenProgress(cb: (e: OpenProgress) => void): () => void
  /** сохраняет проект; возвращает его с обновлённой датой */
  writeProject(p: Project): Promise<Project>
  deleteProject(id: string): Promise<void>
  /** битый проект: вернуть запасную копию */
  restoreProject(id: string): Promise<void>
  duplicateProject(id: string): Promise<Project>
  /** диалог «Сохранить как»; null — отмена */
  exportProjectFile(id: string): Promise<string | null>
  /** диалог открытия файла проекта; null — отмена */
  importProjectFile(): Promise<Project | null>
  /** диалог выбора файлов (несколько) для панели медиа */
  importMedia(): Promise<MediaInfo[]>
  /** alpha — миниатюра PNG с прозрачностью (для баннеров), иначе JPEG */
  thumbnail(mediaPath: string, duration: number, alpha?: boolean): Promise<string>
  /** библиотека баннеров: список, добавить (диалог / по путям уже открытых в приложении файлов), убрать, переименовать */
  /** поиск лиц: модель, кадр с рамками, трек по отрезку (прогресс — onProgress, stage 'face'), отмена */
  faceStatus(): Promise<FaceStatus>
  downloadFaceModel(): Promise<void>
  facePreview(mediaPath: string, t: number): Promise<FacePreview>
  /** speaker — ещё и движение губ и речь (режим «говорящий») */
  faceTrack(mediaPath: string, from: number, to: number, speaker: boolean): Promise<FaceScan>
  cancelFace(): Promise<void>
  listBanners(): Promise<BannerEntry[]>
  addBanners(): Promise<BannerEntry[]>
  addBannerFiles(paths: string[]): Promise<BannerEntry[]>
  removeBanner(id: string): Promise<BannerEntry[]>
  renameBanner(id: string, name: string): Promise<BannerEntry[]>
  /** экспорт таймлайна одним файлом (диалог «Сохранить как»); null — отмена */
  exportTimeline(p: Project, req: ExportRequest): Promise<ExportResult | null>
  pickMedia(): Promise<MediaInfo | null>
  /** Только для разработки: файл из переменной окружения TS_OPEN. */
  devInitialMedia(): Promise<MediaInfo | null>
  listModels(): Promise<ModelStatus[]>
  downloadModel(id: ModelId): Promise<void>
  transcribe(mediaPath: string, id: ModelId): Promise<Word[]>
  /** распознать отрезок файла; слова — во времени файла. label — подпись в строке состояния */
  transcribeRange(mediaPath: string, id: ModelId, start: number, end: number, label: string): Promise<Word[]>
  /** Диалог выбора файла шрифта; null — отмена или неподходящий файл */
  pickFont(): Promise<{ path: string; name: string } | null>
  /** Шрифты субтитров для плеера: метрики по шрифтам и файлы (уже разрешены к чтению через font://) */
  subsFonts(): Promise<{ metrics: Record<string, { family: string; weights: Record<string, FontMetrics> }>; files: Array<{ id: string; weight: number; path: string }> }>
  /** Имя семейства и метрики своего шрифта (TTF/OTF); null — файл не читается */
  subsFontInfo(path: string): Promise<{ family: string; weight: number; metrics: FontMetrics } | null>
  /** Разрешить показ ранее выбранного шрифта после перезапуска; false — файла больше нет */
  allowFont(path: string): Promise<boolean>
  /** Сделать (или взять из кэша) копию видео для превью; возвращает путь к копии */
  preparePreview(mediaPath: string): Promise<string>
  onPreviewProgress(cb: (e: { mediaPath: string; value: number }) => void): () => void
  /** Файлы, перетащенные в окно одним броском (только настоящее перетаскивание мышью) */
  onMediaDropped(cb: (r: { infos: MediaInfo[]; errors: string[] }) => void): () => void
  /** Волна звука для таймлайна: pps пиков в секунду, 0..255 */
  peaks(mediaPath: string): Promise<{ pps: number; peaks: Uint8Array }>
  getAi(): Promise<AiSettings>
  setAi(patch: AiSettingsPatch): Promise<AiSettings>
  /** Короткий запрос к ИИ: проверить ключ и модель. Возвращает подпись для пользователя */
  testAi(): Promise<string>
  analyzeClips(req: AnalyzeRequest): Promise<AnalyzeResponse>
  /** прервать идущее распознавание речи (если его нет — ничего не делает) */
  cancelAsr(): Promise<void>
  cancelAnalyze(): Promise<void>
  /** видеокарта для экспорта: что найдено и на чём пойдёт кодирование (первый вызов запускает проверку) */
  gpuStatus(): Promise<GpuStatus>
  /** проверить видеокарту заново */
  gpuRecheck(): Promise<GpuStatus>
  /** путь к логу последнего сбоя экспорта (полный вывод ffmpeg и сведения о системе); null — лога нет */
  exportLog(): Promise<string | null>
  /** экспорт папки клипов 9:16; null — пользователь закрыл диалог выбора папки */
  exportClips(p: Project, req: ClipsExportRequest): Promise<ClipsExportResult | null>
  /** прервать идущий экспорт */
  cancelRender(): Promise<void>
  revealFile(path: string): Promise<void>
  mediaUrl(path: string): string
  onProgress(cb: (e: ProgressEvent) => void): () => void
  /** Состояние автообновления (приходит только в собранной версии) */
  onUpdate(cb: (e: UpdateEvent) => void): () => void
  installUpdate(): Promise<void>
  /** Скачивание по ссылке (yt-dlp): состояние загрузчика, поиск качеств, старт, отмена */
  dlStatus(): Promise<DlStatus>
  /** найти ролик по ссылке; при первом разе сам скачивает загрузчик (прогресс — onProgress, stage 'download') */
  dlInfo(url: string): Promise<DlInfo>
  /** поставить на скачивание; id задачи */
  dlStart(req: DlRequest): Promise<string>
  /** отменить или убрать задачу (недокачанное удаляется) */
  dlCancel(id: string): Promise<void>
  dlList(): Promise<DlTask[]>
  /** список задач при каждом изменении */
  onDownloads(cb: (tasks: DlTask[]) => void): () => void
  /** файл скачан и открыт: его можно добавлять в библиотеку проекта projectKey */
  onDownloadDone(cb: (e: DlDone) => void): () => void
  /** YouTube: ключи Google Cloud, подключённые каналы */
  ytGet(): Promise<YtSettings>
  ytSetKeys(patch: YtKeysPatch): Promise<YtSettings>
  /** открывает браузер и ждёт согласия; ошибка — понятный текст */
  ytConnect(): Promise<YtSettings>
  ytCancelConnect(): Promise<void>
  ytSelect(id: string, selected: boolean): Promise<YtSettings>
  ytRemove(id: string): Promise<YtSettings>
  /** публикация: файлы этой сессии (экспорты и добавленные вручную) */
  publishFiles(): Promise<PublishFile[]>
  /** диалог выбора видео; null — отмена */
  publishAddFile(): Promise<PublishFile | null>
  publishForget(path: string): Promise<void>
  /** загрузить пачку; ход — через onPublish, итог по каждому каналу тоже там */
  publishStart(jobs: PublishJob[]): Promise<void>
  publishCancel(): Promise<void>
  onPublish(cb: (e: PublishEvent) => void): () => void
  /** название, описание и хэштеги по тексту ролика */
  suggestMeta(text: string): Promise<MetaSuggestion>
  // --- режим «Телефон»
  /** стоит ли набор (шрифт Apple, значки и звуки Telegram) */
  phoneKit(): Promise<boolean>
  /** поставить набор; ход — через onProgress, stage 'phone' */
  phoneKitInstall(): Promise<void>
  phoneKitCancel(): Promise<void>
  phoneList(): Promise<PhoneSummary[]>
  phoneCreate(): Promise<PhoneScenario>
  phoneRead(id: string): Promise<PhoneScenario>
  phoneWrite(sc: PhoneScenario): Promise<PhoneScenario>
  phoneDuplicate(id: string): Promise<PhoneScenario>
  phoneDelete(id: string): Promise<void>
  /** скачать NFT-подарок по ссылке t.me/nft/… */
  phoneNft(link: string): Promise<NftInfo>
  /** готовые NFT: коллекции, из чего собирается подарок, файлы выбранного */
  phoneNftGifts(): Promise<string[]>
  phoneNftKit(gift: string): Promise<NftKit>
  phoneNftFiles(gift: string, model: string, symbol: string): Promise<NftArt>
  /** диалог выбора картинки; ответ — имя в папке режима, null — отмена */
  phoneImage(kind: 'avatar' | 'wallpaper'): Promise<string | null>
  /** toMedia — положить в папку «Бобина» без диалога и вернуть сведения о файле для «Медиа»; null — отмена */
  phoneExport(sc: PhoneScenario, toMedia: boolean): Promise<PhoneExportResult | null>
}

export interface PhoneExportResult {
  path: string
  seconds: number
  info: MediaInfo | null
}

export interface DlStatus {
  installed: boolean
  version: string | null
}

export interface DlDone {
  id: string
  projectKey: string
  info: MediaInfo
}

/**
 * Монтажный стол: верхняя панель, медиа слева, плеер, инспектор справа, таймлайн с дорожками внизу.
 * Проект — в истории с отменой/повтором, автосохранение через 0.6 с после правки.
 */
import { errorText as clean } from '../../../shared/errors'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { fmtTime, plural } from '../format'
import { addEffect, applyFaceTrack, canHaveEffects, copyItems, dropOnTimeline, duplicateItems, freezeNearCut, hasFrameCrop, insertFreeze, insertText, joinSelected, pasteItems, patchPlate, patchShape, setGainLine, setPropAt, toggleFlip, type ClipEntry, type DropSpec } from '../../../shared/mix'
import { hasKeys } from '../../../shared/anim'
import { SAFE_ZONE_UI } from '../../../shared/stylePresets'
import type { ShapeKind } from '../../../shared/shape'
import type { DragKind } from './dragState'
import type { DlTask } from '../../../shared/download'
import type { OpenProgress, BannerEntry } from '../../../shared/types'
import type { Plate } from '../../../shared/plate'
import type { EffectType } from '../../../shared/effects'
import { clipsFromSource, clipsSource, shownItems, sourceWords } from '../../../shared/clipsSource'
import { AUTO_MIN_SCORE } from '../../../shared/clipsAnalyze'
import { SERIES_MIN_SCORE } from '../../../shared/clipsSeries'
import { clipPreview, addClip, clipCanvas, clipView, deleteClip, fillFrame, newClipCanvas, patchLook, placement, putClips, clashingClips, rememberPlaces, openClipScene, withClipBackground, writeClipView } from '../../../shared/cut'
import { clipMirrored, clipSpeed, setClipMirror, setClipSpeed } from '../../../shared/clipPace'
import { emptyHist, histReducer, type Hist, type HistAction } from '../../../shared/history'
import {
  addMarker,
  addMedia,
  addSubtitles,
  addTrackOf,
  beyondNotes,
  applyRecognized,
  deleteItems,
  deleteTracks,
  deleteTlWord,
  editTlText,
  itemEnd,
  itemTrackKind,
  mediaOf,
  mergeTlWord,
  neededRanges,
  newProject,
  projectDuration,
  placeNewMedia,
  subsCarriers,
  refreshMedia,
  relinkMedia,
  removeMedia,
  setTlWordTiming,
  splitAt,
  splitProblem,
  subsTargets,
  lostLinks,
  relinkSubs,
  subsLoose,
  subtitleLayers,
  timelineWordRefs,
  videoTracks,
  type ClipScene,
  type Item,
  type Project,
  type TlWord
} from '../../../shared/project'
import { fontFamilyOf } from '../../../shared/fonts'
import { DEFAULT_STYLE, normalizeStyle, type SubtitleStyle } from '../../../shared/timeline'
import type { MediaInfo, ProgressEvent } from '../../../shared/types'
import { loadCustomFont } from '../customFont'
import ClipsDialog, { type ClipsParams } from './ClipsDialog'
import { toRef } from './mediaRef'
import ExportDialog from './ExportDialog'
import PausesDialog from './PausesDialog'
import { before, halfOf, joins, resolveTransitions, setTransition, TRANSITION_DUR, type TransitionType } from '../../../shared/transitions'
import { duckLine, levelLine, speechCandidates, speechSpans, unrolledSound } from '../../../shared/autoGain'
import { applyCuts, type Cut } from '../../../shared/pauses'
import Inspector, { RightTabCtx, type ClipPace, type RightTab } from './Inspector'
import ClipsPanel from './ClipsPanel'
import EditorSkeleton from './EditorSkeleton'
import MediaPanel, { type LeftTab } from './MediaPanel'
import FaceDialog from './FaceDialog'
import DownloadDialog from './DownloadDialog'
import FileView, { type FileViewHandle, type ViewFile } from './FileView'
import Player, { type PlateStart, type ShapeEdit } from './Player'
import type { Frame } from '../../../shared/frame'
import { stepFrame } from '../../../shared/num'
import Transport, { useMasterVolume } from './Transport'
import { loadModelId, type SettingsSection } from './SettingsDialog'
import SubsPanel, { type SubsTab } from './SubsPanel'
import Tracks, { type Peaks } from './Tracks'
import { clampLayout, edgeCovers, gridAreas, normalizeLayout, PANEL_DEFAULT, PANEL_NAMES, PANEL_IDS, swapPanels, type PanelId, type PanelLayout } from '../../../shared/panelLayout'

/** Команды редактора для верхнего меню (App вызывает их по пунктам меню). */
export interface EditorCommands {
  /** true — сохранено */
  save(): Promise<boolean>
  saveToFile(): Promise<void>
  addMedia(): void
  /** скачать по ссылке: открыть окно */
  download(): void
  exportVideo(): void
  /** остановить плеер: поверх открывается другой режим */
  pause(): void
  /** положить готовый файл в «Медиа», на таймлайн не ставить */
  addInfo(info: MediaInfo): void
  close(): Promise<void>
  undo(): void
  redo(): void
  split(): void
  del(): void
  /** удалить и закрыть дыру (Shift+Delete) */
  delRipple(): void
  /** соединить выделенные куски обратно (Ctrl+J) */
  join(): void
  /** прервать идущее распознавание или поиск моментов */
  cancelWork(): void
  /** разрезать по курсору и вставить стоп-кадр (Shift+S) */
  freeze(): void
  /** поставить надпись на курсор */
  addText(): void
  copy(): void
  cut(): void
  paste(): void
  duplicate(): void
  /** поставить метку на курсоре */
  addMarker(): void
  selectAll(): void
  deselect(): void
  zoomIn(): void
  zoomOut(): void
  fit(): void
  /** вернуть панели на места и размеры по умолчанию */
  resetLayout(): void
  home(): void
  end(): void
}

/** Что меню и строка заголовка должны знать о редакторе. */
export interface EditorState {
  name: string
  canUndo: boolean
  canRedo: boolean
  hasSel: boolean
  hasItems: boolean
  /** есть что экспортировать: куски или рамки клипов с запомненным местом */
  canExport: boolean
  /** в буфере есть куски для вставки */
  canPaste: boolean
  duration: number
  status: string | null
  statusErr: boolean
  /** идёт работа, которую можно прервать (распознавание, поиск моментов) */
  cancellable: boolean
}

interface Props {
  projectId: string
  onClose(): void
  onError(msg: string | null): void
  /** сообщение с делом: снизу появляется подсказка с кнопкой */
  onNotice(n: { text: string; action?: { label: string; run(): void } } | null): void
  commands: React.MutableRefObject<EditorCommands | null>
  onState(s: EditorState): void
  /** окно поверх (меню, настройки) — горячие клавиши редактора молчат */
  blocked: boolean
  /** открыть настройки на нужном разделе (например, скачать модель) */
  onOpenSettings(section: SettingsSection): void
  /** открыть окно публикации на YouTube */
  onOpenPublish(): void
  /** открыть режим «Телефон» */
  onOpenPhone(): void
}

/** Раскладка панелей (размеры, места, покрытие таймлайна) запоминается между запусками. */
type Layout = PanelLayout
type SizeKey = 'mw' | 'iw' | 'th'
const LAYOUT_KEY = 'layout-v1'
const LAYOUT_DEFAULT = PANEL_DEFAULT
function loadLayout(): Layout {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    if (raw) {
      const l = normalizeLayout(JSON.parse(raw))
      // раньше умолчание было 300: если ширину не меняли, берём новую
      if (l.iw === 300) l.iw = LAYOUT_DEFAULT.iw
      // левая панель стала шире из-за подписей у вкладок
      if (l.mw === 260) l.mw = LAYOUT_DEFAULT.mw
      return l
    }
  } catch {
    /* умолчания */
  }
  return LAYOUT_DEFAULT
}
const fitLayout = (l: Layout): Layout => clampLayout(l, window.innerWidth, window.innerHeight)
/** Заголовки панелей, за которые их можно тащить на другую панель. */
const GRIP_SEL = '.pane-head, .tabs, .insp-tabs, .pl-grip'

const reducer = histReducer as (h: Hist<Project>, a: HistAction<Project>) => Hist<Project>
/** Несколько файлов не открылись: одной строкой «Не открылись: a, b». */
const openErrors = (errors: string[]): string => {
  const names = errors.map((e) => /^Не открылся «(.+)»$/.exec(e)?.[1])
  return errors.length > 1 && names.every(Boolean) ? `Не открылись: ${names.join(', ')}` : errors.join('; ')
}

const omitKey = <T,>(o: Record<string, T>, k: string): Record<string, T> => {
  const { [k]: _gone, ...rest } = o
  return rest
}


function Icon({ d }: { d: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}
const I = {
  back: 'M15 5l-7 7 7 7',
  undo: 'M8 6L3 11l5 5M4 11h10a5 5 0 010 10h-3',
  redo: 'M16 6l5 5-5 5M20 11H10a5 5 0 000 10h3',
  play: 'M8 5l11 7-11 7z',
  pause: 'M8 5v14M16 5v14',
  split: 'M12 3v18M7 8l-3 4 3 4M17 8l3 4-3 4',
  del: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  gear: 'M12 9a3 3 0 100 6 3 3 0 000-6zM19 12l2-1-1-3-2.2.3-1.3-1.3L17 4.8 14 4l-1 2h-2l-1-2-3 .8.5 2.2-1.3 1.3L5 8l-1 3 2 1v0l-2 1 1 3 2.2-.3 1.3 1.3L7 19.2l3 .8 1-2h2l1 2 3-.8-.5-2.2 1.3-1.3 2.2.3 1-3z',
  out: 'M12 15V3M7 8l5-5 5 5M5 14v6h14v-6',
  freeze: 'M4 5h16v14H4zM10 9v6M14 9v6',
  text: 'M5 6h14M12 6v13M9 19h6',
  flipH: 'M12 3v18M10 7l-6 5 6 5zM14 7l6 5-6 5z',
  flipV: 'M3 12h18M7 10l5-6 5 6zM7 14l5 6 5-6z',
  join: 'M3 12h6M15 12h6M9 7v10M15 7v10'
}

/** Почему проект не записался: частые ошибки диска — по-русски, остальные как есть. */
const saveErrorText = (e: unknown): string => {
  const t = clean(e)
  if (/\bENOSPC\b/.test(t)) return 'на диске нет места'
  if (/\b(EACCES|EPERM|EROFS)\b/.test(t)) return 'нет прав на запись в папку проектов'
  return t
}

export default function Editor(p: Props): React.JSX.Element {
  const [hist, dispatch] = useReducer(reducer, emptyHist<Project>(newProject('…')))
  const mainProject = hist.present
  /** открытый клип: его мини-таймлайн заменяет проект для таймлайна, плеера и инспектора; draft — копия общего таймлайна, пока клип не правили */
  const [openClip, setOpenClip] = useState<{ id: string; draft: ClipScene } | null>(null)
  const openedClip = openClip ? mainProject.clips.find((c) => c.id === openClip.id) : undefined
  const project = useMemo(() => (openClip && openedClip ? clipView(mainProject, openedClip, openedClip.seq ?? openClip.draft) : mainProject), [mainProject, openedClip, openClip])
  const [loaded, setLoaded] = useState(false)
  /** что сейчас делается при открытии проекта (скелетон) */
  const [opening, setOpening] = useState<OpenProgress | null>(null)
  const [missing, setMissing] = useState<Set<string>>(new Set())
  const [time, setTime] = useState(0)
  // просмотр файла из «Медиа»/«Баннеры» в главном окне: проект и таймлайн не трогаются, любое действие с таймлайном закрывает
  const [viewing, setViewing] = useState<ViewFile | null>(null)
  const viewCtl = useRef<FileViewHandle>(null)
  const viewingRef = useRef<ViewFile | null>(null)
  viewingRef.current = viewing
  const [banners, setBanners] = useState<BannerEntry[]>([])
  const [bannersReady, setBannersReady] = useState(false)
  const [bannerThumbs, setBannerThumbs] = useState<Record<string, string>>({})
  const bannerThumbsFor = useRef(new Set<string>())
  const applyBanners = useCallback((list: BannerEntry[]) => {
    setBanners(list)
    for (const b of list) {
      if (b.missing || bannerThumbsFor.current.has(b.id)) continue
      bannerThumbsFor.current.add(b.id)
      void window.api.thumbnail(b.path, b.duration, true).then((t) => setBannerThumbs((x) => ({ ...x, [b.id]: t })), () => {})
    }
  }, [])
  const timeRef = useRef(0)
  timeRef.current = time
  const getTime = useCallback(() => timeRef.current, [])
  const [playing, setPlaying] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const [previewing, setPreviewing] = useState<Record<string, number>>({})
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [peaks, setPeaks] = useState<Record<string, Peaks>>({})
  const [exportOpen, setExportOpen] = useState(false)
  /** экспорт одного клипа из меню рамки: id клипа, пока окно экспорта открыто именно для него */
  /** правая колонка: свойства или список клипов */
  const [rightTab, setRightTab] = useState<RightTab>('insp')
  const [exportClipId, setExportClipId] = useState<string | null>(null)
  // окно «Следить за лицом»: для какого куска открыто
  const [faceItemId, setFaceItemId] = useState<string | null>(null)
  // скачивание по ссылке: окно, задачи (приходят из главного процесса) и картинки превью для их строк
  const [dlOpen, setDlOpen] = useState(false)
  const [downloads, setDownloads] = useState<DlTask[]>([])
  const [dlThumbs, setDlThumbs] = useState<Record<string, string>>({})
  const [savedNote, setSavedNote] = useState<string | null>(null)
  // субтитры: выбранная дорожка, вкладка, слово, окошко правки в кадре, идёт ли распознавание
  const [subsSel, setSubsSel] = useState(false)
  const [subsTab, setSubsTab] = useState<SubsTab>('words')
  const [wordSel, setWordSel] = useState(-1)
  const [editWord, setEditWord] = useState<TlWord | null>(null)
  // выбранные дорожки: щелчок по шапке — одна, Ctrl/Shift — несколько; последняя главная (метка, вставка)
  const [selectedTracks, setSelectedTracks] = useState<string[]>([])
  const selectedTrack = selectedTracks[selectedTracks.length - 1] ?? null
  const [markerPopId, setMarkerPopId] = useState<string | null>(null)
  const [asrBusy, setAsrBusy] = useState(false)
  // «Нарезка»: выбранная рамка, фокус на рамке, окошко и ход работы
  const [selectedClip, setSelectedClip] = useState<string | null>(null)
  const [leftTab, setLeftTab] = useState<LeftTab>('media')
  const leftTabRef = useRef<LeftTab>('media')
  leftTabRef.current = leftTab
  const [clipsOpen, setClipsOpen] = useState(false)
  /** окно «Паузы»: id кусков, в которых ищем */
  const [pauseIds, setPauseIds] = useState<string[] | null>(null)
  /** рамка безопасной зоны в превью; помним выбор между запусками. Пока выключена из интерфейса (SAFE_ZONE_UI), код оставлен */
  const [safeZone, setSafeZone] = useState(() => {
    try {
      return localStorage.getItem('safe-zone') === '1'
    } catch {
      return false
    }
  })
  const toggleSafeZone = (): void =>
    setSafeZone((v) => {
      try {
        localStorage.setItem('safe-zone', v ? '0' : '1')
      } catch {
        /* не критично */
      }
      return !v
    })
  const [clipsBusy, setClipsBusy] = useState(false)
  const [clipsError, setClipsError] = useState<string | null>(null)
  // отмена нажата: следующие шаги цепочки (распознавание → ИИ) не начинаются
  const cancelledRef = useRef(false)
  // буфер копирования живёт, пока открыт этот проект
  const clipRef = useRef<ClipEntry[]>([])
  const [clipCount, setClipCount] = useState(0)
  useEffect(() => {
    clipRef.current = []
    setClipCount(0)
  }, [p.projectId])
  const [fontTick, setFontTick] = useState(0)
  const stopAtRef = useRef<number | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [layout, setLayout] = useState<Layout>(() => fitLayout(loadLayout()))
  const [resizing, setResizing] = useState<string | null>(null)
  const resizeRef = useRef<{ which: SizeKey; side: 'l' | 'r' | null; x: number; y: number; start: Layout } | null>(null)
  useEffect(() => {
    const h = setTimeout(() => {
      try {
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout))
      } catch {
        /* не критично */
      }
    }, 300)
    return () => clearTimeout(h)
  }, [layout])
  useEffect(() => {
    const onResize = (): void => setLayout((l) => fitLayout(l))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  /**
   * Граница, которую тянут. Нижняя половинка границы у освобождённой боковой колонки (side)
   * ещё и возвращает таймлайн под колонку, если протянуть её к краю окна.
   */
  const splitter = (which: SizeKey, cls: string, side: 'l' | 'r' | null = null): React.JSX.Element => {
    const end = (): void => {
      resizeRef.current = null
      setResizing(null)
    }
    return (
      <div
        className={`splitter ${which === 'th' ? 'h' : 'v'} ${cls}${resizing === cls ? ' drag' : ''}`}
        role="separator"
        aria-orientation={which === 'th' ? 'horizontal' : 'vertical'}
        title={side ? 'Тяни, чтобы изменить ширину · к краю окна — таймлайн встанет под панель' : 'Тяни, чтобы изменить размер · двойной щелчок — как было'}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
          resizeRef.current = { which, side, x: e.clientX, y: e.clientY, start: layout }
          setResizing(cls)
        }}
        onPointerMove={(e) => {
          const r = resizeRef.current
          if (!r) return
          if (r.side && edgeCovers(r.side, e.clientX, window.innerWidth)) {
            setLayout((l) => (r.side === 'l' ? { ...l, cl: true } : { ...l, cr: true }))
            end()
            return
          }
          const dx = e.clientX - r.x
          const dy = e.clientY - r.y
          const next = { ...r.start }
          if (r.which === 'mw') next.mw = r.start.mw + dx
          else if (r.which === 'iw') next.iw = r.start.iw - dx
          else next.th = r.start.th - dy
          setLayout(fitLayout(next))
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={() => setLayout((l) => fitLayout({ ...l, [which]: LAYOUT_DEFAULT[which] }))}
      />
    )
  }
  /** Край таймлайна у края окна: протянуть к центру — боковая панель встаёт на всю высоту. */
  const tlEdge = (side: 'l' | 'r'): React.JSX.Element => (
    <div
      className={`tl-edge ${side}${resizing === `edge-${side}` ? ' drag' : ''}`}
      role="separator"
      aria-orientation="vertical"
      title="Протяни к центру — панель рядом встанет на всю высоту"
      style={{ height: layout.th }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        setResizing(`edge-${side}`)
      }}
      onPointerMove={(e) => {
        if (resizing !== `edge-${side}`) return
        if (!edgeCovers(side, e.clientX, window.innerWidth)) {
          setLayout((l) => (side === 'l' ? { ...l, cl: false } : { ...l, cr: false }))
          setResizing(null)
        }
      }}
      onPointerUp={() => setResizing(null)}
      onPointerCancel={() => setResizing(null)}
    />
  )

  // --- перестановка панелей: тянешь заголовок на другую панель ---
  const [panelDrag, setPanelDrag] = useState<{ from: PanelId; over: PanelId | null; x: number; y: number } | null>(null)
  const onGripDown = (e: React.PointerEvent<HTMLElement>): void => {
    if (e.button !== 0) return
    const t = e.target as HTMLElement
    if (t.closest('input, select, textarea')) return
    const head = t.closest<HTMLElement>(GRIP_SEL)
    const host = head?.parentElement
    if (!head || !host || !host.matches('.media-panel, .media-body, .inspector, .ed-center')) return
    const panel = host.closest('.media-panel') ? 'media' : host.closest('.ed-center') ? 'player' : 'insp'
    const x0 = e.clientX
    const y0 = e.clientY
    let active = false
    let over: PanelId | null = null
    const stop = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key, true)
      active = false
      setPanelDrag(null)
    }
    const move = (ev: PointerEvent): void => {
      if (!active) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return
        active = true
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-drop]')
      over = (el?.dataset.drop as PanelId | undefined) ?? null
      setPanelDrag({ from: panel, over, x: ev.clientX, y: ev.clientY })
    }
    const up = (): void => {
      if (active) {
        // щелчок, которым закончилось перетаскивание, не должен нажать кнопку заголовка
        const swallow = (ev: Event): void => ev.stopPropagation()
        window.addEventListener('click', swallow, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('click', swallow, true), 0)
        if (over && over !== panel) {
          const to = over
          setLayout((l) => fitLayout({ ...l, order: swapPanels(l.order, panel, to) }))
        }
      }
      stop()
    }
    const cancel = (): void => stop()
    const key = (ev: KeyboardEvent): void => {
      if (ev.code !== 'Escape' || !active) return
      ev.stopImmediatePropagation()
      ev.preventDefault()
      stop()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key, true)
  }
  const [exporting, setExporting] = useState(false)
  const [progress, setProgress] = useState<ProgressEvent | null>(null)
  const [fitTick, setFitTick] = useState(0)
  const [zoomTick, setZoomTick] = useState({ n: 0, factor: 1 })
  const [saveError, setSaveError] = useState<string | null>(null)
  const prepared = useRef(new Set<string>())
  const projectRef = useRef(project)
  projectRef.current = project
  const mainRef = useRef(mainProject)
  mainRef.current = mainProject
  const openRef = useRef(openClip)
  openRef.current = openClip

  const commit = useCallback((next: Project, key?: string) => {
    // субтитры сдвинули или подрезали отдельно от звука: связь рвётся, но не молча
    const lost = key === 'unlink' ? [] : lostLinks(projectRef.current, next)
    if (lost.length > 0) p.onNotice({ text: 'Субтитры отвязаны от звука', action: { label: 'Вернуть', run: () => relinkRef.current(lost) } })
    // рамка клипа, у которого видео убрали с таймлайна, запоминает своё место и остаётся серой
    const open = openRef.current
    if (open) {
      // правка в мини-таймлайне клипа: сцена и кадр записываются в клип, файлы и слова — общие
      if (next === projectRef.current) return
      dispatch({ type: 'commit', words: writeClipView(mainRef.current, open.id, next, projectRef.current), key, now: Date.now() })
    } else {
      dispatch({ type: 'commit', words: rememberPlaces(mainRef.current, next), key, now: Date.now() })
    }
    setViewing((v) => (v ? null : v))
  }, [])
  /** Субтитры снова встают под свой звук и едут за ним. */
  const relinkRef = useRef<(ids: string[]) => void>(() => {})
  relinkRef.current = (ids) => {
    const r = relinkSubs(projectRef.current, ids)
    if (r.done.length > 0) commit(r.p)
    if (r.error) p.onError(r.error)
    p.onNotice(null)
  }
  /** Правка самого проекта (рамки, тексты клипов), даже когда открыт клип. */
  const commitMain = useCallback((next: Project, key?: string) => {
    dispatch({ type: 'commit', words: rememberPlaces(mainRef.current, next), key, now: Date.now() })
  }, [])
  /** Правка общего проекта по его последнему состоянию (ответ ИИ пришёл позже, а проект успели поправить). */
  const updateMain = useCallback((fn: (p: Project) => Project | null) => {
    const next = fn(mainRef.current)
    if (next && next !== mainRef.current) dispatch({ type: 'commit', words: rememberPlaces(mainRef.current, next), now: Date.now() })
  }, [])
  const duration = projectDuration(project)
  const tlWords = useMemo<TlWord[]>(() => timelineWordRefs(project), [project.items, project.words, project.tracks]) // eslint-disable-line react-hooks/exhaustive-deps
  const layers = useMemo(() => subtitleLayers(project), [project.items, project.words, project.tracks]) // eslint-disable-line react-hooks/exhaustive-deps
  const style = useMemo(() => normalizeStyle(project.style ?? DEFAULT_STYLE), [project.style])
  const clipsPlaced = useMemo(() => project.clips.map((clip) => ({ clip, at: placement(project, clip) })), [project.clips, project.items]) // eslint-disable-line react-hooks/exhaustive-deps
  // для таймлайна: клип без видео стоит серой рамкой на запомненном месте (away); без запомненного места рамки нет
  const clipsShown = useMemo(
    () => clipsPlaced.map((c) => (c.at || !c.clip.lastAt ? { ...c, away: false } : { clip: c.clip, at: { start: c.clip.lastAt.start, end: c.clip.lastAt.end, itemId: '' }, away: true })),
    [clipsPlaced]
  )
  /** Плеер: фильтры, затемнение и громкость клипа поверх его мини-таймлайна (кадрирование куски клипа несут сами) */
  const clipLook = openedClip?.look ?? null
  const clipPlayer = useMemo(() => (openClip && openedClip ? { look: clipLook, start: 0, end: projectDuration(project) } : null), [!!openedClip, clipLook, project.items]) // eslint-disable-line react-hooks/exhaustive-deps
  /** проект с развёрнутыми переходами: его показывает плеер */
  const playProject = useMemo(() => resolveTransitions(openedClip ? withClipBackground(project, openedClip.look?.bgBlur) : project), [project, openedClip?.look?.bgBlur]) // eslint-disable-line react-hooks/exhaustive-deps
  /** вертикальный кадр: проект 9:16 или режим клипа */
  const portrait = !!project.canvas && project.canvas.h > project.canvas.w
  // у выделенного одного куска картинки (видео, оверлей, стоп-кадр) в превью рамка: тянуть — положение, угол — масштаб
  const frameItemId = useMemo(() => {
    const it = selected.length === 1 && !selectedClip ? project.items.find((i) => i.id === selected[0]) : undefined
    return it && hasFrameCrop(project, it) ? it.id : null
  }, [selected, selectedClip, project]) // eslint-disable-line react-hooks/exhaustive-deps
  // выделенная надпись: в превью её можно таскать
  const plateItemId = useMemo(() => {
    const it = selected.length === 1 && !selectedClip ? project.items.find((i) => i.id === selected[0]) : undefined
    return it?.kind === 'text' ? it.id : null
  }, [selected, selectedClip, project]) // eslint-disable-line react-hooks/exhaustive-deps
  // инспектору время нужно только у куска с ключами (значения полей идут за курсором); иначе не перерисовываем его на каждый кадр
  const inspTime = useMemo(() => {
    const it = selected.length === 1 ? project.items.find((i) => i.id === selected[0]) : undefined
    return it && hasKeys(it.keys) ? time : -1
  }, [selected, project, time]) // eslint-disable-line react-hooks/exhaustive-deps
  // выделенная фигура: в превью её можно таскать, тянуть за ручки и поворачивать
  const shapeItemId = useMemo(() => {
    const it = selected.length === 1 && !selectedClip ? project.items.find((i) => i.id === selected[0]) : undefined
    return it?.kind === 'shape' ? it.id : null
  }, [selected, selectedClip, project]) // eslint-disable-line react-hooks/exhaustive-deps
  // выделили что-то на таймлайне — просмотр файла закрывается
  useEffect(() => {
    setViewing((v) => (v ? null : v))
  }, [selected, selectedClip])
  // зеркало выделенных кусков с картинкой (кнопки на панели инструментов): неактивны без таких кусков, нажаты, когда включено у всех
  const flipState = useMemo(() => {
    const items = selected.map((id) => project.items.find((i) => i.id === id)).filter((i): i is NonNullable<typeof i> => !!i && canHaveEffects(project, i))
    return { can: items.length > 0, h: items.length > 0 && items.every((i) => i.frame.flipH === 1), v: items.length > 0 && items.every((i) => i.frame.flipV === 1) }
  }, [selected, project])
  const flipSel = (axis: 'h' | 'v'): void => commit(toggleFlip(projectRef.current, selected, axis).p)
  const chosenClip = selectedClip ? (project.clips.find((c) => c.id === selectedClip) ?? null) : null
  // предпросмотр неоткрытого клипа: пока в инспекторе его «Вид»/«Субтитры» или тронули «Кроп/Сдвиг», плеер показывает клип в его кадре
  const [clipPreviewOn, setClipPreviewOn] = useState(false)
  const previewClip = !openClip && chosenClip && clipPreviewOn ? chosenClip : null
  const preview = useMemo(() => (previewClip ? clipPreview(mainProject, previewClip) : null), [previewClip, mainProject])
  const previewPlay = useMemo(() => (preview ? resolveTransitions(preview.project) : null), [preview])
  const previewLayers = useMemo(() => (preview ? subtitleLayers(preview.project) : null), [preview])
  const previewView = useMemo(() => (preview && previewClip ? { look: previewClip.look ?? null, start: preview.start, end: preview.end } : null), [preview, previewClip])
  // кадр клипа — только пока курсор внутри рамки; за её пределами плеер показывает общий таймлайн, как обычно
  const inPreview = !!preview && time >= preview.start - 1e-3 && time < preview.end
  // включили предпросмотр — курсор встаёт на начало клипа, если стоял вне его
  const previewKey = previewClip?.id ?? null
  useEffect(() => {
    if (!preview) return
    if (timeRef.current < preview.start || timeRef.current >= preview.end) seek(preview.start)
  }, [previewKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const selectedWordRef = wordSel >= 0 && tlWords[wordSel] ? { itemId: tlWords[wordSel].itemId, idx: tlWords[wordSel].idx } : null
  // панель слов и стиля: после щелчка по слову или когда выделен кусок субтитров
  const looseSubs = project.items.filter((i) => selected.includes(i.id) && subsLoose(project, i)).map((i) => i.id)
  const subsSelected = selected.some((id) => project.items.find((i) => i.id === id)?.kind === 'subs')

  // Шрифт грузится лениво: ждём его и перерисовываем подписи (от шрифта зависит и перенос строк).
  // Буквы берём из слов файлов, а не с таймлайна: перетаскивание кусков их не меняет, и шрифт не перезагружается на каждый шаг мыши.
  const hasSubs = tlWords.length > 0
  const letters = useMemo(() => {
    const set = new Set<string>()
    for (const ws of Object.values(project.words)) for (const w of ws) for (const ch of w.text) set.add(ch)
    return [...set].sort().join('')
  }, [project.words])
  useEffect(() => {
    if (!hasSubs) return
    let cancelled = false
    void (async () => {
      if (style.font === 'custom' && style.customFontPath) {
        const ok = (await window.api.allowFont(style.customFontPath)) && (await loadCustomFont(style.customFontPath))
        if (!ok && !cancelled) p.onError(`Не удалось загрузить шрифт «${style.customFontName || style.customFontPath}»: показываю запасной. Выбери файл заново на вкладке «Стиль»`)
      }
      const family = fontFamilyOf(style)
      const sample = letters + 'АаЯя'
      await document.fonts.load(`${style.weight} 40px ${family}`, style.uppercase ? sample + sample.toUpperCase() : sample)
      if (!cancelled) setFontTick((n) => n + 1)
    })()
    return () => {
      cancelled = true
    }
  }, [style.font, style.customFontPath, style.customFontName, style.weight, style.uppercase, hasSubs, letters]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- загрузка ---
  useEffect(() => {
    let alive = true
    const off = window.api.onOpenProgress((e) => {
      if (e.id === p.projectId) setOpening(e)
    })
    window.api.openProject(p.projectId).then(
      (r) => {
        if (!alive) return
        if (r.notes.length) p.onNotice({ text: r.notes.join('. ') })
        dispatch({ type: 'reset', words: r.project })
        setMissing(new Set(r.missing))
        setLoaded(true)
        if (r.missing.length) p.onError(`Не найдено файлов: ${r.missing.length}. Они отмечены в «Медиа»`)
      },
      (e: unknown) => {
        p.onError(clean(e))
        p.onClose()
      }
    )
    return () => {
      alive = false
      off()
    }
  }, [p.projectId]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- автосохранение ---
  const firstSave = useRef(true)
  useEffect(() => {
    if (!loaded) return
    if (firstSave.current) {
      firstSave.current = false
      return
    }
    const h = setTimeout(() => {
      window.api.writeProject(mainProject).then(
        () => setSaveError(null),
        (e: unknown) => setSaveError(saveErrorText(e))
      )
    }, 600)
    return () => clearTimeout(h)
  }, [mainProject, loaded])
  // красная строка сверху держится, пока не сохранится; всплывает один раз, когда сохранение сломалось
  const saveBroken = saveError !== null
  useEffect(() => {
    if (saveBroken) p.onError(`Проект не сохраняется: ${saveError}`)
  }, [saveBroken]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- пропавшие файлы: вернулись на диск (подключили флешку) — подхватываем, когда на окно переключаются ---
  useEffect(() => {
    if (!loaded || missing.size === 0) return
    let busy = false
    const check = (): void => {
      if (busy) return
      busy = true
      void window.api
        .recheckMedia([...missing])
        .then((found) => {
          if (!mounted.current || found.length === 0) return
          const byPath = new Map(found.map((f) => [f.path, f]))
          const refresh = (pr: Project): Project => pr.media.reduce((q, m) => (byPath.has(m.path) ? refreshMedia(q, m.id, toRef(byPath.get(m.path) as MediaInfo)) : q), pr)
          const next = refresh(mainRef.current)
          dispatch({ type: 'amend', fn: refresh })
          setMissing((s) => new Set([...s].filter((x) => !byPath.has(x))))
          const names = found.map((f) => `«${f.name}»`).join(', ')
          p.onNotice({ text: [`${found.length > 1 ? 'Файлы нашлись' : 'Файл нашёлся'}: ${names}`, ...beyondNotes(next)].join('. ') })
        })
        .catch(() => {})
        .finally(() => (busy = false))
    }
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [missing, loaded]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- подготовка файлов: миниатюры, волна, копия для просмотра ---
  useEffect(() => {
    for (const m of project.media) {
      if (prepared.current.has(m.id) || missing.has(m.path)) continue
      prepared.current.add(m.id)
      if (m.hasVideo) void window.api.thumbnail(m.path, m.duration).then((t) => setThumbs((x) => ({ ...x, [m.id]: t })), () => {})
      if (m.hasAudio) void window.api.peaks(m.path).then((pk) => setPeaks((x) => ({ ...x, [m.id]: pk })), () => {})
      if (m.needsPreview) {
        setPreviewing((x) => ({ ...x, [m.id]: 0 }))
        void window.api.preparePreview(m.path).then(
          (path) => {
            setPreviews((x) => ({ ...x, [m.id]: path }))
            setPreviewing((x) => {
              const n = { ...x }
              delete n[m.id]
              return n
            })
          },
          (e: unknown) => p.onError(`Копия для просмотра «${m.name}»: ${clean(e)}`)
        )
      }
    }
  }, [project.media, missing]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const offProg = window.api.onProgress(setProgress)
    const offPrev = window.api.onPreviewProgress((e) => {
      const m = projectRef.current.media.find((x) => x.path === e.mediaPath)
      if (m) setPreviewing((x) => (m.id in x ? { ...x, [m.id]: e.value } : x))
    })
    return () => {
      offProg()
      offPrev()
    }
  }, [])

  // --- добавление файлов ---
  const addFiles = useCallback(
    (infos: MediaInfo[], place = true) => {
      if (infos.length === 0) return
      let next = projectRef.current
      const wasEmpty = next.items.length === 0 && place
      const ids: string[] = []
      for (const info of infos) {
        const r = addMedia(next, toRef(info))
        next = r.p
        ids.push(r.id)
      }
      // пустой таймлайн — сразу кладём файлы: видео друг за другом, звук с начала
      if (wasEmpty) next = placeNewMedia(next, ids)
      commit(next)
    },
    [commit]
  )
  useEffect(() => {
    const off = window.api.onMediaDropped((r) => {
      if (r.errors.length) p.onError(openErrors(r.errors))
      // на вкладке «Баннеры» брошенные файлы попадают в библиотеку, а не в проект
      if (leftTabRef.current === 'banners') window.api.addBannerFiles(r.infos.map((i) => i.path)).then(applyBanners, (e: unknown) => p.onError(clean(e)))
      else addFiles(r.infos)
    })
    return off
  }, [addFiles, applyBanners]) // eslint-disable-line react-hooks/exhaustive-deps

  // скачанное по ссылке: файл готов и открыт — кладём в библиотеку проекта, из которого качали (на таймлайн сам не встаёт)
  useEffect(() => {
    void window.api.dlList().then(setDownloads, () => {})
    return window.api.onDownloads(setDownloads)
  }, [])
  useEffect(() => {
    return window.api.onDownloadDone((d) => {
      setDlThumbs((m) => {
        if (!(d.id in m)) return m
        const { [d.id]: _gone, ...rest } = m
        return rest
      })
      if (d.projectKey === projectRef.current.id) addFiles([d.info], false)
    })
  }, [addFiles])

  const importFiles = async (): Promise<void> => {
    try {
      addFiles(await window.api.importMedia())
    } catch (e) {
      p.onError(clean(e))
    }
  }

  // --- часы воспроизведения ---
  const clock = useRef({ t0: 0, p0: 0 })
  /** плеер ждёт подгрузки файла: часы стоят */
  const bufferingRef = useRef(false)
  /** рамка выделенного на таймлайне клипа: на её конце воспроизведение встаёт на паузу */
  const pickedSpan = useRef<{ start: number; end: number } | null>(null)
  pickedSpan.current = (selectedClip && !openClip && clipsShown.find((c) => c.clip.id === selectedClip)?.at) || null
  useEffect(() => {
    if (!playing) {
      bufferingRef.current = false
      return
    }
    clock.current = { t0: time, p0: performance.now() }
    let raf = 0
    let holdAt: number | null = null
    // где были на прошлом кадре: конец клипа ловим по переходу через него, а перемотка (новые часы) за переход не считается
    let from = clock.current
    let prev = time
    const tick = (): void => {
      const now = performance.now()
      // ждём подгрузки файла: время не идёт, а потом продолжается с того же места
      if (bufferingRef.current) {
        if (holdAt === null) holdAt = now
        raf = requestAnimationFrame(tick)
        return
      }
      if (holdAt !== null) {
        clock.current.p0 += now - holdAt
        holdAt = null
      }
      const t = clock.current.t0 + (now - clock.current.p0) / 1000
      const end = projectDuration(projectRef.current)
      if (from !== clock.current) {
        from = clock.current
        prev = from.t0
      }
      const clipEnd = pickedSpan.current?.end ?? null
      if (clipEnd !== null && prev < clipEnd && t >= clipEnd) {
        stopAtRef.current = null
        setTime(Math.min(clipEnd, end))
        setPlaying(false)
        return
      }
      prev = t
      if (stopAtRef.current !== null && t >= stopAtRef.current) {
        stopAtRef.current = null
        setTime(t)
        setPlaying(false)
        return
      }
      if (t >= end) {
        setTime(end)
        setPlaying(false)
        return
      }
      setTime(t)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing]) // eslint-disable-line react-hooks/exhaustive-deps

  const seek = useCallback((t: number) => {
    setViewing((v) => (v ? null : v))
    stopAtRef.current = null
    const c = Math.max(0, Math.min(t, projectDuration(projectRef.current)))
    clock.current = { t0: c, p0: performance.now() }
    setTime(c)
  }, [])
  /** На кадр назад или вперёд: воспроизведение встаёт на паузу. */
  const stepBy = (dir: 1 | -1): void => {
    setPlaying(false)
    seek(stepFrame(timeRef.current, projectRef.current.fps || 30, dir))
  }
  // перетаскивание по полосе: на время — пауза, после отпускания играем дальше, если играло
  const master = useMasterVolume()
  const scrubResume = useRef(false)
  const scrubStart = useCallback(() => {
    scrubResume.current = playing
    if (playing) setPlaying(false)
  }, [playing])
  const scrubEnd = useCallback(() => {
    if (!scrubResume.current) return
    scrubResume.current = false
    setPlaying(true)
  }, [])
  const togglePlay = useCallback(() => {
    stopAtRef.current = null
    if (duration <= 0) return
    // стоим на конце выделенного клипа: играем его сначала
    const span = pickedSpan.current
    if (!playing && span && Math.abs(time - Math.min(span.end, duration)) < 0.01) seek(span.start)
    else if (!playing && time >= duration - 0.01) seek(0)
    setPlaying((v) => !v)
  }, [playing, time, duration, seek])

  // --- правки ---
  const split = useCallback(() => {
    const next = splitAt(projectRef.current, time, selected.length ? selected : undefined)
    if (next === projectRef.current) {
      // молча ничего не делать нельзя: говорим, почему резать нечего
      p.onError(splitProblem(projectRef.current, time))
      return
    }
    p.onError(null)
    commit(next)
    // после резки выделение снимается: следующая резка снова берёт то, что под курсором
    setSelected([])
    setSubsSel(false)
  }, [commit, time, selected])
  /** Delete при выбранных дорожках и невыбранных кусках: дорожки уходят вместе с кусками (спрашиваем, если куски есть). */
  const delTracks = useCallback((): void => {
    const pr = projectRef.current
    const ids = selectedTracks.filter((id) => pr.tracks.some((t) => t.id === id && !t.locked))
    if (ids.length === 0) return
    const n = pr.items.filter((i) => ids.includes(i.trackId)).length
    if (n > 0 && !window.confirm(`Удалить ${ids.length} ${plural(ids.length, 'дорожку', 'дорожки', 'дорожек')} вместе с кусками (${n})?`)) return
    commit(deleteTracks(pr, ids))
    setSelectedTracks([])
    setSelected([])
  }, [commit, selectedTracks])
  const del = useCallback(
    (ripple = false) => {
      if (selected.length === 0) return
      commit(deleteItems(projectRef.current, selected, ripple))
      setSelected([])
    },
    [commit, selected]
  )
  // метка на курсоре: на выделенной дорожке, иначе на дорожке выделенного куска, иначе на самой нижней видеодорожке
  const addMarkerHere = useCallback(() => {
    const pr = projectRef.current
    const track =
      selectedTrack && pr.tracks.some((t) => t.id === selectedTrack)
        ? selectedTrack
        : (pr.items.find((i) => selected.includes(i.id))?.trackId ?? videoTracks(pr).at(-1)?.id)
    if (!track) return
    const r = addMarker(pr, track, time, 0, '')
    if (!r.id) return
    commit(r.p)
    setMarkerPopId(r.id)
  }, [commit, selectedTrack, selected, time])
  // Shift+S: разрезать по курсору и вставить стоп-кадр. Берёт выделенный кусок видео под курсором, иначе кусок на выбранной
  // дорожке, иначе на самой нижней видеодорожке.
  /** Окно «Стоп-кадр рядом с разрезом»: курсор у самого края куска, за которым стык или дырка (новый разрез или существующий). */
  const [freezeAsk, setFreezeAsk] = useState<{ itemId: string; t: number; near: NonNullable<ReturnType<typeof freezeNearCut>> } | null>(null)
  const doFreeze = (itemId: string, t: number, cut: 'edge' | 'new'): void => {
    const r = insertFreeze(projectRef.current, itemId, t, undefined, cut)
    if (r.error) {
      p.onError(r.error)
      return
    }
    p.onError(null)
    commit(r.p)
    setSelected([r.id])
    setSelectedClip(null)
    if (r.cutAtEdge) flash('Курсор вплотную к краю: нового разреза не сделать, стоп-кадр встал на существующий')
  }
  const freezeHere = (itemId?: string): void => {
    const pr = projectRef.current
    const cand = pr.items.filter(
      (i) => i.kind === 'media' && itemTrackKind(pr, i) === 'video' && !!mediaOf(pr, i.mediaId)?.hasVideo && time >= i.start - 1e-6 && time <= itemEnd(i) + 1e-6
    )
    const order = (i: (typeof cand)[number]): number => pr.tracks.findIndex((t) => t.id === i.trackId)
    const it = (itemId ? cand.find((i) => i.id === itemId) : undefined) ?? cand.find((i) => selected.includes(i.id)) ?? cand.find((i) => i.trackId === selectedTrack) ?? [...cand].sort((a, b) => order(b) - order(a))[0]
    if (!it) {
      p.onError('Поставь курсор на кусок видео, чтобы вставить стоп-кадр')
      return
    }
    const near = freezeNearCut(pr, it.id, time)
    if (near) {
      setPlaying(false)
      setFreezeAsk({ itemId: it.id, t: time, near })
      return
    }
    doFreeze(it.id, time, 'edge')
  }
  /** Ставит надпись на курсор (3 с) на самую верхнюю свободную видеодорожку; styleId — готовый стиль. */
  const addTextHere = (styleId = 'text'): void => {
    const r = insertText(projectRef.current, time, styleId)
    p.onError(null)
    commit(r.p)
    setSelected([r.id])
    setSelectedClip(null)
  }
  /**
   * Потянули картинку в превью: положение и масштаб идут через setPropAt — есть ключи, ставится ключ в точке курсора,
   * нет — меняется «Кадр».
   */
  const onFrameDrag = (id: string, patch: Partial<Frame>): void => {
    let next = projectRef.current
    for (const k of ['x', 'y', 'scale'] as const) if (patch[k] !== undefined) next = setPropAt(next, id, k, timeRef.current, patch[k] as number)
    commit(next, `frd-${id}`)
  }
  /** вид плеера в мини-таймлайне клипа: «Кадр» (всё видео и рамка) или «Итог»; выбор запоминается */
  const [clipPlayerMode, setClipPlayerModeState] = useState<'frame' | 'result'>(() => (localStorage.getItem('ts-clip-player') === 'result' ? 'result' : 'frame'))
  const setClipPlayerMode = (m: 'frame' | 'result'): void => {
    setClipPlayerModeState(m)
    try {
      localStorage.setItem('ts-clip-player', m)
    } catch {
      /* не критично */
    }
  }
  /** Быстрые кадры выбранного куска видео: «Вписать целиком» и «Заполнить кадр». */
  const framePreset = (kind: 'fit' | 'fill'): void => {
    const pr = projectRef.current
    const it = frameItemId ? pr.items.find((i) => i.id === frameItemId) : undefined
    const m = it ? mediaOf(pr, it.mediaId) : undefined
    if (!it || !m?.hasVideo || !pr.canvas) return
    const f = kind === 'fill' ? fillFrame(m.width ?? pr.canvas.w, m.height ?? pr.canvas.h, pr.canvas.w, pr.canvas.h, 0.5) : null
    onFrameDrag(it.id, f ? { scale: f.scale, x: f.x, y: 0 } : { scale: 100, x: 0, y: 0 })
  }
  /** Потянули надпись: ось с ключами двигает ключ, ось без ключей — положение самой плашки. */
  const onPlateMove = (id: string, dx: number, dy: number, start: PlateStart): void => {
    const pr = projectRef.current
    const it = pr.items.find((i) => i.id === id)
    if (!it || !it.plate) return
    let next = pr
    const patch: Partial<Plate> = {}
    if (it.keys.x.length) next = setPropAt(next, id, 'x', timeRef.current, start.x + dx)
    else patch.x = start.px + dx
    if (it.keys.y.length) next = setPropAt(next, id, 'y', timeRef.current, start.y + dy)
    else patch.y = start.py + dy
    if (Object.keys(patch).length) next = patchPlate(next, id, patch)
    commit(next, `pld-${id}`)
  }
  /** Накладывает эффект на выделенные куски (или на один кусок, если его указали: перетащили карточку). */
  const applyEffect = (type: EffectType, itemId?: string): void => {
    const ids = itemId ? [itemId] : selected
    if (ids.length === 0) {
      p.onError('Выдели кусок, на который наложить эффект')
      return
    }
    const r = addEffect(projectRef.current, ids, type)
    if (r.added === 0) {
      p.onError('Эффект уже наложен или кусок не подходит (звук и субтитры без эффектов, на надписи — только анимации)')
      return
    }
    p.onError(null)
    commit(r.p)
  }
  // --- копирование и вставка (Ctrl+C / X / V / D) ---
  /** Выбрать вставленное: сами куски, а не их связанные субтитры (иначе справа открылась бы панель слов). */
  const selectPasted = (pr: Project, ids: string[]): void => {
    const main = ids.filter((id) => pr.items.find((i) => i.id === id)?.kind !== 'subs')
    setSelected(main.length ? main : ids)
    setSelectedClip(null)
    setSubsSel(false)
  }
  const copySel = (): boolean => {
    if (selected.length === 0) {
      p.onError('Выдели куски, которые нужно скопировать')
      return false
    }
    const entries = copyItems(projectRef.current, selected)
    if (entries.length === 0) return false
    clipRef.current = entries
    setClipCount(entries.length)
    p.onError(null)
    flash(`Скопировано кусков: ${entries.filter((e) => e.item.kind !== 'subs').length}`)
    return true
  }
  const cutSel = (): void => {
    if (copySel()) del(false)
  }
  const pasteHere = (): void => {
    if (clipRef.current.length === 0) {
      p.onError('Буфер пуст: скопируй куски (Ctrl+C)')
      return
    }
    const r = pasteItems(projectRef.current, clipRef.current, time)
    if (r.ids.length === 0) {
      p.onError('Файлов этих кусков в проекте больше нет — вставлять нечего')
      return
    }
    p.onError(null)
    commit(r.p)
    selectPasted(r.p, r.ids)
    flash(`Вставлено${r.skipped ? ` (пропущено: ${r.skipped} — файла нет в проекте)` : ''}`)
  }
  const duplicateSel = (): void => {
    if (selected.length === 0) {
      p.onError('Выдели куски, которые нужно продублировать')
      return
    }
    const r = duplicateItems(projectRef.current, selected)
    if (r.ids.length === 0) return
    p.onError(null)
    commit(r.p)
    selectPasted(r.p, r.ids)
  }
  // Ctrl+J: соединить выделенные куски обратно; не вышло — говорим почему
  const joinSel = (): void => {
    const r = joinSelected(projectRef.current, selected)
    if (r.error) {
      p.onError(r.error)
      return
    }
    p.onError(null)
    commit(r.p)
    if (r.id) setSelected([r.id])
    const gap = r.closedGap ? `, дырка ${r.closedGap.toFixed(2).replace('.', ',')} с закрыта` : ''
    flash(r.joined > 1 ? `Соединено стыков: ${r.joined}${gap}` : `Куски соединены${gap}`)
  }
  const undo = (): void => dispatch({ type: 'undo' })
  const redo = (): void => dispatch({ type: 'redo' })

  // отменой можно вернуть состояние без выделенного куска — чистим выделение
  useEffect(() => {
    setSelected((s) => (s.every((id) => project.items.some((i) => i.id === id)) ? s : s.filter((id) => project.items.some((i) => i.id === id))))
  }, [project.items])
  // дорожки пропали (отмена, удаление) — из выбора они тоже уходят
  useEffect(() => {
    setSelectedTracks((s) => (s.every((id) => project.tracks.some((t) => t.id === id)) ? s : s.filter((id) => project.tracks.some((t) => t.id === id))))
  }, [project.tracks])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['range', 'checkbox', 'button'].includes((el as HTMLInputElement).type)))) return
      if (exportOpen || clipsOpen || pauseIds || faceItemId || dlOpen || freezeAsk || p.blocked) return
      if (e.code === 'Escape' && markerPopId) {
        setMarkerPopId(null)
        return
      }
      const ctrl = e.ctrlKey || e.metaKey
      if (ctrl && e.code === 'KeyS') {
        e.preventDefault()
        void (e.shiftKey ? cmds.saveToFile() : cmds.save())
        return
      }
      if (ctrl && e.code === 'KeyI') {
        e.preventDefault()
        cmds.addMedia()
        return
      }
      if (ctrl && e.code === 'KeyE') {
        e.preventDefault()
        cmds.exportVideo()
        return
      }
      if (ctrl && e.code === 'KeyW') {
        e.preventDefault()
        void cmds.close()
        return
      }
      if (ctrl && !e.shiftKey && (e.code === 'KeyC' || e.code === 'KeyX' || e.code === 'KeyV' || e.code === 'KeyD')) {
        e.preventDefault()
        if (e.code === 'KeyC') copySel()
        else if (e.code === 'KeyX') cutSel()
        else if (e.code === 'KeyV') pasteHere()
        else duplicateSel()
        return
      }
      if (ctrl && e.code === 'KeyJ') {
        e.preventDefault()
        joinSel()
        return
      }
      if (ctrl && e.code === 'KeyA') {
        e.preventDefault()
        cmds.selectAll()
        return
      }
      if (!ctrl && e.shiftKey && e.code === 'KeyZ') {
        e.preventDefault()
        cmds.fit()
        return
      }
      if (e.code === 'Space') {
        e.preventDefault()
        // идёт просмотр файла — пробел управляет им, а не таймлайном
        if (viewingRef.current) viewCtl.current?.toggle()
        else togglePlay()
      } else if (ctrl && e.code === 'KeyZ') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      } else if (ctrl && e.code === 'KeyY') {
        e.preventDefault()
        redo()
      } else if (!ctrl && e.shiftKey && e.code === 'KeyS') {
        e.preventDefault()
        freezeHere()
      } else if (!ctrl && e.code === 'KeyS') {
        e.preventDefault()
        split()
      } else if (!ctrl && e.code === 'KeyM') {
        e.preventDefault()
        addMarkerHere()
      } else if (e.code === 'Delete' || e.code === 'Backspace') {
        e.preventDefault()
        // рамка выбрана, а кусков нет — удаляем рамку
        if (selectedClip && selected.length === 0) commit(deleteClip(projectRef.current, selectedClip))
        else if (selected.length === 0 && selectedTracks.length > 0) delTracks()
        else del(e.shiftKey)
      } else if (e.code === 'Escape') {
        if (markerPopId) setMarkerPopId(null)
        else if (openClip) leaveClip()
        else if (selectedClip) setSelectedClip(null)
        else setSelected([])
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault()
        const dir = e.code === 'ArrowLeft' ? -1 : 1
        if (e.shiftKey) seek(time + dir)
        else if (viewingRef.current) viewCtl.current?.step(dir)
        else stepBy(dir)
      } else if (!ctrl && !e.altKey && (e.code === 'Comma' || e.code === 'Period')) {
        // Б и Ю (< и >): только кадр, с Shift и без — на английской раскладке < и > набираются с ним
        e.preventDefault()
        const dir = e.code === 'Comma' ? -1 : 1
        if (viewingRef.current) viewCtl.current?.step(dir)
        else stepBy(dir)
      } else if (e.code === 'Home') seek(0)
      else if (e.code === 'End') seek(duration)
      else if (ctrl && (e.code === 'Equal' || e.code === 'NumpadAdd')) {
        e.preventDefault()
        setZoomTick((z) => ({ n: z.n + 1, factor: 1.5 }))
      } else if (ctrl && (e.code === 'Minus' || e.code === 'NumpadSubtract')) {
        e.preventDefault()
        setZoomTick((z) => ({ n: z.n + 1, factor: 1 / 1.5 }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // --- распознавание (для субтитров и для «Нарезки») ---
  /** Модель распознавания скачана? Нет — говорим об этом и открываем настройки. */
  const ensureModel = async (): Promise<boolean> => {
    const modelId = loadModelId()
    try {
      const m = (await window.api.listModels()).find((x) => x.id === modelId)
      if (m && !m.installed) {
        const msg = `Модель «${m.title}» не скачана. Скачай её в настройках («Распознавание речи»)`
        p.onError(msg)
        setClipsError(msg)
        p.onOpenSettings('asr')
        return false
      }
    } catch {
      /* без проверки — пусть распознавание само скажет, что не так */
    }
    return true
  }
  type Recognized = { mediaId: string; from: number; to: number; words: import('../../../shared/types').Word[] }
  /** Распознаёт недостающие отрезки; слова во времени файла. Применяются к проекту отдельно (за время работы его могли править). */
  const recognize = async (pr: Project, jobs: ReturnType<typeof neededRanges>, base: string): Promise<Recognized[]> => {
    const modelId = loadModelId()
    const results: Recognized[] = []
    for (let k = 0; k < jobs.length; k++) {
      if (cancelledRef.current) throw new Error('Отменено')
      const j = jobs[k]
      const m = mediaOf(pr, j.mediaId)
      if (!m) continue
      const label = jobs.length > 1 ? `${base} ${k + 1} из ${jobs.length}` : base
      results.push({ ...j, words: await window.api.transcribeRange(m.path, modelId, j.from, j.to, label) })
    }
    return results
  }
  const applyAll = (pr: Project, results: Recognized[]): Project => results.reduce((acc, r) => applyRecognized(acc, r.mediaId, r.from, r.to, r.words), pr)
  /**
   * Правка там, где её начали: ctx — id открытого клипа или null (общий таймлайн). Пока шла долгая работа, могли войти в клип
   * или выйти из него — тогда правка всё равно ложится в своё место, а не в то, что открыто сейчас. false — клипа уже нет.
   */
  const updateIn = (ctx: string | null, fn: (p: Project) => Project): boolean => {
    const open = openRef.current
    if ((open?.id ?? null) === ctx) {
      commit(fn(projectRef.current))
      return true
    }
    const m = mainRef.current
    if (ctx === null) {
      commitMain(fn(m))
      return true
    }
    const c = m.clips.find((x) => x.id === ctx)
    if (!c?.seq) return false
    const view = clipView(m, c, c.seq)
    commitMain(writeClipView(m, ctx, fn(view), view))
    return true
  }

  // --- субтитры ---
  const subtitles = async (): Promise<void> => {
    if (asrBusy) return
    const pr = projectRef.current
    const targets = subsTargets(pr, selected)
    if (targets.length === 0) {
      p.onError('Нет видео или звука со звуковой дорожкой: положи файл на таймлайн')
      return
    }
    if (!(await ensureModel())) return
    const jobs = neededRanges(pr, targets)
    const ctx = openRef.current?.id ?? null
    cancelledRef.current = false
    setAsrBusy(true)
    setProgress(null)
    p.onError(null)
    try {
      const results = await recognize(pr, jobs, 'Субтитры')
      if (!mounted.current) return
      if (cancelledRef.current) throw new Error('Отменено')
      let next: Project | null = null
      const placed = updateIn(ctx, (pr) => (next = addSubtitles(applyAll(pr, results), targets.map((i) => i.id))))
      // клип, где запускали, удалили: слова файла всё равно сохраняем (они общие)
      if (!placed) commitMain(applyAll(mainRef.current, results))
      // выделяем созданные куски субтитров (если остались там же): справа сразу панель слов и стиля
      if (placed && next && (openRef.current?.id ?? null) === ctx) {
        const done: Project = next
        const carriers = new Set(targets.flatMap((t) => subsCarriers(done, t)).map((x) => x.id))
        setSelected(done.items.filter((i) => i.kind === 'subs' && i.link && carriers.has(i.link)).map((i) => i.id))
        setSelectedClip(null)
        setSubsSel(false)
        setSubsTab('words')
        setWordSel(-1)
      }
      flash(jobs.length === 0 ? 'Слова уже были распознаны — субтитры включены' : `Субтитры готовы: ${results.reduce((n, r) => n + r.words.length, 0)} слов`)
    } catch (e) {
      // отмена — не ошибка: проект остался как был
      if (mounted.current) {
        if (clean(e) === 'Отменено') flash('Отменено')
        else p.onError(clean(e))
      }
    } finally {
      if (mounted.current) {
        setAsrBusy(false)
        setProgress(null)
      }
    }
  }

  // --- переходы ---
  /** магнит таймлайна: привязка при перетаскивании и подрезке; выбор помним */
  const [magnet, setMagnet] = useState(() => {
    try {
      return localStorage.getItem('magnet') !== '0'
    } catch {
      return true
    }
  })
  const toggleMagnet = (): void =>
    setMagnet((v) => {
      try {
        localStorage.setItem('magnet', v ? '0' : '1')
      } catch {
        /* не критично */
      }
      return !v
    })
  const [selectedJoin, setSelectedJoin] = useState<string | null>(null)
  useEffect(() => {
    if (selected.length > 0 || selectedClip) setSelectedJoin(null)
  }, [selected, selectedClip])
  /** кнопка «Соединить» активна, когда выделенное можно склеить (две соседние части одного файла; дырку между ними закроем) */
  const joinWhy = useMemo(() => (selected.length > 0 ? joinSelected(project, selected).error ?? null : ''), [project, selected])
  const joinOk = joinWhy === null
  /** мешает только кусок посередине: кнопка нажимается и говорит, что убрать */
  const joinBlocked = selected.length > 1 && !!joinWhy && /топ-кадр|^Между кусками лежит/.test(joinWhy)
  const joinInfo = useMemo(() => (selectedJoin ? joins(project).find((j) => j.id === selectedJoin) ?? null : null), [project, selectedJoin])
  const selectJoin = (id: string | null): void => {
    setSelectedJoin(id)
    if (id) {
      setSelected([])
      setSelectedClip(null)
    }
  }
  /** Поставить переход на стык перед куском (по умолчанию — на выделенный). Длительность прежняя, если переход уже был. */
  const applyTransition = (type: TransitionType, id?: string): void => {
    const bId = id ?? selectedJoin
    if (!bId) return p.onError('Выдели стык кусков на таймлайне: значок между ними')
    const pr = projectRef.current
    const b = pr.items.find((i) => i.id === bId)
    const a = b && before(pr, b)
    if (!b || !a) return p.onError('Переход ставится на стык двух соседних кусков')
    const tr = { type, dur: b.tin?.dur ?? TRANSITION_DUR.default }
    const half = halfOf(pr, a, b, tr)
    if (half < 0.03) return p.onError(type === 'dissolve' ? 'У краёв файлов нет запаса для наплыва: попробуй «Через чёрное»' : 'Куски слишком короткие для перехода')
    const r = setTransition(pr, bId, tr)
    if (r.error) return p.onError(r.error)
    commit(r.p)
    p.onError(null)
    setSelectedJoin(bId)
    if (half * 2 < tr.dur - 0.01) flash(`Запаса мало: переход ${(half * 2).toFixed(1).replace('.', ',')} с`)
  }
  const joinDuration = (dur: number): void => {
    const b = joinInfo && projectRef.current.items.find((i) => i.id === joinInfo.b)
    if (b?.tin) commit(setTransition(projectRef.current, b.id, { ...b.tin, dur }).p, `tr-${b.id}`)
  }
  const removeTransition = (): void => {
    if (joinInfo) commit(setTransition(projectRef.current, joinInfo.b, null).p)
  }

  // --- автолинии громкости ---
  const [audioBusy, setAudioBusy] = useState(false)
  /** «Выровнять голос»: линия громкости куска по громкости его фраз. */
  const autoLevel = async (itemId: string, strength: number): Promise<void> => {
    const pr = projectRef.current
    const it = pr.items.find((i) => i.id === itemId)
    const m = it && mediaOf(pr, it.mediaId)
    if (!it || !m || !m.hasAudio) return
    setAudioBusy(true)
    p.onError(null)
    try {
      const wave = peaks[m.id] ?? (await window.api.peaks(m.path))
      const sound = unrolledSound(it, wave, pr.words[it.mediaId] ?? [])
      const line = levelLine(sound.wave, sound.words, it.in, it.out, it.volume, strength)
      if (!mounted.current) return
      if (line.length === 0) return p.onError('Не нашлось речи, которую можно выровнять')
      commit(setGainLine(projectRef.current, itemId, line))
      flash('Громкость выровнена')
    } catch (e) {
      p.onError(clean(e))
    } finally {
      if (mounted.current) setAudioBusy(false)
    }
  }
  /** «Приглушить под речь»: музыка тише, пока говорят в других файлах на таймлайне. Речь при необходимости распознаётся. */
  const duckMusic = async (itemId: string, level: number, smooth: number): Promise<void> => {
    if (asrBusy) return
    let pr = projectRef.current
    const it = pr.items.find((i) => i.id === itemId)
    if (!it || it.kind !== 'media') return
    const speakers = speechCandidates(pr, it)
    if (speakers.length === 0) return p.onError('На таймлайне нет другого файла со звуком: приглушать не под что')
    setAudioBusy(true)
    p.onError(null)
    try {
      const jobs = neededRanges(pr, speakers)
      if (jobs.length > 0) {
        if (!(await ensureModel())) return
        cancelledRef.current = false
        setAsrBusy(true)
        setProgress(null)
        try {
          const results = await recognize(pr, jobs, 'Речь для приглушения')
          if (!mounted.current) return
          if (cancelledRef.current) throw new Error('Отменено')
          commit(applyAll(projectRef.current, results))
        } finally {
          if (mounted.current) {
            setAsrBusy(false)
            setProgress(null)
          }
        }
      }
      pr = projectRef.current
      const cur = pr.items.find((i) => i.id === itemId)
      if (!cur) return
      const line = duckLine(speechSpans(pr, cur, speakers), cur.in, cur.out, cur.volume, level, smooth)
      if (line.length === 0) return p.onError('В этом месте на таймлайне нет речи')
      commit(setGainLine(projectRef.current, itemId, line))
      flash('Музыка приглушена под речь')
    } catch (e) {
      if (mounted.current) {
        if (clean(e) === 'Отменено') flash('Отменено')
        else p.onError(clean(e))
      }
    } finally {
      if (mounted.current) setAudioBusy(false)
    }
  }

  // --- «Паузы» ---
  /** Где искать: выделенное; иначе видео на таймлайне; иначе звуковые файлы. */
  const pauseTargets = (pr: Project): Item[] => {
    const withAudio = pr.items.filter((i) => i.kind === 'media' && mediaOf(pr, i.mediaId)?.hasAudio)
    const sel = withAudio.filter((i) => selected.includes(i.id))
    if (sel.length > 0) return sel
    const video = withAudio.filter((i) => mediaOf(pr, i.mediaId)?.hasVideo)
    return video.length > 0 ? video : withAudio
  }
  const openPauses = async (): Promise<void> => {
    if (asrBusy) return
    const pr = projectRef.current
    const targets = pauseTargets(pr)
    if (targets.length === 0) {
      p.onError('Нет видео или звука со звуковой дорожкой: положи файл на таймлайн')
      return
    }
    const jobs = neededRanges(pr, targets)
    if (jobs.length > 0) {
      if (!(await ensureModel())) return
      cancelledRef.current = false
      setAsrBusy(true)
      setProgress(null)
      p.onError(null)
      try {
        const results = await recognize(pr, jobs, 'Паузы')
        if (!mounted.current) return
        if (cancelledRef.current) throw new Error('Отменено')
        commit(applyAll(projectRef.current, results))
      } catch (e) {
        if (mounted.current) {
          if (clean(e) === 'Отменено') flash('Отменено')
          else p.onError(clean(e))
        }
        return
      } finally {
        if (mounted.current) {
          setAsrBusy(false)
          setProgress(null)
        }
      }
    }
    setPauseIds(targets.map((i) => i.id))
  }
  const applyPauses = (cuts: Cut[]): void => {
    commit(applyCuts(projectRef.current, cuts))
    setPauseIds(null)
    setSelected([])
    flash(`Вырезано мест: ${cuts.length}`)
  }

  // --- «Нарезка» ---
  /** Видео под «+ Клип», когда курсор не на видео: выделенное, иначе на самой нижней дорожке (как у субтитров). */
  /** Что берёт «Нарезка»: все куски файла (выделено — только выделенные); внутри клипа «Нарезки» нет */
  const clipsSrc = useMemo(() => (openClip ? null : clipsSource(project, selected)), [project, selected, openClip])
  /** Отмена распознавания и поиска моментов: процессы прерываются, проект остаётся как был. */
  const cancelWork = (): void => {
    cancelledRef.current = true
    void window.api.cancelAsr()
    void window.api.cancelAnalyze()
  }
  const openClips = (): void => {
    if (!clipsSrc) {
      p.onError('Положи на таймлайн видео со звуком и нажми «Нарезка»')
      return
    }
    p.onError(null)
    setClipsError(null)
    setClipsOpen(true)
  }
  const runClips = async (o: ClipsParams): Promise<void> => {
    const src0 = clipsSrc
    if (!src0 || clipsBusy) return
    setClipsError(null)
    cancelledRef.current = false
    setClipsBusy(true)
    setProgress(null)
    // «Нарезка» всегда пишет в общий таймлайн (mainRef), даже если за время работы открыли клип
    let results: Recognized[] = []
    let saved = false
    try {
      if (!(await ensureModel())) return
      const pr = mainRef.current
      const jobs = neededRanges(pr, shownItems(src0))
      results = await recognize(pr, jobs, 'Распознаю речь для нарезки')
      if (cancelledRef.current) throw new Error('Отменено')
      const withWords = applyAll(mainRef.current, results)
      // куски могли подвинуть, пока шло распознавание: берём их заново по тем же id
      const src = clipsSource(withWords, src0.items.map((i) => i.id)) ?? src0
      const words = sourceWords(withWords, src)
      if (words.length === 0) throw new Error('В этом видео нет речи: клипы искать негде')
      const media = mediaOf(withWords, src.mediaId)
      const res = await window.api.analyzeClips({ words, runs: src.runs, minDur: o.minDur, maxDur: o.maxDur, count: o.count, freeLength: o.freeLength, series: o.series, mediaDuration: media?.duration ?? 0 })
      if (!mounted.current) return
      let next = applyAll(mainRef.current, results)
      const now = clipsSource(next, src.items.map((i) => i.id)) ?? src
      const built = clipsFromSource(next, now, res.clips, res.notes, o.canvas)
      const dropped = built.dropped
      let found = built.clips
      let chainOf = built.chainOf
      // «Серии» поверх старых рамок: серия встаёт целиком или не встаёт совсем, без дыры в нумерации
      let skippedChains = 0
      if (o.series && !o.replace) {
        const clash = new Set(clashingClips(next, now.mediaId, found, false).map((c) => c.id))
        const bad = new Set(built.chainOf.filter((_, k) => clash.has(found[k].id)))
        skippedChains = bad.size
        chainOf = chainOf.filter((ch) => !bad.has(ch))
        found = found.filter((_, k) => !bad.has(built.chainOf[k]))
      }
      if (found.length === 0) {
        // распознанные слова всё равно сохраняем: второй раз распознавать не придётся
        if (results.length > 0) commitMain(next)
        saved = true
        const why = o.series
          ? skippedChains > 0
            ? `Все найденные серии пересекаются со старыми рамками (${skippedChains}). Выбери «Заменить» или удали старые рамки`
            : o.count === null && res.series && res.series.weak > 0
            ? `ИИ не нашёл подходящих серий: ${res.series.weak} из ${res.series.proposed} предложенных оценены ниже ${SERIES_MIN_SCORE} из 10. Попробуй «Своё число» — тогда возьмутся лучшие из того, что есть`
            : `ИИ не нашёл подходящих серий${res.warnings.length ? `. ${res.warnings[0]}` : ''}. Попробуй изменить длину части или режим`
          : o.count === null && res.weak > 0
            ? `ИИ не нашёл сильных моментов: ${res.weak >= res.proposed ? `все ${res.proposed} предложенных` : `${res.weak} из ${res.proposed} предложенных`} слабее ${AUTO_MIN_SCORE} из 10${res.weak < res.proposed ? ', остальные не подошли по длине или границам' : ''}. Попробуй «Своё число» — тогда возьмутся лучшие из того, что есть`
            : `ИИ не нашёл подходящих моментов${res.warnings.length ? `. ${res.warnings[0]}` : ''}. Попробуй изменить длину или число клипов`
        throw new Error(why)
      }
      // субтитры нужны, чтобы вшить их в ролики; кусок мог исчезнуть за время работы
      next = addSubtitles(next, shownItems(now).map((i) => i.id).filter((id) => next.items.some((i) => i.id === id)))
      next = putClips(next, now.mediaId, found, o.replace)
      commitMain(next)
      saved = true
      const added = found.filter((c) => next.clips.some((k) => k.id === c.id))
      if (!openRef.current) {
        setSelected([])
        setSelectedClip(added[0]?.id ?? null)
      }
      setClipsOpen(false)
      const extra = [
        o.count === null && !o.series ? `сильных из ${res.proposed} предложенных` : '',
        added.length < found.length ? `пересеклись со старыми: ${found.length - added.length}` : '',
        skippedChains > 0 ? `серий пропущено, пересеклись со старыми: ${skippedChains}` : '',
        dropped ? `не встали на таймлайн: ${dropped}` : '',
        res.warnings.length ? 'часть ответов ИИ не разобрана' : ''
      ].filter(Boolean)
      flash(`${o.series ? `Найдено серий: ${new Set(chainOf).size}, рамок` : 'Найдено рамок'}: ${added.length}${extra.length ? ` (${extra.join(', ')})` : ''}`)
    } catch (e) {
      const msg = clean(e)
      if (mounted.current) {
        if (msg === 'Отменено') flash('Отменено')
        else {
          // ИИ не ответил (сеть, ключ, баланс) — распознанное не пропадает; при отмене, как и раньше, всё отбрасывается
          if (!saved && results.length > 0 && !cancelledRef.current) commitMain(applyAll(mainRef.current, results))
          setClipsError(msg)
        }
      }
    } finally {
      if (mounted.current) {
        setClipsBusy(false)
        setProgress(null)
      }
    }
  }
  /** Рамка вручную: 30 с от курсора, через что бы они ни шли. */
  const addClipHere = (): void => {
    const pr = projectRef.current
    if (!pr.items.some((i) => i.kind === 'media' && mediaOf(pr, i.mediaId)?.hasVideo)) {
      p.onError('Добавь видео на таймлайн, чтобы отметить клип')
      return
    }
    const r = addClip(pr, time, undefined, { canvas: newClipCanvas(pr) })
    if (!r) {
      p.onError('Здесь таймлайн заканчивается: подвинь курсор раньше')
      return
    }
    p.onError(null)
    commit(r.p)
    setSelected([])
    setSubsSel(false)
    setSelectedClip(r.id)
  }
  const onSelectClip = (id: string | null): void => {
    setSelectedClip(id)
    if (id) {
      setSelected([])
      setSubsSel(false)
    }
  }
  /** Открыть клип: на таймлайне его мини-таймлайн (при первом открытии — копия общего в границах рамки). */
  const enterClip = (id: string): void => {
    const opened = openClipScene(mainRef.current, id)
    if (!opened) {
      p.onError('Клип не открыть: его файла уже нет в проекте')
      return
    }
    // первое открытие записывает копию общего таймлайна в клип (после этого он живёт сам)
    if (opened.p !== mainRef.current) commitMain(opened.p, `open-${id}`)
    const draft = opened.scene
    p.onError(null)
    setPlaying(false)
    setSelected([])
    setSelectedTracks([])
    setSubsSel(false)
    setSelectedClip(null)
    setSelectedJoin(null)
    setMarkerPopId(null)
    setOpenClip({ id, draft })
    clock.current = { t0: 0, p0: performance.now() }
    setTime(0)
    setFitTick((n) => n + 1)
  }
  /** Вернуться к проекту: курсор встаёт на рамку клипа, она остаётся выбранной. */
  const leaveClip = (): void => {
    const open = openRef.current
    if (!open) return
    const m = mainRef.current
    const c = m.clips.find((x) => x.id === open.id)
    const at = c ? placement(m, c) : null
    setPlaying(false)
    setSelected([])
    setSelectedTracks([])
    setSubsSel(false)
    setSelectedJoin(null)
    setMarkerPopId(null)
    setOpenClip(null)
    setSelectedClip(c ? c.id : null)
    const t = at?.start ?? c?.lastAt?.start ?? 0
    clock.current = { t0: t, p0: performance.now() }
    setTime(t)
    setFitTick((n) => n + 1)
  }
  /** строка списка клипов: выбрать рамку и встать на её начало; если открыт другой клип — открыть этот */
  const pickClip = (id: string): void => {
    if (openRef.current) {
      if (id !== openRef.current.id) enterClip(id)
      return
    }
    onSelectClip(id)
    const c = mainRef.current.clips.find((x) => x.id === id)
    const at = c ? placement(mainRef.current, c) : null
    if (at) seek(at.start)
  }
  /** Скорость и зеркало клипа целиком: баннеры из библиотеки узнаём по файлу. */
  const clipPace = useMemo<ClipPace>(() => {
    const paths = banners.map((b) => b.path)
    // библиотека ещё читается (сразу после запуска): без неё баннер ускорился бы вместе с клипом
    const ready = (): boolean => {
      if (!bannersReady) p.onError('Библиотека баннеров ещё загружается: попробуй через секунду')
      return bannersReady
    }
    return {
      mirrored: (c) => clipMirrored(mainRef.current, c, paths),
      setSpeed: (id, v) => {
        if (!ready()) return false
        const m = mainRef.current
        const r = setClipSpeed(m, id, v, paths)
        if (r.error !== undefined) {
          p.onError(r.error)
          return false
        }
        if (r.p === m) return true
        p.onError(null)
        const was = m.clips.find((c) => c.id === id)
        const now = r.p.clips.find((c) => c.id === id)
        commitMain(r.p)
        // курсор остаётся на том же моменте видео
        if (openRef.current?.id === id && was && now) {
          const t = (timeRef.current * clipSpeed(was)) / clipSpeed(now)
          stopAtRef.current = null
          clock.current = { t0: t, p0: performance.now() }
          setTime(t)
        }
        return true
      },
      setMirror: (id, on) => {
        if (!ready()) return
        const r = setClipMirror(mainRef.current, id, on, paths)
        if (r.error !== undefined) return p.onError(r.error)
        p.onError(null)
        if (r.p !== mainRef.current) commitMain(r.p)
      }
    }
  }, [banners, bannersReady]) // eslint-disable-line react-hooks/exhaustive-deps
  // рамку удалили (например, отменой) — открытый клип закрывается
  useEffect(() => {
    if (openClip && !openedClip) leaveClip()
    if (selectedClip && !project.clips.some((c) => c.id === selectedClip) && !openClip) setSelectedClip(null)
  }, [openedClip, openClip, project.clips, selectedClip]) // eslint-disable-line react-hooks/exhaustive-deps

  const indexOfWord = (w: TlWord): number => tlWords.findIndex((x) => x.itemId === w.itemId && x.idx === w.idx)
  const onWordClick = (w: TlWord): void => {
    stopAtRef.current = null
    setPlaying(false)
    setSelected([w.itemId])
    setSubsSel(true)
    setSubsTab('words')
    setWordSel(indexOfWord(w))
    setEditWord(w)
  }
  const onWordPick = (w: TlWord): void => {
    setSubsSel(true)
    setSubsTab('words')
    setWordSel(indexOfWord(w))
    seek(w.start)
  }
  const wordAt = (i: number): TlWord | undefined => tlWords[i]
  const applyWord = (next: Project | null, key?: string): void => {
    if (next) commit(next, key)
  }
  const editText = (i: number, text: string): void => {
    const w = wordAt(i)
    if (w) applyWord(editTlText(projectRef.current, w, text))
  }
  const editTime = (i: number, patch: { start?: number; end?: number }, key: string): void => {
    const w = wordAt(i)
    if (w) applyWord(setTlWordTiming(projectRef.current, w, patch), key)
  }
  const mergeWord = (i: number): void => {
    const w = wordAt(i)
    if (w) applyWord(mergeTlWord(projectRef.current, w))
  }
  const deleteWord = (i: number): void => {
    const w = wordAt(i)
    if (!w) return
    applyWord(deleteTlWord(projectRef.current, w))
    setWordSel(-1)
  }
  const playWord = (i: number): void => {
    const w = wordAt(i)
    if (!w) return
    clock.current = { t0: Math.max(0, w.start - 0.15), p0: performance.now() }
    setTime(clock.current.t0)
    stopAtRef.current = w.end + 0.1
    setPlaying(true)
  }
  const commitEdit = (text: string, move: -1 | 0 | 1): void => {
    const w = editWord
    if (!w) return
    const idx = indexOfWord(w)
    const next = editTlText(projectRef.current, w, text)
    if (next) commit(next)
    if (move === 0 || idx < 0) {
      setEditWord(null)
      return
    }
    const list = next ? timelineWordRefs(next) : tlWords
    const deleted = !!next && list.length < tlWords.length
    const target = deleted ? (move === 1 ? idx : idx - 1) : idx + move
    if (target < 0 || target >= list.length) {
      setEditWord(null)
      return
    }
    seek(list[target].start + 0.03)
    setWordSel(target)
    setEditWord(list[target])
  }
  const patchStyle = (patch: Partial<SubtitleStyle>): void => commit({ ...projectRef.current, style: { ...style, ...patch } }, 'style')
  const selectItems = useCallback((ids: string[]) => {
    setSelected(ids)
    if (ids.length > 0) {
      setSubsSel(false)
      setSelectedClip(null)
    }
  }, [])

  // файл «занят» (× в «Медиа» не показывается), если он нужен общему таймлайну, рамке клипа или мини-таймлайну любого клипа,
  // а не только тому, что открыт сейчас: иначе его можно убрать из проекта вместе с чужими кусками и клипами
  const usedIds = useMemo(
    () => new Set([...mainProject.items.map((i) => i.mediaId), ...mainProject.clips.flatMap((c) => [c.mediaId, ...(c.seq?.items.map((i) => i.mediaId) ?? [])]), ...project.items.map((i) => i.mediaId)]),
    [mainProject.items, mainProject.clips, project.items]
  )

  // --- библиотека баннеров (общая для проектов) ---
  useEffect(() => {
    void window.api.listBanners().then(applyBanners, () => {}).finally(() => setBannersReady(true))
  }, [applyBanners])
  const addBanners = (): void => {
    window.api.addBanners().then(applyBanners, (e: unknown) => p.onError(clean(e)))
  }

  // --- фигуры ---
  const canvasAspect = (): number => {
    const c = projectRef.current.canvas
    return c ? c.w / c.h : 16 / 9
  }
  /**
   * Что тащат (файл из «Медиа», баннер, фигура) → описание для расчёта. Баннер сначала становится файлом проекта
   * (если его там ещё нет), потом куском; пропавший баннер класть нельзя.
   */
  const dropSpec = useCallback(
    (kind: DragKind, id: string): DropSpec | null => {
      if (kind === 'media') return { kind: 'media', mediaId: id }
      if (kind === 'shape') return { kind: 'shape', shape: id as ShapeKind, aspect: canvasAspect() }
      const b = banners.find((x) => x.id === id)
      return b && !b.missing ? { kind: 'banner', ref: toRef(b) } : null
    },
    [banners] // eslint-disable-line react-hooks/exhaustive-deps
  )
  /** Результат броска на копии проекта: тот же расчёт, что у настоящего (dropOnTimeline), поэтому таймлайн показывает его заранее. */
  const previewDrop = useCallback(
    (kind: DragKind, id: string, trackId: string | null, at: number) => {
      const spec = dropSpec(kind, id)
      return spec ? dropOnTimeline(projectRef.current, spec, at, trackId ?? undefined) : null
    },
    [dropSpec]
  )
  const dropNow = useCallback(
    (kind: DragKind, id: string, trackId: string | null, at: number): string | null => {
      const r = previewDrop(kind, id, trackId, at)
      if (!r) return null
      commit(r.p)
      return r.id
    },
    [previewDrop, commit]
  )
  const onDropMedia = useCallback((id: string, trackId: string | null, at: number) => void dropNow('media', id, trackId, at), [dropNow])
  const onDropBanner = useCallback((id: string, trackId: string | null, at: number) => void dropNow('banner', id, trackId, at), [dropNow])
  const onDropShape = useCallback(
    (kind: string, trackId: string | null, at: number) => {
      const id = dropNow('shape', kind, trackId, at)
      if (!id) return
      setSelected([id])
      setSelectedClip(null)
    },
    [dropNow]
  )
  /** Щелчок по карточке фигуры: на курсор, на самую верхнюю свободную видеодорожку, как надпись. */
  const addShapeHere = (kind: ShapeKind): void => {
    p.onError(null)
    onDropShape(kind, null, time)
  }
  /** Потянули фигуру: ось с ключами двигает ключ, ось без ключей — положение самой фигуры. */
  const onShapeMove = (id: string, dx: number, dy: number, start: PlateStart): void => {
    const pr = projectRef.current
    const it = pr.items.find((i) => i.id === id)
    if (!it || !it.shape) return
    let next = pr
    const patch: Partial<NonNullable<typeof it.shape>> = {}
    if (it.keys.x.length) next = setPropAt(next, id, 'x', timeRef.current, start.x + dx)
    else patch.x = start.px + dx
    if (it.keys.y.length) next = setPropAt(next, id, 'y', timeRef.current, start.y + dy)
    else patch.y = start.py + dy
    if (Object.keys(patch).length) next = patchShape(next, id, patch)
    commit(next, `shd-${id}`)
  }
  /** Размер и поворот фигуры мышью в превью. */
  const onShapeEdit = (id: string, edit: ShapeEdit): void => commit(patchShape(projectRef.current, id, edit), `she-${id}`)

  // --- просмотр файла ---
  const viewFile = useCallback((f: ViewFile) => {
    setPlaying(false)
    setViewing(f)
  }, [])
  const addTrack = (kind: 'video' | 'audio'): void => commit(addTrackOf(projectRef.current, kind).p)
  /** Пропавший файл нашёлся: выбрать новый и подменить во всём проекте. */
  const relinkFile = useCallback(
    async (id: string): Promise<void> => {
      try {
        const info = await window.api.pickMedia()
        if (!info) return
        const old = projectRef.current.media.find((m) => m.id === id)
        const r = relinkMedia(projectRef.current, id, toRef(info))
        if (r.error) return p.onError(r.error)
        prepared.current.delete(id)
        setThumbs((x) => omitKey(x, id))
        setPeaks((x) => omitKey(x, id))
        setPreviews((x) => omitKey(x, id))
        setMissing((s) => new Set([...s].filter((x) => x !== old?.path)))
        commit(r.p)
        p.onError(null)
      } catch (e) {
        p.onError(clean(e))
      }
    },
    [commit] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const onRemoveMedia = useCallback((id: string) => commit(removeMedia(projectRef.current, id)), [commit])

  const back = async (): Promise<void> => {
    setPlaying(false)
    try {
      await window.api.writeProject(mainRef.current)
    } catch (e) {
      if (!window.confirm(`Не удалось сохранить: ${saveErrorText(e)}. Всё равно выйти?`)) return
    }
    p.onClose()
  }

  const saveNow = async (): Promise<boolean> => {
    try {
      await window.api.writeProject(mainRef.current)
      setSaveError(null)
      return true
    } catch (e) {
      setSaveError(saveErrorText(e))
      return false
    }
  }
  const flash = (t: string): void => {
    setSavedNote(t)
    setTimeout(() => setSavedNote((x) => (x === t ? null : x)), 2500)
  }
  const cmds: EditorCommands = {
    save: async () => {
      const ok = await saveNow()
      if (ok) flash('Сохранено')
      return ok
    },
    saveToFile: async () => {
      if (!(await saveNow())) return
      try {
        const f = await window.api.exportProjectFile(projectRef.current.id)
        if (f) flash(`Проект сохранён в файл ${f.split(/[\\/]/).pop()}`)
      } catch (e) {
        p.onError(clean(e))
      }
    },
    addMedia: () => void importFiles(),
    download: () => setDlOpen(true),
    exportVideo: () => {
      if (mainProject.items.length > 0 || mainRef.current.clips.some((c) => c.lastAt)) {
        setExportClipId(null)
        setExportOpen(true)
      }
    },
    pause: () => {
      setPlaying(false)
      setViewing(null)
    },
    addInfo: (info) => addFiles([info], false),
    close: back,
    undo,
    redo,
    split,
    del: () => del(false),
    delRipple: () => del(true),
    join: joinSel,
    cancelWork,
    freeze: () => freezeHere(),
    addText: () => addTextHere(),
    copy: copySel,
    cut: cutSel,
    paste: pasteHere,
    duplicate: duplicateSel,
    addMarker: addMarkerHere,
    selectAll: () => setSelected(projectRef.current.items.map((i) => i.id)),
    deselect: () => setSelected([]),
    zoomIn: () => setZoomTick((z) => ({ n: z.n + 1, factor: 1.5 })),
    zoomOut: () => setZoomTick((z) => ({ n: z.n + 1, factor: 1 / 1.5 })),
    fit: () => setFitTick((n) => n + 1),
    resetLayout: () => setLayout(fitLayout(LAYOUT_DEFAULT)),
    home: () => seek(0),
    end: () => seek(duration)
  }
  p.commands.current = cmds

  const asrLabel = asrBusy || clipsBusy ? `${progress?.label ?? (clipsBusy ? 'Нарезка: готовлю' : 'Субтитры: готовлю')}${progress?.stage === 'asr' ? ` — ${Math.round(progress.value * 100)}%` : ''}` : null
  const status = saveError ? `Не сохранено: ${saveError}` : asrLabel ?? (exporting && progress ? progress.label : savedNote)
  const title = loaded ? mainProject.name : (opening?.name ?? '')
  const stateKey = [title, clipCount, asrBusy, clipsBusy, hist.past.length > 0, hist.future.length > 0, selected.length > 0, project.items.length > 0, duration, status, !!saveError].join('|')
  // eslint-disable-next-line react-hooks/rules-of-hooks
  useEffect(() => {
    p.onState({
      name: title,
      canUndo: hist.past.length > 0,
      canRedo: hist.future.length > 0,
      hasSel: selected.length > 0,
      hasItems: project.items.length > 0,
      canExport: mainProject.items.length > 0 || mainProject.clips.some((c) => c.lastAt),
      canPaste: clipCount > 0,
      duration,
      status,
      statusErr: !!saveError,
      cancellable: asrBusy || clipsBusy
    })
  }, [stateKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const areas = gridAreas(layout)
  const gridStyle = {
    '--mw': `${layout.mw}px`,
    '--iw': `${layout.iw}px`,
    '--th': `${layout.th}px`,
    '--g-media': areas.media,
    '--g-player': areas.player,
    '--g-insp': areas.insp,
    '--g-tl': areas.tl,
    '--g-sh': areas.sh,
    '--g-sv1': areas.sv1,
    '--g-sv1b': areas.sv1b,
    '--g-sv2': areas.sv2,
    '--g-sv2b': areas.sv2b
  } as React.CSSProperties
  if (!loaded) return <EditorSkeleton style={gridStyle} step={opening} />

  return (
    <main
      className={`editor${resizing || panelDrag ? ' resizing' : ''}${panelDrag ? ' moving' : ''}`}
      style={gridStyle}
      onPointerDown={onGripDown}
    >
      {splitter('mw', 'sv1')}
      {splitter('iw', 'sv2')}
      {splitter('th', 'sh')}
      {!layout.cl && splitter('mw', 'sv1b', 'l')}
      {!layout.cr && splitter('iw', 'sv2b', 'r')}
      {layout.cl && tlEdge('l')}
      {layout.cr && tlEdge('r')}
      {panelDrag &&
        PANEL_IDS.map((id) => (
          <div key={id} className={`panel-drop${panelDrag.from === id ? ' src' : ''}${panelDrag.over === id && panelDrag.from !== id ? ' over' : ''}`} data-drop={id} style={{ gridArea: `var(--g-${id})` }}>
            {panelDrag.over === id && panelDrag.from !== id && <span>Поменять местами</span>}
          </div>
        ))}
      {panelDrag && (
        <div className="drag-chip" style={{ left: panelDrag.x + 12, top: panelDrag.y + 12 }}>
          {PANEL_NAMES[panelDrag.from]}
        </div>
      )}

      <MediaPanel
        media={project.media}
        thumbs={thumbs}
        missing={missing}
        previewing={previewing}
        usedIds={usedIds}
        onImport={() => void importFiles()}
        onDownload={() => setDlOpen(true)}
        onPhone={p.onOpenPhone}
        downloads={downloads.filter((t) => t.projectKey === project.id)}
        dlThumbs={dlThumbs}
        onDlCancel={(id) => void window.api.dlCancel(id)}
        onRemove={onRemoveMedia}
        onRelink={(id) => void relinkFile(id)}
        tab={leftTab}
        onTab={setLeftTab}
        onView={viewFile}
        viewingPath={viewing?.path ?? null}
        banners={banners}
        bannerThumbs={bannerThumbs}
        onBannerAdd={addBanners}
        onBannerRemove={(id) => void window.api.removeBanner(id).then(applyBanners, (e: unknown) => p.onError(clean(e)))}
        onBannerRename={(id, name) => void window.api.renameBanner(id, name).then(applyBanners, (e: unknown) => p.onError(clean(e)))}
        onShape={addShapeHere}
        onTransition={(t) => applyTransition(t)}
        onEffect={(t) => applyEffect(t)}
        onText={addTextHere}
      />

      <section className="ed-center">
        <div className="pl-grip" title="Тяни на другую панель, чтобы поменять местами">
          Плеер
        </div>
        <div style={{ display: viewing ? 'none' : 'contents' }}>
        <Player
          project={(inPreview && previewPlay) || playProject}
          time={time}
          playing={playing}
          previews={previews}
          missing={missing}
          fontTick={fontTick}
          layers={(inPreview && previewLayers) || layers}
          masterVolume={master.level}
          editWord={inPreview ? null : editWord}
          onWordClick={inPreview ? () => {} : onWordClick}
          onEditCommit={commitEdit}
          onEditCancel={() => setEditWord(null)}
          clipView={(inPreview && previewView) || clipPlayer}
          safeZone={SAFE_ZONE_UI && safeZone}
          onBuffering={(b) => {
            bufferingRef.current = b
          }}
          frameItemId={inPreview ? null : frameItemId}
          plateItemId={inPreview ? null : plateItemId}
          shapeItemId={inPreview ? null : shapeItemId}
          onShapeMove={onShapeMove}
          onShapeEdit={onShapeEdit}
          onPlateMove={onPlateMove}
          onFrameDrag={onFrameDrag}
          clipTools={
            openedClip
              ? { mode: clipPlayerMode, onMode: setClipPlayerMode, onFit: () => framePreset('fit'), onFill: () => framePreset('fill'), bg: (openedClip.look?.bgBlur ?? 0) > 0, onBg: () => commitMain(patchLook(mainRef.current, openedClip.id, { bgBlur: (openedClip.look?.bgBlur ?? 0) > 0 ? 0 : 60 })) }
              : null
          }
        />
        <Transport
          time={time}
          duration={duration}
          playing={playing}
          onTogglePlay={togglePlay}
          onSeek={seek}
          onStep={stepBy}
          onScrubStart={scrubStart}
          onScrubEnd={scrubEnd}
          level={master.level}
          volume={master.volume}
          muted={master.muted}
          onVolume={master.setVolume}
          onToggleMute={master.toggleMute}
          safeZone={SAFE_ZONE_UI && portrait ? { on: safeZone, toggle: toggleSafeZone } : undefined}
          info={`${project.canvas ? `${project.canvas.w}×${project.canvas.h}` : 'кадр — по первому видео'} · ${project.fps} fps`}
        />
        </div>
        {viewing && <FileView key={viewing.path} file={viewing} master={master} onClose={() => setViewing(null)} handle={viewCtl} />}
      </section>

      {(subsSel || subsSelected) && tlWords.length > 0 ? (
        <SubsPanel
          words={tlWords}
          onRelink={looseSubs.length > 0 ? () => relinkRef.current(looseSubs) : undefined}
          time={time}
          style={style}
          selected={wordSel}
          tab={subsTab}
          onTab={setSubsTab}
          onPick={(i) => {
            setWordSel(i)
            const w = tlWords[i]
            if (w) seek(w.start)
          }}
          onText={editText}
          onTime={editTime}
          onMerge={mergeWord}
          onDelete={deleteWord}
          onPlay={playWord}
          onStyle={patchStyle}
          portrait={portrait}
          onStyleReset={() => commit({ ...projectRef.current, style: null }, 'style')}
        />
      ) : (
        <RightTabCtx.Provider value={{ tab: rightTab, set: setRightTab, clips: project.clips.length }}>
          {rightTab === 'clips' ? (
            <ClipsPanel project={mainProject} selectedClip={openClip?.id ?? selectedClip} onPick={pickClip} onOpen={enterClip} onProps={() => setRightTab('insp')} onCommit={commitMain} updateMain={updateMain} />
          ) : (
            <Inspector project={project} selected={selected} time={inspTime} getTime={getTime} onFace={setFaceItemId} onCommit={commit} onSeek={seek} onMarkerPop={setMarkerPopId} onMessage={(m) => p.onError(m)} clip={chosenClip} clipPace={clipPace} updateMain={updateMain} onClipPreview={setClipPreviewOn} clipEdit={openedClip ? { project: mainProject, clip: openedClip, onCommit: commitMain } : null} onFocusClip={enterClip} onClipGone={() => setSelectedClip(null)} join={joinInfo} onJoinType={(t) => applyTransition(t)} onJoinDuration={joinDuration} onJoinRemove={removeTransition} onAutoLevel={(id, st) => void autoLevel(id, st)} onDuck={(id, l, sm) => void duckMusic(id, l, sm)} audioBusy={audioBusy || asrBusy} />
          )}
        </RightTabCtx.Provider>
      )}

      <section className="ed-timeline">
        {openedClip && openClip && (
          <div className="tl-crumb">
            <button className="btn small" onClick={leaveClip} title="Вернуться к проекту (Esc)">
              ← К проекту
            </button>
            <span>
              {mediaOf(mainProject, openedClip.mediaId)?.name ?? 'Источник'} <span className="sep">›</span> <b>{openedClip.title || 'Клип'}</b>
            </span>
            <span className="mono dim">
              {fmtTime(duration)} · {clipCanvas(openedClip).w}×{clipCanvas(openedClip).h}
            </span>
          </div>
        )}
        <div className="tl-tools">
          <button className="btn icon ghost" onClick={undo} disabled={hist.past.length === 0} title="Отменить (Ctrl+Z)" aria-label="Отменить">
            <Icon d={I.undo} />
          </button>
          <button className="btn icon ghost" onClick={redo} disabled={hist.future.length === 0} title="Повторить (Ctrl+Shift+Z)" aria-label="Повторить">
            <Icon d={I.redo} />
          </button>
          <span className="tl-sep" />
          <button className="btn ghost" onClick={split} disabled={project.items.length === 0} title="Разрезать по курсору (S)">
            <Icon d={I.split} /><span className="tl-lbl">Разрезать</span>
          </button>
          <button className="btn ghost" onClick={joinSel} disabled={!joinOk && !joinBlocked} title={joinOk ? 'Соединить выделенные куски в один (Ctrl+J)' : joinBlocked ? (joinWhy as string) : 'Выдели два соседних куска одного файла (Ctrl или Shift + щелчок)'}>
            <Icon d={I.join} /><span className="tl-lbl">Соединить</span>
          </button>
          <button className="btn ghost" onClick={() => freezeHere()} disabled={project.items.length === 0} title="Разрезать по курсору и вставить стоп-кадр на 3 с (Shift+S)">
            <Icon d={I.freeze} /><span className="tl-lbl">Стоп-кадр</span>
          </button>
          <button className="btn ghost" onClick={() => addTextHere()} title="Поставить надпись на курсор на 3 с">
            <Icon d={I.text} /><span className="tl-lbl">Текст</span>
          </button>
          <button className={`btn icon ghost${flipState.h ? ' on' : ''}`} onClick={() => flipSel('h')} disabled={!flipState.can} aria-pressed={flipState.h} title="Отзеркалить по горизонтали" aria-label="Отзеркалить по горизонтали">
            <Icon d={I.flipH} />
          </button>
          <button className={`btn icon ghost${flipState.v ? ' on' : ''}`} onClick={() => flipSel('v')} disabled={!flipState.can} aria-pressed={flipState.v} title="Отзеркалить по вертикали" aria-label="Отзеркалить по вертикали">
            <Icon d={I.flipV} />
          </button>
          <button className="btn ghost" onClick={() => del(false)} disabled={selected.length === 0} title="Удалить (Delete). Shift+Delete — со сдвигом">
            <Icon d={I.del} /><span className="tl-lbl">Удалить</span>
          </button>
          <span className="tl-sep" />
          <button className="btn ghost" onClick={() => addTrack('video')} title="Добавить видеодорожку (самый верхний слой)">
            <Icon d={I.plus} /> Видео
          </button>
          <button className="btn ghost" onClick={() => addTrack('audio')} title="Добавить звуковую дорожку">
            <Icon d={I.plus} /> Звук
          </button>
          <span className="tl-sep" />
          <button
            className="btn"
            onClick={() => (asrBusy ? cancelWork() : void subtitles())}
            disabled={clipsBusy || (!asrBusy && project.items.length === 0)}
            title="Распознать речь в субтитры"
          >
            {asrBusy ? 'Отменить' : 'Субтитры'}
          </button>
          <button className="btn" onClick={() => void openPauses()} disabled={project.items.length === 0 || asrBusy || clipsBusy} title="Вырезать паузы и «эээ»">
            Паузы
          </button>
          <button className="btn" onClick={openClips} disabled={project.items.length === 0 || clipsBusy || !!openClip} title={openClip ? 'Сначала вернись к проекту' : 'ИИ найдёт клипы'}>
            Нарезка
          </button>
          <button className="btn ghost" onClick={addClipHere} disabled={project.items.length === 0 || !!openClip} title={openClip ? 'Сначала вернись к проекту' : 'Поставить рамку клипа на 30 с от курсора'}>
            <Icon d={I.plus} /> Клип
          </button>
          <span className="spacer" />
          <button className={`btn ghost${magnet ? ' on' : ''}`} onClick={toggleMagnet} aria-pressed={magnet} title="Магнит: привязка при перетаскивании (Alt — наоборот)">
            Магнит
          </button>
          <button className="btn icon ghost" onClick={() => setZoomTick((z) => ({ n: z.n + 1, factor: 1 / 1.5 }))} title="Отдалить (Ctrl+−)" aria-label="Отдалить">
            <Icon d={I.minus} />
          </button>
          <button className="btn icon ghost" onClick={() => setFitTick((n) => n + 1)} title="Показать весь таймлайн" aria-label="Показать всё">
            <Icon d={I.fit} />
          </button>
          <button className="btn icon ghost" onClick={() => setZoomTick((z) => ({ n: z.n + 1, factor: 1.5 }))} title="Приблизить (Ctrl+=)" aria-label="Приблизить">
            <Icon d={I.plus} />
          </button>
        </div>
        <Tracks
          project={project}
          time={time}
          playing={playing}
          selected={selected}
          selectedTracks={selectedTracks}
          peaks={peaks}
          words={tlWords}
          selectedWord={selectedWordRef}
          onSeek={seek}
          onSelect={selectItems}
          onSelectTrack={(id) => setSelectedTracks(id ? [id] : [])}
          onToggleTrack={(id) => setSelectedTracks((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))}
          onCommit={commit}
          onDropMedia={onDropMedia}
          previewDrop={previewDrop}
          onDropBanner={onDropBanner}
          onDropShape={onDropShape}
          onWordPick={onWordPick}
          markerPopId={markerPopId}
          onMarkerPop={setMarkerPopId}
          clips={clipsShown}
          selectedClip={selectedClip}
          onSelectClip={onSelectClip}
          onClipOpen={enterClip}
          onClipExport={(id) => {
            setExportClipId(id)
            setExportOpen(true)
          }}
          onMessage={(m) => p.onError(m)}
          magnet={magnet}
          selectedJoin={selectedJoin}
          onSelectJoin={selectJoin}
          onDropTransition={(id, t) => applyTransition(t, id)}
          onDropEffect={(id, t) => applyEffect(t, id)}
          canPaste={clipCount > 0}
          onCopy={copySel}
          onCut={cutSel}
          onPaste={pasteHere}
          onDuplicate={duplicateSel}
          onFreeze={(id) => freezeHere(id)}
          onJoin={joinSel}
          joinOk={joinOk}
          fitTick={fitTick}
          zoomTick={zoomTick}
        />
      </section>

      {pauseIds && (
        <PausesDialog
          project={project}
          targets={project.items.filter((i) => pauseIds.includes(i.id))}
          onSeek={seek}
          onApply={applyPauses}
          onClose={() => setPauseIds(null)}
        />
      )}
      {clipsOpen && clipsSrc && (
        <ClipsDialog
          project={project}
          source={clipsSrc}
          hasClips={project.clips.some((c) => c.mediaId === clipsSrc.mediaId)}
          busy={clipsBusy}
          progress={progress}
          error={clipsError}
          onRun={(o) => void runClips(o)}
          onCancel={cancelWork}
          onClose={() => setClipsOpen(false)}
          onOpenSettings={() => p.onOpenSettings('ai')}
          settingsOpen={p.blocked}
        />
      )}
      {faceItemId && project.items.some((i) => i.id === faceItemId) && (
        <FaceDialog
          project={project}
          item={project.items.find((i) => i.id === faceItemId) as Project['items'][number]}
          time={time}
          onClose={() => setFaceItemId(null)}
          onApply={(track) => {
            const r = applyFaceTrack(projectRef.current, faceItemId, track, projectRef.current.canvas)
            commit(r.p)
            return { keyed: r.keyed }
          }}
        />
      )}
      {dlOpen && (
        <DownloadDialog
          projectKey={project.id}
          onClose={() => setDlOpen(false)}
          onStarted={(id, thumb) => {
            if (thumb) setDlThumbs((m) => ({ ...m, [id]: thumb }))
            setLeftTab('media')
          }}
        />
      )}
      {freezeAsk && (
        <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && setFreezeAsk(null)}>
          <div
            className="modal"
            role="dialog"
            aria-label="Стоп-кадр рядом с разрезом"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                setFreezeAsk(null)
              }
            }}
          >
            <div className="pane-head">
              <span>Стоп-кадр рядом с разрезом</span>
              <button className="btn icon small" onClick={() => setFreezeAsk(null)} aria-label="Закрыть">
                ×
              </button>
            </div>
            <div className="modal-body">
              <p>
                Курсор в {freezeAsk.near.dist.toFixed(2).replace('.', ',')} с от {freezeAsk.near.side === 'end' ? 'конца' : 'начала'} куска, за этим краем{' '}
                {freezeAsk.near.hole > 0.005 ? `дырка ${freezeAsk.near.hole.toFixed(2).replace('.', ',')} с` : 'стык с другим куском'}. Куда вставить стоп-кадр?
              </p>
              <p className="hint">Новый разрез: режем ровно по курсору, у края останется обрезок в {freezeAsk.near.dist.toFixed(2).replace('.', ',')} с. Существующий: стоп-кадр встанет на край куска без нового разреза.</p>
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setFreezeAsk(null)}>
                Отмена
              </button>
              <button
                className="btn"
                onClick={() => {
                  const a = freezeAsk
                  setFreezeAsk(null)
                  doFreeze(a.itemId, a.t, 'edge')
                }}
              >
                В существующий разрез
              </button>
              <button
                className="btn primary"
                autoFocus
                onClick={() => {
                  const a = freezeAsk
                  setFreezeAsk(null)
                  doFreeze(a.itemId, a.t, 'new')
                }}
              >
                Новый разрез по курсору
              </button>
            </div>
          </div>
        </div>
      )}
      {exportOpen && <ExportDialog project={mainProject} progress={progress} onlyClip={exportClipId ?? undefined} onClose={() => setExportOpen(false)} onBusy={setExporting} onPublish={() => (setExportOpen(false), p.onOpenPublish())} />}
    </main>
  )
}

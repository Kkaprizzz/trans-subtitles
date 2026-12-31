/** Готовые стили субтитров и безопасная зона вертикального кадра. Пресет меняет вид, но не положение и не ширину блока. */
import { DEFAULT_STYLE, type SubtitleStyle } from './timeline.ts'

/** Поля, которые пресет не трогает: положение и ширина блока выставляются под ролик отдельно. */
const KEEP: Array<keyof SubtitleStyle> = ['posY', 'blockWidth', 'customFontPath', 'customFontName']

export interface StylePreset {
  id: string
  label: string
  style: Partial<SubtitleStyle>
}

const base = (x: Partial<SubtitleStyle>): Partial<SubtitleStyle> => ({
  ...DEFAULT_STYLE,
  stroke: 0,
  shadowOn: false,
  plateOn: false,
  ...x
})

export const PRESETS: StylePreset[] = [
  {
    id: 'cartoon',
    label: 'Мульт',
    style: base({ mode: 'highlight', maxWords: 3, pauseBreak: 0.35, punctBreak: true, maxChars: 15, hold: 0.5, maxLines: 1, font: 'russo', weight: 400, size: 104, uppercase: true, keepMarks: true, color: '#FFFFFF', accent: '#FFD23D', strokeColor: '#0B0A12', stroke: 21, enter: 'punch', enterDur: 0.12, enterScale: 0.92, pop: 1, holdActive: true })
  },
  { id: 'yellow', label: 'Жёлтый', style: { ...DEFAULT_STYLE } },
  {
    id: 'plate',
    label: 'Подложка',
    style: base({ mode: 'highlight', maxWords: 4, font: 'commissioner', weight: 700, size: 72, accent: '#FFD24A', plateOn: true, plateColor: '#000000', plateOpacity: 0.62, platePad: 22, plateRadius: 14, enter: 'fade', enterDur: 0.18, pop: 1.06 })
  },
  {
    id: 'caps',
    label: 'Капс',
    style: base({ mode: 'word', font: 'montserrat', weight: 900, size: 120, uppercase: true, accent: '#FFFFFF', stroke: 24, shadowOn: true, shadowX: 0, shadowY: 8, shadowBlur: 0, enterScale: 0.7, enterDur: 0.12, pop: 1.2 })
  },
  {
    id: 'minimal',
    label: 'Минимал',
    style: base({ mode: 'highlight', maxWords: 5, font: 'plex', weight: 500, size: 64, color: '#B8B8B8', accent: '#FFFFFF', shadowOn: true, shadowY: 4, shadowBlur: 16, enter: 'fade', enterDur: 0.2, pop: 1 })
  },
  {
    id: 'book',
    label: 'Книжный',
    style: base({ mode: 'highlight', maxWords: 4, font: 'spectral', weight: 700, size: 76, color: '#FFF6E6', accent: '#F2C46D', shadowOn: true, shadowY: 4, shadowBlur: 14, enter: 'fade', enterDur: 0.2, pop: 1.04 })
  },
  {
    id: 'karaoke',
    label: 'Караоке',
    style: base({ mode: 'highlight', maxWords: 5, font: 'montserrat', weight: 800, size: 80, accent: '#3DDC97', stroke: 14, pop: 1.18 })
  }
]

/**
 * Стиль, который записывается в новый проект: «Мульт», центр строки на 72 % высоты, как в вертикальных клипах.
 * DEFAULT_STYLE остаётся «Жёлтым»: на нём держатся прежние проекты, где стиль не записан, и «Сбросить стиль».
 */
export function newProjectStyle(): SubtitleStyle {
  return { ...DEFAULT_STYLE, ...PRESETS.find((p) => p.id === 'cartoon')!.style, posY: 72 }
}

/** Пресет как правка стиля: без положения и ширины блока. */
export function presetPatch(style: Partial<SubtitleStyle>): Partial<SubtitleStyle> {
  const out: Partial<SubtitleStyle> = { ...style }
  for (const k of KEEP) delete out[k]
  return out
}

/** Пресет совпадает с текущим стилем по всем своим полям. */
export function matchesPreset(current: SubtitleStyle, style: Partial<SubtitleStyle>): boolean {
  const patch = presetPatch(style) as Record<string, unknown>
  return Object.keys(patch).every((k) => (current as unknown as Record<string, unknown>)[k] === patch[k])
}

/** Показывать безопасную зону в интерфейсе (кнопка «Зона», рамка, подсказка у «По вертикали»). Выключено: без доработки толку нет, код оставлен. */
export const SAFE_ZONE_UI = false

/** Безопасная зона вертикального кадра (TikTok, Shorts, Reels), % кадра: отступы от краёв. */
export const SAFE_ZONE = { top: 12, bottom: 22, left: 5, right: 14 }

/** Центр блока выше или ниже зоны (с запасом на половину строки). */
export function safeWarning(posY: number): string | null {
  if (posY > 100 - SAFE_ZONE.bottom - 4) return 'Ниже безопасной зоны'
  if (posY < SAFE_ZONE.top + 4) return 'Выше безопасной зоны'
  return null
}

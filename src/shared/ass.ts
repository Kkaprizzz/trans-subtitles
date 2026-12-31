/**
 * Субтитры в формате ASS для libass (ffmpeg в экспорте и JASSUB в предпросмотре — один и тот же движок).
 *
 * Как получается тот же вид, что у прежней подписи на CSS:
 * - раскладку (переносы строк, подгонку размера, место каждого слова и буквы) меряет браузер тем же кодом caption.ts —
 *   сюда приходят готовые прямоугольники (PhraseLayout); libass рисует каждое слово отдельно в своей точке;
 * - состояние подписи на каждый кадр считает тот же captionAt (появление, «поп», печатная машинка): одинаковые подряд кадры
 *   склеиваются в одно событие, анимированные идут покадрово — тайминг и плавность те же, что были;
 * - размер шрифта и положение по вертикали пересчитываются из метрик файла: libass меряет кегль по winAscent+winDescent,
 *   браузер ставит строку по hhea (или typo);
 * - обводка CSS рисуется по центру контура, заливка поверх — снаружи видна половина толщины; в libass \bord — только наружу.
 */
import { captionAt, enterView, frameKey, type CaptionState, type Phrase, type SubtitleStyle } from './timeline.ts'
import { fontById, nearestWeight } from './fonts.ts'
import type { Word } from './types.ts'

/** Прямоугольник в пикселях кадра: центр и размер. */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface WordBox extends Box {
  /** индекс слова во всём списке */
  idx: number
  /** текст так, как он на экране (с заглавными, без отрезанной пунктуации) */
  text: string
  /** печатная машинка: буквы по отдельности */
  letters?: Array<Box & { text: string }>
}

/** Раскладка фразы в покое (появилась полностью, без «попа»). */
export interface PhraseLayout {
  /** кегль блока, px кадра (после подгонки под число строк) */
  fontPx: number
  /** центр блока (вокруг него масштабируется появление) */
  cx: number
  cy: number
  /** плашка: левый верхний угол, размер и скругление, px; null — плашки нет */
  plate: { x: number; y: number; w: number; h: number; r: number } | null
  words: WordBox[]
}

/** Метрики файла шрифта в единицах upm. ascender/descender — как ставит строку браузер (hhea или typo). */
export interface FontMetrics {
  upm: number
  winAscent: number
  winDescent: number
  ascender: number
  descender: number
}

export interface AssFont {
  /** имя семейства, как его знает libass */
  family: string
  weight: number
  metrics: FontMetrics
  /** чем рисовать знаки, которых в шрифте нет: иначе libass берёт системный шрифт, а в плеере знак пропадает */
  fallback?: { family: string; weight: number; metrics: FontMetrics; missing: RegExp }
}

/** resources/fonts/metrics.json: id шрифта → семейство и метрики по насыщенностям. */
export type MetricsFile = Record<string, { family: string; weights: Record<string, FontMetrics> }>

/** Встроенный шрифт стиля для libass: одинаково в экспорте и в плеере. */
export function assFontOf(file: MetricsFile, style: Pick<SubtitleStyle, 'font' | 'weight'>): AssFont {
  const pick = (id: string, want: number): { family: string; weight: number; metrics: FontMetrics } => {
    const def = fontById(id)
    const entry = file[def.id] ?? file['montserrat']
    const weight = nearestWeight(def, want)
    return { family: entry.family, weight, metrics: entry.weights[String(weight)] ?? Object.values(entry.weights)[0] }
  }
  const fb = fontById(style.font).fallback
  const font = pick(style.font, style.weight)
  return fb ? { ...font, fallback: { ...pick(fb.font, fb.weight), missing: fb.missing } } : font
}

export interface AssInput {
  words: Word[]
  phrases: Phrase[]
  layouts: PhraseLayout[]
  style: SubtitleStyle
  W: number
  H: number
  fps: number
  /** длина слоя, с (события — до этого момента) */
  duration: number
  /** с какого момента собирать события, с (плеер берёт окно вокруг текущего времени; экспорт — с начала) */
  from?: number
  font: AssFont
}

const n2 = (v: number): string => (Math.round(v * 100) / 100).toString()

/** «&HBBGGRR&» — порядок цветов в ASS обратный. */
export function assColor(hex: string): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex)
  const v = m ? m[1] : 'FFFFFF'
  return `&H${v.slice(4, 6)}${v.slice(2, 4)}${v.slice(0, 2)}&`.toUpperCase()
}

/** Прозрачность ASS: 0 — непрозрачно, FF — невидимо. opacity 0..1. */
export function assAlpha(opacity: number): string {
  const a = Math.round(255 * (1 - Math.min(1, Math.max(0, opacity))))
  return `&H${a.toString(16).padStart(2, '0').toUpperCase()}&`
}

/** Время ASS «Ч:ММ:СС.сс» (сотые доли секунды). */
export function assTime(t: number): string {
  const cs = Math.max(0, Math.round(t * 100))
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`
}

/** Текст события: фигурные скобки и обратная косая в ASS служебные — заменяем похожими символами. */
export function assText(s: string): string {
  return s.replace(/\\/g, '∖').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\n/g, ' ')
}

/** Прямоугольник со скруглёнными углами как рисунок ASS (\p1), начало координат — левый верхний угол. */
export function roundedRectPath(w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  if (rr < 0.5) return `m 0 0 l ${n2(w)} 0 ${n2(w)} ${n2(h)} 0 ${n2(h)}`
  const k = rr * 0.5523 // кривая Безье ≈ четверть окружности
  const p = (...v: number[]): string => v.map(n2).join(' ')
  return [
    `m ${p(rr, 0)}`,
    `l ${p(w - rr, 0)}`,
    `b ${p(w - rr + k, 0, w, rr - k, w, rr)}`,
    `l ${p(w, h - rr)}`,
    `b ${p(w, h - rr + k, w - rr + k, h, w - rr, h)}`,
    `l ${p(rr, h)}`,
    `b ${p(rr - k, h, 0, h - rr + k, 0, h - rr)}`,
    `l ${p(0, rr)}`,
    `b ${p(0, rr - k, rr - k, 0, rr, 0)}`
  ].join(' ')
}

/** Перевод кегля CSS в \fs libass и сдвиг центра строки (libass центрирует по win-метрикам, браузер — по hhea/typo). */
export function fontFit(m: FontMetrics, cssPx: number): { fs: number; dy: number } {
  const fs = (cssPx * (m.winAscent + m.winDescent)) / m.upm
  // центр блока строки относительно базовой линии: у браузера (A + D)/2, у libass (winA − winD)/2 (D отрицательный)
  const dy = (((m.ascender + m.descender) - (m.winAscent - m.winDescent)) / 2) * (cssPx / m.upm)
  return { fs, dy }
}

/**
 * Текст слова, где недостающие знаки рисует запасной шрифт, и сдвиг центра строки. Высота строки у libass — по самому
 * высокому шрифту, а браузер ставит базовую линию по основному, поэтому сдвиг считается по общей высоте. null — все знаки на месте.
 */
export function withFallback(font: AssFont, text: string, cssPx: number): { text: string; dy: number } | null {
  const fb = font.fallback
  if (!fb || !fb.missing.test(text)) return null
  const tag = (f: { family: string; weight: number; metrics: FontMetrics }): string => `{\\fn${f.family}\\b${f.weight}\\fs${n2(fontFit(f.metrics, cssPx).fs)}}`
  let out = ''
  let sub = false
  for (const ch of text) {
    if (fb.missing.test(ch) !== sub) {
      sub = !sub
      out += tag(sub ? fb : font)
    }
    out += assText(ch)
  }
  const m = font.metrics
  const own = [...text].some((ch) => !fb.missing.test(ch))
  const k = m.upm / fb.metrics.upm
  const winAscent = Math.max(own ? m.winAscent : 0, fb.metrics.winAscent * k)
  const winDescent = Math.max(own ? m.winDescent : 0, fb.metrics.winDescent * k)
  return { text: out, dy: fontFit({ ...m, winAscent, winDescent }, cssPx).dy }
}

/** Что рисуется в этом состоянии: каждое слово (или буква) со своим положением, масштабом и цветом. */
interface Glyph {
  text: string
  x: number
  y: number
  scale: number
  color: string
}

function glyphsOf(st: CaptionState, ph: Phrase, L: PhraseLayout, style: SubtitleStyle): { glyphs: Glyph[]; blockScale: number; rise: number; opacity: number } {
  const { scale: blockScale, rise: riseEm, opacity } = enterView(style, st.enter)
  const rise = riseEm * L.fontPx
  const at = (x: number, y: number): { x: number; y: number } => ({ x: L.cx + blockScale * (x - L.cx), y: L.cy + blockScale * (y - L.cy) + rise })
  const glyphs: Glyph[] = []
  let letter = 0
  for (const wb of L.words) {
    const active = style.mode === 'highlight' && wb.idx === st.active
    const color = style.mode === 'word' ? style.accent : active ? style.accent : style.color
    const scale = blockScale * (active ? 1 + (style.pop - 1) * st.pop : 1)
    if (style.mode === 'typewriter' && wb.letters) {
      for (const l of wb.letters) {
        if (letter++ < st.typed) glyphs.push({ text: l.text, ...at(l.x, l.y), scale, color })
      }
      continue
    }
    if (wb.idx < ph.first || wb.idx > ph.last) continue
    glyphs.push({ text: wb.text, ...at(wb.x, wb.y), scale, color })
  }
  return { glyphs, blockScale, rise, opacity }
}

/** Рамки слов, видимых в момент t (px кадра, с учётом появления и «попа»): по ним в плеере щёлкают для правки. */
export function wordBoxesAt(o: Pick<AssInput, 'words' | 'phrases' | 'layouts' | 'style'>, t: number): Array<Box & { idx: number }> {
  const st = captionAt(o.words, o.phrases, o.style, t)
  if (!st) return []
  const ph = o.phrases[st.phrase]
  const L = o.layouts[st.phrase]
  if (!ph || !L) return []
  const { scale: s, rise: riseEm } = enterView(o.style, st.enter)
  const rise = riseEm * L.fontPx
  return L.words.map((wb) => {
    const k = s * (o.style.mode === 'highlight' && wb.idx === st.active ? 1 + (o.style.pop - 1) * st.pop : 1)
    return { idx: wb.idx, x: L.cx + s * (wb.x - L.cx), y: L.cy + s * (wb.y - L.cy) + rise, w: wb.w * k, h: wb.h * k }
  })
}

/** Готовый ASS-файл слоя субтитров. */
export function buildAss(o: AssInput): string {
  const { style, W, H, fps, font } = o
  const unit = Math.min(W, H) / 1080 // стиль задан в пикселях при меньшей стороне 1080
  const head = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: S,${font.family},48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ]
  const lines: string[] = []
  const total = Math.max(1, Math.ceil(o.duration * fps))
  // кадры с одинаковым состоянием подписи — одно событие; граница событий — посередине между кадрами
  const first = Math.min(total - 1, Math.max(0, Math.floor((o.from ?? 0) * fps)))
  let f0 = first
  let key0 = frameKey(captionAt(o.words, o.phrases, style, first / fps))
  const emit = (fa: number, fb: number): void => {
    const st = captionAt(o.words, o.phrases, style, fa / fps)
    if (!st) return
    const ph = o.phrases[st.phrase]
    const L = o.layouts[st.phrase]
    if (!ph || !L) return
    const t0 = assTime(Math.max(0, (fa - 0.5) / fps))
    const t1 = assTime((fb - 0.5) / fps)
    if (t0 === t1) return
    const { glyphs, blockScale, rise, opacity } = glyphsOf(st, ph, L, style)
    const ev = (layer: number, text: string): void => {
      lines.push(`Dialogue: ${layer},${t0},${t1},S,,0,0,0,,${text}`)
    }
    // плашка: скруглённый прямоугольник под текстом, масштабируется вместе с блоком
    if (style.plateOn && L.plate) {
      const p = L.plate
      const x = L.cx + blockScale * (p.x - L.cx)
      const y = L.cy + blockScale * (p.y - L.cy) + rise
      ev(0, `{\\an7\\pos(${n2(x)},${n2(y)})\\bord0\\shad0\\1c${assColor(style.plateColor)}\\1a${assAlpha(style.plateOpacity * opacity)}\\p1}${roundedRectPath(p.w * blockScale, p.h * blockScale, p.r * blockScale)}`)
    }
    const { fs, dy: baseDy } = fontFit(font.metrics, L.fontPx)
    const stroke = style.stroke * unit
    for (const g of glyphs) {
      const base = `\\an5\\fn${font.family}\\b${font.weight}\\fs${n2(fs)}\\fscx${n2(g.scale * 100)}\\fscy${n2(g.scale * 100)}`
      const mixed = withFallback(font, g.text, L.fontPx)
      const text = mixed?.text ?? assText(g.text)
      const y = g.y + (mixed?.dy ?? baseDy) * g.scale
      // тень браузер строит по заливке буквы, без обводки (при толстой обводке короткая тень прячется под ней)
      if (style.shadowOn) {
        const sx = style.shadowX * unit * g.scale
        const sy = style.shadowY * unit * g.scale
        const blur = (style.shadowBlur * unit * g.scale) / 2
        ev(
          1,
          `{${base}\\pos(${n2(g.x + sx)},${n2(y + sy)})\\bord0\\shad0\\blur${n2(blur)}\\1c${assColor(style.shadowColor)}\\3c${assColor(style.shadowColor)}\\1a${assAlpha(opacity)}\\3a${assAlpha(opacity)}}${text}`
        )
      }
      ev(
        2,
        `{${base}\\pos(${n2(g.x)},${n2(y)})\\bord${n2((stroke / 2) * g.scale)}\\shad0\\1c${assColor(g.color)}\\3c${assColor(style.strokeColor)}\\1a${assAlpha(opacity)}\\3a${assAlpha(stroke > 0 ? opacity : 0)}}${text}`
      )
    }
  }
  for (let f = first + 1; f <= total; f++) {
    const key = f < total ? frameKey(captionAt(o.words, o.phrases, style, f / fps)) : '<end>'
    if (key !== key0) {
      emit(f0, f)
      f0 = f
      key0 = key
    }
  }
  return [...head, ...lines].join('\n') + '\n'
}

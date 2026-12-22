/**
 * Слой субтитров в плеере: тот же ASS, что в экспорте, рисует тот же libass (JASSUB в воркере) — предпросмотр
 * совпадает с готовым роликом. Поверх холста — невидимые рамки слов этого кадра: по ним щёлкают для правки.
 */
import JASSUB from 'jassub'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { buildAss, wordBoxesAt, type AssFont, type FontMetrics, type PhraseLayout } from '../../../shared/ass'
import { fontById, fontFamilyOf, nearestWeight } from '../../../shared/fonts'
import type { SubLayer, TlWord } from '../../../shared/project'
import { buildPhrases, type SubtitleStyle } from '../../../shared/timeline'
import { createCaptionView, setupStage } from '../caption'
import { measureLayouts } from '../captionLayout'
import { fontUrl } from '../customFont'

/** То, что плееру нужно от слоя для окошка правки: где на экране слово. */
export interface WordLocator {
  wordRect(wordIdx: number): DOMRect | null
}

/** окно ASS вокруг текущего момента: 5 с назад, 60 вперёд; пересборка — когда до края осталось меньше 15 с */
const WINDOW_BACK = 5
const WINDOW_AHEAD = 60
const WINDOW_MARGIN = 15
const windowAt = (t: number): { t0: number; t1: number } => ({ t0: Math.max(0, t - WINDOW_BACK), t1: t + WINDOW_AHEAD })

type FontList = Awaited<ReturnType<typeof window.api.subsFonts>>
let fontList: Promise<FontList> | null = null
const subsFonts = (): Promise<FontList> => (fontList ??= window.api.subsFonts())

interface Props {
  layer: SubLayer
  style: SubtitleStyle
  time: number
  z: number
  fontTick: number
  /** кадр проекта, px (раскладка и ASS считаются в нём, как в экспорте) */
  W: number
  H: number
  fps: number
  register(trackId: string, loc: WordLocator | null): void
  onClick(w: TlWord): void
}

export default function AssLayer(p: Props): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const hitRef = useRef<HTMLDivElement>(null)
  const jassub = useRef<JASSUB | null>(null)
  const ready = useRef(false)
  const timeRef = useRef(p.time)
  timeRef.current = p.time
  const words = useMemo(() => p.layer.words.map((w) => ({ id: w.id, text: w.text, start: w.start, end: w.end, until: w.until })), [p.layer])
  const phrases = useMemo(() => buildPhrases(words, p.style), [words, p.style])
  const [layouts, setLayouts] = useState<Array<PhraseLayout | null>>([])
  // окно вокруг текущего момента: ASS и раскладка только для него (часовой подкаст целиком — десятки МБ событий)
  const [win, setWin] = useState<{ t0: number; t1: number }>(() => windowAt(p.time))
  useEffect(() => {
    if (p.time < win.t0 || p.time > win.t1 - WINDOW_MARGIN) setWin(windowAt(p.time))
  }, [p.time, win])
  const inWindow = useMemo(() => {
    const hold = p.style.hold
    return (pi: number): boolean => {
      const ph = phrases[pi]
      return !!ph && ph.end + hold >= win.t0 && ph.start <= win.t1
    }
  }, [phrases, win, p.style.hold])
  const [font, setFont] = useState<AssFont | null>(null)
  // кэш раскладки по фразам: правка одного слова не пересчитывает остальные
  const cache = useRef<{ key: string; map: Map<string, PhraseLayout> }>({ key: '', map: new Map() })

  // шрифт для libass: встроенный — из метрик, свой — имя и метрики из файла
  useEffect(() => {
    let off = false
    void (async () => {
      if (p.style.font === 'custom' && p.style.customFontPath) {
        const info = await window.api.subsFontInfo(p.style.customFontPath)
        if (!off && info) setFont({ family: info.family, weight: p.style.weight, metrics: info.metrics })
        return
      }
      const { metrics } = await subsFonts()
      const def = fontById(p.style.font)
      const entry = metrics[def.id] ?? metrics['montserrat']
      const weight = nearestWeight(def, p.style.weight)
      const m: FontMetrics = entry.weights[String(weight)] ?? Object.values(entry.weights)[0]
      if (!off) setFont({ family: entry.family, weight, metrics: m })
    })()
    return () => {
      off = true
    }
  }, [p.style.font, p.style.weight, p.style.customFontPath])

  // раскладка: та же подпись (caption.ts) на скрытой сцене размером с кадр проекта — как на странице экспорта
  useEffect(() => {
    let off = false
    const stage = document.createElement('div')
    stage.style.cssText = `position:fixed;left:-100000px;top:0;width:${p.W}px;height:${p.H}px;visibility:hidden;pointer-events:none`
    document.body.appendChild(stage)
    setupStage(stage)
    const view = createCaptionView(stage)
    void (async () => {
      const family = fontFamilyOf(p.style)
      // мерить можно только с загруженным шрифтом, иначе переносы посчитаются по запасному
      const near = new Set<string>()
      phrases.forEach((ph, pi) => {
        if (inWindow(pi)) for (let i = ph.first; i <= ph.last; i++) for (const ch of words[i].text) near.add(ch)
      })
      const sample = [...near].join('') + 'АаЯя'
      await document.fonts.load(`${p.style.weight} 40px ${family}`, p.style.uppercase ? sample + sample.toUpperCase() : sample).catch(() => [])
      if (off) return
      view.configure(words, phrases, p.style, family)
      const styleKey = `${JSON.stringify(p.style)}|${p.W}x${p.H}|${p.fontTick}`
      if (cache.current.key !== styleKey) cache.current = { key: styleKey, map: new Map() }
      const keyOf = (pi: number): string => {
        const ph = phrases[pi]
        return `${ph.first}|${words.slice(ph.first, ph.last + 1).map((w) => w.text).join(' ')}`
      }
      const map = cache.current.map
      const fresh = measureLayouts(stage, view, phrases, p.style, (pi) => inWindow(pi) && !map.has(keyOf(pi)))
      const next = phrases.map((_, pi) => {
        if (!inWindow(pi)) return null
        const k = keyOf(pi)
        const got = fresh[pi]
        if (got) map.set(k, got)
        return map.get(k) ?? null
      })
      if (!off) setLayouts(next)
    })()
    return () => {
      off = true
      stage.remove()
    }
  }, [words, phrases, p.style, p.W, p.H, p.fontTick, inWindow])

  const ass = useMemo(() => {
    if (!font || layouts.length !== phrases.length || phrases.some((_, pi) => inWindow(pi) && !layouts[pi])) return null
    return buildAss({ words, phrases, layouts: layouts as PhraseLayout[], style: p.style, W: p.W, H: p.H, fps: p.fps, from: win.t0, duration: win.t1, font })
  }, [font, layouts, words, phrases, p.style, p.W, p.H, p.fps, win, inWindow])

  const draw = (): void => {
    if (!jassub.current || !ready.current) return
    void jassub.current.manualRender({ expectedDisplayTime: performance.now(), width: p.W, height: p.H, mediaTime: timeRef.current })
  }

  // libass в воркере: создаётся один раз, дальше только меняется дорожка
  useEffect(() => {
    if (!ass || !canvasRef.current) return
    if (!jassub.current) {
      const canvas = canvasRef.current
      let off = false
      void subsFonts().then(({ files }) => {
        if (off) return
        const fonts = files.map((f) => fontUrl(f.path))
        if (p.style.font === 'custom' && p.style.customFontPath) fonts.push(fontUrl(p.style.customFontPath))
        const j = new JASSUB({ canvas, subContent: ass, fonts })
        jassub.current = j
        void j.ready.then(() => {
          ready.current = true
          draw()
        })
      })
      return () => {
        off = true
      }
    }
    void (async () => {
      await jassub.current?.ready
      if (p.style.font === 'custom' && p.style.customFontPath) await jassub.current?.renderer.addFonts([fontUrl(p.style.customFontPath)])
      await jassub.current?.renderer.setTrack(ass)
      draw()
    })()
  }, [ass]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => void jassub.current?.destroy(), [])
  useEffect(draw, [p.time]) // eslint-disable-line react-hooks/exhaustive-deps

  // рамки слов этого кадра для щелчка и для окошка правки
  const boxes = useMemo(
    () => (layouts.length === phrases.length ? wordBoxesAt({ words, phrases, layouts: layouts as PhraseLayout[], style: p.style }, p.time) : []),
    [layouts, words, phrases, p.style, p.time]
  )
  useLayoutEffect(() => {
    p.register(p.layer.trackId, {
      wordRect: (idx) => hitRef.current?.querySelector<HTMLElement>(`[data-word="${idx}"]`)?.getBoundingClientRect() ?? null
    })
    return () => p.register(p.layer.trackId, null)
  }, [p.layer.trackId]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="pl-captions" style={{ zIndex: p.z }}>
      <canvas ref={canvasRef} className="pl-ass" />
      <div ref={hitRef} className="pl-hits">
        {boxes.map((b) => (
          <span
            key={b.idx}
            data-word={b.idx}
            className="pl-hit"
            style={{ left: `${((b.x - b.w / 2) / p.W) * 100}%`, top: `${((b.y - b.h / 2) / p.H) * 100}%`, width: `${(b.w / p.W) * 100}%`, height: `${(b.h / p.H) * 100}%` }}
            onClick={() => {
              const w = p.layer.words[b.idx]
              if (w) p.onClick(w)
            }}
          />
        ))}
      </div>
    </div>
  )
}

/**
 * Проект из другой версии Бобины приводится к этой. В проекте записано, под какую версию он уже приведён (Project.app):
 * при первом открытии в новой версии один раз выполняются шаги, которых он ещё не видел.
 *
 * Меняешь формат проекта или смысл старого поля — добавь сюда шаг и тест на проекте старой версии.
 */
import { isNewer } from './download.ts'
import { sameLoop } from './loop.ts'
import { relinkSubs, sanitizeProject, subsLoose, subsOf, type Item, type Project } from './project.ts'

interface Step {
  /** версия, в которой шаг появился: проекты, приведённые к ней или новее, его пропускают */
  since: string
  label: string
  /** n — сколько мест исправлено */
  run(p: Project): { p: Project; n: number }
  /** что сказать человеку, если что-то исправлено */
  note(n: number): string
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 2e-3

/** Субтитры без связи, которые совпадают со своим звуком один в один. */
function matchingSound(p: Project, s: Item): Item | undefined {
  return p.items.find(
    // темп не сверяем: прежние версии теряли его у отвязанных субтитров при сохранении
    (x) => x.kind === 'media' && x.audio && x.mediaId === s.mediaId && near(x.start, s.start) && near(x.in, s.in) && near(x.out, s.out) && sameLoop(x.loop, s.loop) && subsOf(p, x.id).length === 0
  )
}

const STEPS: Step[] = [
  {
    since: '0.9.3',
    label: 'Проверяю связи субтитров со звуком',
    run(p0) {
      let p = p0
      let n = 0
      for (const s of p0.items) {
        if (!subsLoose(p, s)) continue
        // связь осталась на картинке без звука — переносим на звук под субтитрами; связи нет совсем — только при точном совпадении
        if (!s.link && !matchingSound(p, s)) continue
        const r = relinkSubs(p, [s.id], false)
        p = r.p
        n += r.done.length
      }
      return { p, n }
    },
    note: (n) => `Субтитры снова привязаны к звуку: ${n}`
  }
]

export interface Adapted {
  project: Project
  /** версия, из которой проект пришёл; null — не записана (до 0.9.3) */
  from: string | null
  /** что исправлено или не перенеслось; пусто — говорить не о чем */
  notes: string[]
}

export const appOf = (raw: unknown): string | null => {
  const v = raw && typeof raw === 'object' ? (raw as { app?: unknown }).app : null
  return typeof v === 'string' && v ? v : null
}

/** Шаг выполняется и для общего таймлайна, и для мини-таймлайнов клипов. */
function runStep(p0: Project, step: Step): { p: Project; n: number } {
  const main = step.run(p0)
  let n = main.n
  const clips = main.p.clips.map((c) => {
    if (!c.seq) return c
    const r = step.run({ ...main.p, clips: [], tracks: c.seq.tracks, items: c.seq.items, markers: c.seq.markers })
    n += r.n
    return r.n > 0 ? { ...c, seq: { tracks: r.p.tracks, items: r.p.items, markers: r.p.markers } } : c
  })
  return { p: { ...main.p, clips }, n }
}

/** Приводит проект к версии app. null — файл не читается как проект. onStep зовётся перед каждым шагом (доля 0..1). */
export async function adaptProject(raw: unknown, app: string, onStep?: (label: string, part: number) => void | Promise<void>): Promise<Adapted | null> {
  const from = appOf(raw)
  await onStep?.('Обновляю проект под новую версию', 0)
  let project = sanitizeProject(raw)
  if (!project) return null
  const notes: string[] = []
  const had = Array.isArray((raw as { items?: unknown }).items) ? (raw as { items: unknown[] }).items.length : 0
  // субтитров после переноса может стать больше, поэтому считаем пропажу до шагов
  const lost = had - project.items.length
  if (from && isNewer(from, app)) notes.push(`Проект сохранён в Бобине ${from}, она новее этой: часть правок может не показаться`)
  const steps = STEPS.filter((s) => !from || isNewer(s.since, from))
  for (const [k, s] of steps.entries()) {
    await onStep?.(s.label, (k + 1) / (steps.length + 1))
    const r = runStep(project, s)
    project = r.p
    if (r.n > 0) notes.push(s.note(r.n))
  }
  if (lost > 0) notes.push(`Не удалось перенести кусков: ${lost}. Прежний проект сохранён рядом`)
  return { project: { ...project, app }, from, notes }
}

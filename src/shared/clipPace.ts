/**
 * Скорость и зеркало клипа целиком. Меняется только мини-таймлайн клипа (Clip.seq; если его ещё нет — заводится, как при
 * открытии клипа), общий таймлайн не трогается. Скорость сжимает всю сцену сразу: куски, паузы между ними, ключи, анимации и метки, поэтому
 * звук, картинка и субтитры не расходятся. Баннеры из библиотеки — исключение: темп, длина и вид у них свои,
 * сдвигается только начало — на тот же момент видео.
 */
import { isAnimType, type Effect } from './effects.ts'
import { KEY_PROPS, noKeys } from './anim.ts'
import { clamp } from './num.ts'
import { openClipScene } from './cut.ts'
import { clampSpeed, type Result } from './mix.ts'
import { finish, fits, isLayer, itemEnd, itemTrackKind, MAX_SPEED, mediaOf, MIN_ITEM, MIN_PIECE, MIN_SPEED, placeFree, projectDuration, removeTrack, TOUCH, trackOf, type Clip, type ClipShift, type Item, type Project } from './project.ts'

/** Точнее миллисекунды: скорость клипа меняют туда-обратно, и округление не должно копиться. */
const r6 = (x: number): number => Math.round(x * 1e6) / 1e6
/** Куски одного баннера, стоящие не дальше этого друг от друга, — один разрезанный баннер. */
const NEAR = 0.02

/** Один файл или нет: на Windows путь может прийти с другими чертами и регистром. */
const pathKey = (path: string): string => {
  const s = path.normalize('NFC').replace(/\\/g, '/')
  return /^[a-z]:\/|^\/\//i.test(s) ? s.toLowerCase() : s
}

/** Файлы проекта, которые лежат в библиотеке баннеров (неважно, как их поставили на таймлайн). */
export function bannerMedia(p: Pick<Project, 'media'>, paths: string[]): Set<string> {
  const known = new Set(paths.map(pathKey))
  return new Set(p.media.filter((m) => known.has(pathKey(m.path))).map((m) => m.id))
}

export const clipSpeed = (c: Pick<Clip, 'speed'>): number => c.speed ?? 1

const sceneOf = (p: Project, c: Clip): Project | null => (c.seq ? { ...p, tracks: c.seq.tracks, items: c.seq.items, markers: c.seq.markers, clips: [] } : null)
const putClip = (p: Project, c: Clip): Project => ({ ...p, clips: p.clips.map((x) => (x.id === c.id ? c : x)) })

function scaleEffects(effects: Effect[], k: number): Effect[] {
  if (!effects.some((e) => isAnimType(e.type))) return effects
  return effects.map((e) => {
    if (!isAnimType(e.type)) return e
    const out: Effect = { ...e, values: { ...e.values } }
    if (Number.isFinite(out.values.dur)) out.values.dur = r6(out.values.dur / k)
    if (e.skip) out.skip = r6(e.skip / k)
    if (e.skipEnd) out.skipEnd = r6(e.skipEnd / k)
    return out
  })
}

/** Кусок в k раз быстрее вместе со всем, что в нём идёт по времени таймлайна. */
function scaleItem(it: Item, k: number): Item {
  const keys = noKeys()
  for (const q of KEY_PROPS) keys[q] = it.keys[q].map((x) => ({ ...x, t: r6(x.t / k) }))
  const out: Item = { ...it, start: r6(it.start / k), keys, effects: scaleEffects(it.effects, k), tin: it.tin ? { ...it.tin, dur: r6(it.tin.dur / k) } : it.tin }
  // у стоп-кадра, надписи и фигуры темпа нет: длина и есть длительность
  if (it.kind === 'freeze' || isLayer(it)) out.out = r6(it.in + Math.max(MIN_PIECE, (it.out - it.in) / k))
  else out.speed = r6(clamp(it.speed * k, MIN_SPEED, MAX_SPEED))
  return out
}

/** При замедлении щель или нахлёст в доли миллисекунды растут вместе со всем: куски, стоявшие впритык, ставим впритык снова. */
function closeSeams(before: Item[], after: Map<string, Item>): void {
  const rows = new Map<string, Item[]>()
  for (const i of before) rows.set(i.trackId, [...(rows.get(i.trackId) ?? []), i])
  for (const row of rows.values()) {
    row.sort((a, b) => a.start - b.start)
    for (let n = 1; n < row.length; n++) {
      if (Math.abs(row[n].start - itemEnd(row[n - 1])) > TOUCH) continue
      const a = after.get(row[n - 1].id) as Item
      const b = after.get(row[n].id) as Item
      if (Math.abs(b.start - itemEnd(a)) > 1e-3) after.set(b.id, { ...b, start: r6(itemEnd(a)) })
    }
  }
}

/** Баннер целиком: его куски, стоящие вплотную или друг под другом (разрезан, звук отделён), двигаются вместе. */
function bannerGroups(items: Item[]): Item[][] {
  const out: Array<{ mediaId: string; end: number; items: Item[] }> = []
  for (const it of [...items].sort((a, b) => a.start - b.start)) {
    const g = out.find((x) => x.mediaId === it.mediaId && it.start <= x.end + NEAR)
    if (g) {
      g.items.push(it)
      g.end = Math.max(g.end, itemEnd(it))
    } else out.push({ mediaId: it.mediaId, end: itemEnd(it), items: [it] })
  }
  return out.map((g) => g.items)
}

/** Откуда считать баннер: если прошлая смена скорости отодвинула его, а руками его с тех пор не трогали — от прежнего места. */
function homeOf(p: Project, group: Item[], shifts: ClipShift[]): Array<{ it: Item; start: number; out: number; track: string }> {
  const recs = group.map((it) => shifts.find((s) => s.id === it.id && s.track === it.trackId && Math.abs(s.at - it.start) < 2e-3 && Math.abs(s.out - it.out) < 2e-3))
  const whole = recs.every((r) => r)
  return group.map((it, n) => {
    const r = whole ? recs[n] : undefined
    if (!r) return { it, start: it.start, out: it.out, track: it.trackId }
    return { it, start: r.homeAt, out: r.homeOut, track: trackOf(p, r.homeTrack)?.kind === trackOf(p, it.trackId)?.kind ? r.homeTrack : it.trackId }
  })
}

function scaleScene(p: Project, k: number, banners: Set<string>, shifts: ClipShift[]): { p: Project; shifts: ClipShift[] } {
  const end = r6(projectDuration(p) / k)
  const byId = new Map(p.items.map((i) => [i.id, i]))
  const isBanner = (i: Item): boolean => !isLayer(i) && banners.has(i.mediaId)
  // субтитры, привязанные к баннеру, едут за ним сами (finish)
  const follows = (i: Item): boolean => i.kind === 'subs' && !!i.link && !!byId.get(i.link) && isBanner(byId.get(i.link) as Item)
  const rest = p.items.filter((i) => !isBanner(i) && !follows(i))
  const scaled = new Map(rest.map((i) => [i.id, scaleItem(i, k)]))
  if (k < 1) closeSeams(rest.filter((i) => !(i.kind === 'subs' && i.link)), scaled)
  let cur: Project = { ...p, items: rest.map((i) => scaled.get(i.id) as Item), markers: p.markers.map((m) => ({ ...m, t: r6(m.t / k) })) }

  const left = new Set<string>()
  /** дорожки, которых до смены скорости не было: завели под сдвинутый баннер (сейчас или в прошлый раз) */
  const fresh = new Set(shifts.filter((s) => s.fresh).map((s) => s.track))
  const next: ClipShift[] = []
  const groups = bannerGroups(p.items.filter((i) => isBanner(i) && !follows(i))).map((g) => homeOf(p, g, shifts))
  for (const g of groups) {
    const from = Math.min(...g.map((x) => x.start))
    const len = Math.max(...g.map((x) => x.start + (x.out - x.it.in) / x.it.speed)) - from
    // не помещается до конца клипа — раньше, чтобы доиграть вместе с ним
    const at = Math.max(0, Math.min(from / k, end - len))
    for (const track of new Set(g.map((x) => x.track))) {
      const row: Array<{ it: Item; home: number; homeOut: number }> = []
      for (const x of g.filter((q) => q.track === track)) {
        const start = r6(at + x.start - from)
        // баннер длиннее самого клипа обрезается по его концу
        const out = Math.min(x.out, r6(x.it.in + (end - start) * x.it.speed))
        if (out - x.it.in < x.out - x.it.in && (out - x.it.in) / x.it.speed < MIN_ITEM) continue
        row.push({ it: { ...x.it, start, out }, home: r6(from / k + x.start - from), homeOut: x.out })
      }
      if (row.length === 0) continue
      const a = Math.min(...row.map((x) => x.it.start))
      const b = Math.max(...row.map((x) => itemEnd(x.it)))
      const placed = fits(cur, track, a, b) ? { p: cur, id: track } : placeFree(cur, trackOf(p, track)?.kind ?? 'video', a, b, track)
      if (!trackOf(cur, placed.id)) fresh.add(placed.id)
      cur = { ...placed.p, items: [...placed.p.items, ...row.map((x) => ({ ...x.it, trackId: placed.id }))] }
      for (const x of row) {
        if (x.it.trackId !== placed.id) left.add(x.it.trackId)
        if (placed.id !== track || Math.abs(x.home - x.it.start) > 1e-4 || x.homeOut !== x.it.out) next.push({ id: x.it.id, at: x.it.start, out: x.it.out, track: placed.id, homeAt: x.home, homeOut: x.homeOut, homeTrack: track, ...(fresh.has(placed.id) ? { fresh: true } : {}) })
      }
    }
  }
  // порядок кусков в списке прежний; связанные субтитры баннеров возвращаются и встают под него в finish
  const now = new Map(cur.items.map((i) => [i.id, i]))
  cur = finish({ ...cur, items: p.items.flatMap((i) => now.get(i.id) ?? (follows(i) ? [i] : [])) })
  // дорожка, заведённая под сдвинутый баннер, после его возвращения не остаётся пустой
  for (const id of left) if (fresh.has(id)) cur = removeTrack(cur, id)
  return { p: cur, shifts: next }
}

const times = (v: number): string => `${Math.round(v * 100) / 100}×`.replace('.', ',')

/** Скорость клипа id: 1 — как было. banners — пути файлов из библиотеки баннеров. */
export function setClipSpeed(p: Project, id: string, value: number, banners: string[]): Result {
  const c0 = p.clips.find((c) => c.id === id)
  if (!c0) return { p, error: 'Клипа уже нет в проекте' }
  const speed = clampSpeed(value)
  const was = clipSpeed(c0)
  if (Math.abs(speed - was) < 1e-6) return { p }
  const opened = openClipScene(p, id)
  const c = opened?.p.clips.find((x) => x.id === id)
  const scene = opened && c ? sceneOf(opened.p, c) : null
  if (!opened || !c || !scene) return { p, error: 'Скорость не поменять: файла клипа уже нет в проекте' }
  const k = speed / was
  const skip = bannerMedia(p, banners)
  const bad = scene.items.find((i) => i.kind === 'media' && !skip.has(i.mediaId) && (i.speed * k > MAX_SPEED + 1e-6 || i.speed * k < MIN_SPEED - 1e-6))
  if (bad) {
    const limit = bad.speed * k > MAX_SPEED ? `быстрее ${times(MAX_SPEED)}` : `медленнее ${times(MIN_SPEED)}`
    return { p, error: `Скорость клипа не изменена: кусок «${mediaOf(p, bad.mediaId)?.name ?? ''}» уже ${times(bad.speed)}, вышло бы ${times(bad.speed * k)}, а ${limit} нельзя` }
  }
  const r = scaleScene(scene, k, skip, c.shifts ?? [])
  const next: Clip = { ...c, seq: { tracks: r.p.tracks, items: r.p.items, markers: r.p.markers } }
  delete next.speed
  delete next.shifts
  if (speed !== 1) next.speed = speed
  if (r.shifts.length > 0) next.shifts = r.shifts
  return { p: putClip(opened.p, next) }
}

// --- зеркало ---

/** Картинка, которую отражает зеркало клипа: видео, оверлеи и стоп-кадры, кроме баннеров из библиотеки. */
const mirrorable = (p: Project, i: Item, banners: Set<string>): boolean =>
  (i.kind === 'media' || i.kind === 'freeze') && !banners.has(i.mediaId) && itemTrackKind(p, i) === 'video' && !!mediaOf(p, i.mediaId)?.hasVideo

/** Кусок, каким он виден в зеркале: сама картинка, её место, кроп и стороны выезда. Дважды — как было. */
function mirrorItem(it: Item): Item {
  const f = it.frame
  const side = (e: Effect): Effect => ((e.type === 'slideIn' || e.type === 'slideOut') && (e.values.side === 0 || e.values.side === 1) ? { ...e, values: { ...e.values, side: 1 - e.values.side } } : e)
  const out: Item = {
    ...it,
    frame: { ...f, flipH: f.flipH ? 0 : 1, x: f.x === 0 ? 0 : -f.x, cl: f.cr, cr: f.cl },
    keys: it.keys.x.length > 0 ? { ...it.keys, x: it.keys.x.map((q) => ({ ...q, v: q.v === 0 ? 0 : -q.v })) } : it.keys,
    effects: it.effects.map(side)
  }
  if (it.mirrored) delete out.mirrored
  else out.mirrored = true
  return out
}

/** Включено ли зеркало клипа. */
export function clipMirrored(p: Project, c: Clip, banners: string[]): boolean {
  const scene = sceneOf(p, c)
  if (!scene || !scene.items.some((i) => i.mirrored)) return false
  const skip = bannerMedia(p, banners)
  return scene.items.filter((i) => mirrorable(scene, i, skip)).every((i) => i.mirrored)
}

/** Включает или выключает зеркало клипа. Выключение возвращает только то, что им же и отражено. */
export function setClipMirror(p: Project, id: string, on: boolean, banners: string[]): Result {
  const opened = openClipScene(p, id)
  const c = opened?.p.clips.find((x) => x.id === id)
  const scene = opened && c ? sceneOf(opened.p, c) : null
  if (!opened || !c?.seq || !scene) return { p, error: 'Зеркало не включить: файла клипа уже нет в проекте' }
  const skip = bannerMedia(p, banners)
  const go = new Set(scene.items.filter((i) => (on ? !i.mirrored && mirrorable(scene, i, skip) : i.mirrored)).map((i) => i.id))
  if (go.size === 0) return on ? { p, error: 'В клипе нет видео, которое можно отразить' } : { p }
  return { p: putClip(opened.p, { ...c, seq: { ...c.seq, items: c.seq.items.map((i) => (go.has(i.id) ? mirrorItem(i) : i)) } }) }
}

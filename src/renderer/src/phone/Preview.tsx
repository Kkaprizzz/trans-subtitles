/** Живой айфон в середине режима: тот же движок, что и в экспорте, вписанный в карточку. */
import { useEffect, useRef, useState } from 'react'
import { errorText } from '../../../shared/errors'
import { PHONE, type PhoneScenario, type PhoneTimeline } from '../../../shared/phone'
import { createPhone, type Phone } from './engine'
import { playSounds, setPhoneVolume } from './sound'
import Transport, { useMasterVolume } from '../editor/Transport'
import { stepFrame } from '../../../shared/num'

interface Props {
  sc: PhoneScenario
  time: number
  playing: boolean
  onTime(t: number): void
  onPlaying(v: boolean): void
  timeline: PhoneTimeline
}

/** То, от чего зависит картинка: смена имени сценария экран не пересобирает. */
const lookOf = (sc: PhoneScenario): string => JSON.stringify({ ...sc, name: '', updatedAt: 0, sound: true })

export default function Preview(p: Props): React.JSX.Element {
  const stage = useRef<HTMLDivElement>(null)
  const phone = useRef<Phone | null>(null)
  const time = useRef(p.time)
  const [k, setK] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const look = lookOf(p.sc)
  time.current = p.time

  useEffect(() => {
    const el = stage.current!
    const fit = (): void => setK(Math.min(el.clientWidth / PHONE.w, el.clientHeight / PHONE.h))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // новый экран собирается рядом невидимым и встаёт на место готовым: без моргания на каждую букву
  const holder = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let alive = true
    const h = setTimeout(async () => {
      const host = document.createElement('div')
      host.style.visibility = 'hidden'
      holder.current?.append(host)
      try {
        const next = await createPhone(host, p.sc)
        if (!alive) {
          next.destroy()
          host.remove()
          return
        }
        next.render(Math.min(time.current, next.timeline.duration))
        for (const old of [...(holder.current?.children ?? [])]) if (old !== host) old.remove()
        phone.current?.destroy()
        phone.current = next
        host.style.visibility = ''
        setError(next.missing.length ? `Не скачалось: ${next.missing.slice(0, 3).join(', ')}` : null)
      } catch (e) {
        host.remove()
        if (alive) setError(errorText(e))
      }
    }, phone.current ? 120 : 0)
    return () => {
      alive = false
      clearTimeout(h)
    }
  }, [look]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => phone.current?.destroy(), [])

  useEffect(() => {
    if (!p.playing) phone.current?.render(Math.min(p.time, p.timeline.duration))
  }, [p.time, p.playing, p.timeline])

  const { onTime, onPlaying } = p
  useEffect(() => {
    if (!p.playing) return
    const end = p.timeline.duration
    const from = time.current >= end - 0.02 ? 0 : time.current
    const t0 = performance.now()
    const now = (): number => from + (performance.now() - t0) / 1000
    const stop = p.sc.sound ? playSounds(p.timeline, now) : () => undefined
    let raf = 0
    const tick = (): void => {
      const t = Math.min(now(), end)
      phone.current?.render(t)
      onTime(t)
      if (t >= end) onPlaying(false)
      else raf = requestAnimationFrame(tick)
    }
    tick()
    return () => {
      cancelAnimationFrame(raf)
      stop()
    }
  }, [p.playing, p.timeline, p.sc.sound, onTime, onPlaying])

  const master = useMasterVolume()
  useEffect(() => setPhoneVolume(master.level), [master.level])
  const end = p.timeline.duration
  const at = Math.min(p.time, end)
  const seek = (t: number): void => {
    onPlaying(false)
    onTime(Math.min(end, Math.max(0, t)))
  }
  /** играло до перемотки: отпустили полосу — играем дальше, как в плеере монтажки */
  const resume = useRef(false)
  return (
    <section className="ph-card ph-center">
      <div className="ph-stage" ref={stage}>
        <div className="ph-screen" style={{ width: PHONE.w * k, height: PHONE.h * k }}>
          <div ref={holder} className="ph-holder" style={{ transform: `scale(${k})` }} />
        </div>
        {error && <div className="ph-stage-err" role="alert">{error}</div>}
      </div>
      <Transport
        time={at}
        duration={end}
        playing={p.playing}
        onTogglePlay={() => onPlaying(!p.playing)}
        onSeek={seek}
        onStep={(dir) => seek(stepFrame(at, PHONE.fps, dir))}
        onScrubStart={() => (resume.current = p.playing)}
        onScrubEnd={() => resume.current && onPlaying(true)}
        level={master.level}
        volume={master.volume}
        muted={master.muted}
        onVolume={master.setVolume}
        onToggleMute={master.toggleMute}
        info={`${PHONE.outW}×${PHONE.outH} · ${PHONE.fps} fps`}
      />
    </section>
  )
}

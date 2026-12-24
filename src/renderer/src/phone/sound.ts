/** Звуки предпросмотра: щелчки, отправка, входящее. Ставятся на расписание вперёд, поэтому не отстают от картинки. */
import { soundLevel, type PhoneTimeline, type SoundName } from '../../../shared/phone'
import { FILES } from './engine'

const NAMES: SoundName[] = ['key', 'modifier', 'sent', 'incoming']
let ctx: AudioContext | null = null
let master: GainNode | null = null
let level = 1
let bank: Promise<Record<SoundName, AudioBuffer>> | null = null

function load(c: AudioContext): Promise<Record<SoundName, AudioBuffer>> {
  bank ??= Promise.all(NAMES.map(async (n) => [n, await c.decodeAudioData(await (await fetch(`${FILES}kit/sound/${n}.wav`)).arrayBuffer())] as const))
    .then((list) => Object.fromEntries(list) as Record<SoundName, AudioBuffer>)
  bank.catch(() => (bank = null))
  return bank
}

/** Громкость предпросмотра, общая с плеером монтажки: в ролик не попадает. */
export function setPhoneVolume(v: number): void {
  level = v
  if (master) master.gain.value = v
}

/** Проиграть звуки с момента from; now() — где сейчас картинка. Возвращает «стоп». */
export function playSounds(tl: PhoneTimeline, now: () => number): () => void {
  ctx ??= new AudioContext()
  const c = ctx
  if (!master) {
    master = c.createGain()
    master.connect(c.destination)
  }
  master.gain.value = level
  const out = master
  const live: AudioBufferSourceNode[] = []
  let stopped = false
  void c.resume()
  void load(c).then((b) => {
    if (stopped) return
    const zero = c.currentTime - now()
    tl.sounds.forEach(([name, at], i) => {
      if (zero + at < c.currentTime) return
      const s = c.createBufferSource()
      const g = c.createGain()
      s.buffer = b[name]
      g.gain.value = soundLevel(name, i)
      s.connect(g).connect(out)
      s.start(zero + at)
      live.push(s)
    })
  }, () => undefined)
  return () => {
    stopped = true
    for (const s of live) s.stop()
  }
}

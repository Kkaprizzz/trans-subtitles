/**
 * Усиление звука в предпросмотре выше 100%. Сам <video>/<audio> громче единицы не умеет, поэтому усиленный кусок играет
 * через Web Audio: элемент → усиление → общий ограничитель пиков (как в экспорте, чтобы не хрипело) → динамики.
 * Обычные куски сюда не попадают и играют напрямую.
 */
let ctx: AudioContext | null = null
let out: AudioNode | null = null
const wired = new WeakMap<HTMLMediaElement, { source: MediaElementAudioSourceNode; gain: GainNode }>()

/** Подключить элемент к усилению. Элемент должен загружаться с crossOrigin: иначе Web Audio отдаёт тишину. */
export function wireBoost(el: HTMLMediaElement): void {
  if (wired.has(el)) return
  if (!ctx) {
    ctx = new AudioContext()
    const lim = ctx.createDynamicsCompressor()
    lim.threshold.value = -1
    lim.knee.value = 0
    lim.ratio.value = 20
    lim.attack.value = 0.003
    lim.release.value = 0.05
    lim.connect(ctx.destination)
    out = lim
  }
  const source = ctx.createMediaElementSource(el)
  const gain = ctx.createGain()
  source.connect(gain).connect(out as AudioNode)
  wired.set(el, { source, gain })
}

/** Множитель сверх громкости элемента (1 — без усиления). */
export function setBoost(el: HTMLMediaElement, k: number): void {
  const w = wired.get(el)
  if (!w || !ctx) return
  if (ctx.state === 'suspended') void ctx.resume()
  if (Math.abs(w.gain.gain.value - k) > 1e-3) w.gain.gain.value = k
}

export function dropBoost(el: HTMLMediaElement): void {
  const w = wired.get(el)
  if (!w) return
  w.source.disconnect()
  w.gain.disconnect()
  wired.delete(el)
}

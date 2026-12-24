/** Картинка подарка для списка этапов: последний кадр той же анимации, что в ролике. Пока её нет, стоит запасной значок. */
import lottie, { type AnimationItem } from 'lottie-web/build/player/lottie_light'
import { memo, useEffect, useRef, useState } from 'react'
import { loadAnim } from './engine'

export default memo(function GiftArt(p: { path: string | null; size: number; children: React.ReactNode }): React.JSX.Element {
  const box = useRef<HTMLSpanElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    setReady(false)
    if (!p.path) return
    let live = true
    let a: AnimationItem | null = null
    void loadAnim(p.path).then((data) => {
      if (!live || !data || !box.current) return
      // lottie правит данные на месте, а подарок может стоять в сценарии дважды
      a = lottie.loadAnimation({ container: box.current, renderer: 'svg', loop: false, autoplay: false, animationData: structuredClone(data) })
      a.goToAndStop(data.op - data.ip - 1, true)
      setReady(true)
    })
    return () => {
      live = false
      a?.destroy()
    }
  }, [p.path])
  return (
    <span className="ph-art" style={{ width: p.size, height: p.size }}>
      <span ref={box} />
      {!ready && p.children}
    </span>
  )
})

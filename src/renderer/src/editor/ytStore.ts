/** Подключённые YouTube-каналы: одно состояние на всё приложение (шапка, настройки и окно публикации видят одно и то же). */
import { useEffect, useSyncExternalStore } from 'react'
import type { YtSettings } from '../../../shared/youtube'

let state: YtSettings | null = null
let loading = false
const subs = new Set<() => void>()

export function setYt(s: YtSettings): void {
  state = s
  subs.forEach((f) => f())
}

const subscribe = (f: () => void): (() => void) => {
  subs.add(f)
  return () => subs.delete(f)
}

/** null — ещё грузится. */
export function useYt(): YtSettings | null {
  const s = useSyncExternalStore(subscribe, () => state)
  useEffect(() => {
    if (state || loading) return
    loading = true
    void window.api
      .ytGet()
      .then(setYt, () => {})
      .finally(() => (loading = false))
  }, [])
  return s
}

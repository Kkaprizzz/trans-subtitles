/** Состояние видеокарты для экспорта: грузится при открытии окна и переспрашивается, пока идёт проверка. */
import { useCallback, useEffect, useState } from 'react'
import type { GpuStatus } from '../../../shared/gpu'

export function useGpu(): { gpu: GpuStatus | null; recheck: () => Promise<void>; refresh: () => Promise<void> } {
  const [gpu, setGpu] = useState<GpuStatus | null>(null)
  const refresh = useCallback(async () => {
    try {
      setGpu(await window.api.gpuStatus())
    } catch {
      /* нет ответа — останется «проверяю…» */
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  // пока проверка идёт — раз в секунду спрашиваем снова
  useEffect(() => {
    if (!gpu?.checking) return
    const h = setTimeout(() => void refresh(), 1000)
    return () => clearTimeout(h)
  }, [gpu, refresh])
  const recheck = useCallback(async () => {
    setGpu((g) => (g ? { ...g, checking: true } : g))
    try {
      setGpu(await window.api.gpuRecheck())
    } catch {
      void refresh()
    }
  }, [refresh])
  return { gpu, recheck, refresh }
}

/** Текст ошибки из вызова главного процесса: без служебной приставки Electron. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** Чистые помощники для ffmpeg: нужен ли запасной декодер AV1 и читаемый текст ошибки. Запуск — main/decoder.ts. */

/** Имя запасного декодера AV1 (libaom: медленнее dav1d, но работает без видеокарты). */
export const AV1_FALLBACK = 'libaom-av1'

/**
 * Сборка ffmpeg без libdav1d (gyan essentials под Windows) декодирует AV1 только встроенным декодером, а он без видеокарты
 * кадров не выдаёт («Your platform doesn't support hardware accelerated AV1 decoding»): поток пустой, экспорт падает.
 * Запасной вариант — libaom, если он собран. `decoders` — вывод `ffmpeg -decoders`.
 */
export function needsAv1Fallback(decoders: string): boolean {
  const has = (name: string): boolean => new RegExp(`\\s${name}\\s`).test(decoders)
  return !has('libdav1d') && has(AV1_FALLBACK)
}

// строки-следствия: настоящая причина стоит выше
const SYMPTOM = /^Conversion failed!?$|Nothing was written into output file|^Exiting normally|^Received signal/i

/** Последние информативные строки stderr ffmpeg (по умолчанию две), без служебных приставок «[фильтр @ адрес]» (на Windows адрес без 0x). */
export function ffmpegErrorText(stderr: string, max = 2): string {
  const lines = String(stderr)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const useful = lines.filter((l) => !SYMPTOM.test(l))
  const picked = (useful.length ? useful : lines).slice(-max)
  const text = picked.map((l) => l.replace(/^\[[^\]]*@ (?:0x)?[0-9a-f]+\]\s*/i, '')).join(' · ')
  return text || 'неизвестная ошибка'
}

export interface ExportLogInfo {
  /** что экспортировалось: «Экспорт таймлайна», «Клип 3 из 12» */
  title: string
  appVersion: string
  platform: string
  osRelease: string
  arch: string
  cpus: number
  totalMemMB: number
  freeMemMB: number
  /** текст ошибки, как его видит пользователь */
  error: string
  args: string[]
  stderr: string
  /** исходные файлы: имя, кодек, размер кадра, длительность (одной строкой на файл) */
  inputs: string[]
  /** параметры экспорта (кадр, кадры в секунду, формат) */
  settings: string
  when: Date
  /** экспорт отменили (лог пишется и при отмене: по нему видно, где стояло, если экспорт завис) */
  cancelled?: boolean
  /** ход экспорта на момент сбоя или отмены: работали ли процессы, когда был последний отчёт о прогрессе */
  progress?: string
}

/** Сколько знаков вывода ffmpeg попадает в лог: хвост важнее начала, но огромный лог никому не нужен. */
export const EXPORT_LOG_STDERR_MAX = 200_000

/** Аргумент в кавычках, если в нём есть пробелы и спецсимволы; обратные слэши путей Windows не удваиваем. */
const quoteArg = (a: string): string => (/[\s"'`$&|<>;()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)

/** Текст лога сбоя экспорта: всё, что нужно, чтобы разобрать причину без доступа к компьютеру пользователя. */
export function formatExportLog(i: ExportLogInfo): string {
  const err = String(i.stderr)
  const stderr = err.length > EXPORT_LOG_STDERR_MAX ? `… (начало обрезано, показаны последние ${EXPORT_LOG_STDERR_MAX} знаков)\n${err.slice(-EXPORT_LOG_STDERR_MAX)}` : err
  return [
    `Бобина ${i.appVersion} · ${i.cancelled ? 'экспорт отменён' : 'сбой экспорта'}`,
    `Время: ${i.when.toISOString()}`,
    `Что экспортировалось: ${i.title}`,
    `Ошибка: ${i.error}`,
    '',
    '== Система ==',
    `ОС: ${i.platform} ${i.osRelease} (${i.arch})`,
    `Процессор: ${i.cpus} потоков`,
    `Память: всего ${i.totalMemMB} МБ, свободно ${i.freeMemMB} МБ`,
    '',
    ...(i.progress ? ['== Ход экспорта ==', i.progress, ''] : []),
    '== Параметры экспорта ==',
    i.settings,
    '',
    '== Исходные файлы ==',
    ...(i.inputs.length ? i.inputs : ['(нет)']),
    '',
    '== Команда ffmpeg ==',
    i.args.map(quoteArg).join(' '),
    '',
    '== Вывод ffmpeg ==',
    stderr.trim() || '(пусто)',
    ''
  ].join('\n')
}

/**
 * Последний полный отчёт ffmpeg -progress из хвоста его вывода (строки key=value, блок кончается строкой progress=…).
 * Полного блока нет — последние строки как есть.
 */
export function lastProgressBlock(tail: string): string {
  const lines = tail.split(/\r?\n/).filter((l) => l.trim() !== '')
  const end = lines.map((l) => l.startsWith('progress=')).lastIndexOf(true)
  if (end < 0) return lines.slice(-12).join('\n')
  let start = end - 1
  while (start >= 0 && !lines[start].startsWith('progress=')) start--
  return lines.slice(start + 1, end + 1).join('\n')
}

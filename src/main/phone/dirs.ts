/** Папка режима «Телефон» в данных приложения: сценарии, набор файлов Apple и Telegram, подарки, свои картинки. */
import { app } from 'electron'
import { join } from 'node:path'

export const phoneDir = (...parts: string[]): string => join(app.getPath('userData'), 'phone', ...parts)

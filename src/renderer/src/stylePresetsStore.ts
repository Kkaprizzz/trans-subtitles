/** Свои пресеты стиля: общие для всех проектов, хранятся в профиле окна (localStorage), не больше MAX_USER. */
import { presetPatch } from '../../shared/stylePresets'
import type { SubtitleStyle } from '../../shared/timeline'

export interface UserPreset {
  id: string
  label: string
  style: Partial<SubtitleStyle>
}

export const MAX_USER = 12
const KEY = 'style-presets-v1'

export function loadUserPresets(): UserPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw
      .filter((x): x is UserPreset => !!x && typeof x.id === 'string' && typeof x.label === 'string' && !!x.style && typeof x.style === 'object')
      .slice(0, MAX_USER)
  } catch {
    return []
  }
}

function save(list: UserPreset[]): UserPreset[] {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    /* не критично */
  }
  return list
}

/** Текущий стиль становится пресетом; возвращает новый список. */
export function addUserPreset(list: UserPreset[], label: string, style: SubtitleStyle): UserPreset[] {
  const name = label.trim().slice(0, 24)
  if (!name || list.length >= MAX_USER) return list
  return save([...list, { id: `u${Date.now().toString(36)}`, label: name, style: presetPatch(style) }])
}

export const removeUserPreset = (list: UserPreset[], id: string): UserPreset[] => save(list.filter((x) => x.id !== id))

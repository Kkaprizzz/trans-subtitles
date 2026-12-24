/** Виды этапов: названия, значки, подпись в списке. Общее для меню «+ Этап», списка и инспектора. */
import { giftById, isBlank, premiumText, starsText, targetsBefore, type PhoneScenario, type PhoneStep, type StepKind } from '../../../shared/phone'
import type { IconName } from './ui'

export const TITLES: Record<StepKind, string> = {
  in: 'Сообщение собеседника', out: 'Моё сообщение', react: 'Реакция', gift: 'Подарок', nft: 'NFT-подарок', stars: 'Звёзды', premium: 'Premium', keyboard: 'Клавиатура'
}
/** Пункт меню «+ Этап». open — куда поедет клавиатура. */
export interface Choice {
  kind: StepKind
  icon: IconName
  label: string
  open?: boolean
  /** почему сейчас нельзя */
  off?: string
}
/** Меню этапов для места at, группами. */
export function choices(sc: PhoneScenario, at: number): Choice[][] {
  const noKeys = sc.pinKeyboard ? 'Клавиатура и так всегда открыта' : undefined
  return [
    [
      { kind: 'in', icon: 'in', label: `${short(sc.peer.name.trim(), 20) || 'Собеседник'} пишет` },
      { kind: 'out', icon: 'out', label: 'Я пишу' },
      { kind: 'react', icon: 'react', label: 'Реакция', off: targetsBefore(sc, at).length ? undefined : 'Сначала нужно сообщение, на которое её ставить' }
    ],
    [
      { kind: 'gift', icon: 'gift', label: 'Подарок' },
      { kind: 'nft', icon: 'nft', label: 'NFT-подарок' },
      { kind: 'stars', icon: 'stars', label: 'Звёзды' },
      { kind: 'premium', icon: 'premium', label: 'Premium' }
    ],
    [
      { kind: 'keyboard', icon: 'keyboard', label: 'Поднять клавиатуру', open: true, off: noKeys },
      { kind: 'keyboard', icon: 'keyboard', label: 'Опустить клавиатуру', open: false, off: noKeys }
    ]
  ]
}
export const short = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n)}…` : s)

/** Подпись этапа; empty — этапу чего-то не хватает, и в ролик он не попадёт. */
export function summary(s: PhoneStep, sc: PhoneScenario, index: number): { text: string; note?: string; empty: boolean } {
  switch (s.kind) {
    case 'in':
    case 'out': return s.text.trim() ? { text: s.text.trim(), empty: false } : { text: 'Без текста', empty: true }
    case 'gift': return { text: giftById(s.gift).name, note: starsText(giftById(s.gift).stars), empty: false }
    case 'nft': return s.nft ? { text: s.nft.title, note: `#${s.nft.number}`, empty: false } : { text: 'NFT', note: isBlank(sc, index) ? 'не выбран' : 'не загружен', empty: true }
    case 'stars': return { text: starsText(s.amount), empty: false }
    case 'premium': return { text: 'Premium', note: premiumText(s.months), empty: false }
    case 'react': {
      const to = targetsBefore(sc, index).find((x) => x.id === s.to)
      return to ? { text: short(to.text.replace(/\s+/g, ' '), 28), empty: false } : { text: 'Не выбрано сообщение', empty: true }
    }
    case 'keyboard': return { text: s.open ? 'Клавиатура открывается' : 'Клавиатура закрывается', empty: sc.pinKeyboard }
  }
}

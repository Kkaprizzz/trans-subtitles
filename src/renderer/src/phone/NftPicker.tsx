/** Готовые NFT: сетка коллекций с поиском. Щелчок ставит случайный подарок коллекции, ниже меняются модель, фон, значок и номер. */
import { useEffect, useRef, useState } from 'react'
import { errorText } from '../../../shared/errors'
import { makeNft, nftSlug, randomPick, type NftInfo, type NftKit, type NftPick } from '../../../shared/phone'
import { FILES } from './engine'
import { Num } from './ui'

/** Списки держатся до закрытия окна; неудача не запоминается. */
let gifts: Promise<string[]> | null = null
const loadGifts = (): Promise<string[]> => (gifts ??= window.api.phoneNftGifts().catch((e: unknown) => {
  gifts = null
  throw e
}))
const kits = new Map<string, Promise<NftKit>>()
function loadKit(gift: string): Promise<NftKit> {
  let k = kits.get(gift)
  if (!k) {
    k = window.api.phoneNftKit(gift).catch((e: unknown) => {
      kits.delete(gift)
      throw e
    })
    kits.set(gift, k)
  }
  return k
}

interface Props {
  nft: NftInfo | null
  /** подарок выбрали, он ещё качается: пустой этап уже не исчезнет */
  onStart(): void
  onReady(nft: NftInfo): void
  /** правка без загрузки, например номер */
  onPatch(nft: NftInfo): void
}

function Choose(p: { label: string; value: string; items: Array<{ id: string; name: string }>; onChange(id: string): void }): React.JSX.Element {
  return (
    <label className="insp-row">
      <span>{p.label}</span>
      <select value={p.value} onChange={(e) => p.onChange(e.target.value)}>
        {!p.items.some((x) => x.id === p.value) && <option value={p.value} />}
        {p.items.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
    </label>
  )
}

export default function NftPicker(p: Props): React.JSX.Element {
  const { nft } = p
  const [list, setList] = useState<string[]>([])
  const [find, setFind] = useState('')
  const [kit, setKit] = useState<{ gift: string; kit: NftKit } | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** что выбрано, пока качается */
  const [want, setWant] = useState<{ gift: string; pick: NftPick | null } | null>(null)
  const last = useRef(0)
  const grid = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    loadGifts().then((v) => live && setList(v), (e: unknown) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [])
  const art = nft?.art
  const mine = art ? (list.find((g) => nftSlug(g) === art.model.split('--')[0]) ?? null) : null
  const gift = want?.gift ?? mine
  useEffect(() => {
    if (!gift) return
    let live = true
    loadKit(gift).then((k) => live && setKit({ gift, kit: k }), (e: unknown) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [gift])
  // подарок появился другим путём — прошлая неудача уже не важна
  useEffect(() => {
    if (nft) setError(null)
  }, [nft])
  // открыли готовый подарок — его коллекция на виду
  const ready = list.length > 0
  useEffect(() => {
    const on = grid.current?.querySelector<HTMLElement>('.on')
    if (on) grid.current!.scrollTop = on.offsetTop - 80
  }, [ready])

  const take = async (g: string, pick: NftPick | null): Promise<void> => {
    const n = ++last.current
    setError(null)
    setWant({ gift: g, pick })
    p.onStart()
    try {
      const k = await loadKit(g)
      const chosen = pick ?? randomPick(k, Math.random)
      const files = await window.api.phoneNftFiles(g, chosen.model, chosen.symbol)
      if (n === last.current) p.onReady(makeNft(g, k, chosen, files))
    } catch (e) {
      if (n === last.current) setError(errorText(e))
    } finally {
      if (n === last.current) setWant(null)
    }
  }

  const k = kit && kit.gift === gift ? kit.kit : null
  const now: NftPick | null = want?.pick ?? (k && nft && art && gift === mine
    ? {
        model: k.models.find((m) => art.model === `${nftSlug(mine!)}--${nftSlug(m.id)}`)?.id ?? nft.model,
        backdrop: nft.backdrop, symbol: nft.symbol, number: nft.number
      }
    : null)
  const set = (patch: Partial<NftPick>): void => void take(gift!, { ...now!, ...patch })
  const q = find.trim().toLowerCase()
  const shown = q ? list.filter((g) => g.toLowerCase().includes(q) || nftSlug(g).includes(nftSlug(q) || q)) : list
  return (
    <>
      {ready && (
        <>
          <input type="text" className="ph-find" value={find} placeholder="Поиск" aria-label="Поиск коллекции" maxLength={40} onChange={(e) => setFind(e.target.value)} />
          <div className="ph-nfts" role="radiogroup" aria-label="Коллекция" ref={grid}>
            {shown.map((g) => (
              <button key={g} role="radio" aria-checked={g === gift} className={g === gift ? 'on' : ''} title={g} onClick={() => void take(g, null)}>
                <img src={`${FILES}nft/pic/${nftSlug(g)}.png`} alt="" width={48} height={48} loading="lazy" draggable={false} onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
                <span>{g}</span>
              </button>
            ))}
            {shown.length === 0 && <p className="ph-note">Не нашлось</p>}
          </div>
        </>
      )}
      {error && <p className="ph-note err" role="alert">{error}</p>}
      {k && now && (
        <>
          <Choose label="Модель" value={now.model} items={k.models} onChange={(model) => set({ model })} />
          <Choose label="Фон" value={now.backdrop} items={k.backdrops.map((b) => ({ id: b.name, name: b.name }))} onChange={(backdrop) => set({ backdrop })} />
          <Choose label="Значок" value={now.symbol} items={k.symbols} onChange={(symbol) => set({ symbol })} />
          <Num
            label="Номер" min={1} max={999_999} step={1} value={now.number}
            onChange={(v) => {
              const number = Math.max(1, Math.round(v))
              if (want || !nft) set({ number })
              else p.onPatch({ ...nft, number })
            }}
          />
          <button className="btn ph-other" onClick={() => void take(gift!, null)} title="Другая модель, фон и значок этой же коллекции">
            Другой
          </button>
        </>
      )}
    </>
  )
}

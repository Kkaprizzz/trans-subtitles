/** Правая карточка режима: вкладка «Этап» — поля выбранного этапа, вкладка «Экран» — настройки ролика. */
import { useEffect, useRef, useState } from 'react'
import { errorText } from '../../../shared/errors'
import { GIFTS, LOCK_PAPERS, parseNftLink, premiumPrice, starsPrice, targetsBefore, type LockPaper, type NftInfo, type PastMessage, type PhonePerson, type PhoneScenario, type PhoneStep } from '../../../shared/phone'
import { FILES, imageUrl } from './engine'
import NftPicker from './NftPicker'
import { short, TITLES } from './steps'
import { EMOJI, EmojiImg, EmojiPick, Icon, Num, REACTIONS, Seg } from './ui'

const PAPER_NAMES: Record<LockPaper, string> = { dark: 'Тёмные', light: 'Светлые', blue: 'Синие', copper: 'Медные' }

export type InspTab = 'step' | 'screen'
interface Props {
  sc: PhoneScenario
  selected: string | null
  tab: InspTab
  onTab(t: InspTab): void
  /** key — подряд идущие правки одного поля склеиваются в один шаг отмены */
  onChange(next: PhoneScenario, key?: string): void
  onDuplicate(): void
  onDelete(): void
  onError(msg: string): void
  /** NFT загрузился: к этому времени сценарий могли поменять. was — ссылка, при которой его просили */
  onNft(id: string, was: string, link: string, nft: NftInfo): void
  /** этап уже выбрали, хоть он ещё и не загружен: сам не исчезает */
  onKeep(id: string): void
}

function TextField(p: { value: string; onChange(v: string): void }): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  return (
    <div className="insp-col ph-text">
      <textarea ref={ref} rows={3} value={p.value} autoFocus={!p.value} placeholder="Сообщение" aria-label="Сообщение" onChange={(e) => p.onChange(e.target.value)} />
      <EmojiPick
        list={EMOJI}
        title="Эмодзи"
        onPick={(e) => {
          const t = ref.current
          const [a, b] = t ? [t.selectionStart, t.selectionEnd] : [p.value.length, p.value.length]
          p.onChange(p.value.slice(0, a) + e + p.value.slice(b))
          requestAnimationFrame(() => {
            t?.focus()
            t?.setSelectionRange(a + e.length, a + e.length)
          })
        }}
      >
        <Icon name="smile" />
      </EmojiPick>
    </div>
  )
}

function Target(p: { label: string; value: string | null; list: ReturnType<typeof targetsBefore>; none?: string; onChange(id: string | null): void }): React.JSX.Element {
  const found = p.list.some((x) => x.id === p.value)
  return (
    <label className="insp-row">
      <span>{p.label}</span>
      <select value={found ? (p.value ?? '') : ''} onChange={(e) => p.onChange(e.target.value || null)}>
        {(p.none !== undefined || !found) && <option value="">{p.none ?? 'Не выбрано'}</option>}
        {p.list.map((x) => (
          <option key={x.id} value={x.id}>
            {short(x.text.replace(/\s+/g, ' '))}
          </option>
        ))}
      </select>
    </label>
  )
}

function Price(p: { value: string; auto: string; onChange(v: string): void }): React.JSX.Element {
  return (
    <label className="insp-row">
      <span>Цена</span>
      <input type="text" value={p.value} placeholder={p.auto} maxLength={20} onChange={(e) => p.onChange(e.target.value)} />
    </label>
  )
}

function NftField(p: { step: Extract<PhoneStep, { kind: 'nft' }>; onChange(s: PhoneStep, key?: string): void; onNft: Props['onNft']; onKeep: Props['onKeep'] }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const asked = useRef('')
  const load = async (link: string): Promise<void> => {
    if (!link.trim()) return
    asked.current = link
    setBusy(true)
    setError(null)
    try {
      const nft = await window.api.phoneNft(link)
      if (asked.current === link) p.onNft(p.step.id, link, link, nft)
    } catch (e) {
      if (asked.current === link) setError(errorText(e))
    } finally {
      if (asked.current === link) setBusy(false)
    }
  }
  const nft = p.step.nft
  // вернулись к подарку, который в прошлый раз не догрузился: пробуем ещё раз
  useEffect(() => {
    if (!nft && parseNftLink(p.step.link)) void load(p.step.link)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <label className="insp-row">
        <span>Ссылка</span>
        <input
          type="text"
          value={p.step.link}
          placeholder="t.me/nft/PlushPepe-1"
          autoFocus={!nft}
          onChange={(e) => {
            const link = e.target.value
            asked.current = link
            setBusy(false)
            setError(null)
            p.onChange({ ...p.step, link, nft: null })
          }}
          onPaste={(e) => {
            const link = e.clipboardData.getData('text').trim()
            if (!parseNftLink(link)) return
            e.preventDefault()
            p.onChange({ ...p.step, link, nft: null })
            void load(link)
          }}
          onBlur={() => !nft && !busy && void load(p.step.link)}
          onKeyDown={(e) => e.key === 'Enter' && void load(p.step.link)}
        />
      </label>
      {busy && <p className="ph-note">Загружаю подарок…</p>}
      {error && <p className="ph-note err" role="alert">{error}</p>}
      {nft && !nft.art && (
        <dl className="insp-grid">
          <dt>Подарок</dt>
          <dd>{`${nft.title} #${nft.number}`}</dd>
          <dt>Модель</dt>
          <dd>{nft.model}</dd>
          <dt>Фон</dt>
          <dd>{nft.backdrop}</dd>
          <dt>Значок</dt>
          <dd>{nft.symbol}</dd>
        </dl>
      )}
      <NftPicker
        nft={nft}
        onStart={() => {
          asked.current = ''
          setBusy(false)
          setError(null)
          p.onKeep(p.step.id)
        }}
        onReady={(n) => p.onNft(p.step.id, p.step.link, '', n)}
        onPatch={(n) => p.onChange({ ...p.step, nft: n }, `nft-${p.step.id}`)}
      />
    </>
  )
}

function StepTab(p: { step: PhoneStep; index: number; sc: PhoneScenario; onChange(s: PhoneStep, key?: string): void; onNft: Props['onNft']; onKeep: Props['onKeep'] }): React.JSX.Element {
  const { step: s, sc } = p
  const targets = targetsBefore(sc, p.index)
  return (
    <>
      {(s.kind === 'in' || s.kind === 'out') && (
        <>
          <TextField value={s.text} onChange={(text) => p.onChange({ ...s, text }, `text-${s.id}`)} />
          {targets.length > 0 && <Target label="Ответ на" value={s.reply} list={targets} none="Без ответа" onChange={(reply) => p.onChange({ ...s, reply })} />}
        </>
      )}
      {s.kind === 'gift' && (
        <div className="ph-gifts" role="radiogroup" aria-label="Подарок">
          {GIFTS.map((x) => (
            <button key={x.id} role="radio" aria-checked={x.id === s.gift} className={x.id === s.gift ? 'on' : ''} title={x.name} onClick={() => p.onChange({ ...s, gift: x.id })}>
              <EmojiImg e={x.emoji} size={30} />
              <span className="mono">{x.stars}</span>
            </button>
          ))}
        </div>
      )}
      {s.kind === 'nft' && <NftField key={s.id} step={s} onChange={p.onChange} onNft={p.onNft} onKeep={p.onKeep} />}
      {s.kind === 'stars' && (
        <>
          <Num label="Звёзд" min={1} max={1_000_000} soft={5000} step={50} value={s.amount} onChange={(v) => p.onChange({ ...s, amount: Math.max(1, Math.round(v)) }, `amount-${s.id}`)} />
          <Price value={s.price} auto={starsPrice(s.amount)} onChange={(price) => p.onChange({ ...s, price }, `price-${s.id}`)} />
        </>
      )}
      {s.kind === 'premium' && (
        <>
          <Seg label="Срок" value={s.months} items={[[3, '3 месяца'], [6, '6 месяцев'], [12, '1 год']]} onChange={(months) => p.onChange({ ...s, months })} />
          <Price value={s.price} auto={premiumPrice(s.months)} onChange={(price) => p.onChange({ ...s, price }, `price-${s.id}`)} />
        </>
      )}
      {s.kind === 'react' && (
        <>
          <div className="insp-row">
            <span>Реакция</span>
            <EmojiPick list={REACTIONS} title="Выбрать реакцию" className="btn ph-react" onPick={(emoji) => p.onChange({ ...s, emoji })}>
              <EmojiImg e={s.emoji} />
            </EmojiPick>
          </div>
          <Target label="Сообщение" value={s.to} list={targets} onChange={(to) => p.onChange({ ...s, to })} />
          <Seg label="Кто ставит" value={s.from} items={[['peer', short(sc.peer.name || 'Собеседник', 14)], ['me', 'Я']]} onChange={(from) => p.onChange({ ...s, from })} />
        </>
      )}
      {s.kind === 'keyboard' && <Seg label="Клавиатура" value={s.open} items={[[true, 'Открыть'], [false, 'Закрыть']]} onChange={(open) => p.onChange({ ...s, open })} />}
      <div className="ph-group">
        <Num label="Пауза до" unit="с" min={0} max={60} soft={5} value={s.pause} onChange={(pause) => p.onChange({ ...s, pause }, `pause-${s.id}`)} />
        {s.kind === 'in' && <Num label="Печатает" unit="с" min={0} max={30} soft={5} value={s.typing} onChange={(typing) => p.onChange({ ...s, typing }, `typing-${s.id}`)} />}
      </div>
    </>
  )
}

/** Миниатюра обоев. Уменьшаем заранее в хорошем качестве: сам браузер ужимает в 25 раз с рябью на тонких линиях. */
function Thumb({ src }: { src: string }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let live = true
    const [w, h] = [112, 200]
    const img = new Image()
    img.onload = () => {
      const g = ref.current?.getContext('2d')
      if (!live || !g) return
      const k = Math.max(w / img.naturalWidth, h / img.naturalHeight)
      const [iw, ih] = [img.naturalWidth * k, img.naturalHeight * k]
      g.imageSmoothingQuality = 'high'
      g.clearRect(0, 0, w, h)
      g.drawImage(img, (w - iw) / 2, (h - ih) / 2, iw, ih)
    }
    img.src = src
    return () => {
      live = false
    }
  }, [src])
  return <canvas ref={ref} width={112} height={200} />
}

function ScreenTab({ sc, onChange, onError }: Pick<Props, 'sc' | 'onChange' | 'onError'>): React.JSX.Element {
  const pick = async (kind: 'avatar' | 'wallpaper', done: (name: string) => void): Promise<void> => {
    try {
      const name = await window.api.phoneImage(kind)
      if (name) done(name)
    } catch (e) {
      onError(errorText(e))
    }
  }
  const person = (p: PhonePerson, label: string, key: string, set: (patch: Partial<PhonePerson>, key?: string) => void): React.JSX.Element => (
    <div className="ph-person">
      <button className="ph-ava" style={p.avatar ? { backgroundImage: `url("${imageUrl(p.avatar)}")` } : undefined} onClick={() => void pick('avatar', (avatar) => set({ avatar }))} title="Выбрать аватарку" aria-label={`${label}: выбрать аватарку`}>
        {!p.avatar && (p.name.trim()[0] ?? '').toUpperCase()}
      </button>
      <label className="insp-col">
        <span>{label}</span>
        <input type="text" value={p.name} maxLength={60} onChange={(e) => set({ name: e.target.value }, key)} />
      </label>
      {p.avatar && (
        <button className="ph-x" onClick={() => set({ avatar: null })} title="Убрать аватарку" aria-label="Убрать аватарку">
          ×
        </button>
      )}
    </div>
  )
  const status = (patch: Partial<PhoneScenario['status']>, key?: string): void => onChange({ ...sc, status: { ...sc.status, ...patch } }, key)
  const lock = (patch: Partial<PhoneScenario['lock']>, key?: string): void => onChange({ ...sc, lock: { ...sc.lock, ...patch } }, key)
  const check = (label: string, value: boolean, set: (v: boolean) => PhoneScenario): React.JSX.Element => (
    <label className="check">
      <input type="checkbox" checked={value} onChange={(e) => onChange(set(e.target.checked))} />
      <span>{label}</span>
    </label>
  )
  return (
    <>
      <div className="ph-group">
        {person(sc.peer, 'Собеседник', 'peer', (patch, key) => onChange({ ...sc, peer: { ...sc.peer, ...patch } }, key))}
        <Seg label="Кто собеседник" value={sc.peer.bot} items={[[true, 'Бот'], [false, 'Человек']]} onChange={(bot) => onChange({ ...sc, peer: { ...sc.peer, bot } })} />
        {person(sc.me, 'Я', 'me', (patch, key) => onChange({ ...sc, me: { ...sc.me, ...patch } }, key))}
      </div>
      <div className="ph-group">
        <h3>Вид</h3>
        <Seg label="Тема" value={sc.theme} items={[['light', 'Светлая'], ['dark', 'Тёмная']]} onChange={(theme) => onChange({ ...sc, theme })} />
        <Seg label="Начало" value={sc.start} items={[['chat', 'С чата'], ['lock', 'С блокировки']]} onChange={(start) => onChange({ ...sc, start })} />
        {sc.start === 'lock' && (
          <>
            <label className="insp-row">
              <span>Дата</span>
              <input type="date" value={sc.lock.date} onChange={(e) => e.target.value && lock({ date: e.target.value }, 'date')} />
            </label>
            <div className="insp-col">
              <span>Обои</span>
              <div className="ph-walls" role="group" aria-label="Обои">
                {LOCK_PAPERS.map((id) => (
                  <button key={id} className={!sc.lock.wallpaper && sc.lock.paper === id ? 'on' : ''} title={PAPER_NAMES[id]} aria-label={PAPER_NAMES[id]} aria-pressed={!sc.lock.wallpaper && sc.lock.paper === id} onClick={() => lock({ paper: id, wallpaper: null })}>
                    <Thumb src={`${FILES}papers/${id}.jpg`} />
                  </button>
                ))}
                <button className={sc.lock.wallpaper ? 'on' : ''} title="Выбрать свои" aria-label="Выбрать свои обои" aria-pressed={sc.lock.wallpaper !== null} onClick={() => void pick('wallpaper', (wallpaper) => lock({ wallpaper }))}>
                  {sc.lock.wallpaper ? <Thumb src={imageUrl(sc.lock.wallpaper)} /> : <Icon name="plus" />}
                </button>
              </div>
            </div>
            {check('AirPods', sc.lock.airpods, (airpods) => ({ ...sc, lock: { ...sc.lock, airpods } }))}
            {sc.lock.airpods && <Num label="Заряд" unit="%" min={1} max={100} soft={100} step={1} value={sc.lock.charge} onChange={(charge) => lock({ charge: Math.round(charge) }, 'charge')} />}
          </>
        )}
      </div>
      <div className="ph-group">
        <h3>Статус-бар</h3>
        <div className="fld-pair">
          <label className="fld nokf">
            <span>Время</span>
            <input type="time" value={sc.status.time} onChange={(e) => e.target.value && status({ time: e.target.value }, 'time')} />
          </label>
          <Num label="Заряд" unit="%" min={1} max={100} step={1} value={sc.status.battery} onChange={(v) => status({ battery: Math.round(v) }, 'battery')} />
          <label className="fld nokf">
            <span>Сеть</span>
            <select value={sc.status.network} onChange={(e) => status({ network: e.target.value as PhoneScenario['status']['network'] })}>
              <option value="wifi">Wi-Fi</option>
              <option value="5G">5G</option>
              <option value="LTE">LTE</option>
            </select>
          </label>
          <label className="fld nokf" title="Число непрочитанных у кнопки «Назад»">
            <span>Чаты</span>
            <span className="fld-num">
              <input type="text" className="mono" value={sc.unread} maxLength={6} aria-label="Непрочитанные чаты" onChange={(e) => onChange({ ...sc, unread: e.target.value }, 'unread')} />
            </span>
          </label>
        </div>
      </div>
      <div className="ph-group">
        <h3>Клавиатура</h3>
        {check('Всегда открыта', sc.pinKeyboard, (pinKeyboard) => ({ ...sc, pinKeyboard }))}
        <Num label="Скорость" unit="б/с" min={2} max={20} soft={20} value={sc.speed} onChange={(speed) => onChange({ ...sc, speed }, 'speed')} />
      </div>
      <div className="ph-group">
        <h3>Ролик</h3>
        {check('Звук', sc.sound, (sound) => ({ ...sc, sound }))}
        {check('Показывать касания', sc.touches, (touches) => ({ ...sc, touches }))}
        <Num label="В конце" unit="с" min={0} max={60} soft={10} value={sc.hold} onChange={(hold) => onChange({ ...sc, hold }, 'hold')} />
      </div>
    </>
  )
}

export default function Inspector(p: Props): React.JSX.Element {
  const { sc } = p
  const index = sc.steps.findIndex((s) => s.id === p.selected)
  const step = index < 0 ? null : sc.steps[index]
  const past = step ? null : (sc.past.find((m) => m.id === p.selected) ?? null)
  const any = step !== null || past !== null
  const setPast = (patch: Partial<PastMessage>, key?: string): void => p.onChange({ ...sc, past: sc.past.map((m) => (m.id === past!.id ? { ...m, ...patch } : m)) }, key)
  return (
    <section className="ph-card">
      <div className="pane-head">
        <span className="insp-name">{p.tab === 'screen' ? 'Экран' : step ? TITLES[step.kind] : past ? 'Уже в чате' : 'Этап'}</span>
        {p.tab === 'step' && any && (
          <span className="ph-acts">
            <button className="btn icon small ghost" onClick={p.onDuplicate} title="Дублировать (Ctrl+D)" aria-label="Дублировать">
              <Icon name="copy" size={16} />
            </button>
            <button className="btn icon small ghost" onClick={p.onDelete} title="Удалить (Delete)" aria-label="Удалить">
              <Icon name="trash" size={16} />
            </button>
          </span>
        )}
      </div>
      <div className="insp-tabs" role="tablist">
        <button role="tab" aria-selected={p.tab === 'step'} className={p.tab === 'step' ? 'on' : ''} onClick={() => p.onTab('step')}>
          Этап
        </button>
        <button role="tab" aria-selected={p.tab === 'screen'} className={p.tab === 'screen' ? 'on' : ''} onClick={() => p.onTab('screen')}>
          Экран
        </button>
      </div>
      <div className="insp-body ph-insp" key={p.tab === 'step' ? (p.selected ?? 'none') : 'screen'}>
        {p.tab === 'screen' ? <ScreenTab sc={sc} onChange={p.onChange} onError={p.onError} />
        : step ? <StepTab step={step} index={index} sc={sc} onNft={p.onNft} onKeep={p.onKeep} onChange={(n, key) => p.onChange({ ...sc, steps: sc.steps.map((x) => (x.id === step.id ? n : x)) }, key)} />
        : past ? (
          <>
            <TextField value={past.text} onChange={(text) => setPast({ text }, `past-${past.id}`)} />
            <Seg label="Кто написал" value={past.side} items={[['peer', short(sc.peer.name || 'Собеседник', 14)], ['me', 'Я']]} onChange={(side) => setPast({ side })} />
          </>
        ) : <p className="ph-note">Этап не выбран</p>}
      </div>
    </section>
  )
}

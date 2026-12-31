/** Ряд готовых стилей над настройками: щелчок применяет весь вид, кроме положения и ширины блока. */
import { useState } from 'react'
import { fontById } from '../../shared/fonts'
import { PRESETS, matchesPreset, presetPatch } from '../../shared/stylePresets'
import { normalizeStyle, type SubtitleStyle } from '../../shared/timeline'
import { MAX_USER, addUserPreset, loadUserPresets, removeUserPreset, type UserPreset } from './stylePresetsStore'

interface Props {
  style: SubtitleStyle
  onChange(patch: Partial<SubtitleStyle>): void
}

/** Образец слова в стиле пресета: шрифт, цвета, обводка, тень и подложка в уменьшенном виде. */
function Sample({ style, text }: { style: Partial<SubtitleStyle>; text: string }): React.JSX.Element {
  const s = normalizeStyle(style)
  const px = 15
  const k = px / s.size
  const word = s.mode === 'word'
  return (
    <span
      className="preset-sample"
      style={{
        fontFamily: fontById(s.font).family,
        fontWeight: s.weight,
        fontSize: px,
        textTransform: s.uppercase ? 'uppercase' : 'none',
        color: word ? s.accent : s.color,
        WebkitTextStroke: s.stroke > 0 ? `${Math.max(0.5, s.stroke * k * 0.5)}px ${s.strokeColor}` : undefined,
        paintOrder: 'stroke fill',
        textShadow: s.shadowOn ? `${s.shadowX * k}px ${s.shadowY * k}px ${s.shadowBlur * k}px ${s.shadowColor}` : undefined,
        background: s.plateOn ? `${s.plateColor}${Math.round(s.plateOpacity * 255).toString(16).padStart(2, '0')}` : undefined,
        padding: s.plateOn ? `${s.platePad * k * 0.4}px ${s.platePad * k}px` : undefined,
        borderRadius: s.plateOn ? s.plateRadius * k : undefined
      }}
    >
      {!word && <span style={{ color: s.color }}>Так </span>}
      {text}
    </span>
  )
}

export default function StylePresetRow({ style, onChange }: Props): React.JSX.Element {
  const [mine, setMine] = useState<UserPreset[]>(loadUserPresets)
  const [naming, setNaming] = useState<string | null>(null)

  const save = (): void => {
    if (naming !== null && naming.trim()) setMine(addUserPreset(mine, naming, style))
    setNaming(null)
  }

  const card = (id: string, label: string, preset: Partial<SubtitleStyle>, onRemove?: () => void): React.JSX.Element => (
    <div key={id} className={`preset-card${matchesPreset(style, preset) ? ' on' : ''}`}>
      <button className="preset-apply" onClick={() => onChange(presetPatch(preset))} aria-label={label}>
        <span className="preset-stage">
          <Sample style={preset} text={preset.mode === "word" || !preset.mode ? "слово" : "вот"} />
        </span>
        <span className="preset-name">{label}</span>
      </button>
      {onRemove && (
        <button className="preset-x" onClick={onRemove} title="Удалить пресет" aria-label="Удалить пресет">
          ×
        </button>
      )}
    </div>
  )

  return (
    <div className="preset-row" role="group" aria-label="Готовые стили">
      {PRESETS.map((p) => card(p.id, p.label, p.style))}
      {/* у пресетов из прежних версий новых полей нет: без умолчаний они остались бы от предыдущего стиля */}
      {mine.map((p) => card(p.id, p.label, normalizeStyle(p.style), () => setMine(removeUserPreset(mine, p.id))))}
      {naming === null ? (
        <button className="btn small preset-add" onClick={() => setNaming(`Свой ${mine.length + 1}`)} disabled={mine.length >= MAX_USER}>
          Сохранить свой
        </button>
      ) : (
        <span className="preset-name-form">
          <input
            type="text"
            value={naming}
            maxLength={24}
            autoFocus
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save()
              if (e.key === 'Escape') setNaming(null)
              e.stopPropagation()
            }}
            aria-label="Название пресета"
          />
          <button className="btn small primary" onClick={save}>
            Сохранить
          </button>
        </span>
      )}
    </div>
  )
}

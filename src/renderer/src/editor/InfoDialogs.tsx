/** «Справка»: горячие клавиши и «О программе». */
import { useEffect, useState } from 'react'
import type { AppInfo } from '../../../shared/types'
import { BrandMark } from '../BrandMark'

export const HOTKEYS: Array<[string, Array<[string, string]>]> = [
  [
    'Файл',
    [
      ['Ctrl+N', 'Новый проект'],
      ['Ctrl+O', 'Список проектов'],
      ['Ctrl+S', 'Сохранить'],
      ['Ctrl+Shift+S', 'Сохранить проект в файл'],
      ['Ctrl+I', 'Добавить медиа'],
      ['Ctrl+E', 'Экспорт видео'],
      ['Ctrl+W', 'Закрыть проект'],
      ['Ctrl+Q', 'Выход']
    ]
  ],
  [
    'Правка',
    [
      ['Ctrl+Z', 'Отменить'],
      ['Ctrl+Shift+Z, Ctrl+Y', 'Повторить'],
      ['S', 'Разрезать по курсору (выделенное или всё под курсором)'],
      ['Shift+S', 'Стоп-кадр на 3 с'],
      ['Ctrl+C / Ctrl+X', 'Копировать / вырезать'],
      ['Ctrl+V', 'Вставить в позицию курсора'],
      ['Ctrl+D', 'Дублировать'],
      ['Ctrl+J', 'Соединить куски'],
      ['Delete, Backspace', 'Удалить'],
      ['Shift+Delete', 'Удалить и сдвинуть следующие куски'],
      ['M', 'Метка на курсоре'],
      ['Ctrl+A', 'Выделить всё'],
      ['Тянуть выделенный кусок', 'Двигаются все выделенные; на занятое не заезжают'],
      ['Esc', 'Снять выделение'],
      ['Ctrl / Shift + щелчок', 'Добавить к выделению'],
      ['Тянуть от пустого места', 'Рамка выделения'],
      ['Правый щелчок по дорожке', 'Метка'],
      ['Правый щелчок по куску', 'Меню куска'],
      ['Линия громкости', 'Тянуть — уровень: середина 100%, верх 200%; правый щелчок — точка'],
      ['Рамка клипа', 'Середина — сдвинуть, края — границы (Alt — свободно)'],
      ['Двойной щелчок по рамке', 'Фокус на клипе (Esc — выйти)'],
      ['Правая кнопка по рамке', 'Переименовать, дублировать, экспортировать этот клип, удалить'],
      ['Delete (рамка выбрана)', 'Удалить рамку клипа'],
      ['Значки у дорожки', 'Скрыть, заглушить, закрепить, убрать; у выбранных дорожек — на все сразу'],
      ['Щелчок по шапке дорожки', 'Выбрать дорожку (Delete — удалить вместе с кусками)']
    ]
  ],
  [
    'Воспроизведение и вид',
    [
      ['Пробел', 'Играть / пауза'],
      ['← → или Б Ю (< >)', 'На кадр назад / вперёд (как кнопки у «Играть»)'],
      ['Shift + ← →', 'На секунду назад / вперёд'],
      ['Home / End', 'В начало / в конец'],
      ['Ctrl+= / Ctrl+−', 'Приблизить / отдалить таймлайн'],
      ['Shift+Z', 'Весь таймлайн'],
      ['Колесо', 'Прокрутка таймлайна по горизонтали'],
      ['Shift + колесо', 'Прокрутка дорожек по вертикали'],
      ['Ctrl + колесо', 'Масштаб таймлайна вокруг курсора'],
      ['Два пальца на тачпаде', 'Таймлайн по времени и по дорожкам; щипок — масштаб'],
      ['Зажатое колёсико мыши', 'Тащить таймлайн во все стороны'],
      ['Заголовок панели → на другую', 'Поменять панели местами (Вид → Сбросить раскладку)'],
      ['Край таймлайна → к центру', 'Боковая панель встаёт на всю высоту']
    ]
  ],
  [
    'Субтитры',
    [
      ['Кнопка «Субтитры»', 'Распознать речь выделенного видео'],
      ['Щелчок по слову на кадре', 'Правка слова: Enter — сохранить, Esc — отмена'],
      ['Tab / Shift+Tab в окошке', 'Следующее / предыдущее слово'],
      ['Пробел в тексте слова', 'Разделить слово'],
      ['Щелчок по дорожке слов', 'Выбрать слово и перейти к нему']
    ]
  ],
  [
    'Мышь на таймлайне',
    [
      ['Перетаскивание куска', 'Перенос; выше всех дорожек — новая дорожка'],
      ['Край куска', 'Обрезать начало или конец'],
      ['Alt при перетаскивании', 'Без привязки к краям и курсору'],
      ['Карточка эффекта', 'Щелчок по выделенному или перетащить на кусок'],
      ['Кнопка «Текст» / вкладка «Текст»', 'Надпись на курсор на 3 с'],
      ['Двойной щелчок в «Медиа»', 'В конец нижней видеодорожки']
    ]
  ]
]

export function HotkeysDialog({ onClose }: { onClose(): void }): React.JSX.Element {
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide" role="dialog" aria-label="Горячие клавиши">
        <div className="pane-head">
          <span>Горячие клавиши</span>
          <button className="btn icon small" onClick={onClose} aria-label="Закрыть">
            ×
          </button>
        </div>
        <div className="modal-body keys">
          {HOTKEYS.map(([group, rows]) => (
            <section key={group}>
              <h3 className="set-h">{group}</h3>
              <dl className="keys-grid">
                {rows.map(([k, v]) => (
                  <div key={k} className="keys-row">
                    <dt className="mono">{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

export function AboutDialog({ onClose }: { onClose(): void }): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => {
    void window.api.appInfo().then(setInfo, () => {})
  }, [])
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="О программе">
        <div className="pane-head">
          <span>О программе</span>
          <button className="btn icon small" onClick={onClose} aria-label="Закрыть">
            ×
          </button>
        </div>
        <div className="modal-body">
          <BrandMark size={56} style={{ color: 'var(--accent)', display: 'block', marginBottom: 10 }} />
          <p className="about-name">Бобина</p>
          <p className="dim">Монтаж, субтитры и нарезка роликов</p>
          <p className="mono dim">
            Версия {info?.version ?? '…'}
            {info && !info.packaged ? ' · режим разработки' : ''}
          </p>
          {info && (
            <button className="link" onClick={() => void window.api.openExternal(info.repo)}>
              {info.repo.replace('https://', '')}
            </button>
          )}
        </div>
        <div className="modal-actions">
          <button className="btn primary" onClick={onClose}>
            Закрыть
          </button>
        </div>
      </div>
    </div>
  )
}

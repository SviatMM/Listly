import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { TIME_PATTERN, wheelIndex } from './timeInput'
import type { TaskList } from './api'
import { capitalize, getMessages, intlLocale } from './i18n.ts'
import { getListIcon, Icon } from './icons'
import type { InterfaceLanguage } from './preferences'
import { addDaysIso, formatDisplayTime, formatShortDate, parseIsoDateParts } from './taskViews'

const DEFAULT_TIME = '09:00'

const DATE_FORMATTERS = {
  en: {
    month: new Intl.DateTimeFormat(intlLocale('en'), { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    full: new Intl.DateTimeFormat(intlLocale('en'), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
  },
  uk: {
    month: new Intl.DateTimeFormat(intlLocale('uk'), { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    full: new Intl.DateTimeFormat(intlLocale('uk'), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
  },
}

type MonthCursor = { year: number; month: number }

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function makeUtcDate(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0)
  date.setUTCFullYear(year, monthIndex, day)
  return date
}

function toIsoDate(year: number, monthIndex: number, day: number): string {
  const date = makeUtcDate(year, monthIndex, day)
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
}

function getInitialMonth(value: string, todayIso: string): MonthCursor {
  const parts = parseIsoDateParts(value) ?? parseIsoDateParts(todayIso)
  if (parts) return { year: parts.year, month: parts.month - 1 }
  const now = new Date()
  return { year: now.getFullYear(), month: now.getMonth() }
}

function shiftMonth(cursor: MonthCursor, offset: number): MonthCursor {
  const date = makeUtcDate(cursor.year, cursor.month + offset, 1)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() }
}

function buildMonthCells(cursor: MonthCursor, lang: InterfaceLanguage): Array<{ iso: string; day: number; label: string } | null> {
  const firstDay = makeUtcDate(cursor.year, cursor.month, 1)
  const leadingBlanks = (firstDay.getUTCDay() + 6) % 7
  const daysInMonth = makeUtcDate(cursor.year, cursor.month + 1, 0).getUTCDate()
  const fullFmt = DATE_FORMATTERS[lang].full
  const cells: Array<{ iso: string; day: number; label: string } | null> = Array.from(
    { length: leadingBlanks },
    () => null,
  )
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = makeUtcDate(cursor.year, cursor.month, day)
    cells.push({
      iso: toIsoDate(cursor.year, cursor.month, day),
      day,
      label: capitalize(fullFmt.format(date), lang),
    })
  }
  return cells
}

function usePopoverDismiss(
  open: boolean,
  disabled: boolean,
  wrapRef: RefObject<HTMLDivElement | null>,
  triggerRef: RefObject<HTMLButtonElement | null>,
  setOpen: (open: boolean) => void,
  onEscape?: () => void,
) {
  const cancelEdit = useEffectEvent(() => onEscape?.())
  useEffect(() => {
    if (open && disabled) setOpen(false)
  }, [open, disabled, setOpen])

  useEffect(() => {
    if (!open) return
    const wrap = wrapRef.current
    const dialog = wrap?.closest('dialog')
    function dismiss() { setOpen(false) }
    function outside(event: Event) {
      if (event.target instanceof Node && !wrap?.contains(event.target)) dismiss()
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancelEdit()
      dismiss()
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    dialog?.addEventListener('keydown', escape, true)
    dialog?.addEventListener('close', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      dialog?.removeEventListener('keydown', escape, true)
      dialog?.removeEventListener('close', dismiss)
    }
  }, [open, wrapRef, triggerRef, setOpen])
}

export function ListRowControl({
  lists,
  value,
  disabled = false,
  lang = 'en',
  onChange,
}: {
  lists: TaskList[]
  value: number
  disabled?: boolean
  lang?: InterfaceLanguage
  onChange: (listId: number) => void
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const t = getMessages(lang).picker
  const selected = lists.find(list => list.id === value) ?? lists[0]
  const selectedName = selected?.name ?? 'Inbox'

  usePopoverDismiss(open, disabled, wrapRef, triggerRef, setOpen)

  if (lists.length <= 1) {
    return (
      <div className="prop-row is-readonly">
        <span className="prop-label">
          <Icon name={getListIcon(selectedName)} size={17} />
          {t.list}
        </span>
        <span className="prop-value">{selectedName}</span>
      </div>
    )
  }

  return (
    <div ref={wrapRef} className="prop-row-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="prop-row"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="prop-label">
          <Icon name={getListIcon(selectedName)} size={17} />
          {t.list}
        </span>
        <span className="prop-value">
          {selectedName}
          <Icon name="chevronDown" size={16} />
        </span>
      </button>
      {open && !disabled && (
        <div className="picker-popover list-popover" role="listbox" aria-label={t.chooseList}>
          {lists.map(list => {
            const isSelected = list.id === selected?.id
            return (
              <button
                key={list.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`list-option${isSelected ? ' is-selected' : ''}`}
                onClick={() => {
                  onChange(list.id)
                  setOpen(false)
                  triggerRef.current?.focus()
                }}
              >
                <Icon name={getListIcon(list.name)} size={16} />
                <span>{list.name}</span>
                {isSelected && <Icon name="check" size={15} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function DatePickerRow({
  value,
  todayIso,
  disabled = false,
  lang = 'en',
  onChange,
}: {
  value: string
  todayIso: string
  disabled?: boolean
  lang?: InterfaceLanguage
  onChange: (isoDate: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [viewMonth, setViewMonth] = useState<MonthCursor>(() => getInitialMonth(value, todayIso))
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const m = getMessages(lang)
  const t = m.picker

  usePopoverDismiss(open, disabled, wrapRef, triggerRef, setOpen)

  const tomorrowIso = addDaysIso(todayIso, 1)
  const nextWeekIso = addDaysIso(todayIso, 7)
  const monthLabel = capitalize(DATE_FORMATTERS[lang].month.format(makeUtcDate(viewMonth.year, viewMonth.month, 1)), lang)
  const cells = buildMonthCells(viewMonth, lang)

  function toggleOpen() {
    if (!open) setViewMonth(getInitialMonth(value, todayIso))
    setOpen(prev => !prev)
  }

  function selectDate(nextIso: string) {
    onChange(nextIso)
    setOpen(false)
    triggerRef.current?.focus()
  }

  return (
    <div ref={wrapRef} className={`prop-row-wrap${value && !disabled ? ' has-clear' : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className="prop-row"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggleOpen}
      >
        <span className="prop-label">
          <Icon name="calendar" size={17} />
          {t.dueDate}
        </span>
        <span className="prop-value">
          {value ? formatShortDate(value, todayIso, lang) : t.noDate}
          <Icon name="chevronDown" size={16} />
        </span>
      </button>
      {value && !disabled && (
        <button
          type="button"
          className="prop-clear"
          aria-label={t.clearDueDate}
          onClick={() => selectDate('')}
        >
          <Icon name="close" size={14} />
        </button>
      )}
      {open && !disabled && (
        <div className="picker-popover date-popover" role="dialog" aria-label={t.chooseDueDate}>
          <div className="picker-presets">
            <button
              type="button"
              className={`picker-preset${value === todayIso ? ' is-active' : ''}`}
              onClick={() => selectDate(todayIso)}
            >
              {t.today}
            </button>
            <button
              type="button"
              className={`picker-preset${value === tomorrowIso ? ' is-active' : ''}`}
              onClick={() => selectDate(tomorrowIso)}
            >
              {t.tomorrow}
            </button>
            <button
              type="button"
              className={`picker-preset${value === nextWeekIso ? ' is-active' : ''}`}
              onClick={() => selectDate(nextWeekIso)}
            >
              {t.nextWeek}
            </button>
            <button
              type="button"
              className="picker-preset"
              onClick={() => selectDate('')}
            >
              {t.clear}
            </button>
          </div>
          <div className="cal-header">
            <button
              type="button"
              className="icon-button"
              aria-label={t.previousMonth}
              onClick={() => setViewMonth(prev => shiftMonth(prev, -1))}
            >
              <Icon name="chevronLeft" size={16} />
            </button>
            <span>{monthLabel}</span>
            <button
              type="button"
              className="icon-button"
              aria-label={t.nextMonth}
              onClick={() => setViewMonth(prev => shiftMonth(prev, 1))}
            >
              <Icon name="chevronRight" size={16} />
            </button>
          </div>
          <div className="cal-grid" role="group" aria-label={monthLabel}>
            {m.dates.weekdaysShort.map(dayName => (
              <span key={dayName} className="cal-weekday" aria-hidden="true">
                {dayName}
              </span>
            ))}
            {cells.map((cell, index) => {
              if (!cell) {
                return <span key={`empty-${index}`} className="cal-day is-empty" aria-hidden="true" />
              }
              const isSelected = cell.iso === value
              const isToday = cell.iso === todayIso
              const className = [
                'cal-day',
                isToday && 'is-today',
                isSelected && 'is-selected',
              ]
                .filter(Boolean)
                .join(' ')
              return (
                <button
                  key={cell.iso}
                  type="button"
                  className={className}
                  aria-pressed={isSelected}
                  aria-label={cell.label}
                  onClick={() => selectDate(cell.iso)}
                >
                  {cell.day}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function TimeWheel({ label, value, max, onChange }: {
  label: string
  value: number
  max: number
  onChange: (next: number) => void
}) {
  const wheel = useRef<HTMLDivElement>(null)
  const fromScroll = useRef<number | null>(null)

  useLayoutEffect(() => {
    const node = wheel.current!
    const step = node.firstElementChild?.clientHeight ?? 0
    // Only external edits should reposition the wheel during a touch gesture.
    if (step > 0 && fromScroll.current !== value) node.scrollTop = value * step
    fromScroll.current = null
  }, [value])

  useEffect(() => {
    const node = wheel.current!
    let lastTurn = -Infinity
    let remainder = 0
    function turn(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY) return
      const step = node.firstElementChild?.clientHeight ?? 0
      const index = wheelIndex(node.scrollTop, step, max)
      if (index === null) return
      event.preventDefault()
      // One short notch advances a row. Accumulate trackpad bursts instead
      // of treating each tiny event as a separate notch.
      const direction = Math.sign(event.deltaY)
      if (event.timeStamp - lastTurn > 100 || event.deltaMode !== 0) {
        remainder = direction * step
      } else {
        remainder += event.deltaY
      }
      lastTurn = event.timeStamp
      if (Math.abs(remainder) >= step) {
        node.scrollTop = (index + Math.sign(remainder)) * step
        remainder %= step
      }
    }
    node.addEventListener('wheel', turn, { passive: false })
    return () => node.removeEventListener('wheel', turn)
  }, [max])

  function select(next: number) {
    onChange(Math.min(max, Math.max(0, next)))
  }

  return (
    <div
      className="time-wheel"
      ref={wheel}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={pad2(value)}
      onScroll={event => {
        const node = event.currentTarget
        const next = wheelIndex(node.scrollTop, node.firstElementChild?.clientHeight ?? 0, max)
        if (next !== null && next !== value) {
          fromScroll.current = next
          select(next)
        }
      }}
      onKeyDown={event => {
        switch (event.key) {
          case 'ArrowUp': select(value + 1); break
          case 'ArrowDown': select(value - 1); break
          case 'Home': select(0); break
          case 'End': select(max); break
          default: return
        }
        event.preventDefault()
      }}
    >
      {Array.from({ length: max + 1 }, (_, n) => (
        <span key={n} aria-hidden="true" className={value === n ? 'selected' : undefined}
          onClick={() => select(n)}>
          {pad2(n)}
        </span>
      ))}
    </div>
  )
}

export function TimePickerRow({
  value,
  hasDate,
  use24,
  disabled = false,
  lang = 'en',
  onChange,
}: {
  value: string
  hasDate: boolean
  use24: boolean
  disabled?: boolean
  lang?: InterfaceLanguage
  onChange: (time: string) => void
}) {
  const [open, setOpen] = useState(false)
  const beforeOpen = useRef(value)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const m = getMessages(lang)
  const t = m.picker
  const invalid = !!value && !TIME_PATTERN.test(value)
  const [hour, minute] = (invalid || !value ? DEFAULT_TIME : value).split(':').map(Number)

  usePopoverDismiss(open, disabled, wrapRef, triggerRef, setOpen, () => onChange(beforeOpen.current))

  function toggleOpen() {
    if (!open) beforeOpen.current = value
    setOpen(prev => !prev)
  }

  function selectAndClose(nextTime: string) {
    onChange(nextTime)
    setOpen(false)
    triggerRef.current?.focus()
  }

  function applyDraft() {
    if (!invalid) selectAndClose(value || DEFAULT_TIME)
  }

  return (
    <div ref={wrapRef} className={`prop-row-wrap${value && !disabled ? ' has-clear' : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className="prop-row"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggleOpen}
      >
        <span className="prop-label">
          <Icon name="clock" size={17} />
          {t.time}
        </span>
        <span className="prop-value">
          {invalid ? t.invalidTime : value ? formatDisplayTime(value, use24) : t.noTime}
          <Icon name="chevronDown" size={16} />
        </span>
      </button>
      {value && !disabled && (
        <button
          type="button"
          className="prop-clear"
          aria-label={t.clearTime}
          onClick={() => selectAndClose('')}
        >
          <Icon name="close" size={14} />
        </button>
      )}
      {open && !disabled && (
        <div className="picker-popover time-popover" role="dialog" aria-label={t.chooseTime}>
          {!hasDate && (
            <p className="picker-hint">{t.setDateFirstHint}</p>
          )}
          <div className="time-wheels">
            <TimeWheel label={t.hour} value={hour} max={23} onChange={next => onChange(pad2(next) + ':' + pad2(minute))} />
            <span aria-hidden="true">:</span>
            <TimeWheel label={t.minute} value={minute} max={59} onChange={next => onChange(pad2(hour) + ':' + pad2(next))} />
          </div>
          <div className="time-manual">
            <input
              type="text"
              inputMode="numeric"
              placeholder={t.exactTimePlaceholder}
              aria-label={t.exactTimeAria}
              aria-invalid={invalid}
              aria-describedby={invalid ? 'time-error' : undefined}
              value={value}
              onFocus={event => event.currentTarget.select()}
              onChange={event => {
                const next = event.target.value.replace(/^(\d{2})(\d{1,2})$/, '$1:$2')
                onChange(next)
              }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  applyDraft()
                }
              }}
            />
            <button type="button" className="picker-preset" onClick={() => selectAndClose('')}>
              {t.clear}
            </button>
            <button type="button" className="picker-preset" onClick={applyDraft}>
              {t.apply}
            </button>
          </div>
          {invalid && <p id="time-error" role="alert">{m.time.invalidFormat}</p>}
        </div>
      )}
    </div>
  )
}

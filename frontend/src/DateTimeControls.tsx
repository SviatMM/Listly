import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { TaskList } from './api'
import { getListIcon, Icon } from './icons'
import { addDaysIso, formatDisplayTime, formatShortDate, parseIsoDateParts } from './taskViews'

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
const DEFAULT_TIME = '09:00'

const MONTH_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})
const FULL_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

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

function buildMonthCells(cursor: MonthCursor): Array<{ iso: string; day: number; label: string } | null> {
  const firstDay = makeUtcDate(cursor.year, cursor.month, 1)
  const leadingBlanks = (firstDay.getUTCDay() + 6) % 7
  const daysInMonth = makeUtcDate(cursor.year, cursor.month + 1, 0).getUTCDate()
  const cells: Array<{ iso: string; day: number; label: string } | null> = Array.from(
    { length: leadingBlanks },
    () => null,
  )
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = makeUtcDate(cursor.year, cursor.month, day)
    cells.push({
      iso: toIsoDate(cursor.year, cursor.month, day),
      day,
      label: FULL_DATE_FORMATTER.format(date),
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
) {
  useEffect(() => {
    if (open && disabled) setOpen(false)
  }, [open, disabled, setOpen])

  useEffect(() => {
    if (!open) return
    function handleOutsidePointer(event: PointerEvent) {
      if (event.target instanceof Node && !wrapRef.current?.contains(event.target)) {
        setOpen(false)
      }
    }
    function handleEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    const wrap = wrapRef.current
    document.addEventListener('pointerdown', handleOutsidePointer)
    wrap?.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer)
      wrap?.removeEventListener('keydown', handleEscape)
    }
  }, [open, wrapRef, triggerRef, setOpen])
}

export function ListRowControl({
  lists,
  value,
  disabled = false,
  onChange,
}: {
  lists: TaskList[]
  value: number
  disabled?: boolean
  onChange: (listId: number) => void
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const selected = lists.find(list => list.id === value) ?? lists[0]
  const selectedName = selected?.name ?? 'Inbox'

  usePopoverDismiss(open, disabled, wrapRef, triggerRef, setOpen)

  if (lists.length <= 1) {
    return (
      <div className="prop-row is-readonly">
        <span className="prop-label">
          <Icon name={getListIcon(selectedName)} size={17} />
          List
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
        aria-label="List"
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="prop-label">
          <Icon name={getListIcon(selectedName)} size={17} />
          List
        </span>
        <span className="prop-value">
          {selectedName}
          <Icon name="chevronDown" size={16} />
        </span>
      </button>
      {open && !disabled && (
        <div className="picker-popover list-popover" role="listbox" aria-label="Choose list">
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
  onChange,
}: {
  value: string
  todayIso: string
  disabled?: boolean
  onChange: (isoDate: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [viewMonth, setViewMonth] = useState<MonthCursor>(() => getInitialMonth(value, todayIso))
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  usePopoverDismiss(open, disabled, wrapRef, triggerRef, setOpen)

  const tomorrowIso = addDaysIso(todayIso, 1)
  const nextWeekIso = addDaysIso(todayIso, 7)
  const monthLabel = MONTH_FORMATTER.format(makeUtcDate(viewMonth.year, viewMonth.month, 1))
  const cells = buildMonthCells(viewMonth)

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
        aria-label="Due date"
        onClick={toggleOpen}
      >
        <span className="prop-label">
          <Icon name="calendar" size={17} />
          Due date
        </span>
        <span className="prop-value">
          {value ? formatShortDate(value, todayIso) : 'No date'}
          <Icon name="chevronDown" size={16} />
        </span>
      </button>
      {value && !disabled && (
        <button
          type="button"
          className="prop-clear"
          aria-label="Clear due date"
          onClick={() => selectDate('')}
        >
          <Icon name="close" size={14} />
        </button>
      )}
      {open && !disabled && (
        <div className="picker-popover date-popover" role="dialog" aria-label="Choose due date">
          <div className="picker-presets">
            <button
              type="button"
              className={`picker-preset${value === todayIso ? ' is-active' : ''}`}
              onClick={() => selectDate(todayIso)}
            >
              Today
            </button>
            <button
              type="button"
              className={`picker-preset${value === tomorrowIso ? ' is-active' : ''}`}
              onClick={() => selectDate(tomorrowIso)}
            >
              Tomorrow
            </button>
            <button
              type="button"
              className={`picker-preset${value === nextWeekIso ? ' is-active' : ''}`}
              onClick={() => selectDate(nextWeekIso)}
            >
              Next week
            </button>
            <button
              type="button"
              className="picker-preset"
              onClick={() => selectDate('')}
            >
              Clear
            </button>
          </div>
          <div className="cal-header">
            <button
              type="button"
              className="icon-button"
              aria-label="Previous month"
              onClick={() => setViewMonth(prev => shiftMonth(prev, -1))}
            >
              <Icon name="chevronLeft" size={16} />
            </button>
            <span>{monthLabel}</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Next month"
              onClick={() => setViewMonth(prev => shiftMonth(prev, 1))}
            >
              <Icon name="chevronRight" size={16} />
            </button>
          </div>
          <div className="cal-grid" role="group" aria-label={monthLabel}>
            {WEEKDAYS.map(dayName => (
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

  useLayoutEffect(() => {
    const node = wheel.current!
    const step = node.firstElementChild!.clientHeight
    // Align keyboard and typed changes without interrupting touch momentum.
    if (Math.round(node.scrollTop / step) !== value) node.scrollTop = value * step
  }, [value])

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
        const next = Math.round(node.scrollTop / node.firstElementChild!.clientHeight)
        if (next !== value) select(next)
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
  disabled = false,
  onChange,
}: {
  value: string
  hasDate: boolean
  disabled?: boolean
  onChange: (time: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [draftTime, setDraftTime] = useState(value || DEFAULT_TIME)
  const [typed, setTyped] = useState<string | null>(null)
  const [hour, minute] = draftTime.split(':').map(Number)
  const [draftError, setDraftError] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  usePopoverDismiss(open, disabled, wrapRef, triggerRef, setOpen)

  function toggleOpen() {
    if (!open) {
      setDraftTime(value || DEFAULT_TIME)
      setTyped(null)
      setDraftError('')
    }
    setOpen(prev => !prev)
  }

  function selectAndClose(nextTime: string) {
    onChange(nextTime)
    setDraftError('')
    setOpen(false)
    triggerRef.current?.focus()
  }

  function changeWheel(part: number, next: number) {
    setTyped(null)
    setDraftError('')
    setDraftTime(previous => {
      const parts = previous.split(':')
      parts[part] = pad2(next)
      return parts.join(':')
    })
  }

  function applyDraft() {
    const time = typed ?? draftTime
    if (!TIME_PATTERN.test(time)) {
      setDraftError('Enter HH:MM from 00:00 to 23:59.')
      return
    }
    selectAndClose(time)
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
        aria-label="Time"
        onClick={toggleOpen}
      >
        <span className="prop-label">
          <Icon name="clock" size={17} />
          Time
        </span>
        <span className="prop-value">
          {value ? formatDisplayTime(value) : 'No time'}
          <Icon name="chevronDown" size={16} />
        </span>
      </button>
      {value && !disabled && (
        <button
          type="button"
          className="prop-clear"
          aria-label="Clear time"
          onClick={() => selectAndClose('')}
        >
          <Icon name="close" size={14} />
        </button>
      )}
      {open && !disabled && (
        <div className="picker-popover time-popover" role="dialog" aria-label="Choose time">
          {!hasDate && (
            <p className="picker-hint">Set a due date before saving a time.</p>
          )}
          <div className="time-wheels">
            <TimeWheel label="Hour" value={hour} max={23} onChange={next => changeWheel(0, next)} />
            <span aria-hidden="true">:</span>
            <TimeWheel label="Minute" value={minute} max={59} onChange={next => changeWheel(1, next)} />
          </div>
          <div className="time-manual">
            <input
              type="text"
              inputMode="numeric"
              placeholder="HH:MM"
              aria-label="Exact time (HH:MM)"
              aria-invalid={!!draftError}
              aria-describedby={draftError ? 'time-error' : undefined}
              value={typed ?? draftTime}
              onFocus={event => event.currentTarget.select()}
              onChange={event => {
                const next = event.target.value.replace(/^(\d{2})(\d{1,2})$/, '$1:$2')
                setTyped(next)
                if (TIME_PATTERN.test(next)) setDraftTime(next)
                setDraftError('')
              }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  applyDraft()
                }
              }}
            />
            <button type="button" className="picker-preset" onClick={() => selectAndClose('')}>
              Clear
            </button>
            <button type="button" className="picker-preset" onClick={applyDraft}>
              Apply
            </button>
          </div>
          {draftError && <p id="time-error" role="alert">{draftError}</p>}
        </div>
      )}
    </div>
  )
}

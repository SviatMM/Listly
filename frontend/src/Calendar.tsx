import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { Todo } from './api'
import { getMessages } from './i18n.ts'
import { Icon } from './icons'
import type { InterfaceLanguage } from './preferences'
import { addDaysIso, formatDisplayTime, formatHeaderDate, selectWeek } from './taskViews'
import './calendar.css'

const compactWidth = window.matchMedia('(max-width: 820px)')

function subscribeWidth(onChange: () => void) {
  compactWidth.addEventListener('change', onChange)
  return () => compactWidth.removeEventListener('change', onChange)
}

function hourLabel(hour: number, use24: boolean) {
  if (use24) return String(hour).padStart(2, '0') + ':00'
  return (hour % 12 || 12) + (hour < 12 ? ' AM' : ' PM')
}

export function Calendar({ todos, today, listId, use24, anchor, setAnchor, lang = 'en' }: {
  todos: Todo[]
  today: string
  listId: number | null
  use24: boolean
  anchor?: string
  setAnchor: (date?: string) => void
  lang?: InterfaceLanguage
}) {
  const m = getMessages(lang)
  const t = m.calendar
  const weekdays = m.dates.weekdaysCal
  const week = selectWeek(todos, anchor ?? today, listId, lang)
  const agenda = useSyncExternalStore(subscribeWidth, () => compactWidth.matches)
  const grid = useRef<HTMLDivElement>(null)
  const current = week.days.findIndex(day => day.date === today)
  useEffect(() => {
    const el = grid.current
    if (!el || agenda) return
    const width = el.querySelector('.week-day')?.clientWidth ?? 0
    el.scrollLeft = current < 0 ? 0 : width * current - (el.clientWidth - width - 56) / 2
  }, [agenda, current, week.start])

  function dayLabel(date: string, index: number) {
    return (
      <div key={date} className="week-day" aria-current={date === today ? 'date' : undefined}>
        {weekdays[index]}<time dateTime={date}>{Number(date.slice(-2))}</time>
      </div>
    )
  }

  function card(task: Todo, offset = 0) {
    const time = task.due_time && formatDisplayTime(task.due_time, use24)
    return (
      <li key={task.id} className="deadline" title={task.title} style={{ marginTop: offset }}>
        <strong>{task.title}</strong>
        {time ? <time dateTime={task.due_date + 'T' + task.due_time}>{time}</time> : agenda && <span>{t.allDay}</span>}
      </li>
    )
  }

  return (
    <section aria-label={t.sectionAria}>
      <header className="workspace-header week-header">
        <div className="workspace-title-block" aria-live="polite">
          <h1 tabIndex={-1}>{week.title}</h1>
          <p className="workspace-subtitle">{t.weekSubtitle(week.number, week.year)}</p>
        </div>
        <button type="button" className="secondary-button" onClick={() => {
          setAnchor(undefined)
          grid.current?.querySelector('[aria-current="date"]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
        }}>{t.today}</button>
        <button type="button" aria-label={t.previousWeek} onClick={() => setAnchor(addDaysIso(week.start, -7))}>
          <Icon name="chevronLeft" />
        </button>
        <button type="button" aria-label={t.nextWeek} onClick={() => setAnchor(addDaysIso(week.start, 7))}>
          <Icon name="chevronRight" />
        </button>
      </header>
      <div className={agenda ? 'week-agenda' : 'week-scroll'} ref={grid} role="region"
        aria-label={t.deadlinesByDay} tabIndex={agenda ? undefined : 0}>
        {agenda ? week.days.map((day, index) => (
          <div className="agenda-day" key={day.date}>
            {dayLabel(day.date, index)}
            <ul aria-label={formatHeaderDate(day.date, lang)}>
              {day.allDay.map(task => card(task))}
              {day.timed.map(({ task }) => card(task))}
            </ul>
          </div>
        )) : <div className="week-grid">
          <div className="week-band week-days">
            <span />
            {week.days.map(({ date }, index) => dayLabel(date, index))}
          </div>
          {week.hasAllDay && (
            <div className="week-band all-day">
              <span>{t.allDay}</span>
              {week.days.map(day => (
                <ul aria-label={t.allDayAria(formatHeaderDate(day.date, lang))} key={day.date}>
                  {day.allDay.map(task => card(task))}
                </ul>
              ))}
            </div>
          )}
          <div className="week-band schedule">
            <div className="hour-labels" aria-hidden="true">
              {[...week.hours, week.endHour].map(hour => <span key={hour}>{hourLabel(hour % 24, use24)}</span>)}
            </div>
            {week.days.map(day => {
              let bottom = 0
              return (
                <ul aria-label={formatHeaderDate(day.date, lang)} key={day.date}>
                  {day.timed.map(({ task, minutes }) => {
                    // 36 px per hour. Stack close deadlines only in their own day.
                    const top = Math.max(bottom, (minutes - week.hours[0] * 60) * 0.6)
                    const gap = top - bottom
                    bottom = top + 47
                    return card(task, gap)
                  })}
                </ul>
              )
            })}
          </div>
        </div>}
      </div>
    </section>
  )
}

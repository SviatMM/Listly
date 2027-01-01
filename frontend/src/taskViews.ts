import type { TaskList, Todo } from './api'
import { capitalize, getMessages, intlLocale } from './i18n.ts'
import type { InterfaceLanguage } from './preferences'
import { TIME_PATTERN } from './timeInput.ts'

export type NavView = 'all' | 'completed' | 'trash' | `list:${number}`
export type TaskFilter = 'all' | 'today' | 'upcoming' | 'overdue' | 'undated'

export type UpcomingGroup = {
  date: string
  label: string
  tasks: Todo[]
}

export type SidebarCounts = {
  all: number
  completed: number
  trash: number
  byList: Record<number, number>
}

type IsoDateParts = {
  year: number
  month: number
  day: number
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/

const FORMATTERS = {
  en: buildDateFormatters('en'),
  uk: buildDateFormatters('uk'),
}

function buildDateFormatters(lang: InterfaceLanguage) {
  const locale = intlLocale(lang)
  return {
    headerDate: new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }),
    shortMonthDay: new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }),
    shortMonthDayYear: new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }),
    longMonthDay: new Intl.DateTimeFormat(locale, {
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }),
    fullDay: new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }),
    fullDayYear: new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }),
  }
}

export function buildUtcDate(year: number, month: number, day: number): Date {
  const date = new Date(Date.UTC(year, month - 1, day))
  // Keep years 0000-0099 literal instead of mapping them to 1900-1999.
  date.setUTCFullYear(year, month - 1, day)
  return date
}

export function formatUtcParts(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function isActiveOpen(task: Todo): boolean {
  return task.deleted_at === null && task.status === 'open'
}

function compareByTimeThenNewest(a: Todo, b: Todo): number {
  if (a.due_time !== b.due_time) {
    if (a.due_time === null) return 1
    if (b.due_time === null) return -1
    return a.due_time < b.due_time ? -1 : 1
  }
  return b.id - a.id
}

export function getLocalIsoDate(now = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, '0')
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function getLocalIsoTime(now = new Date()): string {
  const hours = String(now.getHours()).padStart(2, '0')
  const minutes = String(now.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

export function getLocalTimezone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof tz === 'string' && tz.trim().length > 0 && tz.trim().length <= 64 ? tz.trim() : undefined
  } catch {
    return undefined
  }
}

export function parseIsoDateParts(isoDate: string): IsoDateParts | null {
  const match = ISO_DATE_PATTERN.exec(isoDate)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = buildUtcDate(year, month, day)

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

export function addDaysIso(isoDate: string, days: number): string {
  const parts = parseIsoDateParts(isoDate)
  if (!parts) {
    throw new RangeError(`Invalid ISO date: ${isoDate}`)
  }
  if (!Number.isInteger(days)) {
    throw new RangeError(`Day offset must be an integer: ${days}`)
  }
  return formatUtcParts(buildUtcDate(parts.year, parts.month, parts.day + days))
}

export function formatHeaderDate(todayIso: string, lang: InterfaceLanguage = 'en'): string {
  const parts = parseIsoDateParts(todayIso)
  if (!parts) return todayIso
  return capitalize(FORMATTERS[lang].headerDate.format(buildUtcDate(parts.year, parts.month, parts.day)), lang)
}

export function formatShortDate(isoDate: string, todayIso: string, lang: InterfaceLanguage = 'en'): string {
  const dateParts = parseIsoDateParts(isoDate)
  const todayParts = parseIsoDateParts(todayIso)
  if (!dateParts || !todayParts) return isoDate

  const fmt = FORMATTERS[lang]
  const t = getMessages(lang).dates
  const date = buildUtcDate(dateParts.year, dateParts.month, dateParts.day)
  if (isoDate === todayIso) {
    return t.todayShort(fmt.shortMonthDay.format(date))
  }
  if (isoDate === addDaysIso(todayIso, 1)) {
    return t.tomorrowShort(fmt.shortMonthDay.format(date))
  }
  if (dateParts.year === todayParts.year) {
    return fmt.shortMonthDay.format(date)
  }
  return fmt.shortMonthDayYear.format(date)
}

export function formatUpcomingHeading(isoDate: string, todayIso: string, lang: InterfaceLanguage = 'en'): string {
  const dateParts = parseIsoDateParts(isoDate)
  const todayParts = parseIsoDateParts(todayIso)
  if (!dateParts || !todayParts) return isoDate

  const fmt = FORMATTERS[lang]
  const t = getMessages(lang).dates
  const date = buildUtcDate(dateParts.year, dateParts.month, dateParts.day)
  const sameYear = dateParts.year === todayParts.year

  if (isoDate === addDaysIso(todayIso, 1)) {
    const dayLabel = sameYear
      ? fmt.longMonthDay.format(date)
      : fmt.shortMonthDayYear.format(date)
    return t.tomorrowHeading(dayLabel)
  }

  return capitalize(sameYear ? fmt.fullDay.format(date) : fmt.fullDayYear.format(date), lang)
}

export function formatDisplayTime(dueTime: string, use24 = false): string {
  if (use24) return dueTime
  const match = TIME_PATTERN.exec(dueTime)
  if (!match) return dueTime

  const hour24 = Number(match[1])
  const minute = match[2]
  const period = hour24 >= 12 ? 'PM' : 'AM'
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12
  return `${hour12}:${minute} ${period}`
}

export function describeCandidate(
  task: Todo,
  listName: string,
  todayIso: string,
  use24 = false,
  lang: InterfaceLanguage = 'en',
): string {
  const t = getMessages(lang).dates
  return [
    '#' + task.id + ' ' + task.title,
    task.description,
    listName,
    task.due_date ? formatShortDate(task.due_date, todayIso, lang) : t.noDueDate,
    task.due_time && formatDisplayTime(task.due_time, use24),
    task.status === 'done' ? t.statusDone : t.statusOpen,
  ].filter(Boolean).join(' · ')
}

export function isOverdue(task: Todo, todayIso: string): boolean {
  return isActiveOpen(task) && task.due_date !== null && task.due_date < todayIso
}

export function getListViewId(view: NavView): number | null {
  if (!view.startsWith('list:')) return null
  const rawId = view.slice('list:'.length)
  if (!POSITIVE_INT_PATTERN.test(rawId)) return null
  const id = Number(rawId)
  return Number.isSafeInteger(id) && id >= 1 ? id : null
}

export function computeSidebarCounts(
  todos: Todo[],
  lists: TaskList[],
): SidebarCounts {
  const byList: Record<number, number> = {}
  for (const list of lists) {
    byList[list.id] = 0
  }

  let all = 0
  let completed = 0
  let trash = 0

  for (const task of todos) {
    if (task.deleted_at !== null) {
      trash += 1
      continue
    }
    if (task.status === 'done') {
      completed += 1
      continue
    }

    all += 1
    if (Object.hasOwn(byList, task.list_id)) {
      byList[task.list_id] += 1
    }
  }

  return { all, completed, trash, byList }
}

export function selectTaskStream(todos: Todo[], view: NavView, todayIso: string, lang: InterfaceLanguage = 'en') {
  const scoped = todos.filter(task => viewIncludesTask(task, view))
  const today = scoped.filter(task => task.due_date === todayIso).sort(compareByTimeThenNewest)
  const upcoming = selectUpcomingGroups(scoped, todayIso, lang)
  const overdue = scoped.filter(task => isOverdue(task, todayIso)).sort((a, b) =>
    a.due_date!.localeCompare(b.due_date!) || compareByTimeThenNewest(a, b))
  const undated = scoped.filter(task => !task.due_date)
  const listId = getListViewId(view)
  const completedToday = todos.filter(task =>
    task.status === 'done' && !task.deleted_at && task.due_date === todayIso &&
    (view === 'all' || task.list_id === listId)
  ).sort(compareByTimeThenNewest)
  return { today, upcoming, overdue, undated, completedToday }
}

export function selectUpcomingGroups(todos: Todo[], todayIso: string, lang: InterfaceLanguage = 'en'): UpcomingGroup[] {
  const byDate = new Map<string, Todo[]>()

  for (const task of todos) {
    if (!isActiveOpen(task) || task.due_date === null || task.due_date <= todayIso) {
      continue
    }
    const existing = byDate.get(task.due_date)
    if (existing) {
      existing.push(task)
    } else {
      byDate.set(task.due_date, [task])
    }
  }

  const dates = Array.from(byDate.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return dates.map((date) => {
    const tasks = byDate.get(date) ?? []
    tasks.sort(compareByTimeThenNewest)
    return {
      date,
      label: formatUpcomingHeading(date, todayIso, lang),
      tasks,
    }
  })
}

export function viewIncludesTask(task: Todo, view: NavView): boolean {
  if (view === 'trash') {
    return task.deleted_at !== null
  }
  if (task.deleted_at !== null) {
    return false
  }
  if (view === 'completed') {
    return task.status === 'done'
  }
  if (view === 'all') {
    return task.status === 'open'
  }

  const listId = getListViewId(view)
  return listId !== null && task.status === 'open' && task.list_id === listId
}

// Use UTC only for date arithmetic. Deadlines are local wall-clock values, never instants.
export function selectWeek(todos: Todo[], anchor: string, listId: number | null, lang: InterfaceLanguage = 'en') {
  const start = addDaysIso(anchor, -((new Date(anchor).getUTCDay() + 6) % 7))
  const year = Number(addDaysIso(start, 3).slice(0, 4)) // ISO week belongs to its Thursday.
  const number = Math.ceil((Date.parse(addDaysIso(start, 3)) - Date.UTC(year, 0, 1) + 86400000) / 604800000)
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: addDaysIso(start, i),
    allDay: [] as Todo[],
    timed: [] as { task: Todo; minutes: number }[],
  }))
  let first = 8
  let endHour = 20
  for (const task of todos) {
    if (!isActiveOpen(task) || !task.due_date || (listId !== null && task.list_id !== listId)) continue
    const day = days.find(d => d.date === task.due_date)
    if (!day) continue
    if (!task.due_time) {
      day.allDay.push(task)
      continue
    }
    const [hour, minute] = task.due_time.split(':').map(Number)
    day.timed.push({ task, minutes: hour * 60 + minute })
    first = Math.min(first, hour - hour % 2)
    endHour = Math.max(endHour, hour - hour % 2 + 2)
  }
  for (const day of days) day.timed.sort((a, b) => a.minutes - b.minutes || a.task.id - b.task.id)
  const hours = Array.from({ length: (endHour - first) / 2 }, (_, i) => first + i * 2)
  const end = days[6].date
  const fmt = FORMATTERS[lang].longMonthDay
  const sameMonth = start.slice(0, 7) === end.slice(0, 7)
  const title = sameMonth
    ? (lang === 'uk'
      ? `${Number(start.slice(-2))} – ${fmt.format(new Date(end))}`
      : `${fmt.format(new Date(start))} – ${Number(end.slice(-2))}`)
    : `${fmt.format(new Date(start))} – ${fmt.format(new Date(end))}`
  return { start, title, number, year, days, hours, endHour, hasAllDay: days.some(day => day.allDay.length > 0) }
}

export function searchTasks(todos: Todo[], rawQuery: string): Todo[] {
  const query = rawQuery.normalize('NFC').trim().toLocaleLowerCase()
  if (!query) return []
  const rank = (task: Todo) => (task.deleted_at !== null ? 2 : task.status === 'done' ? 1 : 0)
  return todos
    .filter(task => {
      const title = task.title.normalize('NFC').toLocaleLowerCase()
      const desc = (task.description ?? '').normalize('NFC').toLocaleLowerCase()
      return title.includes(query) || desc.includes(query)
    })
    .sort((a, b) => rank(a) - rank(b) || b.id - a.id)
}

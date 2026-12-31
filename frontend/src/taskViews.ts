import type { TaskList, Todo } from './api'

export type NavView = 'all' | 'today' | 'upcoming' | 'completed' | 'trash' | `list:${number}`

export type UpcomingGroup = {
  date: string
  label: string
  tasks: Todo[]
}

export type SidebarCounts = {
  all: number
  today: number
  upcoming: number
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
const TIME_24H_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/

const headerDateFormatter = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
})

const shortMonthDayFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

const shortMonthDayYearFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

const longMonthDayFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
})

const fullDayFormatter = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
})

const fullDayYearFormatter = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

function buildUtcDate(year: number, month: number, day: number): Date {
  const date = new Date(Date.UTC(year, month - 1, day))
  // Keep years 0000-0099 literal instead of mapping them to 1900-1999.
  date.setUTCFullYear(year, month - 1, day)
  return date
}

function formatUtcParts(date: Date): string {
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

export function formatHeaderDate(todayIso: string): string {
  const parts = parseIsoDateParts(todayIso)
  if (!parts) return todayIso
  return headerDateFormatter.format(buildUtcDate(parts.year, parts.month, parts.day))
}

export function formatShortDate(isoDate: string, todayIso: string): string {
  const dateParts = parseIsoDateParts(isoDate)
  const todayParts = parseIsoDateParts(todayIso)
  if (!dateParts || !todayParts) return isoDate

  const date = buildUtcDate(dateParts.year, dateParts.month, dateParts.day)
  if (isoDate === todayIso) {
    return `Today, ${shortMonthDayFormatter.format(date)}`
  }
  if (isoDate === addDaysIso(todayIso, 1)) {
    return `Tomorrow, ${shortMonthDayFormatter.format(date)}`
  }
  if (dateParts.year === todayParts.year) {
    return shortMonthDayFormatter.format(date)
  }
  return shortMonthDayYearFormatter.format(date)
}

export function formatUpcomingHeading(isoDate: string, todayIso: string): string {
  const dateParts = parseIsoDateParts(isoDate)
  const todayParts = parseIsoDateParts(todayIso)
  if (!dateParts || !todayParts) return isoDate

  const date = buildUtcDate(dateParts.year, dateParts.month, dateParts.day)
  const sameYear = dateParts.year === todayParts.year

  if (isoDate === addDaysIso(todayIso, 1)) {
    const dayLabel = sameYear
      ? longMonthDayFormatter.format(date)
      : shortMonthDayYearFormatter.format(date)
    return `Tomorrow · ${dayLabel}`
  }

  return sameYear ? fullDayFormatter.format(date) : fullDayYearFormatter.format(date)
}

export function formatDisplayTime(dueTime: string): string {
  const match = TIME_24H_PATTERN.exec(dueTime)
  if (!match) return dueTime

  const hour24 = Number(match[1])
  const minute = match[2]
  const period = hour24 >= 12 ? 'PM' : 'AM'
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12
  return `${hour12}:${minute} ${period}`
}

export function describeCandidate(task: Todo, listName: string, todayIso: string): string {
  return [
    '#' + task.id + ' ' + task.title,
    task.description,
    listName,
    task.due_date ? formatShortDate(task.due_date, todayIso) : 'No due date',
    task.due_time && formatDisplayTime(task.due_time),
    task.status === 'done' ? 'Completed' : 'Open',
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
  todayIso: string,
): SidebarCounts {
  const byList: Record<number, number> = {}
  for (const list of lists) {
    byList[list.id] = 0
  }

  let all = 0
  let today = 0
  let upcoming = 0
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
    if (task.due_date === todayIso) {
      today += 1
    } else if (task.due_date !== null && task.due_date > todayIso) {
      upcoming += 1
    }

    if (Object.hasOwn(byList, task.list_id)) {
      byList[task.list_id] += 1
    }
  }

  return { all, today, upcoming, completed, trash, byList }
}

export function selectFlatTasks(todos: Todo[], view: NavView, todayIso: string): Todo[] {
  if (view === 'all') {
    return todos.filter(isActiveOpen)
  }
  if (view === 'today') {
    return todos.filter((task) => isActiveOpen(task) && task.due_date === todayIso)
  }
  if (view === 'upcoming') {
    return todos.filter(
      (task) => isActiveOpen(task) && task.due_date !== null && task.due_date > todayIso,
    )
  }
  if (view === 'completed') {
    return todos.filter((task) => task.deleted_at === null && task.status === 'done')
  }
  if (view === 'trash') {
    return todos.filter((task) => task.deleted_at !== null)
  }

  const listId = getListViewId(view)
  if (listId === null) return []
  return todos.filter((task) => isActiveOpen(task) && task.list_id === listId)
}

export function selectTodayTasks(
  todos: Todo[],
  todayIso: string,
): { open: Todo[]; completed: Todo[] } {
  const open: Todo[] = []
  const completed: Todo[] = []

  for (const task of todos) {
    if (task.deleted_at !== null || task.due_date !== todayIso) continue
    if (task.status === 'open') {
      open.push(task)
    } else {
      completed.push(task)
    }
  }

  open.sort(compareByTimeThenNewest)
  completed.sort(compareByTimeThenNewest)
  return { open, completed }
}

export function selectUpcomingGroups(todos: Todo[], todayIso: string): UpcomingGroup[] {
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
      label: formatUpcomingHeading(date, todayIso),
      tasks,
    }
  })
}

export function viewIncludesTask(task: Todo, view: NavView, todayIso: string): boolean {
  if (view === 'trash') {
    return task.deleted_at !== null
  }
  if (task.deleted_at !== null) {
    return false
  }
  if (view === 'completed') {
    return task.status === 'done'
  }
  if (view === 'today') {
    return task.due_date === todayIso
  }
  if (view === 'all') {
    return task.status === 'open'
  }
  if (view === 'upcoming') {
    return task.status === 'open' && task.due_date !== null && task.due_date > todayIso
  }

  const listId = getListViewId(view)
  return listId !== null && task.status === 'open' && task.list_id === listId
}

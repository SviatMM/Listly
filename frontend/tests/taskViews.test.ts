import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TaskList, Todo } from '../src/api.ts'
import {
  addDaysIso,
  computeSidebarCounts,
  describeCandidate,
  formatDisplayTime,
  formatHeaderDate,
  formatShortDate,
  formatUpcomingHeading,
  getListViewId,
  getLocalIsoDate,
  getLocalIsoTime,
  getLocalTimezone,
  isOverdue,
  parseIsoDateParts,
  searchTasks,
  selectTaskStream,
  selectWeek,
  selectUpcomingGroups,
  viewIncludesTask,
} from '../src/taskViews.ts'

function makeTodo(overrides: Partial<Todo> & { id: number }): Todo {
  return {
    title: `Task ${overrides.id}`,
    description: null,
    due_date: null,
    due_time: null,
    list_id: 1,
    status: 'open',
    deleted_at: null,
    version: 1,
    ...overrides,
  }
}

const SAMPLE_LISTS: TaskList[] = [
  { id: 1, name: 'Inbox' },
  { id: 2, name: 'Work' },
  { id: 3, name: 'Empty' },
]

describe('date helpers', () => {
  it('formats local date parts without UTC shifts', () => {
    const localDate = new Date(2026, 11, 31, 0, 15, 0)
    assert.equal(getLocalIsoDate(localDate), '2026-12-31')
    assert.equal(getLocalIsoDate(new Date(2027, 0, 5, 23, 59, 0)), '2027-01-05')
    assert.equal(getLocalIsoTime(localDate), '00:15')
    assert.equal(getLocalIsoTime(new Date(2027, 0, 5, 23, 59, 0)), '23:59')
    const tz = getLocalTimezone()
    assert.ok(tz === undefined || (typeof tz === 'string' && tz.length > 0 && tz.length <= 64))
  })

  it('parses strictly valid calendar dates and rejects invalid ones', () => {
    assert.deepEqual(parseIsoDateParts('2028-02-29'), { year: 2028, month: 2, day: 29 })
    assert.equal(parseIsoDateParts('2027-02-29'), null)
    assert.equal(parseIsoDateParts('2026-04-31'), null)
    assert.equal(parseIsoDateParts('2026-13-01'), null)
    assert.equal(parseIsoDateParts('2026-1-5'), null)
    assert.equal(parseIsoDateParts('not-a-date'), null)
  })

  it('adds days across month, year, and leap-day boundaries', () => {
    assert.equal(addDaysIso('2026-06-30', 1), '2026-07-01')
    assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01')
    assert.equal(addDaysIso('2027-01-01', -1), '2026-12-31')
    assert.equal(addDaysIso('2028-02-28', 1), '2028-02-29')
    assert.equal(addDaysIso('2028-02-29', 1), '2028-03-01')
    assert.equal(addDaysIso('2027-02-28', 1), '2027-03-01')
    assert.throws(() => addDaysIso('2027-02-29', 1), RangeError)
  })
})

describe('display formatting', () => {
  it('formats header, short dates, and upcoming headings', () => {
    assert.equal(formatHeaderDate('2026-06-10'), 'Wednesday, June 10')

    assert.equal(formatShortDate('2026-12-31', '2026-12-31'), 'Today, Dec 31')
    assert.equal(formatShortDate('2027-01-01', '2026-12-31'), 'Tomorrow, Jan 1')
    assert.equal(formatShortDate('2026-06-15', '2026-06-10'), 'Jun 15')
    assert.equal(formatShortDate('2027-01-03', '2026-12-31'), 'Jan 3, 2027')

    assert.equal(formatUpcomingHeading('2026-06-11', '2026-06-10'), 'Tomorrow · June 11')
    assert.equal(formatUpcomingHeading('2027-01-01', '2026-12-31'), 'Tomorrow · Jan 1, 2027')
    assert.equal(formatUpcomingHeading('2026-06-12', '2026-06-10'), 'Friday, June 12')
    assert.equal(formatUpcomingHeading('2027-01-03', '2026-12-31'), 'Sunday, January 3, 2027')
  })

  it('formats 24-hour times into 12-hour labels and preserves invalid input', () => {
    assert.equal(formatDisplayTime('00:00'), '12:00 AM')
    assert.equal(formatDisplayTime('00:05'), '12:05 AM')
    assert.equal(formatDisplayTime('09:05'), '9:05 AM')
    assert.equal(formatDisplayTime('12:00'), '12:00 PM')
    assert.equal(formatDisplayTime('15:30'), '3:30 PM')
    assert.equal(formatDisplayTime('23:59'), '11:59 PM')
    assert.equal(formatDisplayTime('24:00'), '24:00')
    assert.equal(formatDisplayTime('invalid'), 'invalid')
  })
})

describe('task selectors and counts', () => {
  const todayIso = '2026-12-31'
  const todos: Todo[] = [
    makeTodo({ id: 1, title: 'Undated inbox', list_id: 1 }),
    makeTodo({ id: 2, title: 'Overdue open', list_id: 1, due_date: '2026-12-30' }),
    makeTodo({ id: 3, title: 'Today timeless low', list_id: 1, due_date: todayIso }),
    makeTodo({ id: 4, title: 'Today 14:00', list_id: 2, due_date: todayIso, due_time: '14:00' }),
    makeTodo({ id: 5, title: 'Today 09:00', list_id: 1, due_date: todayIso, due_time: '09:00' }),
    makeTodo({ id: 6, title: 'Today timeless high', list_id: 2, due_date: todayIso }),
    makeTodo({ id: 7, title: 'Today done late', list_id: 1, status: 'done', due_date: todayIso, due_time: '16:00' }),
    makeTodo({ id: 8, title: 'Today done timeless', list_id: 1, status: 'done', due_date: todayIso }),
    makeTodo({ id: 9, title: 'Today done early', list_id: 2, status: 'done', due_date: todayIso, due_time: '08:00' }),
    makeTodo({ id: 10, title: 'Tomorrow timeless', list_id: 1, due_date: '2027-01-01' }),
    makeTodo({ id: 11, title: 'Tomorrow 11:30', list_id: 2, due_date: '2027-01-01', due_time: '11:30' }),
    makeTodo({ id: 12, title: 'Tomorrow 08:30 low', list_id: 1, due_date: '2027-01-01', due_time: '08:30' }),
    makeTodo({ id: 13, title: 'Tomorrow 08:30 high', list_id: 2, due_date: '2027-01-01', due_time: '08:30' }),
    makeTodo({ id: 14, title: 'Later date open', list_id: 1, due_date: '2027-01-03' }),
    makeTodo({ id: 15, title: 'Future done', list_id: 1, status: 'done', due_date: '2027-01-03' }),
    makeTodo({ id: 16, title: 'Trashed today', list_id: 1, due_date: todayIso, deleted_at: '2026-12-31T10:00:00Z' }),
    makeTodo({ id: 17, title: 'Trashed future', list_id: 2, due_date: '2027-01-01', deleted_at: '2026-12-31T10:05:00Z' }),
    makeTodo({ id: 18, title: 'Trashed done', list_id: 1, status: 'done', deleted_at: '2026-12-31T10:10:00Z' }),
  ]

  it('splits today tasks into sorted open and completed lists while ignoring non-today and trash', () => {
    const result = selectTaskStream(todos, 'all', todayIso)
    assert.deepEqual(
      result.today.map((task) => task.id),
      [5, 4, 6, 3],
    )
    assert.deepEqual(
      result.completedToday.map((task) => task.id),
      [9, 7, 8],
    )
  })

  it('groups only future open non-deleted tasks and places timeless tasks last', () => {
    const groups = selectUpcomingGroups(todos, todayIso)
    assert.equal(groups.length, 2)
    assert.equal(groups[0].date, '2027-01-01')
    assert.equal(groups[0].label, 'Tomorrow · Jan 1, 2027')
    assert.deepEqual(
      groups[0].tasks.map((task) => task.id),
      [13, 12, 11, 10],
    )
    assert.equal(groups[1].date, '2027-01-03')
    assert.equal(groups[1].label, 'Sunday, January 3, 2027')
    assert.deepEqual(
      groups[1].tasks.map((task) => task.id),
      [14],
    )
  })

  it('computes accurate sidebar counts across all filters and lists', () => {
    const counts = computeSidebarCounts(todos, SAMPLE_LISTS)
    assert.deepEqual(counts, {
      all: 11,
      completed: 4,
      trash: 3,
      byList: { 1: 7, 2: 4, 3: 0 },
    })
  })

  it('filters flat task views and validates list view ids', () => {
    assert.equal(getListViewId('list:1'), 1)
    assert.equal(getListViewId('list:42'), 42)
    assert.equal(getListViewId('list:0'), null)
    assert.equal(getListViewId('list:-1'), null)
    assert.equal(getListViewId('list:1.5'), null)
    assert.equal(getListViewId('list:01'), null)
    assert.equal(getListViewId('all'), null)

    assert.deepEqual(
      todos.filter(task => viewIncludesTask(task, 'all')).map((task) => task.id),
      [1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14],
    )
    assert.deepEqual(
      todos.filter(task => viewIncludesTask(task, 'list:1')).map((task) => task.id),
      [1, 2, 3, 5, 10, 12, 14],
    )
    assert.deepEqual(
      todos.filter(task => viewIncludesTask(task, 'list:2')).map((task) => task.id),
      [4, 6, 11, 13],
    )
    assert.deepEqual(
      todos.filter(task => viewIncludesTask(task, 'list:3')).map((task) => task.id),
      [],
    )
    assert.deepEqual(
      todos.filter(task => viewIncludesTask(task, 'completed')).map((task) => task.id),
      [7, 8, 9, 15],
    )
    assert.deepEqual(
      todos.filter(task => viewIncludesTask(task, 'trash')).map((task) => task.id),
      [16, 17, 18],
    )
  })

  it('partitions each list without losing or duplicating open tasks across a year boundary', () => {
    const stream = selectTaskStream(todos, 'list:1', todayIso)
    const ids = (items: Todo[]) => items.map(task => task.id)
    assert.deepEqual(ids(stream.today), [5, 3])
    assert.deepEqual(stream.upcoming.map(group => [group.date, ids(group.tasks)]), [
      ['2027-01-01', [12, 10]], ['2027-01-03', [14]],
    ])
    assert.deepEqual(ids(stream.overdue), [2])
    assert.deepEqual(ids(stream.undated), [1])
    assert.deepEqual(ids(stream.completedToday), [7, 8])
    const nextDay = selectTaskStream(todos, 'list:1', '2027-01-01')
    assert.deepEqual(ids(nextDay.today), [12, 10])
    assert.deepEqual(ids(nextDay.overdue), [2, 5, 3])
    assert.deepEqual(ids(nextDay.completedToday), [])
  })

  it('retains future and undated tasks even with an empty Today', () => {
    const stream = selectTaskStream([todos[0], todos[9]], 'all', todayIso)
    assert.deepEqual(stream.today, [])
    assert.deepEqual(stream.upcoming[0].tasks, [todos[9]])
    assert.deepEqual(stream.undated, [todos[0]])
  })

  it('identifies overdue tasks and checks view membership', () => {
    assert.equal(isOverdue(todos[1], todayIso), true)
    assert.equal(isOverdue(todos[0], todayIso), false)
    assert.equal(isOverdue(todos[2], todayIso), false)
    assert.equal(isOverdue(todos[14], todayIso), false)
    assert.equal(
      isOverdue(makeTodo({ id: 99, status: 'done', due_date: '2026-12-01' }), todayIso),
      false,
    )
    assert.equal(
      isOverdue(
        makeTodo({ id: 100, due_date: '2026-12-01', deleted_at: '2026-12-30T10:00:00Z' }),
        todayIso,
      ),
      false,
    )

    assert.equal(viewIncludesTask(todos[1], 'all'), true)
    assert.equal(viewIncludesTask(todos[6], 'completed'), true)
    assert.equal(viewIncludesTask(todos[6], 'all'), false)
    assert.equal(viewIncludesTask(todos[15], 'trash'), true)
    assert.equal(viewIncludesTask(todos[10], 'list:2'), true)
    assert.equal(viewIncludesTask(todos[10], 'list:1'), false)
  })
})

it('labels same-title candidates with their list, distinct deadlines and completion status', () => {
  const first = makeTodo({ id: 1, title: 'Tea', due_date: '2027-01-12', due_time: '14:23', status: 'done' })
  const second = makeTodo({ id: 2, title: 'Tea', due_date: '2027-01-13', due_time: '15:37' })
  assert.equal(describeCandidate(first, 'Inbox', '2027-01-01'), '#1 Tea · Inbox · Jan 12 · 2:23 PM · Completed')
  assert.equal(describeCandidate(second, 'Inbox', '2027-01-01'), '#2 Tea · Inbox · Jan 13 · 3:37 PM · Open')
})

describe('weekly deadlines', () => {
  it('uses a Monday start and the ISO week-year, including Sundays and New Year', () => {
    const week = selectWeek([], '2027-01-03', null)
    assert.equal(week.start, '2026-12-28')
    assert.equal(week.days[6].date, '2027-01-03')
    assert.equal(week.title, 'December 28 – January 3')
    assert.equal(week.year, 2026)
    assert.equal(week.number, 53)
    assert.equal(selectWeek([], '2027-01-04', 1).number, 1)
    assert.equal(selectWeek([], '2026-06-10', null).title, 'June 8 – 14')
  })

  it('filters by list and excludes missing dates, other weeks, Trash and completed tasks', () => {
    const due_date = '2026-03-29'
    const tasks = [
      makeTodo({ id: 1, due_date }), makeTodo({ id: 2, list_id: 2, due_date }),
      makeTodo({ id: 3, due_date, status: 'done' }), makeTodo({ id: 4, due_date, deleted_at: 'removed' }),
      makeTodo({ id: 5 }), makeTodo({ id: 6, due_date: '2026-03-30' }),
    ]
    assert.deepEqual(selectWeek(tasks, due_date, null).days[6].allDay, tasks.slice(0, 2))
    assert.deepEqual(selectWeek(tasks, due_date, 2).days[6].allDay, [tasks[1]])
    assert.equal(selectWeek(tasks, due_date, 3).hasAllDay, false)
  })

  it('retains coincident deadlines, exact minutes, midnight and late hours', () => {
    const date = '2026-06-08'
    const tasks = ['23:59', '15:37', '00:00', '15:37'].map((due_time, i) =>
      makeTodo({ id: i + 1, due_date: date, due_time }))
    const week = selectWeek(tasks, date, null)
    assert.deepEqual(week.days[0].timed.map(t => t.task.id), [3, 2, 4, 1])
    assert.deepEqual(week.days[0].timed.map(t => t.minutes), [0, 937, 937, 1439])
    assert.equal(week.hours[0], 0)
    assert.equal(week.endHour, 24)
    assert.equal(week.hasAllDay, false)
    assert.equal(formatDisplayTime('15:37', true), '15:37')
    assert.equal(formatDisplayTime('15:37'), '3:37 PM')
  })
})

describe('snapshot search', () => {
  it('matches title and description case-insensitively across NFC/NFD and orders open, completed, then trash', () => {
    const tasks = [
      makeTodo({ id: 1, title: 'Old trashed tea', deleted_at: '2027-01-01T10:00:00Z' }),
      makeTodo({ id: 2, title: 'Finished tea', status: 'done' }),
      makeTodo({ id: 3, title: 'Buy groceries', description: 'Green TEA bags' }),
      makeTodo({ id: 4, title: 'Їжа на тиждень', description: 'Купити чай' }),
      makeTodo({ id: 5, title: 'Open tea' }),
    ]
    assert.deepEqual(searchTasks(tasks, '   '), [])
    assert.deepEqual(
      searchTasks(tasks, 'tea').map(t => t.id),
      [5, 3, 2, 1],
    )
    assert.deepEqual(
      searchTasks(tasks, 'Їжа'.normalize('NFD')).map(t => t.id),
      [4],
    )
    assert.deepEqual(
      searchTasks(tasks, 'купити').map(t => t.id),
      [4],
    )
  })
})

import { useEffect, useRef, type RefObject } from 'react'
import type { TaskList, Todo } from './api'
import { getMessages } from './i18n.ts'
import { Icon, type IconName } from './icons'
import type { InterfaceLanguage } from './preferences'
import { TaskRow } from './TaskRow'
import type { NavView, TaskFilter, selectTaskStream } from './taskViews'

type TaskStream = ReturnType<typeof selectTaskStream>

function EmptyState({
  icon,
  title,
  actionLabel,
  onAction,
}: {
  icon: IconName
  title: string
  actionLabel?: string
  onAction?: () => void
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon name={icon} size={22} /></div>
      <h2>{title}</h2>
      {actionLabel && onAction && (
        <button type="button" className="secondary-button" onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </div>
  )
}

export function TaskWorkspaceHeader({
  heading,
  subtitle,
  inTrash,
  showFilter,
  filter,
  filterOpen,
  canCreate,
  lang,
  headingRef,
  addTaskButton,
  onToggleFilter,
  onCloseFilter,
  onChangeFilter,
  onOpenForm,
}: {
  heading: string
  subtitle: string
  inTrash: boolean
  showFilter: boolean
  filter: TaskFilter
  filterOpen: boolean
  canCreate: boolean
  lang: InterfaceLanguage
  headingRef: RefObject<HTMLHeadingElement | null>
  addTaskButton: RefObject<HTMLButtonElement | null>
  onToggleFilter: () => void
  onCloseFilter: () => void
  onChangeFilter: (next: TaskFilter) => void
  onOpenForm: () => void
}) {
  const m = getMessages(lang)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!filterOpen) return
    function onPointerDown(event: PointerEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) onCloseFilter()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [filterOpen, onCloseFilter])

  const filterOptions: Array<{ id: TaskFilter; label: string }> = [
    { id: 'all', label: m.workspace.filterAll },
    { id: 'today', label: m.workspace.filterToday },
    { id: 'upcoming', label: m.workspace.filterUpcoming },
    { id: 'overdue', label: m.workspace.filterOverdue },
    { id: 'undated', label: m.workspace.filterUndated },
  ]
  const activeOption = filterOptions.find(opt => opt.id === filter)

  return (
    <header className="workspace-header">
      <div className="workspace-title-block">
        <h1 ref={headingRef} tabIndex={-1}>
          {heading}
        </h1>
        <p className="workspace-subtitle">{subtitle}</p>
      </div>
      <div className="workspace-actions">
        {showFilter && (
          <div
            ref={wrapRef}
            className="filter-wrap"
            onKeyDown={event => {
              if (event.key === 'Escape' && filterOpen) {
                event.preventDefault()
                event.stopPropagation()
                onCloseFilter()
                triggerRef.current?.focus()
              }
            }}
          >
            <button
              ref={triggerRef}
              type="button"
              aria-label={filter === 'all' ? m.workspace.filter : `${m.workspace.filter}: ${activeOption?.label ?? ''}`}
              aria-haspopup="menu"
              aria-expanded={filterOpen}
              title={m.workspace.filter}
              className={filter === 'all' ? 'filter' : 'filter is-active'}
              onClick={onToggleFilter}
            >
              <Icon name="filter" size={19} />
            </button>
            {filterOpen && (
              <div className="popover-menu filter-menu" role="menu" aria-label={m.workspace.filter}>
                {filterOptions.map(option => (
                  <button
                    key={option.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={filter === option.id}
                    className="popover-menu-item"
                    onClick={() => {
                      onChangeFilter(option.id)
                      onCloseFilter()
                      triggerRef.current?.focus()
                    }}
                  >
                    <span>{option.label}</span>
                    {filter === option.id && <Icon name="check" size={14} />}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {!inTrash && (
          <button
            ref={addTaskButton}
            type="button"
            className="primary-button add-task-button"
            onClick={onOpenForm}
            disabled={!canCreate}
          >
            <Icon name="plus" size={16} />
            {m.workspace.addTask}
          </button>
        )}
      </div>
    </header>
  )
}

export function TaskWorkspaceBody({
  heading,
  inTrash,
  lists,
  view,
  filter,
  todayIso,
  use24,
  busy,
  recent,
  lang,
  stream,
  flatTasks,
  todayCompletedOpen,
  onClearFilter,
  onToggleTodayCompleted,
  onToggleComplete,
  onDelete,
  onRestore,
}: {
  heading: string
  inTrash: boolean
  lists: TaskList[]
  view: NavView
  filter: TaskFilter
  todayIso: string
  use24: boolean
  busy: boolean
  recent: number | undefined
  lang: InterfaceLanguage
  stream: TaskStream | null
  flatTasks: Todo[] | null
  todayCompletedOpen: boolean
  onClearFilter: () => void
  onToggleTodayCompleted: () => void
  onToggleComplete: (task: Todo, trigger: HTMLElement) => void
  onDelete: (task: Todo, button: HTMLButtonElement) => void
  onRestore: (task: Todo, button: HTMLButtonElement) => void
}) {
  const m = getMessages(lang)

  function taskRows(tasks: Todo[]) {
    return tasks.map(task => (
      <TaskRow
        key={task.id}
        task={task}
        list={lists.find(list => list.id === task.list_id)}
        view={view}
        todayIso={todayIso}
        use24={use24}
        busy={busy}
        recent={recent === task.id}
        lang={lang}
        onToggleComplete={onToggleComplete}
        onDelete={onDelete}
        onRestore={onRestore}
      />
    ))
  }

  if (stream) {
    const showToday = filter === 'all' || filter === 'today'
    const showUpcoming = filter === 'all' || filter === 'upcoming'
    const showOverdue = filter === 'all' || filter === 'overdue'
    const showUndated = filter === 'all' || filter === 'undated'
    const emptyFiltered =
      (filter === 'upcoming' && stream.upcoming.length === 0) ||
      (filter === 'overdue' && stream.overdue.length === 0) ||
      (filter === 'undated' && stream.undated.length === 0)

    if (emptyFiltered) {
      return (
        <EmptyState
          icon="filter"
          title={m.workspace.filterEmpty}
          actionLabel={m.workspace.clearFilter}
          onAction={onClearFilter}
        />
      )
    }

    return (
      <>
        {showToday && (
          <section className="task-section dated" aria-label={m.workspace.today}>
            <div className="columns">
              <h2 className="columns-title">{m.workspace.today} <span className="section-count">{stream.today.length}</span></h2>
              <span className="columns-col">{m.workspace.listCol}</span>
              <span className="columns-col">{m.workspace.dueTimeCol}</span>
            </div>
            {stream.today.length
              ? <ul className="task-list">{taskRows(stream.today)}</ul>
              : <p className="workspace-subtitle">
                  {stream.completedToday.length ? m.workspace.noOpenToday : m.workspace.nothingToday}
                </p>}
          </section>
        )}

        {showUpcoming && stream.upcoming.map(group => (
          <section key={group.date} className="task-section dated future" aria-label={group.label}>
            <h2 className="group-header">{group.label}</h2>
            <ul className="task-list">{taskRows(group.tasks)}</ul>
          </section>
        ))}

        {showOverdue && stream.overdue.length > 0 && (
          <section className="task-section" aria-label={m.workspace.overdue}>
            <h2 className="group-header">{m.workspace.overdue}</h2>
            <ul className="task-list">{taskRows(stream.overdue)}</ul>
          </section>
        )}
        {showUndated && stream.undated.length > 0 && (
          <section className="task-section" aria-label={m.workspace.noDueDate}>
            <h2 className="group-header">{m.workspace.noDueDate}</h2>
            <ul className="task-list">{taskRows(stream.undated)}</ul>
          </section>
        )}
        {showToday && stream.completedToday.length > 0 && (
          <section className="task-section dated" aria-label={m.workspace.completedTodayAria}>
            <button type="button" className="section-toggle group-header"
              aria-expanded={todayCompletedOpen} aria-controls="today-completed-list"
              onClick={onToggleTodayCompleted}>
              <Icon name={todayCompletedOpen ? 'chevronDown' : 'chevronRight'} size={15} />
              {m.workspace.completedToday}
              <span className="section-count">{stream.completedToday.length}</span>
            </button>
            <ul id="today-completed-list" className="task-list" hidden={!todayCompletedOpen}>
              {taskRows(stream.completedToday)}
            </ul>
          </section>
        )}
      </>
    )
  }

  if (flatTasks) {
    return (
      <section className="task-section" aria-label={heading}>
        <div className={`columns${inTrash ? ' is-trash' : ''}`}>
          <div className="columns-title">
            <span>{heading}</span>
            <span className="section-count">{flatTasks.length}</span>
          </div>
          <span className="columns-col">{m.workspace.listCol}</span>
          <span className="columns-col">{m.workspace.dueCol}</span>
          <span aria-hidden="true" />
        </div>
        {flatTasks.length > 0 ? (
          <ul className="task-list">
            {taskRows(flatTasks)}
          </ul>
        ) : (
          <EmptyState
            icon={inTrash ? 'trash' : 'checkCircle'}
            title={inTrash ? m.workspace.trashEmpty : m.workspace.noCompleted}
          />
        )}
      </section>
    )
  }

  return null
}

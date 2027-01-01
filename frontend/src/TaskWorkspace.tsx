import type { RefObject } from 'react'
import type { TaskList, Todo } from './api'
import { getMessages } from './i18n.ts'
import { Icon, type IconName } from './icons'
import type { InterfaceLanguage } from './preferences'
import { TaskRow } from './TaskRow'
import type { NavView, selectTaskStream } from './taskViews'

type TaskStream = ReturnType<typeof selectTaskStream>

function EmptyState({
  icon,
  title,
}: {
  icon: IconName
  title: string
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon name={icon} size={22} /></div>
      <h2>{title}</h2>
    </div>
  )
}

export function TaskWorkspaceHeader({
  heading,
  subtitle,
  inTrash,
  canCreate,
  lang,
  headingRef,
  addTaskButton,
  onOpenForm,
}: {
  heading: string
  subtitle: string
  inTrash: boolean
  canCreate: boolean
  lang: InterfaceLanguage
  headingRef: RefObject<HTMLHeadingElement | null>
  addTaskButton: RefObject<HTMLButtonElement | null>
  onOpenForm: () => void
}) {
  const m = getMessages(lang)
  return (
    <header className="workspace-header">
      <div className="workspace-title-block">
        <h1 ref={headingRef} tabIndex={-1}>
          {heading}
        </h1>
        <p className="workspace-subtitle">{subtitle}</p>
      </div>
      {!inTrash && (
        <button disabled aria-label={m.workspace.filter} title={m.workspace.filterUnavailable} className="filter">
          <Icon name="filter" size={19} />
        </button>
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
    </header>
  )
}

export function TaskWorkspaceBody({
  heading,
  inTrash,
  lists,
  view,
  todayIso,
  use24,
  busy,
  recent,
  lang,
  stream,
  flatTasks,
  todayCompletedOpen,
  onToggleTodayCompleted,
  onToggleComplete,
  onDelete,
  onRestore,
}: {
  heading: string
  inTrash: boolean
  lists: TaskList[]
  view: NavView
  todayIso: string
  use24: boolean
  busy: boolean
  recent: number | undefined
  lang: InterfaceLanguage
  stream: TaskStream | null
  flatTasks: Todo[] | null
  todayCompletedOpen: boolean
  onToggleTodayCompleted: () => void
  onToggleComplete: (task: Todo, checkbox: HTMLInputElement) => void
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
    return (
      <>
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

        {stream.upcoming.map(group => (
          <section key={group.date} className="task-section dated future" aria-label={group.label}>
            <h2 className="group-header">{group.label}</h2>
            <ul className="task-list">{taskRows(group.tasks)}</ul>
          </section>
        ))}

        {stream.overdue.length > 0 && (
          <section className="task-section" aria-label={m.workspace.overdue}>
            <h2 className="group-header">{m.workspace.overdue}</h2>
            <ul className="task-list">{taskRows(stream.overdue)}</ul>
          </section>
        )}
        {stream.undated.length > 0 && (
          <section className="task-section" aria-label={m.workspace.noDueDate}>
            <h2 className="group-header">{m.workspace.noDueDate}</h2>
            <ul className="task-list">{taskRows(stream.undated)}</ul>
          </section>
        )}
        {stream.completedToday.length > 0 && (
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

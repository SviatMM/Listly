import { useRef, useState } from 'react'
import type { Todo, TaskList } from './api'
import { getMessages } from './i18n.ts'
import { getListIcon, Icon } from './icons'
import type { InterfaceLanguage } from './preferences'
import { formatDisplayTime, formatShortDate, isOverdue, type NavView } from './taskViews'

export function TaskRow({
  task,
  list,
  view,
  todayIso,
  use24,
  busy,
  recent,
  lang = 'en',
  onToggleComplete,
  onDelete,
  onRestore,
}: {
  task: Todo
  list?: TaskList
  view: NavView
  todayIso: string
  use24: boolean
  busy: boolean
  recent: boolean
  lang?: InterfaceLanguage
  onToggleComplete: (task: Todo, trigger: HTMLElement) => void
  onDelete: (task: Todo, button: HTMLButtonElement) => void
  onRestore: (task: Todo, button: HTMLButtonElement) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<'above' | 'below' | null>(null)
  const t = getMessages(lang).row
  const inTrash = view === 'trash'
  const complete = task.status === 'done'
  const overdue = isOverdue(task, todayIso)
  const listName = list?.name ?? t.unknownList
  const dueTimeLabel = task.due_time ? formatDisplayTime(task.due_time, use24) : ''

  const rowClass = [
    'task-row',
    inTrash && 'is-trash',
    complete && !inTrash && 'is-complete',
    recent && 'is-recent',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <li className={rowClass}>
      <div className="task-main">
        {!inTrash && (
          <label className={`complete-control${busy ? ' is-disabled' : ''}`}>
            <input
              type="checkbox"
              checked={complete}
              disabled={busy}
              aria-label={
                complete
                  ? t.reopenAria(task.title, task.id)
                  : t.markCompleteAria(task.title, task.id)
              }
              onChange={event => onToggleComplete(task, event.currentTarget)}
            />
            <span className="checkbox-visual" aria-hidden="true">
              {complete && <Icon name="check" size={12} />}
            </span>
          </label>
        )}
        <div className="task-text">
          <strong className="task-title">{task.title}</strong>
          {task.description && <p className="task-desc">{task.description}</p>}
        </div>
      </div>

      <span className="task-cell task-cell-list" title={listName}>
        <Icon name={getListIcon(listName)} size={14} />
        <span className="task-cell-list-name">{listName}</span>
      </span>

      {view !== 'completed' && !inTrash && task.due_date && !overdue ? (
        dueTimeLabel ? (
          <span className="task-cell task-cell-due">
            <Icon name="clock" size={14} />
            <span>{dueTimeLabel}</span>
          </span>
        ) : (
          <span className="task-cell task-cell-due is-empty" aria-label={t.noDueTime} />
        )
      ) : task.due_date ? (
        <span className={`task-cell task-cell-due${overdue ? ' is-overdue' : ''}`}>
          <Icon name={task.due_time ? 'clock' : 'calendar'} size={14} />
          <span>
            {formatShortDate(task.due_date, todayIso, lang)}{dueTimeLabel && ' · ' + dueTimeLabel}
          </span>
          {overdue && <span className="overdue-tag">{t.overdue}</span>}
        </span>
      ) : (
        <span className="task-cell task-cell-due is-empty" aria-label={t.noDueDate}>
          —
        </span>
      )}

      {inTrash ? (
        <div className="row-actions">
          <button
            type="button"
            className="restore-task"
            disabled={busy}
            aria-label={t.restoreAria(task.title, task.id)}
            onClick={event => onRestore(task, event.currentTarget)}
          >
            <Icon name="restore" size={14} />
            <span>{t.restore}</span>
          </button>
        </div>
      ) : (
        <div className="row-actions"
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null)
          }}
          onKeyDown={event => {
            if (event.key === 'Escape' && menu) {
              event.preventDefault()
              event.stopPropagation()
              setMenu(null)
              trigger.current?.focus()
            }
          }}>
          <button type="button" className="row-menu-btn" ref={trigger} disabled={busy} aria-expanded={!!menu}
            aria-haspopup="menu"
            aria-label={t.actionsFor(task.title, task.id)}
            onClick={event => {
              event.currentTarget.focus()
              const row = event.currentTarget.closest('li')!
              const workspace = row.closest('.workspace')!
              const space = workspace.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom
              setMenu(menu ? null : space < (complete ? 96 : 56) ? 'above' : 'below')
            }}>
            <Icon name="more" />
          </button>
          {menu && (
            <div className="row-menu" data-side={menu} role="menu">
              {complete && (
                <button className="row-menu-item" role="menuitem" type="button" disabled={busy}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => {
                    setMenu(null)
                    if (trigger.current) onToggleComplete(task, trigger.current)
                  }}>
                  <Icon name="restore" size={15} />
                  {t.returnToTasks}
                </button>
              )}
              <button className="row-menu-item delete-task" role="menuitem" type="button" disabled={busy}
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  setMenu(null)
                  if (trigger.current) onDelete(task, trigger.current)
                }}>
                <Icon name="trash" size={15} />
                {t.moveToTrash}
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  )
}

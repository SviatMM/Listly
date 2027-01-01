import { useRef, useState } from 'react'
import type { Todo, TaskList } from './api'
import { getListIcon, Icon } from './icons'
import { formatDisplayTime, formatShortDate, isOverdue, type NavView } from './taskViews'

export function TaskRow({
  task,
  list,
  view,
  todayIso,
  use24,
  busy,
  recent,
  onComplete,
  onDelete,
}: {
  task: Todo
  list?: TaskList
  view: NavView
  todayIso: string
  use24: boolean
  busy: boolean
  recent: boolean
  onComplete: (task: Todo, checkbox: HTMLInputElement) => void
  onDelete: (task: Todo, button: HTMLButtonElement) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<'above' | 'below' | null>(null)
  const inTrash = view === 'trash'
  const complete = task.status === 'done'
  const overdue = isOverdue(task, todayIso)
  const listName = list?.name ?? 'Unknown list'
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
          <label className={`complete-control${complete || busy ? ' is-disabled' : ''}`}>
            <input
              type="checkbox"
              checked={complete}
              disabled={complete || busy}
              aria-label={
                complete
                  ? `${task.title} completed (task ${task.id})`
                  : `Mark ${task.title} complete (task ${task.id})`
              }
              onChange={event => onComplete(task, event.currentTarget)}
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
          <span className="task-cell task-cell-due is-empty" aria-label="No due time" />
        )
      ) : task.due_date ? (
        <span className={`task-cell task-cell-due${overdue ? ' is-overdue' : ''}`}>
          <Icon name={task.due_time ? 'clock' : 'calendar'} size={14} />
          <span>
            {formatShortDate(task.due_date, todayIso)}{dueTimeLabel && ' · ' + dueTimeLabel}
          </span>
          {overdue && <span className="overdue-tag">Overdue</span>}
        </span>
      ) : (
        <span className="task-cell task-cell-due is-empty" aria-label="No due date">
          —
        </span>
      )}

      {!inTrash && (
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
          <button type="button" ref={trigger} disabled={busy} aria-expanded={!!menu}
            aria-label={`Actions for ${task.title} (task ${task.id})`}
            onClick={event => {
              event.currentTarget.focus()
              const row = event.currentTarget.closest('li')!
              const workspace = row.closest('.workspace')!
              const space = workspace.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom
              setMenu(menu ? null : space < 56 ? 'above' : 'below')
            }}>
            <Icon name="more" />
          </button>
          {menu && (
            <button className="delete-task" data-side={menu} type="button" disabled={busy}
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                setMenu(null)
                if (trigger.current) onDelete(task, trigger.current)
              }}>
              <Icon name="trash" size={16} />
              Move to Trash
            </button>
          )}
        </div>
      )}
    </li>
  )
}

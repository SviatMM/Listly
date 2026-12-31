import type { FormEvent, ReactEventHandler, RefObject } from 'react'
import type { DeletePreview, TaskList, Todo } from './api'
import { DatePickerRow, ListRowControl, TimePickerRow } from './DateTimeControls'
import { Icon } from './icons'
import { formatDisplayTime, formatShortDate } from './taskViews'

export type TaskDraft = {
  title: string
  description: string
  listId: number
  dueDate: string
  dueTime: string
}

export function CreateTaskDialog({
  dialogRef,
  titleRef,
  lists,
  draft,
  todayIso,
  saving,
  formError,
  onDraftChange,
  onSubmit,
  onClose,
  onNativeClose,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>
  titleRef: RefObject<HTMLInputElement | null>
  lists: TaskList[]
  draft: TaskDraft
  todayIso: string
  saving: boolean
  formError: string
  onDraftChange: (patch: Partial<TaskDraft>) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onClose: () => void
  onNativeClose: ReactEventHandler<HTMLDialogElement>
}) {
  const isDraftNotice = formError.startsWith('Draft restored.')

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog create-dialog"
      aria-labelledby="create-task-heading"
      onCancel={event => {
        if (saving) event.preventDefault()
      }}
      onClose={onNativeClose}
    >
      <form onSubmit={onSubmit} noValidate>
        <div className="dialog-header">
          <h2 id="create-task-heading">New task</h2>
          <button
            type="button"
            className="dialog-close"
            aria-label="Close"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <fieldset className="dialog-fieldset" disabled={saving}>
          <div className="dialog-body">
            <input
              ref={titleRef}
              className="task-input-title"
              name="title"
              aria-label="Title"
              placeholder="Task title"
              value={draft.title}
              onChange={event => onDraftChange({ title: event.target.value })}
              required
            />
            <textarea
              className="task-input-desc"
              name="description"
              aria-label="Description"
              placeholder="Add a description…"
              rows={2}
              value={draft.description}
              onChange={event => onDraftChange({ description: event.target.value })}
            />
            <div className="dialog-props">
              <ListRowControl
                lists={lists}
                value={draft.listId}
                disabled={saving}
                onChange={listId => onDraftChange({ listId })}
              />
              <DatePickerRow
                value={draft.dueDate}
                todayIso={todayIso}
                disabled={saving}
                onChange={dueDate => onDraftChange({ dueDate })}
              />
              <TimePickerRow
                value={draft.dueTime}
                hasDate={Boolean(draft.dueDate)}
                disabled={saving}
                onChange={dueTime => onDraftChange({ dueTime })}
              />
            </div>
            {formError && (
              <div role="alert" className={isDraftNotice ? 'dialog-draft-notice' : 'dialog-error'}>
                {formError}
              </div>
            )}
          </div>
          <div className="dialog-footer">
            <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={saving}>
              {saving ? 'Saving…' : 'Create task'}
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  )
}

export function DeleteConfirmDialog({
  dialogRef,
  cancelButtonRef,
  preview,
  task,
  todayIso,
  saving,
  onResolve,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>
  cancelButtonRef: RefObject<HTMLButtonElement | null>
  preview: DeletePreview | undefined
  task: Todo | undefined
  todayIso: string
  saving: boolean
  onResolve: (accept: boolean) => void
}) {
  return (
    <dialog
      ref={dialogRef}
      className="app-dialog delete-dialog"
      aria-labelledby="delete-heading"
      aria-describedby="delete-description"
      onCancel={event => {
        event.preventDefault()
        if (!saving) onResolve(false)
      }}
    >
      <div className="dialog-header">
        <h2 id="delete-heading">Move task to Trash?</h2>
        <button
          type="button"
          className="dialog-close"
          aria-label="Close"
          disabled={saving}
          onClick={() => onResolve(false)}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="dialog-body">
        <div className="delete-preview-card">
          <p id="delete-description" className="delete-preview-title">
            “{preview?.title}” <span className="delete-preview-id">· task #{preview?.id}</span>
          </p>
          {task?.description && <p className="delete-preview-desc">{task.description}</p>}
          {task?.due_date && (
            <span className="delete-preview-due">
              <Icon name={task.due_time ? 'clock' : 'calendar'} size={14} />
              {formatShortDate(task.due_date, todayIso)}
              {task.due_time ? ` · ${formatDisplayTime(task.due_time)}` : ''}
            </span>
          )}
        </div>
        <p className="dialog-note">
          The task will remain in Trash (read-only). You can cancel this action.
        </p>
      </div>
      <div className="dialog-footer">
        <button
          ref={cancelButtonRef}
          type="button"
          className="secondary-button"
          disabled={saving}
          onClick={() => onResolve(false)}
        >
          Cancel
        </button>
        <button
          type="button"
          className="danger-button"
          disabled={saving}
          onClick={() => onResolve(true)}
        >
          {saving ? 'Working…' : 'Move to Trash'}
        </button>
      </div>
    </dialog>
  )
}

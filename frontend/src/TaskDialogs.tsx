import type { FormEvent, ReactEventHandler, RefObject } from 'react'
import type { DeletePreview, TaskList, Todo } from './api'
import { DatePickerRow, ListRowControl, TimePickerRow } from './DateTimeControls'
import { getMessages } from './i18n.ts'
import { Icon } from './icons'
import type { InterfaceLanguage } from './preferences'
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
  reviewTitle,
  todayIso,
  use24,
  saving,
  formError,
  lang = 'en',
  onDraftChange,
  onSubmit,
  onClose,
  onNativeClose,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>
  titleRef: RefObject<HTMLInputElement | null>
  lists: TaskList[]
  draft: TaskDraft
  reviewTitle: boolean
  todayIso: string
  use24: boolean
  saving: boolean
  formError: string
  lang?: InterfaceLanguage
  onDraftChange: (patch: Partial<TaskDraft>) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onClose: () => void
  onNativeClose: ReactEventHandler<HTMLDialogElement>
}) {
  const t = getMessages(lang).dialog
  const isDraftNotice = formError === t.draftRestored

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
          <h2 id="create-task-heading">
            {reviewTitle ? (draft.dueDate ? t.reviewTask : t.reviewTaskTitle) : t.newTask}
          </h2>
          <button
            type="button"
            className="dialog-close"
            aria-label={t.close}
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
              aria-label={t.titleAria}
              placeholder={t.titlePlaceholder}
              value={draft.title}
              onChange={event => onDraftChange({ title: event.target.value })}
              required
            />
            <textarea
              className="task-input-desc"
              name="description"
              aria-label={t.descriptionAria}
              placeholder={t.descriptionPlaceholder}
              rows={2}
              value={draft.description}
              onChange={event => onDraftChange({ description: event.target.value })}
            />
            <div className="dialog-props">
              <ListRowControl
                lists={lists}
                value={draft.listId}
                disabled={saving}
                lang={lang}
                onChange={listId => onDraftChange({ listId })}
              />
              <DatePickerRow
                value={draft.dueDate}
                todayIso={todayIso}
                disabled={saving}
                lang={lang}
                onChange={dueDate => onDraftChange({ dueDate })}
              />
              <TimePickerRow
                use24={use24}
                value={draft.dueTime}
                hasDate={Boolean(draft.dueDate)}
                disabled={saving}
                lang={lang}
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
              {t.cancel}
            </button>
            <button type="submit" className="primary-button" disabled={saving}>
              {saving ? t.saving : t.createTask}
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
  use24,
  saving,
  lang = 'en',
  onResolve,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>
  cancelButtonRef: RefObject<HTMLButtonElement | null>
  preview: DeletePreview | undefined
  task: Todo | undefined
  todayIso: string
  use24: boolean
  saving: boolean
  lang?: InterfaceLanguage
  onResolve: (accept: boolean) => void
}) {
  const t = getMessages(lang).dialog
  const isComplete = preview?.action === 'complete_todo'
  return (
    <dialog
      ref={dialogRef}
      className="app-dialog delete-dialog"
      aria-labelledby="delete-heading"
      aria-describedby="delete-details"
      onCancel={event => {
        event.preventDefault()
        if (!saving) onResolve(false)
      }}
    >
      <div className="dialog-header">
        <h2 id="delete-heading">{isComplete ? t.completeHeading : t.deleteHeading}</h2>
        <button
          type="button"
          className="dialog-close"
          aria-label={t.close}
          disabled={saving}
          onClick={() => onResolve(false)}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="dialog-body">
        <div id="delete-details">
          <p className="delete-preview-title">
            “{preview?.title}” <span className="delete-preview-id">{t.deleteTaskId(preview?.id)}</span>
          </p>
          {task?.description && <p className="delete-preview-desc">{task.description}</p>}
          {task?.due_date && (
            <span className="delete-preview-due">
              <Icon name={task.due_time ? 'clock' : 'calendar'} size={14} />
              {formatShortDate(task.due_date, todayIso, lang)}
              {task.due_time ? ` · ${formatDisplayTime(task.due_time, use24)}` : ''}
            </span>
          )}
        </div>
        <p className="dialog-note">
          {isComplete ? t.completeNote : t.trashReadOnly}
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
          {t.cancel}
        </button>
        <button
          type="button"
          className={isComplete ? 'primary-button' : 'secondary-button'}
          disabled={saving}
          onClick={() => onResolve(true)}
        >
          {isComplete ? t.completeAction : t.moveToTrash}
        </button>
      </div>
    </dialog>
  )
}

export function CreateListDialog({
  dialogRef,
  nameRef,
  name,
  saving,
  error,
  lang = 'en',
  onNameChange,
  onSubmit,
  onClose,
  onNativeClose,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>
  nameRef: RefObject<HTMLInputElement | null>
  name: string
  saving: boolean
  error: string
  lang?: InterfaceLanguage
  onNameChange: (value: string) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onClose: () => void
  onNativeClose: ReactEventHandler<HTMLDialogElement>
}) {
  const t = getMessages(lang).dialog
  return (
    <dialog
      ref={dialogRef}
      className="app-dialog list-dialog"
      aria-labelledby="create-list-heading"
      onCancel={event => {
        if (saving) event.preventDefault()
      }}
      onClose={onNativeClose}
    >
      <form onSubmit={onSubmit} noValidate>
        <div className="dialog-header">
          <h2 id="create-list-heading">{t.newList}</h2>
          <button
            type="button"
            className="dialog-close"
            aria-label={t.close}
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <fieldset className="dialog-fieldset" disabled={saving}>
          <div className="dialog-body">
            <input
              ref={nameRef}
              className="task-input-title"
              name="name"
              maxLength={80}
              autoComplete="off"
              aria-label={t.listNameAria}
              placeholder={t.listNamePlaceholder}
              value={name}
              onChange={event => onNameChange(event.target.value)}
              required
            />
            {error && (
              <div role="alert" className="dialog-error">
                {error}
              </div>
            )}
          </div>
          <div className="dialog-footer">
            <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>
              {t.cancel}
            </button>
            <button type="submit" className="primary-button" disabled={saving}>
              {saving ? t.saving : t.createList}
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  )
}

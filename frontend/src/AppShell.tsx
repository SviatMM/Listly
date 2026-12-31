import { useEffect, useRef, useState, type FormEvent, type ReactEventHandler } from 'react'
import {
  applyTaskAction,
  createTask,
  readTasks,
  resolveDelete,
  type DeletePreview,
  type Snapshot,
  type TaskList,
  type Todo,
} from './api'
import { TaskNavigation, TopBar } from './TaskNavigation'
import { getListIcon, Icon, type IconName } from './icons'
import { CreateTaskDialog, DeleteConfirmDialog, type TaskDraft } from './TaskDialogs'
import {
  computeSidebarCounts,
  formatDisplayTime,
  formatHeaderDate,
  formatShortDate,
  getListViewId,
  getLocalIsoDate,
  isOverdue,
  selectFlatTasks,
  selectTodayTasks,
  selectUpcomingGroups,
  viewIncludesTask,
  type NavView,
} from './taskViews'
import { createLatestRequestGuard, isReloadDisabled, restoreFocus, runLatestRefresh } from './uiGuards'

type NoticeAction = {
  label: string
  targetView: NavView
  highlightId: number
}

function findInboxList(lists: TaskList[]): TaskList | undefined {
  return (
    lists.find(list => list.id === 1 && list.name.trim().toLowerCase() === 'inbox') ??
    lists.find(list => list.name.trim().toLowerCase() === 'inbox')
  )
}

function makeEmptyDraft(listId: number, dueDate: string): TaskDraft {
  return {
    title: '',
    description: '',
    listId,
    dueDate,
    dueTime: '',
  }
}

function TaskRow({
  task,
  list,
  view,
  todayIso,
  busy,
  recent,
  onComplete,
  onDelete,
}: {
  task: Todo
  list?: TaskList
  view: NavView
  todayIso: string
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
  const dueTimeLabel = task.due_time ? formatDisplayTime(task.due_time) : ''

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

      {view === 'upcoming' ? (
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
            {view === 'today' && dueTimeLabel
              ? dueTimeLabel
              : `${formatShortDate(task.due_date, todayIso)}${dueTimeLabel ? ` · ${dueTimeLabel}` : ''}`}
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
            if (event.key === 'Escape') {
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

function EmptyState({
  icon,
  title,
  description,
}: {
  icon: IconName
  title: string
  description?: string
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon name={icon} size={22} />
      </div>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
    </div>
  )
}

export function AppShell() {
  const [data, setData] = useState<Snapshot>()
  const [todayIso, setTodayIso] = useState(() => getLocalIsoDate())
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [noticeAction, setNoticeAction] = useState<NoticeAction | null>(null)
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [recent, setRecent] = useState<number>()
  const [collapsed, setCollapsed] = useState(false)
  const [view, setView] = useState<NavView>('all')
  const [todayCompletedOpen, setTodayCompletedOpen] = useState(true)
  const [pendingDelete, setPendingDelete] = useState<DeletePreview>()
  const [hasUnconfirmedDraft, setHasUnconfirmedDraft] = useState(false)
  const [draft, setDraft] = useState<TaskDraft>(() => makeEmptyDraft(1, ''))

  const initializedView = useRef(false)
  const refreshGuard = useRef(createLatestRequestGuard())
  const confirmDialog = useRef<HTMLDialogElement>(null)
  const deleteTrigger = useRef<HTMLButtonElement | null>(null)
  const completeTrigger = useRef<HTMLInputElement | null>(null)
  const addTaskButton = useRef<HTMLButtonElement>(null)
  const statusActionRef = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const pendingFocus = useRef<'delete' | 'form' | 'complete' | null>(null)
  const pendingCreation = useRef<number | null>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const formDialog = useRef<HTMLDialogElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)

  function getDefaultListId(lists: TaskList[]): number {
    const activeListId = getListViewId(view)
    if (activeListId !== null && lists.some(list => list.id === activeListId)) {
      return activeListId
    }
    return findInboxList(lists)?.id ?? lists[0]?.id ?? 1
  }

  function resetDraft(lists: TaskList[]) {
    setDraft(makeEmptyDraft(getDefaultListId(lists), ''))
    setHasUnconfirmedDraft(false)
    setFormError('')
  }

  function selectView(nextView: NavView, highlightId?: number) {
    setView(nextView)
    setNotice('')
    setNoticeAction(null)
    setRecent(highlightId)
  }

  async function refresh(
    expected?: { id: number; listId: number; state: 'open' | 'done' | 'trash' },
  ): Promise<boolean> {
    return runLatestRefresh({
      guard: refreshGuard.current,
      load: readTasks,
      onStart: () => setError(''),
      onLoadingChange: setLoading,
      onData: snapshot => {
        setData(snapshot)
        if (!initializedView.current) {
          initializedView.current = true
          const inboxList = findInboxList(snapshot.lists)
          if (inboxList) {
            setView(`list:${inboxList.id}`)
          }
        }
        if (pendingCreation.current && snapshot.todos.some(task => task.id === pendingCreation.current)) {
          pendingCreation.current = null
          if (formDialog.current) {
            formDialog.current.returnValue = ''
          }
          setHasUnconfirmedDraft(false)
          setFormError('')
          setDraft(makeEmptyDraft(findInboxList(snapshot.lists)?.id ?? snapshot.lists[0]?.id ?? 1, ''))
        }
        if (expected) {
          const task = snapshot.todos.find(item => item.id === expected.id)
          const verified =
            task?.list_id === expected.listId &&
            (expected.state === 'trash'
              ? task.deleted_at !== null
              : task.deleted_at === null && task.status === expected.state)
          if (!verified) {
            setError(
              'The server response did not match the current task state. Reload to check before trying again.',
            )
            return false
          }
        }
        return true
      },
      onError: () => {
        setError(
          'The server response could not be verified. Reload the task list before trying this action again.',
        )
      },
    })
  }

  useEffect(() => {
    void refresh()
  }, [])

  useEffect(() => {
    let timerId: number | undefined

    function syncDate() {
      const next = getLocalIsoDate()
      setTodayIso(prev => (prev === next ? prev : next))
    }

    function scheduleMidnight() {
      const now = new Date()
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1)
      const delay = Math.max(1000, nextMidnight.getTime() - now.getTime())
      timerId = window.setTimeout(() => {
        syncDate()
        scheduleMidnight()
      }, delay)
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        syncDate()
        window.clearTimeout(timerId)
        scheduleMidnight()
      }
    }

    scheduleMidnight()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.clearTimeout(timerId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  useEffect(() => {
    if (!pendingDelete || !confirmDialog.current) return
    confirmDialog.current.showModal()
    cancelButton.current?.focus()
  }, [pendingDelete])

  useEffect(() => {
    if (saving || loading || pendingDelete || formDialog.current?.open || confirmDialog.current?.open) {
      return
    }
    const target = pendingFocus.current
    if (!target) return
    pendingFocus.current = null
    const trigger =
      target === 'delete'
        ? deleteTrigger.current
        : target === 'complete'
          ? completeTrigger.current
          : addTaskButton.current
    deleteTrigger.current = null
    completeTrigger.current = null
    restoreFocus(trigger, statusActionRef.current ?? headingRef.current)
  }, [pendingDelete, saving, loading, view])

  function openForm() {
    setNotice('')
    setNoticeAction(null)
    if (!formDialog.current) return
    const currentLists = data?.lists ?? []
    pendingCreation.current = null
    if (hasUnconfirmedDraft) {
      setFormError('Draft restored. Check the list for this task before retrying.')
    } else {
      setFormError('')
      setDraft(makeEmptyDraft(getDefaultListId(currentLists), view === 'today' ? todayIso : ''))
    }
    formDialog.current.returnValue = ''
    formDialog.current.showModal()
    titleRef.current?.focus()
  }

  function closeForm() {
    if (saving) return
    formDialog.current?.close('')
  }

  const handleFormNativeClose: ReactEventHandler<HTMLDialogElement> = event => {
    if (event.currentTarget.returnValue !== 'unconfirmed') {
      resetDraft(data?.lists ?? [])
    }
    if (saving || loading) {
      pendingFocus.current = 'form'
    } else {
      restoreFocus(addTaskButton.current, headingRef.current)
    }
  }

  function updateDraft(patch: Partial<TaskDraft>) {
    setDraft(prev => ({ ...prev, ...patch }))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const trimmedTitle = draft.title.trim()
    const trimmedDescription = draft.description.trim()
    const trimmedDate = draft.dueDate.trim()
    const trimmedTime = draft.dueTime.trim()

    if (!trimmedTitle) {
      setFormError('Enter a task title.')
      titleRef.current?.focus()
      return
    }
    if (trimmedTime && !trimmedDate) {
      setFormError('Choose a due date before setting a time.')
      return
    }

    const currentLists = data?.lists ?? []
    const targetListId = currentLists.some(list => list.id === draft.listId)
      ? draft.listId
      : getDefaultListId(currentLists)

    setSaving(true)
    setFormError('')
    try {
      const result = await createTask(targetListId, {
        title: trimmedTitle,
        description: trimmedDescription || null,
        due_date: trimmedDate || null,
        due_time: trimmedTime || null,
      })
      const verified = await refresh({ id: result.id, listId: result.list_id, state: 'open' })
      if (!verified) {
        pendingCreation.current = result.id
        setHasUnconfirmedDraft(true)
      } else {
        setHasUnconfirmedDraft(false)
      }
      pendingFocus.current = 'form'
      formDialog.current?.close(verified ? '' : 'unconfirmed')
      if (verified) {
        const createdTask: Todo = {
          id: result.id,
          list_id: result.list_id,
          title: trimmedTitle,
          description: trimmedDescription || null,
          due_date: trimmedDate || null,
          due_time: trimmedTime || null,
          status: 'open',
          deleted_at: null,
          version: 1,
        }
        if (!viewIncludesTask(createdTask, view, todayIso)) {
          setView(`list:${result.list_id}`)
        }
        setRecent(result.id)
        setNotice('Task created.')
        setNoticeAction(null)
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError) {
        setHasUnconfirmedDraft(true)
        pendingFocus.current = 'form'
        formDialog.current?.close('unconfirmed')
        setNotice('Save could not be confirmed. Check the list before retrying. Add task reopens your draft.')
        setNoticeAction(null)
        await refresh()
      } else {
        setFormError(err instanceof Error ? err.message : 'Could not save task.')
      }
    } finally {
      setSaving(false)
    }
  }

  async function recover(err: unknown, fallback: string) {
    const refreshed = await refresh()
    const message = err instanceof Error && !(err instanceof TypeError) ? err.message : fallback
    setError(refreshed ? message : `${message} Reload the list before retrying.`)
  }

  async function complete(task: Todo, checkbox: HTMLInputElement) {
    if (saving || task.status !== 'open' || task.deleted_at) return
    completeTrigger.current = checkbox
    pendingFocus.current = 'complete'
    setSaving(true)
    setNotice('')
    setNoticeAction(null)
    setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'complete_todo', task.id)
      if ('action' in result && result.action !== 'complete_todo') {
        throw new TypeError('Unexpected action response.')
      }
      const verified = await refresh({ id: task.id, listId: task.list_id, state: 'done' })
      if (verified) {
        setRecent(task.id)
        if (view === 'today') {
          setTodayCompletedOpen(true)
        }
        setNotice(result.kind === 'unchanged' ? 'Task was already completed.' : 'Task completed.')
        setNoticeAction({
          label: 'View in Completed',
          targetView: 'completed',
          highlightId: task.id,
        })
      }
    } catch (err) {
      await recover(err, 'Completion could not be confirmed. Check Completed before retrying.')
    } finally {
      setSaving(false)
    }
  }

  async function startDelete(task: Todo, button: HTMLButtonElement) {
    if (saving || task.deleted_at) return
    deleteTrigger.current = button
    pendingFocus.current = 'delete'
    setSaving(true)
    setNotice('')
    setNoticeAction(null)
    setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'delete_todo', task.id)
      if (result.kind !== 'preview' || result.title !== task.title) {
        throw new TypeError('Preview did not match the selected task.')
      }
      setPendingDelete(result)
    } catch (err) {
      await recover(err, 'Could not verify the task for deletion.')
    } finally {
      setSaving(false)
    }
  }

  async function finishDelete(accept: boolean) {
    const preview = pendingDelete
    if (!preview || saving) return
    setSaving(true)
    setNotice('')
    setNoticeAction(null)
    setError('')
    try {
      const result = await resolveDelete(preview.token, accept)
      confirmDialog.current?.close()
      setPendingDelete(undefined)
      if (!accept) {
        setNotice('Delete cancelled.')
        return
      }
      if (
        !('action' in result) ||
        result.action !== 'delete_todo' ||
        result.id !== preview.id ||
        result.list_id !== preview.list_id
      ) {
        throw new TypeError('Delete result did not match the preview.')
      }
      deleteTrigger.current = null
      const verified = await refresh({ id: preview.id, listId: preview.list_id, state: 'trash' })
      if (verified) {
        setRecent(preview.id)
        setNotice('Task moved to Trash.')
        setNoticeAction({
          label: 'View in Trash',
          targetView: 'trash',
          highlightId: preview.id,
        })
      }
    } catch (err) {
      confirmDialog.current?.close()
      setPendingDelete(undefined)
      await recover(err, 'Could not confirm the result. Check Trash before retrying.')
    } finally {
      setSaving(false)
    }
  }

  const lists = data?.lists ?? []
  const todos = data?.todos ?? []
  const counts = computeSidebarCounts(todos, lists, todayIso)
  const inboxList = findInboxList(lists)
  const defaultTasksView: NavView = inboxList ? `list:${inboxList.id}` : 'all'
  const activeListId = getListViewId(view)
  const activeList = activeListId !== null ? lists.find(list => list.id === activeListId) : undefined
  const busy = saving || loading
  const inTrash = view === 'trash'
  const pendingDeleteTask = pendingDelete ? todos.find(task => task.id === pendingDelete.id) : undefined

  const heading =
    view === 'all'
      ? 'All tasks'
      : view === 'today'
        ? 'Today'
        : view === 'upcoming'
          ? 'Upcoming'
          : view === 'completed'
            ? 'Completed'
            : view === 'trash'
              ? 'Trash'
              : activeList?.name ?? 'Tasks'

  const subtitle =
    view === 'upcoming'
      ? `${counts.upcoming} ${counts.upcoming === 1 ? 'open task' : 'open tasks'}`
      : view === 'completed'
        ? `${counts.completed} ${counts.completed === 1 ? 'task' : 'tasks'}`
        : view === 'trash'
          ? `${counts.trash} ${counts.trash === 1 ? 'task' : 'tasks'} in Trash (read-only)`
          : formatHeaderDate(todayIso)

  const todayData = view === 'today' ? selectTodayTasks(todos, todayIso) : null
  const upcomingGroups = view === 'upcoming' ? selectUpcomingGroups(todos, todayIso) : null
  const flatTasks =
    view !== 'today' && view !== 'upcoming' ? selectFlatTasks(todos, view, todayIso) : null

  function taskRows(tasks: Todo[]) {
    return tasks.map(task => (
      <TaskRow
        key={task.id}
        task={task}
        list={lists.find(list => list.id === task.list_id)}
        view={view}
        todayIso={todayIso}
        busy={busy}
        recent={recent === task.id}
        onComplete={complete}
        onDelete={startDelete}
      />
    ))
  }

  return (
    <div className={collapsed ? 'app collapsed' : 'app'}>
      <TopBar demo={data?.mode === 'mock'} collapsed={collapsed} toggle={() => setCollapsed(!collapsed)} />
      <div className="shell-body">
        <TaskNavigation lists={lists} counts={counts} busy={busy} view={view}
          selectView={selectView} defaultView={defaultTasksView} />

        <main className="workspace" data-view={view}>
          <div className="workspace-inner">
            <header className="workspace-header">
              <div className="workspace-title-block">
                <h1 ref={headingRef} tabIndex={-1}>
                  {heading}
                </h1>
                <p className="workspace-subtitle">{subtitle}</p>
              </div>
              {!inTrash && (
                <button disabled aria-label="Filter" title="Filter unavailable" className="filter">
                  <Icon name="filter" size={19} />
                </button>
              )}
              {!inTrash && (
                <button
                  ref={addTaskButton}
                  type="button"
                  className="primary-button add-task-button"
                  onClick={openForm}
                  disabled={!lists.length || busy}
                >
                  <Icon name="plus" size={16} />
                  Add task
                </button>
              )}
            </header>

            <div className="status-bar" role="status" aria-live="polite">
              <span>{notice || (loading ? 'Loading tasks…' : '')}</span>
              {noticeAction && (
                <button
                  type="button"
                  ref={statusActionRef}
                  className="status-action"
                  disabled={busy}
                  onClick={() => {
                    const action = noticeAction
                    selectView(action.targetView, action.highlightId)
                    headingRef.current?.focus()
                  }}
                >
                  {noticeAction.label}
                  <Icon name="chevronRight" size={13} />
                </button>
              )}
            </div>

            {error && (
              <div className="error-banner" role="alert">
                <span>{error}</span>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={isReloadDisabled(loading, saving)}
                  onClick={() => void refresh()}
                >
                  Reload
                </button>
              </div>
            )}

            {data && todayData && (
              <>
                {todayData.open.length === 0 && todayData.completed.length === 0 ? (
                  <EmptyState
                    icon="today"
                    title="Nothing scheduled for today"
                    description="Choose Add task to create a task due today."
                  />
                ) : (
                  <>
                    <section className="task-section" aria-label="Open tasks for today">
                      <div className="columns">
                        <div className="columns-title">
                          <span>Open</span>
                          <span className="section-count">{todayData.open.length}</span>
                        </div>
                        <span className="columns-col">List</span>
                        <span className="columns-col">Due time</span>
                        <span aria-hidden="true" />
                      </div>
                      {todayData.open.length > 0 && (
                        <ul className="task-list">
                          {taskRows(todayData.open)}
                        </ul>
                      )}
                    </section>

                    {todayData.completed.length > 0 && (
                      <section className="task-section" aria-label="Completed tasks for today">
                        <div className="columns">
                          <div className="columns-title">
                            <button
                              type="button"
                              className="section-toggle"
                              aria-expanded={todayCompletedOpen}
                              aria-controls="today-completed-list"
                              onClick={() => setTodayCompletedOpen(prev => !prev)}
                            >
                              <Icon
                                name={todayCompletedOpen ? 'chevronDown' : 'chevronRight'}
                                size={15}
                              />
                              <span>Completed</span>
                              <span className="section-count">{todayData.completed.length}</span>
                            </button>
                          </div>
                        </div>
                        <ul
                          id="today-completed-list"
                          className="task-list"
                          hidden={!todayCompletedOpen}
                        >
                          {taskRows(todayData.completed)}
                        </ul>
                      </section>
                    )}
                  </>
                )}
              </>
            )}

            {data && upcomingGroups && (
              <>
                {upcomingGroups.length > 0 ? (
                  upcomingGroups.map(group => (
                    <section key={group.date} className="task-section" aria-label={group.label}>
                      <h2 className="upcoming-group-header">{group.label}</h2>
                      <ul className="task-list">
                        {taskRows(group.tasks)}
                      </ul>
                    </section>
                  ))
                ) : (
                  <EmptyState
                    icon="upcoming"
                    title="No upcoming tasks"
                    description="Open tasks scheduled for future dates appear here."
                  />
                )}
              </>
            )}

            {data && flatTasks && (
              <section className="task-section" aria-label={heading}>
                <div className={`columns${inTrash ? ' is-trash' : ''}`}>
                  <div className="columns-title">
                    <span>{heading}</span>
                    <span className="section-count">{flatTasks.length}</span>
                  </div>
                  <span className="columns-col">List</span>
                  <span className="columns-col">Due</span>
                  {!inTrash && <span aria-hidden="true" />}
                </div>
                {flatTasks.length > 0 ? (
                  <ul className="task-list">
                    {taskRows(flatTasks)}
                  </ul>
                ) : (
                  <EmptyState
                    icon={
                      view === 'trash'
                        ? 'trash'
                        : view === 'completed'
                          ? 'checkCircle'
                          : activeList
                            ? getListIcon(activeList.name)
                            : 'all'
                    }
                    title={
                      view === 'trash'
                        ? 'Trash is empty'
                        : view === 'completed'
                          ? 'No completed tasks'
                          : activeList
                            ? `${activeList.name} is empty`
                            : 'No open tasks'
                    }
                    description={
                      !inTrash && view !== 'completed'
                        ? 'Choose Add task to create your first task.'
                        : undefined
                    }
                  />
                )}
              </section>
            )}
          </div>
        </main>
      </div>

      <CreateTaskDialog
        dialogRef={formDialog}
        titleRef={titleRef}
        lists={lists}
        draft={draft}
        todayIso={todayIso}
        saving={saving}
        formError={formError}
        onDraftChange={updateDraft}
        onSubmit={submit}
        onClose={closeForm}
        onNativeClose={handleFormNativeClose}
      />

      <DeleteConfirmDialog
        dialogRef={confirmDialog}
        cancelButtonRef={cancelButton}
        preview={pendingDelete}
        task={pendingDeleteTask}
        todayIso={todayIso}
        saving={saving}
        onResolve={accept => void finishDelete(accept)}
      />
    </div>
  )
}

import { useEffect, useRef, useState, type FormEvent, type ReactEventHandler } from 'react'
import {
  applyTaskAction,
  createTask,
  readTasks,
  resolveDelete,
  sendCommand,
  type Clarification,
  type Candidate,
  type DeletePreview,
  type Snapshot,
  type TaskList,
  type Todo,
} from './api'
import { TaskIsland } from './TaskIsland'
import { TaskRow } from './TaskRow'
import { timeError } from './timeInput'
import { TaskNavigation, TopBar } from './TaskNavigation'
import { getListIcon, Icon, type IconName } from './icons'
import { CreateTaskDialog, DeleteConfirmDialog, type TaskDraft } from './TaskDialogs'
import {
  computeSidebarCounts,
  describeCandidate,
  formatHeaderDate,
  getListViewId,
  getLocalIsoDate,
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

function EmptyState({
  icon,
  title,
  description,
}: {
  icon?: IconName
  title: string
  description?: string
}) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-icon"><Icon name={icon} size={22} /></div>}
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
  const [command, setCommand] = useState('')
  const [choices, setChoices] = useState<Clarification>()
  const commandInput = useRef<HTMLInputElement>(null)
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
  const pendingFocus = useRef<'delete' | 'form' | 'complete' | 'command' | null>(null)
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

  function clearNotice() {
    setNotice('')
    setNoticeAction(null)
    setChoices(undefined)
  }

  function selectView(nextView: NavView, highlightId?: number) {
    setView(nextView)
    clearNotice()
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
          : target === 'command' ? commandInput.current : addTaskButton.current
    deleteTrigger.current = null
    completeTrigger.current = null
    restoreFocus(trigger, statusActionRef.current ?? headingRef.current)
  }, [pendingDelete, saving, loading, view])

  function openForm() {
    clearNotice()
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
    const time = draft.dueTime

    if (!trimmedTitle) {
      setFormError('Enter a task title.')
      titleRef.current?.focus()
      return
    }
    const invalidTime = timeError(time, Boolean(trimmedDate))
    if (invalidTime) {
      setFormError(invalidTime)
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
        due_time: time || null,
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
          due_time: time || null,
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

  async function showCompletion(id: number, listId: number, unchanged: boolean) {
    if (!await refresh({ id, listId, state: 'done' })) return
    setRecent(id)
    if (view === 'today') setTodayCompletedOpen(true)
    setNotice(unchanged ? 'Task was already completed.' : 'Task completed.')
    setNoticeAction({ label: 'View in Completed', targetView: 'completed', highlightId: id })
  }

  function currentCandidate(choice: Candidate) {
    return todos.find(task => task.id === choice.id && task.list_id === commandList?.id &&
      task.version === choice.version && task.title === choice.title && !task.deleted_at)
  }

  function cancelChoices() {
    clearNotice()
    commandInput.current?.focus()
  }

  async function runCommand(choice?: Candidate) {
    if (busy || !commandList || !command.trim() || pendingDelete) return
    const listId = commandList.id
    headingRef.current?.scrollIntoView({ block: 'nearest' })
    setSaving(true)
    clearNotice()
    setError('')
    pendingFocus.current = 'command'
    try {
      if (choice && (!choices?.action || !currentCandidate(choice))) {
        throw new Error('The list changed. Check the tasks and send the command again.')
      }
      const result = choice && choices?.action
        ? await applyTaskAction(listId, choice.version, choices.action, choice.id)
        : await sendCommand(listId, command.trim())
      if (result.kind === 'clarify') {
        setChoices(result)
        setNotice(result.candidates.length
          ? 'Choose the task you meant.'
          : 'Try Add tea, Complete tea or Delete #12. Use Add task for dates and times.')
        return
      }
      if (result.kind === 'preview') {
        const target = todos.find(task => task.id === result.id && task.list_id === listId)
        if (!target || target.deleted_at || target.title !== result.title) {
          throw new TypeError('Unverified delete preview.')
        }
        setPendingDelete(result)
      } else if (result.kind === 'applied' && result.action === 'create_todo') {
        if (await refresh({ id: result.id, listId, state: 'open' })) {
          setRecent(result.id)
          setNotice('Task created.')
          setNoticeAction({ label: 'View in ' + commandList.name, targetView: `list:${listId}`, highlightId: result.id })
        }
      } else {
        await showCompletion(result.id, listId, result.kind === 'unchanged')
      }
      setCommand('')
    } catch (err) {
      await recover(err, 'Command result uncertain. Check the list before retrying.')
    } finally {
      setSaving(false)
    }
  }

  async function complete(task: Todo, checkbox: HTMLInputElement) {
    if (saving || task.status !== 'open' || task.deleted_at) return
    completeTrigger.current = checkbox
    pendingFocus.current = 'complete'
    setSaving(true)
    clearNotice()
    setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'complete_todo', task.id)
      if ('action' in result && result.action !== 'complete_todo') {
        throw new TypeError('Unexpected action response.')
      }
      await showCompletion(task.id, task.list_id, result.kind === 'unchanged')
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
    clearNotice()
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
    clearNotice()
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
  const commandList = activeList ?? inboxList ?? lists[0]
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
    <div className={collapsed ? 'app collapsed' : 'app'} onKeyDown={event => {
      if (event.key === 'Escape' && choices?.candidates.length) cancelChoices()
    }}>
      <TopBar collapsed={collapsed} toggle={() => setCollapsed(!collapsed)}>
        <TaskIsland inputRef={commandInput} text={command} listName={commandList?.name}
          busy={busy} demo={data?.mode === 'mock'}
          onEdit={text => {
            setCommand(text)
            if (choices) clearNotice()
          }}
          onSend={() => void runCommand()} />
      </TopBar>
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

            {choices && choices.candidates.length > 0 && (
              <div className="command-choices" role="group" aria-label="Choose a task">
                {choices.candidates.map(candidate => {
                  const task = currentCandidate(candidate)
                  if (!task || !commandList) return <span key={candidate.id}>Task changed. Reload the list.</span>
                  return <button type="button" key={candidate.id} className="status-action" disabled={busy}
                    onClick={() => void runCommand(candidate)}>
                    {choices.action === 'delete_todo' ? 'Move to Trash' : 'Complete'} · {describeCandidate(task, commandList.name, todayIso)}
                  </button>
                })}
                <button type="button" className="status-action" onClick={cancelChoices}>Cancel</button>
              </div>
            )}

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
                  <EmptyState title="Nothing scheduled for today" />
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

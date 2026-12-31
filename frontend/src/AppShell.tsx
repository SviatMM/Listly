import { useEffect, useRef, useState, type FormEvent } from 'react'
import { applyTaskAction, createTask, readTasks, resolveDelete, type DeletePreview, type Snapshot, type TaskList, type Todo } from './api'
import { createLatestRequestGuard, isReloadDisabled, restoreFocus, runLatestRefresh } from './uiGuards'

const paths = {
  tasks: 'M3 6l2 2 4-5 M12 6h9 M3 16l2 2 4-5 M12 16h9',
  inbox: 'M3 14l3-10h12l3 10v6H3z M3 14h5l2 3h4l2-3h5',
  folder: 'M2 5h8l2 3h10v12H2z',
  calendar: 'M3 5h18v16H3z M7 3v4m10-4v4M3 10h18',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  plus: 'M5 12h14M12 5v14',
  trash: 'M3 6h18 M8 6V4h8v2 M19 6l-1 14H6L5 6 M10 11v5m4-5v5',
}

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>
}

function TaskRow({ task, list, view, busy, recent, onComplete, onDelete }: {
  task: Todo; list?: TaskList; view: View; busy: boolean; recent: boolean
  onComplete: (task: Todo, checkbox: HTMLInputElement) => void; onDelete: (task: Todo, button: HTMLButtonElement) => void
}) {
  const complete = view === 'completed'
  const inTrash = view === 'trash'
  return <li className={[complete && 'is-complete', recent && 'recent'].filter(Boolean).join(' ')}>
    <div className="task-main">
      {!inTrash && <label className="complete-control">
        <input type="checkbox" checked={complete} disabled={complete || busy}
          aria-label={complete ? `${task.title} completed (task ${task.id})` : `Mark ${task.title} complete (task ${task.id})`}
          onChange={event => onComplete(task, event.currentTarget)} />
      </label>}
      <div><strong>{task.title}</strong>
        {task.description && <p>{task.description}</p>}
      </div>
    </div>
    <span><Icon name="folder" />{list?.name || 'Unknown list'}</span>
    <span>{task.due_date && <Icon name="calendar" />}{task.due_date || '—'} {task.due_time}</span>
    {!inTrash && <button className="icon-button delete-task" disabled={busy}
      aria-label={`Move ${task.title} (task ${task.id}) to Trash`}
      onClick={event => onDelete(task, event.currentTarget)}><Icon name="trash" /></button>}
  </li>
}

type View = 'open' | 'completed' | 'trash'

export function AppShell() {
  const [data, setData] = useState<Snapshot>()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [recent, setRecent] = useState<number>()
  const [view, setView] = useState<View>('open')
  const [pendingDelete, setPendingDelete] = useState<DeletePreview>()
  const refreshGuard = useRef(createLatestRequestGuard())
  const confirmDialog = useRef<HTMLDialogElement>(null)
  const deleteTrigger = useRef<HTMLButtonElement | null>(null)
  const completeTrigger = useRef<HTMLInputElement | null>(null)
  const addTaskButton = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const pendingFocus = useRef<'delete' | 'form' | 'complete' | null>(null)
  const pendingCreation = useRef<number | null>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const formDialog = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLInputElement>(null)

  async function refresh(expected?: { id: number; listId: number; state: 'open' | 'done' | 'trash' }): Promise<boolean> {
    return runLatestRefresh({
      guard: refreshGuard.current,
      load: readTasks,
      onStart: () => setError(''),
      onLoadingChange: setLoading,
      onData: snapshot => {
        setData(snapshot)
        if (pendingCreation.current && snapshot.todos.some(task => task.id === pendingCreation.current)) {
          pendingCreation.current = null
          if (formDialog.current) {
            formDialog.current.returnValue = ''
            formDialog.current.querySelector('form')?.reset()
          }
        }
        if (expected) {
          const task = snapshot.todos.find(item => item.id === expected.id)
          const verified = task?.list_id === expected.listId &&
            (expected.state === 'trash' ? task.deleted_at !== null : task.deleted_at === null && task.status === expected.state)
          if (!verified) {
            setError('The server response did not match the current task state. Reload to check before trying again.')
            return false
          }
        }
        return true
      },
      onError: () => {
        setError('The server response could not be verified. Reload the task list before trying this action again.')
      },
    })
  }

  useEffect(() => { void refresh() }, [])

  useEffect(() => {
    if (!pendingDelete || !confirmDialog.current) return
    confirmDialog.current.showModal()
    cancelButton.current?.focus()
  }, [pendingDelete])

  useEffect(() => {
    if (saving || loading || pendingDelete || formDialog.current?.open || confirmDialog.current?.open) return
    const target = pendingFocus.current
    if (!target) return
    pendingFocus.current = null
    const trigger = target === 'delete' ? deleteTrigger.current
      : target === 'complete' ? completeTrigger.current
        : addTaskButton.current
    deleteTrigger.current = null
    completeTrigger.current = null
    restoreFocus(trigger, headingRef.current)
  }, [pendingDelete, saving, loading, view])

  function openForm() {
    setNotice('')
    if (!formDialog.current) return
    pendingCreation.current = null
    setFormError(formDialog.current.returnValue === 'unconfirmed'
      ? 'Draft restored. Check the list for this task before retrying.' : '')
    formDialog.current.returnValue = ''
    formDialog.current.showModal()
    title.current?.focus()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const fields = new FormData(event.currentTarget)
    const value = (key: string) => String(fields.get(key) ?? '').trim()
    if (!value('title')) { setFormError('Enter a task title.'); title.current?.focus(); return }
    if (value('time') && !value('date')) { setFormError('Choose a due date before setting a time.'); return }
    setSaving(true)
    setFormError('')
    try {
      const result = await createTask(Number(value('list')), {
        title: value('title'), description: value('description') || null,
        due_date: value('date') || null, due_time: value('time') || null,
      })
      const verified = await refresh({ id: result.id, listId: result.list_id, state: 'open' })
      if (!verified) pendingCreation.current = result.id
      pendingFocus.current = 'form'
      formDialog.current?.close(verified ? '' : 'unconfirmed')
      if (verified) {
        setView('open')
        setRecent(result.id)
        setNotice('Task created.')
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError) {
        pendingFocus.current = 'form'
        formDialog.current?.close('unconfirmed')
        setNotice('Save could not be confirmed. Check the list before retrying. Add task reopens your draft.')
        await refresh()
      } else setFormError(err instanceof Error ? err.message : 'Could not save task.')
    } finally { setSaving(false) }
  }

  async function recover(err: unknown, fallback: string) {
    const refreshed = await refresh()
    const message = err instanceof Error && !(err instanceof TypeError) ? err.message : fallback
    setError(refreshed ? message : message + ' Reload the list before retrying.')
  }

  async function complete(task: Todo, checkbox: HTMLInputElement) {
    if (saving || task.status !== 'open' || task.deleted_at) return
    completeTrigger.current = checkbox
    pendingFocus.current = 'complete'
    setSaving(true); setNotice(''); setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'complete_todo', task.id)
      if ('action' in result && result.action !== 'complete_todo') throw new TypeError('Unexpected action response.')
      const verified = await refresh({ id: task.id, listId: task.list_id, state: 'done' })
      if (verified) {
        setView('completed')
        setRecent(task.id)
        setNotice(result.kind === 'unchanged' ? 'Task was already completed.' : 'Task completed.')
      }
    } catch (err) {
      await recover(err, 'Completion could not be confirmed. Check Completed before retrying.')
    } finally { setSaving(false) }
  }

  async function startDelete(task: Todo, button: HTMLButtonElement) {
    if (saving || task.deleted_at) return
    deleteTrigger.current = button
    pendingFocus.current = 'delete'
    setSaving(true); setNotice(''); setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'delete_todo', task.id)
      if (result.kind !== 'preview' || result.title !== task.title) throw new TypeError('Preview did not match the selected task.')
      setPendingDelete(result)
    } catch (err) {
      await recover(err, 'Could not verify the task for deletion.')
    } finally { setSaving(false) }
  }

  async function finishDelete(accept: boolean) {
    const preview = pendingDelete
    if (!preview || saving) return
    setSaving(true); setNotice(''); setError('')
    try {
      const result = await resolveDelete(preview.token, accept)
      confirmDialog.current?.close()
      setPendingDelete(undefined)
      if (!accept) { setNotice('Delete cancelled.'); return }
      if (!('action' in result) || result.action !== 'delete_todo' || result.id !== preview.id || result.list_id !== preview.list_id) {
        throw new TypeError('Delete result did not match the preview.')
      }
      const verified = await refresh({ id: preview.id, listId: preview.list_id, state: 'trash' })
      if (verified) { setView('trash'); setRecent(preview.id); setNotice('Task moved to Trash.') }
    } catch (err) {
      confirmDialog.current?.close()
      setPendingDelete(undefined)
      await recover(err, 'Could not confirm the result. Check Trash before retrying.')
    } finally { setSaving(false) }
  }

  const lists = data?.lists ?? []
  const tasks = (data?.todos ?? []).filter(task => view === 'trash'
    ? task.deleted_at !== null
    : task.deleted_at === null && (view === 'completed' ? task.status === 'done' : task.status === 'open'))
  const heading = view === 'trash' ? 'Trash' : view === 'completed' ? 'Completed' : 'Inbox'
  return <>
    <aside>
      <div className="brand"><Icon name="tasks" />Tasks</div>
      <nav aria-label="Task views">
        {(['open', 'completed', 'trash'] as const).map(item => {
          const label = item === 'open' ? 'Inbox' : item === 'completed' ? 'Completed' : 'Trash'
          return <button key={item} className={`nav-item${view === item ? ' selected' : ''}`}
            aria-pressed={view === item} disabled={saving || loading}
            onClick={() => { setView(item); setNotice(''); setRecent(undefined) }}>
            <Icon name={item === 'trash' ? 'trash' : 'inbox'} />{label}
            {item === 'open' && <span>{(data?.todos ?? []).filter(task => !task.deleted_at && task.status === 'open').length}</span>}
          </button>
        })}
      </nav>
    </aside>
    <main>
      <section>
        <header>
          <div><h1 ref={headingRef} tabIndex={-1}>{heading}</h1><p>{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p></div>
          {view === 'open' && <button ref={addTaskButton} className="primary" onClick={openForm} disabled={!lists.length || loading || saving}>
            <Icon name="plus" />Add task
          </button>}
        </header>
        <div role="status" aria-live="polite">{notice || (loading && 'Loading tasks…')}</div>
        {error && <div role="alert">{error} <button disabled={isReloadDisabled(loading, saving)} onClick={() => refresh()}>Reload</button></div>}
        {data && <>
          <div className="columns"><div>{heading} <span>{tasks.length}</span></div><span>List</span><span>Due date &amp; time</span>{view !== 'trash' && <span className="action-heading">Actions</span>}</div>
          {tasks.length ? <ul>{tasks.map(task => <TaskRow key={task.id} task={task}
            list={lists.find(list => list.id === task.list_id)} view={view} busy={saving || loading} recent={recent === task.id}
            onComplete={complete} onDelete={startDelete} />)}</ul>
            : <div className="empty"><Icon name={view === 'trash' ? 'trash' : 'inbox'} /><h2>{view === 'trash' ? 'Trash is empty' : view === 'completed' ? 'No completed tasks' : 'Your inbox is empty'}</h2>
              {view === 'open' && <p>Choose Add task to create your first task.</p>}</div>}
        </>}
      </section>
    </main>
    <dialog ref={formDialog} aria-labelledby="heading" onCancel={e => { if (saving) e.preventDefault() }}
      onClose={event => {
        if (event.currentTarget.returnValue !== 'unconfirmed') event.currentTarget.querySelector('form')?.reset()
        if (saving || loading) {
          pendingFocus.current = 'form'
        } else {
          restoreFocus(addTaskButton.current, headingRef.current)
        }
      }}>
      <form onSubmit={submit}>
        <header><h2 id="heading">New task</h2>
          <button type="button" aria-label="Close" disabled={saving} onClick={() => formDialog.current?.close()}>×</button>
        </header>
        <fieldset disabled={saving}>
          <input ref={title} name="title" aria-label="Title" placeholder="Task title" required />
          <textarea name="description" aria-label="Description" placeholder="Add a description…" rows={2} />
          <label><Icon name="folder" />List<select name="list">{lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}</select></label>
          <label><Icon name="calendar" />Due date<input type="date" name="date" min="0001-01-01" max="9999-12-31" /></label>
          <label><Icon name="time" />Time<input type="time" name="time" /></label>
          {formError && <div role="alert">{formError}</div>}
          <footer><button type="button" onClick={() => formDialog.current?.close()}>Cancel</button>
            <button className="primary">{saving ? 'Saving…' : 'Create task'}</button></footer>
        </fieldset>
      </form>
    </dialog>
    <dialog ref={confirmDialog} aria-labelledby="delete-heading" aria-describedby="delete-description"
      onCancel={event => { event.preventDefault(); void finishDelete(false) }}>
      <h2 id="delete-heading">Move task to Trash?</h2>
      <p id="delete-description" className="delete-description">“{pendingDelete?.title}” · task {pendingDelete?.id}</p>
      <p className="dialog-note">The task will remain in Trash. You can cancel this action.</p>
      <footer><button ref={cancelButton} type="button" disabled={saving} onClick={() => void finishDelete(false)}>Cancel</button>
        <button className="danger" type="button" disabled={saving} onClick={() => void finishDelete(true)}>{saving ? 'Working…' : 'Move to Trash'}</button></footer>
    </dialog>
  </>
}

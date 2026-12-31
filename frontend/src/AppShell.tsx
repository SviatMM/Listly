import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createTask, readTasks, type Snapshot, type TaskList, type Todo } from './api'

const paths = {
  tasks: 'M3 6l2 2 4-5 M12 6h9 M3 16l2 2 4-5 M12 16h9',
  inbox: 'M3 14l3-10h12l3 10v6H3z M3 14h5l2 3h4l2-3h5',
  folder: 'M2 5h8l2 3h10v12H2z',
  calendar: 'M3 5h18v16H3z M7 3v4m10-4v4M3 10h18',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
  plus: 'M5 12h14M12 5v14',
  close: 'M6 6l12 12M6 18L18 6',
}

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>
}

function TaskRow({ task, list, recent }: { task: Todo; list?: TaskList; recent: boolean }) {
  return <li className={recent ? 'recent' : ''}>
    <div>
      <strong>{task.title}</strong>
      {task.description && <p>{task.description}</p>}
    </div>
    <span><Icon name="folder" />{list?.name}</span>
    <span>{task.due_date && <Icon name="calendar" />}
      {task.due_date || '—'} {task.due_time}
    </span>
  </li>
}

export function AppShell() {
  const [data, setData] = useState<Snapshot>()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [recent, setRecent] = useState<number>()
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLInputElement>(null)

  async function refresh(createdId?: number) {
    setLoading(true)
    setError('')
    try {
      const snapshot = await readTasks()
      setData(snapshot)
      if (createdId && !snapshot.todos.some(task => task.id === createdId)) {
        setError('The new task is missing from the list. Reload to check.')
      }
    } catch {
      setError('Could not refresh tasks. Check the local server.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void refresh() }, [])

  function openForm() {
    setNotice('')
    if (!dialog.current) return
    setFormError(dialog.current.returnValue === 'unconfirmed'
      ? 'Draft restored. Check the list for this task before retrying.'
      : '')
    dialog.current.returnValue = ''
    dialog.current.showModal()
    title.current?.focus()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const value = (key: string) => String(fields.get(key) ?? '').trim()
    if (!value('title')) {
      setFormError('Enter a task title.')
      title.current?.focus()
      return
    }
    if (value('time') && !value('date')) {
      setFormError('Choose a due date before setting a time.')
      return
    }
    setSaving(true)
    setFormError('')
    try {
      const result = await createTask(Number(value('list')), {
        title: value('title'), description: value('description') || null,
        due_date: value('date') || null, due_time: value('time') || null,
      })
      dialog.current?.close()
      setNotice('Task created.')
      setRecent(result.id)
      await refresh(result.id)
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError) {
        dialog.current?.close('unconfirmed')
        setNotice('Save could not be confirmed. Check the list before retrying. Add task reopens your draft.')
        await refresh()
      } else {
        setFormError(err instanceof Error ? err.message : 'Could not save task.')
      }
    } finally {
      setSaving(false)
    }
  }

  const tasks = data?.todos.filter(task => !task.deleted_at && task.status === 'open') ?? []
  const lists = data?.lists ?? []
  return <>
    <aside>
      <div className="brand"><Icon name="tasks" />Tasks</div>
      <div className="selected"><Icon name="inbox" />Inbox <span>{data && tasks.length}</span></div>
    </aside>
    <main>
      <section>
        <header>
          <div><h1>Inbox</h1><p>{new Date().toLocaleDateString('en-US', {
            weekday: 'long', month: 'long', day: 'numeric',
          })}</p></div>
          <button className="primary" onClick={openForm} disabled={!lists.length || loading || saving}>
            <Icon name="plus" />Add task
          </button>
        </header>
        <div role="status">{notice || (loading && 'Loading tasks…')}</div>
        {error && <div role="alert">{error} <button disabled={loading} onClick={() => refresh()}>Reload</button></div>}
        {data && <>
          <div className="columns"><div>Open <span>{tasks.length}</span></div><span>List</span><span>Due date &amp; time</span></div>
          {tasks.length ? <ul>{tasks.map(task => <TaskRow key={task.id} task={task}
            list={lists.find(list => list.id === task.list_id)} recent={recent === task.id} />)}</ul>
            : <div className="empty"><Icon name="inbox" /><h2>Your inbox is empty</h2>
              <p>Choose Add task to create your first task.</p></div>}
        </>}
      </section>
    </main>
    <dialog ref={dialog} aria-labelledby="heading" onCancel={e => { if (saving) e.preventDefault() }}
      onClose={event => {
        if (event.currentTarget.returnValue !== 'unconfirmed') {
          event.currentTarget.querySelector('form')?.reset()
        }
      }}>
      <form onSubmit={submit}>
        <header><h2 id="heading">New task</h2>
          <button type="button" aria-label="Close" disabled={saving} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        </header>
        <fieldset disabled={saving}>
          <input ref={title} name="title" aria-label="Title" placeholder="Task title" required />
          <textarea name="description" aria-label="Description" placeholder="Add a description…" rows={2} />
          <label><Icon name="folder" />List<select name="list">{lists.map(list =>
            <option key={list.id} value={list.id}>{list.name}</option>)}</select></label>
          <label><Icon name="calendar" />Due date<input type="date" name="date" min="0001-01-01" max="9999-12-31" /></label>
          <label><Icon name="time" />Time<input type="time" name="time" /></label>
          {formError && <div role="alert">{formError}</div>}
          <footer>
            <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button className="primary">{saving ? 'Saving…' : 'Create task'}</button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  </>
}

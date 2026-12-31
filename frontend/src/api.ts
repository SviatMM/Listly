export type TaskList = { id: number; name: string }
export type Fields = {
  title: string
  description: string | null
  due_date: string | null
  due_time: string | null
}
export type Todo = Fields & {
  id: number
  list_id: number
  status: 'open' | 'done'
  deleted_at: string | null
  version: number
}
export type Snapshot = {
  mode: 'mock' | 'live'
  lists: TaskList[]
  todos: Todo[]
}

export async function readTasks(): Promise<Snapshot> {
  const response = await fetch('/api/tasks', { cache: 'no-store' })
  if (!response.ok) throw new Error('Could not load tasks.')
  return response.json()
}

type Applied = { kind: 'applied'; action: 'create_todo'; id: number; list_id: number }

export async function createTask(listId: number, fields: Fields): Promise<Applied> {
  const response = await fetch('/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list_id: listId, proposal: { action: 'create_todo', ...fields } }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.message || 'Could not save task.')
  if (result?.kind !== 'applied' || result.action !== 'create_todo' ||
      result.list_id !== listId || !Number.isSafeInteger(result.id) || result.id < 1) {
    throw new TypeError('Unconfirmed create response.')
  }
  return result
}

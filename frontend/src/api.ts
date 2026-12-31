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

type AppliedCreate = { kind: 'applied'; action: 'create_todo'; id: number; list_id: number }

export type TaskAction = 'complete_todo' | 'delete_todo'
export type AppliedTask = { kind: 'applied'; action: TaskAction; id: number; list_id: number }
export type UnchangedTask = { kind: 'unchanged'; id: number }
export type DeletePreview = { kind: 'preview'; token: string; list_id: number; id: number; title: string }
export type Cancelled = { kind: 'cancelled' }

async function responseBody(response: Response): Promise<Record<string, unknown>> {
  let result: unknown
  try { result = await response.json() } catch { throw new TypeError('Unconfirmed server response.') }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError('Unconfirmed server response.')
  }
  if (!response.ok) {
    const message = (result as Record<string, unknown>).message
    throw new Error(typeof message === 'string' ? message : `Request failed (${response.status}).`)
  }
  return result as Record<string, unknown>
}

export async function createTask(listId: number, fields: Fields): Promise<AppliedCreate> {
  const response = await fetch('/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list_id: listId, proposal: { action: 'create_todo', ...fields } }),
  })
  const result = await responseBody(response)
  if (result?.kind !== 'applied' || result.action !== 'create_todo' ||
      result.list_id !== listId || typeof result.id !== 'number' || !Number.isSafeInteger(result.id) || result.id < 1) {
    throw new TypeError('Unconfirmed create response.')
  }
  return result as AppliedCreate
}

export async function applyTaskAction(
  listId: number, version: number, action: TaskAction, id: number,
): Promise<AppliedTask | UnchangedTask | DeletePreview> {
  const response = await fetch('/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list_id: listId, version, proposal: { action, id } }),
  })
  const result = await responseBody(response)
  if (action === 'complete_todo') {
    if (result.kind === 'applied' && result.action === action && result.list_id === listId && result.id === id) {
      return result as AppliedTask
    }
    if (result.kind === 'unchanged' && result.id === id) return result as UnchangedTask
  } else if (result.kind === 'preview' && result.list_id === listId && result.id === id &&
      typeof result.token === 'string' && result.token.length > 0 && typeof result.title === 'string') {
    return result as DeletePreview
  }
  throw new TypeError('Unconfirmed task action response.')
}

export async function resolveDelete(token: string, accept: boolean): Promise<AppliedTask | Cancelled> {
  const response = await fetch('/api/confirmations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, accept }),
  })
  const result = await responseBody(response)
  if (!accept && result.kind === 'cancelled') return result as Cancelled
  if (accept && result.kind === 'applied' && result.action === 'delete_todo' &&
      Number.isSafeInteger(result.id) && Number.isSafeInteger(result.list_id)) return result as AppliedTask
  throw new TypeError('Unconfirmed delete confirmation response.')
}

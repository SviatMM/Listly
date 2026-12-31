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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isTaskList(value: unknown): value is TaskList {
  return isRecord(value) && isPositiveInt(value.id) &&
    typeof value.name === 'string' && value.name.trim().length > 0
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    return false
  }
  // JS can normalize February 31 into March. Compare the UTC date with the original.
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function isTodo(value: unknown): value is Todo {
  if (!isRecord(value)) return false
  const validDueDate = value.due_date === null || isCalendarDate(value.due_date)
  const validDueTime = value.due_time === null ||
    (value.due_date !== null && typeof value.due_time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.due_time))
  const validDeletedAt = value.deleted_at === null ||
    (typeof value.deleted_at === 'string' && value.deleted_at.trim().length > 0)
  return isPositiveInt(value.id) &&
    isPositiveInt(value.list_id) &&
    typeof value.title === 'string' && value.title.trim().length > 0 &&
    isNullableString(value.description) &&
    (value.status === 'open' || value.status === 'done') &&
    validDueDate &&
    validDueTime &&
    validDeletedAt &&
    isPositiveInt(value.version)
}

function isSnapshot(value: unknown): value is Snapshot {
  return isRecord(value) &&
    (value.mode === 'mock' || value.mode === 'live') &&
    Array.isArray(value.lists) && value.lists.every(isTaskList) &&
    Array.isArray(value.todos) && value.todos.every(isTodo)
}

export async function readTasks(): Promise<Snapshot> {
  const response = await fetch('/api/tasks', { cache: 'no-store' })
  if (!response.ok) throw new Error('Could not load tasks.')
  const result = await responseBody(response)
  if (!isSnapshot(result)) throw new TypeError('Unconfirmed task list response.')
  return result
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
      result.list_id !== listId || !isPositiveInt(result.id)) {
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

export type Candidate = Pick<Todo, 'id' | 'title' | 'version'>
export type Clarification = { kind: 'clarify'; action?: TaskAction; candidates: Candidate[] }
type CommandResult = AppliedCreate | AppliedTask | UnchangedTask | DeletePreview | Clarification

export async function sendCommand(listId: number, text: string): Promise<CommandResult> {
  const response = await fetch('/api/commands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list_id: listId, text }),
  })
  const result = await responseBody(response)
  if (result.kind === 'clarify' && Array.isArray(result.candidates) &&
      (result.candidates.length === 0 || result.action === 'complete_todo' || result.action === 'delete_todo') &&
      result.candidates.every(row => isRecord(row) && isPositiveInt(row.id) &&
        isPositiveInt(row.version) && typeof row.title === 'string' && row.title.trim())) {
    return result as Clarification
  }
  if (isPositiveInt(result.id)) {
    if (result.kind === 'unchanged') return result as UnchangedTask
    if (result.list_id === listId) {
      if (result.kind === 'applied' && (result.action === 'create_todo' || result.action === 'complete_todo')) {
        return result as AppliedCreate | AppliedTask
      }
      if (result.kind === 'preview' && typeof result.token === 'string' && result.token &&
          typeof result.title === 'string' && result.title.trim()) return result as DeletePreview
    }
  }
  throw new TypeError('Unconfirmed command response.')
}

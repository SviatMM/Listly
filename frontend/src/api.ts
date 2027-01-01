import { getMessages } from './i18n.ts'
import type { InterfaceLanguage } from './preferences'
import { TIME_PATTERN } from './timeInput.ts'
import { filenameForAudioMime } from './voice.ts'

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
export type ActionMode = 'mock' | 'live'
export type PermissionMode = 'limited' | 'standard' | 'full'
export type SpeechLanguage = 'auto' | 'uk' | 'en'
export type Snapshot = {
  mode: ActionMode
  lists: TaskList[]
  todos: Todo[]
}
export type ServerSettings = {
  action_mode: ActionMode
  ai_permissions: PermissionMode
  has_model_api_key: boolean
  has_stt_api_key: boolean
  model_name: string | null
  stt_model: string | null
  instructions?: string
  speech_language: SpeechLanguage
  llm_ready: boolean
  stt_ready: boolean
  storage: string
  env_overrides: string[]
}
export type SettingsUpdate = {
  action_mode?: ActionMode
  ai_permissions?: PermissionMode
  api_key?: string
  clear_api_key?: boolean
  model_name?: string | null
  stt_model?: string | null
  instructions?: string
  speech_language?: SpeechLanguage
}

export const DEFAULT_TIMEOUT_MS = 15_000
export const TRANSCRIBE_TIMEOUT_MS = 30_000
export const FILE_COMMAND_TIMEOUT_MS = 30_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isTaskList(value: unknown): value is TaskList {
  return isRecord(value) && isPositiveInt(value.id) && isNonEmptyString(value.name)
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
    (value.due_date !== null && typeof value.due_time === 'string' && TIME_PATTERN.test(value.due_time))
  const validDeletedAt = value.deleted_at === null || isNonEmptyString(value.deleted_at)
  return isPositiveInt(value.id) &&
    isPositiveInt(value.list_id) &&
    isNonEmptyString(value.title) &&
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

async function requestJson(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onHttpError?: (response: Response) => never,
  externalSignal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (externalSignal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const controller = new AbortController()
  let timedOut = false
  let cancelled = false
  let triggerTimeout = () => {}
  let triggerCancel = () => {}
  const abortRace = new Promise<never>((_resolve, reject) => {
    triggerTimeout = () => {
      timedOut = true
      controller.abort()
      reject(new TypeError('Request timed out.'))
    }
    triggerCancel = () => {
      cancelled = true
      controller.abort()
      reject(new DOMException('Aborted', 'AbortError'))
    }
  })
  const onExternalAbort = () => triggerCancel()
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
  const timer = setTimeout(triggerTimeout, timeoutMs)
  try {
    const response = await Promise.race([
      fetch(url, { ...init, signal: controller.signal }),
      abortRace,
    ])
    if (!response.ok && onHttpError) {
      void response.body?.cancel().catch(() => {})
      onHttpError(response)
    }
    return await Promise.race([
      responseBody(response, controller.signal),
      abortRace,
    ])
  } catch (err) {
    if (cancelled) {
      throw new DOMException('Aborted', 'AbortError')
    }
    if (timedOut || controller.signal.aborted) {
      throw new TypeError('Request timed out.')
    }
    throw err
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

export async function readTasks(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Snapshot> {
  const result = await requestJson('/api/tasks', { cache: 'no-store' }, timeoutMs, () => {
    throw new Error('Could not load tasks.')
  })
  if (!isSnapshot(result)) throw new TypeError('Unconfirmed task list response.')
  return result
}

type AppliedCreate = { kind: 'applied'; action: 'create_todo'; id: number; list_id: number }

export type CommandAction = 'complete_todo' | 'delete_todo'
export type TaskAction = CommandAction | 'reopen_todo' | 'restore_todo' | 'trash_todo'
export type AppliedTask = { kind: 'applied'; action: TaskAction; id: number; list_id: number }
export type UnchangedTask = { kind: 'unchanged'; id: number }
export type DeletePreview = {
  kind: 'preview'
  action?: CommandAction
  token: string
  list_id: number
  id: number
  title: string
}
export type Cancelled = { kind: 'cancelled' }

async function responseBody(
  response: Response,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  let result: unknown
  try {
    result = await response.json()
  } catch {
    if (signal?.aborted) {
      throw new TypeError('Request timed out.')
    }
    if (!response.ok) {
      const msg = `Request failed (${response.status}).`
      if (response.status >= 400 && response.status < 500) {
        throw new Error(msg)
      }
      throw new TypeError(msg)
    }
    throw new TypeError('Unconfirmed server response.')
  }
  if (!isRecord(result)) {
    if (!response.ok) {
      const msg = `Request failed (${response.status}).`
      if (response.status >= 400 && response.status < 500) {
        throw new Error(msg)
      }
      throw new TypeError(msg)
    }
    throw new TypeError('Unconfirmed server response.')
  }
  if (!response.ok) {
    const message = isNonEmptyString(result.message)
      ? result.message.trim()
      : `Request failed (${response.status}).`
    throw new Error(message)
  }
  return result
}

export async function createList(
  name: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<TaskList> {
  const result = await requestJson('/api/lists', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }, timeoutMs)
  if (!isPositiveInt(result.id) || !isNonEmptyString(result.name)) {
    throw new TypeError('Unconfirmed list response.')
  }
  return { id: result.id, name: result.name }
}

export async function createTask(
  listId: number,
  fields: Fields,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<AppliedCreate> {
  const result = await requestJson('/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list_id: listId, proposal: { action: 'create_todo', ...fields } }),
  }, timeoutMs)
  if (result.kind !== 'applied' || result.action !== 'create_todo' ||
      result.list_id !== listId || !isPositiveInt(result.id)) {
    throw new TypeError('Unconfirmed create response.')
  }
  return result as AppliedCreate
}

export async function applyTaskAction(
  listId: number,
  version: number,
  action: TaskAction,
  id: number,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<AppliedTask | UnchangedTask | DeletePreview> {
  const result = await requestJson('/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list_id: listId, version, proposal: { action, id } }),
  }, timeoutMs)
  if (
    action === 'complete_todo' ||
    action === 'reopen_todo' ||
    action === 'restore_todo' ||
    action === 'trash_todo'
  ) {
    if (result.kind === 'applied' && result.action === action && result.list_id === listId && result.id === id) {
      return result as AppliedTask
    }
    if (result.kind === 'unchanged' && result.id === id &&
        (result.action === undefined || result.action === action) &&
        (result.list_id === undefined || result.list_id === listId)) {
      return result as UnchangedTask
    }
  } else if (result.kind === 'preview' && result.list_id === listId && result.id === id &&
      (result.action === undefined || result.action === 'delete_todo') &&
      isNonEmptyString(result.token) && isNonEmptyString(result.title)) {
    return result as DeletePreview
  }
  throw new TypeError('Unconfirmed task action response.')
}

export async function resolveDelete(
  token: string,
  accept: boolean,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  expectedAction?: CommandAction,
): Promise<AppliedTask | Cancelled> {
  const result = await requestJson('/api/confirmations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, accept }),
  }, timeoutMs)
  if (!accept && result.kind === 'cancelled') return result as Cancelled
  const validAction = expectedAction
    ? result.action === expectedAction
    : result.action === 'delete_todo' || result.action === 'complete_todo'
  if (accept && result.kind === 'applied' && validAction &&
      isPositiveInt(result.id) && isPositiveInt(result.list_id)) {
    return result as AppliedTask
  }
  throw new TypeError('Unconfirmed delete confirmation response.')
}

export type Candidate = Pick<Todo, 'id' | 'title' | 'version'>
export type ClarifyContext = { previous_command: string; question: string; fragments?: string[] }
export type Clarification = { kind: 'clarify'; action?: CommandAction; candidates: Candidate[]; question?: string }
type TitleDraft = { kind: 'draft'; title: string; list_id: number; due_date?: string; due_time?: string }
type CommandResult = TitleDraft | AppliedCreate | AppliedTask | UnchangedTask | DeletePreview | Clarification

function isCommandAction(value: unknown): value is CommandAction {
  return value === 'complete_todo' || value === 'delete_todo'
}

const FORBIDDEN_SINGLE_LINE_CHARS = /[\r\n\x00-\x1f\x7f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/
const FORBIDDEN_TRANSCRIPT_CHARS = /[\x00-\x08\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/

function readClarifyQuestion(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (!isNonEmptyString(value) || Array.from(value).length > 160 || FORBIDDEN_SINGLE_LINE_CHARS.test(value)) {
    throw new TypeError('Invalid clarification question.')
  }
  return value
}

const DRAFT_ALLOWED_KEYS = new Set(['kind', 'list_id', 'title', 'due_date', 'due_time'])

function readDraft(
  result: Record<string, unknown>,
  listId: number,
  localDate?: string,
): TitleDraft {
  if (result.list_id !== listId || !isNonEmptyString(result.title) || Array.from(result.title).length > 500 ||
    FORBIDDEN_SINGLE_LINE_CHARS.test(result.title)) {
    throw new TypeError('Invalid title suggestion.')
  }
  if (!Object.keys(result).every(key => DRAFT_ALLOWED_KEYS.has(key))) {
    throw new TypeError('Invalid title suggestion.')
  }
  const hasDate = result.due_date !== undefined
  const hasTime = result.due_time !== undefined
  if (hasTime && !hasDate) throw new TypeError('Invalid deadline.')
  if (hasDate) {
    if (!isCalendarDate(result.due_date)) throw new TypeError('Invalid deadline.')
    if (localDate && result.due_date < localDate) throw new TypeError('Invalid deadline.')
  }
  if (hasTime && (typeof result.due_time !== 'string' || !TIME_PATTERN.test(result.due_time))) {
    throw new TypeError('Invalid deadline.')
  }
  const draft: TitleDraft = { kind: 'draft', list_id: listId, title: result.title }
  if (hasDate) draft.due_date = result.due_date as string
  if (hasTime) draft.due_time = result.due_time as string
  return draft
}

export const fileTypes = '.jpg,.jpeg,.png,.webp,.pdf,.docx,.md,.json,.txt'

export function fileSelectionError(files: File[], lang: InterfaceLanguage = 'en'): string | null {
  const t = getMessages(lang).files
  if (files.length > 3) return t.tooMany
  for (const file of files) {
    if (file.webkitRelativePath || !fileTypes.split(',').includes(file.name.slice(file.name.lastIndexOf('.')).toLowerCase()) ||
        file.name.length > 180 || file.name.startsWith('.') || /[/\\\x00-\x1f\u202a-\u202e]|(?:^|[._-])(?:secrets?|credentials?|passwords?|env)\b/i.test(file.name)) {
      return t.invalidType
    }
    if (!file.size || file.size > 5 * 1024 * 1024) return t.invalidSize
  }
  return null
}

function encodeFile(file: File, lang: InterfaceLanguage = 'en') {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reader.onabort = () => reject(new Error(getMessages(lang).files.cannotRead))
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(file)
  })
}

export async function sendFileCommand(
  listId: number,
  text: string,
  files: File[],
  localDate?: string,
  clarifyContext?: ClarifyContext,
  lang: InterfaceLanguage = 'en',
  localTime?: string,
  localTimezone?: string,
): Promise<TitleDraft | Clarification> {
  const error = fileSelectionError(files, lang)
  if (error || !files.length) throw new Error(error ?? getMessages(lang).files.chooseToSend)
  const uploads = await Promise.all(files.map(async file => ({
    name: file.name, mime: file.type, data: await encodeFile(file, lang),
  })))
  const result = await requestJson('/api/commands/attachments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      list_id: listId,
      text: text.trim(),
      files: uploads,
      local_date: localDate,
      local_time: localTime,
      local_timezone: localTimezone,
      clarify_context: clarifyContext,
    }),
  }, FILE_COMMAND_TIMEOUT_MS)
  if (result.kind === 'draft') return readDraft(result, listId, localDate)
  if (result.kind === 'clarify' && Array.isArray(result.candidates) && result.candidates.length === 0 &&
      Object.keys(result).every(k => k === 'kind' || k === 'candidates' || k === 'question')) {
    const question = readClarifyQuestion(result.question)
    return question ? { kind: 'clarify', candidates: [], question } : { kind: 'clarify', candidates: [] }
  }
  throw new TypeError('Invalid file suggestion.')
}

export async function sendCommand(
  listId: number,
  text: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  localDate?: string,
  clarifyContext?: ClarifyContext,
  permissions: PermissionMode = 'limited',
  localTime?: string,
  localTimezone?: string,
): Promise<CommandResult> {
  const result = await requestJson('/api/commands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      list_id: listId,
      text,
      local_date: localDate,
      local_time: localTime,
      local_timezone: localTimezone,
      clarify_context: clarifyContext,
    }),
  }, timeoutMs)
  if (result.kind === 'draft') return readDraft(result, listId, localDate)
  if (result.kind === 'clarify' && Array.isArray(result.candidates)) {
    const validAction = result.candidates.length === 0
      ? (result.action === undefined || isCommandAction(result.action))
      : isCommandAction(result.action)
    const seenIds = new Set<number>()
    const validCandidates = result.candidates.every(row => {
      if (!isRecord(row) || !isPositiveInt(row.id) || !isPositiveInt(row.version) ||
          !isNonEmptyString(row.title) || seenIds.has(row.id)) {
        return false
      }
      seenIds.add(row.id)
      return true
    })
    if (validAction && validCandidates) {
      const question = readClarifyQuestion(result.question)
      const out: Clarification = { kind: 'clarify', candidates: result.candidates as Candidate[] }
      if (result.action !== undefined) out.action = result.action as CommandAction
      if (question !== undefined) out.question = question
      return out
    }
  }
  if (isPositiveInt(result.id)) {
    if (result.kind === 'unchanged' &&
        (result.action === undefined || result.action === 'complete_todo') &&
        (result.list_id === undefined || result.list_id === listId)) {
      return result as UnchangedTask
    }
    if (result.list_id === listId) {
      if (result.kind === 'applied') {
        if (permissions === 'limited') {
          throw new TypeError('Unconfirmed command response.')
        }
        if (result.action === 'create_todo' || result.action === 'complete_todo') {
          return result as AppliedCreate | AppliedTask
        }
        if (permissions === 'full' && result.action === 'delete_todo') {
          return result as AppliedTask
        }
      }
      if (result.kind === 'preview' &&
          (result.action === undefined || isCommandAction(result.action)) &&
          isNonEmptyString(result.token) && isNonEmptyString(result.title)) {
        return result as DeletePreview
      }
    }
  }
  throw new TypeError('Unconfirmed command response.')
}

function isPermissionMode(value: unknown): value is PermissionMode {
  return value === 'limited' || value === 'standard' || value === 'full'
}

function isServerSettings(value: unknown): value is ServerSettings {
  if (!isRecord(value)) return false
  // Fail closed if any unexpected secret field is ever present in a server response.
  if ('api_key' in value || 'model_api_key' in value || 'stt_api_key' in value) return false
  const validOverrides = Array.isArray(value.env_overrides) &&
    value.env_overrides.every(item => typeof item === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(item))
  return (value.action_mode === 'mock' || value.action_mode === 'live') &&
    isPermissionMode(value.ai_permissions) &&
    typeof value.has_model_api_key === 'boolean' &&
    typeof value.has_stt_api_key === 'boolean' &&
    isNullableString(value.model_name) &&
    isNullableString(value.stt_model) &&
    (value.instructions === undefined || (typeof value.instructions === 'string' && Array.from(value.instructions).length <= 500)) &&
    (value.speech_language === 'auto' || value.speech_language === 'uk' || value.speech_language === 'en') &&
    typeof value.llm_ready === 'boolean' &&
    typeof value.stt_ready === 'boolean' &&
    isNonEmptyString(value.storage) &&
    validOverrides
}

export async function readSettings(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<ServerSettings> {
  const result = await requestJson('/api/settings', { cache: 'no-store' }, timeoutMs, () => {
    throw new Error('Could not load settings.')
  })
  if (!isServerSettings(result)) throw new TypeError('Unconfirmed settings response.')
  return result
}

export async function updateSettings(
  patch: SettingsUpdate,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<ServerSettings> {
  const result = await requestJson('/api/settings', {
    method: 'PUT',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  }, timeoutMs)
  if (!isServerSettings(result) || (patch.instructions !== undefined && result.instructions !== patch.instructions)) {
    throw new TypeError('Unconfirmed settings response.')
  }
  return result
}

export async function transcribeAudio(
  audio: Blob,
  options?: { language?: string; signal?: AbortSignal; timeoutMs?: number },
): Promise<string> {
  const form = new FormData()
  form.append('audio', audio, filenameForAudioMime(audio.type))
  if (options?.language) {
    form.append('language', options.language)
  }
  const result = await requestJson(
    '/api/transcribe',
    { method: 'POST', body: form },
    options?.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS,
    undefined,
    options?.signal,
  )
  if (
    !isNonEmptyString(result.text) ||
    FORBIDDEN_TRANSCRIPT_CHARS.test(result.text) ||
    result.text.trim().length > 500
  ) {
    throw new TypeError('Unconfirmed transcription response.')
  }
  return result.text.trim()
}

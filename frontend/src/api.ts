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
export type SpeechLanguage = 'auto' | 'uk' | 'en'
export type Snapshot = {
  mode: ActionMode
  lists: TaskList[]
  todos: Todo[]
}
export type ServerSettings = {
  action_mode: ActionMode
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
  api_key?: string
  clear_api_key?: boolean
  model_name?: string | null
  stt_model?: string | null
  instructions?: string
  speech_language?: SpeechLanguage
}

export const DEFAULT_TIMEOUT_MS = 15_000
export const TRANSCRIBE_TIMEOUT_MS = 30_000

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
    (value.due_date !== null && typeof value.due_time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.due_time))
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

export type TaskAction = 'complete_todo' | 'delete_todo'
export type AppliedTask = { kind: 'applied'; action: TaskAction; id: number; list_id: number }
export type UnchangedTask = { kind: 'unchanged'; id: number }
export type DeletePreview = { kind: 'preview'; token: string; list_id: number; id: number; title: string }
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
      throw new TypeError(`Request failed (${response.status}).`)
    }
    throw new TypeError('Unconfirmed server response.')
  }
  if (!isRecord(result)) {
    if (!response.ok) {
      throw new TypeError(`Request failed (${response.status}).`)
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
  if (action === 'complete_todo') {
    if (result.kind === 'applied' && result.action === action && result.list_id === listId && result.id === id) {
      return result as AppliedTask
    }
    if (result.kind === 'unchanged' && result.id === id &&
        (result.action === undefined || result.action === 'complete_todo') &&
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
): Promise<AppliedTask | Cancelled> {
  const result = await requestJson('/api/confirmations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, accept }),
  }, timeoutMs)
  if (!accept && result.kind === 'cancelled') return result as Cancelled
  if (accept && result.kind === 'applied' && result.action === 'delete_todo' &&
      isPositiveInt(result.id) && isPositiveInt(result.list_id)) {
    return result as AppliedTask
  }
  throw new TypeError('Unconfirmed delete confirmation response.')
}

export type Candidate = Pick<Todo, 'id' | 'title' | 'version'>
export type Clarification = { kind: 'clarify'; action?: TaskAction; candidates: Candidate[] }
type TitleDraft = { kind: 'draft'; title: string; list_id: number; due_date?: string; due_time?: string }
type CommandResult = TitleDraft | AppliedCreate | AppliedTask | UnchangedTask | DeletePreview | Clarification

function isTaskAction(value: unknown): value is TaskAction {
  return value === 'complete_todo' || value === 'delete_todo'
}

const SPOKEN_HOUR_ALT =
  "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|" +
  "першій|другій|третій|четвертій|п'ятій|шостій|сьомій|восьмій|дев'ятій|десятій|одинадцятій|дванадцятій|" +
  "першу|другу|третю|четверту|п'яту|шосту|сьому|восьму|дев'яту|десяту|одинадцяту|дванадцяту|" +
  "одна|дві|три|чотири|п'ять|шість|сім|вісім|дев'ять|десять|одинадцять|дванадцять"
const UA_ORDINAL_HOUR_ALT =
  "першій|другій|третій|четвертій|п'ятій|шостій|сьомій|восьмій|дев'ятій|десятій|одинадцятій|дванадцятій|" +
  "першу|другу|третю|четверту|п'яту|шосту|сьому|восьму|дев'яту|десяту|одинадцяту|дванадцяту"
// Mirrors backend/commands.py POLITE_WORDS and complete/delete NATURAL_VERBS so
// non-create actions on clock-titled tasks never send local_date.
const POLITE_PREFIX_WORDS = new Set([
  'please', 'pls', 'could', 'can', 'would', 'you', 'hey', 'hi', 'listly', 'just', 'kindly',
  'i', 'want', 'need', 'to', "let's", 'lets',
  'будь', 'ласка', 'можеш', 'можете', 'привіт', 'просто', 'мені', 'хочу', 'треба', 'потрібно',
  'задачу', 'завдання', 'task', 'todo',
])
const NON_CREATE_VERBS = new Set([
  'complete', 'finish', 'mark', 'check', 'delete', 'remove', 'trash',
  'заверши', 'завершити', 'виконай', 'виконати', 'познач', 'відміть', 'закрий',
  'видали', 'видалити', 'прибери', 'прибрати',
])
const SCHEDULE_CUE_PATTERN = new RegExp(
  '(?:^|[^\\p{L}\\d_])(today|tomorrow|сьогодні|завтра|післязавтра)(?:$|[^\\p{L}\\d_])' +
  '|\\d{4}-\\d\\d-\\d\\d|\\d+:\\d+' +
  '|(?:^|[^\\p{L}\\d_])(?:о|об|в|у|на|at)\\s+\\d{1,2}[ .]\\d{2}(?:$|[^\\p{L}\\d_])' +
  `|(?:^|[^\\p{L}\\d_])(?:\\d{1,2}(?::\\d{2})?\\s*|(?:${SPOKEN_HOUR_ALT})\\s+)[ap]\\.?m\\.?(?=$|\\s|[.,!?;:])` +
  `|(?:^|[^\\p{L}\\d_])(?:\\d{1,2}(?::\\d{2})?|${SPOKEN_HOUR_ALT})(?:\\s+годин[іуа]?)?\\s+(?:ранку|вечора|дня|ночі)(?:$|[^\\p{L}\\d_])` +
  `|(?:^|[^\\p{L}\\d_])(?:\\d{1,2}(?::\\d{2})?|${SPOKEN_HOUR_ALT})(?:\\s+o'clock)?\\s+in\\s+the\\s+(?:morning|evening|afternoon|night)(?:$|[^\\p{L}\\d_])` +
  `|(?:^|[^\\p{L}\\d_])(?:\\d{1,2}|${SPOKEN_HOUR_ALT})\\s+(?:o'clock|годин[іуа]?)(?:$|[^\\p{L}\\d_])` +
  `|(?:^|[^\\p{L}\\d_])(?:at|о|об)\\s+(?:\\d{1,2}|${SPOKEN_HOUR_ALT}|noon|midnight|опівдні|опівночі)(?:$|[^\\p{L}\\d_])` +
  `|(?:^|[^\\p{L}\\d_])(?:в|у|на)\\s+(?:${UA_ORDINAL_HOUR_ALT}|опівдні|опівночі)(?:$|[^\\p{L}\\d_])` +
  '|(?:^|[^\\p{L}\\d_])(?:noon|midnight|опівдні|опівночі)(?:$|[^\\p{L}\\d_])',
  'iu',
)

function startsWithNonCreateVerb(folded: string): boolean {
  for (const raw of folded.split(' ')) {
    const token = raw.replace(/^[.,!?;:"'()[\]{}«»…—–\-“”‘’]+|[.,!?;:"'()[\]{}«»…—–\-“”‘’]+$/g, '').toLowerCase()
    if (!token) continue
    if (POLITE_PREFIX_WORDS.has(token)) continue
    return NON_CREATE_VERBS.has(token)
  }
  return false
}

export function isTodayCommand(text: string): boolean {
  return /(?:^|[^\p{L}\d_])(сьогодні|today)(?:$|[^\p{L}\d_])/iu.test(text)
}

export function isTomorrowCommand(text: string): boolean {
  return /(?:^|[^\p{L}\d_])(завтра|tomorrow)(?:$|[^\p{L}\d_])/iu.test(text)
}

export function hasScheduledCreateCue(text: string): boolean {
  const folded = text.normalize('NFC').replace(/[\u2018\u2019\u02bc]/g, "'").trim().replace(/\s+/g, ' ')
  if (!folded || startsWithNonCreateVerb(folded)) return false
  return SCHEDULE_CUE_PATTERN.test(folded)
}

function readDraft(
  result: Record<string, unknown>,
  listId: number,
  localDate?: string,
  commandText = '',
): TitleDraft {
  if (result.list_id !== listId || !isNonEmptyString(result.title) || Array.from(result.title).length > 500 ||
    /[\x00-\x1f\x7f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(result.title)) throw new TypeError('Invalid title suggestion.')
  if (localDate) {
    const hasTomorrow = isTomorrowCommand(commandText)
    if (hasTomorrow && isTodayCommand(commandText)) throw new TypeError('Invalid deadline.')
    const expectedDelta = hasTomorrow ? 86400000 : 0
    if (Object.keys(result).length !== 5 || !isCalendarDate(result.due_date) ||
      typeof result.due_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(result.due_time) ||
      Date.parse(result.due_date) - Date.parse(localDate) !== expectedDelta) throw new TypeError('Invalid deadline.')
    return { kind: 'draft', list_id: listId, title: result.title, due_date: result.due_date, due_time: result.due_time }
  }
  if (Object.keys(result).length !== 3) throw new TypeError('Invalid title suggestion.')
  return { kind: 'draft', list_id: listId, title: result.title }
}

export const fileTypes = '.jpg,.jpeg,.png,.webp,.pdf,.docx,.md,.json,.txt'

export function fileSelectionError(files: File[]): string | null {
  if (files.length > 3) return 'Choose up to three files.'
  for (const file of files) {
    if (file.webkitRelativePath || !fileTypes.split(',').includes(file.name.slice(file.name.lastIndexOf('.')).toLowerCase()) ||
        file.name.length > 180 || file.name.startsWith('.') || /[/\\\x00-\x1f\u202a-\u202e]|(?:^|[._-])(?:secrets?|credentials?|passwords?|env)\b/i.test(file.name)) {
      return 'Choose a non-sensitive JPG, PNG, WebP, PDF, DOCX, MD, JSON or TXT file.'
    }
    if (!file.size || file.size > 5 * 1024 * 1024) return 'Each file must be non-empty and at most 5 MiB.'
  }
  return null
}

function encodeFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reader.onabort = () => reject(new Error('Cannot read this file. Choose it again.'))
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(file)
  })
}

export async function sendFileCommand(listId: number, text: string, files: File[]): Promise<TitleDraft | Clarification> {
  const error = fileSelectionError(files)
  if (error || !files.length || !text.trim()) throw new Error(error ?? 'Include a command and files.')
  const uploads = await Promise.all(files.map(async file => ({
    name: file.name, mime: file.type, data: await encodeFile(file),
  })))
  const result = await requestJson('/api/commands/attachments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list_id: listId, text, files: uploads }),
  }, 30_000)
  if (result.kind === 'draft') return readDraft(result, listId)
  if (result.kind === 'clarify' && Array.isArray(result.candidates) && result.candidates.length === 0 &&
      Object.keys(result).length === 2) return { kind: 'clarify', candidates: [] }
  throw new TypeError('Invalid file suggestion.')
}

export async function sendCommand(
  listId: number,
  text: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  localDate?: string,
): Promise<CommandResult> {
  const result = await requestJson('/api/commands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list_id: listId, text, local_date: localDate }),
  }, timeoutMs)
  if (result.kind === 'draft') return readDraft(result, listId, localDate, text)
  if (result.kind === 'clarify' && Array.isArray(result.candidates)) {
    const validAction = result.candidates.length === 0
      ? (result.action === undefined || isTaskAction(result.action))
      : isTaskAction(result.action)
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
      return result as Clarification
    }
  }
  if (!localDate && isPositiveInt(result.id)) {
    if (result.kind === 'unchanged' &&
        (result.action === undefined || result.action === 'complete_todo') &&
        (result.list_id === undefined || result.list_id === listId)) {
      return result as UnchangedTask
    }
    if (result.list_id === listId) {
      if (result.kind === 'applied' && (result.action === 'create_todo' || result.action === 'complete_todo')) {
        return result as AppliedCreate | AppliedTask
      }
      if (result.kind === 'preview' &&
          (result.action === undefined || result.action === 'delete_todo') &&
          isNonEmptyString(result.token) && isNonEmptyString(result.title)) {
        return result as DeletePreview
      }
    }
  }
  throw new TypeError('Unconfirmed command response.')
}

const AUDIO_EXTENSIONS: Record<string, string> = {
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mp4': '.m4a',
  'audio/m4a': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/flac': '.flac',
}

function audioFilename(mime: string): string {
  const base = mime.split(';', 1)[0].trim().toLowerCase()
  return `recording${AUDIO_EXTENSIONS[base] ?? '.webm'}`
}

const FORBIDDEN_TRANSCRIPT_CHARS = /[\x00-\x08\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/

function isServerSettings(value: unknown): value is ServerSettings {
  if (!isRecord(value)) return false
  // Fail closed if any unexpected secret field is ever present in a server response.
  if ('api_key' in value || 'model_api_key' in value || 'stt_api_key' in value) return false
  const validOverrides = Array.isArray(value.env_overrides) &&
    value.env_overrides.every(item => typeof item === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(item))
  return (value.action_mode === 'mock' || value.action_mode === 'live') &&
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
  form.append('audio', audio, audioFilename(audio.type))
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

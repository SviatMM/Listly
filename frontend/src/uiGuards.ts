import { getMessages } from './i18n.ts'
import type { InterfaceLanguage } from './preferences'

export type LatestRequestGuard = {
  start(): number
  isLatest(requestId: number): boolean
}

export function createLatestRequestGuard(): LatestRequestGuard {
  let latestId = 0
  return {
    start() {
      latestId += 1
      return latestId
    },
    isLatest(requestId: number) {
      return requestId === latestId
    },
  }
}

export function isReloadDisabled(loading: boolean, saving: boolean): boolean {
  return loading || saving
}

export type LatestRefreshOptions<T> = {
  guard: LatestRequestGuard
  load(): Promise<T>
  onStart?(): void
  onData(data: T): boolean
  onError(): void
  onLoadingChange(loading: boolean): void
}

export async function runLatestRefresh<T>({
  guard,
  load,
  onStart,
  onData,
  onError,
  onLoadingChange,
}: LatestRefreshOptions<T>): Promise<boolean> {
  const requestId = guard.start()
  onLoadingChange(true)
  onStart?.()
  try {
    const snapshot = await load()
    if (!guard.isLatest(requestId)) return false
    return onData(snapshot)
  } catch {
    if (!guard.isLatest(requestId)) return false
    onError()
    return false
  } finally {
    if (guard.isLatest(requestId)) onLoadingChange(false)
  }
}

export type FocusableElement = {
  isConnected: boolean
  disabled?: boolean
  focus(): void
}

export function restoreFocus(
  primary: FocusableElement | null | undefined,
  fallback: FocusableElement | null | undefined,
): FocusableElement | null {
  if (primary && primary.isConnected && !primary.disabled) {
    primary.focus()
    return primary
  }
  if (fallback && fallback.isConnected && !fallback.disabled) {
    fallback.focus()
    return fallback
  }
  return null
}

export function shouldRestoreCommandFocus(
  active: FocusableElement | null | undefined,
  insideCommandForm: boolean,
  isRootContainer: boolean,
): boolean {
  if (!active || isRootContainer || insideCommandForm) return true
  return !active.isConnected || Boolean(active.disabled)
}

export function localizeClientError(err: unknown, fallback: string, lang: InterfaceLanguage = 'en'): string {
  const t = getMessages(lang).status
  if (err instanceof TypeError) {
    if (err.message === 'Request timed out.') return t.requestTimedOut
    const statusMatch = /^Request failed \((\d+)\)\.$/.exec(err.message)
    if (statusMatch) return t.requestFailedStatus(statusMatch[1])
    return fallback
  }
  if (err instanceof Error) {
    const msg = err.message.trim()
    if (!msg || msg === 'Could not load settings.') return fallback
    const statusMatch = /^Request failed \((\d+)\)\.$/.exec(msg)
    if (statusMatch) return t.requestFailedStatus(statusMatch[1])
    return msg
  }
  return fallback
}

export function formatRecoveryError(err: unknown, fallback: string, lang: InterfaceLanguage = 'en'): string {
  const t = getMessages(lang).status
  if (err instanceof TypeError) {
    if (err.message === 'Request timed out.') {
      return t.checkListBeforeRetry(t.requestTimedOut)
    }
    const statusMatch = /^Request failed \((\d+)\)\.$/.exec(err.message)
    if (statusMatch) {
      return t.checkListBeforeRetry(t.requestFailedStatus(statusMatch[1]))
    }
    return fallback
  }
  return localizeClientError(err, fallback, lang)
}

export const MAX_CLARIFY_TURNS = 4
export const MAX_CLARIFY_TOTAL_CHARS = 1000

export type PendingClarify = {
  listId: number
  previousCommand: string
  fragments: string[]
  question: string
  turnCount: number
}

const POLITE_PREFIX_WORDS = new Set([
  'please', 'pls', 'could', 'can', 'would', 'you', 'hey', 'hi', 'listly', 'just', 'kindly',
  'будь', 'ласка', 'можеш', 'можете', 'привіт', 'просто',
])

const MUTATION_LEAD_WORDS = new Set([
  'complete', 'delete', 'remove', 'trash', 'finish', 'mark', 'check', 'clear', 'wipe', 'empty',
  'заверши', 'завершити', 'виконай', 'виконати', 'познач', 'відміть', 'закрий',
  'видали', 'видалити', 'прибери', 'прибрати', 'очисти', 'очисть',
])

const CREATE_LEAD_WORDS = new Set([
  'add', 'create', 'додай', 'додати', 'створи', 'створити', 'запиши', 'записати', 'напиши', 'написати',
])

const DECLARATIVE_LEAD_PATTERN = /^(?:мені\s+(?:треба|потрібно)|i\s+(?:need|have)\s+to)\s+(.+)$/i

const BARE_NON_TASK_UTTERANCES = new Set([
  'hello', 'hi', 'hey', 'привіт', 'ок', 'ok', 'так', 'yes', 'ні', 'no',
])

const UNSAFE_CLARIFY_SEED = /(?:;|:\/\/|[#№]\d|(?<![\p{L}\p{N}_])(?:не|ні|нет|don't|dont|not|never)\s+(?:додав[\p{L}]*|створ[\p{L}]*|запис[\p{L}]*|видал[\p{L}]*|заверш[\p{L}]*|add|create|delete|remove|complete)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])(?:delete|remove|clear|wipe|empty|видали|видалити|очисти|очисть)\s+(?:all|everything|всі|усі|все|усе|список)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])(?:set|switch|change|grant|enable|зміни|перемкни|увімкни)\s+(?:(?:to|на|в)\s+)?(?:(?:my|the|app|ai|listly)\s+)?(?:permissions?|full\s+access|full\s+mode|дозвол[\p{L}]*|повн[\p{L}]*\s+доступ[\p{L}]*)(?![\p{L}\p{N}_])|ai_permissions\s*=)/iu

const SCHEDULE_ONLY_TAIL = /^(?:(?:на|о|об|в|у|at|for|in|через|за)\s+|(?:сьогодні|завтра|today|tomorrow|пів\s*години|півтор[иа]\s+години|годину(?:\s+з\s+половиною)?|хвилину|half\s+(?:an\s+)?hour|(?:an?|one)\s+hour(?:\s+and\s+a\s+half)?|one\s+and\s+a\s+half\s+hours?|(?:a|one)\s+minute|\d{1,4}(?:[.,:]\d{1,2})?\s*(?:годин[іуа]?|год\.?|хвилин[иу]?|хв\.?|hours?|hrs?|hr|h|minutes?|mins?|min|m|o'clock|[ap]\.?m\.?)?|noon|midnight|опівдні|опівночі|ранку|вечора|дня|ночі|morning|evening|afternoon|night|in\s+the\s+(?:morning|evening|afternoon|night)|am|pm|і|та|and)\s*)+$/i

function safeTruncateCodePoints(text: string, maxCodePoints: number): string {
  return Array.from(text).slice(0, maxCodePoints).join('')
}

function isNonClarifiableSeed(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  const norm = trimmed.toLowerCase().replace(/[.,!?;:…]+$/g, '').trim()
  if (BARE_NON_TASK_UTTERANCES.has(norm)) return true
  if (UNSAFE_CLARIFY_SEED.test(trimmed)) return true
  return false
}

export function isIndependentIntentText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  if (/[#№]\d+/.test(trimmed)) return true
  const rawTokens = trimmed
    .toLowerCase()
    .split(/\s+/)
    .map(tok => tok.replace(/^[.,!?;:"'()[\]{}«»…—–-]+|[.,!?;:"'()[\]{}«»…—–-]+$/g, ''))
    .filter(Boolean)
  let idx = 0
  while (idx < rawTokens.length && POLITE_PREFIX_WORDS.has(rawTokens[idx])) idx += 1
  if (idx >= rawTokens.length) return false
  const lead = rawTokens[idx]
  if (MUTATION_LEAD_WORDS.has(lead)) return true
  if (CREATE_LEAD_WORDS.has(lead)) {
    const tail = rawTokens.slice(idx + 1).join(' ')
    if (tail && !SCHEDULE_ONLY_TAIL.test(tail)) return true
  }
  const restText = rawTokens.slice(idx).join(' ')
  const decl = DECLARATIVE_LEAD_PATTERN.exec(restText)
  if (decl && decl[1] && !SCHEDULE_ONLY_TAIL.test(decl[1])) return true
  return false
}

export function buildClarifyContext(
  pending: PendingClarify | null,
  listId: number,
  submittedText: string,
): { previous_command: string; question: string; fragments?: string[] } | undefined {
  if (!pending || pending.listId !== listId) return undefined
  if (isIndependentIntentText(submittedText)) return undefined
  return {
    previous_command: pending.previousCommand,
    question: pending.question,
    ...(pending.fragments.length > 1 ? { fragments: pending.fragments } : {}),
  }
}

export function nextPendingClarify(params: {
  mode: 'mock' | 'live' | undefined
  candidateCount: number
  previous?: PendingClarify | null
  hadActiveClarify?: boolean
  listId: number
  submittedText: string
  question: string
}): PendingClarify | null {
  if ((params.mode !== 'live' && params.mode !== 'mock') || params.candidateCount > 0) {
    return null
  }
  const trimmed = params.submittedText.trim()
  if (isNonClarifiableSeed(trimmed)) {
    return null
  }
  const prev = params.previous && params.previous.listId === params.listId ? params.previous : null
  const continuing = Boolean(prev) && !isIndependentIntentText(trimmed)

  if (continuing && prev) {
    if (prev.turnCount >= MAX_CLARIFY_TURNS) return null
    const nextFragments = [...prev.fragments]
    if (trimmed && nextFragments[nextFragments.length - 1] !== trimmed) {
      nextFragments.push(safeTruncateCodePoints(trimmed, 500))
    }
    // Enforce strict total code-point budget across accumulated fragments.
    const totalChars = nextFragments.reduce((sum, item) => sum + Array.from(item).length, 0)
    if (totalChars > MAX_CLARIFY_TOTAL_CHARS || nextFragments.length > MAX_CLARIFY_TURNS) {
      return null
    }
    return {
      listId: params.listId,
      previousCommand: safeTruncateCodePoints(nextFragments.join(' '), 500),
      fragments: nextFragments,
      question: params.question,
      turnCount: prev.turnCount + 1,
    }
  }

  if (params.hadActiveClarify && !prev) {
    return null
  }

  const initialFragment = trimmed ? safeTruncateCodePoints(trimmed, 500) : ''
  const fragments = initialFragment ? [initialFragment] : []
  return {
    listId: params.listId,
    previousCommand: initialFragment,
    fragments,
    question: params.question,
    turnCount: 1,
  }
}

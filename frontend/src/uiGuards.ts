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

export type PendingClarify = {
  listId: number
  previousCommand: string
  question: string
}

export function nextPendingClarify(params: {
  mode: 'mock' | 'live' | undefined
  candidateCount: number
  hadActiveClarify: boolean
  listId: number
  submittedText: string
  question: string
}): PendingClarify | null {
  if (params.mode !== 'live' || params.candidateCount > 0 || params.hadActiveClarify) {
    return null
  }
  return {
    listId: params.listId,
    previousCommand: Array.from(params.submittedText).slice(0, 500).join(''),
    question: params.question,
  }
}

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

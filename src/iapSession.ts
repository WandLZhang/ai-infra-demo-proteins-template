// Handles expired Identity-Aware Proxy (IAP) sessions for same-origin AJAX requests.
// Follows https://docs.cloud.google.com/iap/docs/sessions-howto:
//   - Sends X-Requested-With: XMLHttpRequest and credentials: 'same-origin' so IAP returns 401
//     instead of a 302 redirect when the session expires.
//   - Opens /?gcp-iap-mode=DO_SESSION_REFRESH and polls /api/session until the session recovers.
//   - Builds a fresh per-attempt timeout signal so retries after a slow refresh never inherit
//     an expired timeout, while preserving caller abort signals across both tries.

export const IAP_REFRESH_URL = '/?gcp-iap-mode=DO_SESSION_REFRESH'
export const IAP_PROBE_URL = '/api/session'
export const IAP_CLICK_TO_REFRESH_MESSAGE = 'IAP session expired. Click here to sign in again, or reload this page.'
export const IAP_REFRESHING_MESSAGE = 'Refreshing IAP sign-in...'
export const IAP_RELOAD_MESSAGE = 'IAP session expired. Reload this page to sign in again.'

export type IapSessionState = 'ok' | 'expired' | 'refreshing' | 'refresh-failed'

const DEFAULT_POLL_INTERVAL_MS = 500
const DEFAULT_REFRESH_TIMEOUT_MS = 20_000

type StateListener = (state: IapSessionState) => void

const listeners = new Set<StateListener>()
let sessionState: IapSessionState = 'ok'
let inFlightRefresh: Promise<boolean> | null = null

let pollIntervalMs = DEFAULT_POLL_INTERVAL_MS
let refreshTimeoutMs = DEFAULT_REFRESH_TIMEOUT_MS

function setSessionState(next: IapSessionState): void {
  if (sessionState === next) return
  sessionState = next
  for (const listener of listeners) {
    try {
      listener(next)
    } catch (err) {
      console.warn('IAP session listener failed:', err)
    }
  }
}

export function getIapSessionState(): IapSessionState {
  return sessionState
}

export function isIapSessionExpired(): boolean {
  return sessionState !== 'ok'
}

export function subscribeIapSessionState(listener: StateListener): () => void {
  listeners.add(listener)
  listener(sessionState)
  return () => {
    listeners.delete(listener)
  }
}

export function subscribeIapSessionExpired(listener: (expired: boolean) => void): () => void {
  return subscribeIapSessionState(state => listener(state !== 'ok'))
}

export function isSameOriginUrl(url: string): boolean {
  if (url.startsWith('/') && !url.startsWith('//')) return true
  if (typeof window === 'undefined') return false
  try {
    return new URL(url, window.location.origin).origin === window.location.origin
  } catch {
    return false
  }
}

/**
 * Combine an optional per-attempt timeout with an optional caller AbortSignal.
 * Each fetch attempt gets a fresh timeout signal while respecting caller aborts.
 */
export function buildAttemptSignal(
  timeoutMs?: number,
  callerSignal?: AbortSignal | null
): AbortSignal | undefined {
  const timeoutSignal = typeof timeoutMs === 'number' && timeoutMs > 0
    ? AbortSignal.timeout(timeoutMs)
    : undefined

  if (callerSignal && timeoutSignal) {
    if (typeof AbortSignal.any === 'function') {
      return AbortSignal.any([callerSignal, timeoutSignal])
    }
    const controller = new AbortController()
    const abortWith = (reason: unknown) => {
      if (!controller.signal.aborted) controller.abort(reason)
    }
    if (callerSignal.aborted) {
      abortWith(callerSignal.reason)
      return controller.signal
    }
    callerSignal.addEventListener('abort', () => abortWith(callerSignal.reason), { once: true })
    timeoutSignal.addEventListener('abort', () => abortWith(timeoutSignal.reason), { once: true })
    return controller.signal
  }
  return timeoutSignal ?? callerSignal ?? undefined
}

async function probeSession(): Promise<boolean> {
  try {
    const resp = await fetch(IAP_PROBE_URL, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      signal: AbortSignal.timeout(5000),
    })
    return resp.status !== 401 && resp.type !== 'opaqueredirect'
  } catch {
    return false
  }
}

function attemptSessionRefresh(userInitiated: boolean): Promise<boolean> {
  if (inFlightRefresh) return inFlightRefresh
  // Avoid opening popups on every poll tick after an automatic refresh already failed.
  if (sessionState !== 'ok' && !userInitiated) return Promise.resolve(false)
  if (typeof window === 'undefined') {
    setSessionState(userInitiated ? 'refresh-failed' : 'expired')
    return Promise.resolve(false)
  }

  const failState: IapSessionState = userInitiated ? 'refresh-failed' : 'expired'

  inFlightRefresh = (async () => {
    let win: Window | null = null
    try {
      win = window.open(IAP_REFRESH_URL, 'iap_session_refresh', 'width=520,height=640')
    } catch {
      win = null
    }
    if (!win) {
      setSessionState(failState)
      return false
    }

    if (userInitiated) setSessionState('refreshing')

    const deadline = Date.now() + refreshTimeoutMs
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, pollIntervalMs))
      const refreshed = await probeSession()
      if (refreshed) {
        try {
          if (!win.closed) win.close()
        } catch { /* ignore cross-origin window close errors */ }
        setSessionState('ok')
        return true
      }
      if (win.closed) {
        // Window closed before probe passed; run one final probe in case sign-in just completed.
        const finalCheck = await probeSession()
        if (finalCheck) {
          setSessionState('ok')
          return true
        }
        setSessionState(failState)
        return false
      }
    }

    setSessionState(failState)
    return false
  })().finally(() => {
    inFlightRefresh = null
  })

  return inFlightRefresh
}

/**
 * Trigger IAP session refresh from an explicit user click (such as the terminal control).
 */
export function triggerManualIapRefresh(): Promise<boolean> {
  return attemptSessionRefresh(true)
}

export interface IapFetchInit extends RequestInit {
  userInitiated?: boolean
  /** Per-attempt timeout in milliseconds. A fresh timeout signal is created for each try. */
  timeoutMs?: number
}

export async function iapFetch(url: string, init: IapFetchInit = {}): Promise<Response> {
  const { userInitiated = false, timeoutMs, signal: callerSignal, ...fetchInit } = init
  const sameOrigin = isSameOriginUrl(url)

  const buildInit = (): RequestInit => {
    const attemptSignal = buildAttemptSignal(timeoutMs, callerSignal)
    if (!sameOrigin) {
      return attemptSignal ? { ...fetchInit, signal: attemptSignal } : fetchInit
    }
    const headers = new Headers(fetchInit.headers)
    if (!headers.has('X-Requested-With')) {
      headers.set('X-Requested-With', 'XMLHttpRequest')
    }
    return {
      ...fetchInit,
      credentials: fetchInit.credentials ?? 'same-origin',
      headers,
      ...(attemptSignal ? { signal: attemptSignal } : {}),
    }
  }

  const resp = await fetch(url, buildInit())
  if (!sameOrigin) return resp

  if (resp.status === 401 || resp.type === 'opaqueredirect') {
    const iapGenerated = resp.headers?.get?.('X-Goog-IAP-Generated-Response') ?? null
    console.info('Same-origin 401 response:', {
      url,
      hasIapGeneratedResponseHeader: iapGenerated !== null,
      iapGeneratedResponseHeader: iapGenerated,
    })

    const refreshed = await attemptSessionRefresh(userInitiated)
    if (!refreshed) return resp

    if (callerSignal?.aborted) {
      throw callerSignal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
    }

    const retryResp = await fetch(url, buildInit())
    if (retryResp.status === 401 || retryResp.type === 'opaqueredirect') {
      setSessionState(userInitiated ? 'refresh-failed' : 'expired')
    } else {
      setSessionState('ok')
    }
    return retryResp
  }

  if (sessionState !== 'ok') setSessionState('ok')
  return resp
}

/** Reset state and timing knobs for unit tests. */
export function _resetIapSessionForTests(opts?: { pollIntervalMs?: number; refreshTimeoutMs?: number }): void {
  sessionState = 'ok'
  inFlightRefresh = null
  listeners.clear()
  pollIntervalMs = opts?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  refreshTimeoutMs = opts?.refreshTimeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS
}

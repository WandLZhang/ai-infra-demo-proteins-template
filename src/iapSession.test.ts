import test from 'node:test'
import assert from 'node:assert/strict'
import { iapFetch, _resetIapSessionForTests } from './iapSession'

test('iapFetch retry uses a fresh timeout when refresh takes longer than timeoutMs', async () => {
  _resetIapSessionForTests({ pollIntervalMs: 50, refreshTimeoutMs: 5000 })

  const origFetch = globalThis.fetch
  const origWindow = (globalThis as any).window
  const origInfo = console.info

  const infoLogs: unknown[][] = []
  let probeCalls = 0
  let targetCalls = 0
  let authed = false
  let closed = false

  console.info = (...args: unknown[]) => {
    infoLogs.push(args)
  }

  ;(globalThis as any).window = {
    location: { origin: 'https://demo.example' },
    open() {
      return {
        closed: false,
        close() {
          this.closed = true
          closed = true
        },
      }
    },
  }

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/session') {
      probeCalls += 1
      // Refresh takes ~350 ms (7 polls x 50 ms), longer than the 200 ms per-attempt timeout
      if (probeCalls >= 7) {
        authed = true
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response('Unauthorized', { status: 401 })
    }

    targetCalls += 1
    // Fail immediately if the caller's signal is already aborted!
    if (init?.signal?.aborted) {
      throw init.signal.reason ?? new DOMException('Aborted', 'AbortError')
    }

    if (!authed) {
      return new Response('Unauthorized', {
        status: 401,
        headers: { 'X-Goog-IAP-Generated-Response': 'true' },
      })
    }

    // Retry succeeds after 80 ms (within fresh 200 ms timeout, though > 430 ms since first try started)
    await new Promise(resolve => setTimeout(resolve, 80))
    if (init?.signal?.aborted) {
      throw init.signal.reason ?? new DOMException('Aborted', 'AbortError')
    }
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
  }) as typeof fetch

  try {
    const resp = await iapFetch('/gcs/wz-nih-demo-shared/job/manifest.json', { timeoutMs: 200 })
    assert.equal(resp.status, 200)
    assert.equal(targetCalls, 2)
    assert.equal(closed, true)
    assert.ok(probeCalls >= 7)
    // Verify X-Goog-IAP-Generated-Response presence was logged on the 401
    const iapLog = infoLogs.find(args => args[0] === 'Same-origin 401 response:')
    assert.ok(iapLog)
    assert.equal((iapLog[1] as any).hasIapGeneratedResponseHeader, true)
  } finally {
    globalThis.fetch = origFetch
    ;(globalThis as any).window = origWindow
    console.info = origInfo
    _resetIapSessionForTests()
  }
})

test('iapFetch honors caller AbortController across refresh and skips retry when aborted', async () => {
  _resetIapSessionForTests({ pollIntervalMs: 40, refreshTimeoutMs: 5000 })

  const origFetch = globalThis.fetch
  const origWindow = (globalThis as any).window
  const origInfo = console.info
  console.info = () => {}

  const controller = new AbortController()
  let targetCalls = 0
  let probeCalls = 0

  ;(globalThis as any).window = {
    location: { origin: 'https://demo.example' },
    open() {
      return { closed: false, close() { this.closed = true } }
    },
  }

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/session') {
      probeCalls += 1
      if (probeCalls === 1) {
        controller.abort(new DOMException('Component unmounted', 'AbortError'))
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
    targetCalls += 1
    return new Response('Unauthorized', { status: 401 })
  }) as typeof fetch

  try {
    await assert.rejects(
      () => iapFetch('/gcs/wz-nih-demo-shared/job/esmfold-tpu.pdb', { signal: controller.signal, timeoutMs: 1000 }),
      (err: any) => err?.name === 'AbortError'
    )
    assert.equal(targetCalls, 1)
  } finally {
    globalThis.fetch = origFetch
    ;(globalThis as any).window = origWindow
    console.info = origInfo
    _resetIapSessionForTests()
  }
})

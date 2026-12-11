import test from 'node:test'
import assert from 'node:assert/strict'
import { createTokenCache, parseJwtExpMs, isTokenUsable, ID_TOKEN_REFRESH_BUFFER_MS } from './tokens.mjs'
import { createApp } from '../server.mjs'

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    await fn(baseUrl)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

test('parseJwtExpMs decodes exp claim and handles malformed tokens', () => {
  const tok = makeJwt({ exp: 1_800_000_000, aud: 'https://example.run.app' })
  assert.equal(parseJwtExpMs(tok), 1_800_000_000_000)
  assert.equal(parseJwtExpMs('not-a-jwt'), null)
  assert.equal(parseJwtExpMs(makeJwt({ sub: 'no-exp' })), null)
  assert.equal(parseJwtExpMs('a.!!!.c'), null)
})

test('ID token cache reads exp claim and refreshes when less than 5 minutes remain', async () => {
  let nowMs = 1_800_000_000_000
  let fetchCount = 0
  const cache = createTokenCache({
    now: () => nowMs,
    async fetchAccessToken() {
      return { token: 'acc-1', expiresInSec: 3600 }
    },
    async fetchIdToken() {
      fetchCount += 1
      // First token has only 10 minutes left (simulating a cached metadata token)
      // Second token has 60 minutes left
      const ttlSec = fetchCount === 1 ? 10 * 60 : 60 * 60
      return makeJwt({ exp: Math.floor(nowMs / 1000) + ttlSec, n: fetchCount })
    },
  })

  const t1 = await cache.getIdToken('https://state.example')
  assert.equal(fetchCount, 1)

  // At +4m59s (5m01s remaining): still reusable
  nowMs += 4 * 60 * 1000 + 59 * 1000
  assert.equal(await cache.getIdToken('https://state.example'), t1)
  assert.equal(fetchCount, 1)

  // At +5m00s (exactly 5m00s remaining, NOT strictly more than 5m): must refresh
  nowMs += 1000
  const t2 = await cache.getIdToken('https://state.example')
  assert.notEqual(t2, t1)
  assert.equal(fetchCount, 2)

  // Verify boundary helper directly
  assert.equal(isTokenUsable({ token: 'x', expiresAtMs: nowMs + ID_TOKEN_REFRESH_BUFFER_MS }, nowMs), false)
  assert.equal(isTokenUsable({ token: 'x', expiresAtMs: nowMs + ID_TOKEN_REFRESH_BUFFER_MS + 1 }, nowMs), true)
})

test('state server 401/403 drops cached ID token, retries once, logs both answers, and succeeds on recovery', async () => {
  let idFetches = 0
  const logs = []
  const errors = []
  const seenAuth = []

  const tokenCache = createTokenCache({
    async fetchAccessToken() {
      return { token: 'acc', expiresInSec: 3600 }
    },
    async fetchIdToken() {
      idFetches += 1
      return makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, n: idFetches })
    },
  })

  const app = createApp({
    stateServerUrl: 'https://state.example',
    tokenCache,
    logger: {
      log: msg => logs.push(msg),
      error: msg => errors.push(msg),
    },
    async fetchImpl(url, init) {
      seenAuth.push(init.headers.Authorization)
      if (seenAuth.length === 1) {
        return new Response('token expired upstream', { status: 401, headers: { 'content-type': 'text/plain' } })
      }
      return new Response(JSON.stringify({ status: 'ok', bucket: 'wz-nih-demo-shared' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })

  await withServer(app, async baseUrl => {
    const resp = await fetch(`${baseUrl}/api/health`)
    assert.equal(resp.status, 200)
    const body = await resp.json()
    assert.equal(body.status, 'ok')
  })

  assert.equal(idFetches, 2)
  assert.equal(seenAuth.length, 2)
  assert.notEqual(seenAuth[0], seenAuth[1])
  assert.ok(errors.some(e => e.includes('state_server_auth_retry') && e.includes('401') && e.includes('token expired upstream')))
  assert.ok(errors.some(e => e.includes('state_server_auth_retry_result') && e.includes('"status":200')))
})

test('state server persistent 401/403 maps to 502 JSON error and logs URL, status, and first 300 bytes', async () => {
  const errors = []
  const longBody = 'A'.repeat(250) + 'B'.repeat(200)
  let idFetches = 0

  const tokenCache = createTokenCache({
    async fetchAccessToken() {
      return { token: 'acc', expiresInSec: 3600 }
    },
    async fetchIdToken() {
      idFetches += 1
      return makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, n: idFetches })
    },
  })

  const app = createApp({
    stateServerUrl: 'https://state.example',
    tokenCache,
    logger: { log: () => {}, error: msg => errors.push(msg) },
    async fetchImpl() {
      return new Response(longBody, { status: 403, headers: { 'content-type': 'text/plain' } })
    },
  })

  await withServer(app, async baseUrl => {
    const resp = await fetch(`${baseUrl}/api/submit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Authenticated-User-Email': 'accounts.google.com:admin@williszhang.altostrat.com',
      },
      body: JSON.stringify({ protein_id: 'brca1' }),
    })
    assert.equal(resp.status, 502)
    const json = await resp.json()
    assert.equal(json.error, 'State server authentication failed')
  })

  assert.equal(idFetches, 2)
  const failedLog = errors.map(e => JSON.parse(e)).find(o => o.event === 'state_server_auth_failed')
  assert.ok(failedLog)
  assert.equal(failedLog.upstream, 'https://state.example/api/submit')
  assert.equal(failedLog.status, 403)
  assert.equal(Buffer.byteLength(failedLog.body_preview, 'utf8'), 300)
})

test('GCS 401/403 maps to 502 while GCS 404 stays 404 and >=400 errors are logged', async () => {
  const errors = []
  let mode = 403

  const tokenCache = createTokenCache({
    async fetchAccessToken() {
      return { token: 'acc', expiresInSec: 3600 }
    },
    async fetchIdToken() {
      return makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 })
    },
  })

  const app = createApp({
    stateServerUrl: 'https://state.example',
    tokenCache,
    logger: { log: () => {}, error: msg => errors.push(msg) },
    async fetchImpl() {
      if (mode === 401) return new Response('gcs unauth', { status: 401 })
      if (mode === 403) return new Response('gcs forbidden', { status: 403 })
      if (mode === 404) return new Response('No such object', { status: 404 })
      return new Response('gcs internal err', { status: 500 })
    },
  })

  await withServer(app, async baseUrl => {
    mode = 403
    const r403 = await fetch(`${baseUrl}/gcs/wz-nih-demo-shared/job/manifest.json`)
    assert.equal(r403.status, 502)
    assert.equal((await r403.json()).error, 'GCS backend authentication failed')

    mode = 401
    const r401 = await fetch(`${baseUrl}/gcs/wz-nih-demo-shared/job/manifest.json`)
    assert.equal(r401.status, 502)

    mode = 404
    const r404 = await fetch(`${baseUrl}/gcs/wz-nih-demo-shared/job/esmfold-tpu.pdb`)
    assert.equal(r404.status, 404)
    assert.equal(await r404.text(), 'No such object')

    mode = 500
    const r500 = await fetch(`${baseUrl}/gcs/wz-nih-demo-shared/job/manifest.json`)
    assert.equal(r500.status, 500)
  })

  const parsed = errors.map(e => JSON.parse(e))
  assert.ok(parsed.some(o => o.event === 'gcs_upstream_auth_failed' && o.status === 403 && o.upstream.includes('job/manifest.json')))
  assert.ok(parsed.some(o => o.event === 'gcs_upstream_auth_failed' && o.status === 401))
  assert.ok(parsed.some(o => o.event === 'gcs_upstream_http_error' && o.status === 404 && o.upstream.includes('job/esmfold-tpu.pdb')))
  assert.ok(parsed.some(o => o.event === 'gcs_upstream_http_error' && o.status === 500))
})

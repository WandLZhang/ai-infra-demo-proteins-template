import express from 'express'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { validateGcsProxyRequest } from './server/proxyRules.mjs'
import { createTokenCache } from './server/tokens.mjs'

const execFileAsync = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))

const PORT = Number(process.env.PORT || 8080)
const DEFAULT_DIST_DIR = resolve(process.env.DIST_DIR || join(__dirname, 'dist'))
const DEFAULT_STATE_SERVER_URL = (process.env.STATE_SERVER_URL || 'https://protein-demo-server-3wjrrf7zda-ul.a.run.app').replace(/\/+$/, '')
const ON_CLOUD_RUN = Boolean(process.env.K_SERVICE)
const METADATA_BASE = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default'
const BODY_LOG_BYTES = 300

function previewBody(body) {
  if (Buffer.isBuffer(body)) {
    return body.subarray(0, BODY_LOG_BYTES).toString('utf8')
  }
  const buf = Buffer.from(String(body ?? ''), 'utf8')
  return buf.subarray(0, BODY_LOG_BYTES).toString('utf8')
}

async function fetchMetadata(path) {
  const resp = await fetch(`${METADATA_BASE}${path}`, {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(5000),
  })
  if (!resp.ok) {
    throw new Error(`Metadata server ${path} returned HTTP ${resp.status}`)
  }
  return resp
}

async function runGcloud(args) {
  const { stdout } = await execFileAsync('gcloud', args, {
    env: { ...process.env, CLOUDSDK_CORE_DISABLE_PROMPTS: '1' },
    timeout: 15_000,
  })
  const token = stdout.trim()
  if (!token) throw new Error(`gcloud ${args.join(' ')} returned empty output`)
  return token
}

function createDefaultTokenCache() {
  return createTokenCache({
    async fetchAccessToken() {
      if (ON_CLOUD_RUN) {
        const resp = await fetchMetadata('/token')
        const data = await resp.json()
        return {
          token: data.access_token,
          expiresInSec: Number(data.expires_in) || 300,
        }
      }
      let token
      try {
        token = await runGcloud(['auth', 'print-access-token'])
      } catch {
        token = await runGcloud(['auth', 'application-default', 'print-access-token'])
      }
      return { token, expiresInSec: 45 * 60 }
    },
    async fetchIdToken(audience) {
      if (ON_CLOUD_RUN) {
        const resp = await fetchMetadata(`/identity?audience=${encodeURIComponent(audience)}`)
        return (await resp.text()).trim()
      }
      try {
        return await runGcloud(['auth', 'print-identity-token', `--audiences=${audience}`])
      } catch {
        return await runGcloud(['auth', 'print-identity-token'])
      }
    },
  })
}

export function createApp(options = {}) {
  const distDir = resolve(options.distDir || DEFAULT_DIST_DIR)
  const stateServerUrl = (options.stateServerUrl || DEFAULT_STATE_SERVER_URL).replace(/\/+$/, '')
  const tokenCache = options.tokenCache || createDefaultTokenCache()
  const fetchImpl = options.fetchImpl || fetch
  const logger = options.logger || console

  const app = express()
  app.disable('x-powered-by')
  app.set('query parser', 'simple')
  app.use(express.json({ limit: '64kb' }))

  async function callStateServer({ path, method, body, timeoutMs, logContext = {} }) {
    const upstreamUrl = `${stateServerUrl}${path}`

    const attempt = async (attemptNum, forceRefresh) => {
      const idToken = await tokenCache.getIdToken(stateServerUrl, { forceRefresh })
      const headers = { Authorization: `Bearer ${idToken}` }
      const init = {
        method,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      }
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      const resp = await fetchImpl(upstreamUrl, init)
      const text = await resp.text()
      return {
        status: resp.status,
        contentType: resp.headers.get('content-type'),
        body: text,
        attemptNum,
      }
    }

    let result = await attempt(1, false)
    if (result.status === 401 || result.status === 403) {
      logger.error(JSON.stringify({
        event: 'state_server_auth_retry',
        attempt: 1,
        upstream: upstreamUrl,
        status: result.status,
        body_preview: previewBody(result.body),
        ...logContext,
      }))
      tokenCache.invalidateIdToken(stateServerUrl)
      result = await attempt(2, true)
      logger.error(JSON.stringify({
        event: 'state_server_auth_retry_result',
        attempt: 2,
        upstream: upstreamUrl,
        status: result.status,
        body_preview: previewBody(result.body),
        ...logContext,
      }))
    }

    if (result.status === 401 || result.status === 403) {
      logger.error(JSON.stringify({
        event: 'state_server_auth_failed',
        upstream: upstreamUrl,
        status: result.status,
        body_preview: previewBody(result.body),
        ...logContext,
      }))
      return {
        mappedStatus: 502,
        isJsonError: true,
        errorBody: { error: 'State server authentication failed' },
        upstreamStatus: result.status,
        body: result.body,
      }
    }

    if (result.status >= 400) {
      logger.error(JSON.stringify({
        event: 'state_server_http_error',
        upstream: upstreamUrl,
        status: result.status,
        body_preview: previewBody(result.body),
        ...logContext,
      }))
    }

    return {
      mappedStatus: result.status,
      isJsonError: false,
      contentType: result.contentType,
      upstreamStatus: result.status,
      body: result.body,
    }
  }

  app.get('/favicon.ico', (_req, res) => {
    res.set('Cache-Control', 'no-store')
    const iconPath = join(distDir, 'favicon.ico')
    if (existsSync(iconPath)) {
      res.sendFile(iconPath)
      return
    }
    res.status(200).type('image/x-icon').end()
  })

  // Lightweight same-origin probe for IAP session refresh checks (no upstream call).
  app.all('/api/session', (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'GET') {
      res.set('Allow', 'GET')
      res.status(405).json({ error: 'Method not allowed' })
      return
    }
    res.status(200).json({ ok: true })
  })

  app.all('/api/health', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'GET') {
      res.set('Allow', 'GET')
      res.status(405).json({ error: 'Method not allowed' })
      return
    }
    try {
      const outcome = await callStateServer({
        path: '/api/health',
        method: 'GET',
        timeoutMs: 15_000,
      })
      if (outcome.isJsonError) {
        res.status(outcome.mappedStatus).json(outcome.errorBody)
        return
      }
      if (outcome.contentType) res.set('Content-Type', outcome.contentType)
      res.status(outcome.mappedStatus).send(outcome.body)
    } catch (err) {
      logger.error(JSON.stringify({
        event: 'api_health_error',
        upstream: `${stateServerUrl}/api/health`,
        error: err instanceof Error ? err.message : String(err),
      }))
      res.status(502).json({ error: 'State server health check failed' })
    }
  })

  app.all('/api/submit', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'POST') {
      res.set('Allow', 'POST')
      res.status(405).json({ error: 'Method not allowed' })
      return
    }
    const iapUser = req.header('X-Goog-Authenticated-User-Email') || 'local-dev'
    const payload = req.body ?? {}
    logger.log(JSON.stringify({
      event: 'api_submit_request',
      iap_user: iapUser,
      upstream: `${stateServerUrl}/api/submit`,
      payload,
    }))
    try {
      const outcome = await callStateServer({
        path: '/api/submit',
        method: 'POST',
        body: payload,
        timeoutMs: 20_000,
        logContext: { iap_user: iapUser },
      })
      logger.log(JSON.stringify({
        event: 'api_submit_response',
        iap_user: iapUser,
        upstream_status: outcome.upstreamStatus,
        response_status: outcome.mappedStatus,
        body: outcome.body,
      }))
      if (outcome.isJsonError) {
        res.status(outcome.mappedStatus).json(outcome.errorBody)
        return
      }
      if (outcome.contentType) res.set('Content-Type', outcome.contentType)
      res.status(outcome.mappedStatus).send(outcome.body)
    } catch (err) {
      logger.error(JSON.stringify({
        event: 'api_submit_error',
        iap_user: iapUser,
        payload,
        error: err instanceof Error ? err.message : String(err),
      }))
      res.status(502).json({ error: 'State server submit failed' })
    }
  })

  app.all('/api/*', (_req, res) => {
    res.set('Cache-Control', 'no-store')
    res.status(404).json({ error: 'Not found' })
  })

  app.all(['/gcs', '/gcs/*'], async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const check = validateGcsProxyRequest(req.method, req.originalUrl)
    if (!check.allowed) {
      if (check.status === 405) res.set('Allow', 'GET')
      res.status(check.status).json({ error: check.reason })
      return
    }
    try {
      const accessToken = await tokenCache.getAccessToken()
      const upstream = await fetchImpl(check.upstreamUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15_000),
      })
      const buf = Buffer.from(await upstream.arrayBuffer())
      if (upstream.status === 401 || upstream.status === 403) {
        tokenCache.invalidateAccessToken()
        logger.error(JSON.stringify({
          event: 'gcs_upstream_auth_failed',
          upstream: check.upstreamUrl,
          status: upstream.status,
          body_preview: previewBody(buf),
        }))
        res.status(502).json({ error: 'GCS backend authentication failed' })
        return
      }
      if (upstream.status >= 400) {
        logger.error(JSON.stringify({
          event: 'gcs_upstream_http_error',
          upstream: check.upstreamUrl,
          status: upstream.status,
          body_preview: previewBody(buf),
        }))
      }
      const contentType = upstream.headers.get('content-type')
      if (contentType) res.set('Content-Type', contentType)
      res.status(upstream.status).send(buf)
    } catch (err) {
      logger.error(JSON.stringify({
        event: 'gcs_proxy_error',
        upstream: check.upstreamUrl,
        error: err instanceof Error ? err.message : String(err),
      }))
      res.status(502).json({ error: 'GCS proxy request failed' })
    }
  })

  // Built static assets from dist/
  app.use(express.static(distDir, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-store')
      } else if (filePath.includes('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      }
    },
  }))

  // SPA fallback for client routes
  app.get('*', (_req, res) => {
    res.set('Cache-Control', 'no-store')
    res.sendFile(join(distDir, 'index.html'))
  })

  return app
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const app = createApp()
  app.listen(PORT, '0.0.0.0', () => {
    console.log(JSON.stringify({
      event: 'frontdoor_listening',
      port: PORT,
      dist_dir: DEFAULT_DIST_DIR,
      state_server_url: DEFAULT_STATE_SERVER_URL,
      mode: ON_CLOUD_RUN ? 'cloud-run-metadata' : 'local-adc',
    }))
  })
}

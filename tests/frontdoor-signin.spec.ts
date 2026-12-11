import { test, expect } from '@playwright/test'
import { attachToLatestRun, blockSubmit } from './helpers'

const LAST_RUN = '2026-12-07T01:15:12Z'

test('front door /api/health returns 200 and /gcs enforces strict allowlist, query, and method rules', async ({ request }) => {
  // 1. /api/health forwards to protein-demo-server and returns 200
  const health = await request.get('/api/health')
  expect(health.status()).toBe(200)
  expect(health.headers()['cache-control']).toContain('no-store')
  const healthBody = await health.json()
  expect(healthBody.status).toBe('ok')
  expect(healthBody.bucket).toBe('wz-nih-demo-shared')

  // 2. Allowed GCS reads return 200 with Cache-Control: no-store
  const manifest = await request.get('/gcs/wz-nih-demo-shared/job/manifest.json')
  expect(manifest.status()).toBe(200)
  expect(manifest.headers()['cache-control']).toContain('no-store')

  const tpuStatus = await request.get('/gcs/wz-nih-demo-shared/tpu-status.json')
  expect(tpuStatus.status()).toBe(200)
  expect(tpuStatus.headers()['cache-control']).toContain('no-store')

  const listing = await request.get('/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&delimiter=/')
  expect(listing.status()).toBe(200)
  expect(listing.headers()['cache-control']).toContain('no-store')

  const meta = await request.get('/gcs/storage/v1/b/wz-nih-demo-shared/o/job%2Fesmfold-tpu.pdb')
  expect(meta.status()).toBe(200)
  expect(meta.headers()['cache-control']).toContain('no-store')

  // 3. Refusals: other bucket -> 403
  const otherBucket = await request.get('/gcs/other-bucket/job/manifest.json')
  expect(otherBucket.status()).toBe(403)

  // 4. Refusals: non-job/ object -> 403
  const slurmConf = await request.get('/gcs/wz-nih-demo-shared/config/slurm.conf')
  expect(slurmConf.status()).toBe(403)

  const slurmConfMeta = await request.get('/gcs/storage/v1/b/wz-nih-demo-shared/o/config%2Fslurm.conf')
  expect(slurmConfMeta.status()).toBe(403)

  // 5. Refusals: listing outside job/log/ and odd query strings -> 403
  const badPrefix = await request.get('/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=config/')
  expect(badPrefix.status()).toBe(403)

  const missingPrefix = await request.get('/gcs/storage/v1/b/wz-nih-demo-shared/o')
  expect(missingPrefix.status()).toBe(403)

  const semicolonQuery = await request.get('/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/;prefix=config/')
  expect(semicolonQuery.status()).toBe(403)

  const versionsQuery = await request.get('/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&versions=true')
  expect(versionsQuery.status()).toBe(403)

  const offsetQuery = await request.get('/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&startOffset=a&endOffset=z')
  expect(offsetQuery.status()).toBe(403)

  const aclQuery = await request.get('/gcs/wz-nih-demo-shared/job/manifest.json?acl')
  expect(aclQuery.status()).toBe(403)

  const traversal = await request.get('/gcs/wz-nih-demo-shared/job/%2e%2e/config/slurm.conf')
  expect(traversal.status()).toBe(403)

  // 6. Refusals: POST, PUT, DELETE on /gcs -> 405
  const postGcs = await request.post('/gcs/wz-nih-demo-shared/job/manifest.json', { data: {} })
  expect(postGcs.status()).toBe(405)

  const putGcs = await request.put('/gcs/wz-nih-demo-shared/job/manifest.json', { data: {} })
  expect(putGcs.status()).toBe(405)

  const delGcs = await request.delete('/gcs/wz-nih-demo-shared/job/manifest.json')
  expect(delGcs.status()).toBe(405)

  const postRoot = await request.post('/gcs', { data: {} })
  expect(postRoot.status()).toBe(405)
})

test('read-only replay of last finished run uses only front door (zero public GCS or run.app calls)', async ({ page }) => {
  test.setTimeout(180_000)
  const getSubmitAttempts = await blockSubmit(page)

  const forbiddenRequests: string[] = []
  const frontDoorGcsRequests: { url: string; xhr: string | undefined }[] = []

  page.on('request', req => {
    const url = req.url()
    let parsed: URL | null = null
    try {
      parsed = new URL(url)
    } catch {
      return
    }
    if (
      parsed.hostname === 'storage.googleapis.com' &&
      url.includes('wz-nih-demo-shared')
    ) {
      forbiddenRequests.push(url)
    }
    if (parsed.hostname.endsWith('.run.app')) {
      forbiddenRequests.push(url)
    }
    if (parsed.pathname.startsWith('/gcs/')) {
      frontDoorGcsRequests.push({
        url,
        xhr: req.headers()['x-requested-with'],
      })
    }
  })

  const manifestResp = await page.request.get('/gcs/wz-nih-demo-shared/job/manifest.json', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  })
  expect(manifestResp.ok()).toBe(true)
  const manifestData = (await manifestResp.json()) as { submitted_at: string }
  await page.goto(`/?run=${encodeURIComponent(manifestData.submitted_at)}`)
  await page.waitForSelector('.terminal-box', { state: 'visible', timeout: 15_000 })

  // Terminal streams real events through /gcs
  await expect(page.locator('.terminal-box .terminal-line').first()).toBeVisible({ timeout: 20_000 })

  // Wait until all 6 side-ladder lanes finish (each completed lane displays its $ cost subtitle)
  await expect(async () => {
    const subs = await page.locator('.sideLadderWrapper .sideLadderSub').allInnerTexts()
    expect(subs).toHaveLength(6)
    for (const s of subs) {
      expect(s.trim().startsWith('$'), `Expected finished lane cost, got "${s}"`).toBe(true)
    }
  }).toPass({ timeout: 120_000, intervals: [1000] })

  const terminalLines = await page.locator('.terminal-box .terminal-line').allInnerTexts()
  expect(terminalLines.length).toBeGreaterThan(5)
  expect(terminalLines.some(l => l.includes('done'))).toBe(true)

  // Step to models1 (13 ArrowRight presses on hpc-protein-demo: running -> ... -> models1)
  for (let i = 0; i < 13; i += 1) {
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(150)
  }

  // 3Dmol BRCA1 structure loads through /gcs and renders
  await expect(page.locator('.protein-viewer-wrap')).toBeVisible({ timeout: 10_000 })
  await page.waitForSelector('.protein-viewer-canvas canvas', { timeout: 20_000 })
  await expect(page.locator('.protein-viewer-ts')).toContainText(/INFERRED/, { timeout: 20_000 })

  // Confirm reads went through front door with X-Requested-With: XMLHttpRequest
  expect(frontDoorGcsRequests.length).toBeGreaterThan(0)
  expect(frontDoorGcsRequests.every(r => r.xhr === 'XMLHttpRequest')).toBe(true)

  // Confirm zero forbidden direct GCS or *.run.app requests and zero submits
  expect(forbiddenRequests, `Forbidden direct requests: ${forbiddenRequests.join(', ')}`).toEqual([])
  expect(getSubmitAttempts()).toBe(0)
})

test('attachToLatestRun helper reads manifest via front door without touching public GCS', async ({ page }) => {
  const getSubmitAttempts = await blockSubmit(page)
  const forbidden: string[] = []
  page.on('request', req => {
    const url = req.url()
    if (url.includes('storage.googleapis.com') && url.includes('wz-nih-demo-shared')) forbidden.push(url)
    if (url.includes('.run.app')) forbidden.push(url)
  })

  const runTs = await attachToLatestRun(page)
  expect(runTs).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  await expect(page.locator('.terminal-box .terminal-line').first()).toBeVisible({ timeout: 20_000 })
  expect(forbidden).toEqual([])
  expect(getSubmitAttempts()).toBe(0)
})

test('expired IAP session (401) shows clickable refresh control and falls back to reload text when popup stays blocked', async ({ page }) => {
  const getSubmitAttempts = await blockSubmit(page)
  const consoleLines: string[] = []
  page.on('console', msg => consoleLines.push(msg.text()))

  // Simulate popup blocker (window.open returns null) while recording the requested URL
  await page.addInitScript(() => {
    ;(window as any).__iapOpenCalls = []
    window.open = ((url?: string | URL) => {
      ;(window as any).__iapOpenCalls.push(String(url ?? ''))
      return null
    }) as any
  })

  const seenXhrHeaders: (string | undefined)[] = []
  await page.route('**/api/health*', async route => {
    seenXhrHeaders.push(route.request().headers()['x-requested-with'])
    await route.fulfill({
      status: 401,
      contentType: 'text/plain',
      headers: { 'X-Goog-IAP-Generated-Response': 'true' },
      body: 'Unauthorized',
    })
  })
  await page.route('**/gcs/**', async route => {
    seenXhrHeaders.push(route.request().headers()['x-requested-with'])
    await route.fulfill({
      status: 401,
      contentType: 'text/plain',
      headers: { 'X-Goog-IAP-Generated-Response': 'true' },
      body: 'Unauthorized',
    })
  })

  await page.goto('/')
  const control = page.locator('button.terminal-line.iap-session-expired')
  await expect(control).toHaveText(
    'IAP session expired. Click here to sign in again, or reload this page.',
    { timeout: 10_000 }
  )

  // Clicking when popup is still blocked switches to the reload fallback text
  await control.click()
  await expect(control).toHaveText(
    'IAP session expired. Reload this page to sign in again.',
    { timeout: 10_000 }
  )

  const openCalls = await page.evaluate(() => (window as any).__iapOpenCalls as string[])
  expect(openCalls).toEqual(['/?gcp-iap-mode=DO_SESSION_REFRESH', '/?gcp-iap-mode=DO_SESSION_REFRESH'])
  expect(seenXhrHeaders.length).toBeGreaterThan(0)
  expect(seenXhrHeaders.every(h => h === 'XMLHttpRequest')).toBe(true)
  expect(consoleLines.some(l => l.includes('Same-origin 401 response:'))).toBe(true)
  expect(getSubmitAttempts()).toBe(0)
})

test('expired IAP session during a run recovers on clicking the terminal control with page state intact', async ({ page }) => {
  const getSubmitAttempts = await blockSubmit(page)

  // Block the first (background poll) window.open, allow the user-click window.open
  await page.addInitScript(() => {
    ;(window as any).__iapOpenCalls = []
    ;(window as any).__iapClosed = false
    ;(window as any).__allowPopup = false
    window.open = ((url?: string | URL) => {
      ;(window as any).__iapOpenCalls.push(String(url ?? ''))
      if (!(window as any).__allowPopup) return null
      return {
        closed: false,
        close() {
          this.closed = true
          ;(window as any).__iapClosed = true
        },
      } as any
    }) as any
  })

  let simulateExpired = false
  let postRecoveryPolls = 0

  await page.route('**/api/session*', async route => {
    simulateExpired = false
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
  })

  await page.route('**/gcs/**', async route => {
    if (simulateExpired) {
      await route.fulfill({
        status: 401,
        contentType: 'text/plain',
        headers: { 'X-Goog-IAP-Generated-Response': 'true' },
        body: 'Unauthorized',
      })
      return
    }
    if (route.request().url().includes('tpu-status.json')) {
      postRecoveryPolls += 1
    }
    await route.continue()
  })

  const manifestResp = await page.request.get('/gcs/wz-nih-demo-shared/job/manifest.json', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  })
  expect(manifestResp.ok()).toBe(true)
  const manifestData = (await manifestResp.json()) as { submitted_at: string }
  await page.goto(`/?run=${encodeURIComponent(manifestData.submitted_at)}`)
  await expect(page.locator('.terminal-box .terminal-line').first()).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.location-paper-name')).toHaveText('BRCA1 BRCT')

  // Expire the session mid-run while background polls cannot open popups
  simulateExpired = true
  const control = page.locator('button.terminal-line.iap-session-expired')
  await expect(control).toHaveText(
    'IAP session expired. Click here to sign in again, or reload this page.',
    { timeout: 15_000 }
  )

  const linesBeforeClick = await page.locator('.terminal-box .terminal-line:not(.iap-session-expired)').count()
  expect(linesBeforeClick).toBeGreaterThan(0)

  // Presenter clicks the red control (user gesture permits popup)
  const pollsBeforeClick = postRecoveryPolls
  await page.evaluate(() => { ;(window as any).__allowPopup = true })
  await control.click()

  // Red control clears, run state stays intact (no page reload), and polling resumes
  await expect(control).toHaveCount(0, { timeout: 10_000 })
  await expect(page.locator('.location-paper-name')).toHaveText('BRCA1 BRCT')
  const linesAfterClick = await page.locator('.terminal-box .terminal-line:not(.iap-session-expired)').count()
  expect(linesAfterClick).toBeGreaterThanOrEqual(linesBeforeClick)
  await expect(async () => {
    expect(postRecoveryPolls).toBeGreaterThan(pollsBeforeClick)
  }).toPass({ timeout: 10_000 })

  const state = await page.evaluate(() => ({
    openCalls: (window as any).__iapOpenCalls as string[],
    closed: (window as any).__iapClosed as boolean,
  }))
  expect(state.openCalls).toEqual(['/?gcp-iap-mode=DO_SESSION_REFRESH', '/?gcp-iap-mode=DO_SESSION_REFRESH'])
  expect(state.closed).toBe(true)
  expect(getSubmitAttempts()).toBe(0)
})

test('submitRun receiving 502 names the state server backend and does not trigger IAP refresh', async ({ page }) => {
  // Intercept /api/submit locally in Playwright and answer 502 (zero real submits reach any server)
  let intercepted = 0
  await page.route('**/api/submit*', async route => {
    intercepted += 1
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'State server authentication failed' }),
    })
  })

  await page.addInitScript(() => {
    ;(window as any).__iapOpenCalls = []
    window.open = ((url?: string | URL) => {
      ;(window as any).__iapOpenCalls.push(String(url ?? ''))
      return null
    }) as any
  })

  await page.goto('/')
  await page.waitForSelector('.terminal-box', { state: 'visible', timeout: 15_000 })
  // Single Enter submits on hpc-protein-demo (intercepted by Playwright route -> 502)
  await expect(page.locator('.terminal-box')).toContainText('Press Enter to submit')
  await page.keyboard.press('Enter')

  await expect(page.locator('.terminal-box')).toContainText('Backend error (HTTP 502) from state server', { timeout: 10_000 })
  await expect(page.locator('.terminal-box .iap-session-expired')).toHaveCount(0)
  expect(intercepted).toBe(1)
  expect(await page.evaluate(() => (window as any).__iapOpenCalls)).toEqual([])
})

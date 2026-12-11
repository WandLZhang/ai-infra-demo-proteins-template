import { expect, type Page } from '@playwright/test'

const MANIFEST_PATH = '/gcs/wz-nih-demo-shared/job/manifest.json'

/**
 * Abort any attempt to POST /api/submit so tests never trigger a real run on the shared backend.
 * Returns a getter for the number of blocked attempts (expected to stay 0).
 */
export async function blockSubmit(page: Page): Promise<() => number> {
  let attempts = 0
  await page.route('**/api/submit*', async route => {
    attempts += 1
    await route.abort('blockedbyclient')
  })
  return () => attempts
}

/**
 * Fetch the latest completed/in-flight run timestamp through the front door (read-only GET)
 * and open the app with ?run=<submitted_at> to replay it without submitting.
 */
export async function attachToLatestRun(page: Page): Promise<string> {
  const resp = await page.request.get(`${MANIFEST_PATH}?t=${Date.now()}`, {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  })
  if (!resp.ok()) throw new Error(`Failed to fetch manifest from front door: HTTP ${resp.status()}`)
  const manifest = (await resp.json()) as { submitted_at?: string }
  if (!manifest.submitted_at) throw new Error('Manifest missing submitted_at')
  await page.goto(`/?run=${encodeURIComponent(manifest.submitted_at)}`)
  return manifest.submitted_at
}

export const BANNED_PATTERNS: [string, RegExp][] = [
  ['cornell', /\bcornell\b/i],
  ['cbsulogin', /\bcbsulogin\b/i],
  ['lehigh', /\blehigh\b/i],
  ['umd', /\bumd\b/i],
  ['zaratan', /\bzaratan\b/i],
  ['tinkercliffs', /\btinkercliffs\b/i],
  ['rhodes hall', /\brhodes hall\b/i],
  ['shape/shapes', /\bshapes?\b/i],
  ['honest/honestly', /\bhonest(ly)?\b/i],
  ['exactly', /\bexactly\b/i],
  ['leverage', /\bleverage\b/i],
  ['robust', /\brobust\b/i],
  ['ledger', /\bledger\b/i],
  ['rota', /\brota\b/i],
  ['delve', /\bdelve\b/i],
  ['streamline', /\bstreamline\b/i],
  ['utilize', /\butilize\b/i],
  ['2 gpfs / 10 gpfs typo', /\b(2|10)\s+gpfs\b/i],
  ['newest epyc', /\bnewest\s+(amd\s+)?epyc\b/i],
  ['titan gpu leftover', /\btitan\b/i],
  ['iowa recovery lock-in', /\biowa\b/i],
  ['us-central1 lock-in', /\bus-central1\b/i],
  ['deal desk', /\bdeal desk\b/i],
  ['net-to-google', /\bnet-to-google\b/i],
  ['rubik', /\brubik\b/i],
  ['horizon', /\bhorizon\b/i],
  ['salable', /\bsalable\b/i],
  ['build orders', /\bbuild orders\b/i],
  ['gartner', /\bgartner\b/i],
  ['uncontracted cannot', /\bcannot\b/i],
  ['uncontracted does not', /\bdoes not\b/i],
  ['uncontracted is not', /\bis not\b/i],
  ['uncontracted do not', /\bdo not\b/i],
]

export function assertCleanCopy(text: string, slideName: string): void {
  expect(text, `${slideName}: unfilled placeholder brace`).not.toContain('{')
  expect(text, `${slideName}: em dash banned`).not.toContain('—')
  expect(text, `${slideName}: tilde banned`).not.toContain('~')
  for (const [label, re] of BANNED_PATTERNS) {
    expect(re.test(text), `${slideName}: matched banned pattern "${label}"`).toBe(false)
  }
  // Never call Flex-start "guaranteed"
  expect(/flex-start.{0,120}guaranteed|guaranteed.{0,120}flex-start/is.test(text), `${slideName}: Flex-start called guaranteed`).toBe(false)
}

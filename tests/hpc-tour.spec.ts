import { test, expect } from '@playwright/test'
import { attachToLatestRun, blockSubmit } from './helpers'

const POST_LAUNCH_SLIDES: { phase: string; title: string; mustContain: string[] }[] = [
  { phase: 'running', title: 'Multi-Region Burst', mustContain: ['Managed AD', 'one Slurm, one identity, one /data'] },
  { phase: 'catalog', title: 'Research Applications Catalog', mustContain: ['Independent GPU Jobs', 'Data-Anchored Burst', 'Tightly-Coupled Simulation'] },
  { phase: 'pd1', title: 'Independent GPU Jobs', mustContain: ['Hyperdisk ML', 'BoltVMs', 'Image Streaming', 'Pod Snapshots', '256,000 nodes'] },
  { phase: 'img', title: 'Independent GPU Jobs: Fractional & Serverless', mustContain: ['RTX PRO 6000 Blackwell', '1/8, 1/4, or 1/2 slices'] },
  { phase: 'catalog2', title: 'Data-Anchored Burst: Storage', mustContain: ['multi-region buckets', 'Cloud Storage FUSE'] },
  { phase: 'catalog4', title: 'Data-Anchored Burst: vs AWS & Azure', mustContain: ['Rapid Cache', 'Rapid Bucket'] },
  { phase: 'md1', title: 'Tightly-Coupled Simulation', mustContain: ['Managed Lustre', 'Cluster Director', 'Node Health Prediction', 'Optical Circuit Switching'] },
  { phase: 'tpu1', title: 'TPUs', mustContain: ['Anthropic', 'OpenAI', 'Apple', 'Meta', 'Recursion'] },
  { phase: 'tpu3', title: 'PyTorch on TPU: ESMFold in 5 Lines', mustContain: ['TorchTPU', 'xm.xla_device()', 'xm.mark_step()'] },
  { phase: 'models1', title: 'AI Models Only Google Has', mustContain: ['Alphabet is #5 globally', 'AlphaFold', 'AlphaGenome', 'WeatherNext', 'PSSA'] },
]

async function assertNoPopoverOverflow(page: import('@playwright/test').Page, label: string) {
  const metrics = await page.evaluate(() => {
    const scrollBox = document.querySelector('[data-info-popover="open"] > div') as HTMLElement | null
    if (!scrollBox) return null
    return {
      scrollWidth: scrollBox.scrollWidth,
      clientWidth: scrollBox.clientWidth,
      scrollHeight: scrollBox.scrollHeight,
      clientHeight: scrollBox.clientHeight,
    }
  })
  expect(metrics, `${label}: open (i) popover scroll container missing`).not.toBeNull()
  expect(
    metrics!.scrollWidth,
    `${label}: horizontal overflow ${metrics!.scrollWidth} > ${metrics!.clientWidth}`
  ).toBeLessThanOrEqual(metrics!.clientWidth + 2)
  expect(
    metrics!.scrollHeight,
    `${label}: vertical overflow ${metrics!.scrollHeight} > ${metrics!.clientHeight}`
  ).toBeLessThanOrEqual(metrics!.clientHeight + 2)
}

test('all 11 hpc-protein-summit-demo slides render cleanly with Google theme, UMiami sizing, zero overflow, and zero submit', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  const errors: string[] = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', m => {
    if (m.type() === 'error' && !m.text().includes('RefererNotAllowedMapError')) {
      errors.push(`console.error: ${m.text()}`)
    }
  })

  const getSubmitAttempts = await blockSubmit(page)

  // Check home slide first (without submitting)
  await page.goto('/')
  await page.waitForSelector('.terminal-box')
  await expect(page.locator('.location-paper-name')).toHaveText('Ronald Reagan Building')
  const infoBtn = page.locator('button:has(span.material-icons:text("info_outline"))')
  await infoBtn.click()
  await page.waitForSelector('[data-info-popover="open"]')
  await expect(page.locator('[data-info-popover="open"]')).toContainText('AI Infrastructure Initiative')
  await assertNoPopoverOverflow(page, 'home')

  // Verify Summit Google theme and UMiami-scaled home terminal with zero overlap against (i) popover & ladder
  await page.waitForTimeout(350)
  const homeStyle = await page.evaluate(() => {
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    const term = document.querySelector('.terminal-box') as HTMLElement
    const cs = getComputedStyle(term)
    const tr = term.getBoundingClientRect()
    const popover = document.querySelector('[data-info-popover="open"]') as HTMLElement
    const pr = popover.getBoundingClientRect()
    return {
      accent,
      bg: cs.backgroundColor,
      fontSize: parseFloat(cs.fontSize),
      width: tr.width,
      right: tr.right,
      popoverLeft: pr.left,
    }
  })
  expect(homeStyle.accent.toLowerCase()).toBe('#1a73e8')
  expect(homeStyle.bg).toBe('rgb(32, 33, 36)')
  expect(homeStyle.fontSize).toBeGreaterThanOrEqual(18)
  expect(homeStyle.width).toBeGreaterThanOrEqual(480)
  expect(homeStyle.right).toBeLessThanOrEqual(homeStyle.popoverLeft - 8)

  // Check GPU side-ladder labels carry no hardcoded A100 string
  const ladderText = await page.locator('.sideLadderWrapper').innerText()
  expect(ladderText).toContain('AF2 · GPU')
  expect(ladderText).not.toContain('A100')

  // Attach to latest run without triggering /api/submit and walk all 10 post-launch slides
  await attachToLatestRun(page)
  await page.waitForTimeout(300)
  await infoBtn.click()
  await page.waitForSelector('[data-info-popover="open"]')

  for (let i = 0; i < POST_LAUNCH_SLIDES.length; i++) {
    const slide = POST_LAUNCH_SLIDES[i]
    if (i > 0) {
      await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(250)
    }
    const isHero = slide.phase === 'models1'
    const panel = isHero ? page.locator('.info-content-wrap') : page.locator('[data-info-popover="open"]')
    await expect(panel, `${slide.phase}: title mismatch`).toContainText(slide.title)
    for (const needle of slide.mustContain) {
      await expect(panel, `${slide.phase}: missing "${needle}"`).toContainText(needle)
    }
    if (!isHero) {
      await assertNoPopoverOverflow(page, slide.phase)
    }
  }

  expect(getSubmitAttempts(), 'tour test must never POST /api/submit').toBe(0)
  expect(errors, `unexpected console/page errors: ${errors.join('\n')}`).toEqual([])
})

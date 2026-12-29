// Run after tests/checkpoints.mjs with the same test scene ID.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const scene = process.argv[2]
    assert.ok(scene)
    const host = process.env.STUDIO_URL || 'http://localhost:8787'
    const ctx = await browser.newContext({ viewport: { width: 1540, height: 940 } })
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.error(e.message))
    await page.goto(host + '/native/?scene=' + scene)
    await page.locator('#start-btn').click({ timeout: 60000 })
    await page.waitForFunction(
      () => document.querySelector('#nx-state')?.textContent.startsWith('Synced'),
      null,
      { timeout: 110000 },
    )
    await page.locator('#nx-history').click()
    const dialog = page.locator('#nx-dialog')
    await dialog.getByText(/52 saved revisions/).waitFor()
    await dialog.getByLabel('Checkpoint name').fill('Ready for review')
    await dialog.getByText('Save checkpoint', { exact: true }).click()
    await dialog.getByText(/53 saved revisions/).waitFor()
    await dialog.getByText(/Ready for review/).waitFor()
    const [preview] = await Promise.all([
      ctx.waitForEvent('page'),
      dialog.getByRole('link', { name: /Before move/ }).click(),
    ])
    preview.on('pageerror', (e) => console.error(e.message))
    await preview.waitForFunction(
      () => window.studioState && JSON.parse(window.studioState()).review,
    )
    const state = () => preview.evaluate(() => JSON.parse(window.studioState()))
    assert.equal((await state()).revision, 51)
    assert.equal((await state()).items[0].position[0], 50)
    await preview.locator('#saved-revisions').selectOption('30')
    assert.equal((await state()).items[0].position[0], 30)
    await preview.locator('#live').click()
    assert.equal((await state()).items[0].position[0], 52)
    console.log(
      'PASS: opened saved history in Blender, named a checkpoint, reviewed an earlier position and returned to live',
    )
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})

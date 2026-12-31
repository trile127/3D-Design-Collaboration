// Use a local room in this tab so the test leaves the shared lighthouse alone.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const { until } = require('./wasm.cjs')

async function test(browser) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 940 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const edits = []
  const clocks = []
  await page.routeWebSocket('**/ws/nx3-beacon-point', (socket) => {
    const send = (m) => socket.send(JSON.stringify({ motion: JSON.stringify(m) }))
    socket.onMessage((message) => {
      const packet = JSON.parse(message)
      if (!packet.motion) return
      const m = JSON.parse(packet.motion)
      if (m.op === 'sync')
        send({
          op: 'sync',
          tracks: { main: {} },
          heads: { main: 0 },
          history: [],
          locks: [],
          clock: { frame: 1, end: 250, playing: false },
        })
      if (m.op === 'keys') {
        edits.push(m)
        send({
          op: 'revision',
          entry: { branch: 'main', rev: 1, parent: 0 },
          changes: m.changes,
        })
      }
      if (m.op === 'clock') {
        clocks.push(m)
        send(m)
      }
    })
    socket.send(JSON.stringify({ ready: 'test-viewer' }))
  })
  const host = process.env.STUDIO_URL || 'http://localhost:8787'
  await page.goto(host + '/?scene=beacon-point')
  await page.getByRole('button', { name: 'Add beacon animation' }).click({ timeout: 15000 })
  await page.getByRole('button', { name: 'Play beacon' }).click()
  await page.locator('#mw-open').click()
  await until(async () => Number(await page.locator('#mw-frame').inputValue()) > 5)
  await page.getByRole('button', { name: 'Pause beacon' }).click()
  await page.locator('#mw-open').click()
  const shared = clocks.length
  await page.getByRole('button', { name: 'Dusk preview' }).click()
  const preview = page.getByRole('dialog', { name: 'Beacon Point at dusk' })
  await preview.getByRole('slider').fill('126')
  await until(async () => (await preview.locator('output').textContent()) === '126 / 250')
  await preview.getByRole('button', { name: 'Play', exact: true }).click()
  await until(async () => (await preview.locator('output').textContent()) !== '126 / 250')
  await preview.getByRole('button', { name: 'Close', exact: true }).click()
  await preview.waitFor({ state: 'detached' })
  assert.equal(clocks.length, shared)
  assert.equal(edits.length, 1)
  assert.equal(edits[0].base, 0)
  const keys = edits[0].changes
  assert.equal(Object.keys(keys).length, 5)
  for (const frame of [1, 63, 126, 188, 250]) {
    const pose = keys['lamp||' + frame]
    assert.deepEqual(pose.position, keys['lamp||1'].position)
    assert.deepEqual(pose.rotation, [0, ((frame - 1) * 360) / 250, 0])
  }
  assert.deepEqual(errors, [])
  console.log('Beacon animation, playback and pause passed.')
}

;(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    await test(browser)
  } finally {
    await browser.close()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

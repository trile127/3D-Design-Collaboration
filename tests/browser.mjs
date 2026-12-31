// Two real Chromium sessions plus a separate MCP process, against the actual
// Compose gateway. Use an empty, unique scene to avoid changing user data.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'

const room = 'test-' + crypto.randomUUID().slice(0, 12)
const url = 'http://127.0.0.1:8080/?scene=' + room
const agent = spawn('agent', ['--scene', room, '--name', 'OrbitBot'], {
  env: { ...process.env, STUDIO_URL: url },
  stdio: ['pipe', 'pipe', 'inherit'],
})
const lines = createInterface({ input: agent.stdout })[Symbol.asyncIterator]()
let id = 0
async function rpc(method, params = {}) {
  agent.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
  const response = JSON.parse((await lines.next()).value)
  assert.equal(response.id, id)
  assert.ok(!response.error)
  return response.result
}
let reviewer
async function tool(name, args = {}, error = false) {
  const result = await rpc('tools/call', { name, arguments: args })
  assert.equal(!!result.isError, error, result.content[0].text)
  if (error) return result.content[0].text
  const data = JSON.parse(result.content[0].text)
  if (data.status === 'pending') {
    await reviewer.locator('#mw-open[data-review=yes]').click()
    await reviewer.locator('#mw-review').getByText('Approve change', { exact: true }).click()
    await reviewer.locator('#mw-open[data-review=no]').waitFor()
    await reviewer.locator('#mw-close').click()
    data.version = data.proposal
  }
  return data
}
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] })
const errors = []
async function open(name) {
  const p = await browser.newPage({ viewport: { width: 1420, height: 880 } })
  p.on('pageerror', (e) => {
    errors.push(e.message)
    console.log(e.message)
  })
  p.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text().slice(0, 350))
  })
  await p.addInitScript((name) => localStorage.setItem('nexus-name', name), name)
  await p.goto(url)
  await p.waitForSelector('body[data-ready]')
  await p.waitForFunction(() => JSON.parse(window.studioState()).status === 'Synced')
  await p.waitForTimeout(400)
  return p
}
const state = (p) => p.evaluate(() => JSON.parse(window.studioState()))
const waitCount = (p, n) =>
  p.waitForFunction((n) => JSON.parse(window.studioState()).items.length === n, n)
const synced = (p) => p.waitForFunction(() => JSON.parse(window.studioState()).status === 'Synced')
try {
  const a = await open('Alice'),
    b = await open('Bo')
  reviewer = b
  await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  })
  assert.ok((await rpc('tools/list')).tools.some((t) => t.name === 'mesh_edit'))
  await a.waitForFunction(() =>
    JSON.parse(window.studioState()).peers.some((p) => p.role === 'agent'),
  )
  await a.mouse.click(49, 76)
  await a.getByRole('button', { name: 'Cube', exact: true }).click()
  await waitCount(b, 1)
  const cube = (await tool('list_scene')).objects[0]
  await b.mouse.click(80, 187)
  await a.mouse.click(1213, 273)
  await a.waitForSelector('dialog[open] input')
  await b.locator('#lock').waitFor()
  assert.match(await b.locator('#lock').innerText(), /Alice/)
  assert.match(
    await tool('update_object', { id: cube.id, version: cube.version, color: '#ff0000' }, true),
    /editing|busy/,
  )
  const second = await tool('create_object', { kind: 'sphere', name: 'Orbit', position: [2, 1, 0] })
  await waitCount(b, 2)
  await a.locator('dialog input').fill('2.25')
  await a.locator('dialog input').press('Enter')
  await b.waitForFunction(() => JSON.parse(window.studioState()).items[0].position[0] === 2.25)
  assert.match(
    await tool('update_object', { id: cube.id, version: cube.version, color: '#ff0000' }, true),
    /Stale/,
  )
  const current = await tool('read_object', { id: cube.id })
  await tool('update_object', { id: cube.id, version: current.version, color: '#ff0000' })
  await a.waitForFunction(() => JSON.parse(window.studioState()).items[0].color === '#ff0000')
  console.log(
    'PASS: GPUI inspector, two editors, MCP, reservation, independent objects and stale version',
  )
  await a.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await a.context().setOffline(true)
  await a.reload({ waitUntil: 'domcontentloaded' })
  await a.waitForSelector('body[data-ready]')
  await waitCount(a, 2)
  await a.evaluate(() => document.fonts.ready.then(() => true))
  await a.waitForFunction(() => document.querySelector('#stage').clientWidth > 0)
  await a.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
      ),
  )
  await a.mouse.click(80, 187)
  await a.waitForFunction((id) => JSON.parse(window.studioState()).selected === id, cube.id)
  // Allow GPUI to paint the newly selected object's inspector before clicking.
  await a.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
      ),
  )
  await a.mouse.click(1213, 273)
  await a.locator('dialog input').fill('6')
  await a.locator('dialog input').press('Enter')
  await a.waitForFunction(() => JSON.parse(window.studioState()).items[0].position[0] === 6)
  const server = await tool('read_object', { id: cube.id })
  await tool('update_object', { id: cube.id, version: server.version, position: [4, 0, 0] })
  await a.context().setOffline(false)
  await a.locator('#drafts').waitFor()
  await a.waitForFunction(() => JSON.parse(window.studioState()).items[0].position[0] === 4)
  await a.locator('#drafts').click()
  await a.getByText('Save Cube as copy').click()
  await waitCount(b, 3)
  assert.equal((await state(b)).items[2].position[0], 6)
  await tool('snapshot', { label: 'Sample' })
  await synced(a)
  await b.keyboard.press('h')
  await b.locator('#range').focus()
  await b.keyboard.press('Home')
  await waitCount(b, 0)
  await b.locator('#live').click()
  await waitCount(b, 3)
  console.log('PASS: offline reload, stale draft recovery, named snapshot and replay')
  await a.mouse.click(1352, 26)
  const [download] = await Promise.all([
    a.waitForEvent('download'),
    a.getByText(/Blender project/).click(),
  ])
  const file = await readFile(await download.path())
  assert.equal(file.subarray(0, 7).toString(), 'BLENDER')
  await tool('delete_object', { id: second.id, version: second.version })
  await waitCount(a, 2)
  assert.deepEqual(errors, [])
  console.log('PASS: native Blender file and agent delete')
} finally {
  agent.stdin.end()
  await browser.close()
}

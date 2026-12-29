// Optional hardware WebGPU integration test. Use only with a local development
// deployment. The fixed test commands use the fork's local test queue in Wasm.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const id = 'blend-test-' + randomUUID().slice(0, 12)
const host = 'http://localhost:' + (process.env.STUDIO_PORT || process.env.NEXUS_PORT || '8787')
const until = async (test, limit = 18000) => {
  const stop = Date.now() + limit
  while (Date.now() < stop) {
    const value = await test()
    if (value) return value
    await wait(200)
  }
  throw Error('Timed out waiting for ' + test)
}
const runInBlender = async (blender, code) => {
  const result = await blender.evaluate(async (code) => {
    const fs = window.Module.FS
    const root = '/tmp/copilot-browser/'
    const id = crypto.randomUUID()
    fs.writeFile(
      root + 'request.json',
      JSON.stringify({ operation: 'python', input: { code }, id }),
    )
    for (let n = 0; n < 150; n++) {
      await new Promise((r) => setTimeout(r, 90))
      if (fs.analyzePath(root + 'response.json').exists) {
        const r = JSON.parse(fs.readFile(root + 'response.json', { encoding: 'utf8' }))
        fs.unlink(root + 'response.json')
        return r
      }
    }
    throw Error('No Blender response')
  }, code)
  assert.ok(result.ok, result.traceback)
  return result.result.result
}

// Seed a private copy. A second connection checks what collaborators receive.
async function liveUndo(launch) {
  const { initial, Scene, roomPath } = await import('../web/scene.js')
  const scene = new Scene(id)
  const sample = initial('beacon-point')
  const ws = new WebSocket(host.replace('http:', 'ws:') + roomPath(id))
  let ready = false
  let failure = ''
  let reserved = false
  ws.onmessage = ({ data }) => {
    const frame = JSON.parse(data)
    if (frame.record) scene.apply(frame.record.edit)
    if (frame.ready) ready = true
    if (frame.lease?.target === 'cap') reserved = !!frame.lease.owner
    if (frame.conflict) failure = frame.conflict.reason
  }
  try {
    await until(() => ready)
    for (const [key, value] of sample) {
      ws.send(JSON.stringify({ edit: scene.edit(key, value, 'Test', 'Copy sample') }))
    }
    await until(() => failure || scene.items.size === sample.size, 45000)
    assert.equal(failure, '')
    const { p, py } = await launch('Ada')
    const live = p.locator('#nx-live')
    await live.click()
    await p.mouse.move(428, 334)
    await py(
      'bpy.ops.object.select_all(action="DESELECT")\no=bpy.data.objects["Lantern roof"]\no.select_set(True)\nbpy.context.view_layer.objects.active=o',
    )
    const x = sample.get('cap').position[0]
    async function check(keys, expected) {
      const version = scene.version('cap')
      for (const key of keys) {
        await p.keyboard.press(key)
        if (key === '2') await wait(950) // Hold the move open for several sync checks.
      }
      await until(async () => {
        assert.equal(await p.locator('#startup-error').textContent(), '')
        assert.equal(await live.getAttribute('aria-pressed'), 'true')
        assert.equal(failure, '')
        return (
          scene.version('cap') !== version &&
          (await p.locator('#nx-state').innerText()).startsWith('Synced')
        )
      })
      const obj = scene.items.get('cap')
      assert.equal(obj?.position[0] ?? null, expected)
      if (obj) {
        assert.equal(obj.kind, sample.get('cap').kind)
        assert.equal(obj.group, sample.get('cap').group)
      }
      const position = await py(
        'o=bpy.data.objects.get("Lantern roof")\nresult=round(o.location.x,5) if o else None',
      )
      assert.equal(position, expected)
    }
    await check(['g', 'x', '2', 'Enter'], x + 2)
    await check(['Control+z'], x)
    await check(['Control+Shift+z'], x + 2)
    await check(['Delete', 'Enter'], null)
    await check(['Control+z'], x + 2)
    await check(['Control+z'], x)
    await check(['Control+y'], x + 2)
    await check(['Control+Shift+z'], null)
    await check(['Control+z'], x + 2)
    assert.equal(scene.items.size, sample.size)
    // Undo before Live sync has sent the move. Other editors should see no change.
    const oldVersion = scene.version('cap')
    for (const key of ['g', 'x', '1', 'Enter', 'Control+z']) await p.keyboard.press(key)
    await wait(1500)
    assert.equal(await py('result=round(bpy.context.object.location.x,5)'), x + 2)
    assert.equal(scene.version('cap'), oldVersion)
    await p.keyboard.press('Tab')
    await until(async () => (await py('result=bpy.context.mode')) === 'EDIT_MESH')
    await p.keyboard.press('Control+z')
    await until(async () =>
      (await p.locator('#nx-state').innerText()).includes('Return to Object Mode'),
    )
    await p.keyboard.press('Tab')
    await until(async () => (await py('result=bpy.context.mode')) === 'OBJECT')
    // Wait for the tab to release its Edit Mode reservation.
    await until(
      async () => !reserved && (await p.locator('#nx-state').innerText()).startsWith('Synced'),
    )
    const other = { ...scene.items.get('cap'), name: 'Another editor changed this roof' }
    ws.send(JSON.stringify({ edit: scene.edit('cap', other, 'Bob', 'Rename roof') }))
    await until(() => failure || scene.items.get('cap')?.name === other.name)
    assert.equal(failure, '')
    await until(
      async () =>
        await py('result=bpy.data.objects.get("Another editor changed this roof") is not None'),
    )
    await p.keyboard.press('Control+z')
    await until(async () => (await p.locator('#nx-state').innerText()).includes('No local changes'))
    assert.equal(scene.items.get('cap').name, other.name)
    console.log(
      'PASS Live sync stayed on. A second client received the moves, deletions, undo and redo.',
    )
  } finally {
    ws.close()
  }
}

async function direct(browser) {
  const url = host + '/native/?scene=' + id
  const loaded = []
  async function launch(name) {
    const ctx = await browser.newContext({ viewport: { width: 1420, height: 880 } })
    ctx.on('request', (r) => loaded.push(new URL(r.url()).pathname))
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: host })
    await ctx.addInitScript((name) => localStorage.setItem('nexus-name', name), name)
    const p = await ctx.newPage()
    p.on('pageerror', (e) => console.error(e.message.slice(0, 250)))
    p.on('console', (m) => {
      if (
        /error|trap|unreachable|abort|crash|invalid|exception|traceback|memory access/i.test(
          m.text(),
        )
      )
        console.log(m.text().slice(0, 250))
    })
    p.on('crash', () => console.log('crash'))
    await p.goto(url)
    await p.locator('#start-btn').click({ timeout: 60000 })
    await until(
      async () =>
        p.evaluate(() => document.querySelector('#nx-state')?.textContent.startsWith('Synced')),
      100000,
    )
    assert.equal(p.url(), url)
    console.log('Connected directly:', name)
    return { p, py: (code) => runInBlender(p, code) }
  }
  if (process.argv.includes('--live')) return liveUndo(launch)
  const first = await launch('Ada')

  const { p, py } = first
  await py('bpy.ops.mesh.primitive_cube_add()')
  await until(async () => (await p.locator('#nx-state').innerText()).includes('pending'))
  await p.mouse.move(408, 334)
  await p.keyboard.press('g')
  await p.keyboard.press('x')
  await p.keyboard.press('2')
  await p.keyboard.press('Enter')
  await wait(1200)
  const info = async () =>
    console.log(
      await p.locator('#nx-state').textContent(),
      await py('result=[(o.name,o.location.x) for o in bpy.context.scene.objects]'),
    )
  await info()
  await p.keyboard.press('Control+z')
  await wait(1500)
  await info()
  assert.equal(await py('result=bpy.context.object.location.x'), 0)
  assert.match(await p.locator('#nx-state').innerText(), /pending|Synced/)
  await p.keyboard.press('Control+Shift+z')
  await wait(1200)
  await info()
  assert.equal(await py('result=bpy.context.object.location.x'), 2)
  await p.locator('#nx-sync').click()
  await until(async () => (await p.locator('#nx-state').innerText()).startsWith('Synced'))
  await p.mouse.move(410, 332)
  await p.keyboard.press('Control+z')
  await until(async () => (await p.locator('#nx-state').innerText()).includes('pending'))
  await p.locator('#nx-sync').click()
  await until(async () => (await p.locator('#nx-state').innerText()).startsWith('Synced'))
  await info()
  console.log('PASS undo, redo and sync after undo')
}
;(async () => {
  const b = await chromium.launch({ channel: process.env.CHANNEL || 'msedge', headless: true })
  try {
    await direct(b)
  } finally {
    await b.close()
  }
})()

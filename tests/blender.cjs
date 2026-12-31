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

async function direct(browser) {
  // Two isolated browsers join the same empty room. No editor or GPUI assets.
  const url = host + '/native/?scene=' + id
  const loaded = []
  async function launch(name) {
    const ctx = await browser.newContext({ viewport: { width: 1420, height: 880 } })
    ctx.on('request', (r) => loaded.push(new URL(r.url()).pathname))
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: host })
    await ctx.addInitScript((name) => localStorage.setItem('nexus-name', name), name)
    const p = await ctx.newPage()
    p.on('pageerror', (e) => console.error(e.message.slice(0, 250)))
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
  const first = await launch('Ada')
  await first.p.locator('#nx-share').click()
  assert.equal(await first.p.evaluate(() => navigator.clipboard.readText()), url)
  await first.py(
    'bpy.ops.mesh.primitive_cube_add(location=(2,4,6))\nbpy.context.object.name="Shared"',
  )
  await first.p.locator('#nx-sync').click()
  await until(async () => (await first.p.locator('#nx-state').textContent()).startsWith('Synced ·'))
  if (process.argv.includes('--mcp')) {
    await first.p.locator('#nx-agent').click()
    await first.p.getByRole('button', { name: 'Copy MCP URL' }).click()
    await until(
      async () =>
        (await first.p.evaluate(() => navigator.clipboard.readText())) === host + '/mcp/' + id,
    )
    await first.p.locator('#nx-dialog').getByText('Close', { exact: true }).click()
    const token = process.env.STUDIO_MCP_TOKEN
    assert.ok(token, 'Pass STUDIO_MCP_TOKEN for --mcp')
    let n = 0
    const tool = async (name, args) => {
      const response = await fetch(host + '/mcp/' + id, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + token,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++n,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      })
      assert.equal(response.status, 200)
      const { result } = await response.json()
      assert.ok(!result.isError, result.content[0].text)
      const data = JSON.parse(result.content[0].text)
      if (data.status === 'pending') {
        await first.p.locator('#mw-open[data-review=yes]').click()
        await first.p.locator('#mw-review').getByText('Approve change', { exact: true }).click()
        await first.p.locator('#mw-open[data-review=no]').waitFor()
        await first.p.locator('#mw-close').click()
      }
      return data
    }
    const { id: panel } = await tool('create_mesh', {
      name: 'Panel',
      verts: [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
      ],
      faces: [[0, 1, 2]],
      uvs: [
        [0, 0],
        [1, 0],
        [0, 1],
      ],
    })
    await until(async () => await first.py('result="Panel" in bpy.data.objects'))
    const uv = 'bpy.data.objects["Panel"].data.uv_layers.active.uv[0].vector.x'
    assert.equal(await first.py('result=' + uv), 0)
    await first.py(uv + '=0.25')
    await first.p.locator('#nx-sync').click()
    await until(async () => (await tool('read_mesh', { id: panel })).uvs[0][0] === 0.25)
    const state = await tool('read_object', { id: panel })
    await tool('uv', { id: panel, version: state.version, method: 'transform', offset: [0.25, 0] })
    await until(async () => (await first.py('result=' + uv)) === 0.5)
    console.log('PASS: Connect AI, HTTP mesh creation and bidirectional UVs in Blender WASM')
  }
  const second = await launch('Bo')
  if (process.argv.includes('--mcp')) {
    assert.equal(
      await second.py('result=bpy.data.objects["Panel"].data.uv_layers.active.uv[0].vector.x'),
      0.5,
    )
    console.log('PASS: UVs survive .blend conversion into the second Blender tab')
  }
  assert.equal(await second.py('result=bpy.data.objects["Shared"].location.z'), 6)
  await until(async () => (await second.p.locator('#nx-online').textContent()) === '2 online')
  await second.p.locator('#nx-live').click()
  await second.py('bpy.data.objects["Shared"].location.x=7')
  await until(
    async () => (await first.py('result=bpy.data.objects["Shared"].location.x')) === 7,
    30000,
  )
  await first.py('bpy.data.objects["Shared"].location.z=9')
  await first.p.locator('#nx-sync').click()
  await until(
    async () => (await second.py('result=bpy.data.objects["Shared"].location.z')) === 9,
    30000,
  )
  assert.ok(
    !loaded.some((path) => ['/', '/studio.js', '/app.js', '/studio_bg.wasm'].includes(path)),
  )
  console.log(
    'PASS: direct scene link, initial replay, presence and two-way Blender-to-Blender collaboration without GPUI',
  )
}
async function main() {
  const browser = await chromium.launch({
    channel: process.env.CHANNEL || 'msedge',
    headless: true,
  })
  let blender
  try {
    if (process.argv.includes('--direct')) return await direct(browser)
    const ctx = await browser.newContext({ viewport: { width: 1420, height: 880 } })
    ctx.on('page', (p) => {
      p.on('pageerror', (e) => console.log('pageerror', e.message.slice(0, 480)))
      p.on('console', (m) => {
        if (
          !/WM_AREA_|wasm-function|GPU_SHADER/.test(m.text()) &&
          (m.type() === 'error' ||
            /3D-Design|studio|Read blend|Error:|WEBGPU_ADAPTER|Traceback/.test(m.text()))
        )
          console.log(m.text().slice(0, 280))
      })
    })
    const a = await ctx.newPage()
    await a.goto(host + '/?scene=' + id)
    await a.waitForSelector('body[data-ready]')
    const model = () => a.evaluate(() => JSON.parse(window.studioState()))
    const action = (key) => a.evaluate((k) => window.studioAction(k), key)
    const synced = () => until(async () => (await model()).status === 'Synced')
    const add = async (shape) => {
      const count = (await model()).items.length
      await action('add')
      await a.getByRole('button', { name: shape, exact: true }).click()
      await until(async () => (await model()).items.length === count + 1)
      await synced()
    }
    await synced()
    await add('Cube')
    const key = (await model()).selected
    await action('blender')
    ;[blender] = await Promise.all([
      ctx.waitForEvent('page'),
      a.getByText('Open Blender tab').click(),
    ])
    await blender.waitForLoadState('domcontentloaded')
    const status = () =>
      blender.evaluate(() => document.querySelector('#nx-state')?.textContent || '')
    const clean = () => until(async () => (await status()).startsWith('Synced'))
    await blender.locator('#start-btn').click({ timeout: 55000 })
    await until(async () => /Synced|stopped|attention/.test(await status()), 100000)
    console.log('Linked:', await status())
    assert.equal(await blender.locator('#nx-bar strong').textContent(), '3D-Design-Collaboration')
    assert.equal(
      await blender.getByRole('link', { name: 'PuterLabs', exact: true }).getAttribute('href'),
      'https://developer.puter.com/labs/blender-web/',
    )
    assert.match(await status(), /Synced/)
    const python = (code) => runInBlender(blender, code)
    assert.equal(await python('result=bpy.data.objects["Cube"]["nexus_id"]'), key)
    await python(
      'obj=bpy.data.objects["Cube"]\nobj.location=(2,3,4)\nobj.active_material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value=(1,0,0,1)',
    )
    await until(async () => (await status()).includes('pending'))
    assert.equal((await model()).items[0].position[0], 0)
    let downloaded = false
    blender.on('download', () => {
      downloaded = true
    })
    await blender.locator('#canvas').focus()
    await blender.mouse.move(180, 156)
    await blender.keyboard.press('Control+s')
    await until(async () => (await model()).items[0].position[0] === 2)
    await clean()
    const cube = (await model()).items[0]
    assert.deepEqual(cube.position, [2, 4, -3])
    assert.equal(cube.color, '#ff0000')
    assert.equal(cube.kind, 'box')
    console.log('PASS: Ctrl+S, transform and color; native download:', downloaded)
    await action('number:position:0')
    await a.locator('dialog input').fill('5')
    await a.locator('dialog input').press('Enter')
    await synced()
    await until(async () => (await python('result=bpy.data.objects["Cube"].location.x')) === 5)
    await add('Sphere')
    await until(async () => (await python('result=len(bpy.context.scene.objects)')) === 2)
    console.log('PASS: Editor transform and create reach Blender')
    await blender.locator('#nx-live').click()
    await python('o=bpy.data.objects["Cube"]\no.data.vertices[0].co.x+=0.33\no.data.update()')
    await until(async () => (await model()).items[0].kind === 'mesh')
    await clean()
    await python(
      'bpy.ops.mesh.primitive_cube_add(location=(1,2,3))\nbpy.context.object.name="Native cube"',
    )
    await until(async () =>
      (await model()).items.some((o) => o.name === 'Native cube' && o.kind === 'mesh'),
    )
    await clean()
    await python('bpy.data.objects.remove(bpy.data.objects["Native cube"],do_unlink=True)')
    await until(async () => (await model()).items.length === 2)
    await clean()
    console.log('PASS: Live sync of vertex, creation and deletion')
    await blender.locator('#nx-live').click()
    await action('select:' + key)
    await action('number:position:0')
    await a.locator('dialog input').waitFor()
    await wait(500)
    await python('bpy.data.objects["Cube"].location.x=9')
    await until(async () => (await status()).includes('attention'))
    await a.locator('dialog input').fill('8')
    await a.locator('dialog input').press('Enter')
    await synced()
    await wait(950)
    assert.equal(await python('result=bpy.data.objects["Cube"].location.x'), 9)
    await blender.locator('#nx-review').click()
    await blender.getByText('Save as copy', { exact: true }).click()
    await until(async () =>
      (await model()).items.some((o) => o.name === 'Cube copy' && o.position[0] === 9),
    )
    await until(async () => (await python('result=bpy.data.objects["Cube"].location.x')) === 8)
    await clean()
    assert.equal((await model()).items[0].position[0], 8)
    console.log('PASS: stale Blender draft retained, save as copy, original restored')
    await action('delete')
    await until(async () => (await python('result=len(bpy.context.scene.objects)')) === 2)
    await python('bpy.data.objects["Cube copy"].location.x=10')
    await blender.locator('#nx-sync').click()
    await until(async () => (await model()).items.some((o) => o.position[0] === 10))
    await clean()
    await wait(1500)
    const rev = (await model()).revision
    await wait(900)
    assert.equal((await model()).revision, rev)
    console.log('PASS: reverse delete, manual sync and no echo. Final revision', rev)
  } finally {
    if (blender) {
      console.log(
        'End state:',
        await blender.evaluate(() => [
          window.__BARGS,
          document.querySelector('#nx-bar')?.innerText,
          document.querySelector('#startup-error')?.textContent,
        ]),
      )
      if (process.env.NX_SHOT)
        await blender.screenshot({ path: process.env.NX_SHOT, timeout: 15000 })
    }
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

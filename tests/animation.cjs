// Test a new scene in GPUI and Blender Web. Requires Edge with WebGPU.
const { chromium } = require('playwright-core')
const { until, runInBlender } = require('./wasm.cjs')
const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { setTimeout: wait } = require('node:timers/promises')
const id = 'ani-' + crypto.randomUUID().slice(0, 12)
const host = process.env.STUDIO_URL || 'http://localhost:8787'
async function test(browser) {
  const a = await browser.newPage({ viewport: { width: 1540, height: 940 } })
  const b = await browser.newPage({ viewport: { width: 1540, height: 940 } })
  const errors = []
  for (const page of [a, b]) {
    page.setDefaultTimeout(15000)
    page.on('pageerror', (e) => {
      errors.push(e.message)
      console.log(e.message.slice(0, 200))
    })
  }
  const py = (code) => runInBlender(b, code)
  try {
    await a.goto(host + '/?scene=' + id)
    await a.waitForSelector('body[data-ready]')
    await a.waitForFunction(() => JSON.parse(studioState()).status === 'Synced')
    await a.evaluate(() => studioAction('add'))
    await a.getByRole('button', { name: 'Cube', exact: true }).click()
    await a.waitForFunction(
      () =>
        JSON.parse(studioState()).items.length === 1 &&
        JSON.parse(studioState()).status === 'Synced',
    )
    await a.locator('#mw-open').click()
    await a.locator('#mw-key').click()
    await a.getByText('◆ 1', { exact: true }).waitFor()
    const seek = async (page, n) => {
      await page.locator('#mw-frame').fill(String(n))
      await page.locator('#mw-frame').press('Tab')
      await until(async () => (await page.locator('#mw-scrub').inputValue()) === String(n))
    }
    await seek(a, 11)
    await a.getByLabel('position X').fill('4')
    await a.locator('#mw-key').click()
    await a.getByText('◆ 11', { exact: true }).waitFor()
    await seek(a, 6)
    console.log('GPUI keys ready')
    await b.goto(host + '/native/?scene=' + id)
    await b.locator('#start-btn').click({ timeout: 60000 })
    await until(
      async () =>
        b.evaluate(() => document.querySelector('#nx-state')?.textContent.startsWith('Synced')),
      95000,
    )
    await b.locator('#nx-live').click()
    await b.locator('#mw-open').click()
    await b.getByText('◆ 11', { exact: true }).waitFor()
    const info = () =>
      py(
        'o=bpy.data.objects["Cube"]\nresult=[bpy.context.scene.frame_current,round(o.location.x,3),bool(o.animation_data and o.animation_data.action)]',
      )
    await wait(900)
    console.log('Blender midpoint', await info(), await b.locator('#nx-state').textContent())
    assert.deepEqual(await info(), [6, 2, true])
    await a.locator('#mw-play').click()
    await until(async () => (await b.locator('#mw-play').innerText()) === 'Pause')
    await until(async () => (await info())[0] !== 6)
    await a.locator('#mw-play').click()
    await until(async () => (await b.locator('#mw-play').innerText()) === 'Play')
    await seek(a, 3)
    await until(async () => (await info())[0] === 3)
    await py('bpy.context.scene.frame_set(11)')
    await until(async () => (await a.locator('#mw-scrub').inputValue()) === '11')
    await py(
      'o=bpy.data.objects["Cube"]\no.location.x=7\no.keyframe_insert(data_path="location",frame=11)',
    )
    await until(async () => Number(await a.getByLabel('position X').inputValue()) === 7)
    assert.equal(await a.evaluate(() => JSON.parse(studioState()).items[0].position[0]), 0)
    console.log('PASS native key editing, shared frame and unchanged base transform')
    await seek(a, 1)
    await a.getByLabel('position X').fill('-2')
    await a.locator('#mw-key').click()
    await until(async () => (await info())[1] === -2)
    await a.getByRole('button', { name: 'Versions', exact: true }).click()
    await a.locator('#mw-new').fill('alternate')
    await a.locator('#mw-fork').click()
    await a.waitForFunction(() => document.querySelector('#mw-source').value === 'alternate')
    await a.getByRole('button', { name: 'Animate', exact: true }).click()
    await a.locator('#mw-branch').selectOption('alternate')
    await a.locator('#mw-remove').click()
    await a.getByText('◆ 1', { exact: true }).waitFor({ state: 'hidden' })
    await a.locator('#mw-branch').selectOption('main')
    await a.getByText('◆ 1', { exact: true }).waitFor()
    await a.getByRole('button', { name: 'Python', exact: true }).click()
    await a.locator('#mw-run').click()
    await a.locator('#mw-propose').click()
    await b.locator('#mw-open[data-review=yes]').waitFor()
    assert.notEqual(await a.evaluate(() => JSON.parse(studioState()).items[0].color), '#bd83ff')
    await b.locator('#mw nav').getByText('Review', { exact: false }).click()
    await b.locator('#mw-review img').first().waitFor()
    await b.locator('#mw-review').getByText('Approve change').click()
    await a.waitForFunction(() => JSON.parse(studioState()).items[0].color === '#bd83ff')
    await a.locator('#mw nav').getByText('Render').click()
    const [download] = await Promise.all([
      a.waitForEvent('download'),
      a.locator('#mw-blend').click(),
    ])
    assert.equal((await readFile(await download.path())).subarray(0, 7).toString(), 'BLENDER')
    await a.locator('#mw-submit').click()
    await a.locator('#mw-jobs img').first().waitFor({ timeout: 45000 })
    assert.deepEqual(errors, [])
    console.log('PASS branch isolation, Python preview, approval, animated file and render panel')
    // Build a local rig and link its modifier to the shared cube.
    await py(
      'bpy.ops.object.armature_add()\nrig=bpy.context.object\nrig.name="Pilot"\nrig.pose.bones[0].name="Arm.L"\nrig.pose.bones[0].rotation_mode="ZYX"\no=bpy.data.objects["Cube"]\nm=o.modifiers.new("Rig","ARMATURE")\nm.object=rig',
    )
    await a.locator('#mw nav').getByText('Animate', { exact: true }).click()
    await a.locator('#mw-bone').fill('Arm.L')
    await a.locator('#mw-bone').press('Tab')
    await a.locator('#mw-all').click()
    await a.locator('#mw-locks').getByText(/Arm.L/).waitFor()
    await a.getByLabel('position X').fill('3')
    await a.locator('#mw-key').click()
    const arm = 'bpy.data.objects["Pilot"].pose.bones["Arm.L"]'
    await until(async () => (await py('result=' + arm + '.location.x')) === 3)
    await py('p=' + arm + '\np.location.x=9\np.keyframe_insert(data_path="location",frame=1)')
    await until(async () => (await py('result=' + arm + '.location.x')) === 3)
    await a.locator('#mw-release').click()
    await a.locator('#mw-locks').getByText(/Arm.L/).waitFor({ state: 'hidden' })
    await py('p=' + arm + '\np.location.x=4\np.keyframe_insert(data_path="location",frame=1)')
    await until(async () => Number(await a.getByLabel('position X').inputValue()) === 4)
    console.log('PASS linked pose bone, rejected locked edit, accepted edit after release')
  } finally {
    for (const page of [a, b])
      console.log(
        await page
          .evaluate(() =>
            ['mw-message', 'nx-state', 'mw-output'].map((id) =>
              document.getElementById(id)?.textContent?.slice(0, 250),
            ),
          )
          .catch(() => []),
      )
  }
}
;(async () => {
  const browser = await chromium.launch({
    channel: process.env.CHANNEL || 'msedge',
    headless: true,
  })
  try {
    await test(browser)
  } finally {
    await browser.close()
  }
})()

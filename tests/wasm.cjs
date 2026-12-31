// Fixed commands run only in this test browser through Blender Web's local test queue.
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')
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

module.exports = { until, runInBlender }

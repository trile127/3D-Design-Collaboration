// Run against an isolated deployment with two render workers.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const url = (process.env.STUDIO_URL || 'http://localhost:8787') + '/api/'
async function request(path, data, code = 200) {
  const r = await fetch(
    url + path,
    data
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(data),
        }
      : {},
  )
  const t = await r.text()
  assert.equal(r.status, code, t.slice(0, 350))
  return JSON.parse(t)
}
const scene = { name: 'Demo' }
const run = async (code, status = 200) => request('python', { scene, code }, status)
assert.equal(
  (await run('import math, os\nprint(scene["name"], math.sqrt(25), dict(os.environ))')).output,
  'Demo 5.0 {}\n',
)
await run('open("/etc/passwd").read()', 422)
await run('while True: pass', 422)
await run('print("a"*100000)', 422)
await run('print(undeclared)', 422)
assert.equal((await run('print(11)')).output.trim(), '11')
console.log(
  'PASS Python input, file isolation, empty environment, time and output limits, fresh instance',
)
const shape = {
  id: 'box',
  name: 'Demo',
  matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  linearColor: [1, 0.4, 0.1],
  roughness: 0.4,
  metalness: 0,
  vertices: [0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1],
  indices: [0, 1, 2, 0, 2, 3, 1, 3, 2, 0, 3, 1],
}
const pose = (x) => ({ position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })
const data = {
  objects: [shape],
  start: 1,
  end: 5,
  keys: { 'box||1': pose(0), 'box||5': pose(1.5) },
}
await request('render', { ...data, end: 333 }, 400)
const { id } = await request('render', data, 202)
console.log('Job', id)
let frames
for (let i = 0; i < 110; i++) {
  frames = (await request('render/' + id)).frames
  if (frames.every((f) => f.status === 'done' || f.status === 'failed')) break
  await wait(1000)
}
assert.equal(frames.length, 5)
assert.ok(
  frames.every((f) => f.status === 'done'),
  JSON.stringify(frames),
)
const workers = new Set(frames.map((f) => f.worker))
console.log('Frame workers', workers)
assert.ok(workers.size >= 2)
const images = []
for (const { frame } of frames) {
  const response = await fetch(url + 'render/' + id + '/' + frame)
  assert.equal(response.headers.get('content-type'), 'image/png')
  const image = Buffer.from(await response.arrayBuffer())
  assert.equal(image.readUInt32BE(16), 640)
  assert.equal(image.readUInt32BE(20), 360)
  images.push(image)
}
assert.ok(!images[0].equals(images.at(-1)))
console.log('PASS distributed Blender PNG rendering and changing frames')

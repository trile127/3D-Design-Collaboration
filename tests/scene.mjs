// Node 24, no packages. Point ONLY at a test scene. Each run creates two new objects.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { object, roomPath, sceneId } from '../web/scene.js'

const host = process.argv[2] || 'http://127.0.0.1:8787'
const room = process.argv[3] || 'qa-' + crypto.randomUUID()
assert.equal(sceneId(room), room)
const clients = []
const until = async (predicate) => {
  for (let i = 0; i < 240; i++) {
    const value = predicate()
    if (value) return value
    await wait(50)
  }
  throw Error('Timeout waiting for ' + predicate)
}
async function join() {
  const ws = new WebSocket(host.replace(/^http/, 'ws') + roomPath(room))
  clients.push(ws)
  const events = []
  ws.onmessage = (e) => events.push(JSON.parse(e.data))
  const { ready } = await until(() => events.find((e) => e.ready))
  return {
    ready,
    ws,
    events,
    send: (data) => ws.send(JSON.stringify(data)),
    log: () => events.filter((e) => e.record).map((e) => e.record),
    error: (id) => events.find((e) => e.conflict?.id === id)?.conflict,
  }
}
const edit = (target, base = '', x = 0) => ({
  id: crypto.randomUUID(),
  author: 'Concurrency test',
  label: 'Move cube',
  update: JSON.stringify({ target, base, object: object('box', 'Cube', [x, 0.5, 0]) }),
})
try {
  const [a, b] = await Promise.all([join(), join()])
  const start = a.log().length
  assert.deepEqual(a.log(), b.log())
  if (process.argv[4] === 'persisted') {
    assert.ok(start >= 3, 'No previous scene on disk')
    const last = a.log().at(-1).edit
    const saved = JSON.parse(last.update)
    assert.equal(saved.object.kind, 'mesh')
    assert.equal(saved.object.mesh.vertices.length, 3 * 4096)
    const stale = edit(JSON.parse(last.update).target)
    b.send({ edit: stale })
    await until(() => b.error(stale.id))
    assert.match(b.error(stale.id).reason, /newer/)
    console.log('PASS: recovered object versions from the existing scene log')
  }
  const target = crypto.randomUUID()
  const other = crypto.randomUUID()
  a.send({ claim: { target, release: false } })
  await until(() => b.events.some((e) => e.lease?.owner === a.ready && e.lease.target === target))
  b.send({ claim: { target, release: false } })
  const attempt = edit(target)
  b.send({ edit: attempt })
  b.send({ edit: edit(other) })
  await until(() => b.error('') && b.error(attempt.id) && a.log().length === start + 1)
  assert.equal(b.error(attempt.id).owner, a.ready)
  assert.equal(b.error('').owner, a.ready)
  const first = edit(target)
  a.send({ edit: first })
  await until(() => b.log().length === start + 2 && b.events.some((e) => e.lease?.owner === ''))
  console.log('PASS: competing claim and write blocked, independent object accepted')
  const left = edit(target, first.id, 1)
  const right = edit(target, first.id, 2)
  a.send({ edit: left })
  b.send({ edit: right })
  await until(
    () =>
      a.log().length === start + 3 &&
      b.log().length === start + 3 &&
      (a.error(left.id) || b.error(right.id)),
  )
  assert.deepEqual(a.log(), b.log())
  const winner = a.log().at(-1).edit
  assert.match((winner.id === left.id ? b.error(right.id) : a.error(left.id)).reason, /newer/)
  a.send({ edit: winner })
  await until(() => a.log().length === start + 4)
  assert.equal(a.log().at(-1).seq, start + 3)
  a.send({ claim: { target, release: false } })
  await until(() => b.events.filter((e) => e.lease?.owner === a.ready).length === 2)
  a.ws.close()
  await until(() => b.events.filter((e) => e.lease?.owner === '').length === 2)
  const replay = await join()
  assert.deepEqual(replay.log(), b.log())
  assert.equal(replay.log().length, start + 3)
  console.log(
    'PASS: exactly one winning version, retry deduplication, disconnect release and replay',
  )

  const detailed = edit(other)
  const item = JSON.parse(detailed.update)
  item.base = JSON.parse(b.log()[start].edit.update).target === other ? b.log()[start].edit.id : ''
  item.object.kind = 'mesh'
  const vertices = Array.from({ length: 4096 * 3 }, (_, n) => +(Math.sin(n) * 50).toFixed(6))
  const indices = Array.from({ length: 4095 }, (_, n) => n)
  item.object.mesh = { vertices, indices }
  detailed.update = JSON.stringify(item)
  assert.ok(detailed.update.length > 128 * 1024)
  b.send({ edit: detailed })
  await until(() => replay.log().length === start + 4)
  assert.equal(replay.log().at(-1).edit.update, detailed.update)
  item.object.mesh.indices[2] = 4096
  item.base = detailed.id
  const bad = { ...detailed, id: crypto.randomUUID(), update: JSON.stringify(item) }
  b.send({ edit: bad })
  await until(() => b.error(bad.id))
  assert.match(b.error(bad.id).reason, /Invalid object/)
  console.log('PASS: large mesh accepted, invalid triangle index rejected')

  const mesh = {
    name: 'Triangle',
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2],
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    linearColor: [1, 0, 0],
    roughness: 0.5,
    metalness: 0,
  }
  const response = await fetch(host + '/api/blend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([mesh]),
  })
  assert.equal(response.status, 200)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(bytes.subarray(0, 7).toString(), 'BLENDER')
  console.log('PASS: native .blend export (' + bytes.length + ' bytes)')
} finally {
  for (const ws of clients) ws.close()
}

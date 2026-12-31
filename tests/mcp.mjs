// Node 24. Safe for a local test stack only. Each run creates a fresh scene.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { validate } from '../web/scene.js'
const origin = process.env.STUDIO_URL || 'http://127.0.0.1:8787'
const scene = 'mcp-' + crypto.randomUUID()
const endpoint = origin + '/mcp/' + scene
const token = process.env.STUDIO_MCP_TOKEN
assert.ok(token, 'Set STUDIO_MCP_TOKEN in the test process')
let n = 0
const send = (msg, extra = {}, url = endpoint) =>
  fetch(url, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
      'x-studio-agent': 'Ada',
      'mcp-protocol-version': '2025-11-25',
      ...extra,
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...msg }),
  })
async function rpc(method, params = {}, agent = 'Ada') {
  const id = ++n
  const res = await send({ id, method, params }, { 'x-studio-agent': agent })
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.id, id)
  return data
}
const propose = async (name, args = {}, agent) => {
  const { result, error } = await rpc('tools/call', { name, arguments: args }, agent)
  assert.ifError(error)
  if (result.isError) throw Error(result.content[0].text)
  return JSON.parse(result.content[0].text)
}
const approve = async (result) => {
  if (result.status !== 'pending') return result
  const pending = await until((e) => e.suggest?.id === result.proposal)
  assert.equal(
    events.some((e) => e.record?.edit.id === result.proposal),
    false,
  )
  ws.send(JSON.stringify({ motion: JSON.stringify({ op: 'approve', id: pending.suggest.id }) }))
  const { record } = await until((e) => e.record?.edit.id === result.proposal)
  return { id: result.id, version: record.edit.id, revision: record.seq }
}
const tool = async (...args) => approve(await propose(...args))
const ref = ({ id, version }) => ({ id, version })
assert.equal((await send({}, { authorization: '' })).status, 401)
assert.equal((await send({}, { authorization: 'Bearer incorrect' })).status, 401)
assert.equal((await send({}, { origin: 'https://unrelated.invalid' })).status, 403)
assert.equal((await send({}, { 'mcp-protocol-version': 'unknown' })).status, 400)
assert.equal((await fetch(endpoint)).status, 405)
assert.equal(
  (
    await rpc('initialize', {
      protocolVersion: '2025-11-25',
      clientInfo: { name: 'test', version: '1' },
      capabilities: {},
    })
  ).result.protocolVersion,
  '2025-11-25',
)
assert.equal((await send({ method: 'notifications/initialized' })).status, 202)
const names = (await rpc('tools/list')).result.tools.map((t) => t.name)
assert.equal(names.length, 14)
assert.equal((await rpc('tools/call', { name: 'exec', arguments: {} })).error.code, -32602)
assert.equal((await tool('list_scene')).objects.length, 0)
console.log(
  'PASS HTTP authorization, origin, version, negotiation, notifications and 14 bounded tools',
)

const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/ws/nx3-' + scene)
const events = []
ws.onmessage = (e) => events.push(JSON.parse(e.data))
const until = async (fn) => {
  for (let i = 0; i < 160; i++) {
    const hit = events.find(fn)
    if (hit) return hit
    await wait(50)
  }
  throw Error('No browser event for ' + fn)
}
try {
  const { ready } = await until((e) => e.ready)
  const cube = await tool('create_object', { name: 'Shared', kind: 'box' })
  const id = cube.id
  const analysis = await tool('measure', { id })
  assert.equal(analysis.watertight, true)
  assert.equal(analysis.area, 6)
  assert.equal(analysis.signedVolume, 1)
  ws.send(JSON.stringify({ claim: { target: id, release: false } }))
  await until((e) => e.lease?.owner === ready)
  await assert.rejects(tool('update_object', { ...ref(cube), name: 'Busy' }), /editing|busy/i)
  ws.send(JSON.stringify({ claim: { target: id, release: true } }))
  await until((e) => e.lease?.owner === '')
  const [a, b] = await Promise.all(
    ['Ada', 'Bo'].map((agent) => propose('update_object', { ...ref(cube), name: agent }, agent)),
  )
  assert.equal((await tool('read_object', { id })).name, 'Shared')
  const win = await approve(a)
  ws.send(JSON.stringify({ motion: JSON.stringify({ op: 'approve', id: b.proposal }) }))
  await until((e) => e.motion && JSON.parse(e.motion).message?.includes('newer'))
  ws.send(JSON.stringify({ motion: JSON.stringify({ op: 'reject', id: b.proposal }) }))
  await until((e) => e.motion && JSON.parse(e.motion).status === 'rejected')
  assert.equal((await tool('read_object', { id })).name, 'Ada')
  console.log(
    'PASS WebSocket reservation, independent MCP clients racing on a single version, geometry audit',
  )

  const batch = await tool('batch', {
    ...ref(win),
    steps: [
      { tool: 'uv', arguments: { method: 'planar', axis: 'z' } },
      { tool: 'mesh_edit', arguments: { op: 'subdivide' } },
      { tool: 'update_object', arguments: { color: '#11aaff' } },
    ],
  })
  assert.equal(batch.revision, win.revision + 1)
  const record = (await until((e) => e.record?.edit.id === batch.version)).record
  const shape = validate(JSON.parse(record.edit.update).object)
  assert.equal(shape.mesh.uvs.length, 48 * 6)
  assert.equal(shape.color, '#11aaff')
  const details = await tool('read_mesh', { id, count: 2 })
  assert.equal(details.faceCount, 48)
  assert.equal(details.uvs.length, 6)
  await assert.rejects(
    tool('batch', {
      ...ref(batch),
      steps: [
        { tool: 'update_object', arguments: { name: 'Must not publish' } },
        {
          tool: 'mesh_edit',
          arguments: {
            op: 'set_geometry',
            verts: [
              [0, 0, 0],
              [1, 0, 0],
              [0, 0, 1],
            ],
            faces: [[0, 1, 99]],
          },
        },
      ],
    }),
    /valid triangles/,
  )
  assert.equal((await tool('read_object', { id })).version, batch.version)
  const undo = await tool('undo_object', ref(batch))
  assert.equal((await tool('read_object', { id })).kind, 'box')
  const del = await tool('delete_object', ref(undo))
  assert.equal((await tool('list_scene')).objects.length, 0)
  await tool('undo_object', ref(del))
  assert.equal((await tool('list_scene')).objects.length, 1)
  console.log('PASS atomic batch, failure rollback, UV seams, undo, delete and restore')

  const tri = {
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
  }
  await assert.rejects(tool('create_mesh', { ...tri, uvs: [[0, 1]] }), /UVs/)
  await assert.rejects(tool('create_mesh', { ...tri, script: 'unsupported' }), /Invalid/)
  let panel = await tool('create_mesh', tri)
  panel = await tool('uv', { ...ref(panel), method: 'transform', offset: [0.25, 0.5] })
  panel = await tool('mesh_edit', { ...ref(panel), op: 'flip' })
  panel = await tool('modifier', { ...ref(panel), type: 'MIRROR', axis: 'x' })
  panel = await tool('modifier', { ...ref(panel), type: 'ARRAY', count: 3, offset: [0, 0, 2] })
  const final = await tool('read_mesh', { id: panel.id })
  assert.equal(final.faceCount, 6)
  assert.deepEqual(final.uvs[1], [0.25, 1.5])
  await tool('snapshot', { label: 'Verified' })
  console.log('PASS mesh creation, transform, winding, mirror, array and snapshot')
} finally {
  ws.close()
}

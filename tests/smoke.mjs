// Node 24 built-ins only. This exercises real WebSockets, gRPC and the database.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const host = process.argv[2] || 'http://127.0.0.1:8787'
const room = process.argv[3] || 'smoke-' + crypto.randomUUID()
const url = host.replace(/^http/, 'ws') + '/ws/'
const until = async (predicate) => {
  for (let i = 0; i < 125; i++) {
    if (await predicate()) return
    await wait(80)
  }
  throw Error('Timed out: ' + predicate)
}
const sockets = []
async function join(name) {
  const ws = new WebSocket(url + name)
  sockets.push(ws)
  const events = []
  ws.onmessage = (e) => events.push(JSON.parse(e.data))
  await until(() => events.some((e) => e.ready))
  return {
    ws,
    events,
    records: () => events.filter((e) => e.record).map((e) => e.record),
    send: (data) => ws.send(JSON.stringify(data)),
  }
}
try {
  await until(() =>
    fetch(host + '/readyz')
      .then((r) => r.ok)
      .catch(() => false),
  )
  assert.match(await (await fetch(host)).text(), /3D-Design-Collaboration/)
  const [a, b, other] = await Promise.all([join(room), join(room), join(room + '-x')])
  const initial = a.records().length
  assert.equal(b.records().length, initial)
  if (process.argv[4] === 'persisted') assert.ok(initial > 0, 'no history after restart')
  const presence = { name: 'Demo', color: '#7654ff', x: 12, y: 44, visible: true }
  a.send({ presence })
  await until(() => b.events.some((e) => e.peer?.presence?.x === 12))
  const edit = { id: crypto.randomUUID(), update: 'AAA=', label: '', author: 'Demo' }
  a.send({ edit })
  await until(() => b.records().length === initial + 1)
  assert.equal(b.records().at(-1).edit.id, edit.id)
  a.send({ edit })
  b.send({ edit: { ...edit, id: crypto.randomUUID(), label: 'Check', update: '' } })
  await until(() => a.records().some((e) => e.seq === initial + 2))
  assert.equal(a.records().find((e) => e.seq === initial + 2).edit.label, 'Check')
  a.ws.close()
  await until(() => b.events.some((e) => e.peer && !e.peer.presence))
  assert.equal(other.events.length, 1, 'cross-room event leak')
  b.ws.close()
  await wait(250)
  const replay = await join(room)
  assert.equal(replay.records().length, initial + 2)
  assert.equal(replay.records().at(-2).edit.id, edit.id)
  console.log(
    'PASS: presence, durable edits, retry deduplication, checkpoints, leave, isolation and replay in ' +
      room,
  )
} finally {
  for (const ws of sockets) ws.close()
}

// Run against a new test scene. Pass the same ID after restarting the server.
import assert from 'node:assert/strict'
import { object, roomPath } from '../web/scene.js'
const room = process.argv[2] || 'cp-' + crypto.randomUUID()
console.log('Scene', room)
const url =
  (process.env.STUDIO_URL || 'http://localhost:8787').replace(/^http/, 'ws') + roomPath(room)
const active = []
async function join(mode = '') {
  const ws = new WebSocket(url + '?replay=' + mode)
  active.push(ws)
  const queue = [],
    pending = []
  ws.onmessage = (e) => {
    const frame = JSON.parse(e.data)
    if (frame.peer || frame.lease) return
    if (pending.length) pending.shift()(frame)
    else queue.push(frame)
  }
  function next() {
    return queue.length
      ? queue.shift()
      : new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('No response for ' + mode)), 6000)
          pending.push((v) => {
            clearTimeout(timer)
            resolve(v)
          })
        })
  }
  const history = []
  for (;;) {
    const m = await next()
    if (m.ready) break
    history.push(m)
  }
  return {
    history,
    async send(edit) {
      ws.send(JSON.stringify({ edit }))
      return await next()
    },
  }
}
try {
  if (!process.argv.includes('--verify')) {
    const client = await join()
    assert.equal(client.history.length, 0)
    let base = ''
    for (let seq = 1; seq <= 52; seq++) {
      const edit = {
        id: crypto.randomUUID(),
        author: 'Ada',
        label: seq === 51 ? 'Before move' : 'Move ' + seq,
        update:
          seq === 51
            ? ''
            : JSON.stringify({ target: 'cube', base, object: object('box', 'Cube', [seq, 0, 0]) }),
      }
      assert.equal((await client.send(edit)).record.seq, seq)
      if (edit.update) base = edit.id
      if (seq === 50)
        assert.deepEqual(
          (await join('compact')).history.map((x) => x.seed?.seq),
          [49, 50],
        )
    }
  }
  const small = await join('compact')
  assert.deepEqual(
    small.history.map((x) => x.seed?.seq || -x.record.seq),
    [49, 50, 51, -52],
  )
  const all = (await join()).history
  assert.equal(all.length, 52)
  const rows = (await join('summary')).history
  assert.equal(rows.length, 52)
  assert.equal(rows[50].record.edit.label, 'Before move')
  assert.equal(rows[50].record.edit.update, '')
  assert.equal(rows[0].record.edit.update, 'change')
  assert.equal((await small.send(all[0].record.edit)).record.seq, 1)
  const stale = { ...all[51].record.edit, id: crypto.randomUUID() }
  assert.match((await small.send(stale)).conflict.reason, /newer/)
  console.log('PASS: automatic and named checkpoints, history, duplicate receipts and stale edits')
} finally {
  for (const ws of active) ws.close()
}

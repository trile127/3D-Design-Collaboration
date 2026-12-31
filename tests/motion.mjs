import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const scene = process.argv[2] || 'ani-' + crypto.randomUUID().slice(0, 12)
const origin = process.env.STUDIO_URL || 'http://localhost:8787'
const sockets = []
async function join(name) {
  const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/ws/nx3-' + scene)
  const events = []
  sockets.push(ws)
  ws.onmessage = (e) => {
    const o = JSON.parse(e.data)
    events.push(o.motion ? JSON.parse(o.motion) : o)
  }
  async function next(test) {
    for (let i = 0; i < 150; i++) {
      const idx = events.findIndex(test)
      if (idx >= 0) return events.splice(idx, 1)[0]
      await wait(50)
    }
    throw Error('No ' + test + ' ' + JSON.stringify(events.slice(-3)).slice(0, 500))
  }
  const { ready } = await next((e) => e.ready)
  const send = (body) => ws.send(JSON.stringify(body))
  send({ presence: { name, role: 'human', color: '#8877ff', x: 0, y: 0, visible: false } })
  const command = (op, args = {}) => send({ motion: JSON.stringify({ op, ...args }) })
  async function ask(op, args = {}, response = 'revision') {
    const start = events.length
    command(op, args)
    const r = await next((e, i) => i >= start && (e.op === response || e.op === 'error'))
    assert.equal(r.op, response, JSON.stringify(r).slice(0, 400))
    return r
  }
  return { ws, send, next, ask, command, ready, events }
}
const pose = (x) => ({ position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })
const key = (frame, bone = '') => 'box|' + bone + '|' + frame
const main = { branch: 'main' }
const write = (a, base, frame, x, bone = '', branch = 'main', reply = 'revision') =>
  a.ask(
    'keys',
    { branch, base, changes: { [key(frame, bone)]: x === null ? null : pose(x) } },
    reply,
  )
async function run() {
  const a = await join('Alice')
  const b = await join('Ben')
  const first = await a.ask('sync', {}, 'sync')
  if (process.argv.includes('--verify')) {
    assert.equal(first.heads.main, 12)
    assert.equal(first.tracks.main[key(9)].position[0], 5)
    assert.equal(first.history[0].label, 'Take one')
    assert.equal(first.locks.length, 0)
    assert.equal(a.events.filter((e) => e.suggest).length, 1)
    await a.ask('reject', { id: a.events.find((e) => e.suggest).suggest.id }, 'decision')
    console.log('PASS restored animation history, branches and pending proposal')
    return
  }
  assert.equal(first.heads.main, 0)
  await a.ask('clock', { frame: 9, end: 100, playing: true }, 'clock')
  assert.equal((await b.next((e) => e.op === 'clock')).frame, 9)
  await wait(240)
  assert.ok((await b.ask('sync', {}, 'sync')).clock.frame > 9)
  await b.ask('clock', { frame: 3, end: 24, playing: false }, 'clock')
  const range = { target: 'box', bone: 'Arm.L', start: 2, end: 12 }
  await a.ask('lock', { ...main, range }, 'locks')
  const deletion = {
    id: crypto.randomUUID(),
    author: 'Ben',
    label: 'Remove',
    update: JSON.stringify({ target: 'box', base: '', object: null }),
  }
  b.send({ edit: deletion })
  assert.match((await b.next((e) => e.conflict?.id === deletion.id)).conflict.reason, /reserved/)
  await b.ask('lock', { ...main, range: { ...range, start: 12, end: 15 } }, 'error')
  await write(b, 0, 9, 1, 'Arm.L', 'main', 'error')
  await write(a, 0, 9, 1, 'Arm.L')
  await write(b, 0, 9, 2, 'Arm.R')
  await write(b, 0, 13, 2, 'Arm.L')
  await write(b, 0, 9, 4, 'Arm.R', 'main', 'error')
  await a.ask('release', {}, 'locks')
  await write(b, 3, 9, 3, 'Arm.L')
  await a.ask('fork', { ...main, base: 4, source: 'walk' })
  await write(b, 5, 9, 5, '', 'walk')
  await write(a, 4, 4, 2)
  await a.ask('merge', { ...main, base: 7, source: 'walk', revision: 6 })
  const saved = await b.ask('inspect', { revision: 8 }, 'inspect')
  assert.equal(saved.keys[key(9)].position[0], 5)
  assert.equal(saved.keys[key(4)].position[0], 2)
  await write(a, 8, 9, 6)
  await write(b, 6, 9, 7, '', 'walk')
  const merge = { ...main, base: 9, source: 'walk', revision: 10 }
  const conflict = await a.ask('merge', merge, 'conflicts')
  assert.deepEqual(conflict.keys, [key(9)])
  await b.ask('lock', { ...main, range: { ...range, bone: '*' } }, 'locks')
  await a.ask('restore', { ...main, base: 9, revision: 8 }, 'error')
  b.ws.close()
  await a.next((e) => e.op === 'locks' && !e.locks.length)
  await a.ask('restore', { ...main, base: 9, revision: 8 })
  await a.ask('mark', { ...main, base: 11, label: 'Take one' })
  const proposal = {
    id: crypto.randomUUID(),
    label: 'Proposed delete',
    author: 'Bot',
    update: JSON.stringify({ target: 'box', base: '', object: null }),
  }
  a.send({ suggest: proposal })
  await a.next((e) => e.suggest?.id === proposal.id)
  console.log(
    'PASS timeline, bone and range locks, concurrent edits, branch, merge, conflict and restore',
    scene,
  )
}
try {
  await run()
} finally {
  for (const s of sockets) s.close()
}

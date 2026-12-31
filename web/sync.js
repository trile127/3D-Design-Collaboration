import { Motion } from './motion.js'
export const motion = new Motion()
import { openDB } from 'idb'
import { sceneId, Scene, roomPath, atRevision } from './scene.js'
export const id = sceneId(new URLSearchParams(location.search).get('scene'))
export const user = {
  name: localStorage.getItem('nexus-name') || 'Guest ' + Math.floor(100 + Math.random() * 900),
  color: ['#7555da', '#de507d', '#237d77', '#3777cf'][Math.floor(Math.random() * 4)],
  x: 0,
  y: 0,
  visible: false,
  selection: '',
  role: 'human',
  preview: '',
}
export const peers = new Map(),
  log = [],
  leases = new Map(),
  conflicts = new Map()
const pending = new Map(),
  past = [],
  future = []
export let scene = new Scene(id),
  review = null,
  session = ''
let db,
  socket,
  online = false,
  backoff = 500,
  head = new Scene(id),
  order = 0,
  held = '',
  heartbeat,
  lastSent = 0,
  lastPreview = 0,
  storageError = false
export const notify = (type = 'change', detail) =>
  window.dispatchEvent(new CustomEvent('studio:' + type, { detail }))
export const toast = (text) => notify('toast', text)
export const status = () =>
  storageError
    ? 'Storage error'
    : online
      ? pending.size
        ? 'Saving…'
        : 'Synced'
      : pending.size
        ? 'Offline · ' + pending.size + ' queued'
        : 'Offline'
function send(data) {
  if (online && socket.readyState === 1) socket.send(JSON.stringify(data))
}
export function presence(p) {
  Object.assign(user, p)
  if (p.visible && performance.now() - lastSent < 42) return
  lastSent = performance.now()
  send({ presence: user })
}
export function owner(target) {
  const lock = leases.get(target)
  if (!lock || lock.until <= performance.now() || lock.owner === session) return ''
  return peers.get(lock.owner)?.name || 'Another editor'
}
export function release() {
  clearInterval(heartbeat)
  if (held) send({ claim: { target: held, release: true } })
  held = ''
  presence({ preview: '' })
}
export function claim(target) {
  if (review !== null) return false
  if (owner(target)) {
    toast(owner(target) + ' is editing this object')
    return false
  }
  release()
  held = target
  const renew = () => send({ claim: { target, release: false } })
  renew()
  heartbeat = setInterval(renew, 2300)
  return true
}
export function previewObject(target, o) {
  if (target !== held || performance.now() - lastPreview < 45) return
  lastPreview = performance.now()
  const preview = JSON.stringify({ position: o.position, rotation: o.rotation, scale: o.scale })
  user.preview = preview
  send({ presence: user })
}
function rebuild() {
  scene = review !== null ? atRevision(id, log, review) : new Scene(id)
  if (review === null) {
    scene.items = new Map(head.items)
    scene.versions = new Map(head.versions)
    for (const edit of pending.values()) scene.apply(edit)
  }
  notify()
}
export function seek(n) {
  review = n
  rebuild()
}
function failure(error) {
  console.error(error)
  storageError = true
  toast('Browser storage unavailable. Keep this tab open.')
  notify()
}
function enqueue(edit, target) {
  order = Math.max(order + 1, Date.now())
  edit.order = order
  pending.set(edit.id, edit)
  // A dialog or gizmo closes synchronously. Hold its server lease through
  // IndexedDB persistence and queue the edit before any release on this socket.
  const claimed = target && target === held && online ? session : ''
  if (claimed) {
    clearInterval(heartbeat)
    held = ''
  }
  db.put('pending', edit)
    .then(() => {
      if (pending.has(edit.id)) send({ edit })
    })
    .catch(failure)
    .finally(() => {
      if (claimed && session === claimed && held !== target)
        send({ claim: { target, release: true } })
    })
  scene.apply(edit)
  notify()
}
export function save(target, o, label, base = scene.version(target)) {
  if (review !== null) throw Error('Return to live to edit')
  const prev = scene.items.get(target) || null
  const edit = scene.edit(target, o, user.name, label, base)
  const previous = past.findLast((x) => x.target === target)
  if (previous && previous.expected !== base) {
    // A collaborator's version is a hard boundary even after repeated redo.
    for (let i = past.length - 1; i >= 0; i--) if (past[i].target === target) past.splice(i, 1)
  }
  past.push({ target, prev, next: o, expected: edit.id, base })
  future.length = 0
  enqueue(edit, target)
}
export const canUndo = () => past.length > 0
export const canRedo = () => future.length > 0
export function undo(redo) {
  const [stack, other] = redo ? [future, past] : [past, future]
  const entry = stack.pop()
  if (!entry) return
  const { target, prev, next, expected } = entry
  if (scene.version(target) !== expected) {
    toast('Skipped an outdated undo. The object changed.')
    notify()
    return
  }
  const edit = scene.edit(target, redo ? next : prev, user.name, redo ? 'Redo' : 'Undo')
  enqueue(edit)
  const previous = other.findLast((x) => x.target === target)
  other.push({ ...entry, expected: edit.id, base: previous?.expected || '' })
  const below = stack.findLast((x) => x.target === target)
  // Never reconnect an undo chain across an intervening collaborator edit.
  if (below && below.expected === entry.base) below.expected = edit.id
  notify()
}
export function checkpoint(label) {
  enqueue({ id: crypto.randomUUID(), author: user.name, update: '', label })
}
function reject(conflict) {
  if (!conflict.id) {
    if (held === conflict.target) {
      release()
      notify('cancel', conflict.target)
    }
    toast((peers.get(conflict.owner)?.name || 'Another editor') + ' is editing this object')
    return
  }
  const edit = pending.get(conflict.id)
  if (!edit) return
  const copy = { ...edit, reason: conflict.reason }
  conflicts.set(edit.id, copy)
  pending.delete(edit.id)
  const tx = db.transaction(['pending', 'conflicts'], 'readwrite')
  tx.objectStore('conflicts').put(copy)
  tx.objectStore('pending').delete(edit.id)
  tx.done.catch(failure)
  rebuild()
  toast(conflict.reason + '. Open Conflicts to review your draft.')
}
export function dismiss(key) {
  db.delete('conflicts', key).catch(failure)
  conflicts.delete(key)
  notify()
}
function receive(r) {
  const done = pending.delete(r.edit.id)
  if (r.seq > log.length) {
    if (r.seq !== log.length + 1) throw Error('Scene history gap')
    head.apply(r.edit)
    log.push(r)
  } else if (!done) return
  const tx = db.transaction(['pending', 'log'], 'readwrite')
  tx.objectStore('pending').delete(r.edit.id)
  tx.objectStore('log').put(r)
  tx.done.catch(failure)
  rebuild()
}
function connect() {
  socket = new WebSocket(
    (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + roomPath(id),
  )
  let received = 0
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.record) {
      if (!online && log[received] && log[received].edit.id !== m.record.edit.id) {
        storageError = true
        socket.close()
        return
      }
      received++
      receive(m.record)
    }
    if (m.ready) {
      if (received < log.length) {
        storageError = true
        socket.close()
        return
      }
      online = true
      backoff = 500
      session = m.ready
      presence({ preview: '' })
      for (const edit of pending.values()) send({ edit })
      notify()
    }
    if (m.peer && m.peer.session !== session) {
      if (m.peer.presence) peers.set(m.peer.session, m.peer.presence)
      else peers.delete(m.peer.session)
      notify('presence')
    }
    if (m.lease) {
      const { target, owner, ttl } = m.lease
      if (owner) leases.set(target, { owner, until: performance.now() + ttl })
      else leases.delete(target)
      notify('presence')
    }
    if (m.conflict) reject(m.conflict)
  }
  motion.bind(socket)
  socket.onclose = () => {
    online = false
    peers.clear()
    leases.clear()
    session = ''
    notify()
    if (!storageError) setTimeout(connect, backoff + Math.random() * 200)
    backoff = Math.min(5000, backoff * 1.5)
  }
}
export async function start() {
  db = await openDB('nexus-nx3-' + id, 1, {
    upgrade(d) {
      for (const store of ['log', 'pending', 'conflicts'])
        d.createObjectStore(store, { keyPath: store === 'log' ? 'seq' : 'id' })
    },
  })
  const [records, queue, drafts] = await Promise.all(
    ['log', 'pending', 'conflicts'].map((k) => db.getAll(k)),
  )
  for (const r of records) {
    log.push(r)
    head.apply(r.edit)
  }
  for (const e of queue.sort((a, b) => a.order - b.order)) {
    pending.set(e.id, e)
    order = Math.max(order, e.order)
  }
  for (const e of drafts) conflicts.set(e.id, e)
  rebuild()
  connect()
  // The server can expire a lease silently when a background tab stops renewing.
  setInterval(() => {
    let expired = false
    for (const [target, lease] of leases) {
      if (lease.until > performance.now()) continue
      leases.delete(target)
      expired = true
    }
    if (expired) notify('presence')
  }, 500)
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.warn)
}

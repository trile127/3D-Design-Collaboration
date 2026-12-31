// Runs in the Blender tab. The native runtime and the editor have independent
// WebSockets; the original editor tab can close as soon as Blender is linked.
import { Motion } from './motion.js'
import { workspace } from './workspace.js'
import { Scene, sceneId, roomPath, object, validate } from './scene.js'
import { fromBlender, toBlender, blendFile } from './geometry.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Register before Blender installs its keyboard handlers. Its native undo
// reader can abort the Wasm runtime before Python can catch an error.
const historyKeys = []
let linked = true
let heldKey = ''
function captureHistory(e) {
  if (!linked || e.isComposing) return
  const key = e.key.toLowerCase()
  if (e.type === 'keyup' && key === heldKey) {
    heldKey = ''
    e.stopImmediatePropagation()
    return
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey || (key !== 'z' && key !== 'y')) return
  if (e.target?.isContentEditable || e.target?.closest?.('input,textarea,select,dialog')) return
  e.preventDefault()
  e.stopImmediatePropagation()
  if (e.type === 'keydown' && !e.repeat) {
    heldKey = key
    if (historyKeys.length < 8) historyKeys.push(e.shiftKey || key === 'y' ? 'redo' : 'undo')
  }
}
for (const type of ['keydown', 'keypress', 'keyup'])
  window.addEventListener(type, captureHistory, true)

class Room {
  constructor(meta, motion) {
    this.motion = motion
    this.id = meta.scene
    this.name = meta.name.slice(0, 16) + ' · Blender'
    this.pending = new Map()
    this.peers = new Map()
    this.leases = new Map()
    this.online = false
    this.closed = false
    this.selection = ''
    this.claimed = ''
    this.connect()
  }

  send(frame) {
    if (this.online && this.socket.readyState === 1) this.socket.send(JSON.stringify(frame))
  }

  presence() {
    this.send({
      presence: {
        name: this.name,
        color: '#db7837',
        x: 0,
        y: 0,
        visible: false,
        selection: this.selection,
        role: 'human',
      },
    })
  }

  select(id) {
    if (id !== this.selection) {
      this.selection = id
      this.presence()
    }
  }

  busy(id) {
    const lease = this.leases.get(id)
    if (lease && lease.owner !== this.session && lease.until > performance.now())
      return this.peers.get(lease.owner)?.name || 'Another editor'
    return ''
  }

  reserve(target) {
    const now = performance.now()
    if (this.claimed !== target && this.claimed)
      this.send({ claim: { target: this.claimed, release: true } })
    if (target && !this.busy(target) && (this.claimed !== target || now >= this.renew)) {
      this.send({ claim: { target, release: false } })
      this.claimed = target
      this.renew = now + 2300
    }
    if (!target) this.claimed = ''
  }

  connect() {
    if (this.closed) return
    const endpoint = new URL(roomPath(this.id) + '?replay=compact', location.href)
    endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = (this.socket = new WebSocket(endpoint))
    const scene = new Scene(this.id)
    let revision = 0
    ws.onmessage = (e) => {
      const { seed, record, ready, peer, lease, conflict } = JSON.parse(e.data)
      if (seed) {
        scene.apply(seed.edit)
        revision = seed.seq
      }
      if (record) {
        if (record.seq > revision) {
          if (record.seq !== revision + 1) return ws.close()
          scene.apply(record.edit)
          revision = record.seq
        }
        const item = this.pending.get(record.edit.id)
        if (item) {
          this.pending.delete(record.edit.id)
          item.finish({ version: record.edit.id })
        }
      }
      if (peer) {
        if (peer.presence) this.peers.set(peer.session, peer.presence)
        else this.peers.delete(peer.session)
      }
      if (lease) {
        if (lease.owner)
          this.leases.set(lease.target, {
            owner: lease.owner,
            until: performance.now() + lease.ttl,
          })
        else this.leases.delete(lease.target)
      }
      if (conflict?.id) {
        const item = this.pending.get(conflict.id)
        if (item) {
          this.pending.delete(conflict.id)
          item.finish({ error: conflict.reason })
        }
      }
      if (ready) {
        this.session = ready
        this.scene = scene
        this.online = true
        this.presence()
        // A dropped receipt may have been committed. Replay resolves those
        // first, then resend any outstanding edits with their original UUIDs.
        for (const { edit } of this.pending.values()) this.send({ edit })
      }
    }
    this.motion?.bind(ws)
    ws.onclose = () => {
      this.online = false
      this.claimed = ''
      this.peers.clear()
      this.leases.clear()
      if (!this.closed) setTimeout(() => this.connect(), 1200)
    }
  }

  checkpoint(label) {
    return this.submit({ id: crypto.randomUUID(), author: this.name, update: '', label })
  }

  commit(id, value, base) {
    const label = value ? 'Blender · ' + value.name : 'Deleted in Blender'
    const edit = this.scene.edit(id, value, this.name, label, base)
    return this.submit(edit)
  }

  submit(edit) {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => this.socket.close(), 15000)
      this.pending.set(edit.id, {
        edit,
        finish: (result) => {
          clearTimeout(timeout)
          resolve(result)
        },
      })
      this.send({ edit })
    })
  }

  stop() {
    this.closed = true
    this.socket.close()
  }
}

// Direct /native/?scene=... launch. Capture a consistent replay prefix and
// close the temporary reader. The live socket catches up at Blender startup.
export async function prepareProject(id) {
  if (!id || sceneId(id) !== id)
    throw Error('Scene names use 1–40 lowercase letters, numbers or hyphens.')
  const name =
    localStorage.getItem('nexus-name') || 'Guest ' + Math.floor(100 + Math.random() * 900)
  const reader = new Room({ scene: id, name })
  let objects
  try {
    for (let n = 0; !reader.online; n++) {
      if (n >= 150) throw Error('Unable to join the shared scene. Reload to try again.')
      await wait(100)
    }
    const scene = reader.scene
    if (scene.items.size > 256) throw Error('Blender accepts up to 256 objects')
    objects = [...scene.items].map(([id, object]) => ({ id, object, version: scene.version(id) }))
  } finally {
    reader.stop()
  }
  const file = await blendFile(
    { format: 'nexus-link-1', objects: objects.map((o) => toBlender(o.id, o.object, o.version)) },
    10,
  )
  return { meta: { scene: id, name, objects }, bytes: new Uint8Array(await file.arrayBuffer()) }
}

function panel(meta, currentRoom) {
  const bar = document.createElement('div')
  bar.id = 'nx-bar'
  bar.innerHTML =
    '<strong>3D-Design-Collaboration</strong><span id="nx-name"></span><span id="nx-state" role="status"></span><button id="nx-review" hidden>Review</button><button id="nx-sync">Sync now</button><button id="nx-live" aria-pressed="false">Live sync · Off</button><span id="nx-online"></span><button id="nx-share">Copy scene link</button><button id="nx-history">History</button><button id="nx-agent">Connect AI</button>'
  const style = document.createElement('style')
  style.textContent = [
    '.credit-badge:has(#nx-bar){flex-wrap:wrap;row-gap:5px}',
    '#nx-bar{display:flex;align-items:center;justify-content:center;flex-basis:100%;gap:10px;padding:3px 6px;color:#eee;font:13px system-ui,sans-serif;flex-wrap:wrap}',
    '#nx-bar strong{color:#c2adff;font-size:13px}',
    '#nx-name{max-width:145px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#nx-bar #nx-sync,#nx-bar [aria-pressed="true"]{background:#7354de;color:white;border:1px solid #9877ff;font-weight:600}',
    '#nx-bar #nx-review{color:#ffcd8c}',
    '#nx-state{color:#8de2bf;max-width:min(450px,50vw);overflow-wrap:anywhere}',
    '#nx-bar button,#nx-dialog button{font:inherit;padding:5px 11px;border-radius:5px;background:#383943;border:1px solid #565864;color:#fff;cursor:pointer}',
    '#nx-dialog{background:#22232d;border:1px solid #565864;border-radius:10px;color:white;padding:24px;font:14px/1.4 system-ui;width:min(485px,80vw);max-height:70vh;overflow:auto;margin:auto}',
    '#nx-dialog::backdrop{background:#0008}',
    '#nx-dialog h2{margin:0 0 10px;font-size:19px}',
    '#nx-dialog button{margin:8px 6px 12px 0}',
    '#nx-dialog .primary{background:#7354de}',
    '#nx-dialog input{font:inherit;border:1px solid #656678;background:#171921;color:white;padding:8px;border-radius:5px;width:55%}',
    '#nx-dialog a{display:block;text-decoration:none;border-top:1px solid #454653;padding:10px 4px;color:#e4daff;overflow-wrap:anywhere}',
    '#nx-dialog a:hover{background:#323140}#nx-dialog small{display:block;color:#b9bbca;margin-top:3px}',
    '#nx-dialog p{margin:14px 0 5px;color:#ddd}',
    '#nx-dialog code{display:block;user-select:all;overflow-wrap:anywhere;padding:10px 12px;background:#181921;color:#dfd7ff;border-radius:5px}',
    '#nx-dialog [hidden],#nx-bar [hidden]{display:none}',
  ].join('\n')
  // Leave Enter available to confirm a move after a toolbar click.
  bar.addEventListener('click', (e) => {
    if (e.detail && e.target instanceof HTMLButtonElement) e.target.blur()
  })
  document.head.append(style)
  document.querySelector('.credit-badge').prepend(bar)
  const dialog = document.createElement('dialog')
  dialog.id = 'nx-dialog'
  document.body.append(dialog)
  const $ = (id) => document.getElementById('nx-' + id)
  $('name').textContent = meta.scene
  $('name').title = meta.scene
  const url = new URL('/native/', location.origin)
  url.searchParams.set('scene', meta.scene)
  $('share').onclick = async () => {
    try {
      await navigator.clipboard.writeText(url.href)
      $('share').textContent = 'Copied!'
      setTimeout(() => ($('share').textContent = 'Copy scene link'), 1800)
    } catch {
      window.prompt('Copy this shared Blender scene URL', url.href)
    }
  }
  const ui = {
    save: false,
    live: false,
    choices: new Map(),
    problems: new Map(),
    dirty: false,
    status(message, warn = false) {
      if ($('state').textContent !== message) $('state').textContent = message
      $('state').style.color = warn ? '#ffbd7a' : '#8de2bf'
    },
    participants(room) {
      const names = [
        room.name + ' (you)',
        ...[...room.peers]
          .filter(([id]) => id !== room.session)
          .map(([, p]) => p.name + (p.role === 'agent' ? ' · Agent' : '')),
      ]
      const count = room.online ? names.length + ' online' : 'Offline'
      if ($('online').textContent !== count) $('online').textContent = count
      $('online').title = names.join(', ')
    },
    refresh(problems) {
      this.problems = problems
      $('review').hidden = !problems.size
      $('review').textContent = 'Review (' + problems.size + ')'
    },
    stop(message) {
      $('sync').disabled = $('live').disabled = true
      $('online').textContent = ''
      $('review').hidden = true
      this.status(message, true)
    },
  }
  const save = () => {
    ui.save = true
    ui.status('Sync requested…')
  }
  $('sync').onclick = save
  $('live').onclick = () => {
    ui.live = !ui.live
    $('live').setAttribute('aria-pressed', String(ui.live))
    $('live').textContent = 'Live sync · ' + (ui.live ? 'On' : 'Off')
  }
  function add(tag, text, fn) {
    const el = document.createElement(tag)
    el.textContent = text
    if (fn) el.onclick = fn
    dialog.append(el)
    return el
  }
  $('history').onclick = () => {
    dialog.replaceChildren()
    add('h2', 'Saved history')
    add('p', 'Open a revision in a new tab to review it. Your live scene stays open.')
    add('p', 'Use Sync now first to include your local changes.')
    const title = add('input', '')
    title.placeholder = 'Checkpoint name'
    title.maxLength = 32
    title.setAttribute('aria-label', title.placeholder)
    const savePoint = add('button', 'Save checkpoint', async () => {
      const room = currentRoom()
      if (!room?.online) return (note.textContent = 'Wait for the scene to reconnect.')
      if (!title.value.trim()) return title.focus()
      if (ui.dirty || room.pending.size)
        return (note.textContent = 'Sync your changes and resolve any conflicts first.')
      savePoint.disabled = true
      note.textContent = 'Saving…'
      const result = await room.checkpoint(title.value.trim())
      savePoint.disabled = false
      if (result.error) note.textContent = result.error
      else if (dialog.open && note.isConnected) $('history').onclick()
    })
    savePoint.className = 'primary'
    const note = add('p', 'Loading saved changes…')
    add('button', 'Close', () => dialog.close())
    const list = add('div', '')
    const endpoint = new URL(roomPath(meta.scene) + '?replay=summary', location.href)
    endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(endpoint)
    const rows = []
    let complete = false
    ws.onclose = () => {
      if (!complete) note.textContent = 'Could not load history. Close this window and try again.'
    }
    ws.onmessage = ({ data }) => {
      const { record, ready } = JSON.parse(data)
      if (record) rows.push(record)
      if (!ready) return
      complete = true
      note.textContent = rows.length + ' saved revisions. Newest first.'
      rows.reverse()
      rows.push({ seq: 0 })
      let index = 0
      const more = add('button', 'Show older changes', page)
      function page() {
        for (const r of rows.slice(index, index + 30)) {
          const a = document.createElement('a')
          a.href = '/?scene=' + encodeURIComponent(meta.scene) + '&revision=' + r.seq
          a.target = '_blank'
          a.rel = 'noopener'
          a.textContent = r.seq
            ? '#' +
              r.seq +
              '  ' +
              (r.edit.update ? '' : 'Checkpoint · ') +
              (r.edit.label || 'Object edit')
            : 'Initial scene'
          if (r.seq) {
            const detail = document.createElement('small')
            detail.textContent = r.edit.author + ' · ' + new Date(r.time).toLocaleString()
            a.append(detail)
          }
          list.append(a)
        }
        index += 30
        more.hidden = index >= rows.length
      }
      page()
    }
    if (!dialog.open) dialog.showModal()
  }
  $('agent').onclick = () => {
    dialog.replaceChildren()
    add('h2', 'Connect an AI agent')
    add(
      'p',
      'Choose Streamable HTTP in your MCP client. Enable STUDIO_MCP_TOKEN on the gateway and enter the same bearer token in your client. Keep the token out of this link.',
    )
    const endpoint = location.origin + '/mcp/' + meta.scene
    add('code', endpoint)
    const copy = add('button', 'Copy MCP URL', async () => {
      try {
        await navigator.clipboard.writeText(endpoint)
        copy.textContent = 'Copied!'
      } catch {
        window.prompt('Copy the MCP URL', endpoint)
      }
    })
    copy.className = 'primary'
    add(
      'p',
      'For local stdio, build the agent image with docker compose build agent. On Docker Desktop, use this command in your MCP client.',
    )
    const host = ['localhost', '127.0.0.1'].includes(location.hostname)
      ? location.origin.replace(location.hostname, 'host.docker.internal')
      : location.origin
    add(
      'code',
      'docker run --rm -i -e STUDIO_URL=' +
        host +
        ' 3d-design-collaboration-agent:0.7.0 --scene ' +
        meta.scene +
        ' --name Atlas',
    )
    add(
      'p',
      'Use Sync now first. Ask the agent for a change. Open Review to compare both versions and approve or reject the proposal.',
    )
    add('button', 'Close', () => dialog.close())
    dialog.showModal()
  }
  $('review').onclick = () => {
    dialog.replaceChildren()
    add('h2', 'Review Blender changes')
    add(
      'p',
      'Keep your local work as a new object, or replace it with the shared version. Other changes can still sync.',
    )
    for (const [id, { name, reason, copy, resolvable, signature }] of ui.problems) {
      add('p', name + ' · ' + reason)
      const choose = (mode) => {
        ui.choices.set(id, { mode, signature })
        dialog.close()
        save()
      }
      if (copy) add('button', 'Save as copy', () => choose('copy')).className = 'primary'
      if (resolvable) add('button', 'Use shared version', () => choose('restore'))
    }
    add('button', 'Close', () => dialog.close())
    dialog.showModal()
  }
  window.addEventListener('studio-native-saved', save)
  window.addEventListener('beforeunload', (e) => {
    if (ui.dirty) {
      e.preventDefault()
      e.returnValue = true
    }
  })
  return ui
}

// An undo can bring back a deleted primitive. Keep its group and original
// shape if Blender returned the same triangles. A changed shape is a mesh.
function localObject(delta, prior) {
  if (!delta) return null
  const value = fromBlender(delta, prior?.object || object())
  const deleted = prior?.deleted
  if (deleted) {
    value.group = deleted.group
    if (deleted.kind !== 'mesh' && delta.mesh && !delta.mesh.uvs) {
      const shape = toBlender(prior.id, deleted, prior.version)
      const { indices, vertices } = delta.mesh
      if (
        indices.length === shape.indices.length &&
        vertices.length === shape.vertices.length &&
        indices.every((v, i) => v === shape.indices[i]) &&
        vertices.every((v, i) => Math.abs(v - shape.vertices[i]) < 0.000001)
      ) {
        value.kind = deleted.kind
        delete value.mesh
      }
    }
  }
  return validate(value)
}

// JS remembers which server version each Blender baseline represents. Python
// keeps the unrounded native snapshot for that exact baseline. No dirty object
// is replaced by a pull without a separate, explicit resolution from the user.
export async function attach(fs, meta) {
  let room
  const ui = panel(meta, () => room)
  const path = (name) => '/tmp/studio-link/' + name
  const exists = (name) => fs.analyzePath(path(name)).exists
  const read = (name) => {
    const result = JSON.parse(fs.readFile(path(name), { encoding: 'utf8' }))
    fs.unlink(path(name))
    if (result.failure) throw Error(result.failure)
    return result
  }
  const prefix = crypto.randomUUID()
  const base = new Map(meta.objects.map((entry) => [entry.id, entry]))
  const closed = () => exists('closed')
  try {
    ui.status('Connecting…')
    if (sceneId(meta.scene) !== meta.scene) throw Error('Invalid scene')
    for (let i = 0; !exists('ready'); i++) {
      if (i > 200) throw Error('Blender link did not start')
      await wait(100)
    }
    const { versions } = read('ready')
    if (
      base.size !== Object.keys(versions).length ||
      [...base].some(([id, entry]) => versions[id] !== entry.version)
    )
      throw Error('Project IDs differ from the shared scene')
    const motion = new Motion()
    room = new Room(meta, motion)
    let nativePose,
      lastTag = '',
      lastClock = -1,
      notice = '',
      sentPatch = '',
      restoreKeys = false
    let keysPending = false
    motion.maySwitch = () => !keysPending
    const tools = workspace(motion, {
      id: meta.scene,
      bar: document.getElementById('nx-bar'),
      scene: () => room.scene,
      selected: () => room.selection,
      read: (id, bone) => nativePose?.[id + '|' + bone],
    })
    motion.addEventListener('message', (e) => {
      notice = e.detail
    })
    motion.addEventListener('rejected', () => {
      if (sentPatch) {
        restoreKeys = true
        sentPatch = ''
      }
    })
    motion.addEventListener('update', () => {
      sentPatch = ''
    })
    const force = new Set()
    let receipts = [],
      dirty = new Set(),
      lastSaved = '',
      stamp = '',
      stableSince = 0
    let noticeUntil = 0
    const skipped = new Set()
    let lastTouched = 0
    while (!closed()) {
      const incoming = [],
        sent = new Map()
      if (room.online) {
        const scene = room.scene
        for (const id of new Set([...scene.items.keys(), ...base.keys(), ...force])) {
          const before = base.get(id)
          const current = scene.items.get(id)
          const version = scene.version(id)
          const override = force.has(id)
          if (!override && (dirty.has(id) || skipped.has(id) || before?.version === version))
            continue
          const old = before?.object
          const replaceMesh =
            override ||
            !old ||
            old.kind !== current?.kind ||
            (old.kind === 'mesh' && JSON.stringify(old.mesh) !== JSON.stringify(current?.mesh))
          const data = current ? toBlender(id, current, version, replaceMesh) : null
          if (data) data.rename = override || current.name !== old?.name
          incoming.push({ id, object: data, force: override })
          sent.set(id, { id, version, object: current || null })
        }
      }
      // A click while Blender is computing this response must request a fresh
      // sample. An older snapshot cannot acknowledge a newer user gesture.
      const queuedSave = ui.save
      ui.save = false
      const history = historyKeys.shift()
      const tag = motion.tag
      const clock = motion.clockVersion
      const animation = {
        tag,
        reset: restoreKeys,
        keys: tag !== lastTag || restoreKeys ? motion.keys : undefined,
        frame: motion.frame,
        end: motion.end,
        playing: motion.playing,
        seek: lastClock !== clock,
        branch: motion.branch,
        base: motion.head,
      }
      restoreKeys = false
      const packet = JSON.stringify({ prefix, receipts, incoming, history, animation })
      let state
      do {
        fs.writeFile(path('request'), packet)
        while (!exists('response')) {
          if (closed()) throw Error('Project changed. Reopen from the editor to link.')
          await wait(80)
        }
        state = read('response')
        if (state.paused) {
          ui.status(state.paused, true)
          await wait(700)
        }
      } while (state.paused && !closed())
      if (closed()) break
      receipts = []
      for (const id of sent.keys()) force.delete(id)
      for (const id of state.applied) {
        base.set(id, sent.get(id))
      }
      skipped.clear()
      dirty = new Set(state.changes.map((c) => c.id))
      ui.dirty = !!(dirty.size || state.editing.length || Object.keys(state.errors).length)
      const problems = new Map()
      for (const [id, reason] of Object.entries(state.errors)) {
        skipped.add(id)
        problems.set(id, { name: base.get(id)?.object?.name || 'Blender', reason })
      }
      const requestSave = queuedSave || state.saved
      if (state.animation) {
        const result = state.animation
        lastTag = tag
        lastClock = clock
        nativePose = result.pose
        if (result.notice) notice = result.notice
        if (result.seek && clock === motion.clockVersion && room.online)
          motion.seek(result.seek, !!result.playing, result.end)
        keysPending = !!(result.changes && Object.keys(result.changes).length)
        if (keysPending) {
          const signature = JSON.stringify(result.changes)
          ui.dirty = true
          if (
            (requestSave || ui.live) &&
            room.online &&
            signature !== sentPatch &&
            tag === motion.tag
          ) {
            if (
              motion.send('keys', {
                branch: animation.branch,
                base: animation.base,
                changes: result.changes,
              })
            )
              sentPatch = signature
          }
          state.notice = sentPatch ? 'Saving keyframes…' : 'Keyframes pending · save or sync now'
        }
      }
      if (notice) {
        state.notice = notice
        notice = ''
      }
      if (state.applied.length || receipts.length) tools.refresh()
      if (!room.online || state.editing.length) ui.save ||= requestSave
      if (!room.online) {
        ui.participants(room)
        ui.status('Offline · keep this tab open', true)
        await wait(600)
        continue
      }
      ui.participants(room)
      room.select(state.selected)
      const signature = JSON.stringify(state.changes)
      if (stamp !== signature) {
        stableSince = performance.now()
        stamp = signature
        lastTouched = stableSince
      }
      const sending =
        !historyKeys.length && (requestSave || (ui.live && performance.now() - stableSince > 450))
      if (requestSave && historyKeys.length) ui.save = true
      const jobs = []
      const active =
        state.editing[0] || (dirty.has(state.selected) ? state.selected : state.changes[0]?.id)
      const hold =
        active &&
        (state.editing.length || performance.now() - lastTouched < 6000) &&
        room.scene.version(active) === (base.get(active)?.version || '')
      room.reserve(hold ? active : '')
      for (const { id, delta } of state.changes) {
        const prior = base.get(id)
        const original = prior?.object
        const version = prior?.version || ''
        const name = delta?.name || original?.name || 'Object'
        const signature = JSON.stringify(delta)
        const choice = ui.choices.get(id)
        const mode = choice?.signature === signature ? choice.mode : null
        ui.choices.delete(id)
        if (mode === 'restore') {
          force.add(id)
          continue
        }
        try {
          const value = localObject(delta, prior)
          const busy = room.busy(id)
          const reason =
            room.scene.version(id) !== version
              ? 'A newer version was saved'
              : busy
                ? busy + ' is editing'
                : ''
          if (reason && !mode) {
            problems.set(id, { name, reason, copy: !!value, resolvable: true, signature })
            continue
          }
          if (!sending && !mode) continue
          if (mode === 'copy' && value) {
            const copy = { ...value, name: value.name.slice(0, 26) + ' copy' }
            jobs.push(
              room.commit(crypto.randomUUID(), copy, '').then((result) => {
                if (result.error)
                  problems.set(id, {
                    name,
                    reason: result.error,
                    copy: true,
                    resolvable: true,
                    signature,
                  })
                else force.add(id)
              }),
            )
          } else {
            jobs.push(
              room.commit(id, value, version).then((result) => {
                if (result.error)
                  problems.set(id, {
                    name,
                    reason: result.error,
                    copy: !!value,
                    resolvable: true,
                    signature,
                  })
                else {
                  const deleted = !value && original ? { ...original, mesh: undefined } : null
                  base.set(id, { id, version: result.version, object: value, deleted })
                  receipts.push({ id, version: result.version })
                }
              }),
            )
          }
        } catch (error) {
          problems.set(id, { name, reason: error.message, resolvable: true, signature })
        }
      }
      if (jobs.length) {
        ui.status('Sending ' + jobs.length + ' change(s)…')
        await Promise.all(jobs)
        room.reserve('')
      }
      if (requestSave && !problems.size && !state.editing.length)
        lastSaved = new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      ui.refresh(problems)
      if (history) noticeUntil = 0
      if (state.notice) {
        ui.status(state.notice, true)
        noticeUntil = performance.now() + 2400
      } else if (problems.size) ui.status('Changes need attention', true)
      else if (performance.now() < noticeUntil) {
        // Give the user time to read why a shortcut was unavailable.
      } else if (state.editing.length) ui.status('Finish editing in Object Mode to sync', true)
      else if (force.size || receipts.length || ui.save) ui.status('Updating Blender…')
      else if (dirty.size)
        ui.status(dirty.size + ' pending · ' + (ui.live ? 'syncing…' : 'save or sync now'), true)
      else ui.status('Synced' + (lastSaved ? ' · ' + lastSaved : ''))
      await wait(receipts.length || force.size || historyKeys.length ? 20 : 230)
    }
    ui.stop('Project changed · reopen from the editor to link')
  } catch (error) {
    console.error('Studio link:', error)
    ui.stop('Link stopped · ' + error.message)
  } finally {
    linked = false
    historyKeys.length = 0
    room?.motion?.stop()
    room?.stop()
  }
}

// One timeline per editor tab. A change to the playhead never writes a mesh.
export const fields = ['position', 'rotation', 'scale']
export function indexKeys(keys) {
  const tracks = new Map()
  for (const [address, p] of Object.entries(keys)) {
    const [target, bone, n] = address.split('|')
    const id = target + '|' + bone
    if (!tracks.has(id)) tracks.set(id, [])
    tracks.get(id).push({ frame: Number(n), pose: p })
  }
  for (const keys of tracks.values()) keys.sort((a, b) => a.frame - b.frame)
  return tracks
}
export function sample(keys, frame) {
  if (!keys?.length) return null
  const i = keys.findIndex((k) => k.frame >= frame)
  if (i < 0) return keys.at(-1).pose
  if (!i || keys[i].frame === frame) return keys[i].pose
  const a = keys[i - 1],
    b = keys[i],
    t = (frame - a.frame) / (b.frame - a.frame)
  return Object.fromEntries(
    fields.map((k) => [k, a.pose[k].map((v, j) => v + (b.pose[k][j] - v) * t)]),
  )
}
export class Motion extends EventTarget {
  branch = 'main'
  heads = { main: 0 }
  tracks = { main: {} }
  proposals = new Map()
  history = []
  locks = []
  index = new Map()
  frame = 1
  end = 250
  playing = false
  connected = false
  clockVersion = 0
  generation = 0
  constructor() {
    super()
    this.pulse = setInterval(() => {
      if (!this.connected) return
      const old = this.locks.length
      this.locks = this.locks.filter((l) => l.until > performance.now())
      if (this.locks.length !== old) this.notify('locks')
      const mine = this.locks.find((l) => l.owner === this.session)
      if (mine && mine.until - performance.now() < 7500)
        this.send('lock', { branch: mine.branch, range: mine.range })
    }, 2000)
  }
  get keys() {
    return this.tracks[this.branch] || {}
  }
  get head() {
    return this.heads[this.branch]
  }
  get tag() {
    return this.branch + ':' + this.head + ':' + this.generation
  }
  get(target, bone = '') {
    return sample(this.index.get(target + '|' + bone), this.frame)
  }
  notify(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }))
  }
  error(text) {
    this.notify('message', text)
  }
  bind(ws) {
    this.ws = ws
    this.proposals.clear()
    this.connected = false
    ws.addEventListener('message', (e) => {
      if (this.ws !== ws) return
      const packet = JSON.parse(e.data)
      if (packet.conflict?.id && packet.conflict.id === this.lastProposal)
        this.error(packet.conflict.reason)
      if (packet.suggest) {
        this.proposals.set(packet.suggest.id, packet.suggest)
        this.notify('review')
      }
      if (packet.ready) {
        this.session = packet.ready
        this.connected = true
        this.send('sync')
      }
      if (packet.motion) this.receive(JSON.parse(packet.motion))
    })
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return
      this.connected = false
      this.playing = false
      this.locks = []
      this.notify('offline')
    })
  }
  stop() {
    clearInterval(this.pulse)
    this.playing = false
    this.connected = false
    this.ws = null
  }
  send(op, args = {}) {
    if (!this.connected || this.ws?.readyState !== 1) {
      this.error('Reconnect before editing the timeline.')
      return false
    }
    const motion = JSON.stringify({ op, ...args })
    if (new Blob([motion]).size > 384 * 1024) {
      this.error('Send fewer keys at once.')
      return false
    }
    this.ws.send(JSON.stringify({ motion }))
    return true
  }
  edit(op, args = {}) {
    return this.send(op, { branch: this.branch, base: this.head, ...args })
  }
  choose(branch) {
    if (!Object.hasOwn(this.heads, branch)) return
    if (this.branch !== branch && this.maySwitch && !this.maySwitch()) {
      this.error('Sync pending keyframes before changing branches.')
      return
    }
    if (this.branch !== branch && this.locks.some((l) => l.owner === this.session))
      this.send('release')
    this.branch = branch
    this.index = indexKeys(this.keys)
    this.notify('update')
  }
  seek(frame, playing = false, end = this.end) {
    if (
      !Number.isInteger(frame) ||
      frame < 1 ||
      frame > 10000 ||
      !Number.isInteger(end) ||
      end < 1 ||
      end > 10000
    )
      return this.error('Use frames 1 to 10,000.')
    this.send('clock', { frame, playing, end: Math.max(end, frame) })
  }
  clock(c) {
    cancelAnimationFrame(this.timer)
    this.frame = c.frame
    this.playing = c.playing
    this.end = c.end
    this.clockVersion++
    this.notify('frame')
    const start = performance.now()
    const advance = () => {
      if (!this.playing) return
      const n = ((c.frame - 1 + Math.floor(((performance.now() - start) * 24) / 1000)) % c.end) + 1
      if (n !== this.frame) {
        this.frame = n
        this.notify('frame')
      }
      this.timer = requestAnimationFrame(advance)
    }
    if (c.playing) advance()
  }
  receive(m) {
    if (m.op === 'clock') return this.clock(m)
    if (m.op === 'sync' || m.op === 'locks') {
      this.locks = m.locks.map((l) => ({ ...l, until: performance.now() + l.ttl }))
      this.notify('locks')
    }
    if (m.op === 'sync') {
      this.tracks = m.tracks
      this.heads = m.heads
      this.history = m.history
      this.generation++
      this.choose(Object.hasOwn(this.heads, this.branch) ? this.branch : 'main')
      this.clock(m.clock)
      this.notify('review')
    }
    if (m.op === 'revision') {
      const e = m.entry
      if (!Object.hasOwn(this.heads, e.branch) || this.heads[e.branch] !== e.parent) {
        this.send('sync')
        return
      }
      for (const [key, v] of Object.entries(m.changes)) {
        if (v) this.tracks[e.branch][key] = v
        else delete this.tracks[e.branch][key]
      }
      this.heads[e.branch] = e.rev
      this.history.unshift(e)
      this.choose(this.branch)
    }
    if (m.op === 'history') {
      if (!m.history.length) this.error('You reached the first revision.')
      else {
        this.history.push(...m.history)
        this.notify('versions')
      }
    }
    if (m.op === 'decision') {
      this.proposals.delete(m.id)
      this.notify('review')
      this.notify('message', 'Proposal ' + m.status + '.')
    }
    if (m.op === 'error') {
      this.error(m.message)
      this.notify('rejected')
    }
    if (m.op === 'inspect' || m.op === 'conflicts') this.notify(m.op, m)
  }
}

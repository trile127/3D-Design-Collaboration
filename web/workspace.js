import { dusk } from './dusk.js'
import { fields } from './motion.js'
import { create, toBlender, blendFile } from './geometry.js'
import { validate } from './scene.js'
import * as T from 'three'

function el(tag, text = '', cls = '') {
  const n = document.createElement(tag)
  n.textContent = text
  n.className = cls
  return n
}
function row(...children) {
  const r = el('div', '', 'mw-row')
  r.append(...children)
  return r
}
function button(name, click, primary = false) {
  const b = el('button', name, primary ? 'mw-primary' : '')
  b.type = 'button'
  b.onclick = click
  return b
}
function options(select, items, selected) {
  select.replaceChildren(...items.map(([value, text]) => new Option(text, value)))
  if (items.some(([id]) => id === selected)) select.value = selected
}
function short(o) {
  if (!o) return 'Absent'
  const { mesh, ...data } = o
  if (mesh) data.triangles = mesh.indices.length / 3
  return JSON.stringify(data, null, 1)
}
function previews(before, after) {
  const objects = [before, after].map((o) => (o ? create(o) : null))
  const box = new T.Box3()
  for (const mesh of objects) if (mesh) box.expandByObject(mesh)
  const center = box.getCenter(new T.Vector3())
  const size = Math.max(0.01, box.getSize(new T.Vector3()).length)
  const camera = new T.OrthographicCamera(
    -size * 0.6,
    size * 0.6,
    size * 0.55,
    -size * 0.55,
    0.001,
    size * 10,
  )
  camera.position.copy(center).add(new T.Vector3(size, size * 0.8, size * 1.6))
  camera.lookAt(center)
  const space = new T.Scene()
  space.add(new T.HemisphereLight(0xffffff, 0xc3d2ff, 1.5))
  const sun = new T.DirectionalLight(0xffffff, 2)
  sun.position.set(4, 8, 3)
  space.add(sun)
  const display = row()
  const renderer = new T.WebGLRenderer({ antialias: true })
  renderer.setClearColor(0x191c25)
  renderer.setSize(320, 292)
  for (const [i, mesh] of objects.entries()) {
    const cell = el('div', i ? 'Proposed' : 'Current')
    if (mesh) space.add(mesh)
    renderer.render(space, camera)
    const img = el('img')
    img.alt = i ? 'Proposed object' : 'Current object'
    img.src = renderer.domElement.toDataURL()
    cell.append(img)
    if (mesh) {
      space.remove(mesh)
      mesh.material.dispose()
    }
    display.append(cell)
  }
  renderer.dispose()
  renderer.forceContextLoss()
  return display
}
const markup = `
 <header><strong>Animation & tools</strong><button id="mw-close" aria-label="Close tools">×</button></header>
 <nav></nav>
 <div id="mw-message" role="status"></div>
 <section id="mw-animation">
  <div class="mw-row"><label>Branch<select id="mw-branch"></select></label><label>Frame<input type="number" min="1" max="10000" id="mw-frame"></label><label>End<input type="number" min="1" max="10000" id="mw-end"></label></div>
  <div class="mw-row"><button id="mw-play">Play</button><input type="range" aria-label="Shared playhead" min="1" id="mw-scrub"><small>24 fps</small></div>
  <div class="mw-row"><label>Object<select id="mw-target"></select></label><button id="mw-selected">Use selection</button></div>
  <label>Bone name · leave blank for the object<input id="mw-bone" maxlength="63" placeholder="Arm.L"></label>
  <div id="mw-keys"></div>
  <div id="mw-values"></div>
  <div class="mw-row"><button id="mw-key" class="mw-primary">Set key</button><button id="mw-remove">Delete key</button><button id="mw-pick">Read pose</button></div>
  <small>Object positions use Y up. Rotations use degrees. Bone values use the rig’s local axes.</small>
  <h3>Reserve frames</h3>
  <div class="mw-row"><label>First<input id="mw-first" type="number" min="1" value="1"></label><label>Last<input id="mw-last" type="number" min="1" value="250"></label><button id="mw-lock">Lock range</button></div>
  <div class="mw-row"><button id="mw-all">Lock whole track</button><button id="mw-release">Release</button></div>
  <div id="mw-locks"></div>
 </section>
 <section id="mw-versions" hidden>
  <h3 id="mw-head"></h3>
  <div class="mw-row"><input id="mw-new" placeholder="walk-cycle" aria-label="New branch" maxlength="40"><button id="mw-fork">Create branch</button></div>
  <div class="mw-row"><select id="mw-source" aria-label="Source branch"></select><button id="mw-merge">Merge into current</button></div>
  <div id="mw-conflict"></div>
  <div class="mw-row"><input id="mw-label" placeholder="First take" aria-label="Revision name" maxlength="32"><button id="mw-mark">Name revision</button></div>
  <div id="mw-inspection"></div>
  <div id="mw-log"></div><button id="mw-older">Older revisions</button>
 </section>
 <section id="mw-review" hidden></section>
 <section id="mw-python" hidden>
  <h3>Python 3.12 · WebAssembly</h3>
  <p>Use <code>scene["objects"]</code> or <code>scene["keys"]</code>. Each run starts fresh. Print a result or a JSON object with an existing ID and changed properties to request a review.</p>
  <textarea id="mw-code" rows="9" aria-label="Python script" spellcheck="false"></textarea>
  <div class="mw-row"><button id="mw-run" class="mw-primary">Run Python</button><button id="mw-propose" hidden>Send for review</button></div>
  <pre id="mw-output"></pre>
 </section>
 <section id="mw-render" hidden>
  <h3>Render a PNG sequence</h3>
  <p>Use the current branch and saved, visible meshes. Workers render object transforms at 640 × 360. Bone poses need a local rig. Download frames within 24 hours.</p>
  <div class="mw-row"><label>First<input id="mw-from" type="number" value="1" min="1"></label><label>Last<input id="mw-to" type="number" value="5" min="1"></label></div>
  <div class="mw-row"><button class="mw-primary" id="mw-submit">Render frames</button><button id="mw-blend">Save animated .blend</button></div>
  <div id="mw-jobs"></div>
 </section>`
const styles = `
#mw-open{font:600 13px system-ui;color:#ebe6ff;background:#363247;border:1px solid #797194;border-radius:6px;padding:6px 10px;cursor:pointer}
#viewport #mw-open{position:absolute;bottom:14px;left:14px}
#viewport #mw-dusk{position:absolute;top:16px;left:125px;font:600 12px system-ui;padding:5px 11px;border:1px solid #9b91dd;background:#2a2848;color:#f5eaff;border-radius:6px;cursor:pointer}
#viewport #mw-dusk:hover{background:#474170}
#viewport #mw-open[hidden]~#mw-dusk,#mw-dusk[hidden]{display:none!important}
#viewport #mw-beacon{position:absolute;bottom:54px;left:14px}
#mw-beacon,#nx-bar #mw-beacon{font:600 13px system-ui;color:#ffda87;background:#362d23;border:1px solid #a17c44;border-radius:6px;padding:6px 10px;cursor:pointer}
#mw-open[hidden]+#mw-beacon,#mw-beacon[hidden]{display:none!important}
#mw-open[data-review=yes]{color:#ffdf93;border-color:#c3964e}
#mw{position:fixed;top:64px;right:16px;max-height:calc(100dvh - 132px);width:min(395px,calc(100vw - 32px));background:#20212b;color:#eeedf6;z-index:2147483600;border:1px solid #525364;border-radius:12px;box-shadow:0 18px 64px #08081080;overflow:auto;padding:16px;font:13px/1.5 system-ui;user-select:text;overscroll-behavior:contain;color-scheme:dark;text-align:left}
#mw,#mw *{box-sizing:border-box}
#mw[hidden],#mw [hidden]{display:none!important}
#mw header,#mw nav,#mw .mw-row{display:flex;gap:6px;align-items:center;margin:8px 0}
#mw header{justify-content:space-between;font-size:16px;margin-top:0}
#mw nav{gap:2px;border-bottom:1px solid #454655;padding-bottom:8px;flex-wrap:wrap}
#mw nav button{background:none;border:none;padding:6px;font-size:12px;color:#c7c7dc}
#mw nav button[aria-selected=true]{color:white;background:#504675}
#mw input,#mw select,#mw textarea,#mw button{font:inherit;line-height:1.3;padding:7px 6px;height:auto;min-height:0;background:#161721;border:1px solid #484957;border-radius:6px;color:white;display:block;width:100%;min-width:0;user-select:auto}
#mw input[type=range]{accent-color:#a68cff;padding:0}
#mw button{background:#343642;width:auto;cursor:pointer;flex-shrink:0}
#mw button:hover{border-color:#b5a2ff;background:#49475e}
#mw button:disabled{opacity:.48;cursor:default}
#mw button.mw-primary{background:#7054d8;border-color:#9b83fd}
#mw label,#mw .mw-row>div{display:block;flex:1;min-width:0;color:#c1c1d4}
#mw label:has(select){flex:2}
#mw label>*{margin-top:3px}
#mw h3{font-size:14px;margin:16px 0 8px}
#mw #mw-keys,#mw #mw-links{display:flex;gap:4px;flex-wrap:wrap;margin:12px 0}
#mw a{color:#c2b2ff}
#mw img{display:block;width:100%;border-radius:6px}
#mw pre,#mw textarea{font:12px/1.5 monospace;white-space:pre-wrap;overflow-wrap:anywhere;background:#171822;padding:10px;max-height:225px;overflow:auto}
#mw small{color:#bdbed0;font-size:12px;white-space:normal}
#mw .mw-row>small{flex-shrink:0}
#mw p{margin:8px 0;overflow-wrap:anywhere}
#mw #mw-message{color:#ffd59d;position:sticky;top:0;background:#20212b;overflow-wrap:anywhere}
#mw-values span{min-width:66px;color:#c1c1d4}
#mw-log>div{border-top:1px solid #404150;padding:8px 0}
#mw section{position:static}
`

export function workspace(m, host) {
  const style = el('style', styles)
  document.head.append(style)
  const root = el('aside')
  root.id = 'mw'
  root.hidden = true
  root.innerHTML = markup
  document.body.append(root)
  const find = (id) => root.querySelector('#mw-' + id)
  const open = button('Animation & tools', () => {
    root.hidden = !root.hidden
    if (!root.hidden) show(m.proposals.size ? 'review' : tab)
  })
  open.id = 'mw-open'
  host.bar.append(open)
  let refreshBeacon, refreshDusk
  if (host.id === 'beacon-point') {
    const lantern = () => host.scene()?.items.get('lamp')
    const toggle = button('▶ Play beacon', () => {
      if (m.index.has('lamp|')) return m.seek(m.frame, !m.playing)
      const lamp = lantern()
      if (lamp?.kind !== 'beam' || m.branch !== 'main' || m.head !== 0) return
      const changes = {}
      for (const frame of [1, 63, 126, 188, 250]) {
        const rotation = [...lamp.rotation]
        // The next step after frame 250 is frame 1. Avoid a pause at the seam.
        rotation[1] += ((frame - 1) * 360) / 250
        changes['lamp||' + frame] = { position: lamp.position, rotation, scale: lamp.scale }
      }
      m.edit('keys', { changes })
    })
    toggle.id = 'mw-beacon'
    toggle.hidden = true
    const preview = button('Dusk preview', () => {
      if (document.getElementById('dusk')) return
      try {
        refreshDusk = dusk(host, m)
        document.getElementById('dusk').addEventListener('close', () => {
          refreshDusk = null
        })
      } catch (error) {
        m.error(error.message)
      }
    })
    preview.id = 'mw-dusk'
    host.bar.append(toggle, preview)
    const refresh = () => {
      const animated = m.index.has('lamp|')
      const fresh = m.branch === 'main' && m.head === 0 && m.generation > 0
      toggle.hidden = lantern()?.kind !== 'beam' || (!animated && !fresh)
      preview.hidden = !animated || toggle.hidden
      toggle.disabled = !m.connected
      const caption = !animated
        ? 'Add beacon animation'
        : m.playing
          ? 'Ⅱ Pause beacon'
          : '▶ Play beacon'
      if (toggle.textContent !== caption) toggle.textContent = caption
    }
    refreshBeacon = refresh
    m.addEventListener('offline', refresh)
    m.addEventListener('frame', refresh)
    m.addEventListener('update', refresh)
    refresh()
  }
  find('close').onclick = () => (root.hidden = true)
  for (const name of ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'wheel'])
    root.addEventListener(name, (e) => e.stopPropagation())
  const tell = (text) => (find('message').textContent = text)
  const target = () => find('target').value
  const bone = () => find('bone').value.trim()
  const address = () => [target(), bone(), m.frame].join('|')
  const send = (op, args) => m.edit(op, args)
  const number = (id) => Number(find(id).value)
  let tab = 'animation'
  const tabs = {
    animation: 'Animate',
    versions: 'Versions',
    review: 'Review',
    python: 'Python',
    render: 'Render',
  }
  const nav = {}
  for (const [id, title] of Object.entries(tabs)) {
    nav[id] = button(title, () => show(id))
    root.querySelector('nav').append(nav[id])
  }
  function show(id) {
    tab = id
    for (const key of Object.keys(tabs)) {
      find(key).hidden = key !== id
      nav[key].setAttribute('aria-selected', key === id)
    }
    tell(m.connected ? '' : 'Waiting for the room…')
    if (id === 'animation') refresh()
    if (id === 'versions') versions()
    if (id === 'review') review()
    if (id === 'render') jobs()
  }
  const inputs = {}
  for (const f of fields) {
    const group = el('span', f[0].toUpperCase() + f.slice(1))
    inputs[f] = ['X', 'Y', 'Z'].map((axis) => {
      const input = el('input')
      input.type = 'number'
      input.step = 'any'
      input.required = true
      input.setAttribute('aria-label', f + ' ' + axis)
      return input
    })
    find('values').append(row(group, ...inputs[f]))
  }
  const neutral = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
  function fill(p) {
    for (const f of fields) inputs[f].forEach((input, i) => (input.value = +p[f][i].toFixed(6)))
  }
  let draft = null
  function load() {
    const selected = host.scene()?.items.get(target())
    if (draft && draft.address === address() && draft.branch === m.branch) {
      if (JSON.stringify(m.keys[address()]) !== draft.value)
        tell('This key changed. Reload it before editing again.')
      return
    }
    draft = null
    fill(m.get(target(), bone()) || (!bone() && selected) || neutral)
    find('remove').disabled = !Object.hasOwn(m.keys, address())
  }
  function frame() {
    find('scrub').max = m.end
    find('scrub').value = m.frame
    if (document.activeElement !== find('frame')) find('frame').value = m.frame
    if (document.activeElement !== find('end')) find('end').value = m.end
    find('play').textContent = m.playing ? 'Pause' : 'Play'
    if (!m.playing) load()
  }
  function list() {
    const frames = m.index.get(target() + '|' + bone()) || []
    find('keys').replaceChildren(
      ...frames.map((k) => button('◆ ' + k.frame, () => m.seek(k.frame), k.frame === m.frame)),
    )
    if (!frames.length) find('keys').append(el('small', 'No keys on this track yet.'))
    load()
  }
  function populate(use = false) {
    const items = host.scene()?.items || new Map()
    const prior = use ? host.selected() : target() || host.selected()
    options(
      find('target'),
      [...items].map(([id, o]) => [id, o.name]),
      prior,
    )
  }
  function refresh() {
    populate()
    options(
      find('branch'),
      Object.keys(m.heads).map((s) => [s, s]),
      m.branch,
    )
    frame()
    list()
    locks()
  }
  function locks() {
    find('locks').replaceChildren(
      ...m.locks.map((l) => {
        const r = l.range
        return el(
          'p',
          (l.owner === m.session ? 'You' : l.name) +
            ' · ' +
            l.branch +
            ' · ' +
            (host.scene()?.items.get(r.target)?.name || r.target) +
            ' · ' +
            (r.bone || 'Object') +
            ' · ' +
            r.start +
            '–' +
            r.end,
        )
      }),
    )
  }
  find('selected').onclick = () => {
    populate(true)
    list()
  }
  find('branch').onchange = (e) => {
    m.choose(e.target.value)
    e.target.value = m.branch
  }
  find('play').onclick = () => m.seek(m.frame, !m.playing)
  find('frame').onchange = () => m.seek(number('frame'))
  find('end').onchange = () => m.seek(Math.min(m.frame, number('end')), false, number('end'))
  find('scrub').oninput = () => m.seek(number('scrub'))
  find('target').onchange = list
  find('bone').onchange = list
  const begin = () => {
    draft ||= {
      address: address(),
      branch: m.branch,
      base: m.head,
      value: JSON.stringify(m.keys[address()]),
    }
  }
  find('values').oninput = begin
  find('values').append(
    button('Reload pose', () => {
      draft = null
      load()
      tell('')
    }),
  )
  find('key').onclick = () => {
    if (!target() || m.playing) return tell('Pause and choose an object first.')
    const value = {}
    for (const f of fields) {
      if (inputs[f].some((i) => !i.reportValidity())) return
      value[f] = inputs[f].map((i) => i.valueAsNumber)
    }
    if (draft && (draft.address !== address() || draft.branch !== m.branch))
      return tell('Reload the pose for this frame.')
    send('keys', { base: draft?.base ?? m.head, changes: { [address()]: value } })
    draft = null
  }
  find('remove').onclick = () => send('keys', { changes: { [address()]: null } })
  find('pick').onclick = () => {
    const obj = host.read?.(target(), bone()) || (!bone() && host.scene()?.items.get(target()))
    if (obj) {
      begin()
      fill(obj)
    } else tell('Select the matching bone in Blender first.')
  }
  const lock = (start, end) =>
    send('lock', { range: { target: target(), bone: bone(), start, end } })
  find('lock').onclick = () => lock(number('first'), number('last'))
  find('all').onclick = () => lock(1, 10000)
  find('release').onclick = () => m.send('release')
  function versions() {
    find('head').textContent = m.branch + ' · revision ' + m.head
    options(
      find('source'),
      Object.keys(m.heads)
        .filter((s) => s !== m.branch)
        .map((s) => [s, s]),
      find('source').value,
    )
    find('merge').disabled = !find('source').value
    const log = find('log')
    log.replaceChildren()
    for (const entry of m.history) {
      const card = el('div')
      card.append(
        el('strong', '#' + entry.rev + ' · ' + entry.branch + ' · ' + entry.label),
        el('p', entry.author + ' · ' + new Date(entry.time).toLocaleString()),
        button('Inspect revision', () => m.send('inspect', { revision: entry.rev })),
      )
      log.append(card)
    }
    find('older').hidden = !m.history.length || m.history.at(-1).rev === 1
  }
  find('older').onclick = () => m.send('history', { revision: m.history.at(-1).rev })
  find('fork').onclick = () => {
    const name = find('new').value.trim()
    if (!/^[a-z0-9-]{1,40}$/.test(name))
      return tell('Use 1–40 lowercase letters, numbers or hyphens.')
    send('fork', { source: name })
  }
  find('mark').onclick = () => send('mark', { label: find('label').value })
  find('merge').onclick = () => {
    const source = find('source').value
    send('merge', { source, revision: m.heads[source] })
  }
  m.addEventListener('conflicts', ({ detail: c }) => {
    const box = find('conflict')
    const resolve = (method) => {
      m.send('merge', {
        branch: c.branch,
        source: c.source,
        base: c.base,
        revision: c.revision,
        resolve: method,
      })
      box.replaceChildren()
    }
    box.replaceChildren(
      el('p', 'Both branches edited these keys. Choose which values to keep for all conflicts.'),
      el(
        'pre',
        c.keys
          .map(
            (k) =>
              k +
              '\nCurrent ' +
              JSON.stringify(m.keys[k] || null) +
              '\nIncoming ' +
              JSON.stringify(m.tracks[c.source][k] || null),
          )
          .join('\n'),
      ),
      row(
        button('Keep current', () => resolve('ours')),
        button('Take incoming', () => resolve('theirs')),
        button('Cancel', () => box.replaceChildren()),
      ),
    )
  })
  m.addEventListener('inspect', ({ detail: d }) => {
    const box = find('inspection')
    const base = m.head,
      branch = m.branch
    box.replaceChildren(
      el('h3', 'Revision ' + d.revision + ' · ' + Object.keys(d.keys).length + ' keys'),
      el('pre', JSON.stringify(d.keys, null, 2)),
      row(
        button('Restore on ' + branch, () => {
          m.send('restore', { branch, base, revision: d.revision })
          box.replaceChildren()
        }),
        button('Cancel', () => box.replaceChildren()),
      ),
    )
    root.scrollTop = 0
  })
  function review() {
    const area = find('review')
    const selected = area.querySelector('select')?.value
    area.replaceChildren()
    if (!m.proposals.size) {
      area.append(el('p', 'No proposals are waiting for review.'))
      return
    }
    const select = el('select')
    select.setAttribute('aria-label', 'Pending proposal')
    options(
      select,
      [...m.proposals].map(([id, e]) => [id, e.author + ' · ' + e.label]),
      selected,
    )
    const panel = el('div')
    area.append(select, panel)
    select.onchange = () => {
      const id = select.value
      const { target, base, object } = JSON.parse(m.proposals.get(id).update)
      const scene = host.scene(),
        before = scene?.items.get(target)
      const changed = base !== scene?.version(target)
      panel.replaceChildren(
        el(
          'p',
          changed
            ? 'The object changed. Reject this proposal and ask for an update.'
            : 'Compare both versions before saving.',
        ),
      )
      try {
        if (before || object) panel.append(previews(before, object))
      } catch {
        panel.append(el('p', '3D preview unavailable. Check the values below.'))
      }
      const approve = button('Approve change', () => m.send('approve', { id }), true)
      approve.disabled = changed
      panel.append(
        row(
          approve,
          button('Reject', () => m.send('reject', { id })),
        ),
        el('pre', 'Current\n' + short(before) + '\nProposed\n' + short(object)),
      )
    }
    select.onchange()
  }
  const post = async (path, body) => {
    const r = await fetch(
      '/api/' + path,
      body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {},
    )
    const data = await r.json().catch(() => ({}))
    if (!r.ok)
      throw Error(data.error || 'Worker unavailable. Check the deployment and request size.')
    return data
  }
  find('code').value =
    'import json\nobjects = scene["objects"]\nif objects:\n    key = next(iter(objects))\n    print(json.dumps({"id": key, "color": "#bd83ff"}))'
  find('run').onclick = async () => {
    const output = find('output'),
      offer = find('propose')
    offer.hidden = true
    output.textContent = 'Running…'
    find('run').disabled = true
    try {
      const scene = host.scene(),
        versions = new Map(scene.versions)
      const objects = Object.fromEntries(scene.items)
      const data = await post('python', {
        code: find('code').value,
        scene: { objects, keys: m.keys, frame: m.frame },
      })
      output.textContent = data.output || 'Finished without output.'
      try {
        const { id, ...patch } = JSON.parse(data.output)
        if (!Object.hasOwn(objects, id)) return
        const obj = validate({ ...objects[id], ...patch })
        const edit = scene.edit(id, obj, 'Python', 'Script · ' + obj.name, versions.get(id) || '')
        if (new Blob([edit.update]).size > 384 * 1024) return
        offer.hidden = false
        offer.onclick = () => {
          if (m.connected) {
            m.lastProposal = edit.id
            m.ws.send(JSON.stringify({ suggest: edit }))
            offer.hidden = true
            tell('Check the Review tab.')
          }
        }
      } catch {}
    } catch (e) {
      output.textContent = e.message
    } finally {
      find('run').disabled = false
    }
  }
  const storage = 'studio-jobs-' + host.id
  let timer
  async function jobs() {
    clearTimeout(timer)
    const box = find('jobs')
    if (root.hidden || tab !== 'render') return
    const ids = JSON.parse(localStorage.getItem(storage) || '[]')
    const nodes = []
    let pending = false
    for (const id of ids) {
      const group = el('div')
      try {
        const { frames } = await post('render/' + id)
        const done = frames.filter((f) => f.status === 'done'),
          failed = frames.filter((f) => f.status === 'failed')
        group.append(
          el(
            'p',
            'Job ' +
              id.slice(0, 8) +
              ' · ' +
              done.length +
              '/' +
              frames.length +
              ' ready' +
              (failed.length ? ' · ' + failed.length + ' failed' : ''),
          ),
        )
        if (done.length + failed.length < frames.length) pending = true
        const links = el('div')
        links.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap'
        for (const f of done) {
          const a = el('a', 'Frame ' + f.frame)
          a.href = '/api/render/' + id + '/' + f.frame
          a.download = host.id + '-' + f.frame + '.png'
          links.append(a)
        }
        if (done.length) {
          const img = el('img')
          img.alt = 'Last completed frame'
          img.src = links.lastChild.href
          group.append(img)
        }
        group.append(links)
      } catch (e) {
        group.append(el('p', e.message))
      }
      nodes.push(group)
    }
    box.replaceChildren(...nodes)
    if (pending) timer = setTimeout(jobs, 1700)
  }
  function snapshot() {
    const scene = host.scene()
    const objects = [...scene.items]
      .filter(([, o]) => !o.hidden)
      .map(([id, o]) => toBlender(id, o, scene.version(id)))
    if (!objects.length) throw Error('Save a visible mesh first.')
    return { format: 'studio-animation-1', objects, keys: m.keys }
  }
  find('submit').onclick = async () => {
    find('submit').disabled = true
    try {
      const { id } = await post('render', {
        ...snapshot(),
        start: number('from'),
        end: number('to'),
      })
      localStorage.setItem(
        storage,
        JSON.stringify([id, ...JSON.parse(localStorage.getItem(storage) || '[]')].slice(0, 10)),
      )
      jobs()
    } catch (e) {
      tell(e.message)
    } finally {
      find('submit').disabled = false
    }
  }
  find('blend').onclick = async () => {
    try {
      const url = URL.createObjectURL(await blendFile(snapshot()))
      const a = el('a')
      a.href = url
      a.download = host.id + '-' + m.branch + '.blend'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } catch (e) {
      tell(e.message)
    }
  }
  m.addEventListener('review', () => {
    const n = m.proposals.size
    nav.review.textContent = n ? 'Review (' + n + ')' : 'Review'
    open.textContent = n ? 'Review (' + n + ') · Animation' : 'Animation & tools'
    open.dataset.review = n ? 'yes' : 'no'
    if (!root.hidden && tab === 'review') review()
  })
  m.addEventListener('offline', () => tell('Waiting for the room…'))
  m.addEventListener('message', (e) => tell(e.detail))
  m.addEventListener('versions', versions)
  m.addEventListener('locks', locks)
  m.addEventListener('frame', () => {
    if (!root.hidden && tab === 'animation') {
      frame()
      if (!m.playing) list()
    }
  })
  m.addEventListener('update', () => {
    if (root.hidden) return
    tell('Saved · ' + m.branch + ' · revision ' + m.head)
    if (tab === 'animation') refresh()
    if (tab === 'versions') versions()
  })
  return {
    root,
    open,
    refreshBeacon,
    refresh: () => {
      refreshBeacon?.()
      refreshDusk?.()
      if (!root.hidden && tab === 'animation') populate()
    },
  }
}

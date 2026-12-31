import './style.css'
import { workspace } from './workspace.js'
import { kinds, object, validate } from './scene.js'
import * as s from './sync.js'
import { mount, exportScene } from './viewport.js'
const $ = (id) => document.getElementById(id),
  dialog = document.querySelector('dialog'),
  form = document.querySelector('form')
const title = (id) =>
  id
    .split('-')
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(' ')
const names = [
  'Cube',
  'Sphere',
  'Cylinder',
  'Cone',
  'Torus',
  'Plane',
  'Rock',
  'Tapered tower',
  'Pine',
  'Gable roof',
  'Disc',
  'Lantern',
]
const state = {
  title: title(s.id),
  selected: s.id === 'beacon-point' ? 'band' : '',
  tool: 'translate',
  snap: false,
  grid: true,
  wire: false,
  temporary: null,
}
const recent = [
  ...new Set([s.id, 'beacon-point', ...JSON.parse(localStorage.getItem('nexus3-recent') || '[]')]),
].slice(0, 7)
localStorage.setItem('nexus3-recent', JSON.stringify(recent))
document.title = state.title + ' · 3D-Design-Collaboration'
let tools,
  wasm,
  view,
  scheduled = false,
  timeout,
  timer,
  editLock = false
const el = (tag, text = '') => {
  const e = document.createElement(tag)
  e.textContent = text
  return e
}
const p = (text) => el('p', text)
function btn(text, fn, primary = false) {
  const b = el('button', text)
  b.type = 'button'
  b.onclick = () => {
    try {
      fn()
    } catch (err) {
      s.toast(err.message)
    }
  }
  if (primary) b.className = 'primary'
  return b
}
function show(name, ...children) {
  dialog.querySelector('h2').textContent = name
  form.replaceChildren(...children)
  form.onsubmit = (e) => e.preventDefault()
  if (!dialog.open) dialog.showModal()
}
function close() {
  dialog.close()
  if (editLock) {
    s.release()
    editLock = false
  }
}
$('close').onclick = close
dialog.oncancel = () => {
  if (editLock) {
    s.release()
    editLock = false
  }
}
function promptFor(name, value, action, type = 'text', max = 32) {
  const input = el('input')
  input.type = type
  input.value = value
  input.required = true
  input.maxLength = max
  if (type === 'number') {
    input.step = 'any'
    input.min = -10000
    input.max = 10000
  }
  const save = el('button', 'Apply')
  save.className = 'primary'
  save.type = 'submit'
  const error = p('')
  show(name, input, error, save)
  form.onsubmit = (e) => {
    e.preventDefault()
    try {
      if (!input.value.trim()) throw Error('Enter a value')
      action(type === 'number' ? Number(input.value) : input.value.trim())
      close()
    } catch (e) {
      error.textContent = e.message
    }
  }
  input.focus()
  if (type === 'text') input.select()
}
window.addEventListener('studio:toast', (e) => {
  $('toast').textContent = e.detail
  $('toast').hidden = false
  clearTimeout(timeout)
  timeout = setTimeout(() => ($('toast').hidden = true), 3800)
})
function refresh() {
  if (scheduled) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    wasm?.refresh()
  })
}
let requestedRevision = new URLSearchParams(location.search).get('revision')
function changed() {
  if (view && requestedRevision !== null && s.status() === 'Synced') {
    const n = Number(requestedRevision)
    requestedRevision = null
    if (Number.isInteger(n) && n >= 0 && n <= s.log.length) {
      history()
      seek(n)
    } else s.toast('This revision is unavailable.')
  }
  if (s.review !== null) {
    range.max = s.log.length
    if ($('saved-revisions').length !== s.log.length + 1) listRevisions()
    $('bookmark').disabled = s.review !== s.log.length || s.status() !== 'Synced'
  }
  if (!s.scene.items.has(state.selected)) state.selected = ''
  $('drafts').hidden = s.conflicts.size === 0
  $('drafts').textContent = 'Conflicts (' + s.conflicts.size + ')'
  view?.update()
  if (tools) {
    tools.open.hidden = s.review !== null
    tools.refreshBeacon?.()
  }
  refresh()
}
window.addEventListener('studio:change', changed)
window.addEventListener('studio:presence', changed)
window.addEventListener('studio:cancel', () => {
  state.temporary = null
  if (editLock) close()
  changed()
})
window.addEventListener('blur', () => s.presence({ visible: false }))
function select(id) {
  state.selected = id
  state.temporary = null
  s.presence({ selection: id, preview: '' })
  changed()
}
function model() {
  const items = [...s.scene.items].map(([id, o]) => ({
    id,
    ...o,
    mesh: undefined,
    ...(state.selected === id ? state.temporary : null),
  }))
  const log = s.log
    .slice(-4)
    .reverse()
    .map((r) => r.edit.author + ' · ' + (r.edit.label || 'Edited scene'))
  if (!log.length) log.push('Scene ready', 'Waiting for collaborators')
  return {
    ...state,
    items,
    peers: [s.user, ...s.peers.values()].map(({ name, role, color, selection }) => ({
      name,
      color,
      role: role || 'human',
      selection: selection || '',
    })),
    log,
    status: s.status(),
    undo: s.canUndo(),
    redo: s.canRedo(),
    revision: s.review ?? s.log.length,
    review: s.review !== null,
  }
}
window.studioState = () => JSON.stringify(model())
window.studioViewport = (x, y, w, h) => {
  const style = $('viewport').style
  for (const [k, v] of Object.entries({ left: x, top: y, width: w, height: h }))
    if (style[k] !== v + 'px') style[k] = v + 'px'
}
function scenes() {
  show(
    'Scenes',
    btn(
      '+ New empty scene',
      () =>
        promptFor('New empty scene', '', (name) => {
          const slug = name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
          location.search = '?scene=' + (slug || 'scene') + '-' + crypto.randomUUID().slice(0, 5)
        }),
      true,
    ),
    p('Recent on this device'),
    ...recent.map((id) => btn(title(id), () => (location.search = '?scene=' + id))),
    btn('Import scene JSON', () => $('file').click()),
    btn('Your display name', () => command('profile')),
  )
}
function agent() {
  const input = el('input')
  input.readOnly = true
  input.value =
    'docker run --rm -i -e STUDIO_URL=' +
    location.origin.replace(/localhost|127\.0\.0\.1/, 'host.docker.internal') +
    ' 3d-design-collaboration-agent:0.7.0 --scene ' +
    s.id +
    ' --name StudioBot'
  show(
    'Connect an AI agent',
    p(
      'Build the agent with docker compose build agent. Each proposed object change waits for approval under Review.',
    ),
    input,
    btn(
      'Copy Docker command',
      () =>
        navigator.clipboard.writeText(input.value).then(() => {
          close()
          s.toast('Command copied')
        }),
      true,
    ),
    p(
      'Use this command in a local MCP client with stdio transport. See docs/agents.md for the JSON config.',
    ),
    p(
      'For Streamable HTTP, enable STUDIO_MCP_TOKEN on the gateway. Configure your bearer token privately in your client.',
    ),
    btn('Copy MCP URL', () =>
      navigator.clipboard
        .writeText(location.origin + '/mcp/' + s.id)
        .then(() => s.toast('MCP URL copied')),
    ),
    p('Connected agents'),
    ...[...s.peers.values()].filter((x) => x.role === 'agent').map((x) => el('strong', x.name)),
  )
}
function share() {
  const input = el('input')
  input.value = location.href
  input.readOnly = true
  show(
    'Share scene',
    p('Anyone who can reach this address can edit. Localhost works only on this computer.'),
    input,
    btn(
      'Copy scene link',
      () =>
        navigator.clipboard
          .writeText(input.value)
          .then(() => {
            close()
            s.toast('Link copied')
          })
          .catch(() => input.select()),
      true,
    ),
    btn('Connect an AI agent', agent),
    p('Here now'),
    ...[s.user, ...s.peers.values()].map((peer) =>
      el(
        'strong',
        peer.name + (peer === s.user ? ' · You' : peer.role === 'agent' ? ' · Agent' : ''),
      ),
    ),
  )
}
function create(o) {
  const id = crypto.randomUUID()
  s.save(id, o, 'Added ' + o.name)
  select(id)
}
async function browserBlender() {
  if (s.review !== null || s.status() !== 'Synced') {
    show(
      'Open in Blender',
      p(
        'Return to live mode and wait for Synced to link Blender. You can also export a separate copy.',
      ),
      btn('Export a copy', exportMenu),
    )
    return
  }
  const credit = el('a', 'Blender Web by PuterLabs ↗')
  credit.href = 'https://developer.puter.com/labs/blender-web/'
  credit.rel = 'noopener noreferrer'
  credit.target = '_blank'
  credit.className = 'blender-credit'
  const status = p('Preparing a linked Blender project…')
  show(
    'Open in Blender',
    p(
      'Once Blender opens, look for the purple Sync now button at the bottom, beside Live sync. You can also press Ctrl+S to publish your edits.',
    ),
    credit,
    status,
  )
  try {
    if (!(await fetch('/native/index.html', { method: 'HEAD' })).ok)
      throw Error('This deployment omits browser Blender. Export a .blend file instead.')
    if (s.review !== null || s.status() !== 'Synced') throw Error('Wait for Synced and try again.')
    const link = JSON.stringify({
      scene: s.id,
      name: s.user.name,
      objects: [...s.scene.items].map(([id, object]) => ({
        id,
        object,
        version: s.scene.version(id),
      })),
    })
    const bytes = await exportScene('link')
    const ticket = crypto.randomUUID()
    const cache = await caches.open('nexus-snapshots')
    for (const key of await cache.keys()) {
      const old = await cache.match(key)
      if (+old.headers.get('created') < Date.now() - 3600000) await cache.delete(key)
    }
    await cache.put(
      '/handoff/' + ticket + '-link',
      new Response(link, { headers: { created: String(Date.now()) } }),
    )
    await cache.put(
      '/handoff/' + ticket,
      new Response(bytes, { headers: { created: String(Date.now()) } }),
    )
    if (!status.isConnected) return
    status.textContent =
      'Project ready. Choose Launch Blender in the new tab. Hardware WebGPU is required.'
    form.append(
      btn(
        'Open Blender tab',
        () => {
          window.open('/native/#' + ticket, '_blank', 'noopener,noreferrer')
          close()
        },
        true,
      ),
    )
  } catch (e) {
    status.textContent = e.message
  }
  if (status.isConnected) form.append(btn('Other export formats', exportMenu))
}
function exportMenu() {
  show(
    'Export scene',
    p('3D files contain visible meshes. Scene JSON also keeps hidden objects.'),
    btn('Open in browser Blender', browserBlender),
    ...[
      ['blend', 'Blender project  ·  .blend'],
      ['glb', 'glTF binary  ·  .glb'],
      ['obj', 'Wavefront mesh  ·  .obj'],
      ['json', 'Scene data  ·  .json'],
    ].map(([key, label]) =>
      btn(
        label,
        async () => {
          close()
          s.toast('Preparing ' + key.toUpperCase() + '…')
          try {
            const blob = await exportScene(key)
            const a = el('a')
            a.href = URL.createObjectURL(blob)
            a.download = s.id + '.' + key
            a.click()
            setTimeout(() => URL.revokeObjectURL(a.href), 30000)
            s.toast('Exported ' + a.download)
          } catch (err) {
            s.toast(err.message)
          }
        },
        key === 'blend',
      ),
    ),
  )
}
$('file').onchange = async (e) => {
  try {
    if (s.review !== null) throw Error('Return to live mode first')
    const f = e.target.files[0]
    if (!f) return
    if (f.size > 1024 * 1024) throw Error('File exceeds 1 MB')
    const input = JSON.parse(await f.text())
    if (input.format !== 'nexus3d-1' || !Array.isArray(input.objects) || input.objects.length > 256)
      throw Error('Choose a scene JSON with up to 256 objects')
    const items = input.objects.map(validate)
    show(
      'Import objects',
      p('Add ' + items.length + ' objects to this scene?'),
      btn(
        'Add objects',
        () => {
          close()
          for (const o of items) create(o)
          view.home()
        },
        true,
      ),
    )
  } catch (err) {
    s.toast(err.message)
  } finally {
    e.target.value = ''
  }
}
function draftMenu() {
  show(
    'Unsaved conflicts',
    p('The shared object kept the accepted version. Recover your draft as a separate object.'),
    ...[...s.conflicts.values()].reverse().flatMap((d) => {
      const { object } = JSON.parse(d.update)
      const list = [p(d.label + ' · ' + d.reason)]
      if (object)
        list.push(
          btn(
            'Save ' + object.name + ' as copy',
            () => {
              create({ ...object, name: object.name.slice(0, 25) + ' copy' })
              s.dismiss(d.id)
              close()
            },
            true,
          ),
        )
      list.push(
        btn('Discard this draft', () => {
          s.dismiss(d.id)
          close()
        }),
      )
      return list
    }),
  )
}
$('drafts').onclick = draftMenu
const range = $('range')
function stop() {
  clearInterval(timer)
  timer = null
  $('play').textContent = 'Play'
}
function listRevisions() {
  const options = s.log
    .slice()
    .reverse()
    .map(
      ({ seq, edit, time }) =>
        new Option(
          '#' +
            seq +
            ' · ' +
            (edit.update ? '' : 'Checkpoint · ') +
            edit.label +
            ' · ' +
            edit.author +
            ' · ' +
            new Date(time).toLocaleString(),
          seq,
        ),
    )
  $('saved-revisions').replaceChildren(...options, new Option('Initial scene', 0))
  $('saved-revisions').value = s.review ?? s.log.length
}
$('saved-revisions').onchange = (e) => {
  stop()
  seek(Number(e.target.value))
}
function seek(index) {
  range.value = index
  $('saved-revisions').value = index
  s.seek(index)
  const r = s.log[index - 1]
  $('revision').textContent =
    index +
    ' / ' +
    s.log.length +
    '   ' +
    (r
      ? r.edit.author + ' · ' + r.edit.label + ' · ' + new Date(r.time).toLocaleString()
      : 'Initial scene')
  $('bookmark').disabled = index !== s.log.length || s.status() !== 'Synced'
}
range.oninput = () => {
  stop()
  seek(+range.value)
}
$('live').onclick = () => {
  stop()
  $('timeline').hidden = true
  s.seek(null)
}
$('play').onclick = () => {
  if (timer) return stop()
  if (+range.value >= s.log.length) seek(0)
  $('play').textContent = 'Pause'
  timer = setInterval(() => (+range.value >= s.log.length ? stop() : seek(+range.value + 1)), 475)
}
$('bookmark').onclick = () =>
  promptFor('Name checkpoint', '', (text) => {
    s.checkpoint(text)
    $('live').click()
  })
function history() {
  if (s.review !== null) return $('live').click()
  $('timeline').hidden = false
  range.max = s.log.length
  listRevisions()
  $('markers').replaceChildren(
    ...s.log.flatMap(({ edit }, i) =>
      edit.update
        ? []
        : [
            btn(edit.label, () => {
              stop()
              seek(i + 1)
            }),
          ],
    ),
  )
  seek(s.log.length)
}
function command(key) {
  const [action, arg, axis] = key.split(':')
  const t = action === 'hide' ? arg : state.selected
  const o = s.scene.items.get(t)
  if (action === 'ready') {
    $('loading').hidden = true
    $('viewport').hidden = false
    if (!view) {
      view = mount($('stage'), state, select, refresh)
      requestAnimationFrame(() => view.home())
    }
    const ui = document.querySelector('body > canvas')
    ui?.setAttribute('aria-label', '3D-Design-Collaboration editor')
    document.body.dataset.ready = 'true'
    changed()
    return
  }
  if (action === 'history') return history()
  if (action === 'export') return exportMenu()
  if (action === 'blender') return browserBlender()
  if (action === 'share') return share()
  if (action === 'scenes') return scenes()
  if (action === 'agent') return agent()
  if (action === 'profile')
    return promptFor(
      'Display name',
      s.user.name,
      (name) => {
        localStorage.setItem('nexus-name', name)
        s.presence({ name })
        refresh()
      },
      'text',
      22,
    )
  if (action === 'help')
    return show(
      'Studio shortcuts',
      p(
        'Drag empty space to orbit. Right-drag to pan. Scroll to zoom. Click a mesh or its scene row.',
      ),
      p('Q  Select    W  Move    E  Rotate    R  Scale'),
      p(
        'Drag a colored handle to transform. Click a number to type an exact value. Editing reserves that object. Angles use degrees.',
      ),
      p('A  Add    F  Frame    G  Grid    S  Snap    Z  Wireframe'),
      p('Ctrl+D duplicates. Delete removes. Ctrl+Z undoes. Ctrl+Shift+Z redoes.'),
      btn('Connect agent', agent),
      btn('Import scene JSON', () => $('file').click()),
    )
  if (action === 'frame') return view.frameSelection()
  if (['snap', 'grid', 'wire'].includes(action)) {
    state[action] = !state[action]
    changed()
    return
  }
  if (key.startsWith('select:')) {
    select(arg)
    return
  }
  if (s.review !== null) {
    s.toast('Return to live mode to edit')
    return
  }
  if (['select', 'translate', 'rotate', 'scale'].includes(action)) {
    state.tool = action
    changed()
    return
  }
  if (action === 'add')
    return show(
      'Add object',
      ...kinds.slice(0, 7).map((kind, i) =>
        btn(names[i], () => {
          close()
          create(
            object(
              kind,
              names[i],
              s.id === 'beacon-point' ? [0.8, 1.25, 2.15] : [0, 0.5, 0],
              kind === 'torus' ? [1, 1, 6] : [1, 1, 1],
            ),
          )
          state.tool = 'translate'
          changed()
        }),
      ),
    )
  if (action === 'import') return $('file').click()
  if (action === 'undo' || action === 'redo') return s.undo(action === 'redo')
  if (!o) return
  if (action === 'duplicate')
    return create({
      ...o,
      name: o.name.slice(0, 25) + ' copy',
      position: [o.position[0] + 1, ...o.position.slice(1)],
    })
  if (s.owner(t)) {
    s.toast(s.owner(t) + ' is editing ' + o.name)
    return
  }
  const base = s.scene.version(t)
  const write = (patch, label = 'Edited') =>
    s.save(t, patch === null ? null : { ...o, ...patch }, label + ' ' + o.name, base)
  if (action === 'hide') return write({ hidden: !o.hidden }, o.hidden ? 'Show' : 'Hide')
  if (action === 'delete') return write(null, 'Deleted')
  if (action === 'paint') return write({ color: arg }, 'Painted')
  if (action === 'reset')
    return write({ rotation: [0, 0, 0], scale: [1, 1, 1] }, 'Reset rotation & scale')
  if (!['rename', 'number', 'color'].includes(action) || !s.claim(t)) return
  editLock = true
  if (action === 'rename')
    return promptFor('Object name', o.name, (name) => write({ name }, 'Renamed'))
  if (action === 'color')
    return promptFor('Base color', o.color, (color) => write({ color }, 'Painted'), 'color')
  const value = axis === undefined ? o[arg] : o[arg][axis]
  promptFor(
    title(arg) + (axis === undefined ? ' (0–1)' : ' ' + 'XYZ'[axis]),
    value,
    (n) => {
      const result = axis === undefined ? n : o[arg].map((v, i) => (i === +axis ? n : v))
      write({ [arg]: result })
    },
    'number',
  )
}
window.studioAction = (key) => {
  queueMicrotask(() => {
    try {
      command(key)
    } catch (err) {
      s.toast(err.message)
      console.error(err)
    }
  })
}
document.addEventListener(
  'keydown',
  (e) => {
    if (dialog.open || e.target.matches('input') || e.target.closest('#mw, #dusk')) return
    const k = e.key.toLowerCase()
    const key =
      e.ctrlKey || e.metaKey
        ? k === 'z'
          ? e.shiftKey
            ? 'redo'
            : 'undo'
          : k === 'd'
            ? 'duplicate'
            : k === 'y'
              ? 'redo'
              : null
        : {
            q: 'select',
            w: 'translate',
            e: 'rotate',
            r: 'scale',
            f: 'frame',
            g: 'grid',
            z: 'wire',
            s: 'snap',
            a: 'add',
            delete: 'delete',
            backspace: 'delete',
            escape: 'select',
            h: 'history',
            '?': 'help',
          }[k]
    if (key) {
      e.preventDefault()
      window.studioAction(key)
    }
  },
  true,
)
async function boot() {
  tools = workspace(s.motion, {
    id: s.id,
    bar: $('viewport'),
    scene: () => s.scene,
    selected: () => state.selected,
    read: (id, bone) => (bone ? null : s.motion.get(id)),
  })
  s.motion.addEventListener('message', (e) => {
    if (tools.root.hidden) s.toast(e.detail)
  })
  s.motion.addEventListener('update', changed)
  await s.start()
  const module = await import('/studio.js')
  await module.default()
  wasm = module
  refresh()
  setTimeout(() => {
    if (!view) $('progress').textContent = 'Graphics did not start. Enable WebGL2 and reload.'
  }, 15000)
}
boot().catch((err) => {
  console.error(err)
  $('progress').textContent = err.message
})

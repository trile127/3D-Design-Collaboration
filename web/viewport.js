import * as T from 'three'
import { beacon } from './beacon.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js'
import * as sync from './sync.js'
import { create, place, material, geometry, toBlender, blendFile } from './geometry.js'
const deg = T.MathUtils.radToDeg
function read(mesh) {
  const round = (v) => Math.round(v * 1000) / 1000
  return {
    position: mesh.position.toArray().map(round),
    rotation: mesh.rotation
      .toArray()
      .slice(0, 3)
      .map((x) => round(deg(x))),
    scale: mesh.scale.toArray().map((v) => Math.max(0.001, round(v))),
  }
}
export function mount(canvas, state, select, refresh) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(2, devicePixelRatio))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFSoftShadowMap
  const root = new T.Scene(),
    camera = new T.PerspectiveCamera(36, 1, 0.05, 1200)
  const orbit = new OrbitControls(camera, canvas)
  orbit.minDistance = 0.3
  orbit.maxDistance = 220
  const gizmo = new TransformControls(camera, canvas)
  gizmo.setSize(0.84)
  root.add(gizmo.getHelper())
  const sun = new T.DirectionalLight(0xffecd3, 2.25)
  sun.position.set(-5, 10, 6)
  sun.castShadow = true
  Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 0.1, far: 45 })
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.normalBias = 0.018
  sun.shadow.bias = -0.0003
  const rim = new T.DirectionalLight(0xb9d4ff, 1.45)
  rim.position.set(5, 5, -6)
  root.add(sun, rim, new T.HemisphereLight(0xe6f3ff, 0xe0c5de, 1.75))
  const illuminate = sync.id === 'beacon-point' ? beacon(root, camera) : null
  const grid = new T.GridHelper(120, 120, 0x79778d, 0x79778d)
  grid.position.y = -0.785
  grid.material.transparent = true
  grid.material.opacity = 0.24
  root.add(grid)
  root.fog = new T.FogExp2(0x292d3d, 0.013)
  const outline = new T.Box3Helper(new T.Box3(), 0xb5a5ff)
  root.add(outline)
  const objects = new Map(),
    pointers = document.querySelector('#pointers')
  let frame = 0,
    drag = null,
    start,
    active = false
  function invalidate() {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        const item = objects.get(state.selected)
        outline.visible = !!item?.visible
        if (outline.visible) outline.box.setFromObject(item)
        if (illuminate)
          illuminate(sync.scene.items.get('lamp')?.kind === 'beam' ? objects.get('lamp') : null)
        renderer.render(root, camera)
        const q = camera.quaternion.clone().invert()
        for (const [id, axis] of [
          ['x', [1, 0, 0]],
          ['y', [0, 1, 0]],
          ['z', [0, 0, 1]],
        ]) {
          const a = new T.Vector3(...axis).applyQuaternion(q)
          const b = document.querySelector('#axis-' + id)
          b.style.transform = 'translate(' + a.x * 24 + 'px,' + -a.y * 24 + 'px)'
          b.style.zIndex = Math.round(a.z * 5 + 6)
        }
      })
  }
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (w < 1 || h < 1) return
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    invalidate()
  }
  new ResizeObserver(resize).observe(canvas)
  function home() {
    orbit.target.set(0, 1.55, 0)
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight)
    const size = Math.max(1, 1.05 / Math.max(0.55, aspect))
    camera.position.copy(orbit.target).add(new T.Vector3(7.9, 6.6, 13.6).multiplyScalar(size))
    orbit.update()
    invalidate()
  }
  function frameSelection() {
    const item = objects.get(state.selected)
    if (!item) return home()
    const dir = camera.position.clone().sub(orbit.target).normalize()
    orbit.target.copy(item.position)
    camera.position
      .copy(item.position)
      .addScaledVector(dir, Math.max(2.5, 2.8 * Math.max(...item.scale.toArray())))
    orbit.update()
    invalidate()
  }
  document.querySelector('#home').onclick = home
  for (const [id, pos] of [
    ['x', [1, 0, 0]],
    ['y', [0, 1, 0.00001]],
    ['z', [0, 0, 1]],
  ]) {
    document.querySelector('#axis-' + id).onclick = () => {
      camera.position.copy(orbit.target).addScaledVector(new T.Vector3(...pos), orbit.getDistance())
      orbit.update()
      invalidate()
    }
  }
  function update() {
    const data = sync.scene.items
    for (const [id, mesh] of objects) {
      if (!data.has(id) || mesh.geometry !== geometry(data.get(id))) {
        root.remove(mesh)
        if (mesh.userData.custom) mesh.geometry.dispose()
        mesh.material.dispose()
        objects.delete(id)
      }
    }
    for (const [id, o] of data) {
      let m = objects.get(id)
      if (!m) {
        m = create(o)
        m.userData.id = id
        m.userData.custom = o.kind === 'mesh'
        m.castShadow = true
        m.receiveShadow = true
        objects.set(id, m)
        root.add(m)
      }
      m.name = o.name
      m.visible = !o.hidden
      material(m, o)
      m.material.wireframe = state.wire
      if (drag?.id !== id) place(m, (sync.review === null && sync.motion.get(id)) || o)
    }
    pointers.replaceChildren()
    if (sync.review === null) {
      for (const [session, peer] of sync.peers) {
        const lock = sync.leases.get(peer.selection)
        if (
          lock?.owner === session &&
          lock.until > performance.now() &&
          peer.preview &&
          peer.selection !== drag?.id
        ) {
          const obj = objects.get(peer.selection)
          if (obj)
            try {
              const p = JSON.parse(peer.preview)
              if (
                [p.position, p.rotation, p.scale].every(
                  (a) => a?.length === 3 && a.every(Number.isFinite),
                )
              )
                place(obj, p)
            } catch {}
        }
        if (peer.visible) {
          const pointer = document.createElement('span')
          pointer.textContent = peer.name
          Object.assign(pointer.style, {
            left: peer.x * 100 + '%',
            top: peer.y * 100 + '%',
            background: peer.color,
          })
          pointers.append(pointer)
        }
      }
    }
    const locked = sync.owner(state.selected),
      selected = objects.get(state.selected)
    const lock = document.querySelector('#lock')
    lock.hidden = !locked
    lock.textContent = locked + ' is editing'
    grid.visible = state.grid
    if (!drag) {
      if (selected?.visible && !locked && state.tool !== 'select' && sync.review === null) {
        gizmo.setMode(state.tool)
        gizmo.attach(selected)
      } else gizmo.detach()
    }
    gizmo.setTranslationSnap(state.snap ? 0.25 : null)
    gizmo.setRotationSnap(state.snap ? Math.PI / 12 : null)
    gizmo.setScaleSnap(state.snap ? 0.1 : null)
    invalidate()
  }
  sync.motion.addEventListener('frame', () => {
    if (sync.review !== null) return
    for (const [id, mesh] of objects) {
      const pose = sync.motion.get(id)
      if (pose && drag?.id !== id) place(mesh, pose)
    }
    invalidate()
  })
  function cancel() {
    drag = null
    state.temporary = null
    orbit.enabled = true
    gizmo.detach()
    update()
  }
  window.addEventListener('studio:cancel', cancel)
  gizmo.addEventListener('mouseDown', () => {
    const id = state.selected
    if (sync.motion.playing || !sync.claim(id)) {
      cancel()
      return
    }
    const animated = sync.motion.get(id)
    drag = {
      id,
      base: sync.scene.version(id),
      object: sync.scene.items.get(id),
      key: animated
        ? { branch: sync.motion.branch, base: sync.motion.head, frame: sync.motion.frame }
        : null,
    }
    orbit.enabled = false
  })
  gizmo.addEventListener('objectChange', () => {
    if (!drag) return
    const o = read(gizmo.object)
    state.temporary = o
    if (!drag.key) sync.previewObject(drag.id, o)
    refresh()
    invalidate()
  })
  gizmo.addEventListener('mouseUp', () => {
    if (!drag) return
    const { id, object, base, key } = drag
    const changed = { ...object, ...read(gizmo.object) }
    drag = null
    state.temporary = null
    if (key) {
      sync.motion.edit('keys', {
        base: key.base,
        branch: key.branch,
        changes: { [id + '||' + key.frame]: read(gizmo.object) },
      })
    } else if (JSON.stringify(changed) !== JSON.stringify(object)) {
      try {
        sync.save(id, changed, 'Transform ' + object.name, base)
      } catch (e) {
        sync.toast(e.message)
      }
    }
    sync.release()
    orbit.enabled = true
    update()
  })
  gizmo.addEventListener('change', invalidate)
  orbit.addEventListener('change', invalidate)
  canvas.addEventListener('pointerdown', (e) => {
    active = !!drag
    start = [e.clientX, e.clientY]
  })
  const local = (e) => {
    const r = canvas.getBoundingClientRect()
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]
  }
  canvas.addEventListener('pointermove', (e) => {
    const [x, y] = local(e)
    sync.presence({ x, y, visible: true })
  })
  canvas.addEventListener('pointerleave', () => sync.presence({ visible: false }))
  canvas.addEventListener('pointerup', (e) => {
    if (
      active ||
      !start ||
      Math.hypot(start[0] - e.clientX, start[1] - e.clientY) > 4 ||
      e.button !== 0
    )
      return
    const [x, y] = local(e),
      ray = new T.Raycaster()
    ray.setFromCamera({ x: x * 2 - 1, y: 1 - 2 * y }, camera)
    select(
      ray.intersectObjects(
        [...objects.values()].filter((m) => m.visible),
        false,
      )[0]?.object.userData.id || '',
    )
  })
  canvas.addEventListener('pointercancel', () => {
    sync.release()
    cancel()
  })
  window.addEventListener('blur', () => {
    if (drag) {
      sync.release()
      cancel()
    }
  })
  canvas.addEventListener('dblclick', frameSelection)
  resize()
  home()
  update()
  return { update, home, frameSelection }
}
export async function exportScene(type) {
  if (type === 'blend' || type === 'link') {
    const linked = type === 'link'
    const data = [...sync.scene.items]
      .filter(([, o]) => linked || !o.hidden)
      .map(([id, o]) => toBlender(id, o, sync.scene.version(id)))
    if (!linked && !data.length) throw Error('No visible objects to export')
    if (data.length > 256) throw Error('Blender accepts up to 256 objects')
    if (!linked && sync.review === null && Object.keys(sync.motion.keys).length)
      return blendFile({ format: 'studio-animation-1', objects: data, keys: sync.motion.keys })
    return blendFile(linked ? { format: 'nexus-link-1', objects: data } : data)
  }
  const group = new T.Group()
  for (const [id, o] of sync.scene.items)
    if (!o.hidden) {
      const m = create(o)
      m.userData.id = id
      group.add(m)
    }
  group.updateMatrixWorld()
  if (type === 'json')
    return new Blob([
      JSON.stringify({ format: 'nexus3d-1', objects: [...sync.scene.items.values()] }, null, 2),
    ])
  if (!group.children.length) throw Error('No visible objects to export')
  if (type === 'glb')
    return new Blob([await new GLTFExporter().parseAsync(group, { binary: true, trs: true })], {
      type: 'model/gltf-binary',
    })
  if (type === 'obj') return new Blob([new OBJExporter().parse(group)], { type: 'text/plain' })
}

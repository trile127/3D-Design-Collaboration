import * as T from 'three'
const rad = T.MathUtils.degToRad,
  deg = T.MathUtils.radToDeg
const shapes = new Map()
const custom = new WeakMap()
export function geometry({ kind, mesh }) {
  if (kind === 'mesh') {
    if (!custom.has(mesh)) {
      let g = new T.BufferGeometry()
      g.setAttribute('position', new T.Float32BufferAttribute(mesh.vertices, 3))
      g.setIndex(mesh.indices)
      g.computeVertexNormals()
      if (mesh.uvs) {
        // A UV seam can give a single vertex different values on adjacent faces.
        g = g.toNonIndexed()
        g.setAttribute('uv', new T.Float32BufferAttribute(mesh.uvs, 2))
      }
      custom.set(mesh, g)
    }
    return custom.get(mesh)
  }
  if (shapes.has(kind)) return shapes.get(kind)
  let g
  switch (kind) {
    case 'beam':
    case 'cylinder':
      g = new T.CylinderGeometry(0.5, 0.5, 1, 24)
      break
    case 'taper':
      g = new T.CylinderGeometry(0.4, 0.5, 1, 24)
      break
    case 'cone':
      g = new T.ConeGeometry(0.5, 1, 20)
      break
    case 'pine':
      g = new T.ConeGeometry(0.5, 1, 8)
      break
    case 'disc':
      g = new T.CylinderGeometry(0.5, 0.5, 1, 15)
      break
    case 'rock':
      g = new T.DodecahedronGeometry(0.57, 0)
      break
    case 'sphere':
      g = new T.SphereGeometry(0.5, 28, 18)
      break
    case 'torus':
      g = new T.TorusGeometry(0.5, 0.018, 8, 36)
      break
    case 'plane':
      g = new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
      break
    case 'roof': {
      const s = new T.Shape()
      s.moveTo(-0.5, -0.5)
      s.lineTo(0, 0.5)
      s.lineTo(0.5, -0.5)
      s.closePath()
      g = new T.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false })
        .translate(0, 0, -0.5)
        .rotateY(Math.PI / 2)
      break
    }
    default:
      g = new T.BoxGeometry()
  }
  shapes.set(kind, g)
  return g
}
export function material(mesh, o) {
  const m = mesh.material
  m.color.set(o.color)
  m.metalness = o.metalness
  m.roughness = o.roughness
  if (o.kind === 'beam') {
    m.emissive.set(o.color)
    m.emissiveIntensity = 0.95
  }
}
export function place(mesh, o) {
  mesh.position.fromArray(o.position)
  mesh.rotation.set(...o.rotation.map(rad), 'XYZ')
  mesh.scale.fromArray(o.scale)
  mesh.updateMatrixWorld(true)
}
export function create(o) {
  const mesh = new T.Mesh(
    geometry(o),
    new T.MeshStandardMaterial({
      flatShading: !['torus', 'sphere', 'cylinder', 'beam'].includes(o.kind),
      side: T.DoubleSide,
    }),
  )
  mesh.name = o.name
  place(mesh, o)
  material(mesh, o)
  return mesh
}
export function toBlender(id, o, version, includeMesh = true) {
  const m = create(o)
  const result = {
    id,
    version,
    name: o.name,
    beacon: id === 'lamp' && o.kind === 'beam',
    hidden: o.hidden,
    matrix: m.matrixWorld.toArray(),
    linearColor: m.material.color.toArray(),
    roughness: o.roughness,
    metalness: o.metalness,
    smooth: !m.material.flatShading,
  }
  if (includeMesh && o.kind === 'mesh') {
    // Keep shared vertex IDs intact in Blender even at UV seams.
    Object.assign(result, o.mesh)
  } else if (includeMesh) {
    const positions = m.geometry.getAttribute('position')
    result.vertices = Array.from(positions.array)
    result.indices = m.geometry.index
      ? Array.from(m.geometry.index.array)
      : Array.from({ length: positions.count }, (_, i) => i)
  }
  m.material.dispose()
  return result
}

// The .blend file stores world transforms with the shared Y-up basis rotated
// into Blender Z-up. Local mesh coordinates do not need another conversion.
export function fromBlender(diff, previous) {
  const o = { ...previous }
  if (diff.matrix) {
    const matrix = new T.Matrix4()
      .makeRotationX(-Math.PI / 2)
      .multiply(new T.Matrix4().fromArray(diff.matrix))
    const p = new T.Vector3(),
      q = new T.Quaternion(),
      s = new T.Vector3()
    matrix.decompose(p, q, s)
    const check = new T.Matrix4().compose(p, q, s)
    if (matrix.elements.some((v, i) => Math.abs(v - check.elements[i]) > 0.0001))
      throw Error('Apply shear in Blender first')
    const round = (n) => Math.round(n * 1e6) / 1e6
    o.position = p.toArray().map(round)
    o.rotation = new T.Euler()
      .setFromQuaternion(q, 'XYZ')
      .toArray()
      .slice(0, 3)
      .map((n) => round(deg(n)))
    o.scale = s.toArray().map(round)
    if (o.scale.some((n) => n < 0.001)) throw Error('Apply negative or zero scale in Blender first')
  }
  if (diff.linearColor) o.color = '#' + new T.Color().fromArray(diff.linearColor).getHexString()
  if (diff.mesh) {
    o.kind = 'mesh'
    o.mesh = diff.mesh
  }
  if (diff.name) o.name = diff.name.slice(0, 32)
  for (const key of ['hidden', 'roughness', 'metalness']) if (key in diff) o[key] = diff[key]
  return o
}

export async function blendFile(data, retries = 0) {
  const response = await fetch('/api/blend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (response.status === 429 && retries > 0) {
    await new Promise((resolve) => setTimeout(resolve, 750 + Math.random() * 550))
    return blendFile(data, retries - 1)
  }
  if (!response.ok)
    throw Error(
      response.status === 429
        ? 'Blender is busy. Retry shortly.'
        : 'Blender export failed (' + response.status + '). Try GLB.',
    )
  return response.blob()
}

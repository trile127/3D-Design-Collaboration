// The same scene and wire contract are used in the browser and the MCP process.
export const kinds = [
  'box',
  'sphere',
  'cylinder',
  'cone',
  'torus',
  'plane',
  'rock',
  'taper',
  'pine',
  'roof',
  'disc',
  'beam',
]
export function object(
  kind = 'box',
  name = 'Cube',
  position = [0, 0.5, 0],
  scale = [1, 1, 1],
  color = '#966af1',
  group = 'Objects',
  rotation = [0, 0, 0],
) {
  return {
    name,
    kind,
    position,
    rotation,
    scale,
    color,
    group,
    roughness: 0.68,
    metalness: 0.04,
    hidden: false,
  }
}
export function validate(o) {
  if (
    !o ||
    (!kinds.includes(o.kind) && o.kind !== 'mesh') ||
    typeof o.name !== 'string' ||
    !o.name.trim() ||
    o.name.length > 32 ||
    typeof o.group !== 'string' ||
    o.group.length > 24 ||
    !/^#[0-9a-f]{6}$/i.test(o.color) ||
    typeof o.hidden !== 'boolean' ||
    !['roughness', 'metalness'].every((k) => Number.isFinite(o[k]) && o[k] >= 0 && o[k] <= 1)
  )
    throw Error('Check name, shape, color and material')
  for (const key of ['position', 'rotation', 'scale']) {
    const v = o[key]
    if (
      !Array.isArray(v) ||
      v.length !== 3 ||
      !v.every(
        (n) =>
          Number.isFinite(n) && (key === 'scale' ? n >= 0.001 && n <= 1000 : Math.abs(n) <= 10000),
      )
    )
      throw Error('Invalid ' + key)
  }
  const clean = Object.fromEntries(Object.keys(object()).map((k) => [k, o[k]]))
  if (o.kind === 'mesh') {
    const { vertices: v, indices: i } = o.mesh || {}
    if (
      !Array.isArray(v) ||
      v.length < 9 ||
      v.length > 4096 * 3 ||
      v.length % 3 ||
      !v.every((n) => Number.isFinite(n) && Math.abs(n) <= 10000) ||
      !Array.isArray(i) ||
      i.length < 3 ||
      i.length > 8192 * 3 ||
      i.length % 3 ||
      !i.every((n) => Number.isInteger(n) && n >= 0 && n < v.length / 3)
    )
      throw Error('Invalid mesh or over 4096 vertices / 8192 triangles')
    clean.mesh = { vertices: v, indices: i }
    const uv = o.mesh.uvs
    if (uv !== undefined) {
      if (
        !Array.isArray(uv) ||
        uv.length !== i.length * 2 ||
        !uv.every((n) => Number.isFinite(n) && Math.abs(n) <= 10000)
      )
        throw Error('UVs need one bounded pair per triangle corner')
      clean.mesh.uvs = uv
    }
    if (JSON.stringify(clean.mesh).length > 380 * 1024) throw Error('Mesh exceeds 380 KiB')
  }
  return clean
}
export const sceneId = (s) =>
  typeof s === 'string' && /^[a-z0-9-]{1,40}$/.test(s) ? s : 'beacon-point'
export const roomPath = (id) => '/ws/nx3-' + sceneId(id)
export function initial(id) {
  const items = new Map()
  if (id !== 'beacon-point') return items
  let i = 0
  function put(key, ...args) {
    items.set(key || 'element-' + ++i, object(...args))
  }
  const red = '#ed5736',
    white = '#fff2d9',
    dark = '#273b50',
    gold = '#ffbc44',
    tower = 'Lighthouse'
  const ring = (id, n, k, y, d, h, c) => put(id, k, n, [-0.65, y, -0.48], [d, h, d], c, tower)
  ring('tower', 'Tower base', 'taper', 1.47, 1.68, 1.54, white)
  ring('band', 'Signal red', 'taper', 2.63, 1.34, 0.8, red)
  ring('spire', 'Upper tower', 'taper', 3.43, 1.16, 0.82, white)
  ring('deck', 'Viewing deck', 'cylinder', 3.93, 1.64, 0.18, dark)
  ring('lamp', 'Lantern', 'beam', 4.38, 1.02, 0.8, gold)
  ring('cap', 'Lantern roof', 'cone', 5, 1.66, 0.63, red)
  ring('finial', 'Finial', 'sphere', 5.36, 0.18, 0.22, dark)
  put('door', 'box', 'Door', [-0.65, 1.04, 0.3], [0.42, 0.7, 0.14], dark, tower)
  for (let j = 0; j < 8; j++) {
    const a = (j * Math.PI) / 4
    put(
      null,
      'cylinder',
      'Lantern frame',
      [-0.65 + Math.cos(a) * 0.49, 4.39, -0.48 + Math.sin(a) * 0.49],
      [0.065, 0.85, 0.065],
      dark,
      'Lantern frame',
    )
    put(
      null,
      'cylinder',
      'Guard rail',
      [-0.65 + Math.cos(a) * 0.76, 4.18, -0.48 + Math.sin(a) * 0.76],
      [0.035, 0.43, 0.035],
      dark,
      'Lantern frame',
    )
  }
  put(
    null,
    'torus',
    'Balcony rim',
    [-0.65, 4.38, -0.48],
    [1.52, 1.52, 0.14],
    dark,
    tower,
    [90, 0, 0],
  )
  for (let j = 0; j < 2; j++)
    put(
      null,
      'box',
      'Window',
      [-0.65, 1.92 + j * 1.48, 0.18 - j * 0.14],
      [0.21, 0.29, 0.11],
      dark,
      tower,
    )
  const cottage = 'Keeper’s cottage'
  put('cabin', 'box', 'Cottage', [1.5, 1.16, 0.7], [1.7, 1, 1.22], white, cottage)
  put('roof', 'roof', 'Roof', [1.5, 1.91, 0.7], [2, 0.69, 1.52], red, cottage)
  put(null, 'box', 'Chimney', [1.97, 2.09, 0.63], [0.24, 0.72, 0.25], dark, cottage)
  put(null, 'box', 'Front door', [1.25, 1.06, 1.32], [0.32, 0.73, 0.08], dark, cottage)
  put(null, 'box', 'Kitchen window', [1.92, 1.2, 1.32], [0.39, 0.35, 0.09], '#3d7891', cottage)
  const coast = 'Coastline'
  put('sea', 'disc', 'Lagoon', [0, -0.47, 0], [9.3, 0.52, 8.85], '#308eaf', coast)
  put('island', 'disc', 'Cliffs', [0, -0.015, 0], [7.3, 1.11, 6.46], '#70697a', coast)
  put('grass', 'disc', 'Meadow', [0, 0.54, 0], [7.36, 0.34, 6.51], '#8cb969', coast)
  for (let j = 0; j < 17; j++) {
    const a = j * 2.4,
      r = 0.64 + 0.2 * Math.sin(j * 7)
    put(
      null,
      'rock',
      'Shore rock ' + (j + 1),
      [3.44 * Math.cos(a), 0.04, 3.11 * Math.sin(a)],
      [r * 1.9, r * 1.53, r * 1.49],
      ['#565b70', '#a6a2a0', '#81879b'][j % 3],
      coast,
      [17 * j, 11 * j, 7 * j],
    )
  }
  for (let j = 0; j < 12; j++) {
    const a = j * 0.521
    put(
      null,
      'box',
      'Sea foam',
      [Math.cos(a) * 4.07, -0.197, Math.sin(a) * 3.92],
      [0.4 + 0.18 * Math.sin(j), 0.022, 0.044],
      '#b5ebea',
      coast,
      [0, -j * 30 + 90, 0],
    )
  }
  for (let j = 0; j < 8; j++)
    put(
      null,
      'disc',
      'Path',
      [-0.57 + j * 0.242, 0.73, 0.65 + j * 0.31],
      [0.39, 0.04, 0.29],
      '#e6c897',
      coast,
      [0, 10 * j, 0],
    )
  ;[
    [-2.18, 0.35, 1.6],
    [-2.55, 1, 1.12],
    [-1.82, 1.94, 0.87],
    [1.49, -1.62, 1.49],
    [2.27, -0.91, 1.24],
    [2.76, -0.28, 0.82],
    [-1.6, -1.74, 1.47],
    [0.47, -1.95, 1.05],
  ].forEach(([x, z, h], j) => {
    put(
      null,
      'pine',
      'Cedar ' + (j + 1),
      [x, 0.76 + h * 0.5, z],
      [h * 0.56, h, h * 0.56],
      ['#167965', '#226052', '#469b75'][j % 3],
      'Forest',
    )
    put(null, 'cylinder', 'Trunk', [x, 0.86, z], [0.15, 0.35, 0.15], '#634136', 'Forest')
  })
  return items
}
export class Scene {
  constructor(id) {
    this.id = id
    this.items = initial(id)
    this.versions = new Map()
  }
  apply(edit) {
    if (!edit.update) return
    const { target, object } = JSON.parse(edit.update)
    this.versions.set(target, edit.id)
    if (object) this.items.set(target, object)
    else this.items.delete(target)
  }
  version(target) {
    return this.versions.get(target) || ''
  }
  edit(target, value, author, label, base = this.version(target)) {
    return {
      id: crypto.randomUUID(),
      author,
      label,
      update: JSON.stringify({ target, base, object: value ? validate(value) : null }),
    }
  }
}
export function atRevision(id, log, n) {
  const state = new Scene(id)
  for (const r of log.slice(0, n)) state.apply(r.edit)
  return state
}

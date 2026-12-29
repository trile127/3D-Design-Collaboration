// Generate checked-in data for headless Rust agents from the browser's exact
// templates. Run after changing scene defaults or Three.js primitive geometry.
import { initial, kinds, object } from './scene.js'
import { geometry } from './geometry.js'
const shapes = {}
for (const kind of kinds) {
  const g = geometry({ kind })
  const vertices = [],
    indices = [],
    points = new Map()
  // Weld the duplicated normal/texture seams before topology analysis.
  for (const i of g.index?.array ??
    Array.from({ length: g.attributes.position.count }, (_, i) => i)) {
    const p = Array.from(g.attributes.position.array.slice(i * 3, i * 3 + 3), (n) => +n.toFixed(7))
    const key = p.join(',')
    if (!points.has(key)) {
      points.set(key, vertices.length / 3)
      vertices.push(...p)
    }
    indices.push(points.get(key))
  }
  shapes[kind] = { vertices, indices }
}
console.log(
  JSON.stringify({
    defaults: object(),
    beacon: Object.fromEntries(initial('beacon-point')),
    shapes,
  }),
)

import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { beacon } from './beacon.js'
import { create, place } from './geometry.js'
import { sample } from './motion.js'

// The sky and waves stay in the preview. Neither is part of the editable scene.
function coast(scene) {
  const phase = { value: 0 }
  const vertexShader = `
    varying vec3 world;
    void main(){
      vec4 p = modelMatrix * vec4(position,1.);
      world = p.xyz;
      gl_Position = projectionMatrix * viewMatrix * p;
    }`
  const hash = `float hash(vec2 p){
      vec3 a = fract(vec3(p.xyx)*.1031);
      a += dot(a, a.yzx+33.33);
      return fract((a.x+a.y)*a.z);
    }`
  const sky = new T.Mesh(
    new T.SphereGeometry(390, 48, 24),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      vertexShader,
      fragmentShader: `
      varying vec3 world;
      ${hash}
      void main(){
        vec3 v = normalize(world-cameraPosition);
        float y=max(v.y,0.);
        vec3 c=mix(vec3(1.,.61,.44),vec3(.53,.35,.56),smoothstep(0.,.085,y));
        c=mix(c,vec3(.14,.23,.46),smoothstep(.07,.185,y));
        c=mix(c,vec3(.025,.064,.17),smoothstep(.16,.28,y));
        vec2 stars=vec2(atan(v.x,v.z),asin(v.y))*95.;
        float r=hash(floor(stars));
        float d=length(fract(stars)-.5);
        float star=step(.91,r)*(1.-smoothstep(0.,.16,d));
        c+=vec3(.89,.95,1.)*star*smoothstep(.06,.23,y);
        gl_FragColor=vec4(c,1.);
      }`,
    }),
  )
  sky.renderOrder = -1
  const water = new T.Mesh(
    new T.CircleGeometry(300, 128),
    new T.ShaderMaterial({
      uniforms: { phase },
      vertexShader,
      fragmentShader: `
      varying vec3 world;
      uniform float phase;
      ${hash}
      float noise(vec2 x){
        vec2 a=floor(x),f=fract(x);
        f=f*f*(3.-2.*f);
        return mix(mix(hash(a),hash(a+vec2(1,0)),f.x),
                   mix(hash(a+vec2(0,1)),hash(a+1.),f.x),f.y);
      }
      void main(){
        vec2 uv=vec2(dot(world.xz,vec2(.9,-.44)),dot(world.xz,vec2(.44,.9)));
        vec2 q=uv*vec2(1.1,7.);
        float h=noise(q+vec2(sin(phase),cos(phase))*1.4)*.64+
                .36*noise(q*2.2+vec2(cos(phase*2.),sin(phase*2.)));
        float dist=length(cameraPosition-world);
        float fade=1.-exp(-dist*.035);
        vec3 col=mix(vec3(.025,.1,.225),vec3(.19,.32,.56),fade);
        col=mix(col,vec3(1.,.61,.44),pow(fade,7.));
        float sparkle=smoothstep(.60,.82,h);
        vec3 wave=vec3(.12,.14,.17)*(h-.5)+sparkle*vec3(.18,.16,.18)*(.54-.38*fade);
        wave+=vec3(.98,.46,.18)*exp(-abs(uv.x+.38)*1.5)*sparkle;
        gl_FragColor=vec4(col+wave*(1.-smoothstep(60.,175.,dist)),1.);
      }`,
    }),
  )
  water.rotation.x = -Math.PI / 2
  const sun = new T.DirectionalLight(0xffac81, 2.2)
  sun.position.set(-7, 4, 2)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 6, bottom: -5, far: 24 })
  sun.shadow.normalBias = 0.018
  sun.shadow.bias = -0.0003
  const rim = new T.DirectionalLight(0x7ad3ff, 2)
  rim.position.set(3, 2, -4)
  scene.add(sky, water, sun, rim, new T.HemisphereLight(0x92b8ff, 0x8e7199, 1.22))
  return (camera, t) => {
    sky.position.copy(camera.position)
    water.position.set(camera.position.x, -0.205, camera.position.z)
    phase.value = t
  }
}

export function dusk(host, motion) {
  const dialog = document.createElement('dialog')
  dialog.id = 'dusk'
  dialog.setAttribute('aria-label', 'Beacon Point at dusk')
  dialog.innerHTML = `<style>
 #dusk{box-sizing:border-box;position:fixed;inset:0;width:100%;height:100%;max-height:none;max-width:none;overflow:hidden;margin:0;padding:0;border:none;border-radius:0;background:#081839;color:#fff;font:14px system-ui;user-select:none}
 #dusk:not([open]){display:none}
 #dusk canvas{display:block;position:absolute;inset:0;width:100%;height:100%;cursor:grab}
 #dusk canvas:active{cursor:grabbing}
 #dusk div{position:absolute;display:flex;align-items:center;gap:12px;left:0;right:0;padding:18px 4%;box-sizing:border-box;background:linear-gradient(#070f28bd,transparent)}
 #dusk strong{font-size:18px;letter-spacing:-.4px}
 #dusk div:first-of-type{top:0}
 #dusk div:last-of-type{bottom:0;background:linear-gradient(transparent,#03081aed);padding-top:44px}
 #dusk span{color:#e0e6fa;font-size:13px}
 #dusk output{font:13px system-ui;font-variant-numeric:tabular-nums}
 #dusk button{font:600 13px system-ui;cursor:pointer;border-radius:8px;background:#151e38d9;border:1px solid #ffffff56;padding:8px 14px;color:white}
 #dusk button:hover{background:#303958}
 #dusk button:first-of-type{margin-left:auto}
 #dusk #dusk-play{background:#ffdc95;color:#271a0c;min-width:86px;margin-left:0}
 #dusk input{accent-color:#ffce74;flex:1;min-width:45px;padding:0;margin:0;cursor:pointer}
 @media(max-width:570px){#dusk span{display:none} #dusk div{gap:6px} #dusk button{padding:7px 9px}}
 </style>
 <canvas aria-label="Lighthouse at dusk. Drag to orbit and scroll to zoom."></canvas>
 <div><strong>Beacon Point</strong><span>Local preview</span><button id="dusk-home">Reset view</button><button id="dusk-close">Close</button></div>
 <div><button id="dusk-play">Pause</button><input type="range" min="1" value="1" aria-label="Preview frame"><output></output></div>`
  document.body.append(dialog)
  const canvas = dialog.querySelector('canvas')
  const slider = dialog.querySelector('input')
  const counter = dialog.querySelector('output')
  const play = dialog.querySelector('#dusk-play')
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(32, 1, 0.1, 500)
  let renderer
  try {
    renderer = new T.WebGLRenderer({ canvas, antialias: true })
  } catch {
    dialog.remove()
    throw Error('The dusk preview needs WebGL 2. Enable graphics acceleration and try again.')
  }
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFSoftShadowMap
  const orbit = new OrbitControls(camera, canvas)
  orbit.minDistance = 4
  orbit.maxDistance = 72
  orbit.maxPolarAngle = Math.PI * 0.51
  orbit.enablePan = false
  const light = beacon(scene, camera),
    horizon = coast(scene)
  const objects = new Map()
  const end = motion.end
  slider.max = end
  let frame = 1,
    playing = !matchMedia('(prefers-reduced-motion: reduce)').matches
  let auto = true,
    dirty = true,
    request,
    last = performance.now(),
    elapsed = 0
  function render() {
    const t = (2 * Math.PI * (frame - 1)) / end
    if (auto) {
      const a = 0.46 + 0.14 * Math.sin(t)
      const radius =
        15.9 *
        Math.max(1, 1.2 / camera.aspect, 1 + 0.08 * Math.max(0, 780 / canvas.clientHeight - 1))
      camera.position.set(radius * Math.sin(a), 3.38 + 0.12 * Math.cos(t), radius * Math.cos(a))
      orbit.target.set(0, 2.31, 0)
      camera.lookAt(orbit.target)
    }
    const items = host.scene().items
    for (const [id, { mesh, object }] of objects) {
      if (items.get(id) !== object || object.hidden) {
        scene.remove(mesh)
        mesh.material.dispose()
        objects.delete(id)
      }
    }
    for (const [id, object] of items) {
      if (object.hidden) continue
      if (!objects.has(id)) {
        const mesh = create(object)
        mesh.castShadow = mesh.receiveShadow = true
        if (object.name.toLowerCase().includes('window')) {
          mesh.material.emissive.set(0xffac4f)
          mesh.material.emissiveIntensity = 1.35
        }
        objects.set(id, { mesh, object })
        scene.add(mesh)
      }
      const pose = sample(motion.index.get(id + '|'), frame)
      place(objects.get(id).mesh, pose || object)
    }
    const lamp = objects.get('lamp')
    light(lamp?.object.kind === 'beam' ? lamp.mesh : null)
    horizon(camera, t)
    renderer.render(scene, camera)
    slider.value = frame
    counter.textContent = frame + ' / ' + end
    dirty = false
  }
  function tick(now) {
    if (playing) {
      elapsed += Math.max(0, now - last)
      const steps = Math.floor((elapsed * 24) / 1000)
      if (steps) {
        elapsed -= (steps * 1000) / 24
        frame = ((frame - 1 + steps) % end) + 1
        dirty = true
      }
    }
    last = now
    if (dirty) render()
    request = requestAnimationFrame(tick)
  }
  const invalidate = () => {
    dirty = true
  }
  const resize = new ResizeObserver(() => {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5, 1920 / w))
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    invalidate()
  })
  function setPlaying(value) {
    playing = value
    last = performance.now()
    play.textContent = playing ? 'Pause' : 'Play'
  }
  play.onclick = () => setPlaying(!playing)
  slider.oninput = () => {
    setPlaying(false)
    frame = Number(slider.value)
    elapsed = 0
    invalidate()
  }
  orbit.addEventListener('start', () => {
    auto = false
  })
  orbit.addEventListener('change', invalidate)
  dialog.querySelector('#dusk-home').onclick = () => {
    auto = true
    invalidate()
  }
  dialog.querySelector('#dusk-close').onclick = () => dialog.close()
  dialog.onclose = () => {
    cancelAnimationFrame(request)
    resize.disconnect()
    motion.removeEventListener('update', invalidate)
    window.removeEventListener('studio:change', invalidate)
    orbit.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    dialog.remove()
  }
  motion.addEventListener('update', invalidate)
  window.addEventListener('studio:change', invalidate)
  setPlaying(playing)
  dialog.showModal()
  resize.observe(canvas)
  request = requestAnimationFrame(tick)
  return invalidate
}

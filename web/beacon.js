import * as T from 'three'

// Keep the optics outside the editable mesh. Picking and bounds use the lantern alone.
export function beacon(scene, camera) {
  const optics = new T.Group()
  scene.add(optics)
  const spot = new T.SpotLight(0xffd178, 85, 9, 0.2, 0.7, 1.4)
  const spill = new T.PointLight(0xffaf46, 3.5, 2.4)
  spot.position.set(0.66, 0, 0)
  spot.target.position.set(7, -1.08, 0)
  optics.add(spot, spot.target, spill)

  const brass = new T.MeshStandardMaterial({ color: 0xffb85b, metalness: 0.58, roughness: 0.32 })
  const glass = new T.MeshBasicMaterial({ color: 0xfff6ce })
  const lens = new T.Mesh(new T.CylinderGeometry(0.207, 0.25, 0.2, 48), brass)
  lens.rotation.z = -Math.PI / 2
  lens.position.x = 0.524
  const bulb = new T.Mesh(new T.SphereGeometry(0.184, 32, 18), glass)
  bulb.scale.x = 0.42
  bulb.position.x = 0.615
  optics.add(lens, bulb)
  for (const h of [-0.4, -0.22, 0.22, 0.4]) {
    const ring = new T.Mesh(new T.TorusGeometry(0.506, 0.014, 8, 48), brass)
    ring.rotation.x = Math.PI / 2
    ring.position.y = h
    optics.add(ring)
  }
  const tex = document.createElement('canvas')
  tex.width = tex.height = 256
  const ctx = tex.getContext('2d')
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128)
  for (const [r, a] of [
    [0, 1],
    [0.1, 0.83],
    [0.25, 0.39],
    [0.5, 0.115],
    [1, 0],
  ])
    g.addColorStop(r, 'rgba(255,195,95,' + a + ')')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 256, 256)
  const halo = new T.Sprite(
    new T.SpriteMaterial({
      map: new T.CanvasTexture(tex),
      blending: T.AdditiveBlending,
      depthWrite: false,
    }),
  )
  halo.scale.setScalar(2.65)
  halo.position.x = 0.69
  optics.add(halo)

  // The plane faces the viewer along the beam axis. Its soft profile fades with distance.
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
    vertexShader: `varying vec2 st;
      void main(){st=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec2 st;
      void main(){
        float x=st.x;
        float y=abs(2.0*st.y-1.0)/(0.16+0.84*x);
        float edge=1.0-smoothstep(0.45,1.,y);
        float core=exp(-y*y*5.0);
        float light=(0.29*edge+0.6*core)*pow(1.-x,1.55);
        gl_FragColor=vec4(mix(vec3(1.,.79,.34),vec3(1.,.98,.78),core),light);
      }`,
  })
  const shaft = new T.Mesh(new T.PlaneGeometry(1, 1), material)
  scene.add(shaft)
  const aim = new T.Vector3(),
    view = new T.Vector3(),
    up = new T.Vector3(),
    normal = new T.Vector3(),
    basis = new T.Matrix4()
  return (lamp) => {
    shaft.visible = optics.visible = !!lamp?.visible
    if (!optics.visible) return
    optics.position.copy(lamp.position)
    optics.quaternion.copy(lamp.quaternion)
    optics.scale.copy(lamp.scale)
    aim.set(1, -0.17, 0).multiply(lamp.scale).applyQuaternion(lamp.quaternion).normalize()
    view.subVectors(camera.position, lamp.position).normalize()
    up.crossVectors(view, aim)
    if (up.lengthSq() < 1e-8) up.set(0, 1, 0)
    up.normalize()
    normal.crossVectors(aim, up).normalize()
    shaft.quaternion.setFromRotationMatrix(basis.makeBasis(aim, up, normal))
    shaft.scale.set(6.35, 2.12, 1).multiplyScalar(lamp.scale.x)
    shaft.position
      .set(0.65, 0, 0)
      .multiply(lamp.scale)
      .applyQuaternion(lamp.quaternion)
      .add(lamp.position)
      .addScaledVector(aim, shaft.scale.x / 2)
    halo.material.opacity = 0.75 + 0.65 * Math.pow(Math.max(0, aim.dot(view)), 12)
  }
}

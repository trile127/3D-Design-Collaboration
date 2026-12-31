"""Construct a new project from numeric mesh buffers inside a clean Blender process."""
import json
import math
import sys
import bpy
from mathutils import Matrix, Vector

def numbers(values, size, limit):
    if not isinstance(values, list) or len(values) != size:
        raise ValueError("invalid buffer size")
    if not all(type(x) in (int, float) and math.isfinite(x) and abs(x) <= limit for x in values):
        raise ValueError("invalid coordinate")
    return values

def triples(values):
    if not values or len(values) % 3:
        raise ValueError("expected triples")
    return list(zip(*[iter(values)] * 3))

def lighthouse(lamp, shader):
    # Use local coordinates so the lens and spot follow the lantern's rotation.
    def child(name, data):
        obj = bpy.data.objects.new(name, data)
        bpy.context.scene.collection.objects.link(obj)
        obj.parent = lamp
        obj["studio_optic"] = True
        obj.hide_select = True
        return obj

    def shell(name, profile, slope=0.0):
        mesh = bpy.data.meshes.new(name)
        obj = child(name, mesh)
        vertices, faces = [], []
        for x, radius in profile:
            for j in range(48):
                angle = math.tau * j / 48
                vertices.append((x, slope * (x - 0.65) + radius * math.cos(angle),
                                 radius * math.sin(angle)))
        for row in range(len(profile)-1):
            for j in range(48):
                a = row*48 + j
                b = row*48 + (j+1)%48
                faces.append((a, b, b+48, a+48))
        last = (len(profile)-1)*48
        faces.extend([tuple(reversed(range(48))), tuple(range(last,last+48))])
        mesh.from_pydata(vertices, [], faces)
        mesh.update()
        return obj

    shader.inputs["Emission"].default_value = (1.0, 0.4, 0.045, 1)
    shader.inputs["Emission Strength"].default_value = 1.5
    brass = bpy.data.materials.new("Brass")
    brass.diffuse_color = (0.83, 0.33, 0.045, 1)
    brass.metallic = 0.68
    housing = shell("Beacon reflector", [(0.41,0.26),(0.58,0.21),(0.6,0.24),(0.64,0.24)])
    housing.data.materials.append(brass)
    glass = bpy.data.materials.new("Fresnel lens")
    glass.diffuse_color = (1,0.92,0.56,1)
    glass.use_nodes = True
    bulb = glass.node_tree.nodes.get("Principled BSDF")
    bulb.inputs["Emission"].default_value = (1,0.78,0.32,1)
    bulb.inputs["Emission Strength"].default_value = 12
    lens = shell("Beacon lens", [(0.63,0.2),(0.665,0.18),(0.685,0.12),(0.695,0.035)])
    lens.data.materials.append(glass)

    spot = child("Rotating spotlight", bpy.data.lights.new("Beacon", "SPOT"))
    spot.location = (0.72,0,0)
    spot.rotation_euler = Vector((1,-0.17,0)).to_track_quat('-Z','Y').to_euler()
    spot.data.color = (1,0.76,0.37)
    spot.data.energy = 1250
    spot.data.spot_size = math.radians(19)
    spot.data.spot_blend = 0.65
    spot.data.shadow_soft_size = 0.07
    spot.hide_set(True)  # Hide the wire cone in solid view. The light still renders.

    # Lit mist makes the shaft visible from the side in a Cycles render.
    mist = shell("Beacon haze", [(0.68,0.16),(7,1.05)], -0.17)
    fog = bpy.data.materials.new("Golden haze")
    fog.use_nodes = True
    tree = fog.node_tree
    tree.nodes.remove(tree.nodes.get("Principled BSDF"))
    volume = tree.nodes.new("ShaderNodeVolumePrincipled")
    volume.inputs["Density"].default_value = 0.008
    volume.inputs["Emission Color"].default_value = (1,0.64,0.2,1)
    uv = tree.nodes.new("ShaderNodeTexCoord")
    split = tree.nodes.new("ShaderNodeSeparateXYZ")
    fade = tree.nodes.new("ShaderNodeMath")
    fade.operation = 'SUBTRACT'
    fade.inputs[0].default_value = 1
    power = tree.nodes.new("ShaderNodeMath")
    power.operation = 'POWER'
    power.inputs[1].default_value = 3
    strength = tree.nodes.new("ShaderNodeMath")
    strength.operation = 'MULTIPLY'
    strength.inputs[1].default_value = 4
    for source, dest in [(uv.outputs["Generated"],split.inputs[0]), (split.outputs[0],fade.inputs[1]),
                         (fade.outputs[0],power.inputs[0]),(power.outputs[0],strength.inputs[0]),
                         (strength.outputs[0],volume.inputs["Emission Strength"]),
                         (volume.outputs[0],tree.nodes.get("Material Output").inputs["Volume"])]:
        tree.links.new(source,dest)
    mist.data.materials.append(fog)
    mist.hide_set(True)

    # Blender Web's solid view cannot draw volumes. Show fine rays only in the viewport.
    rays = bpy.data.curves.new("Beam preview", "CURVE")
    rays.dimensions = '3D'
    rays.bevel_depth = 0.021
    rays.bevel_resolution = 1
    rays.materials.append(glass)
    for j in range(13):
        line = rays.splines.new("POLY")
        line.points.add(2)
        angle = j * 2.39996
        spread = math.sqrt(j / 13)
        length = 5.35 - spread * 2.35
        for point, t in zip(line.points, [0, 0.35, 1]):
            d = t * length
            radius = spread * (0.15 + d * 0.12)
            point.co = (0.675+d, -0.17*d+radius*math.cos(angle), radius*math.sin(angle), 1)
            point.radius = (1.65-1.62*t)*(1.2-0.55*spread)
    child("Light rays · preview", rays).hide_render = True


def convert(data):
    linked = isinstance(data, dict) and data.get("format") == "nexus-link-1"
    animated = isinstance(data, dict) and data.get("format") == "studio-animation-1"
    keys = data.get("keys", {}) if animated else {}
    if not isinstance(keys, dict) or len(keys) > 1024:
        raise ValueError("invalid keys")
    if linked or animated:
        data = data["objects"]
    if not isinstance(data, list) or not (0 if linked else 1) <= len(data) <= 256:
        raise ValueError("invalid object count")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    basis = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
    objects = {}
    total = 0
    for item in data:
        positions, indices = item["vertices"], item["indices"]
        total += len(positions) + len(indices)
        if total > 2400000:
            raise ValueError("scene too large")
        verts = triples(numbers(positions, len(positions), 10000))
        if not all(type(i) is int and 0 <= i < len(verts) for i in indices):
            raise ValueError("invalid face index")
        faces = triples(indices)
        name = str(item["name"])[:60]
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(verts, [], faces)
        mesh.validate()
        mesh.update()
        if "uvs" in item:
            uvs = numbers(item["uvs"], 2 * len(indices), 10000)
            if len(mesh.loops) != len(indices):
                raise ValueError("invalid UV topology")
            layer = mesh.uv_layers.new(name="UVMap")
            layer.data.foreach_set("uv", uvs)
            mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        if animated:
            objects[item["id"]] = obj
        if linked:
            obj["nexus_id"] = item["id"]
            obj["nexus_version"] = item["version"]
            obj.hide_viewport = item["hidden"]
        cols = numbers(item["matrix"], 16, 100000)
        obj.matrix_world = basis @ Matrix([cols[i:i+4] for i in range(0,16,4)]).transposed()
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        mat.diffuse_color = (*numbers(item["linearColor"], 3, 1), 1.0)
        shader = mat.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Base Color"].default_value = mat.diffuse_color
        for key, socket in (("roughness","Roughness"),("metalness","Metallic")):
            shader.inputs[socket].default_value = numbers([item[key]], 1, 1)[0]
        obj.data.materials.append(mat)
        if item.get("beacon") is True and item.get("id") == "lamp":
            lighthouse(obj, shader)
        if item.get("smooth") is True:
            for polygon in mesh.polygons:
                polygon.use_smooth = True
    scene = bpy.context.scene
    scene.render.fps = 24
    if animated:
        # Keep the axis conversion on a parent so a full turn stays a full turn.
        root = bpy.data.objects.new("Y up", None)
        scene.collection.objects.link(root)
        root.matrix_world = basis
        for address, pose in keys.items():
            target, bone, time = address.split("|")
            if bone or target not in objects:
                continue
            frame = int(time)
            if not 1 <= frame <= 10000:
                raise ValueError("invalid frame")
            obj = objects[target]
            obj.parent = root
            obj.location = numbers(pose["position"], 3, 10000)
            obj.rotation_mode = "ZYX"
            obj.rotation_euler = tuple(map(math.radians, numbers(pose["rotation"], 3, 10000)))
            obj.scale = numbers(pose["scale"], 3, 1000)
            for path in ("location", "rotation_euler", "scale"):
                obj.keyframe_insert(data_path=path, frame=frame)
            scene.frame_end = max(frame, scene.frame_end)
        for action in bpy.data.actions:
            for curve in action.fcurves:
                for point in curve.keyframe_points:
                    point.interpolation = 'LINEAR'
        scene.frame_set(1)
    bpy.context.view_layer.update()
    return objects


if __name__ == "__main__":
    convert(json.load(sys.stdin))
    bpy.ops.wm.save_as_mainfile(filepath=sys.argv[-1], compress=False)

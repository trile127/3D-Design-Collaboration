"""Construct a new project from numeric mesh buffers inside a clean Blender process."""
import json
import math
import sys
import bpy
from mathutils import Matrix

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

def convert(data):
    linked = isinstance(data, dict) and data.get("format") == "nexus-link-1"
    if linked:
        data = data["objects"]
    if not isinstance(data, list) or not (0 if linked else 1) <= len(data) <= 256:
        raise ValueError("invalid object count")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    basis = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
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
        if item.get("smooth") is True:
            for polygon in mesh.polygons:
                polygon.use_smooth = True
    bpy.ops.wm.save_as_mainfile(filepath=sys.argv[-1], compress=False)

convert(json.load(sys.stdin))
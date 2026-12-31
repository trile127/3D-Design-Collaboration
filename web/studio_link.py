"""Data-only Blender side of a single linked 3D-Design-Collaboration session, running inside Wasm.

Only this packaged script operates on Blender data. The browser exchanges
snapshots and receipts in the module's private filesystem, never source code.
"""
import bpy
import json
import os
import traceback
from array import array
from mathutils import Matrix

ROOT = "/tmp/studio-link"
os.makedirs(ROOT, exist_ok=True)
BASIS = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
# Undo and redo replace Blender's scene object. Keep its ID and read the
# current scene each time. A saved Python reference can become invalid.
SCENE_ID = bpy.context.scene.session_uid
base = {}       # Exact Blender values last accepted by the server
offered = {}    # Values captured in the preceding response, awaiting an ack
identity = {}
counter = 0
saved = False
closed = False


def write_file(name, data):
    path = ROOT + "/" + name
    with open(path + ".tmp", "w", encoding="utf-8") as handle:
        json.dump(data, handle, allow_nan=False, separators=(",", ":"))
    os.replace(path + ".tmp", path)


def shader_of(mat):
    if mat and mat.node_tree:
        return next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)


def read_material(obj):
    mat = obj.active_material
    shader = shader_of(mat)
    if shader:
        return (list(shader.inputs["Base Color"].default_value[:3]),
                shader.inputs["Roughness"].default_value, shader.inputs["Metallic"].default_value)
    if mat:
        return list(mat.diffuse_color[:3]), mat.roughness, mat.metallic
    return [0.6, 0.6, 0.6], 0.5, 0.0


def set_material(obj, data):
    mat = obj.active_material
    if mat is None:
        mat = bpy.data.materials.new(obj.name)
        mat.use_nodes = True
        obj.data.materials.append(mat)
        obj.active_material_index = len(obj.data.materials) - 1
    elif mat.users > 1:
        mat = mat.copy()
        obj.active_material = mat
    mat.diffuse_color = (*data["linearColor"], 1.0)
    mat.roughness = data["roughness"]
    mat.metallic = data["metalness"]
    shader = shader_of(mat)
    if shader:
        shader.inputs["Base Color"].default_value = mat.diffuse_color
        shader.inputs["Roughness"].default_value = data["roughness"]
        shader.inputs["Metallic"].default_value = data["metalness"]


def geometry(mesh):
    if not 3 <= len(mesh.vertices) <= 4096 or not 1 <= len(mesh.loop_triangles) <= 8192:
        raise ValueError("Mesh needs faces and at most 4096 vertices / 8192 triangles")
    vertices = array("f", [0]) * (len(mesh.vertices) * 3)
    indices = array("i", [0]) * (len(mesh.loop_triangles) * 3)
    mesh.vertices.foreach_get("co", vertices)
    mesh.loop_triangles.foreach_get("vertices", indices)
    # Active UVs are stored on polygon corners. Triangulation reuses those
    # corners in a different order, including along texture seams.
    uvs = None
    layer = mesh.uv_layers.active
    if layer:
        loops = array("i", [0]) * len(indices)
        mesh.loop_triangles.foreach_get("loops", loops)
        raw = array("f", [0]) * (2 * len(mesh.loops))
        layer.uv.foreach_get("vector", raw)
        uvs = array("f", (raw[2 * corner + d] for corner in loops for d in (0, 1)))
    return vertices, indices, uvs


def snapshot(obj):
    color, rough, metal = read_material(obj)
    return {"name": obj.name, "hidden": obj.hide_viewport or obj.hide_get(),
            "matrix": rest_matrices.get(obj.get("nexus_id"), [x for column in obj.matrix_world.col for x in column]),
            "linearColor": color, "roughness": rough, "metalness": metal,
            "mesh": geometry(obj.data)}


def world_matrix(data):
    cols = data["matrix"]
    return Matrix([cols[i:i+4] for i in range(0, 16, 4)]).transposed()


def update_object(key, data, obj, local=False):
    if data is None:
        if obj:
            bpy.data.objects.remove(obj, do_unlink=True)
        return None
    if "vertices" in data:
        mesh = bpy.data.meshes.new(data["name"])
        v, i = data["vertices"], data["indices"]
        mesh.from_pydata(list(zip(*[iter(v)] * 3)), [], list(zip(*[iter(i)] * 3)))
        mesh.validate()
        mesh.update()
        if "uvs" in data:
            if len(mesh.loops) * 2 != len(data["uvs"]):
                bpy.data.meshes.remove(mesh)
                raise ValueError("UVs do not match Blender triangle corners")
            layer = mesh.uv_layers.new(name="UVMap")
            layer.uv.foreach_set("vector", array("f", data["uvs"]))
            mesh.update()
        if data["smooth"]:
            for face in mesh.polygons:
                face.use_smooth = True
        if obj is None:
            obj = bpy.data.objects.new(data["name"], mesh)
            bpy.context.scene.collection.objects.link(obj)
        else:
            old = obj.data
            if obj.active_material:
                mesh.materials.append(obj.active_material)
            obj.data = mesh
            if old.users == 0:
                bpy.data.meshes.remove(old)
    if obj is None:
        raise ValueError("Missing Blender mesh")
    obj["nexus_id"] = key
    obj["nexus_version"] = data["version"]
    identity[key] = obj.session_uid
    if data.get("rename", True):
        obj.name = data["name"]
    matrix = world_matrix(data)
    obj.matrix_world = matrix if local else BASIS @ matrix
    if key in rest_matrices:
        rest_matrices[key] = [x for column in obj.matrix_world.col for x in column]
    if not data["hidden"] and obj.hide_get():
        obj.hide_set(False)
    obj.hide_viewport = data["hidden"]
    set_material(obj, data)
    return obj


def objects(prefix):
    global counter
    found = {}
    meshes = []
    for obj in list(bpy.context.scene.objects):
        if obj.get("studio_optic"):
            if not obj.parent:
                bpy.data.objects.remove(obj, do_unlink=True)
            else:
                obj.hide_viewport = obj.parent.hide_viewport or obj.parent.hide_get()
                obj.hide_render = obj.hide_viewport or obj.type == "CURVE"
        elif obj.type == "MESH":
            meshes.append(obj)
    # Duplicating a Blender object also duplicates all custom properties.
    # Prefer the previous owner of each ID, then assign fresh IDs to copies.
    meshes.sort(key=lambda obj: identity.get(obj.get("nexus_id")) != obj.session_uid)
    for obj in meshes:
        key = obj.get("nexus_id")
        if not isinstance(key, str) or key not in identity or key in found:
            counter += 1
            key = prefix + "-" + str(counter)
            obj["nexus_id"] = key
            obj["nexus_version"] = ""
        identity[key] = obj.session_uid
        found[key] = obj
    return found


# The Wasm build can abort when it reads a native undo file. Keep local
# changes as plain values instead. Never keep Blender objects between ticks.
observed = {}
past = []
future = []
versions = {}
MAX_HISTORY_BYTES = 32 * 1024 * 1024


def remember(current):
    step = {}
    cost = 0
    for key, now in current.items():
        previous = observed.get(key)
        if previous == now:
            continue
        if now and previous and now["mesh"] == previous["mesh"]:
            now["mesh"] = previous["mesh"]
        step[key] = (previous, now)
        for value in (previous, now):
            if value:
                cost += 512 + sum(len(a) * a.itemsize for a in value["mesh"] if a is not None)
        if now:
            observed[key] = now
        else:
            observed.pop(key, None)
    if step:
        future.clear()
        past.append((step, cost))
        while len(past) > 40 or sum(size for _, size in past) > MAX_HISTORY_BYTES:
            past.pop(0)


def restore(key, obj, value):
    if value is None:
        bpy.data.objects.remove(obj, do_unlink=True)
        return None
    old = observed.get(key)
    if not old or value["mesh"] != old["mesh"]:
        v, i, uv = value["mesh"]
        if old and i == old["mesh"][1] and len(v) == len(old["mesh"][0]) and uv == old["mesh"][2]:
            # Keep faces, modifiers and material slots when only vertices moved.
            obj.data.vertices.foreach_set("co", v)
            obj.data.update()
        else:
            data = dict(value, vertices=v, indices=i, smooth=False, version=versions.get(key, ""))
            if uv is not None:
                data["uvs"] = uv
            # Snapshots use Blender world coordinates. Network inputs use Y up.
            recreated = obj is None
            obj = update_object(key, data, obj, local=True)
            if recreated and not value["hidden"]:
                bpy.context.view_layer.update()
                obj.select_set(True)
                bpy.context.view_layer.objects.active = obj
            return obj
    if value["matrix"] != old["matrix"]:
        obj.matrix_world = world_matrix(value)
    if value["name"] != old["name"]:
        obj.name = value["name"]
    if value["hidden"] != old["hidden"]:
        obj.hide_viewport = value["hidden"]
        if not value["hidden"] and obj.hide_get():
            obj.hide_set(False)
    if any(value[k] != old[k] for k in ("linearColor", "roughness", "metalness")):
        set_material(obj, value)
    return obj


def history_action(action, found, current):
    redo = action == "redo"
    source, destination = (future, past) if redo else (past, future)
    if not source:
        return "No local changes to " + action
    step, cost = source[-1]
    # A collaborator may have changed one of these objects since we saved it.
    expected = 0 if redo else 1
    target = 1 if redo else 0
    if any(current.get(key) != pair[expected] for key, pair in step.items()):
        source.clear()
        return "The scene changed. Open History to review earlier versions."
    for key, pair in step.items():
        obj = restore(key, found.get(key), pair[target])
        if obj:
            found[key] = obj
        else:
            found.pop(key, None)
    bpy.context.view_layer.update()
    for key in step:
        current[key] = snapshot(found[key]) if key in found else None
        if current[key]:
            observed[key] = current[key]
        else:
            observed.pop(key, None)
        # Blender can round values when it applies a transform.
        before, after = step[key]
        step[key] = (before, current[key]) if redo else (current[key], after)
    source.pop()
    destination.append((step, cost))
    for area in bpy.context.screen.areas:
        area.tag_redraw()
    return ""


def poll_state(request):
    global saved, offered
    if bpy.context.scene is None or bpy.context.scene.session_uid != SCENE_ID:
        return {"paused": "Switch back to the linked Blender scene"}
    found = objects(request["prefix"])
    for receipt in request.get("receipts", []):
        key = receipt["id"]
        if key not in offered:
            raise ValueError("Missing local edit receipt")
        versions[key] = receipt["version"]
        now = offered[key]
        if now is None:
            base.pop(key, None)
        else:
            base[key] = now
            if key in found:
                found[key]["nexus_version"] = receipt["version"]
    active = bpy.context.view_layer.objects.active
    selected = active.get("nexus_id", "") if active and active.type == "MESH" else ""
    editing = {key for key, obj in found.items() if obj.mode != 'OBJECT'}
    # Capture a move once the user confirms it. A drag can span many polls.
    operators = getattr(bpy.context.window, "modal_operators", ())
    if any(op.bl_idname.startswith("TRANSFORM_OT_") for op in operators):
        editing.update(key for key, obj in found.items() if obj.select_get())
    # Check a second time immediately before applying remote data. The user
    # may have made a local edit while a network round trip was in flight.
    applied = []
    errors = {}
    for change in request.get("incoming", []):
        key = change["id"]
        if key in editing:
            continue
        obj = found.get(key)
        try:
            expected = offered if change.get("force") else base
            if (snapshot(obj) if obj else None) != expected.get(key):
                continue
            obj = update_object(key, change["object"], obj)
            if obj:
                found[key] = obj
            else:
                found.pop(key, None)
            applied.append(key)
        except Exception as err:
            errors[key] = str(err)
    if applied:
        bpy.context.view_layer.update()
        for key in applied:
            if key in found:
                base[key] = snapshot(found[key])
                observed[key] = base[key]
                versions[key] = found[key]["nexus_version"]
            else:
                base.pop(key, None)
                observed.pop(key, None)
            # Never let an old undo step overwrite an incoming edit.
            for stack in (past, future):
                for n in range(len(stack)-1, -1, -1):
                    if key in stack[n][0]:
                        del stack[:n+1]
                        break
        for area in bpy.context.screen.areas:
            area.tag_redraw()

    try:
        animation = sync_animation(request.get("animation"), found, editing, applied, selected)
    except Exception as error:
        animation = {"notice": "Animation · " + str(error)}
    current = {}
    for key in found.keys() | base.keys() | observed.keys():
        if key in editing or key in errors:
            continue
        try:
            current[key] = snapshot(found[key]) if key in found else None
        except Exception as err:
            errors[key] = str(err)

    remember(current)
    notice = ""
    action = request.get("history")
    if action in ("undo", "redo"):
        if bpy.context.mode != "OBJECT":
            notice = "Return to Object Mode to " + action
        elif editing:
            notice = "Finish the current edit before using " + action
        elif errors:
            notice = "Review unsupported objects before using undo."
        elif applied:
            notice = "The shared scene changed. Check it before using undo."
        else:
            notice = history_action(action, found, current)

    offered = {}
    changes = []
    for key, now in current.items():
        obj = found.get(key)
        try:
            before = base.get(key)
            if now == before:
                continue
            delta = None
            if now:
                delta = {k: v for k, v in now.items() if not before or before[k] != v}
                if "mesh" in delta:
                    v, i, uv = delta["mesh"]
                    delta["mesh"] = {"vertices": [round(x, 6) for x in v], "indices": list(i)}
                    if uv is not None:
                        delta["mesh"]["uvs"] = [round(x, 6) for x in uv]
            offered[key] = now
            changes.append({"id": key, "delta": delta})
        except Exception as err:
            errors[key] = (obj.name + " · " if obj else "") + str(err)
    reply = {"animation": animation, "notice": notice, "changes": changes, "applied": applied, "saved": saved, "errors": errors,
             "editing": list(editing), "selected": selected, "count": len(found)}
    saved = False
    return reply


def on_save(*_):
    global saved
    saved = True


def on_load(*_):
    global closed
    closed = True
    write_file("closed", True)


def tick():
    if closed:
        return None
    path = ROOT + "/request"
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as handle:
                request = json.load(handle)
            os.unlink(path)
            write_file("response", poll_state(request))
        except Exception as err:
            traceback.print_exc()
            write_file("response", {"failure": str(err)})
    return 0.1


try:
    bpy.context.view_layer.update()
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or obj.get("studio_optic"):
            continue
        key = obj["nexus_id"]
        if key in base:
            raise ValueError("Duplicate linked ID")
        identity[key] = obj.session_uid
        base[key] = snapshot(obj)
        observed[key] = base[key]
        versions[key] = obj["nexus_version"]
    if bpy.context.window and 'Layout' in bpy.data.workspaces:
        bpy.context.window.workspace = bpy.data.workspaces['Layout']
    bpy.app.handlers.save_post.append(on_save)
    bpy.app.handlers.load_pre.append(on_load)
    bpy.app.timers.register(tick, first_interval=0.1)
    bpy.app.timers.register(playback_tick, first_interval=0.1)
    write_file("ready", {"versions": versions})
except Exception as err:
    traceback.print_exc()
    write_file("ready", {"failure": str(err)})

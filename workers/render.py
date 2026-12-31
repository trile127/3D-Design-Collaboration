"""Render a PNG with the same camera for every frame in the job."""

import json
import sys
import bpy
from mathutils import Vector

sys.path.insert(0, "/app")
from export_blend import convert

job = json.load(sys.stdin)
job["format"] = "studio-animation-1"
objects = convert(job)
scene = bpy.context.scene
points = [obj.matrix_world @ Vector(p) for obj in objects.values() for p in obj.bound_box]
# Include the path in the camera bounds so the subject can leave its first position.
for address, pose in job.get("keys", {}).items():
    target, bone, _ = address.split("|")
    if not bone and target in objects:
        x, y, z = pose["position"]
        center = Vector((x, -z, y))
        radius = max(Vector(p).length for p in objects[target].bound_box) * max(pose["scale"])
        points.extend([center + Vector((r, r, r)) for r in (radius, -radius)])
low = Vector(tuple(min(p[i] for p in points) for i in range(3)))
high = Vector(tuple(max(p[i] for p in points) for i in range(3)))
center = (low + high) / 2
size = max((high - low).length, 0.1)
camera = bpy.data.objects.new("Render camera", bpy.data.cameras.new("Camera"))
scene.collection.objects.link(camera)
camera.location = center + Vector((0.9, -1.5, 0.85)) * size
camera.rotation_euler = (center - camera.location).to_track_quat('-Z', 'Y').to_euler()
camera.data.type = 'ORTHO'
camera.data.ortho_scale = size * 1.65
camera.data.clip_start = size * 0.01
camera.data.clip_end = size * 8
scene.camera = camera
for direction, power in [((0.4, 0.6, -1), 3.0), ((-1, -0.6, -0.4), 1.4)]:
    light = bpy.data.objects.new("Light", bpy.data.lights.new("Sun", "SUN"))
    scene.collection.objects.link(light)
    light.rotation_euler = Vector(direction).to_track_quat('-Z', 'Y').to_euler()
    light.data.energy = power
scene.world = bpy.data.worlds.new("World")
scene.world.color = (0.055, 0.06, 0.09)
scene.render.engine = "CYCLES"
scene.cycles.samples = 6
scene.cycles.use_denoising = False
scene.render.resolution_x = 640
scene.render.resolution_y = 360
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = sys.argv[-1]
scene.frame_set(job["frame"])
bpy.ops.render.render(write_still=True)
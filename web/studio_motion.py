"""Blender timeline bridge. The image places this before studio_link.py."""
import math
import time
from mathutils import Euler

# Keep plain values between timer calls. Blender may dispose of its RNA objects.
rest_matrices = {}
sent_tracks = {}
actual_tracks = {}
last_clock = None
active_branch = None
motion_keys = {}
retry_tracks = set()
playback = None
native_playing = False


def playback_tick():
    # Advance the viewport between network checks. Use elapsed time to avoid drift.
    if closed:
        return None
    if playback and not native_playing:
        scene = bpy.context.scene
        if scene and scene.session_uid == SCENE_ID:
            start, first, end = playback
            frame = (first - 1 + int((time.monotonic() - start) * 24)) % end + 1
            if frame != scene.frame_current:
                scene.frame_set(frame)
    return 1 / 24 if playback else 0.1


def curves(owner):
    data = owner.animation_data
    if not data or not data.action:
        return []
    action = data.action
    if hasattr(action, "layers"):
        return [(bag.fcurves, curve) for layer in action.layers
                for strip in layer.strips for bag in strip.channelbags
                if bag.slot_handle == data.action_slot_handle for curve in bag.fcurves]
    return [(action.fcurves, c) for c in action.fcurves]


def subject(obj, bone):
    if not bone:
        return obj, obj
    rig = obj.find_armature()
    return (rig, rig.pose.bones.get(bone)) if rig and rig.pose else (None, None)


def paths(node):
    return {node.path_from_id(p): p for p in ("location", "rotation_euler", "scale")}


def pose_values(location, angles, scale, mode, bone):
    # Blender's ZYX Euler order matches the editor's intrinsic XYZ rotation.
    angles = angles if mode == 'ZYX' else Euler(angles, mode).to_matrix().to_euler('ZYX')
    x, y, z = location
    a, b, c = map(math.degrees, angles)
    def clean(values):
        return [round(v, 5) for v in values]
    return {"position": clean(location if bone else (x, z, -y)),
            "rotation": clean((a, b, c) if bone else (a - 90, b, c)),
            "scale": clean(scale)}


def current_pose(node, bone):
    if node.rotation_mode in {'AXIS_ANGLE', 'QUATERNION'}:
        angles = node.matrix_basis.to_euler('ZYX')
        return pose_values(node.location, angles, node.scale, 'ZYX', bone)
    return pose_values(node.location, node.rotation_euler, node.scale, node.rotation_mode, bone)


def read_track(owner, node, bone):
    if not owner.animation_data or not owner.animation_data.action:
        return {}
    mapping = paths(node)
    relevant = [c for _, c in curves(owner) if c.data_path in mapping and c.array_index < 3]
    frames = {round(point.co.x) for c in relevant for point in c.keyframe_points
              if 1 <= point.co.x <= 10000}
    if len(frames) > 1024:
        raise ValueError("Use at most 1,024 keyframes per branch")
    result = {}
    for frame in frames:
        values = {k: list(getattr(node, k)) for k in mapping.values()}
        for c in relevant:
            values[mapping[c.data_path]][c.array_index] = c.evaluate(frame)
        mode = node.rotation_mode
        if mode in {'AXIS_ANGLE', 'QUATERNION'}:
            raise ValueError("Use Euler rotation for shared animation")
        result[frame] = pose_values(values["location"], values["rotation_euler"],
                                    values["scale"], mode, bone)
    return result


def replace_keys(owner, node, bone, track):
    mapping = paths(node)
    if owner.animation_data and owner.animation_data.action:
        if owner.animation_data.action.users > 1:
            raise ValueError("Make the Blender action single-user before syncing")
        for collection, c in curves(owner):
            if c.data_path in mapping:
                collection.remove(c)
    if not track:
        return
    node.rotation_mode = 'ZYX'
    for frame, pose in sorted(track.items()):
        x, y, z = pose["position"]
        a, b, c = pose["rotation"]
        node.location = (x, y, z) if bone else (x, -z, y)
        node.rotation_euler = tuple(map(math.radians, (a, b, c) if bone else (a+90, b, c)))
        node.scale = pose["scale"]
        for prop in mapping.values():
            node.keyframe_insert(data_path=prop, frame=frame)
    for _, curve in curves(owner):
        if curve.data_path in mapping:
            for point in curve.keyframe_points:
                point.interpolation = 'LINEAR'


def sync_animation(packet, found, editing, applied, selected):
    global last_clock, active_branch, motion_keys, playback, native_playing
    if not packet:
        return {}
    scene = bpy.context.scene
    result = {"pose": {}, "changes": {}}
    changed = False
    incoming = packet.get("keys")
    switch = active_branch is not None and active_branch != packet["branch"]
    active_branch = packet["branch"]
    if incoming is not None:
        motion_keys = {}
        for address, pose in incoming.items():
            key, bone, frame = address.split("|")
            motion_keys.setdefault((key, bone), {})[int(frame)] = pose
    tracks = set(motion_keys) | set(sent_tracks)
    # If a deleted object returns, attach its animation to the new mesh.
    for track in list(tracks):
        if track[0] not in found:
            actual_tracks.pop(track, None)
            sent_tracks.pop(track, None)
            retry_tracks.add(track)
    retry_tracks.intersection_update(tracks)
    for key, obj in found.items():
        if obj.animation_data and obj.animation_data.action:
            tracks.add((key, ""))
        rig = obj.find_armature()
        if rig and rig.pose:
            for pb in rig.pose.bones:
                if getattr(pb, "select", getattr(pb.bone, "select", False)):
                    result["pose"][key+"|"+pb.name] = current_pose(pb, True)
                if rig.animation_data and rig.animation_data.action:
                    tracks.add((key, pb.name))
    for key in set(rest_matrices) - set(found):
        rest_matrices.pop(key)
    for track in tracks:
        key, bone = track
        obj = found.get(key)
        if not obj or key in editing:
            retry_tracks.add(track)
            continue
        owner, node = subject(obj, bone)
        if not node:
            retry_tracks.add(track)
            result["notice"] = "Link a local rig with bone " + bone + " to see its pose"
            continue
        try:
            target = motion_keys.get(track, {})
            previous = sent_tracks.get(track, {})
            actual = read_track(owner, node, bone)
            observed = actual_tracks.get(track, {})
            if not bone and (target or actual) and key not in rest_matrices:
                rest_matrices[key] = base.get(key, {}).get("matrix", [x for col in obj.matrix_world.col for x in col])
            if (incoming is not None and (target != previous or switch or packet.get("reset"))) or track in retry_tracks:
                retry_tracks.discard(track)
                pending = {}
                if actual != observed and actual != target and not switch and not packet.get("reset"):
                    # Preserve a local edit to another frame during a remote update.
                    # Overlapping edits always keep the shared value.
                    for frame in set(actual) | set(observed):
                        if actual.get(frame) == observed.get(frame) or actual.get(frame) == target.get(frame):
                            continue
                        if target.get(frame) != previous.get(frame):
                            result["notice"] = "This key changed elsewhere. Review the saved version."
                        else:
                            pending[frame] = actual.get(frame)
                combined = dict(target)
                for frame, value in pending.items():
                    if value is None:
                        combined.pop(frame, None)
                    else:
                        combined[frame] = value
                if actual != combined:
                    replace_keys(owner, node, bone, combined)
                    changed = True
                actual = read_track(owner, node, bone)
                actual_tracks[track] = dict(actual)
                for frame, value in pending.items():
                    if frame in target:
                        actual_tracks[track][frame] = target[frame]
                    else:
                        actual_tracks[track].pop(frame, None)
                    result["changes"][key+"|"+bone+"|"+str(frame)] = value
                sent_tracks[track] = target
                if not target and not pending:
                    if bone:
                        node.matrix_basis = Matrix.Identity(4)
                    elif key in rest_matrices:
                        obj.matrix_world = world_matrix({"matrix": rest_matrices.pop(key)})
                    actual_tracks.pop(track, None)
                    sent_tracks.pop(track, None)
            elif actual != observed:
                for frame in set(actual) | set(observed):
                    if actual.get(frame) != observed.get(frame):
                        result["changes"][key+"|"+bone+"|"+str(frame)] = actual.get(frame)
        except Exception as error:
            result["notice"] = "Animation · " + str(error)
    if selected in found:
        result["pose"][selected+"|"] = current_pose(found[selected], False)
    local = (scene.frame_current, scene.frame_end)
    remote = (packet["frame"], packet["end"])
    playing_here = bool(bpy.context.screen and bpy.context.screen.is_animation_playing)
    if packet["seek"] and playing_here and not packet["playing"]:
        bpy.ops.screen.animation_cancel(restore_frame=False)
        playing_here = False
    if packet["playing"] and not editing and not playing_here:
        playback = (time.monotonic(), packet["frame"], packet["end"])
    else:
        playback = None
    if playing_here != native_playing and not packet["seek"]:
        result["seek"] = max(1, min(10000, local[0]))
        result["end"] = min(10000, max(result["seek"], local[1]))
        result["playing"] = playing_here
    elif not packet["seek"] and not packet["playing"] and last_clock and local != last_clock:
        result["seek"] = max(1, min(10000, local[0]))
        result["end"] = min(10000, max(result["seek"], local[1]))
    elif not editing and not playing_here and (changed or remote != local or any(k in rest_matrices for k in applied)):
        scene.frame_end = packet["end"]
        scene.frame_set(packet["frame"])
        for area in bpy.context.screen.areas:
            area.tag_redraw()
    native_playing = playing_here
    last_clock = (scene.frame_current, scene.frame_end)
    return result
# Animate a shared scene

[Start the app](../README.md) · [Review agent changes](agents.md) · [Run workers on Kubernetes](../charts/3d-design-collaboration/README.md)

Open **Animation & tools** at the bottom of Blender Web or in the GPUI viewport. If a proposal is waiting, the button shows **Review** and a count. Choose **Animate** to open the timeline.

![The animation panel at frame 13, halfway between the first two roof positions](animation.png)

In this example the lantern roof rises from frame 1 to frame 25 and returns at frame 49. The raised roof shows the pose at frame 13.

## Watch the lighthouse turn

Open [Beacon Point in GPUI](http://localhost:8787/?scene=beacon-point) or [Blender Web](http://localhost:8787/native/?scene=beacon-point). On a new timeline, click **Add beacon animation** to save five keyframes for **Lantern**. This button appears only on **main** before the first animation edit.

For a private preview, click **Dusk preview** next to **Play beacon** in Blender Web or beside **Perspective** in GPUI. The preview uses saved scene objects and the current branch’s object keyframes. In Blender Web, sync any changes you want to see first.

- Drag to orbit the island. Scroll to zoom. **Reset view** returns to the moving camera.
- Drag the slider to pause on a frame. Click **Play** to continue. If you use reduced motion, playback starts paused.
- Click **Close** or press **Esc**. Playback in the preview leaves the shared timeline alone. The sky and moving water appear only in the preview.

To play together, click **Play beacon** at the bottom of the editor. This starts the shared timeline for everyone in the room. The roof stays in place while the lens and light turn. The default loop lasts 250 frames at 24 frames per second. Click **Pause beacon** to stop.

GPUI shows a glowing beam. Blender Web shows thin rays in solid view. To keep the spotlight and the animation, choose **Animation & tools → Render → Save animated .blend**. Render with Cycles to see the light in the mist.

## Make a cube move

1. Open [a practice scene in GPUI](http://localhost:8787/?scene=motion-lab). Choose **Add → Cube**. Wait for **Synced**.
2. Open the [same scene in Blender](http://localhost:8787/native/?scene=motion-lab). Click **Launch Blender**. Keep both windows visible.
3. In GPUI, choose **Animation & tools → Animate**. Select the cube under **Object**. Leave **Bone name** blank.
4. At frame 1, set the first **Position** field (X) to 0. Click **Set key**. A diamond marks the frame.
5. Enter 25 in **Frame** and press **Tab**. Set X to 4 and click **Set key**.
6. Go to frame 13. The cube should be at X = 2 in both windows. Set **End** to 25 and click **Play**. Click **Pause** to edit.

A keyframe saves the position, rotation and scale at one frame. The editor moves in a straight line between values. Before the first key and after the last one, it holds the closest pose. Use **Delete key** to remove the current frame. Removing the last key returns the object to its saved scene transform.

The room shares one playhead at 24 frames per second. Everyone sees a seek, play or pause. Each person can choose a different branch. The playhead and playback range are temporary. Keyframes and branches survive a restart.

## Edit in Blender

- **Set key** in the panel sends a change immediately, even when **Live sync** is off.
- For Blender’s own timeline, use Euler rotation and whole frames. Insert position, rotation and scale keys. Use **Sync now** or turn on **Live sync**. Blender and GPUI exchange the full pose for each keyed frame.
- To record a new pose on a keyed object, move the object and insert a key. You can also choose **Use selection → Read pose → Set key**. A move without a key may disappear when the playhead moves.
- In GPUI, dragging a keyed object with the transform handles sets a key at the current frame. The inspector edits the underlying scene. Use the animation panel for precise key values.
- In the panel, X, Y and Z run left to right. Y points up. Rotations use degrees. Scale must stay between 0.001 and 1,000 on each axis.

**Save a local .blend copy before linking complex animation.** Shared tracks use linear interpolation. They cannot preserve custom curve handles, drivers, constraints, quaternion tracks or layered actions. Use a separate action for each object. The animation versions below cover the supported tracks. Scene history covers the mesh and its base transform.

## Reserve a bone or a range

Choose an object. For a bone, enter its exact name, such as `Arm.L`. Each Blender session needs a matching local armature attached to the same shared mesh. The panel stores the bone’s local pose. It does not copy the rig, weights or constraints. GPUI can edit the numbers. Check the resulting deformation in Blender.

- Choose **Lock whole track** to reserve frames 1–10,000 for this object track or bone.
- For a shorter reservation, enter **First** and **Last**, then click **Lock range**. Both ends count.
- Use `*` in **Bone name** when reserving every track on the object. Clear it before adding keys.
- Click **Release** when you finish. A tab holds one animation reservation. A new reservation replaces the old one. An active tab renews it. If the connection fails, the reservation expires within 12 seconds.

For example, if you reserve `Arm.L` on frames 10–20, another person can edit `Arm.R` at frame 15 or `Arm.L` at frame 21. They cannot merge changes into your reserved keys or delete the object. If they try to change a locked key in Blender, the editor reloads the shared value. Make a branch first to keep an alternative.

## Try another take and merge it

1. Select **main** under **Animate**. In **Versions**, name a revision, such as `Before jump`. This gives you a point to return to.
2. Enter `jump` and click **Create branch**. Under **Animate**, switch to **jump**. Check the name before you set a key.
3. Add or delete keys. Only the animation tracks belong to a branch. Mesh, material and object edits still affect everyone.
4. Switch back to **main**. In **Versions**, select **jump** as the source. Click **Merge into current**.
5. If both branches changed the same key, compare the values. **Keep current** or **Take incoming** applies to all listed conflicts. Other edits still merge. **Cancel** leaves both branches unchanged.

**Inspect revision** shows the keys as they were when that revision was saved. **Restore** copies those values onto the current branch in a new revision. It can replace keys across the entire branch. Earlier revisions remain available. **Older revisions** loads another 50 entries.

Use 1–40 lowercase letters, digits or hyphens in a branch name. Each scene supports up to 12 branches, 1,024 keys per branch and 4,096 keys in total. The timeline needs a connection. Recheck the latest version after a disconnect.

## Run Python on a copy

Open **Python** and choose **Run Python**. The input is a dictionary named `scene`. It contains `objects` indexed by ID, `keys` for the selected branch and the current `frame`. A key address has the form `objectID|boneName|frame`. An object track leaves the bone name empty.

~~~python
for object_id, obj in scene["objects"].items():
    print(obj["name"], object_id, obj["position"])
~~~

To propose a change, print one JSON object with an existing ID and the fields to change.

~~~python
import json
object_id = next(iter(scene["objects"]))
print(json.dumps({"id": object_id, "color": "#d86f34"}))
~~~

Click **Send for review**. Open **Review** to compare both versions. **Approve change** saves the edit if the object is still current. **Reject** discards the proposal. Ordinary printed output never changes the scene.

Each request starts a fresh Python 3.12 WebAssembly instance. It receives the submitted copy. It has no access to Blender’s `bpy` module, host files, network sockets, environment settings or packages you installed on your computer. Scripts have a 16,384-character limit. Each request can contain 1 MiB of JSON. Guest memory is limited to 128 MiB. Standard output and errors must each stay below 64 KiB. The worker stops long runs after six seconds or earlier when they reach their CPU or instruction limit.

## Export or render

Wait for **Synced**, then open **Render**.

- **Save animated .blend** downloads the visible meshes and their object transform keys for the selected branch. It does not include local rigs. Use Blender’s own save command to keep the rig in your current tab.
- Choose a first and last frame and click **Render frames**. A job accepts 1–120 consecutive frames. Each worker renders one frame at a time. The panel shows a preview and a download link for each finished PNG. Leave the workers running if you close the tab.
- The preview uses a fixed camera, two lights and Blender Cycles on the CPU. Each PNG measures 640 × 360 pixels. It uses the submitted object poses and basic materials. It does not render local bone deformation, textures or custom lighting.

The browser remembers the ten most recent jobs for this scene on this device. The queue keeps up to 32 jobs and 720 frames. Download your files within 24 hours. The queue removes expired jobs on the next request. If a frame fails three times, check the renderer logs and submit a shorter range.

To run two render workers under Docker Compose, use `docker compose up -d --scale renderer=2`. The [Helm chart](../charts/3d-design-collaboration/README.md) starts two by default.

# 3D-Design-Collaboration

Edit a shared 3D scene in your browser. Use Blender Web for modeling or the GPUI editor for quick changes. Both open the same scene. You can invite people and AI agents.

[Start on your computer](#start-on-your-computer) · [Animate and render](docs/animation.md) · [View history](#save-a-checkpoint-or-view-an-earlier-version) · [Connect an agent](docs/agents.md) · [Use Kubernetes](charts/3d-design-collaboration/README.md) · [How it works](architecture.md)

## Start on your computer

If you already have scenes, [keep your existing database](#keep-existing-scenes-when-upgrading) before you start.

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/). Start it and wait for the engine to run. On Windows, choose Linux containers. On Linux, you can also use Docker Engine with Compose v2.
2. Unzip the project. Open a terminal in the folder that contains `compose.yaml`.
3. Run these commands. The first build downloads several gigabytes. Docker installs the tools, including Blender.

~~~sh
docker version
docker compose version
docker compose up --build -d
docker compose ps
~~~

4. Open [Beacon Point in Blender Web](http://localhost:8787/native/?scene=beacon-point) and click **Launch Blender**. Use desktop Chrome or Edge with graphics acceleration and WebGPU.
5. On a new installation, click **Add beacon animation** on the bottom bar. Choose **Dusk preview** to watch the lighthouse on your own. Choose **Play beacon** to start the shared timeline for everyone in the room. The lantern turns once every 10.4 seconds. Click **Pause beacon** before editing.
6. Move an object. Click **Sync now** and wait for **Synced**. Open [the same scene in GPUI](http://localhost:8787/?scene=beacon-point) to see the change and the glowing beam.

If Blender cannot start, use GPUI. It needs WebGL2. Select **Signal red** in the object list and choose a color under **Material**. GPUI saves your changes automatically.

![The Beacon Point lighthouse with a rotating beam over the water at dusk](docs/dusk.png)

Drag to orbit the island and scroll to zoom. Click **Close** or press **Esc** to return to the editor.

![3D-Design-Collaboration editing the 88-object Beacon Point lighthouse scene](docs/studio.png)

## What you can do

| Task | Where to start |
| --- | --- |
| Save and review an earlier scene | [History → Save checkpoint](#save-a-checkpoint-or-view-an-earlier-version) |
| Share keyframes and a playhead | [Animation & tools → Animate](docs/animation.md#make-a-cube-move) |
| Reserve one bone or a frame range | [Animate → Reserve frames](docs/animation.md#reserve-a-bone-or-a-range) |
| Run Python on a copy of the scene | [Python → Run Python](docs/animation.md#run-python-on-a-copy) |
| Compare an agent’s proposed change with the original | [Review → Approve change or Reject](docs/agents.md) |
| Render a PNG sequence across workers | [Render → Render frames](docs/animation.md#export-or-render) |
| Make an alternative animation, merge it or restore a revision | [Versions → Create branch](docs/animation.md#try-another-take-and-merge-it) |

In Blender Web, look for **Animation & tools** along the bottom. In GPUI, look in the lower left of the viewport. If you see **Review (1) · Animation**, a proposal is waiting. The separate **Review** button next to **Sync now** handles conflicting object edits.

## Keep existing scenes when upgrading

Keep your previous `.env` file, database password, port and Docker Compose project name. Versions before 0.4 used `nexus` by default. If you used that name, keep `COMPOSE_PROJECT_NAME=nexus` in `.env`. New installations use `3d-design-collaboration`.

Save open files, then run `docker compose up --build -d`. Reload each editor tab. Run `docker compose build agent` if you use the local agent. Version 0.7 requires approval for MCP object changes. Update your agent command to use the new image. The upgrade adds tables for animation and proposals. It keeps the existing scene history. **Do not run `docker compose down -v`. It deletes the database volume.**

## Collaborate in Blender directly

Click **Copy scene link**. Send the link to someone who can reach your server. Each person can move their own camera. To start an empty scene, change `beacon-point` in the URL to a new name. Use 1–40 lowercase letters, digits or hyphens.

![Location of the purple Sync now button](docs/sync-now.png)

| Control | When to use it |
| --- | --- |
| **Sync now** | Send your changes without downloading a file. Finish mesh edits by pressing **Tab** to return to Object Mode first. |
| **Ctrl+S** | Save a .blend file and request a sync. Check for **Synced** before you close the tab. |
| **Live sync** | Send changes after a short pause. This starts off. You still receive changes from others while it is off. |
| **Review** | Check a conflict. **Save as copy** keeps your work in another object. **Use shared version** discards your local change. |
| **History** | Name a revision or open a saved version. |
| **Connect AI** | Copy the scene’s MCP address or Docker command for your AI client. |
| **Animation & tools** | Edit animation, review proposals, run Python and render. |

To open Blender from GPUI, wait for **Synced**, then choose **Open in Blender**. On smaller screens, use **Export → Open in browser Blender**. Allow the new tab and click **Launch Blender**. You can close GPUI once Blender connects.

### Undo an edit in linked Blender

1. Finish your move or return to **Object Mode** with **Tab**.
2. Press **Ctrl+Z** to undo or **Ctrl+Shift+Z** to redo. On a Mac, use **Command** in place of **Ctrl**. Use the keyboard shortcuts here. Blender’s **Edit → Undo** menu can still crash the browser build.
3. With **Live sync** on, wait for **Synced**. With it off, click **Sync now** when you want others to see your changes.

The tab remembers up to 40 recent sets of changes to shared mesh objects. Changes made between two checks count as one step. Undo can bring back a deleted mesh. It cannot recover every Blender detail, such as a rig or animation. Save a .blend file before making changes you may need to reverse. Closing the tab clears the undo list. Use **History** to see saved revisions.

**If you see “corrupted its heap memory area (address zero)”**, reopen the shared link and click **Launch Blender**. This loads the latest shared version. Changes that never reached the server may be lost. If an older tab still responds, save your work before reloading it.

The [standalone launcher](http://localhost:8787/native/) has no scene link. Opening a downloaded .blend file also ends the link. These shortcuts use Blender’s own undo system outside a linked scene.

![Linked Blender with the 88-mesh sample in Layout](docs/blender.png)

## Try collaboration in two minutes

Open one scene in two browser windows. In GPUI, select a cube and click its position value. Leave the field open. In the second window, try to move the same cube.

The first editor reserves the whole object for eight seconds and renews the reservation while you edit. Other people can work on different objects. If two people save changes to the same version at once, the server accepts one. The other person can review their work. Split a model into separate objects if you want to edit different parts at the same time.

### Share beyond this computer

**Keep the app on a private network.** Anyone who can reach the gateway can edit scenes and request exports. The optional agent token protects only the MCP HTTP address.

`localhost` means the computer you are using. To connect to a shared server through SSH, replace the user and host below. Keep the terminal open and visit `http://localhost:8787`. For direct access over a network, use HTTPS and secure WebSockets.

~~~sh
ssh -N -L 8787:127.0.0.1:8787 user@your-studio-host
~~~

## Save a checkpoint or view an earlier version

The server saves every change it accepts. You can name a revision so you can find it later. Everyone in the scene can see that name.

**In [Blender Web](http://localhost:8787/native/?scene=beacon-point)**

1. Click **Sync now** and wait for **Synced**. Resolve any conflicts first.
2. Click **History** next to **Copy scene link**. Enter a name such as “Roof before paint” and click **Save checkpoint**.
3. Select any revision to review it in a new editor tab. The list shows the newest changes first. Each entry includes the author and your local date and time. Choose **Show older changes** for more.
4. Close the preview to return to Blender. **Back to live** shows the current scene in the editor. Neither action changes anyone’s work.

**In [the GPUI editor](http://localhost:8787/)**, press **H**. Pick a saved revision from the list, drag the slider or click **Play**. Choose **Save checkpoint** at the latest revision. If the button is unavailable, return to the latest revision and wait for the editor to finish saving.

A scene checkpoint covers saved objects. **Animation & tools → Versions** keeps animation history separately. Save your local .blend file to keep rigs and other Blender details. Reviewing scene history leaves the live version unchanged.

## Controls

These shortcuts apply to GPUI. Blender has its own shortcuts.

| Action | Mouse or keyboard |
| --- | --- |
| Look around | Drag empty space to orbit, right-drag to pan, wheel to zoom |
| Find your object | Click a mesh or its row, then **F** to frame it. **Home** restores the camera. |
| Change a transform | **Q** select, **W** move, **E** rotate, **R** scale. Drag a colored handle or click an inspector value. |
| Align precisely | **S** snap, **G** grid, **Z** wireframe. Snap steps are 0.25 units, 15 degrees and 0.1 scale. |
| Edit objects | **A** add, **Ctrl+D** duplicate, **Delete** remove, eye icon to hide |
| Undo or redo | **Ctrl+Z** or **Ctrl+Shift+Z**. Use Command on macOS. Outdated undo steps are skipped. |
| Review | **H** toggles history, **Play** replays edits, **Save checkpoint** names the latest revision. **?** opens help. |

### Add an AI collaborator

![Run the first Rust agent in four steps](docs/diagrams/first-edit.svg)

Open [agent-lab](http://localhost:8787/native/?scene=agent-lab). Start Blender, then run these commands from the project folder.

~~~sh
docker compose build agent
docker compose run --rm --no-deps agent --scene agent-lab --name StudioBot --demo
~~~

Open **Review (1) · Animation**. Compare the proposed sphere with the current scene and choose **Approve change**. A purple sphere called **Agent marker** should appear. Choose **Reject** to leave the scene unchanged. The demo uses a fixed command. To use a model, follow the [agent guide](docs/agents.md).

## Choose a file format

| Export | Use it for | What it contains |
| --- | --- | --- |
| `.blend` | Continue modeling in Blender | Visible meshes, basic materials and object transform keys from the current branch. Scene history exports use the saved static pose. |
| `.glb` | A glTF-compatible viewer or game engine | Visible meshes, transforms and materials in one binary file |
| `.obj` | Geometry interchange | Visible mesh geometry without a material library |
| `.json` | Copy objects into another scene | Object properties, including hidden objects. History and locks stay with the original scene. |

In GPUI, choose **Import** to load [the sample scene](docs/Beacon-Point.json). Each import creates new objects. Use an empty scene to avoid duplicates.

- GPUI accepts its own JSON format only, up to 256 objects and 1 MiB per file.
- Blender export accepts up to 256 visible meshes and 16 MiB per request. A linked project also counts hidden meshes.
- Each shared mesh can have up to 4,096 vertices, 8,192 triangles and 380 KiB of geometry. Split large meshes. Apply negative scales and any modifiers you want others to see.
- The app shares names, transforms, visibility, triangles, one UV map, basic materials and [supported keyframes](docs/animation.md). Save a local .blend file for textures, extra UV maps, shader graphs, rigs, custom animation curves, lights and cameras.

## Stop, resume and back up

Run the first command to stop the app. Run the second when you want to use it again.

~~~sh
docker compose stop
docker compose start
~~~

`docker compose down` removes containers but keeps the database volume. Run `docker compose up -d` to start again. Back up the `boards` volume to preserve scene and animation history. The `frames` volume holds temporary render jobs. A JSON export only copies the scene.

GPUI keeps unsent edits in browser storage. When you reconnect, wait for **Synced** and review **Conflicts**. In Blender, keep the tab open until sync finishes.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| Cannot connect to the Docker daemon | Start Docker Desktop and wait for its engine to be ready. Check `docker version` again. |
| Port 8787 is occupied | Edit `.env` or copy `.env.example` if the file is missing. Change `STUDIO_PORT` to `8790`, run `docker compose up -d` and open `http://localhost:8790`. |
| Offline after startup | Check [readiness](http://localhost:8787/readyz) for HTTP 200, then run `docker compose logs --tail=60 gateway rooms surreal`. Retain the original database password for an existing volume. |
| Empty viewport | Use a desktop browser with WebGL2, graphics acceleration and site storage enabled. Reload. If only Blender fails, use the desktop export. |
| Storage error | Keep the tab open and export JSON. Check available site storage. A server restore with a different log can also cause this error. Compare with a private window before clearing local data. |
| Blender is busy | Each gateway handles one conversion at a time. Wait a few seconds and retry or use GLB. |
| Browser runtime fetch blocked | Use the smaller build below. The main editor and desktop `.blend` exporter remain available. |

If the Blender Web download fails, build the smaller version. You can still use GPUI and export .blend files.

~~~sh
docker compose build --build-arg WITH_BLENDER_WEB=0 rooms python queue renderer
docker compose up -d --no-build
~~~

## Verify the project

Use a test installation. These checks create scenes. The browser test goes offline on purpose.

~~~sh
docker build --target test .
docker compose run --rm --no-deps smoke
docker compose build agent
docker compose run --rm --no-deps --build browser
~~~

With Node 24, run `node tests/scene.mjs` to test conflicting edits and export. To check saved history, run `node tests/checkpoints.mjs`. Restart the test room service. Run `node tests/checkpoints.mjs SCENE_ID --verify` with the ID printed by the first command.

For HTTP tools, set `STUDIO_MCP_TOKEN` in the test `.env` and leave `STUDIO_MCP_SCENE` empty. Run `node --env-file=.env tests/mcp.mjs`.

To verify animation history, use a new test scene. Start two render workers for the distribution test.

~~~sh
docker compose up -d --scale renderer=2
node tests/motion.mjs
node tests/workers.mjs
~~~

The motion test prints its scene ID. Restart the test room service and run `node tests/motion.mjs SCENE_ID --verify` with that ID. This also checks that a pending proposal survives a restart.

### Optional WebGPU test

Use Edge with WebGPU on a desktop. Set `CHANNEL=chrome` to use Chrome.

~~~sh
npm install --prefix tests --no-save --package-lock=false playwright-core
node tests/blender.cjs
node tests/blender.cjs --direct
node tests/animation.cjs
node tests/beacon.cjs
~~~

Run `node tests/undo.cjs` for manual sync. Run `node tests/undo.cjs --live` to check undo and redo with Live sync on. The test uses a separate copy of the lighthouse scene. Run `node tests/history.cjs SCENE_ID` on the verified checkpoint scene to review an earlier revision. For a two-tab test with an HTTP agent, run `node --env-file=.env tests/blender.cjs --direct --mcp`.

## Blender Web credits

The browser uses [Blender Web by PuterLabs](https://developer.puter.com/labs/blender-web/) through [HeyPuter](https://github.com/HeyPuter/blender-wasm) and [bgrubbs1’s browser build](https://github.com/bgrubbs1/blender/tree/d340776fcc58f104a031488f3c6557e62d9f3cd8/native). This port is experimental. Some extensions need Python modules that the browser build lacks. See [architecture and licenses](architecture.md#third-party-runtimes-and-assets).

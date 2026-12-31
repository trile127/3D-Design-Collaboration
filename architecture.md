# How 3D-Design-Collaboration works

Each person opens a copy of the scene in a browser. The Rust room service checks each proposed edit. It saves the edit in SurrealDB before it tells other people what changed.

[Start the app](README.md) · [Connect an agent](docs/agents.md) · [Deploy with Helm](charts/3d-design-collaboration/README.md)

## System map

![Blender and agents send edits through the gateway to the room service and SurrealDB](docs/diagrams/shared-scene.svg)

[Open the diagram](docs/diagrams/shared-scene.html) · [Download the image](docs/diagrams/shared-scene.png) · [Find the code behind each arrow](docs/diagrams/README.md)

| Part | What it does |
| --- | --- |
| [Blender Web](web/studio-link.js) | Runs Blender in a browser tab. Sends changes to the shared scene and checks for updates. |
| [GPUI](web/src/lib.rs) | Draws the object list, toolbar and inspector. Rust compiles these controls to WebAssembly. |
| [Three.js](web/viewport.js) | Draws the 3D view in GPUI and exports models. |
| [Browser storage](web/sync.js) | Keeps a local copy of saved changes, unsent edits and conflicts in IndexedDB. |
| [Axum gateway](src/bin/gateway.rs) | Serves the app on port 8080. Connects browser WebSockets to the room service over gRPC. |
| [Room service](src/bin/rooms.rs) | Checks edits, sets their order and sends saved changes to connected clients. Listens on port 50051. |
| [Database client](src/store.rs) | Reads and writes history and proposals through the SurrealDB JSON-RPC API on port 8000. |
| [Animation](src/motion.rs) | Checks tracks, locks, branches and merges inside the room service. |
| [Python worker](workers/python_worker.py) | Runs a fresh Python WebAssembly instance per request on port 8091. |
| [Render queue](workers/queue.py) | Assigns frames to workers and stores PNGs on its own volume. Listens on port 8090. |
| [Render workers](workers/renderer.py) | Run a separate Blender process for each frame. |

## Two editors, one object

Alice moves a roof while an agent proposes repainting it. The proposal needs approval. Both started with the same version. A reservation covers the entire roof, including its shape and color.

~~~mermaid
sequenceDiagram
    participant A as Alice
    participant R as Room service
    participant D as SurrealDB
    participant B as Agent
    A->>R: Claim roof
    R-->>A: Lease for 8 seconds
    R-->>B: Alice holds roof
    B->>R: Propose paint based on V1
    R-->>B: Busy
    B->>R: Propose a change to a tree
    A->>R: Approve the tree change
    R->>D: Append tree change
    D-->>R: Saved
    R-->>A: Tree changed
    A->>R: Move roof based on V1
    R->>D: Append roof V2
    D-->>R: Saved
    R-->>A: Accepted V2 and release
    R-->>B: Roof V2 and release
    B->>R: Retry old paint proposal based on V1
    R-->>B: Stale version
    B->>B: Re-read V2 and keep the new position
    B->>R: Propose paint based on V2
    A->>R: Approve paint on V2
~~~

The server grants a reservation for eight seconds. The editor asks to renew it every 2.3 seconds while work continues. The server releases it after a successful edit, a disconnect, an explicit release or a timeout.

The [version check](src/scene.rs) also protects an object when nobody holds a reservation. If Alice saves first, the agent must read her change before it can repaint the roof. Different objects can change independently. This check does not prevent two objects from overlapping in space.

## How an edit reaches the database

1. The browser opens `/ws/nx3-{scene}`. The gateway starts a [gRPC stream](proto/board.proto). The first message identifies the room.
2. The room starts listening for new changes before it sends the saved scene. The client receives a session ID in `ready` after the saved changes arrive.
3. The client sends an edit with a unique ID, author, label and `update` string. The example below shows the JSON inside that string.

~~~json
{
  "target": "roof-12",
  "base": "db45b260-6c2b-452a-ac23-b91d69f23ee3",
  "object": {
    "name": "Lantern roof",
    "kind": "cone",
    "group": "Lighthouse",
    "position": [0, 4, 0],
    "rotation": [0, 15, 0],
    "scale": [1.5, 0.6, 1.5],
    "color": "#e15a39",
    "roughness": 0.65,
    "metalness": 0.05,
    "hidden": false
  }
}
~~~

`target` identifies the object. `base` is the last version the sender saw. An untouched object starts with an empty version. A new edit replaces the whole object. A null object deletes it.

4. The server checks the object, reservation and version. It gives each accepted edit the next revision number. The edit ID becomes the new object version.
5. SurrealDB stores the edit in `board_event`. A unique index prevents two edits from getting the same room and revision number. A repeated edit ID returns the original receipt.
6. If the database stops responding during a write, the room reconnects clients so they can check what was saved. A client that falls more than 512 events behind must reconnect.

The initial Beacon Point scene has 88 objects. Other scenes start empty. [scene.js](web/scene.js) defines the initial objects. If you change the shapes or defaults, run `npm ci` and `node mcp-assets.mjs > ../src/mcp/assets.json` in `web/` using a UTF-8 shell. Rebuild the Rust images. Keep existing object IDs stable so old edits still apply.

## How checkpoints work

Every 50 revisions, the room saves a shorter copy of the scene in `scene_checkpoint`. Naming a revision also starts this process. The room saves the history entry first. If the checkpoint fails, the original edits remain available.

The server keeps the last two changes to each object. It needs the latest change to check versions and the previous one for agent undo. It keeps the last version of deleted objects so an old edit cannot bring them back. When the room opens again, it loads the latest checkpoint and applies later edits in order.

| Request | What the server sends |
| --- | --- |
| `?replay=compact` | Blender and agents get the checkpoint records first, then every newer edit in order. |
| `?replay=summary` | The History panel gets the revision number, time, author, label and type of change. It lists 30 at a time and skips mesh data. |
| Default | GPUI gets the full history so users can review any revision and work offline. |

The latest checkpoint replaces the previous one. Older named revisions remain in the history table. Both tables use the same database, so back up the database separately.

## Review history and work offline

The GPUI editor shows a saved revision by starting with the initial scene and applying changes through that revision. Review mode lets you inspect and export the result. Undo creates another edit. It leaves the original history intact.

When GPUI reconnects, it compares the IDs in local history with the server’s records. If they differ, it stops syncing. Export your local work before clearing browser storage. A rejected draft stays under **Conflicts** until you resolve it.

Camera position, display settings and undo lists stay on each device. The server shares names, selections and temporary previews while users are connected. Temporary previews disappear when a participant leaves. The room stores accepted object edits and pending proposals separately.

## Blender and file interchange

[Blender Web](web/studio_launch.py) can open a scene directly. You can close GPUI after Blender connects. The gateway starts a separate copy of Blender without a window to build a .blend file. [The converter](export_blend.py) receives numbers and names. It accepts no scripts or file paths from users.

A linked file includes hidden objects. Each object has an ID and a version. A normal export includes visible objects only. Animated .blend exports use an extra parent to convert axes while preserving full turns in Euler rotation keys. The converter rotates the scene from the editor’s Y-up coordinates to Blender’s Z-up coordinates. Local mesh coordinates stay the same.

~~~mermaid
sequenceDiagram
    participant B as Blender Python
    participant L as Linked tab
    participant R as Room service
    participant N as Shared editor and MCP
    B->>L: Changed objects and save event
    L->>R: Edits with original target versions
    R-->>N: Accepted records
    R-->>L: Receipts or conflicts
    L->>B: Mark only saved changes as complete
    N->>R: Update another object
    R-->>L: Broadcast its new revision
    L->>B: Apply if there are no local edits
    B-->>L: Applied IDs and remaining local changes
~~~

[The Blender script](web/studio_link.py) checks the scene on a timer. It exchanges data with the tab through files in `/tmp/studio-link`. It checks the current scene ID each time. Blender can replace the scene object in memory.

The script compares each object with its last saved state. It checks again before applying a remote change. It leaves objects in Edit Mode alone. If both copies changed, **Review** lets the user keep a copy or use the shared version. A save can succeed for some objects and fail for others.

The shared mesh includes triangles and one active UV map. UV coordinates tell Blender where a texture fits on a face. Each triangle corner can have its own pair of coordinates. The editor preserves those pairs when it exports the mesh. See [file formats and limits](README.md#choose-a-file-format).

### How undo works in a linked tab

Blender Web can stop with a memory error when it reads its own undo data. In a linked tab, the browser handles **Ctrl+Z** and **Ctrl+Shift+Z** before Blender receives them. The script uses the same checks for undo and redo as it does for any other change. The **Edit** menu and standalone Blender still use Blender’s own undo system.

The script groups local mesh changes it sees during one check. It keeps the values before and after each change in the tab. It drops the oldest steps when the list exceeds 40 steps or its estimated size exceeds 32 MiB. It waits for Object Mode before recording mesh edits. Rebuilding a deleted object restores the data the scene shares, including its triangles and active UV map.

When another user changes an object, the script drops undo and redo steps through the last step that touched that object. It also checks the current values before applying a step. With **Live sync** on, the tab sends the result after a short pause. Otherwise the user can save or click **Sync now**. A shared revision stays in the saved history after someone undoes it.

## Animation and locks

[The browser timeline](web/motion.js) uses the same WebSocket and gRPC stream as scene edits. The `motion` field carries JSON commands and replies. A new tab sends `sync` to get the current branches, their keys, the latest 50 revision summaries, reservations and playhead. Each tab chooses its own branch. The shared playhead runs at 24 fps. The server measures elapsed time with a monotonic clock. Tabs advance locally between play, pause and seek events.

[The Blender bridge](web/studio_motion.py) reads position, Euler rotation and scale curves. It uses the object ID, bone name and integer frame as the key address. A blank bone name means the object itself. The bridge converts object coordinates between Y up and Z up. It uses bone coordinates relative to the rig. It keeps the rest transform separate so playback cannot publish a series of object moves. The Docker build joins the animation and mesh scripts into one local Blender startup script.

A reservation covers a branch, object, bone and inclusive frame interval. A wildcard covers all tracks on the object. The server checks every changed key, including keys changed by a merge or restore. It rejects the whole patch if any key belongs to another editor’s reservation. It also blocks deleting that object. Other branches and disjoint intervals remain editable. The tab renews its reservation before the 12-second timeout. Disconnecting releases it.

The room writes one `animation_event` row per revision. The unique index covers the room and revision number. A row holds the author, time, label, branch, parent revisions and changed keys. A null pose removes a key. During recovery the room replays the patches in order. It checks the sequence and parent links before serving the scene. The scene checkpoint and animation log use separate revision numbers.

- A regular edit names the branch revision the editor saw. A newer revision can still accept it if the intervening changes affected other keys.
- A fork starts from a parent revision. A merge compares both heads with their latest common ancestor. Matching values merge directly. Conflicting keys go back to the reviewer. The server checks both heads again when the reviewer chooses a side. If there are multiple independent merge bases, it asks for a manual fork.
- A restore applies the difference between the selected revision and the current branch as a new patch. It preserves earlier versions.

The room keeps the animation log in memory while a scene is active. Large histories increase memory use and restart time. Backup and restore must include `animation_event` as well as `board_event`, `scene_checkpoint` and `scene_proposal`.

## Python and rendering

The [gateway](src/bin/gateway.rs) forwards only the public operations below. It uses fixed internal service addresses. Neither the worker registration nor the frame upload route is available through this proxy.

| Call | Purpose |
| --- | --- |
| `POST /api/python` | Run Python on a submitted scene copy and return printed text. |
| `POST /api/render` | Queue a copy of the visible meshes, animation keys and frame interval. |
| `GET /api/render/{id}` | List frame states, attempt counts and worker names. |
| `GET /api/render/{id}/{frame}` | Download a finished PNG. |

The Python service compiles the pinned CPython 3.12 WASI module at startup. The [image build](workers/python.Dockerfile) verifies the `@antonz/python-wasi` archive and retains its license and README. Each request gets a new subprocess and Wasmtime store. The guest receives JSON on standard input. The worker grants no directories, network sockets or environment variables. It limits guest memory, instruction count, CPU time, wall time and output. A script can propose an edit by printing JSON. The editor validates the object and sends it through the same review process as an agent.

The render queue stores jobs and PNGs in SQLite on the `frames` volume. One coordinator owns the file. Multiple worker pods can render frames without a shared filesystem. Each worker asks for a frame and receives a unique lease. The worker has 90 seconds to run [Blender Cycles](workers/render.py). If the worker disappears, the queue reassigns the frame after 120 seconds. A late result from an expired lease cannot replace a newer one. The queue stops after three attempts. Jobs expire after 24 hours. Keep the worker network private because the queue trusts callers inside it.

## How MCP reaches Blender Web

The AI client runs the model. It sends tool requests to one of two Rust services.

- [Local agent](src/bin/agent.rs). The client starts a process and sends one JSON request per line through standard input. The process stays connected over a WebSocket.
- [HTTP gateway](src/mcp/http.rs). The client sends a request to `POST /mcp/{scene}`. Each tool call joins the room, reads the scene, returns the result and disconnects. Any gateway can handle the next call. The endpoint uses [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) with JSON responses. Notifications return 202. GET returns 405.

Both paths use [the same tools](src/mcp/tools.rs). The agent waits for the server to confirm its presence before reading the scene. It submits each object edit as a `suggest` message. After checking the object version and reservation, the room stores the edit in `scene_proposal` and sends it to connected editors. The agent receives a pending ID. The [review panel](web/workspace.js) compares the existing and proposed objects without applying the proposal.

An approval checks the version and reservation again. The room writes the edit under the proposal ID, broadcasts the saved revision and removes the proposal. If the server stops between saving and removal, startup checks for a matching saved ID and clears the leftover proposal. Rejection removes the proposal without changing scene history. A named checkpoint records the current scene immediately. If a call times out, check the pending proposals and scene before retrying.

[The mesh tools](src/mcp/mesh.rs) measure local geometry before transforms. They can split triangles, reverse faces, project UVs and add reflected or repeated copies. The copies become part of the mesh. A batch changes one object in memory and submits one edit only after every step succeeds. Agents cannot run arbitrary Python in Blender.

## Why SurrealDB fits this project

SurrealDB 2.3.10 stores the edit history and checkpoint on a persistent volume. Rust handles live updates and reservations. The editor does not need [database subscriptions](https://surrealdb.com/docs/reference/query-language/statements/live-select).

If scenes grow, measure load time, memory use and how long saves take. Checkpoint writes make other edits in that room wait. Large files could move to private object storage. Keep file references and versions in the database.

## Why one room service

One process decides the order of edits. Running two independent copies for the same room could assign the same revision twice. To scale this service, assign each room to one process and plan how to transfer ownership if it fails.

The Helm chart runs two gateways, one room service, one database, a Python worker, a render queue and two render workers. The gateway uses temporary storage for exports. It handles one Blender conversion at a time and stops it after 45 seconds.

## Access and limits

Keep the gateway private. The HTTP agent token protects only the MCP route. Browser users and local agents can edit any scene they can reach. People choose their own display names and roles. The built-in agents cannot approve proposals. A custom client can identify itself as an editor. The review workflow cannot replace authentication. Anyone with gateway access can run scripts or queue renders. Use a private network and enforce sign-in and quotas before exposing the gateway to other users.

The HTTP route accepts up to 16 calls at once per gateway. Requests can contain up to 512 KiB. Each scene update can contain up to 384 KiB, including up to 380 KiB of mesh data. WebSocket messages have a 512 KiB limit.

`/healthz` checks the gateway. `/readyz` checks the room service, which tests the database every three seconds. Keep the database and gRPC ports private.

## Compatibility

Version 0.4 changed the project name. Keep `nexus.v1`, the database namespace, browser storage keys and `nexus3d-1` file format so existing projects still open. Old whiteboards use Yjs. Shared 3D scenes use the `nx3-` room prefix.

## Third-party runtimes and assets

[EL4CTEO/rust-blender-mcp](https://github.com/EL4CTEO/rust-blender-mcp/tree/531d46893ca0fafb81dd072b60ead4795e48c072) provides the Rust geometry code and tool inputs included here under [Apache 2.0](vendor/bmcp/LICENSE). [Source files and changes](vendor/bmcp/README.md) explain the integration. The desktop server and Blender extension are excluded.

[Blender Web by PuterLabs](https://developer.puter.com/labs/blender-web/) runs in your browser using [HeyPuter/blender-wasm](https://github.com/HeyPuter/blender-wasm). The browser build comes from bgrubbs1. The sync toolbar, version checks and two-way bridge are part of 3D-Design-Collaboration. The project serves the runtime from its own gateway. It does not use Puter for scene hosting, model inference or database storage.

The [Dockerfile](Dockerfile) builds GPUI WebAssembly and the JavaScript bundle from locked dependencies. IBM Plex Sans ships with its [Open Font License](web/assets/IBMPlexSans-OFL.txt). The image installs the Debian Blender package for headless conversion.

[browser_blender.py](browser_blender.py) fetches pinned files from [bgrubbs1/blender](https://github.com/bgrubbs1/blender/tree/d340776fcc58f104a031488f3c6557e62d9f3cd8/native) and checks their sizes and Git blob IDs against [native-files.json](native-files.json). It changes how Blender opens a project and updates one help link. [studio_launch.py](web/studio_launch.py) connects Blender to the shared scene when you open or save a file. The image retains the upstream README, COPYING, runtime manifest, source references and a modification notice in `STUDIO-NOTICE.txt`. See the [HeyPuter build harness](https://github.com/HeyPuter/blender-wasm/tree/e73ddff77079dc96b2a7af6e7b843a7ecfbbb11a). The [port's README](https://github.com/bgrubbs1/blender/blob/d340776fcc58f104a031488f3c6557e62d9f3cd8/native/README.md) lists different versions for the browser build and the build tools. Check which source files match the build before you distribute an image. The source archive contains the loader, link code and manifest. Docker fetches the optional runtime at build time. Set build argument `WITH_BLENDER_WEB=0` to omit that runtime.
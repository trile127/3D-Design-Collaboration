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
| [Database client](src/store.rs) | Reads and writes scene history through the SurrealDB JSON-RPC API on port 8000. |

## Two editors, one object

Alice moves a roof while an agent tries to repaint it. Both started with the same version. A reservation covers the entire roof, including its shape and color.

~~~mermaid
sequenceDiagram
    participant A as Alice
    participant R as Room service
    participant D as SurrealDB
    participant B as Agent
    A->>R: Claim roof
    R-->>A: Lease for 8 seconds
    R-->>B: Alice holds roof
    B->>R: Paint roof based on V1
    R-->>B: Busy
    B->>R: Move a different tree
    R->>D: Append tree change
    D-->>R: Saved
    R-->>A: Tree changed
    A->>R: Move roof based on V1
    R->>D: Append roof V2
    D-->>R: Saved
    R-->>A: Accepted V2 and release
    R-->>B: Roof V2 and release
    B->>R: Retry old paint based on V1
    R-->>B: Stale version
    B->>B: Re-read V2 and keep the new position
    B->>R: Submit paint based on V2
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

Camera position, display settings and undo lists stay on each device. The server shares names, selections and temporary previews while users are connected. It saves only the final edit.

## Blender and file interchange

[Blender Web](web/studio_launch.py) can open a scene directly. You can close GPUI after Blender connects. The gateway starts a separate copy of Blender without a window to build a .blend file. [The converter](export_blend.py) receives numbers and names. It accepts no scripts or file paths from users.

A linked file includes hidden objects. Each object has an ID and a version. A normal export includes visible objects only. The converter rotates the scene from the editor’s Y-up coordinates to Blender’s Z-up coordinates. Local mesh coordinates stay the same.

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

## How MCP reaches Blender Web

The AI client runs the model. It sends tool requests to one of two Rust services.

- [Local agent](src/bin/agent.rs). The client starts a process and sends one JSON request per line through standard input. The process stays connected over a WebSocket.
- [HTTP gateway](src/mcp/http.rs). The client sends a request to `POST /mcp/{scene}`. Each tool call joins the room, reads the scene, returns the result and disconnects. Any gateway can handle the next call. The endpoint uses [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) with JSON responses. Notifications return 202. GET returns 405.

Both paths use [the same tools](src/mcp/tools.rs). The agent waits for the server to confirm its presence before reading the scene. It waits for a saved revision before reporting a successful edit. If a request times out, check the scene before retrying.

[The mesh tools](src/mcp/mesh.rs) measure local geometry before transforms. They can split triangles, reverse faces, project UVs and add reflected or repeated copies. The copies become part of the mesh. A batch changes one object in memory and submits one edit only after every step succeeds. Agents cannot run arbitrary Python in Blender.

## Why SurrealDB fits this project

SurrealDB 2.3.10 stores the edit history and checkpoint on a persistent volume. Rust handles live updates and reservations. The editor does not need [database subscriptions](https://surrealdb.com/docs/reference/query-language/statements/live-select).

If scenes grow, measure load time, memory use and how long saves take. Checkpoint writes make other edits in that room wait. Large files could move to private object storage. Keep file references and versions in the database.

## Why one room service

One process decides the order of edits. Running two independent copies for the same room could assign the same revision twice. To scale this service, assign each room to one process and plan how to transfer ownership if it fails.

The Helm chart runs two gateways, one room service and one database. The gateway uses temporary storage for exports. It handles one Blender conversion at a time and stops it after 45 seconds.

## Access and limits

Keep the gateway private. The HTTP agent token protects only the MCP route. Browser users and local agents can edit any scene they can reach. People choose their own display names. A name does not prove identity.

The HTTP route accepts up to 16 calls at once per gateway. Requests can contain up to 512 KiB. Each scene update can contain up to 384 KiB, including up to 380 KiB of mesh data. WebSocket messages have a 512 KiB limit.

`/healthz` checks the gateway. `/readyz` checks the room service, which tests the database every three seconds. Keep the database and gRPC ports private.

## Compatibility

Version 0.4 changed the project name. Keep `nexus.v1`, the database namespace, browser storage keys and `nexus3d-1` file format so existing projects still open. Old whiteboards use Yjs. Shared 3D scenes use the `nx3-` room prefix.

## Third-party runtimes and assets

[EL4CTEO/rust-blender-mcp](https://github.com/EL4CTEO/rust-blender-mcp/tree/531d46893ca0fafb81dd072b60ead4795e48c072) provides the Rust geometry code and tool inputs included here under [Apache 2.0](vendor/bmcp/LICENSE). [Source files and changes](vendor/bmcp/README.md) explain the integration. The desktop server and Blender extension are excluded.

[Blender Web by PuterLabs](https://developer.puter.com/labs/blender-web/) runs in your browser using [HeyPuter/blender-wasm](https://github.com/HeyPuter/blender-wasm). The browser build comes from bgrubbs1. The sync toolbar, version checks and two-way bridge are part of 3D-Design-Collaboration. The project serves the runtime from its own gateway. It does not use Puter for scene hosting, model inference or database storage.

The [Dockerfile](Dockerfile) builds GPUI WebAssembly and the JavaScript bundle from locked dependencies. IBM Plex Sans ships with its [Open Font License](web/assets/IBMPlexSans-OFL.txt). The image installs the Debian Blender package for headless conversion.

[browser_blender.py](browser_blender.py) fetches pinned files from [bgrubbs1/blender](https://github.com/bgrubbs1/blender/tree/d340776fcc58f104a031488f3c6557e62d9f3cd8/native) and checks their sizes and Git blob IDs against [native-files.json](native-files.json). It changes how Blender opens a project and updates one help link. [studio_launch.py](web/studio_launch.py) connects Blender to the shared scene when you open or save a file. The image retains the upstream README, COPYING, runtime manifest, source references and a modification notice in `STUDIO-NOTICE.txt`. See the [HeyPuter build harness](https://github.com/HeyPuter/blender-wasm/tree/e73ddff77079dc96b2a7af6e7b843a7ecfbbb11a). The [port's README](https://github.com/bgrubbs1/blender/blob/d340776fcc58f104a031488f3c6557e62d9f3cd8/native/README.md) lists different versions for the browser build and the build tools. Check which source files match the build before you distribute an image. The source archive contains the loader, link code and manifest. Docker fetches the optional runtime at build time. Set build argument `WITH_BLENDER_WEB=0` to omit that runtime.
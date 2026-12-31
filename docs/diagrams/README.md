# Scene diagrams

Open the HTML files in a browser. Use SVG for a diagram you can enlarge without losing detail. Use PNG for slides. Each PNG measures 1920 × 1200 pixels.

| Diagram | Editable | Vector | Raster |
| --- | --- | --- | --- |
| Scene architecture | [HTML](shared-scene.html) | [SVG](shared-scene.svg) | [PNG](shared-scene.png) |
| First agent edit | [HTML](first-edit.html) | [SVG](first-edit.svg) | [PNG](first-edit.png) |

## Where to find each connection

The architecture diagram covers scene edits. The [architecture guide](../../architecture.md#animation-and-locks) explains the animation and worker services in 0.7.0.

| Connection | Implementation |
| --- | --- |
| Blender Web ↔ Axum | [Blender bridge opens the WebSocket](../../web/studio-link.js#L98) |
| Rust stdio agent ↔ Axum | [Agent connects to the scene socket](../../src/mcp/link.rs#L24) |
| Remote client ↔ Axum | [MCP HTTP route](../../src/mcp/http.rs#L40) and [integration client](../../tests/mcp.mjs) |
| Axum ↔ room service | [Browser and stdio stream](../../src/bin/gateway.rs#L293) and [HTTP agent stream](../../src/mcp/link.rs#L40) |
| Room service ↔ SurrealDB | [Write](../../src/bin/rooms.rs#L291), [JSON-RPC client](../../src/store.rs#L30) and [broadcast after commit](../../src/bin/rooms.rs#L316) |

See the [architecture guide](../../architecture.md) for the GPUI editor, file conversion and saved history. Follow the [agent guide](../agents.md) to try the first edit.

We used [diagram-design](https://github.com/cathrynlavery/diagram-design) and [Tabler icons](tabler-icons-LICENSE.txt).
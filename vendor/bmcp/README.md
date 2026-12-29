# Rust code from Blender MCP

We use [EL4CTEO/rust-blender-mcp 0.7.0](https://github.com/EL4CTEO/rust-blender-mcp/tree/531d46893ca0fafb81dd072b60ead4795e48c072) under the [Apache License 2.0](LICENSE).

We copied `crates/geom/src/` into `geom/` and `crates/proto/src/args.rs` into `args.rs`. We added a local Cargo file and one module declaration in `geom/lib.rs` so Rust can build them together.

The app uses these files to check geometry and read tool inputs. It does not include the desktop server, Blender extension or Python runner. See the [tool list](../../docs/agents.md#tool-reference).
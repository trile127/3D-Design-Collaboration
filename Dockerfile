FROM rust:1.94-slim-bookworm AS deps
WORKDIR /code
COPY Cargo.toml Cargo.lock build.rs ./
COPY proto proto
COPY vendor vendor
RUN mkdir -p src/bin && touch src/lib.rs && echo 'fn main() {}' > src/bin/gateway.rs && cp src/bin/gateway.rs src/bin/rooms.rs && cargo build --release --locked

FROM deps AS rust
COPY src src
RUN touch src/*.rs src/bin/*.rs && cargo build --release --locked
FROM rust AS test
RUN cargo test --release --locked

FROM rust:1.100-slim-bookworm AS wasm-tools
RUN rustup target add wasm32-unknown-unknown
RUN cargo install wasm-bindgen-cli --version 0.2.130 --locked

FROM wasm-tools AS wasm-deps
WORKDIR /canvas
COPY web/Cargo.toml web/Cargo.lock ./
RUN mkdir src && touch src/lib.rs && cargo build --target wasm32-unknown-unknown --release --locked

FROM wasm-deps AS wasm
COPY web/src src
COPY web/assets assets
RUN touch src/lib.rs && cargo build --target wasm32-unknown-unknown --release --locked && \
    wasm-bindgen target/wasm32-unknown-unknown/release/design_collaboration_3d_ui.wasm --target web --no-typescript --out-name studio --out-dir /pkg

FROM node:24-bookworm-slim AS web-deps
WORKDIR /ui
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
FROM web-deps AS web
COPY web/*.js web/index.html web/style.css ./
RUN npm run build

FROM debian:bookworm-slim AS agent
COPY vendor/bmcp/LICENSE /usr/share/doc/studio-bmcp/LICENSE
COPY --from=rust /code/target/release/agent /usr/local/bin/
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/agent"]

FROM debian:bookworm-slim AS blender
RUN apt-get update && apt-get install -y --no-install-recommends blender && rm -rf /var/lib/apt/lists/*

FROM python:3.12-slim-bookworm AS blender-web
WORKDIR /build
ARG WITH_BLENDER_WEB=1
COPY browser_blender.py native-files.json ./
RUN python browser_blender.py
COPY web/studio_launch.py ./
RUN python studio_launch.py
COPY web/studio_link.py web/studio_motion.py ./
RUN (cat studio_motion.py && echo && cat studio_link.py) > native/studio_link.py

FROM python:3.12-slim-bookworm AS queue
COPY workers/queue.py /app/queue.py
USER 65532:65532
CMD ["python", "-I", "-B", "/app/queue.py"]

FROM blender AS renderer
RUN if ! command -v python3; then apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*; fi
COPY export_blend.py workers/render.py workers/renderer.py /app/
USER 65532:65532
CMD ["python3", "-I", "-B", "/app/renderer.py"]

FROM blender AS runtime
LABEL org.opencontainers.image.title="3D-Design-Collaboration" \
      org.opencontainers.image.version="0.7.0" \
      org.opencontainers.image.description="Collaborative 3D editor with Blender Web from Puter Labs"
WORKDIR /app
ENV HOME=/tmp OMP_NUM_THREADS=2
COPY export_blend.py ./
COPY --from=rust /code/target/release/gateway /code/target/release/rooms /usr/local/bin/
COPY --from=web /ui/dist public
COPY --from=wasm /pkg public
COPY vendor/bmcp/LICENSE /usr/share/doc/studio-bmcp/LICENSE
COPY --from=blender-web /build/native public/native
USER 65532:65532
CMD ["gateway"]
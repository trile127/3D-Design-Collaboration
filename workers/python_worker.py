"""Run each script in a new WASI instance. Only JSON crosses the boundary."""

import json
import os
import resource
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import wasmtime as wasm

LIMIT = 64 * 1024
BOOT = """
import sys, json
request = json.loads(sys.stdin.read())
scene = request["scene"]
exec(compile(request["code"], "scene.py", "exec"), {"scene": scene})
"""


def engine():
    config = wasm.Config()
    config.consume_fuel = True
    return wasm.Engine(config)


def run(compiled, path):
    resource.setrlimit(resource.RLIMIT_CPU, (4, 5))
    runtime = engine()
    module = wasm.Module.deserialize(runtime, Path(compiled).read_bytes())
    store = wasm.Store(runtime)
    store.set_limits(memory_size=128 * 1024**2, instances=1)
    store.set_fuel(3_000_000_000)
    wasi = wasm.WasiConfig()
    # No directory, environment variable, socket or inherited file descriptor.
    wasi.argv = ["python", "-B", "-c", BOOT]
    wasi.stdin_file = path + "/input"
    wasi.stdout_file = path + "/output"
    wasi.stderr_file = path + "/error"
    store.set_wasi(wasi)
    linker = wasm.Linker(runtime)
    linker.define_wasi()
    try:
        instance = linker.instantiate(store, module)
        resource.setrlimit(resource.RLIMIT_FSIZE, (LIMIT, LIMIT))
        instance.exports(store)["_start"](store)
    except wasm.ExitTrap as e:
        return e.code
    except wasm.Trap:
        return 2
    return 0


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200 if self.path == "/health" else 404, {})

    def do_POST(self):
        try:
            size = int(self.headers.get("content-length", "0"))
            if self.path != "/python" or not 0 < size <= 2**20:
                raise ValueError()
            data = self.rfile.read(size)
            request = json.loads(data)
            if not isinstance(request, dict) or not isinstance(request.get("scene"), dict):
                raise ValueError()
            if not isinstance(request.get("code"), str) or len(request["code"]) > 16384:
                raise ValueError()
        except (TypeError, ValueError, RecursionError):
            return self.reply(400, {"error": "Check the script and scene size."})
        with tempfile.TemporaryDirectory() as path:
            Path(path, "input").write_bytes(data)
            try:
                job = subprocess.run(
                    [sys.executable, "-I", "-B", __file__, compiled, path],
                    timeout=6, env={}, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                )
            except subprocess.TimeoutExpired:
                return self.reply(422, {"error": "The script took too long."})
            out, err = (Path(path, name) for name in ("output", "error"))
            if any(not f.exists() or f.stat().st_size >= LIMIT for f in (out, err)):
                return self.reply(422, {"error": "The worker stopped or output reached 64 KiB."})
            if job.returncode:
                return self.reply(422, {"error": err.read_text(errors="replace")[-2000:]
                                       or "The script stopped at the execution limit."})
            self.reply(200, {"output": out.read_text(errors="replace")})


if __name__ == "__main__":
    if len(sys.argv) == 3:
        sys.exit(run(*sys.argv[1:]))
    # Compile trusted interpreter bytes once on this CPU. Children share no guest state.
    with tempfile.TemporaryDirectory() as root:
        compiled = os.path.join(root, "python.cwasm")
        Path(compiled).write_bytes(wasm.Module.from_file(engine(), "python.wasm").serialize())
        HTTPServer(("0.0.0.0", 8091), Handler).serve_forever()
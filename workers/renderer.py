"""A worker takes one frame at a time. It never receives code or file paths."""

import json
import os
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

queue = os.environ["RENDER_URL"]
worker = socket.gethostname()


def post(path, body):
    with urllib.request.urlopen(queue + path, body, timeout=12) as response:
        return json.load(response)


def render(job):
    with tempfile.TemporaryDirectory() as work:
        path = Path(work, "frame.png")
        scene = job["scene"]
        scene["frame"] = job["frame"]
        cmd = ["blender", "-b", "--factory-startup", "--disable-autoexec", "-t", "2",
               "--python-exit-code", "1", "--python", "/app/render.py", "--", str(path)]
        result = subprocess.run(cmd, input=json.dumps(scene).encode(), timeout=90,
                                stdout=subprocess.DEVNULL, env={"HOME": work, "OMP_NUM_THREADS": "2"})
        if result.returncode:
            raise ValueError("Blender could not render this frame")
        return path.read_bytes()


while True:
    try:
        job = post("/claim", json.dumps({"worker": worker}).encode())
        if not job:
            time.sleep(0.6)
            continue
        try:
            image = render(job)
        except (ValueError, OSError, subprocess.TimeoutExpired) as error:
            print("Frame failed", job["frame"], type(error).__name__, flush=True)
            post("/failed/" + job["lease"], b"")
        else:
            post("/done/" + job["lease"], image)
    except (OSError, ValueError):
        time.sleep(2)
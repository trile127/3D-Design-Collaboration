"""Store a fixed scene for each job and lease individual frames to Blender workers."""

import json
import re
import sqlite3
import time
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer

db = sqlite3.connect("/data/renders.db")
db.execute("PRAGMA foreign_keys=ON")
db.row_factory = sqlite3.Row
db.executescript("""
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, created REAL, scene BLOB);
CREATE TABLE IF NOT EXISTS frames(job TEXT REFERENCES jobs(id) ON DELETE CASCADE,
    frame INTEGER, attempts INTEGER DEFAULT 0, lease TEXT, deadline REAL DEFAULT 0,
    worker TEXT, image BLOB, PRIMARY KEY(job, frame));
""")


def expire():
    now = time.time()
    db.execute("DELETE FROM jobs WHERE created<?", (now - 86400,))
    db.execute("UPDATE frames SET lease=NULL WHERE deadline<? AND lease IS NOT NULL", (now,))


class Queue(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, data):
        png = isinstance(data, bytes)
        body = data if png else json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "image/png" if png else "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self.reply(200, {})
        path = re.fullmatch(r"/render/([0-9a-f-]{36})(?:/([0-9]{1,5}))?", self.path)
        if path:
            job, number = path.groups()
            with db:
                expire()
                if number:
                    row = db.execute("SELECT image FROM frames WHERE job=? AND frame=?", (job, number)).fetchone()
                    if row and row["image"]:
                        return self.reply(200, row["image"])
                else:
                    rows = db.execute("""SELECT frame,worker,attempts,
                      CASE WHEN image IS NOT NULL THEN 'done' WHEN lease IS NOT NULL THEN 'running'
                      WHEN attempts>=3 THEN 'failed' ELSE 'queued' END AS status
                      FROM frames WHERE job=? ORDER BY frame""", (job,)).fetchall()
                    if rows:
                        return self.reply(200, {"id": job, "frames": [dict(r) for r in rows]})
        self.reply(404, {"error": "Frame or job unavailable."})

    def do_POST(self):
        try:
            size = int(self.headers.get("content-length", 0))
            if not 0 <= size <= 16 * 1024**2:
                raise ValueError()
            data = self.rfile.read(size)
            with db:
                expire()
                status, result = self.process(data)
            self.reply(status, result)
        except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
            self.reply(400, {"error": "Use 1–120 frames, from 1 to 10,000, with visible meshes."})

    def process(self, data):
        if self.path == "/render":
            scene = json.loads(data)
            start, end = scene["start"], scene["end"]
            if (type(start) is not int or type(end) is not int or not 1 <= start <= end <= 10000
                    or end - start >= 120 or not isinstance(scene["objects"], list)
                    or not 1 <= len(scene["objects"]) <= 256):
                raise ValueError()
            frames = db.execute("SELECT COUNT(*) FROM frames").fetchone()[0]
            if frames + end - start + 1 > 720 or db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] >= 32:
                return 429, {"error": "The render queue is full. Jobs expire after 24 hours."}
            job = str(uuid.uuid4())
            db.execute("INSERT INTO jobs VALUES(?,?,?)", (job, time.time(), data))
            db.executemany("INSERT INTO frames(job,frame) VALUES(?,?)", ((job, i) for i in range(start, end+1)))
            return 202, {"id": job}
        if self.path == "/claim":
            worker = json.loads(data)["worker"]
            if not isinstance(worker, str) or len(worker) > 128:
                raise ValueError()
            row = db.execute("""SELECT job,frame,scene FROM frames JOIN jobs ON jobs.id=frames.job
                WHERE lease IS NULL AND image IS NULL AND attempts<3 ORDER BY created,frame LIMIT 1""").fetchone()
            if not row:
                return 200, {}
            lease = str(uuid.uuid4())
            db.execute("""UPDATE frames SET attempts=attempts+1,lease=?,deadline=?,worker=?
                WHERE job=? AND frame=?""", (lease, time.time()+120, worker, row["job"], row["frame"]))
            return 200, {"lease": lease, "frame": row["frame"], "scene": json.loads(row["scene"])}
        path = re.fullmatch(r"/(done|failed)/([0-9a-f-]{36})", self.path)
        if path:
            status, lease = path.groups()
            image = None
            if status == "done":
                if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) > 2*1024**2:
                    raise ValueError()
                image = data
            written = db.execute("UPDATE frames SET image=?,lease=NULL WHERE lease=? AND deadline>?",
                                 (image, lease, time.time())).rowcount
            return (200 if written else 409), {}
        return 404, {}


HTTPServer(("0.0.0.0", 8090), Queue).serve_forever()
"""Build-time fetch of the optional GPL Blender web preview. No runtime CDN.

The lock contains upstream git blob IDs and byte sizes. We keep the upstream
license, source references, manifest and notices beside the runtime.
"""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import time
import urllib.request

REVISION = "d340776fcc58f104a031488f3c6557e62d9f3cd8"
ROOT = f"https://raw.githubusercontent.com/bgrubbs1/blender/{REVISION}/"
Path("native").mkdir(exist_ok=True)
if os.environ.get("WITH_BLENDER_WEB") == "0":
    raise SystemExit(0)


def fetch(item):
    path = Path(item["path"])
    if path.parts[0] != "native" or ".." in path.parts:
        raise ValueError(path)
    path.parent.mkdir(exist_ok=True, parents=True)
    for attempt in range(4):
        try:
            with urllib.request.urlopen(ROOT + path.as_posix(), timeout=75) as response:
                data = response.read()
            header = f"blob {len(data)}\0".encode()
            if len(data) != item["size"] or hashlib.sha1(header + data).hexdigest() != item["sha"]:
                raise ValueError(f"Git blob mismatch for {path}")
            path.write_bytes(data)
            return
        except (OSError, ValueError):
            if attempt == 3:
                raise
            time.sleep(2**attempt)


with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
    list(pool.map(fetch, json.loads(Path("native-files.json").read_text())))


def replace_once(file, before, after):
    path = Path("native") / file
    source = path.read_text()
    if source.count(before) != 1:
        raise RuntimeError(f"Unexpected upstream template in {path}")
    path.write_text(source.replace(before, after))


# Only an opaque UUID is passed in the fragment. Never fetch project data
# from a URL in the fragment. Startup can also run standalone with no project.
replace_once("bootstrap.js", "    window.__BARGS = ", """
    // Local project handoff for 3D-Design-Collaboration. See browser_blender.py.
    const ticket = location.hash.slice(1);
    let studioBytes;
    if (/^[a-f0-9-]{36}$/.test(ticket)) {
      const cache = await caches.open('nexus-snapshots');
      const key = '/handoff/' + ticket;
      const response = await cache.match(key);
      if (!response) throw Error('This snapshot expired. Reopen Blender from the shared editor.');
      studioBytes = new Uint8Array(await response.arrayBuffer());
      if (new TextDecoder().decode(studioBytes.slice(0,7)) !== 'BLENDER') throw Error('Invalid snapshot');
      history.replaceState(null,'',location.pathname);
      await cache.delete(key);
    }
    window.__BARGS = """)
replace_once("bootstrap.js", "    // Wink reports", """
    if (studioBytes) window.__BARGS.splice(1, 0, '/3D-Design-Collaboration.blend');
    // Wink reports""")
replace_once("bootstrap.js", "        module.FS.writeFile('/copilot_bridge.py', pythonBridge);", """
        if (studioBytes) module.FS.writeFile('/3D-Design-Collaboration.blend', studioBytes);
        module.FS.writeFile('/copilot_bridge.py', pythonBridge);""")
replace_once("index.html", "../vscode-extension/README.md",
             f"https://github.com/bgrubbs1/blender/blob/{REVISION}/vscode-extension/README.md")
replace_once("index.html", 'href="https://developer.puter.com" target="_blank" rel="noreferrer">Puter</a>',
             'href="https://developer.puter.com/labs/blender-web/" target="_blank" rel="noreferrer">PuterLabs</a>')
Path("native/STUDIO-NOTICE.txt").write_text(
    f"Blender Web port by PuterLabs (HeyPuter/blender-wasm). Browser build from bgrubbs1/blender, revision {REVISION}.\n"
    "See COPYING, README.md, upstream-artifacts.json and the upstream build references.\n"
    "3D-Design-Collaboration loads a local snapshot into the browser filesystem at startup, "
    "links to Puter Labs and points the setup link upstream. See browser_blender.py.\n")

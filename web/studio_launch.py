"""Install the optional linked-scene entry point in the pinned browser port."""
import os
from pathlib import Path

if os.environ.get("WITH_BLENDER_WEB") == "0":
    raise SystemExit(0)

bootstrap = Path("native/bootstrap.js")
text = bootstrap.read_text()


def patch(before, after):
    global text
    if text.count(before) != 1:
        raise RuntimeError(f"Blender startup contract changed near {before}")
    text = text.replace(before, after)


patch("let studioBytes;", "let studioBytes, studioMeta, studioPython;")
patch("await cache.delete(key);", """
      const metaResponse = await cache.match(key + '-link');
      if (metaResponse) {
        studioMeta = await metaResponse.json();
        await cache.delete(key + '-link');
      }
      await cache.delete(key);""")
patch("    window.__BARGS = ", """
    const requestedScene = new URLSearchParams(location.search).get("scene");
    if (!studioBytes && requestedScene !== null) {
      status.textContent = 'Preparing shared Blender scene…';
      const {prepareProject} = await import('/studio-link.js');
      const project = await prepareProject(requestedScene);
      studioMeta = project.meta;
      studioBytes = project.bytes;
    }
    window.__BARGS = """)
patch("    // Wink reports", """
    if (studioMeta) {
        const source = await fetch('./studio_link.py', {cache: 'no-cache'});
        if (!source.ok) throw Error('Studio link unavailable. Reload from the scene.');
        studioPython = new Uint8Array(await source.arrayBuffer());
      history.replaceState(null,'',location.pathname+'?scene='+encodeURIComponent(studioMeta.scene));
      document.getElementById('project-title').textContent = 'Blender · ' + studioMeta.scene;
      document.title = studioMeta.scene + ' · 3D-Design-Collaboration · Blender';
      const { attach } = await import('/studio-link.js');
      window.__BARGS.push('--python', '/studio_link.py');
      window.addEventListener('studio-native-ready', () => attach(window.Module.FS, studioMeta), {once:true});
    } else {
      const help = document.createElement('a');
      help.href = '/';
      help.target = '_blank';
      help.rel = 'noopener';
      help.textContent = 'Standalone · Open 3D-Design-Collaboration to link a scene';
      help.style.color = '#b59bff';
      document.querySelector('.credit-badge').prepend(help);
    }
    // Wink reports""")
patch("        if (studioBytes) module.FS", """
        if (studioPython) module.FS.writeFile('/studio_link.py', studioPython);
        if (studioBytes) module.FS""")
patch("bridge.start(window.Module);", "bridge.start(window.Module); window.dispatchEvent(new Event('studio-native-ready'));")
patch("window.__blenderSaveDownload = path => {", """window.__blenderSaveDownload = path => {
      window.dispatchEvent(new Event('studio-native-saved'));""")
bootstrap.write_text(text)
with open("native/STUDIO-NOTICE.txt", "a") as notice:
    notice.write("3D-Design-Collaboration also links the launched scene via studio_link.py and studio-link.js. See web/studio_launch.py.\n")

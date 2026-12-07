"""Packs parcel-local/ into one HTML file that runs from a double-click.

  PARCEL_STATIC=1 PARCEL_SINGLE=1 npx vite build
  PARCEL_LOCAL=1 npx tsx scripts/parcel/build-static.mts
  CHROME=/usr/bin/google-chrome node scripts/parcel/raster-flags.cjs
  python3 scripts/parcel/pack-single.py [out.html]

Every file goes into one gzip, base64 encoded inside the page. A small boot
script unpacks it, turns each file into a data: URL (the script into a blob:
URL), points the asset manifest at them, then starts the game. To fit an
email, oversized icons are scaled down and sounds re-encoded (mono, 48 kbps effects, 32 kbps music).
"""

import base64
import gzip
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC = os.path.join(ROOT, "parcel-local")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "Parcel-Final-Form.html")

MIME = {
    ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
    ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
    ".svg": "image/svg+xml", ".mp3": "audio/mpeg", ".ttf": "font/ttf",
    ".woff": "font/woff", ".woff2": "font/woff2", ".txt": "text/plain",
    ".xml": "application/xml", ".bin": "application/octet-stream",
}


def shrink(path: str, data: bytes) -> bytes:
    ext = os.path.splitext(path)[1].lower()
    if ext == ".png" and len(data) > 400_000:
        from PIL import Image
        im = Image.open(io.BytesIO(data))
        if im.width > 256:
            im = im.resize((192, round(192 * im.height / im.width)), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, "PNG", optimize=True)
            return buf.getvalue()
    if ext == ".mp3" and shutil.which("ffmpeg"):
        with tempfile.TemporaryDirectory() as d:
            a, b = os.path.join(d, "a.mp3"), os.path.join(d, "b.mp3")
            open(a, "wb").write(data)
            rate = "48k" if "/effects/" in path else "32k"
            r = subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", a,
                                "-ac", "1", "-b:a", rate, b])
            if r.returncode == 0 and os.path.getsize(b) < len(data):
                return open(b, "rb").read()
    return data


html = open(os.path.join(SRC, "index.html"), encoding="utf-8").read()
main_js = re.search(r'<script type="module" crossorigin src="\./(assets/[^"]+\.js)"></script>', html)
css = re.search(r'<link rel="stylesheet" crossorigin href="\./(assets/[^"]+\.css)">', html)
assert main_js and css, "expected one script and one stylesheet (PARCEL_SINGLE build)"
html = html.replace(main_js.group(0), "")
html = html.replace(css.group(0), "<style>" + open(os.path.join(SRC, css.group(1)), encoding="utf-8").read() + "</style>")
html = re.sub(r'\s*<link rel="modulepreload"[^>]*>', "", html)

index, blobs = [], []
for dirpath, _, names in os.walk(SRC):
    for n in sorted(names):
        p = os.path.join(dirpath, n)
        rel = os.path.relpath(p, SRC).replace(os.sep, "/")
        if rel in ("index.html", css.group(1)):
            continue
        data = shrink(rel, open(p, "rb").read())
        mime = MIME.get(os.path.splitext(n)[1].lower(), "application/octet-stream")
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP":  # from raster-flags.cjs
            mime = "image/webp"
        index.append([rel, len(data), mime])
        blobs.append(data)
payload = base64.b64encode(gzip.compress(b"".join(blobs), 9)).decode()

boot = """<script>
(async function () {
  var INDEX = %s, MAIN = %s;
  var status = document.createElement("div");
  status.textContent = "Loading Parcel: Final Form...";
  status.style.cssText = "position:fixed;inset:auto 0 16px 0;text-align:center;color:#fff;font:600 16px system-ui;z-index:99999;pointer-events:none";
  document.body.appendChild(status);
  var el = document.getElementById("parcel-payload");
  var bin = atob(el.textContent.trim());
  el.remove();
  var gz = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) gz[i] = bin.charCodeAt(i);
  bin = null;
  var all = new Uint8Array(await new Response(
    new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  var toData = function (blob) {
    return new Promise(function (ok, fail) {
      var r = new FileReader();
      r.onload = function () { ok(r.result); };
      r.onerror = fail;
      r.readAsDataURL(blob);
    });
  };
  var files = {}, at = 0, mainUrl = "";
  for (var k = 0; k < INDEX.length; k++) {
    var e = INDEX[k], blob = new Blob([all.subarray(at, at + e[1])], { type: e[2] });
    at += e[1];
    if (e[0] === MAIN) mainUrl = URL.createObjectURL(blob);
    else files[e[0]] = await toData(blob);
  }
  all = null;
  var find = function (url) {
    return files[String(url).replace(/^(\\.{0,2}\\/)+/, "")];
  };
  var m = window.BOOTSTRAP_CONFIG.assetManifest;
  for (var key in m) { var d = find(m[key]); if (d) m[key] = d; }
  document.querySelectorAll("[src],[href]").forEach(function (n) {
    ["src", "href"].forEach(function (a) {
      var v = n.getAttribute(a), d = v && find(v);
      if (d) n.setAttribute(a, d);
    });
  });
  var s = document.documentElement.style;
  ["--background-image-url", "--mobile-logo-image-url"].forEach(function (p) {
    var v = s.getPropertyValue(p), u = /url\\("?([^")]+)"?\\)/.exec(v), d = u && find(u[1]);
    if (d) s.setProperty(p, 'url("' + d + '")');
  });
  status.remove();
  var sc = document.createElement("script");
  sc.type = "module";
  sc.src = mainUrl;
  document.body.appendChild(sc);
})().catch(function (err) {
  document.body.insertAdjacentHTML("beforeend",
    '<p style="position:fixed;top:40%%;left:0;right:0;text-align:center;color:#fff;font:16px system-ui">' +
    "Parcel could not start in this browser. Try a recent Chrome, Edge or Firefox.</p>");
  console.error(err);
});
</script>""" % (json.dumps(index), json.dumps(main_js.group(1)))

tail = '<script id="parcel-payload" type="application/octet-stream">' + payload + "</script>\n" + boot + "\n"
assert html.count("</body>") == 1
html = html.replace("</body>", tail + "</body>")
open(OUT, "w", encoding="utf-8").write(html)
print(f"{OUT}: {os.path.getsize(OUT) / 1e6:.1f} MB, {len(index)} files")

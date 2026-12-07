/**
 * Builds Parcel, the private single-player build, as plain static files in
 * parcel-dist/: no game server, no API. Run after `PARCEL_STATIC=1 vite build`.
 *
 *   PARCEL_STATIC=1 npx vite build && npx tsx scripts/parcel/build-static.mts
 *
 * - Renders static/index.html (an EJS template the server normally renders)
 *   with every asset URL relative to wherever the page is served from.
 * - Ships only the maps in PARCEL_MAP_IDS, English text, and the flags those
 *   maps' nations use; the asset manifest lists only what ships.
 */
import ejs from "ejs";
import fs from "fs";
import path from "path";
import { PARCEL_MAP_IDS } from "../../packages/engine-api/src/game/GameTypes";

const root = path.resolve(import.meta.dirname, "../..");
const staticDir = path.join(root, "static");
const outDir = path.join(root, "parcel-dist");

const manifest: Record<string, string> = JSON.parse(
  fs.readFileSync(path.join(staticDir, "asset-manifest.json"), "utf8"),
);

const mapDirs = new Set(PARCEL_MAP_IDS.map((id) => id.toLowerCase()));

// Flags the shipped maps' nations use.
const flags = new Set<string>();
for (const dir of mapDirs) {
  const url = manifest[`maps/${dir}/manifest.json`];
  if (url === undefined) throw new Error(`map ${dir} missing from the build`);
  const m = JSON.parse(fs.readFileSync(path.join(staticDir, url), "utf8"));
  for (const n of m.nations ?? []) if (n.flag) flags.add(n.flag);
}

function ships(key: string): boolean {
  const [top, sub] = key.split("/");
  if (top === "maps") return mapDirs.has(sub);
  if (top === "lang") return key === "lang/en.json";
  if (top === "flags") {
    const name = path.basename(key).replace(/\.[^.]+$/, "");
    return flags.has(name) || flags.has(name.replace(/^\d+_/, ""));
  }
  // Site root files (policy pages, robots.txt, press kit): not part of the game.
  if (top === "root" || key === "manifest.json") return false;
  return true;
}

const shipped: Record<string, string> = {};
for (const [key, url] of Object.entries(manifest)) {
  if (ships(key)) shipped[key] = url;
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
function copy(rel: string) {
  const to = path.join(outDir, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(staticDir, rel), to);
}
for (const url of Object.values(shipped)) {
  copy(decodeURIComponent(url.replace(/^\//, "")));
}
for (const f of fs.readdirSync(path.join(staticDir, "assets"))) {
  copy(path.join("assets", f));
}

// Asset URLs are "<cdnBase>/_assets/...": the base is the folder the page is
// served from, worked out in the browser.
const rel = (key: string) => "." + shipped[key];
const html = ejs.render(
  fs.readFileSync(path.join(staticDir, "index.html"), "utf8"),
  {
    gitCommit: JSON.stringify("parcel"),
    assetManifest: JSON.stringify(shipped),
    cdnBase: 'location.href.replace(/[?#].*$/, "").replace(/\\/[^/]*$/, "")',
    cdnBaseRaw: ".",
    gameEnv: JSON.stringify("prod"),
    turnstileSiteKey: JSON.stringify(""),
    jwtAudience: JSON.stringify("parcel.local"),
    manifestHref: "data:application/json,{}",
    faviconHref: rel("images/Favicon.svg"),
    appleTouchIconHref: rel("icons/icon512_maskable.png"),
    gameplayScreenshotUrl: rel("images/KeyArt.jpg"),
    backgroundImageUrl: rel("images/background.webp"),
    desktopLogoImageUrl: rel("images/OpenFront.png"),
    mobileLogoImageUrl: rel("images/OF.png"),
  },
);
fs.writeFileSync(path.join(outDir, "index.html"), html);

let files = 0;
let bytes = 0;
const walk = (d: string) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else {
      files++;
      bytes += fs.statSync(p).size;
    }
  }
};
walk(outDir);
console.log(
  `parcel-dist: ${files} files, ${(bytes / 1e6).toFixed(1)} MB, ${mapDirs.size} maps, ${flags.size} flags`,
);

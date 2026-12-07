// Parcel single-file build: replaces large SVG flags in parcel-local/ with
// small WebP pictures (same file names; pack-single.py sniffs the type).
//   CHROME=/path/to/chrome node scripts/parcel/raster-flags.cjs
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const dir = path.join(__dirname, "../../parcel-local/pa/flags");
const MIN = 3000; // smaller SVGs stay as they are
(async () => {
  const browser = await chromium.launch(
    process.env.CHROME ? { executablePath: process.env.CHROME } : {},
  );
  const page = await browser.newPage();
  let before = 0, after = 0, n = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".svg")) continue;
    const p = path.join(dir, f);
    const svg = fs.readFileSync(p);
    if (svg.length < MIN) continue;
    const url = "data:image/svg+xml;base64," + svg.toString("base64");
    const webp = await page.evaluate(async (u) => {
      const img = new Image();
      img.src = u;
      await img.decode();
      const w = 192, h = Math.max(1, Math.round((192 * (img.naturalHeight || 128)) / (img.naturalWidth || 192)));
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      return c.toDataURL("image/webp", 0.85);
    }, url).catch(() => null);
    if (!webp || !webp.startsWith("data:image/webp")) continue;
    const out = Buffer.from(webp.split(",")[1], "base64");
    if (out.length >= svg.length) continue;
    fs.writeFileSync(p, out);
    before += svg.length; after += out.length; n++;
  }
  await browser.close();
  console.log(`flags: ${n} rasterized, ${(before / 1e6).toFixed(2)} MB -> ${(after / 1e6).toFixed(2)} MB`);
})();

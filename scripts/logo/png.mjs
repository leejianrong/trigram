// Renders PNG copies of the logo files (transparent where the SVG is). node scripts/logo/png.mjs
import { chromium } from "playwright";
import fs from "node:fs";
const jobs = [["logo-light", 512, "logo-on-light.png"], ["logo-dark", 512, "logo-on-dark.png"], ["favicon", 512, "logo-transparent.png"], ["avatar", 512, "avatar.png"], ["icon", 180, "apple-touch-icon.png"]];
const b = await chromium.launch();
for (const [name, size, out] of jobs) {
  const p = await b.newPage({ viewport: { width: size, height: size }, colorScheme: "light" });
  await p.setContent(`<body style="margin:0;background:transparent">${fs.readFileSync(`public/${name}.svg`, "utf8").replace("<svg ", `<svg width="${size}" height="${size}" `)}</body>`);
  await p.screenshot({ path: `public/${out}`, omitBackground: true });
  await p.close();
}
await b.close();

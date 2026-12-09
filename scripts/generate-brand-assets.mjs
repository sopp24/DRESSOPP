// Régénère les logos PNG (en-tête, icône d'application) à partir du lockup SLEEK :
// titre en Perandory Condensed (assets/fonts/perandory-condensed.otf), slogan en Poppins Regular.
import { chromium } from "playwright";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const asset = (file) => pathToFileURL(path.join(root, "assets", file)).href;
const html = (width, height, background) => `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Poppins;font-weight:400;src:url("${asset("fonts/poppins-latin-400-normal.woff2")}") format("woff2")}
@font-face{font-family:"Perandory Condensed";font-weight:400;src:local("Perandory Condensed"),url("${asset("fonts/perandory-condensed.otf")}") format("opentype")}
html,body{margin:0;background:${background}}
.logo{width:${width}px;height:${height}px;display:flex;align-items:center;justify-content:center}
.lock{container-type:inline-size;width:78%;display:flex;flex-direction:column;align-items:center;color:#ff0000;text-align:center;line-height:1}
.wm{font-family:"Perandory Condensed",Didot,"Bodoni 72","Bodoni MT","Playfair Display","DejaVu Serif",Georgia,serif;font-size:var(--wm,30cqw);line-height:.82;letter-spacing:.12em;margin-right:-.12em;text-transform:uppercase;white-space:nowrap}
.tag{margin-top:3cqw;font-family:Poppins,sans-serif;font-size:9cqw;font-weight:400;white-space:nowrap}
</style><div class="logo"><div class="lock"><div class="wm">SLEEK</div><div class="tag">mode diligente.</div></div></div>`;

const browser = await chromium.launch();
const render = async (file, width, height, background, transparent) => {
  const page = await browser.newPage({ viewport: { width, height } });
  const file_ = path.join(mkdtempSync(path.join(tmpdir(), "sleek-brand-")), "logo.html");
  writeFileSync(file_, html(width, height, background));
  await page.goto(pathToFileURL(file_).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(root, "assets", file), omitBackground: transparent });
  await page.close();
  console.log("assets/" + file);
};
await render("logo-horizontal.png", 500, 240, "transparent", true);
await render("logo-square.png", 512, 512, "#ffffff", false);
await browser.close();

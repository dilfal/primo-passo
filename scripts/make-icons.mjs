// Genera le icone PNG della PWA (192, 512, maskable 512, apple-touch 180) da icon.svg, con Chromium di Playwright.
// Uso: node scripts/make-icons.mjs   (serve solo se cambia icon.svg)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
const root = new URL('../', import.meta.url);
const svg = await readFile(new URL('icon.svg', root), 'utf8');
// versione "maskable": sfondo a tutto campo e disegno ridotto nella zona sicura (80% al centro)
const maskable = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0b1020"/>' +
  '<g transform="translate(6.4 6.4) scale(.8)"><circle cx="32" cy="32" r="14" fill="#8fb4ff"/><circle cx="38" cy="28" r="12" fill="#0b1020"/></g></svg>';
const jobs = [['icons/icon-192.png', svg, 192], ['icons/icon-512.png', svg, 512], ['icons/icon-maskable-512.png', maskable, 512], ['icons/apple-touch-icon.png', maskable, 180]];
await mkdir(new URL('icons/', root), { recursive: true });
const browser = await chromium.launch();
for (const [file, src, size] of jobs) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<body style="margin:0;background:transparent"><img style="display:block;width:${size}px;height:${size}px" src="data:image/svg+xml,${encodeURIComponent(src)}">`);
  await page.waitForFunction(() => document.images[0].complete);
  await writeFile(new URL(file, root), await page.screenshot({ omitBackground: true }));
  await page.close();
  console.log('scritto', file);
}
await browser.close();
process.exit(0);

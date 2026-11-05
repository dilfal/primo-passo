// Genera primo-passo.html: un unico file (CSS, JS, cataloghi e icona incorporati) apribile con doppio clic.
// Uso: node scripts/build-html.mjs
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const audio = {};
// Solo i loop con "embed": true in streams.json sono incorporati in primo-passo.html (pesano ~33% in più in base64);
// gli altri file di audio/ esistono solo nella versione a più file e nell'app a file singolo sono nascosti.
const embedded = JSON.parse(await readFile(new URL('../streams.json', import.meta.url), 'utf8')).streams.filter(s => s.embed && s.url.startsWith('audio/')).map(s => s.url);
for (const f of embedded)
  audio[f] = 'data:audio/mpeg;base64,' + (await readFile(new URL('../' + f, import.meta.url))).toString('base64');
const r = f => readFile(new URL('../' + f, import.meta.url), 'utf8');
const [html, css, js, focus, streams, videos, icon] = await Promise.all(
  ['index.html', 'style.css', 'app.js', 'focus.js', 'streams.json', 'videos.json', 'icon.svg'].map(r));
const safe = s => s.replace(/<\/(script)/gi, '<\\/$1'); // evita di chiudere il <script> per sbaglio
const iconUri = 'data:image/svg+xml,' + encodeURIComponent(icon.trim());
const out = html
  .replace(/<link rel="manifest"[^>]*>\s*/, '')
  .replace(/<link rel="apple-touch-icon"[^>]*>\s*/, '')
  .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${iconUri}">`)
  .replace(/<link rel="stylesheet"[^>]*>/, `<style>\n${css}</style>`)
  .replace('<script src="focus.js"></script>', '') // inglobato qui sotto, dopo app.js
  .replace('<script src="app.js"></script>',
    () => `<script>window.__STREAMS__=${safe(JSON.stringify(JSON.parse(streams)))};window.__VIDEOS__=${safe(JSON.stringify(JSON.parse(videos)))};window.__AUDIO__=${JSON.stringify(audio)};</script>\n<script>\n${safe(js)}</script>\n<script>\n${safe(focus)}</script>`);
await writeFile(new URL('../primo-passo.html', import.meta.url), out);
console.log('primo-passo.html scritto,', (out.length / 1024).toFixed(1), 'KB');

// Versione della cache del service worker = hash dei file dell'app: cambia da sola a ogni modifica
const hash = createHash('sha1');
const files = ['index.html', 'style.css', 'app.js', 'focus.js', 'streams.json', 'videos.json', 'manifest.webmanifest', 'icon.svg', 'sw.js'];
for (const d of ['audio', 'icons']) for (const f of (await readdir(new URL('../' + d + '/', import.meta.url))).sort()) files.push(d + '/' + f);
for (const f of files) {
  let b = await readFile(new URL('../' + f, import.meta.url), 'utf8').catch(() => readFile(new URL('../' + f, import.meta.url)));
  if (f === 'sw.js') b = b.replace(/^const C = '.*';$/m, ''); // l'hash non deve dipendere dalla riga che stiamo per riscrivere
  hash.update(f).update(b);
}
const sw = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
await writeFile(new URL('../sw.js', import.meta.url), sw.replace(/^const C = '.*';$/m, `const C = 'primo-passo-${hash.digest('hex').slice(0, 10)}';`));

// La riga seguente è riscritta da scripts/build-html.mjs (hash dei sorgenti): non modificarla a mano.
const C = 'primo-passo-ed85321584';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'focus.js', 'streams.json', 'videos.json', 'audio/fireplace.mp3', 'manifest.webmanifest', 'icon.svg',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x))))));
// Rete per prima; ogni risposta completa dello stesso dominio (anche i loop in audio/ usati la prima volta) si salva
// per l'uso offline. Le risposte parziali (206, richieste Range dei <video>/<audio>) non si possono mettere in cache.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // gli stream audio non passano dalla cache
  e.respondWith(fetch(e.request).then(r => {
    if (r.status === 200) { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)).catch(() => {}); }
    return r;
  }).catch(() => caches.match(e.request)));
});

// Test dell'interfaccia con Playwright (Chromium). Uso: npm test
// Non dipendono dagli stream online, tranne quello HLS che parte solo con RUN_NETWORK=1.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.webmanifest': 'application/manifest+json' };
const streams = JSON.parse(await readFile(root + 'streams.json', 'utf8')).streams;
const videos = JSON.parse(await readFile(root + 'videos.json', 'utf8')).videos;
const mp3 = await readFile(root + 'audio/fireplace.mp3');

let server, base, browser;
before(async () => {
  server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/$/, '/index.html');
    if (path.includes('..')) { res.writeHead(400).end(); return; }
    try { const body = await readFile(root + path.slice(1)); res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' }).end(body); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(async () => { await browser?.close(); server?.close(); });

async function open(url, { setup } = {}) {
  const page = await browser.newPage();
  const errors = [], consoleErrors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  await page.addInitScript(() => { window.__PP_CONFIG__ = { fadeIn: 0, mode: 'full' }; }); // senza fade-in, per controllare i volumi subito
  await setup?.(page);
  await page.goto(url);
  await page.waitForFunction(() => document.querySelectorAll('#catalog option').length > 0);
  return { page, errors, consoleErrors };
}
const addFromCatalog = async (page, text) => {
  const value = await page.evaluate(t => [...document.querySelectorAll('#catalog option')].find(o => o.textContent.includes(t))?.value, text);
  assert.ok(value !== undefined, `voce "${text}" non trovata nel catalogo`);
  await page.selectOption('#catalog', value);
  await page.click('#add');
};

for (const [label, url] of [['versione a più file (http)', () => base], ['primo-passo.html (file://)', () => pathToFileURL(root + 'primo-passo.html').href]]) {
  test(`${label}: catalogo filtrato, nessun errore`, async () => {
    const { page, errors } = await open(url());
    // in primo-passo.html (file singolo) mancano i loop di audio/ non incorporati (campo "embed" in streams.json)
    const offered = label.startsWith('primo-passo.html') ? streams.filter(s => !s.url.startsWith('audio/') || s.embed) : streams;
    const verified = offered.filter(s => s.verified).length;
    assert.equal(await page.locator('#catalog option').count(), verified);
    assert.equal(await page.locator('#bgcatalog option').count(), videos.filter(v => v.verified).length + 1);
    await page.check('#showunverified');
    assert.equal(await page.locator('#catalog option').count(), offered.length);
    assert.deepEqual(errors, []);
    await page.close();
  });

  test(`${label}: camino in ciclo senza pause (Web Audio)`, async () => {
    const { page, errors } = await open(url());
    await addFromCatalog(page, 'Camino');
    await page.click('#channels .tg');
    await page.waitForFunction(() => !window.primoPasso.channels[0].audio.paused, null, { timeout: 10000 });
    await page.waitForTimeout(1500);
    const st = await page.evaluate(() => {
      const a = window.primoPasso.channels[0].audio, n = a._node;
      return { player: a.constructor.name, t: a.currentTime, loop: n.loop, start: n.loopStart, end: n.loopEnd,
        dur: a._buf.duration, err: document.querySelector('#channels .err')?.textContent ?? null };
    });
    assert.equal(st.player, 'LoopPlayer');
    assert.equal(st.err, null);
    assert.ok(st.t > 0.5, `currentTime troppo basso: ${st.t}`);
    assert.ok(st.loop && st.end > st.start, 'ciclo non impostato');
    assert.ok(st.start < 0.2 && st.dur - st.end < 0.2, `taglio dei silenzi sospetto: ${st.start}–${st.end} su ${st.dur}`);
    await page.click('#channels .tg');
    assert.equal(await page.evaluate(() => window.primoPasso.channels[0].audio.paused), true);
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('volume generale e preset', async () => {
  const { page, errors } = await open(base);
  await addFromCatalog(page, 'Camino');
  await page.locator('#channels input[type=range]').fill('0.8');
  await page.locator('#master').fill('0.5');
  assert.equal(await page.evaluate(() => window.primoPasso.channels[0].audio.volume), 0.4);
  await page.fill('#presetname', 'prova');
  await page.click('#save');
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#catalog option').length > 0);
  assert.equal(await page.locator('#presets li').count(), 1);
  assert.equal(await page.locator('#master').inputValue(), '0.5');
  assert.equal(await page.evaluate(() => window.primoPasso.channels.length), 1, 'i canali non sono stati ripristinati');
  assert.deepEqual(errors, []);
  await page.close();
});

test('video abbinato automaticamente al suono', async () => {
  const { page, errors } = await open(base);
  const kind = streams.find(s => s.name.includes('Camino')).kind;
  const same = videos.filter(v => v.verified && v.kind === kind); // con più video dello stesso tipo ne sceglie uno a caso
  await page.route('**/*.webm*', r => r.abort()); // non scarica davvero il video
  await addFromCatalog(page, 'Camino');
  const src = await page.getAttribute('#bgvideo', 'src');
  if (same.length) assert.ok(same.some(v => v.url === src), `video inatteso: ${src}`);
  else assert.equal(src, null);
  await page.uncheck('#autovideo');
  await page.click('#bgclear');
  await addFromCatalog(page, 'Camino');
  assert.equal(await page.getAttribute('#bgvideo', 'src'), null, 'con la casella spenta non deve partire nessun video');
  assert.deepEqual(errors, []);
  await page.close();
});

test('stream HLS (rete)', { skip: !process.env.RUN_NETWORK && 'imposta RUN_NETWORK=1' }, async () => {
  const { page, errors } = await open(base);
  await addFromCatalog(page, 'Light Rain');
  await page.click('#channels .tg');
  await page.waitForFunction(() => window.primoPasso.channels[0].audio.currentTime > 2, null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => document.querySelector('#channels .err')?.textContent ?? null), null);
  assert.deepEqual(errors, []);
  await page.close();
});

/* ---------- Funzioni aggiunte: catalogo per tipo, tastiera, timer, preset su file, riconnessione ---------- */
const until = async (f, ms = 5000, what = 'condizione') => {
  const t = Date.now();
  while (!f()) { if (Date.now() - t > ms) throw new Error('timeout: ' + what); await new Promise(r => setTimeout(r, 50)); }
};
const blur = page => page.evaluate(() => document.activeElement?.blur());

test('catalogo raggruppato per tipo (optgroup)', async () => {
  const { page, errors, consoleErrors } = await open(base);
  const groups = () => page.evaluate(() => [...document.querySelectorAll('#catalog optgroup')]
    .map(g => ({ kind: g.dataset.kind, label: g.label, values: [...g.querySelectorAll('option')].map(o => +o.value) })));
  let g = await groups();
  assert.deepEqual(g.map(x => x.kind), [...new Set(streams.filter(s => s.verified).map(s => s.kind))]);
  assert.ok(g.every(x => x.label && x.values.length), 'gruppi vuoti o senza etichetta');
  for (const x of g) for (const v of x.values) {
    assert.equal(streams[v].kind, x.kind, `voce ${v} nel gruppo sbagliato`);
    assert.ok(streams[v].verified, `voce ${v} non verificata mostrata`);
  }
  assert.equal(await page.locator('#catalog > option').count(), 0, 'voci fuori dai gruppi');
  // la scelta resta selezionata cambiando il filtro, e il valore è sempre l'indice nel catalogo
  const pick = String(streams.findIndex(s => s.verified && s.kind === 'pioggia'));
  await page.selectOption('#catalog', pick);
  await page.check('#showunverified');
  assert.equal(await page.inputValue('#catalog'), pick);
  g = await groups();
  assert.deepEqual(g.flatMap(x => x.values).sort((a, b) => a - b), streams.map((_, i) => i));
  const unv = streams.findIndex(s => !s.verified);
  if (unv >= 0) assert.match(await page.textContent(`#catalog option[value="${unv}"]`), /non verificato/);
  await page.click('#add');
  assert.equal(await page.evaluate(() => window.primoPasso.channels[0].url), streams[+pick].url);
  assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []);
  await page.close();
});

test('scorciatoie da tastiera', async () => {
  const { page, errors, consoleErrors } = await open(base);
  await addFromCatalog(page, 'Camino');
  await blur(page);
  const st = () => page.evaluate(() => ({ paused: window.primoPasso.channels[0].audio.paused, vol: window.primoPasso.channels[0].audio.volume,
    master: document.getElementById('master').value, tg: document.querySelector('#channels .tg').textContent }));
  await page.keyboard.press('Space');
  await page.waitForFunction(() => !window.primoPasso.channels[0].audio.paused, null, { timeout: 10000 });
  await page.keyboard.press('Space');
  assert.deepEqual(await st(), { paused: true, vol: 0.6, master: '1', tg: '▶' });
  await page.keyboard.press('m');
  assert.equal((await st()).master, '0'); assert.equal((await st()).vol, 0);
  await page.keyboard.press('M');
  assert.equal((await st()).master, '1'); assert.equal((await st()).vol, 0.6);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  assert.equal((await st()).master, '0.9');
  await page.keyboard.press('m'); await page.keyboard.press('m');
  assert.equal((await st()).master, '0.9', 'il muto deve ricordare il volume precedente');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowUp');
  assert.equal((await st()).master, '1', 'il volume non deve superare 1');
  // ignorate nei campi di testo e nei menu
  await page.focus('#customname'); await page.keyboard.press('m'); await page.keyboard.press('Space');
  assert.equal(await page.inputValue('#customname'), 'm ');
  await page.focus('#catalog'); await page.keyboard.press('ArrowUp');
  await page.focus('#presetname'); await page.keyboard.press('ArrowDown');
  const s = await st();
  assert.equal(s.master, '1'); assert.equal(s.paused, true);
  assert.equal(await page.locator('#shortcuts summary').count(), 1, 'manca l\'elenco delle scorciatoie');
  assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []);
  await page.close();
});

test('timer: tempo rimanente mm:ss, durata personalizzata e fade-out', async () => {
  const { page, errors, consoleErrors } = await open(base, { setup: p => p.clock.install() });
  assert.deepEqual(await page.evaluate(() => [0, 1000, 59001, 61000, 90 * 60000].map(window.primoPasso.fmtTime)),
    ['00:00', '00:01', '01:00', '01:01', '90:00']);
  await addFromCatalog(page, 'Camino');
  await page.locator('#channels input[type=range]').fill('0.8');
  await page.click('#channels .tg');
  await page.waitForFunction(() => !window.primoPasso.channels[0].audio.paused, null, { timeout: 10000 });
  const vol = () => page.evaluate(() => window.primoPasso.channels[0].audio.volume);
  // annullare il timer durante il fade riporta subito i volumi
  await page.selectOption('#timer', '15');
  assert.equal(await page.textContent('#remaining'), '15:00 rimanenti');
  await page.clock.fastForward(15 * 60000 - 10000);
  assert.ok(await vol() < 0.8, 'fade non partito');
  await page.selectOption('#timer', '0');
  assert.equal(await page.textContent('#remaining'), '');
  assert.equal(await vol(), 0.8);
  // durata personalizzata
  assert.equal(await page.isHidden('#timercustom'), true);
  await page.selectOption('#timer', 'custom');
  assert.equal(await page.isVisible('#timercustom'), true);
  await page.fill('#timercustom', '0'); await page.click('#timerset');
  assert.match(await page.textContent('#status'), /non valida/);
  assert.equal(await page.textContent('#remaining'), '');
  await page.fill('#timercustom', '2'); await page.press('#timercustom', 'Enter');
  assert.equal(await page.textContent('#remaining'), '02:00 rimanenti');
  await page.clock.fastForward(31000);
  assert.equal(await page.textContent('#remaining'), '01:29 rimanenti');
  await page.clock.fastForward(75000);
  assert.equal(await page.textContent('#remaining'), '00:14 rimanenti');
  const v1 = await vol();
  assert.ok(v1 > 0.3 && v1 < 0.45, `volume durante il fade: ${v1}`);
  await page.locator('#master').fill('0.5'); // il fade resta applicato anche cambiando il volume generale
  assert.ok(await vol() < 0.25, 'cambiando il volume generale il fade è stato perso');
  await page.clock.fastForward(15000);
  assert.equal(await page.textContent('#remaining'), '');
  assert.equal(await page.inputValue('#timer'), '0');
  assert.equal(await page.isHidden('#timercustom'), true);
  assert.deepEqual(await page.evaluate(() => { const c = window.primoPasso.channels[0]; return [c.audio.paused, c.want, c.audio.volume]; }), [true, false, 0.4]);
  assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []);
  await page.close();
});

test('esporta e importa preset (file JSON)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'primo-passo-'));
  try {
    const a = await open(base);
    await a.page.click('#exportpresets');
    assert.match(await a.page.textContent('#status'), /Nessun preset/);
    await addFromCatalog(a.page, 'Camino');
    await a.page.selectOption('#scene', 'rain');
    await a.page.fill('#presetname', 'sera'); await a.page.click('#save');
    const [dl] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#exportpresets')]);
    assert.match(dl.suggestedFilename(), /^primo-passo-preset-\d{4}-\d{2}-\d{2}\.json$/);
    const file = join(dir, 'preset.json'); await dl.saveAs(file);
    const data = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(data.format, 'primo-passo-presets');
    // il video abbinato al suono (uno a caso tra quelli dello stesso tipo) entra nel preset
    const ids = videos.filter(v => v.verified && v.kind === streams[0].kind).map(v => v.id);
    const { video, ...rest } = data.presets.sera;
    assert.deepEqual(rest, { channels: [{ name: streams[0].name, url: 'audio/fireplace.mp3', vol: 0.6, loop: true }], scene: 'rain', master: 1 });
    if (ids.length) assert.ok(ids.includes(video), `video inatteso: ${video}`); else assert.equal(video, undefined);
    assert.deepEqual(a.errors, []); assert.deepEqual(a.consoleErrors, []);
    await a.page.close();

    // nuovo profilo: importa il file, due volte (il secondo non sovrascrive)
    const b = await open(base);
    await b.page.setInputFiles('#importpresets', file);
    await b.page.waitForFunction(() => document.querySelectorAll('#presets li').length === 1);
    await b.page.setInputFiles('#importpresets', file);
    await b.page.waitForFunction(() => document.querySelectorAll('#presets li').length === 2);
    assert.deepEqual(await b.page.locator('#presets .name').allTextContents(), ['sera', 'sera (2)']);
    await b.page.locator('#presets li', { hasText: 'sera (2)' }).getByRole('button', { name: 'Carica' }).click();
    assert.equal(await b.page.evaluate(() => window.primoPasso.channels[0].url), 'audio/fireplace.mp3');
    assert.equal(await b.page.inputValue('#scene'), 'rain');

    // contenuto non affidabile: solo campi attesi, URL http(s) o audio/…
    const evil = { presets: {
      ok: { channels: [
        { name: 'A', url: 'https://example.com/a.mp3', vol: 5, loop: 'sì', extra: 'x' },
        { name: 'B', url: 'javascript:alert(1)' }, { url: 'data:audio/mpeg;base64,AAAA' }, { url: 'audio/../segreto' },
        { url: 'http://example.org/b', vol: -1 }, 42, null], scene: '<img src=x onerror=alert(1)>', altro: 1 },
      PROTO: { channels: [] }, rotto: { channels: 'no' }, '<b>html</b>': { channels: [] }, '   ': { channels: [] } } };
    const evilFile = join(dir, 'evil.json'); await writeFile(evilFile, JSON.stringify(evil).replace('"PROTO"', '"__proto__"')); // chiave vera, non il prototipo
    await b.page.setInputFiles('#importpresets', evilFile);
    await b.page.waitForFunction(() => /Importati/.test(document.getElementById('status').textContent));
    assert.equal(await b.page.textContent('#status'), 'Importati 2 preset (3 scartati perché non validi).');
    const stored = await b.page.evaluate(() => JSON.parse(localStorage.getItem('presets')));
    assert.deepEqual(stored.ok, { channels: [
      { name: 'A', url: 'https://example.com/a.mp3', vol: 1, loop: false },
      { name: 'example.org', url: 'http://example.org/b', vol: 0, loop: false }], scene: 'stars' });
    assert.deepEqual(stored['<b>html</b>'], { channels: [], scene: 'stars' });
    assert.equal(await b.page.locator('#presets b').count(), 0, 'il nome del preset è stato interpretato come HTML');
    assert.equal(await b.page.evaluate(() => Object.getPrototypeOf(JSON.parse(localStorage.getItem('presets'))) === Object.prototype), true);
    // file non validi
    for (const [name, body, re] of [['x.json', '{', /JSON valido/], ['y.json', '{"a":1}', /non contiene preset/], ['z.json', '[1,2]', /non contiene preset/]]) {
      await b.page.setInputFiles('#importpresets', { name, mimeType: 'application/json', buffer: Buffer.from(body) });
      await b.page.waitForFunction(r => new RegExp(r).test(document.getElementById('status').textContent), re.source);
    }
    assert.equal(await b.page.locator('#presets li').count(), 4);
    assert.deepEqual(b.errors, []); assert.deepEqual(b.consoleErrors, []);
    await b.page.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('dati salvati non validi in localStorage non bloccano l\'app', async () => {
  const { page, errors } = await open(base, { setup: p => p.addInitScript(() => {
    if (sessionStorage.getItem('fatto')) return; sessionStorage.setItem('fatto', 1);
    localStorage.setItem('channels', '{"x":1}'); localStorage.setItem('master', '{"a":1}');
    localStorage.setItem('presets', JSON.stringify({ buono: { channels: [{ url: 'audio/fireplace.mp3', vol: 0.3, loop: true }], scene: 'boh' }, cattivo: 3 }));
  }) });
  assert.equal(await page.evaluate(() => window.primoPasso.channels.length), 0);
  assert.equal(await page.inputValue('#master'), '1');
  assert.deepEqual(await page.locator('#presets .name').allTextContents(), ['buono']);
  await page.click('#presets button:text("Carica")');
  assert.deepEqual(await page.evaluate(() => window.primoPasso.channels.map(c => [c.url, c.vol, c.loop])), [['audio/fireplace.mp3', 0.3, true]]);
  assert.equal(await page.inputValue('#scene'), 'stars');
  // URL personalizzato malformato: messaggio, nessuna eccezione
  await page.fill('#customurl', 'http://'); await page.click('#addcustom');
  assert.match(await page.textContent('#status'), /URL non valido/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('file in ciclo: doppio avvio e pausa durante la decodifica', async () => {
  const { page, errors } = await open(base);
  await addFromCatalog(page, 'Camino');
  const r = await page.evaluate(async () => {
    let n = 0; const orig = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function () { n++; return orig.call(this); };
    const a = window.primoPasso.channels[0].audio;
    await Promise.all([a.play(), a.play()]);
    const double = n; a.pause();
    const p = a.play(); a.pause(); await p;
    return { double, n, paused: a.paused, node: !!a._node };
  });
  assert.deepEqual(r, { double: 1, n: 1, paused: true, node: false });
  assert.deepEqual(errors, []);
  await page.close();
});

// Stream fittizio servito da page.route: "ok" = risponde con un MP3, "fail" = connessione interrotta
async function fakeRadio(page) {
  const radio = { mode: 'ok', hits: 0 };
  await page.route('https://radio.example/**', r => {
    radio.hits++;
    return radio.mode === 'ok' ? r.fulfill({ status: 200, contentType: 'audio/mpeg', body: mp3 }) : r.abort('connectionreset');
  });
  return radio;
}
async function addRadio(page, delays) {
  await page.evaluate(d => { window.primoPasso.config.retryDelays = d; }, delays);
  await page.fill('#customurl', 'https://radio.example/live'); await page.click('#addcustom');
}
const playing = page => page.waitForFunction(() => { const c = window.primoPasso.channels[0]; const t = document.querySelector('#channels .tg'); return c.played && !c.audio.paused && c.li.dataset.state === 'playing' && t.textContent === '❚❚'; }, null, { timeout: 10000 });
const fire = (page, type) => page.evaluate(t => window.primoPasso.channels[0].audio.dispatchEvent(new Event(t)), type);
// messaggio di riconnessione mostrato nella riga (null se la riga non è in riconnessione)
const stateText = page => page.evaluate(() => { const li = document.querySelector('#channels li'); return li?.dataset.state === 'reconnecting' ? li.querySelector('.state').textContent : null; });
const errText = page => page.evaluate(() => document.querySelector('#channels .err')?.textContent ?? null);

test('riconnessione automatica dopo un errore dello stream', async () => {
  const { page, errors } = await open(base);
  const radio = await fakeRadio(page);
  await addRadio(page, [300, 300, 300]);
  await page.evaluate(() => { window.primoPasso.config.stableAfter = 200; });
  await page.click('#channels .tg');
  await playing(page);
  radio.mode = 'fail'; const h0 = radio.hits;
  await fire(page, 'error');
  assert.match(await stateText(page), /^riconnessione… tra 1 s \(tentativo 1\/3\)$/);
  assert.equal(await page.textContent('#channels .tg'), '❚❚');
  await until(() => radio.hits >= h0 + 2, 5000, 'nuovi tentativi'); // il primo tentativo fallisce, si riprova
  radio.mode = 'ok';
  await playing(page);
  assert.equal(await errText(page), null);
  // dopo un po' di riproduzione stabile (qui 200 ms) il contatore dei tentativi si azzera
  await page.waitForFunction(() => window.primoPasso.channels[0].attempt === 0, null, { timeout: 5000 });
  // una radio che chiude la connessione ("ended" su uno stream senza durata) si riconnette
  const h1 = radio.hits;
  await page.evaluate(() => { window.primoPasso.channels[0].live = true; });
  await fire(page, 'ended');
  assert.match(await stateText(page), /riconnessione/);
  await until(() => radio.hits > h1, 5000, 'riconnessione dopo ended');
  await playing(page);
  // un file con durata finita che arriva in fondo non si riconnette
  await page.evaluate(() => { window.primoPasso.channels[0].live = false; });
  const h2 = radio.hits;
  await fire(page, 'ended');
  await page.waitForTimeout(700);
  assert.equal(radio.hits, h2); assert.equal(await stateText(page), null);
  assert.deepEqual(errors, []);
  await page.close();
});

test('nessuna riconnessione dopo pausa o rimozione del canale', async () => {
  const { page, errors } = await open(base);
  const radio = await fakeRadio(page);
  await addRadio(page, [400, 400]);
  await page.click('#channels .tg');
  await playing(page);
  radio.mode = 'fail';
  await fire(page, 'error');
  assert.match(await stateText(page), /riconnessione/);
  await page.click('#channels .tg'); // pausa durante l'attesa
  const h0 = radio.hits;
  await page.waitForTimeout(1000);
  assert.equal(radio.hits, h0, 'ha riprovato dopo la pausa');
  assert.deepEqual(await page.evaluate(() => [window.primoPasso.channels[0].audio.paused, document.querySelector('#channels .tg').textContent]), [true, '▶']);
  assert.equal(await stateText(page), null);
  // un errore mentre è in pausa non fa partire tentativi
  await fire(page, 'error');
  await page.waitForTimeout(600);
  assert.equal(radio.hits, h0); assert.equal(await stateText(page), null);
  // rimozione durante l'attesa
  radio.mode = 'ok';
  await page.click('#channels .tg');
  await playing(page);
  radio.mode = 'fail';
  await fire(page, 'error');
  assert.match(await stateText(page), /riconnessione/);
  await page.click('#channels .rm');
  const h1 = radio.hits;
  await page.waitForTimeout(1000);
  assert.equal(radio.hits, h1, 'ha riprovato dopo la rimozione');
  assert.equal(await page.evaluate(() => window.primoPasso.channels.length), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('riconnessione: tentativi esauriti e stream mai partito', async () => {
  const { page, errors } = await open(base);
  const radio = await fakeRadio(page);
  await addRadio(page, [100, 150]);
  await page.click('#channels .tg');
  await playing(page);
  radio.mode = 'fail'; const h0 = radio.hits;
  await fire(page, 'error');
  await page.waitForFunction(() => /non raggiungibile/.test(document.querySelector('#channels .err')?.textContent), null, { timeout: 5000 });
  assert.equal(await errText(page), 'Stream non raggiungibile: 2 tentativi di riconnessione non riusciti.');
  assert.ok(radio.hits >= h0 + 2, `tentativi: ${radio.hits - h0}`);
  assert.deepEqual(await page.evaluate(() => [window.primoPasso.channels[0].want, document.querySelector('#channels .tg').textContent]), [false, '▶']);
  assert.equal(await stateText(page), null);
  // un nuovo play che fallisce subito (stream mai partito) mostra l'errore senza riprovare
  const h1 = radio.hits;
  await page.click('#channels .tg');
  await page.waitForFunction(() => !window.primoPasso.channels[0].want, null, { timeout: 5000 });
  await page.waitForTimeout(500);
  assert.ok(await errText(page));
  assert.equal(await stateText(page), null);
  assert.ok(radio.hits - h1 <= 2, `troppe richieste: ${radio.hits - h1}`);
  assert.deepEqual(errors, []);
  await page.close();
});

test('HLS: riconnessione dopo un errore fatale di hls.js', async () => {
  const { page, errors } = await open(base, { setup: async p => {
    await p.route('https://cdnjs.cloudflare.com/**', r => r.abort()); // al posto della libreria vera, uno stub
    await p.addInitScript(() => {
      window.__hls = [];
      window.Hls = class {
        static isSupported() { return true; }
        static Events = { MANIFEST_PARSED: 'manifestParsed', LEVEL_LOADED: 'levelLoaded', ERROR: 'hlsError' };
        constructor() { this.h = {}; window.__hls.push(this); }
        on(e, f) { (this.h[e] ??= []).push(f); }
        once(e, f) { this.on(e, f); }
        emit(e, d) { (this.h[e] || []).forEach(f => f(e, d)); }
        loadSource(u) { this.url = u; }
        attachMedia(m) {
          this.media = m; m.src = new URL('audio/fireplace.mp3', location.href).href;
          setTimeout(() => { this.emit('levelLoaded', { details: { live: true } }); this.emit('manifestParsed', {}); });
        }
        startLoad() {} stopLoad() {}
        destroy() { this.destroyed = true; this.media?.removeAttribute('src'); this.media?.load(); }
      };
    });
  } });
  await page.evaluate(() => { window.primoPasso.config.retryDelays = [200, 200]; });
  await page.fill('#customurl', 'https://hls.example/live/playlist.m3u8'); await page.click('#addcustom');
  await page.click('#channels .tg');
  await playing(page);
  assert.equal(await page.evaluate(() => window.__hls.length), 1);
  await page.evaluate(() => window.__hls[0].emit('hlsError', { fatal: false, type: 'networkError', details: 'fragLoadError' }));
  assert.equal(await stateText(page), null, 'un errore non fatale non deve far riconnettere');
  await page.evaluate(() => window.__hls[0].emit('hlsError', { fatal: true, type: 'networkError', details: 'levelLoadError' }));
  assert.match(await stateText(page), /riconnessione/);
  await page.waitForFunction(() => window.__hls.length === 2, null, { timeout: 5000 });
  await playing(page);
  assert.deepEqual(await page.evaluate(() => [window.__hls[0].destroyed, !!window.__hls[1].destroyed, window.primoPasso.channels[0].live]), [true, false, true]);
  assert.equal(await errText(page), null);
  assert.deepEqual(errors, []);
  await page.close();
});

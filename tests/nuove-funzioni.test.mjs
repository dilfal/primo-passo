// Test di: rumori generati, fade-in, muto/solo, etichette accessibili, preset completi, timer persistente, risparmio energia.
// Uso: npm test (con gli altri). Non usa la rete.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

let server, base, browser;
before(async () => {
  server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/$/, '/index.html');
    if (path.includes('..')) { res.writeHead(400).end(); return; }
    try { res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' }).end(await readFile(root + path.slice(1))); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(async () => { await browser?.close(); server?.close(); });

async function open() {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { window.__PP_CONFIG__ = { fadeIn: 0, mode: 'full' }; }); // senza fade-in, per controllare i volumi subito
  await page.goto(base);
  await page.waitForFunction(() => document.querySelectorAll('#catalog option').length > 0);
  return { page, errors };
}
const ready = page => page.waitForFunction(() => document.querySelectorAll('#catalog option').length > 0);
const addFromCatalog = async (page, text) => {
  const value = await page.evaluate(t => [...document.querySelectorAll('#catalog option')].find(o => o.textContent.includes(t))?.value, text);
  assert.ok(value !== undefined, `voce "${text}" non trovata nel catalogo`);
  await page.selectOption('#catalog', value);
  await page.click('#add');
};

test('rumori generati: livello, nessun NaN, ciclo continuo', async () => {
  const { page, errors } = await open();
  const res = await page.evaluate(() => ['white', 'pink', 'brown', 'fan', 'wind'].map(k => {
    const n = 48000 * 8, d = window.primoPasso.noiseChannel(k, n, 48000);
    let sum = 0, max = 0, bad = 0;
    for (const x of d) { sum += x * x; max = Math.max(max, Math.abs(x)); if (!Number.isFinite(x)) bad++; }
    let step = 0; for (let i = 1; i < 4800; i++) step += Math.abs(d[i] - d[i - 1]); step /= 4799; // salto medio tra campioni vicini
    return { k, rms: Math.sqrt(sum / n), max, bad, seam: Math.abs(d[0] - d[n - 1]), step };
  }));
  for (const r of res) {
    assert.equal(r.bad, 0, r.k);
    assert.ok(r.rms > 0.08 && r.rms < 0.16, `${r.k}: rms ${r.rms}`);
    assert.ok(r.max <= 1, r.k);
    assert.ok(r.seam < Math.max(0.05, r.step * 8), `${r.k}: scatto alla giunzione ${r.seam}`);
  }
  assert.deepEqual(errors, []);
  await page.close();
});

test('canale rumore: parte, ha il fade-in e si ferma', async () => {
  const { page, errors } = await open();
  await page.evaluate(() => { window.primoPasso.config.fadeIn = 900; });
  await addFromCatalog(page, 'Rumore rosa');
  await page.click('#channels .tg');
  await page.waitForFunction(() => { const c = window.primoPasso.channels[0]; return !c.audio.paused && c.li.dataset.state === 'playing'; }, null, { timeout: 10000 });
  const v0 = await page.evaluate(() => window.primoPasso.channels[0].audio.volume);
  assert.ok(v0 < 0.6, `il volume dovrebbe salire piano, ora ${v0}`);
  await page.waitForFunction(() => Math.abs(window.primoPasso.channels[0].audio.volume - 0.6) < 1e-9, null, { timeout: 5000 });
  await page.click('#channels .tg');
  assert.equal(await page.evaluate(() => window.primoPasso.channels[0].audio.paused), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test('muto e solo per canale', async () => {
  const { page, errors } = await open();
  await addFromCatalog(page, 'Camino'); await addFromCatalog(page, 'Rumore rosa');
  const vols = () => page.evaluate(() => window.primoPasso.channels.map(c => c.audio.volume));
  const [r1, r2] = [page.locator('#channels li').nth(0), page.locator('#channels li').nth(1)];
  await r1.locator('.mute').click();
  assert.deepEqual(await vols(), [0, 0.6]);
  assert.equal(await r1.locator('.mute').getAttribute('aria-pressed'), 'true');
  await r1.locator('.mute').click();
  assert.deepEqual(await vols(), [0.6, 0.6]);
  await r2.locator('.solo').click();
  assert.deepEqual(await vols(), [0.6, 0.6].map((v, i) => i === 0 ? 0 : v));
  assert.equal(await r1.getAttribute('data-mix'), 'silenced');
  await r2.locator('.rm').click(); // tolto l'unico "solo": l'altro torna udibile
  assert.deepEqual(await vols(), [0.6]);
  assert.deepEqual(errors, []);
  await page.close();
});

test('etichette accessibili con il nome del canale', async () => {
  const { page } = await open();
  await addFromCatalog(page, 'Camino');
  const li = page.locator('#channels li');
  for (const [sel, re] of [['.tg', /^Play\/Pausa: Camino/], ['input', /^Volume: Camino/], ['.rm', /^Rimuovi: Camino/]])
    assert.match(await li.locator(sel).getAttribute('aria-label'), re);
  assert.equal(await li.locator('input').getAttribute('aria-valuetext'), '60%');
  await page.close();
});

test('preset: sovrascrittura ed eliminazione si annullano', async () => {
  const { page, errors } = await open();
  await addFromCatalog(page, 'Camino');
  await page.fill('#presetname', 'a'); await page.click('#save');
  await addFromCatalog(page, 'Rumore rosa');
  await page.fill('#presetname', 'a'); await page.click('#save');
  assert.match(await page.textContent('#status'), /sovrascritto/);
  await page.click('#status button');
  await page.locator('#presets li', { hasText: 'a' }).getByRole('button', { name: 'Carica' }).click();
  assert.equal(await page.evaluate(() => window.primoPasso.channels.length), 1, 'dopo Annulla deve tornare il preset con un solo canale');
  await page.click('#presets .rm');
  assert.equal(await page.locator('#presets li').count(), 0);
  assert.match(await page.textContent('#status'), /eliminato/);
  await page.click('#status button');
  assert.equal(await page.locator('#presets li').count(), 1);
  assert.deepEqual(errors, []);
  await page.close();
});

test('preset completo: volume generale e timer; la casella li esclude', async () => {
  const { page, errors } = await open();
  await addFromCatalog(page, 'Camino');
  await page.locator('#master').fill('0.3');
  await page.selectOption('#timer', '30');
  await page.fill('#presetname', 'notte'); await page.click('#save');
  await page.uncheck('#presetextras');
  await page.fill('#presetname', 'nudo'); await page.click('#save');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('presets')));
  assert.equal(saved.notte.master, 0.3); assert.equal(saved.notte.timer, 30);
  assert.ok(!('master' in saved.nudo) && !('timer' in saved.nudo));
  await page.locator('#master').fill('1'); await page.selectOption('#timer', '0');
  await page.locator('#presets li', { hasText: 'notte' }).getByRole('button', { name: 'Carica' }).click();
  assert.equal(await page.inputValue('#master'), '0.3');
  assert.equal(await page.inputValue('#timer'), '30');
  assert.match(await page.textContent('#remaining'), /^(29|30):\d\d rimanenti$/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('il timer sopravvive al ricaricamento', async () => {
  const { page, errors } = await open();
  await page.selectOption('#timer', '15');
  await page.reload(); await ready(page);
  assert.equal(await page.inputValue('#timer'), '15');
  assert.match(await page.textContent('#remaining'), /^(14|15):\d\d rimanenti$/);
  await page.selectOption('#timer', '0'); // annullato: dopo un nuovo ricaricamento non torna
  await page.reload(); await ready(page);
  assert.equal(await page.textContent('#remaining'), '');
  await page.evaluate(() => localStorage.setItem('timer', JSON.stringify({ end: Date.now() - 1000, min: 15 }))); // già scaduto: non riparte
  await page.reload(); await ready(page);
  assert.equal(await page.textContent('#remaining'), '');
  assert.deepEqual(errors, []);
  await page.close();
});

test('risparmio energia: si ricorda e non dà errori', async () => {
  const { page, errors } = await open();
  await page.check('#saver');
  await page.reload(); await ready(page);
  assert.equal(await page.isChecked('#saver'), true);
  await page.waitForTimeout(300);
  assert.deepEqual(errors, []);
  await page.close();
});

test('tutti i loop locali del catalogo si decodificano e partono', async () => {
  const streams = JSON.parse(await readFile(root + 'streams.json', 'utf8')).streams.filter(s => s.url.startsWith('audio/'));
  assert.ok(streams.length >= 10);
  const { page, errors } = await open();
  for (const s of streams) {
    await addFromCatalog(page, s.name);
    await page.click('#channels li:last-child .tg');
    await page.waitForFunction(() => { const c = window.primoPasso.channels.at(-1); return !c.audio.paused || c.li.querySelector('.err'); }, null, { timeout: 15000 });
    const r = await page.evaluate(() => { const c = window.primoPasso.channels.at(-1); return { err: c.li.querySelector('.err')?.textContent ?? null, dur: c.audio._buf?.duration, st: c.audio._start, en: c.audio._end }; });
    assert.equal(r.err, null, s.name);
    assert.ok(r.dur > 3 && r.en > r.st, `${s.name}: durata ${r.dur}`);
    await page.click('#channels li:last-child .tg');
  }
  assert.deepEqual(errors, []);
  await page.close();
});

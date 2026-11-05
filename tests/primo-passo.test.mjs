// Test delle funzioni di Primo Passo: vista semplice, sessioni a blocchi, parcheggio dei pensieri, lista, misura dell'attenzione,
// sera e sonno, respirazione, promemoria. Non usano la rete. Un "minuto" dura pochi centinaia di ms (config.minuteMs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

// config: opzioni di window.__PP_CONFIG__; storage: valori iniziali di localStorage (solo se la chiave non esiste ancora)
async function open({ config = {}, storage = {}, query = '', viewport, file = false } = {}) {
  const page = await browser.newPage(viewport ? { viewport } : undefined);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ config, storage }) => {
    window.__PP_CONFIG__ = { fadeIn: 0, ...config };
    for (const [k, v] of Object.entries(storage)) if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(v));
  }, { config, storage });
  await page.goto((file ? pathToFileURL(root + 'primo-passo.html').href : base) + query);
  await ready(page);
  return { page, errors };
}
const ready = page => page.waitForFunction(() => document.querySelectorAll('#catalog option').length > 0 && !!window.primoPasso.focus);
const phase = page => page.evaluate(() => window.primoPasso.focus.S.phase);
const waitPhase = (page, ph, timeout = 6000) => page.waitForFunction(p => window.primoPasso.focus.S.phase === p, ph, { timeout });
const fastSession = { pp_cfg: { work: 1, brk: 1, cycles: 2 } };

test('vista semplice di default, completa a scelta e ricordata', async () => {
  const { page, errors } = await open();
  assert.equal(await page.evaluate(() => document.body.dataset.mode), 'simple');
  assert.equal(await page.isVisible('#startsession'), true);
  assert.equal(await page.isVisible('#h-mixer'), false, 'il mixer non deve vedersi nella vista semplice');
  await page.click('#modefull');
  assert.equal(await page.isVisible('#h-mixer'), true);
  assert.equal(await page.getAttribute('#modefull', 'aria-pressed'), 'true');
  await page.reload(); await ready(page);
  assert.equal(await page.evaluate(() => document.body.dataset.mode), 'full');
  assert.deepEqual(errors, []);
  await page.close();
});

test('sessione: lavoro, pausa, lavoro, fine; statistiche del giorno', async () => {
  const { page, errors } = await open({ config: { minuteMs: 1500 }, storage: fastSession });
  await page.fill('#firststep', 'aprire il file');
  await page.click('#startsession');
  await waitPhase(page, 'work');
  assert.equal(await page.isVisible('#sessionrun'), true);
  assert.equal(await page.isVisible('#sessionidle'), false);
  assert.match(await page.textContent('#phaselabel'), /Lavoro 1\/2/);
  assert.match(await page.textContent('#stepshow'), /aprire il file/);
  const urls = await page.evaluate(() => window.primoPasso.channels.map(c => c.url));
  assert.deepEqual(urls, ['noise:brown', 'audio/rain-indoors.mp3']);
  await page.waitForFunction(() => window.primoPasso.channels.every(c => !c.audio.paused), null, { timeout: 8000 });
  await waitPhase(page, 'break');
  assert.match(await page.textContent('#phaselabel'), /Pausa/);
  assert.equal(await page.evaluate(() => window.primoPasso.channels[0].url), 'audio/forest-birds.mp3');
  await waitPhase(page, 'work');
  assert.match(await page.textContent('#phaselabel'), /Lavoro 2\/2/);
  await waitPhase(page, 'idle');
  assert.equal(await page.isVisible('#sessionidle'), true);
  assert.match(await page.textContent('#today'), /2 blocchi/);
  assert.match(await page.textContent('#status'), /Sessione completata/);
  assert.equal(await page.evaluate(() => window.primoPasso.channels.every(c => c.audio.paused)), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test('sessione: passa alla fase dopo e termina senza contare il blocco', async () => {
  const { page, errors } = await open({ config: { minuteMs: 60000 }, storage: { pp_cfg: { work: 20, brk: 5, cycles: 3 } } });
  await page.click('#startsession'); await waitPhase(page, 'work');
  await page.click('#skipphase'); await waitPhase(page, 'break');
  await page.click('#skipphase'); await waitPhase(page, 'work');
  assert.match(await page.textContent('#phaselabel'), /Lavoro 2\/3/);
  await page.click('#endsession'); await waitPhase(page, 'idle');
  assert.doesNotMatch(await page.textContent('#today'), /blocc/);
  assert.equal(await page.title(), 'Primo Passo');
  assert.deepEqual(errors, []);
  await page.close();
});

test('parcheggio dei pensieri: tasto P, smistamento a fine blocco', async () => {
  const { page, errors } = await open({ config: { minuteMs: 3500, mode: 'full' }, storage: { pp_cfg: { work: 2, brk: 1, cycles: 1 } } });
  await page.click('#startsession'); await waitPhase(page, 'work');
  await page.keyboard.press('p');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'parkinput');
  await page.keyboard.type('chiamare il dentista'); await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#parkinput'), '');
  await page.fill('#parkinput', 'comprare il latte'); await page.click('#parkadd');
  await page.fill('#parkinput', 'idea per il fine settimana'); await page.click('#parkadd');
  assert.equal((await page.textContent('#parkcount')).trim(), '3 pensieri da smistare');
  await page.waitForSelector('#parkdlg[open]', { timeout: 8000 }); // a fine blocco si apre da sola
  await page.locator('#parkdlglist .parkitem', { hasText: 'dentista' }).getByRole('button', { name: /^Fallo ora/ }).click();
  await page.locator('#parkdlglist .parkitem', { hasText: 'latte' }).getByRole('button', { name: /^In lista/ }).click();
  await page.locator('#parkdlglist .parkitem', { hasText: 'fine settimana' }).getByRole('button', { name: /^Scarta/ }).click();
  await page.waitForSelector('#parkdlg:not([open])', { state: 'attached' });
  const tasks = await page.evaluate(() => window.primoPasso.focus.getTasks().map(t => [t.text, t.pri]));
  assert.deepEqual(tasks, [['chiamare il dentista', 'A'], ['comprare il latte', 'B']]);
  assert.equal(await page.evaluate(() => window.primoPasso.focus.getParked().length), 0);
  assert.equal(await page.isVisible('#parkcount'), false);
  assert.deepEqual(errors, []);
  await page.close();
});

test('lista dei compiti: priorità A/B/C, fatto, eliminazione', async () => {
  const { page, errors } = await open({ config: { mode: 'full' } });
  for (const [t, p] of [['pagare la bolletta', 'C'], ['scrivere la relazione', 'A'], ['rispondere alle email', 'B']]) {
    await page.fill('#taskinput', t); await page.selectOption('#taskpri', p); await page.click('#taskadd');
  }
  assert.deepEqual(await page.locator('#tasklist .taskitem .name').allTextContents(), ['scrivere la relazione', 'rispondere alle email', 'pagare la bolletta']);
  await page.locator('#tasklist .taskitem', { hasText: 'relazione' }).locator('input[type=checkbox]').check();
  assert.deepEqual(await page.locator('#tasklist .taskitem .name').allTextContents(), ['rispondere alle email', 'pagare la bolletta', 'scrivere la relazione'], 'i compiti fatti vanno in fondo');
  assert.match(await page.textContent('#today'), /1 compito fatto/);
  await page.locator('#tasklist .taskitem', { hasText: 'bolletta' }).locator('.rm').click();
  assert.equal(await page.locator('#tasklist .taskitem').count(), 2);
  await page.reload(); await ready(page);
  assert.equal(await page.locator('#tasklist .taskitem').count(), 2, 'la lista deve restare dopo il ricaricamento');
  assert.deepEqual(errors, []);
  await page.close();
});

test('misura dell\'attenzione: consiglio basato sulla mediana', async () => {
  const { page, errors } = await open({ config: { minuteMs: 200, mode: 'full' } });
  await page.evaluate(() => { document.getElementById('measurebox').open = true; });
  for (let i = 0; i < 2; i++) {
    await page.click('#measurestart'); await page.waitForTimeout(i ? 1700 : 1500); await page.click('#measurestop'); // ~8 e ~8,5 "minuti"
  }
  assert.equal(await page.locator('#measurelist li').count(), 2);
  const m = (await page.textContent('#measuresuggest')).match(/circa (\d+) min/);
  assert.ok(m, 'manca il consiglio');
  assert.ok(+m[1] >= 5 && +m[1] <= 15, `consiglio fuori scala: ${m[1]}`);
  assert.equal(await page.isVisible('#measureuse'), true);
  await page.click('#measureuse');
  assert.equal(+await page.inputValue('#cfgwork'), +m[1], 'la durata del blocco deve seguire il consiglio');
  assert.deepEqual(errors, []);
  await page.close();
});

test('sera: lista che si azzera, avvio della routine del sonno', async () => {
  const { page, errors } = await open({ config: { mode: 'full' } });
  assert.equal(await page.locator('#eveninglist .taskitem').count(), 4);
  await page.locator('#eveninglist .taskitem').first().locator('input').check();
  await page.fill('#eveninginput', 'bere un bicchiere d\'acqua'); await page.click('#eveningadd');
  assert.equal(await page.locator('#eveninglist .taskitem').count(), 5);
  await page.reload(); await ready(page);
  assert.equal(await page.locator('#eveninglist .taskitem.done').count(), 1);
  // un'altra giornata: le spunte si azzerano ma i passi restano
  await page.evaluate(() => { const e = JSON.parse(localStorage.getItem('pp_eve')); e.done.date = '2000-01-01'; localStorage.setItem('pp_eve', JSON.stringify(e)); });
  await page.reload(); await ready(page);
  assert.equal(await page.locator('#eveninglist .taskitem.done').count(), 0);
  assert.equal(await page.locator('#eveninglist .taskitem').count(), 5);
  await page.selectOption('#sleepmin', '45'); await page.click('#startsleep');
  await page.waitForFunction(() => window.primoPasso.channels.length === 2 && window.primoPasso.channels.every(c => !c.audio.paused), null, { timeout: 8000 });
  assert.match(await page.textContent('#remaining'), /^(44|45):\d\d rimanenti$/);
  assert.equal(await page.inputValue('#timer'), 'custom'); // 45 min non è tra le durate predefinite
  assert.equal(await page.inputValue('#timercustom'), '45');
  assert.deepEqual(errors, []);
  await page.close();
});

test('respirazione guidata: fasi e chiusura', async () => {
  const { page, errors } = await open({ config: { minuteMs: 3000, mode: 'full' } });
  await page.click('#breathopen');
  assert.equal(await page.isVisible('#breathdlg'), true);
  await page.selectOption('#breathmin', '1'); await page.click('#breathgo');
  assert.equal((await page.textContent('#breathtext')).trim(), 'Inspira');
  await page.waitForFunction(() => document.getElementById('breathtext').textContent.trim() === 'Espira', null, { timeout: 8000 });
  assert.match(await page.getAttribute('#breathcircle', 'style') ?? '', /scale/);
  await page.click('#breathgo');
  assert.equal((await page.textContent('#breathtext')).trim(), 'Fermato');
  await page.click('#breathclose');
  assert.equal(await page.isVisible('#breathdlg'), false);
  assert.deepEqual(errors, []);
  await page.close();
});

test('promemoria: "quando… allora…" una volta al giorno; sveglia graduale', async () => {
  const { page, errors } = await open({ config: { mode: 'full' } });
  const now = await page.evaluate(() => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; });
  await page.evaluate(() => { document.getElementById('intent').open = true; });
  await page.fill('#intentwhen', 'finisco il caffè'); await page.fill('#intentthen', 'apro il file'); await page.fill('#intenttime', now);
  await page.check('#intenton');
  assert.match(await page.textContent('#intentshow'), /Quando finisco il caffè, allora apro il file\./);
  await page.evaluate(() => window.primoPasso.focus.checkReminders());
  assert.match(await page.textContent('#status'), /Quando finisco il caffè, allora apro il file/);
  await page.evaluate(() => window.primoPasso.status(''));
  await page.evaluate(() => window.primoPasso.focus.checkReminders());
  assert.equal((await page.textContent('#status')).trim(), '', 'il promemoria non deve ripetersi nello stesso giorno');
  await page.evaluate(() => window.primoPasso.focus.fireReminder('wake'));
  assert.equal(await page.evaluate(() => window.primoPasso.config.fadeIn), 60000, 'la sveglia sale piano');
  await page.waitForFunction(() => window.primoPasso.channels.length > 0 && !window.primoPasso.channels[0].audio.paused, null, { timeout: 8000 });
  assert.deepEqual(errors, []);
  await page.close();
});

test('avviso al partner: testo condiviso o copiato', async () => {
  const { page, errors } = await open({ config: { minuteMs: 60000 }, storage: { pp_cfg: { work: 25, brk: 5, cycles: 1 } } });
  await page.evaluate(() => { window.__shared = null; navigator.share = async d => { window.__shared = d.text; }; });
  await page.fill('#firststep', 'scrivere il titolo');
  await page.click('#startsession'); await waitPhase(page, 'work');
  await page.click('#partner');
  assert.equal(await page.evaluate(() => window.__shared), 'Inizio 25 minuti su: scrivere il titolo. Ti scrivo alla fine.');
  await page.click('#endsession');
  assert.deepEqual(errors, []);
  await page.close();
});

test('collegamento rapido della PWA: ?azione=sonno evidenzia il pulsante', async () => {
  const { page, errors } = await open({ query: '?azione=sonno' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'qsleep');
  assert.match(await page.textContent('#status'), /Premi il pulsante/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('telefono (375 px): nessuno scroll orizzontale in vista semplice e completa', async () => {
  const { page, errors } = await open({ viewport: { width: 375, height: 800 } });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(await wide() <= 0, 'scroll orizzontale nella vista semplice');
  await page.click('#modefull');
  assert.ok(await wide() <= 0, 'scroll orizzontale nella vista completa');
  await page.click('#startsession'); await waitPhase(page, 'work');
  assert.ok(await wide() <= 0, 'scroll orizzontale durante la sessione');
  await page.click('#endsession');
  assert.deepEqual(errors, []);
  await page.close();
});

test('dati salvati non validi non bloccano l\'app', async () => {
  const bad = { pp_cfg: 'x', pp_parked: [null, { text: 5 }, { text: 'ok' }], pp_tasks: { a: 1 }, pp_stats: [1], pp_eve: { items: 'no', bed: '99:99' },
    pp_attn: ['a', -4, 12], pp_intent: [], pp_fired: 7, pp_mode: 'strano' };
  const { page, errors } = await open({ storage: bad });
  assert.equal(await page.evaluate(() => document.body.dataset.mode), 'simple');
  assert.equal(await page.evaluate(() => window.primoPasso.focus.getParked().length), 1);
  assert.equal(await page.evaluate(() => window.primoPasso.focus.cfg().work), 25);
  assert.equal(await page.evaluate(() => window.primoPasso.focus.getTasks().length), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('file singolo (file://): la sessione funziona e i suoni incorporati bastano', async () => {
  const { page, errors } = await open({ file: true, config: { minuteMs: 60000 } });
  await page.click('#startsession'); await waitPhase(page, 'work');
  const urls = await page.evaluate(() => window.primoPasso.channels.map(c => c.url));
  assert.deepEqual(urls, ['noise:brown', 'audio/rain-indoors.mp3']);
  await page.waitForFunction(() => window.primoPasso.channels.every(c => !c.audio.paused && !c.li.querySelector('.err')), null, { timeout: 8000 });
  await page.click('#skipphase'); await waitPhase(page, 'break');
  await page.waitForFunction(() => window.primoPasso.channels.length === 2 && window.primoPasso.channels.every(c => !c.audio.paused && !c.li.querySelector('.err')), null, { timeout: 8000 });
  await page.click('#endsession');
  assert.deepEqual(errors, []);
  await page.close();
});

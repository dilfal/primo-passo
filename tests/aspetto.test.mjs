// Test dell'aspetto grafico (Playwright, Chromium): impaginazione su telefono, stato dei canali, scene dello sfondo.
// Usa primo-passo.html da file://, quindi non serve un server. Uso: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const url = pathToFileURL(fileURLToPath(new URL('../primo-passo.html', import.meta.url))).href;
let browser;
before(async () => { browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }); });
after(async () => { await browser?.close(); });

async function open(options) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__PP_CONFIG__ = { mode: 'full' }; }); // vista completa: qui si controlla il mixer
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => document.querySelectorAll('#catalog option').length > 0);
  return { ctx, page, errors };
}
const addCamino = async page => {
  const v = await page.evaluate(() => [...document.querySelectorAll('#catalog option')].find(o => o.textContent.includes('Camino')).value);
  await page.selectOption('#catalog', v);
  await page.click('#add');
};

test('telefono (375 px): nessuno scroll orizzontale, stato dei canali visibile', async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 375, height: 800 }, deviceScaleFactor: 1 });
  await page.uncheck('#autovideo');
  await addCamino(page);
  const li = page.locator('#channels li').first();
  await page.waitForFunction(() => document.querySelector('#channels li')?.dataset.state === 'paused');
  assert.equal(await li.locator('.state').textContent(), 'In pausa');
  await li.locator('.tg').click();
  await page.waitForFunction(() => document.querySelector('#channels li').dataset.state === 'playing', null, { timeout: 10000 });
  assert.equal(await li.locator('.state').textContent(), 'In riproduzione');
  assert.equal(await li.locator('.tg').getAttribute('aria-pressed'), 'true');
  const wide = await page.evaluate(() => [document.documentElement.scrollWidth,
    ...[...document.querySelectorAll('main *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + .5 || r.left < -.5); }).map(e => e.id || e.className || e.tagName)]);
  assert.deepEqual(wide, [375], 'elementi più larghi dello schermo');
  await li.locator('.tg').click();
  await page.waitForFunction(() => document.querySelector('#channels li').dataset.state === 'paused');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('scene dello sfondo: tutte disegnano senza errori, canvas alla risoluzione dello schermo', async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 640, height: 480 }, deviceScaleFactor: 2 });
  const scenes = await page.$$eval('#scene option', os => os.map(o => o.value));
  assert.ok(scenes.includes('embers'));
  for (const s of scenes) {
    await page.selectOption('#scene', s);
    await page.waitForTimeout(150);
    const st = await page.evaluate(() => {
      const c = document.getElementById('bg'), px = c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data;
      return { w: c.width, h: c.height, alpha: px[3] };
    });
    assert.equal(st.w, 1280, s); assert.equal(st.h, 960, s);
    assert.equal(st.alpha, 255, `scena ${s}: canvas non disegnato`);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('movimento ridotto: la scena resta visibile ma ferma', async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 400, height: 300 }, reducedMotion: 'reduce' });
  await page.selectOption('#scene', 'rain');
  assert.ok(await page.isVisible('#bg'));
  const a = await page.evaluate(() => document.getElementById('bg').toDataURL());
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.getElementById('bg').toDataURL()), a);
  assert.deepEqual(errors, []);
  await ctx.close();
});

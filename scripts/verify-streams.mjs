// Uso: node scripts/verify-streams.mjs [--write] [--report FILE]
// Controlla stream audio (streams.json) e video (videos.json).
//   --write         aggiorna il campo "verified" (e "verified_on") nei file JSON
//   --report FILE   scrive un riepilogo in Markdown (usato dalla GitHub Action)
// Esce con codice 1 se un elemento che era "verified": true ora non funziona.
// Dietro un proxy HTTP: NODE_USE_ENV_PROXY=1 node scripts/verify-streams.mjs
import { readFile, writeFile, access } from 'node:fs/promises';

const args = process.argv.slice(2);
const write = args.includes('--write');
const reportFile = args.includes('--report') ? args[args.indexOf('--report') + 1] : null;
const today = new Date().toISOString().slice(0, 10);
const TIMEOUT = 15000;
const root = new URL('../', import.meta.url);
// Wikimedia chiede uno User-Agent con un contatto e limita le richieste ravvicinate (HTTP 429)
const UA = 'PrimoPassoVerify/0.3 (https://github.com/dilfal/primo-passo)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function checkAudio(s) {
  if (s.url.startsWith('noise:')) return { ok: true, info: "rumore generato nell'app" };
  if (!/^https?:/i.test(s.url)) { // file locale nel repository
    const ok = await access(new URL(s.url, root)).then(() => true, () => false);
    return { ok, info: ok ? 'file locale presente' : 'file locale mancante' };
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const r = await fetch(s.url, { signal: ctl.signal, headers: { 'Icy-MetaData': '0', 'User-Agent': UA } });
    const type = r.headers.get('content-type') || '';
    let ok;
    if (/\.m3u8(\?|$)/i.test(s.url)) ok = r.ok && (await r.text()).trimStart().startsWith('#EXTM3U'); // HLS
    else ok = r.ok && /audio|ogg|mpeg|aac/i.test(type);
    return { ok, info: `${r.status} ${type}` };
  } catch (e) {
    return { ok: false, info: e.cause?.code || e.name };
  } finally { clearTimeout(t); ctl.abort(); }
}

async function checkVideo(v) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(v.url, { signal: AbortSignal.timeout(TIMEOUT), headers: { Range: 'bytes=0-1023', 'User-Agent': UA } });
      const type = r.headers.get('content-type') || '';
      await r.body?.cancel();
      if (r.status === 429 && attempt < 4) { // troppe richieste: aspetta e riprova
        await sleep(Math.min(Number(r.headers.get('retry-after')) || 10 * attempt, 30) * 1000); continue;
      }
      return { ok: (r.status === 200 || r.status === 206) && /video|ogg|webm/i.test(type), info: `${r.status} ${type}` };
    } catch (e) { return { ok: false, info: e.cause?.code || e.name }; }
    finally { await sleep(2000); } // pausa tra una richiesta e l'altra
  }
}

const rows = [], broken = [], fixed = [];
async function run(fileName, key, check) {
  const file = new URL(fileName, root);
  const data = JSON.parse(await readFile(file, 'utf8'));
  for (const x of data[key]) {
    const { ok, info } = await check(x);
    console.log(ok ? 'OK  ' : 'FAIL', info, x.url);
    rows.push({ name: x.name, url: x.url, ok, info });
    if (x.verified && !ok) broken.push(x.name);
    if (!x.verified && ok) fixed.push(x.name);
    x.verified = ok;
    if (ok) x.verified_on = today;
  }
  if (write) await writeFile(file, JSON.stringify(data, null, 2) + '\n');
}

await run('streams.json', 'streams', checkAudio);
await run('videos.json', 'videos', checkVideo);

console.log(`\nNon più funzionanti: ${broken.length}. Ora funzionanti (prima non verificati): ${fixed.length}.`);
if (reportFile) {
  const esc = s => String(s).replace(/\|/g, '\\|');
  const md = [
    `Controllo del ${today}.`, '',
    `**Non più funzionanti (${broken.length}):** ${broken.map(esc).join(', ') || 'nessuno'}`, '',
    `**Ora funzionanti, prima non verificati (${fixed.length}):** ${fixed.map(esc).join(', ') || 'nessuno'}`, '',
    '| Esito | Nome | Risposta | URL |', '|---|---|---|---|',
    ...rows.map(r => `| ${r.ok ? '✅' : '❌'} | ${esc(r.name)} | ${esc(r.info)} | ${esc(r.url)} |`),
  ].join('\n');
  await writeFile(reportFile, md + '\n');
}
process.exitCode = broken.length ? 1 : 0;

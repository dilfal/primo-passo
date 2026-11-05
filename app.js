'use strict';
const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const clamp01 = (v, d = 1) => Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d;
let catalog = [];
let channels = []; // {name,url,vol,loop,audio,hls,li, want,played,live,attempt,retryTimer,stallTimer,okTimer,removed}
let timerEnd = 0, timerId = null;
let master = clamp01(store.get('master', 1)); // volume generale
let fade = 1; // fattore del fade-out del timer (1 = nessun fade)
// Volume effettivo del canale: volume del canale × generale × fade-out del timer × fade-in all'avvio, a 0 se in muto o escluso da un "solo"
const anySolo = () => channels.some(c => c.solo);
const gainOf = ch => ch.muted || (anySolo() && !ch.solo) ? 0 : ch.vol * master * fade * ch.fin;
const setVol = ch => { ch.audio.volume = Math.min(1, gainOf(ch)); };
// Parametri modificabili (anche dai test): attese tra i tentativi di riconnessione, timeout per uno stream bloccato, durata del fade-in
const config = { retryDelays: [2000, 5000, 10000, 30000, 30000], stallTimeout: 20000, stableAfter: 30000, fadeIn: 1500, ...window.__PP_CONFIG__ };

let noticeTimer;
const status = m => { clearTimeout(noticeTimer); $('status').textContent = m || ''; };
// Messaggio con pulsante "Annulla" (sparisce dopo 10 s o al messaggio successivo)
function notice(msg, undo) {
  status(msg);
  const b = document.createElement('button');
  b.textContent = 'Annulla';
  b.onclick = () => { undo(); status(''); };
  $('status').append(' ', b);
  noticeTimer = setTimeout(() => { if ($('status').contains(b)) status(''); }, 10000);
}

/* ---------- Ciclo senza pause (Web Audio) per i file locali ---------- */
// <audio loop> con gli MP3 lascia una piccola pausa alla giunzione (padding dell'encoder).
// Qui il file viene decodificato, si tolgono silenzi iniziali/finali e si ripete il buffer con loopStart/loopEnd.
let actx;
class LoopPlayer {
  constructor() { this.paused = true; this.error = null; this.loop = true; this.preload = 'none'; this._vol = 1; }
  get src() { return this._src || ''; }
  set src(u) { this._src = u; this._buf = null; }
  get volume() { return this._vol; }
  set volume(v) { this._vol = v; if (this._gain) this._gain.gain.value = v; }
  get currentTime() { // posizione nel ciclo, in secondi
    if (!this._node) return 0;
    const len = this._end - this._start;
    return this._start + ((actx.currentTime - this._t0) % len);
  }
  canPlayType() { return ''; }
  load() {}
  removeAttribute() { this.src = null; }
  async _decode() {
    const buf = await actx.decodeAudioData(await (await fetch(this._src)).arrayBuffer());
    const th = 1e-3; let a = buf.length, b = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      let i = 0; while (i < d.length && Math.abs(d[i]) < th) i++;
      let j = d.length - 1; while (j > i && Math.abs(d[j]) < th) j--;
      a = Math.min(a, i); b = Math.max(b, j);
    }
    this._buf = buf; this._start = a / buf.sampleRate; this._end = (b + 1) / buf.sampleRate;
  }
  // Due play() ravvicinati (doppio clic, "Avvia tutto") condividono la stessa attesa: prima creavano due
  // sorgenti e una restava a suonare senza poter essere fermata. Una pause() durante la decodifica annulla l'avvio.
  play() {
    this._want = true;
    if (!this.paused) return Promise.resolve();
    return this._pending ??= this._begin().finally(() => { this._pending = null; });
  }
  async _begin() {
    try {
      actx ??= new AudioContext();
      await actx.resume();
      if (!this._buf) await this._decode();
    } catch (e) { this.error = e; this.onerror?.(); throw e; }
    if (!this._want || !this.paused) return; // messo in pausa nel frattempo
    if (!this._gain) { this._gain = actx.createGain(); this._gain.connect(actx.destination); }
    this._gain.gain.value = this._vol;
    const n = this._node = actx.createBufferSource();
    n.buffer = this._buf; n.loop = true; n.loopStart = this._start; n.loopEnd = this._end;
    n.connect(this._gain); n.start(0, this._start); this._t0 = actx.currentTime;
    this.paused = false; this.error = null; this.onplay?.();
  }
  pause() {
    this._want = false;
    if (this.paused) return;
    this._node?.stop(); this._node?.disconnect(); this._node = null;
    this.paused = true; this.onpause?.();
  }
}

/* ---------- Rumori generati (Web Audio, niente rete né file) ---------- */
// URL "noise:<tipo>". Il buffer si genera una volta (8 s, stereo con canali indipendenti) e gira in ciclo come i file locali;
// la giunzione è sfumata con una dissolvenza incrociata, quindi non si sente nessuno scatto.
const NOISE_KINDS = ['white', 'pink', 'brown', 'fan', 'wind'];
const isNoise = u => typeof u === 'string' && u.startsWith('noise:');
function noiseChannel(kind, n, rate) {
  const X = Math.round(rate * .25), len = n + X, s = new Float32Array(len), w = () => Math.random() * 2 - 1;
  const lp = f => 1 - Math.exp(-2 * Math.PI * f / rate); // coefficiente di un filtro passa-basso a un polo
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, br = 0, y1 = 0, y2 = 0;
  const pink = x => { // filtro di Paul Kellet
    b0 = .99886 * b0 + x * .0555179; b1 = .99332 * b1 + x * .0750759; b2 = .969 * b2 + x * .153852;
    b3 = .8665 * b3 + x * .3104856; b4 = .55 * b4 + x * .5329522; b5 = -.7616 * b5 - x * .016898;
    const o = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + x * .5362) * .11; b6 = x * .115926; return o;
  };
  const a1 = lp(kind === 'fan' ? 700 : 1400), a2 = lp(160);
  for (let i = 0; i < len; i++) {
    const x = w();
    if (kind === 'white') s[i] = x;
    else if (kind === 'pink') s[i] = pink(x);
    else if (kind === 'brown') { br = (br + .02 * x) / 1.02; s[i] = br * 3.5; }
    else if (kind === 'fan') { y1 += a1 * (pink(x) - y1); s[i] = y1; } // pink filtrato: soffio sordo di un ventilatore
    else { // vento: banda 160–1400 Hz con raffiche lente (periodiche sulla lunghezza del buffer, per chiudere bene il ciclo)
      const p = pink(x); y1 += a1 * (p - y1); y2 += a2 * (p - y2);
      const t = i / n * 2 * Math.PI;
      s[i] = (y1 - y2) * (.6 + .25 * Math.sin(2 * t) + .15 * Math.sin(5 * t + 1));
    }
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (i < X) { const t = i / X * Math.PI / 2; out[i] = s[i] * Math.sin(t) + s[n + i] * Math.cos(t); } else out[i] = s[i];
  }
  let sum = 0; for (let i = 0; i < n; i++) sum += out[i] * out[i];
  const k = .12 / (Math.sqrt(sum / n) || 1); // stesso livello medio per tutti i tipi
  for (let i = 0; i < n; i++) out[i] = Math.max(-1, Math.min(1, out[i] * k));
  return out;
}
class NoisePlayer extends LoopPlayer {
  async _decode() {
    const kind = this._src.slice(6), rate = actx.sampleRate, n = Math.round(rate * 8);
    const buf = actx.createBuffer(2, n, rate);
    for (let c = 0; c < 2; c++) buf.copyToChannel(noiseChannel(kind, n, rate), c);
    this._buf = buf; this._start = 0; this._end = n / rate;
  }
}
const isLocalLoop = (url, loop) => 'AudioContext' in window && (isNoise(url) || (loop && url.startsWith('audio/')));

/* ---------- Validazione (canali salvati, preset, file importati) ---------- */
const MAX_CHANNELS = 30;
function validUrl(u) {
  if (typeof u !== 'string' || !u || u.length > 2048) return false;
  if (isNoise(u)) return NOISE_KINDS.includes(u.slice(6));
  if (u.startsWith('audio/')) return /^audio\/[\w-][\w.-]*$/.test(u) && !u.includes('..'); // file locali dell'app
  if (!/^https?:\/\//i.test(u)) return false;
  try { const x = new URL(u); return (x.protocol === 'http:' || x.protocol === 'https:') && !!x.hostname; } catch { return false; }
}
const defaultName = url => { try { return new URL(url, location.href).hostname || url; } catch { return url; } };
// Accetta solo i campi attesi, con tipi e valori controllati
function cleanChannel(c) {
  if (!c || typeof c !== 'object') return null;
  const url = typeof c.url === 'string' ? c.url.trim() : '';
  if (!validUrl(url)) return null;
  const name = (typeof c.name === 'string' && c.name.trim().slice(0, 100)) || defaultName(url).slice(0, 100);
  return { name, url, vol: clamp01(c.vol, 0.6), loop: c.loop === true };
}
const cleanChannels = list => (Array.isArray(list) ? list : []).slice(0, MAX_CHANNELS).map(cleanChannel).filter(Boolean);
const sceneNames = () => [...$('scene').options].map(o => o.value);
function cleanPreset(p) {
  if (!p || typeof p !== 'object' || !Array.isArray(p.channels)) return null;
  const out = { channels: cleanChannels(p.channels), scene: sceneNames().includes(p.scene) ? p.scene : 'stars' };
  // campi facoltativi (preset più vecchi non li hanno): volume generale, timer in minuti, id del video del catalogo
  if (typeof p.master === 'number' && Number.isFinite(p.master)) out.master = clamp01(p.master);
  if (typeof p.timer === 'number' && p.timer >= 1 && p.timer <= 1440) out.timer = p.timer;
  if (typeof p.video === 'string' && /^[\w-]{1,60}$/.test(p.video)) out.video = p.video;
  return out;
}
// "__proto__" come chiave di un oggetto normale cambierebbe il prototipo invece di salvare il preset
const cleanPresetName = n => typeof n === 'string' && n.trim() && n.trim() !== '__proto__' ? n.trim().slice(0, 80) : '';

/* ---------- Canali ---------- */
const resolveUrl = u => window.__AUDIO__?.[u] ?? u; // file locali incorporati nel .html
const isLoopPlayer = a => a instanceof LoopPlayer;
const isActive = ch => ch.want || !ch.audio.paused; // in riproduzione, in avvio o in riconnessione
function addChannel(name, url, vol = 0.6, loop = false) {
  if (!validUrl(url)) return status('URL non valido: deve iniziare con http(s)://');
  const audio = !isLocalLoop(url, loop) ? new Audio() : isNoise(url) ? new NoisePlayer() : new LoopPlayer();
  audio.preload = 'none';
  const ch = { name, url, vol, audio, hls: null, loop, want: false, played: false, live: false, attempt: 0,
    retryTimer: null, stallTimer: null, okTimer: null, removed: false,
    muted: false, solo: false, fin: 1, needFade: false, fadeTimer: null };
  audio.loop = loop; setVol(ch);
  if (isHls(url) && !nativeHls(audio)) {
    if (!useHlsJs()) status('HLS non supportato in questo browser (libreria hls.js non caricata).');
  } else audio.src = resolveUrl(url);
  const li = document.createElement('li');
  li.innerHTML = '<button class="tg">▶</button><span class="name"></span>' +
    '<input type="range" min="0" max="1" step="0.01"><button class="mute" aria-pressed="false">M</button>' +
    '<button class="solo" aria-pressed="false">S</button><button class="rm">✕</button>';
  li.querySelector('.name').textContent = name;
  // etichette con il nome del canale, per chi usa uno screen reader
  const lab = (sel, text) => li.querySelector(sel).setAttribute('aria-label', `${text}: ${name}`);
  lab('.tg', 'Play/Pausa'); lab('input', 'Volume'); lab('.mute', 'Muto'); lab('.solo', 'Solo'); lab('.rm', 'Rimuovi');
  li.querySelector('.mute').title = 'Muto per questo canale'; li.querySelector('.solo').title = 'Solo: ascolta solo questo canale';
  const range = li.querySelector('input'); range.value = vol;
  const rangeText = () => range.setAttribute('aria-valuetext', Math.round(range.value * 100) + '%'); rangeText();
  range.oninput = () => { ch.vol = +range.value; rangeText(); setVol(ch); persist(); };
  li.querySelector('.tg').onclick = () => isActive(ch) ? stop(ch) : play(ch);
  li.querySelector('.mute').onclick = () => { ch.muted = !ch.muted; mixState(); };
  li.querySelector('.solo').onclick = () => { ch.solo = !ch.solo; mixState(); };
  li.querySelector('.rm').onclick = () => { removeChannel(ch); refresh(); persist(); };
  audio.onplay = () => { if (isLoopPlayer(audio)) fadeIn(ch); paint(ch); updateSession(); }; // i player Web Audio non hanno "playing"
  audio.onpause = () => { ch.hls?.stopLoad(); clearStall(ch); paint(ch); updateSession(); };
  audio.onplaying = () => { // riproduzione partita davvero: da qui in poi un'interruzione fa scattare la riconnessione
    ch.played = true; clearStall(ch); setState(ch, ''); fadeIn(ch);
    clearTimeout(ch.okTimer); ch.okTimer = setTimeout(() => { ch.attempt = 0; }, config.stableAfter);
  };
  audio.onloadedmetadata = () => { if (!ch.hls) ch.live = !Number.isFinite(audio.duration); };
  audio.onerror = () => failed(ch, 'Impossibile riprodurre questo stream (URL non raggiungibile o formato non supportato).');
  audio.onended = () => { // una radio che "finisce" ha chiuso la connessione; un file normale è solo arrivato in fondo
    if (ch.live) failed(ch, 'Lo stream si è interrotto.');
    else { ch.want = false; paint(ch); }
  };
  audio.onwaiting = audio.onstalled = () => watchStall(ch);
  audio.onprogress = () => clearStall(ch);
  ch.li = li; channels.push(ch); paint(ch);
  $('channels').appendChild(li); refresh(); persist();
  return ch;
}
function showErr(li, msg) {
  let e = li.querySelector('.err');
  if (!e) { e = document.createElement('span'); e.className = 'err'; li.appendChild(e); }
  e.textContent = msg;
  const ch = channels.find(c => c.li === li); if (ch) paint(ch);
}
// Stato della riga del canale: data-state (usato dallo stile) + etichetta leggibile.
// Un messaggio temporaneo (es. "riconnessione…") prende il posto dell'etichetta finché c'è.
const STATE_LABEL = { playing: 'In riproduzione', paused: 'In pausa', error: 'Errore', reconnecting: 'Riconnessione…' };
function setState(ch, msg) { ch.msg = msg; paint(ch); }
function paint(ch) {
  const li = ch.li; if (!li) return;
  li.querySelector('.tg').textContent = isActive(ch) ? '❚❚' : '▶';
  const st = li.querySelector('.err') ? 'error' : ch.msg ? 'reconnecting' : !ch.audio.paused ? 'playing' : 'paused';
  li.dataset.state = st;
  let lab = li.querySelector('.state');
  if (!lab) { lab = document.createElement('span'); lab.className = 'state'; lab.setAttribute('role', 'status'); li.querySelector('.name').after(lab); }
  lab.textContent = ch.msg || STATE_LABEL[st];
  li.querySelector('.tg').setAttribute('aria-pressed', String(isActive(ch)));
}
// Muto e "solo": ricalcola i volumi e lo stato dei pulsanti di tutti i canali
function mixState() {
  const solo = anySolo();
  channels.forEach(c => {
    setVol(c);
    c.li.querySelector('.mute').setAttribute('aria-pressed', String(c.muted));
    c.li.querySelector('.solo').setAttribute('aria-pressed', String(c.solo));
    c.li.dataset.mix = c.muted ? 'muted' : solo && !c.solo ? 'silenced' : '';
  });
}
// Fade-in all'avvio chiesto dall'utente (non dopo una riconnessione o un buffering)
function fadeIn(ch) {
  if (!ch.needFade) return;
  ch.needFade = false; clearInterval(ch.fadeTimer); ch.fadeTimer = null;
  if (!(config.fadeIn > 0)) { ch.fin = 1; return setVol(ch); }
  const t = Date.now(); ch.fin = 0; setVol(ch);
  ch.fadeTimer = setInterval(() => { // setInterval e non rAF: in una scheda in background l'audio continua
    ch.fin = Math.min(1, (Date.now() - t) / config.fadeIn); setVol(ch);
    if (ch.fin >= 1) { clearInterval(ch.fadeTimer); ch.fadeTimer = null; }
  }, 50);
}
function endFadeIn(ch) { clearInterval(ch.fadeTimer); ch.fadeTimer = null; ch.needFade = false; ch.fin = 1; setVol(ch); }
const isHls = u => /\.m3u8(\?|$)/i.test(u);
// hls.js (MSE) ha la precedenza; la riproduzione HLS nativa serve solo dove MSE manca (es. iPhone)
const useHlsJs = () => !!(window.Hls && Hls.isSupported());
const nativeHls = a => !useHlsJs() && !!a.canPlayType('application/vnd.apple.mpegurl');
function attachHls(ch) {
  if (ch.hls || !isHls(ch.url) || nativeHls(ch.audio) || !useHlsJs()) return;
  const h = ch.hls = new Hls({ lowLatencyMode: false });
  let ready; ch.ready = new Promise(r => { ready = r; });
  h.once(Hls.Events.MANIFEST_PARSED, () => ready());
  h.on(Hls.Events.LEVEL_LOADED, (_, d) => { ch.live = !!d?.details?.live; });
  h.on(Hls.Events.ERROR, (_, d) => {
    if (!d.fatal || ch.hls !== h) return;
    h.destroy(); ch.hls = null; ready(); // sblocca l'eventuale attesa in start()
    failed(ch, 'Errore HLS: ' + d.type + ' / ' + d.details);
    ch.audio.pause();
  });
  h.loadSource(ch.url); h.attachMedia(ch.audio);
}
// Avvio chiesto dall'utente (pulsante, "Avvia tutto", spazio, controlli di sistema)
function play(ch) {
  if (ch.removed || (ch.want && (ch.retryTimer || !ch.audio.paused))) return; // già in riproduzione o in riconnessione
  ch.want = true; ch.played = !ch.audio.paused; ch.attempt = 0;
  ch.needFade = ch.audio.paused; // niente fade-in se sta già suonando
  ch.li.querySelector('.err')?.remove(); setState(ch, ''); paint(ch);
  return start(ch);
}
async function start(ch) {
  const resuming = !!ch.hls;
  attachHls(ch);
  const h = ch.hls;
  if (h) {
    if (resuming) h.startLoad(-1);
    await Promise.race([ch.ready, new Promise(r => setTimeout(r, 10000))]); // il src MSE è pronto dopo il parsing della playlist
    if (ch.hls !== h || !ch.want) return; // errore fatale (già gestito) o pausa durante l'attesa
  }
  try { setVol(ch); if (ch.audio.error) ch.audio.load(); await ch.audio.play(); }
  catch (e) {
    if (e.name === 'AbortError' || !ch.want || ch.removed) return; // interrotto da pausa/nuovo caricamento, o errore già gestito
    if (ch.played && !isLoopPlayer(ch.audio)) return scheduleRetry(ch);
    ch.want = false; showErr(ch.li, 'Riproduzione non riuscita: ' + e.name); paint(ch);
  }
}
// Pausa chiesta dall'utente (o dal timer): annulla anche le riconnessioni in corso
function stop(ch) {
  ch.want = false; cancelRetry(ch); clearStall(ch); setState(ch, ''); endFadeIn(ch);
  ch.audio.pause(); paint(ch);
}
function removeChannel(ch) {
  ch.removed = true; stop(ch);
  ch.hls?.destroy(); ch.hls = null;
  ch.audio.removeAttribute('src'); ch.audio.load(); // chiude la connessione allo stream
  ch.li.remove(); channels = channels.filter(c => c !== ch);
  mixState(); // se era l'unico "solo", gli altri tornano a suonare
}

/* ---------- Riconnessione automatica ---------- */
// Se un canale che stava suonando si ferma per un errore (o la radio chiude la connessione, o resta bloccato),
// si riprova con attese crescenti (config.retryDelays). Niente tentativi se l'utente l'ha messo in pausa o rimosso,
// né se lo stream non è mai partito (URL sbagliato: l'errore si mostra subito).
function failed(ch, msg) {
  if (ch.removed || !ch.want) return; // in pausa: il prossimo play() ricarica lo stream
  clearStall(ch);
  if (ch.played && !isLoopPlayer(ch.audio)) return scheduleRetry(ch);
  ch.want = false; showErr(ch.li, msg); paint(ch);
}
function scheduleRetry(ch) {
  if (ch.retryTimer || ch.removed || !ch.want) return;
  const delays = config.retryDelays, n = delays.length;
  clearTimeout(ch.okTimer);
  if (ch.attempt >= n) {
    stop(ch);
    showErr(ch.li, `Stream non raggiungibile: ${n} tentativi di riconnessione non riusciti.`);
    return;
  }
  const wait = delays[ch.attempt++];
  setState(ch, `riconnessione… tra ${Math.max(1, Math.round(wait / 1000))} s (tentativo ${ch.attempt}/${n})`);
  ch.retryTimer = setTimeout(() => { ch.retryTimer = null; reconnect(ch); }, wait);
  paint(ch);
}
function reconnect(ch) {
  if (!ch.want || ch.removed) return;
  setState(ch, `riconnessione… (tentativo ${ch.attempt}/${config.retryDelays.length})`);
  ch.hls?.destroy(); ch.hls = null;
  if (!isHls(ch.url) || nativeHls(ch.audio)) ch.audio.src = resolveUrl(ch.url); // riapre la connessione
  start(ch);
}
function cancelRetry(ch) {
  clearTimeout(ch.retryTimer); ch.retryTimer = null;
  clearTimeout(ch.okTimer); ch.okTimer = null;
}
// "waiting"/"stalled" sono spesso passeggeri: si riconnette solo se per config.stallTimeout non arrivano dati
// e la riproduzione non avanza (hls.js gestisce da sé i propri timeout di rete)
function watchStall(ch) {
  if (ch.stallTimer || ch.hls || !ch.want || !ch.played || ch.audio.paused) return;
  const t = ch.audio.currentTime;
  ch.stallTimer = setTimeout(() => {
    ch.stallTimer = null;
    if (ch.want && !ch.audio.paused && ch.audio.currentTime - t < 0.5) failed(ch, 'Lo stream si è bloccato.');
  }, config.stallTimeout);
}
function clearStall(ch) { clearTimeout(ch.stallTimer); ch.stallTimer = null; }
// Tornata la rete: i canali in attesa riprovano subito
addEventListener('online', () => channels.forEach(ch => {
  if (ch.retryTimer) { clearTimeout(ch.retryTimer); ch.retryTimer = null; reconnect(ch); }
}));

const refresh = () => { $('empty').hidden = channels.length > 0; updateSession(); renderCredits(); };
// Licenza e crediti dei suoni del catalogo presenti nel mixer (la licenza dei brani richiede di citare l'autore)
function renderCredits() {
  const ul = $('creditlist'), seen = new Set(); ul.replaceChildren();
  for (const ch of channels) {
    const s = catalog.find(x => x.url === ch.url);
    if (!s || seen.has(s.id) || !(s.credit || s.license)) continue;
    seen.add(s.id);
    const li = document.createElement('li'); li.append(`${s.name}: ${s.credit || s.license}`);
    if (/^https?:\/\//.test(s.source_page || '')) {
      const a = document.createElement('a'); a.href = s.source_page; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'fonte'; li.append(' · ', a);
    }
    ul.append(li);
  }
  $('credits').hidden = !ul.children.length;
}
// Controlli multimediali del sistema (cuffie, schermata di blocco): mostra i canali in riproduzione
function updateSession() {
  if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
  const on = channels.filter(c => !c.audio.paused).map(c => c.name);
  navigator.mediaSession.metadata = new MediaMetadata({ title: on.join(' + ') || 'Primo Passo', artist: 'Primo Passo' });
  navigator.mediaSession.playbackState = on.length ? 'playing' : 'paused';
}
function setMaster(v) {
  master = Math.round(clamp01(v, master) * 100) / 100;
  $('master').value = master; store.set('master', master); channels.forEach(setVol);
  $('master').setAttribute('aria-valuetext', Math.round(master * 100) + '%');
}
$('master').oninput = () => setMaster(+$('master').value);
const persist = () => store.set('channels', channels.map(({ name, url, vol, loop }) => ({ name, url, vol, loop })));
function loadChannels(list) {
  channels.slice().forEach(removeChannel); // prima restavano attivi hls.js e la connessione dei canali tolti
  cleanChannels(list).forEach(c => addChannel(c.name, c.url, c.vol, c.loop));
  refresh(); persist();
}
const playAll = () => channels.forEach(ch => play(ch));
const stopAll = () => channels.forEach(ch => stop(ch));
$('playall').onclick = playAll;
$('stopall').onclick = stopAll;
$('add').onclick = () => {
  const s = catalog[$('catalog').value]; if (!s) return;
  if (addChannel(s.name, s.url, 0.6, !!s.loop)) status('');
  if (s.scene) setScene(s.scene);
  if ($('autovideo').checked) { // video di sfondo dello stesso tipo del suono, se c'è
    const same = videos.flatMap((v, i) => v.verified && v.kind === s.kind ? [i] : []); // se ce n'è più d'uno, ne sceglie uno a caso
    if (same.length) { $('bgcatalog').value = same[Math.floor(Math.random() * same.length)]; $('bgcatalog').onchange({ target: $('bgcatalog') }); }
  }
};
$('addcustom').onclick = () => {
  const url = $('customurl').value.trim();
  if (!url) return;
  if (!validUrl(url)) return status('URL non valido: deve iniziare con http(s)://'); // prima new URL() poteva lanciare un'eccezione
  if (!addChannel($('customname').value.trim().slice(0, 100) || defaultName(url), url)) return;
  $('customurl').value = $('customname').value = ''; status('');
};
$('customurl').onkeydown = e => { if (e.key === 'Enter') $('addcustom').click(); };

/* ---------- Scorciatoie da tastiera ---------- */
// Spazio = avvia/ferma tutto, M = muto generale, ↑/↓ = volume generale.
// Ignorate nei campi di testo e nei menu; lo spazio è ignorato anche su pulsanti, link ed etichette, che lo usano già.
const isField = el => !!el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));
function toggleAll() { if (channels.some(isActive)) stopAll(); else playAll(); }
function toggleMute() {
  if (master > 0) { store.set('premute', master); setMaster(0); status('Muto'); }
  else { const v = clamp01(store.get('premute', 1)); setMaster(v > 0 ? v : 1); status(`Volume generale: ${Math.round(master * 100)}%`); }
}
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isField(e.target)) return;
  if (e.key === ' ') {
    if (e.target.closest?.('button, a, summary, label, [tabindex]')) return;
    e.preventDefault(); if (!e.repeat) toggleAll();
  } else if (e.key === 'm' || e.key === 'M') {
    if (!e.repeat) toggleMute();
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    setMaster(master + (e.key === 'ArrowUp' ? 0.05 : -0.05));
    status(`Volume generale: ${Math.round(master * 100)}%`);
  }
});
// Le etichette che fanno da pulsante per un <input type="file"> nascosto diventano raggiungibili da tastiera
document.querySelectorAll('label.file').forEach(l => {
  l.tabIndex = 0; l.setAttribute('role', 'button');
  l.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); l.querySelector('input')?.click(); }
  });
});

/* ---------- Timer con fade-out ---------- */
const fmtTime = ms => { // mm:ss (i minuti possono superare 59, es. 90:00)
  const s = Math.max(0, Math.ceil(ms / 1000));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
};
const MAX_TIMER_MIN = 1440;
function setFade(f) { if (f !== fade) { fade = f; channels.forEach(setVol); } }
let timerMin = 0; // durata scelta (non il tempo rimanente)
// Il timer si ricorda in localStorage: dopo un ricaricamento riparte dal tempo che resta (vedi init)
function startTimer(min, endAt) {
  clearInterval(timerId); timerId = null; $('remaining').textContent = '';
  setFade(1); // annullando il timer durante il fade i volumi tornavano a posto solo alla fine
  if (!(min > 0)) { timerMin = 0; store.set('timer', null); return; }
  timerMin = min; timerEnd = endAt ?? Date.now() + min * 60000;
  store.set('timer', { end: timerEnd, min });
  const tick = () => {
    const left = timerEnd - Date.now();
    if (left <= 0) {
      clearInterval(timerId); timerId = null; timerMin = 0; store.set('timer', null);
      $('timer').value = '0'; showCustomTimer(false); $('remaining').textContent = '';
      stopAll(); setFade(1); return;
    }
    $('remaining').textContent = fmtTime(left) + ' rimanenti';
    setFade(left < 30000 ? left / 30000 : 1); // fade ultimi 30 s (vale anche se si cambia il volume nel frattempo)
  };
  tick(); timerId = setInterval(tick, 500);
}
function showCustomTimer(on) { $('timercustom').hidden = $('timerset').hidden = !on; }
// Mostra nei controlli la durata di un timer già avviato (da preset o da ricaricamento)
function showTimerUi(min) {
  const preset = [...$('timer').options].some(o => o.value === String(min));
  $('timer').value = preset ? String(min) : 'custom';
  showCustomTimer(!preset);
  if (!preset) $('timercustom').value = min;
}
$('timer').onchange = () => {
  const v = $('timer').value;
  showCustomTimer(v === 'custom');
  if (v === 'custom') { startTimer(0); $('timercustom').focus(); return; }
  startTimer(+v);
};
$('timerset').onclick = () => {
  const min = parseFloat($('timercustom').value.replace(',', '.'));
  if (!(min >= 1 && min <= MAX_TIMER_MIN)) return status(`Durata del timer non valida: da 1 a ${MAX_TIMER_MIN} minuti.`);
  status(''); startTimer(min);
};
$('timercustom').onkeydown = e => { if (e.key === 'Enter') $('timerset').click(); };

/* ---------- Preset ---------- */
// Letti sempre attraverso la validazione: localStorage potrebbe contenere dati vecchi o modificati a mano
function loadPresets() {
  const raw = store.get('presets', {}), all = Object.create(null);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) { const n = cleanPresetName(k), p = cleanPreset(v); if (n && p) all[n] = p; }
  }
  return all;
}
function renderPresets() {
  const ul = $('presets'); ul.innerHTML = '';
  const all = loadPresets();
  Object.keys(all).forEach(name => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="name"></span><button class="load">Carica</button><button class="rm" aria-label="Elimina preset">✕</button>';
    li.querySelector('.name').textContent = name;
    const [load, del] = li.querySelectorAll('button');
    load.onclick = () => applyPreset(all[name]);
    del.onclick = () => {
      const prev = all[name]; delete all[name]; store.set('presets', all); renderPresets();
      notice(`Preset «${name}» eliminato.`, () => restorePreset(name, prev));
    };
    ul.appendChild(li);
  });
}
function restorePreset(name, p) { // per "Annulla" dopo un'eliminazione o una sovrascrittura
  const all = loadPresets();
  if (p) all[name] = p; else delete all[name];
  store.set('presets', all); renderPresets();
}
function applyPreset(p) {
  loadChannels(p.channels); setScene(p.scene);
  if (p.master !== undefined) setMaster(p.master);
  if (p.timer !== undefined) { showTimerUi(p.timer); startTimer(p.timer); }
  if (p.video !== undefined) {
    const i = videos.findIndex(v => v.id === p.video);
    if (i >= 0 && [...$('bgcatalog').options].some(o => o.value === String(i))) { $('bgcatalog').value = i; $('bgcatalog').onchange({ target: $('bgcatalog') }); }
  }
}
$('presetextras').onchange = () => store.set('presetextras', $('presetextras').checked);
$('save').onclick = () => {
  const name = cleanPresetName($('presetname').value); if (!name) return status('Dai un nome valido al preset.');
  const all = loadPresets(), prev = all[name];
  const p = { channels: channels.map(({ name, url, vol, loop }) => ({ name, url, vol, loop })), scene: $('scene').value };
  if ($('presetextras').checked) { // volume generale, timer in corso e video del catalogo
    p.master = master;
    if (timerId && timerMin > 0) p.timer = timerMin;
    const v = videos[$('bgcatalog').value]; if (v?.id) p.video = v.id;
  }
  all[name] = p;
  store.set('presets', all); $('presetname').value = ''; renderPresets();
  if (prev) notice(`Preset «${name}» sovrascritto.`, () => restorePreset(name, prev)); else status('');
};
// Esporta tutti i preset salvati in un file JSON
$('exportpresets').onclick = () => {
  const presets = loadPresets();
  if (!Object.keys(presets).length) return status('Nessun preset da esportare: salvane prima uno.');
  const data = { format: 'primo-passo-presets', version: 1, exported: new Date().toISOString(), presets };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = `primo-passo-preset-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status(`Esportati ${Object.keys(presets).length} preset.`);
};
// Importa da file: il contenuto non è affidabile, si tengono solo i campi attesi (vedi cleanPreset/cleanChannel)
const MAX_IMPORT_BYTES = 1024 * 1024, MAX_IMPORT_PRESETS = 200;
function importPresets(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('il file non è un JSON valido'); }
  if (!data || typeof data !== 'object' || !data.presets || typeof data.presets !== 'object' || Array.isArray(data.presets)
    || (data.format !== undefined && data.format !== 'primo-passo-presets')) throw new Error('il file non contiene preset di Primo Passo');
  const all = loadPresets(); let added = 0, skipped = 0;
  for (const [k, v] of Object.entries(data.presets).slice(0, MAX_IMPORT_PRESETS)) {
    const base = cleanPresetName(k), p = cleanPreset(v);
    if (!base || !p) { skipped++; continue; }
    let name = base;
    for (let i = 2; name in all; i++) name = `${base} (${i})`; // non sovrascrive i preset esistenti
    all[name] = p; added++;
  }
  store.set('presets', all); renderPresets();
  return { added, skipped };
}
$('importpresets').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    if (f.size > MAX_IMPORT_BYTES) throw new Error('file troppo grande');
    const { added, skipped } = importPresets(await f.text());
    status(`Importati ${added} preset` + (skipped ? ` (${skipped} scartati perché non validi).` : '.'));
  } catch (err) { status('Importazione non riuscita: ' + err.message + '.'); }
};


/* ---------- Sfondo ---------- */
// Scene su canvas. Cielo e sagome sono disegnati una volta su canvas fuori schermo (a ogni resize o cambio scena);
// ogni fotogramma ridisegna solo le particelle. z = profondità (0 lontano, 1 vicino) per la parallasse;
// il movimento dipende dal tempo reale (dt), quindi la velocità è la stessa a 60 o 120 Hz.
// Con "riduci movimento" si disegna un solo fotogramma fermo; sotto un video o un'immagine il canvas non si ridisegna.
const cv = $('bg'), g = cv.getContext('2d');
let calm = false; // sfondo fermo (modalità concentrazione), anche senza "riduci movimento"
let W, H, dpr = 1, scene = 'stars', parts = [], fx = [], raf, t0 = 0, back, front, seaGr = [], aur, aurX;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const SKY = { // colori del cielo: alto, centro, orizzonte
  stars: ['#03050d', '#0a1030', '#1c2152'], rain: ['#080c15', '#121a2a', '#222c40'],
  fireflies: ['#03060d', '#071622', '#0d2626'], aurora: ['#010309', '#04112a', '#0a2638'],
  waves: ['#03061a', '#0b1736', '#28336a'], embers: ['#050308', '#110812', '#2b0f0d'],
  none: ['#070b18', '#0b1126', '#141b3a']
};
const rnd = (a, b) => a + Math.random() * (b - a);
function offscreen(w, h, scale = 1) {
  const c = document.createElement('canvas'); c.width = Math.ceil(w * scale); c.height = Math.ceil(h * scale);
  const x = c.getContext('2d'); x.scale(scale, scale); return [c, x];
}
function sprite(r, rgb, a = .9) { // alone radiale riutilizzabile (molto più leggero di un gradiente per particella)
  const [c, x] = offscreen(r * 2, r * 2), gr = x.createRadialGradient(r, r, 0, r, r, r);
  gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(.2, `rgba(${rgb},${a * .5})`);
  gr.addColorStop(.5, `rgba(${rgb},${a * .12})`); gr.addColorStop(1, `rgba(${rgb},0)`);
  x.fillStyle = gr; x.fillRect(0, 0, r * 2, r * 2); return c;
}
function strip(stops) { // striscia verticale per le cortine dell'aurora
  const [c, x] = offscreen(1, 256), gr = x.createLinearGradient(0, 0, 0, 256);
  stops.forEach(([o, col]) => gr.addColorStop(o, col)); x.fillStyle = gr; x.fillRect(0, 0, 1, 256); return c;
}
const GLOW = { star: sprite(32, '205,218,255'), fly: sprite(32, '205,255,130'), ember: sprite(32, '255,140,50'), hearth: sprite(256, '255,95,35', .5), moon: sprite(64, '185,200,255', .6) };
const CURTAIN = [
  strip([[0, 'rgba(90,110,255,0)'], [.5, 'rgba(70,200,220,.22)'], [.84, 'rgba(70,255,170,.7)'], [.95, 'rgba(170,255,210,.8)'], [1, 'rgba(70,255,170,0)']]),
  strip([[0, 'rgba(200,90,255,0)'], [.45, 'rgba(170,90,255,.3)'], [.85, 'rgba(90,170,255,.6)'], [.96, 'rgba(160,230,255,.8)'], [1, 'rgba(90,170,255,0)']])
];

function resize() {
  dpr = saver ? 1 : Math.min(devicePixelRatio || 1, 2); W = innerWidth; H = innerHeight;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  initParts();
  if (scene === 'none' || still.matches || calm) draw(8000, 0);
}
// Sagoma di colline/montagne: somma di sinusoidi (peak = creste più appuntite)
const ridgeY = (i, base, amp, seed, peak = 0) => base + Math.sin(i / 260 + seed) * amp + Math.sin(i / 110 + seed * 2.3) * amp * .45 +
  Math.sin(i / 37 + seed * 4.1) * amp * .1 - (peak ? Math.abs(Math.sin(i / 150 + seed)) * amp * peak : 0);
function ridge(x, base, amp, col, seed, peak) {
  x.fillStyle = col; x.beginPath(); x.moveTo(-10, H + 10);
  for (let i = -10; i <= W + 10; i += 6) x.lineTo(i, ridgeY(i, base, amp, seed, peak));
  x.lineTo(W + 10, H + 10); x.fill();
}
function bake() { // cielo (dietro) e sagome (davanti) della scena corrente
  const [b, x] = offscreen(W, H, dpr), [c0, c1, c2] = SKY[scene];
  const glow = (cx, cy, r, col) => { const q = x.createRadialGradient(cx, cy, 0, cx, cy, r); q.addColorStop(0, col); q.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = q; x.fillRect(0, 0, W, H); };
  const sky = x.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, c0); sky.addColorStop(.6, c1); sky.addColorStop(1, c2);
  x.fillStyle = sky; x.fillRect(0, 0, W, H);
  back = b; front = null; seaGr = [];
  const M = Math.max(W, H);
  if (scene === 'stars') // via lattea: nubi tenui lungo una diagonale
    for (let i = 0; i < 16; i++) { const k = i / 15; glow(W * (-.1 + k * 1.2) + rnd(-50, 50), H * (.95 - k * .85) + rnd(-50, 50), M * rnd(.1, .2), `rgba(${rnd(120, 175) | 0},${rnd(125, 160) | 0},255,.05)`); }
  if (scene === 'none') glow(W * .5, 0, M * .7, 'rgba(70,90,180,.18)');
  if (scene === 'rain') { glow(W * .3, H * .1, M * .6, 'rgba(110,130,170,.10)'); }
  if (scene === 'aurora') { glow(W * .5, H * .75, M * .55, 'rgba(40,200,150,.10)'); [aur, aurX] = offscreen(W, H, .25); }
  if (scene === 'embers') { glow(W * .5, H * 1.1, M * .75, 'rgba(255,90,30,.28)'); glow(W * .5, H * 1.05, M * .35, 'rgba(255,150,60,.18)'); }
  if (scene === 'fireflies') glow(W * .5, H * .8, M * .6, 'rgba(60,140,110,.10)');
  if (scene === 'waves') { // luna con alone e foschia all'orizzonte
    const mx = W * .72, my = H * .2, mr = Math.max(14, Math.min(W, H) * .045);
    glow(mx, my, mr * 9, 'rgba(170,190,255,.16)'); glow(mx, my, mr * 3, 'rgba(200,215,255,.18)');
    const d = x.createRadialGradient(mx - mr * .3, my - mr * .3, 0, mx, my, mr);
    d.addColorStop(0, '#fbfcff'); d.addColorStop(1, '#cfd8f5'); x.fillStyle = d; x.beginPath(); x.arc(mx, my, mr, 0, 6.29); x.fill();
    glow(W * .5, H * .6, M * .5, 'rgba(110,130,220,.10)');
    const hz = H * .6;
    for (let i = 0; i < 6; i++) { // un gradiente per strato d'acqua (dal più lontano, chiaro, al più vicino, scuro)
      const k = i / 5, gr = g.createLinearGradient(0, hz + (H - hz) * .9 * k ** 1.4 - 20, 0, H);
      gr.addColorStop(0, `rgb(${30 - 20 * k | 0},${41 - 27 * k | 0},${84 - 52 * k | 0})`); gr.addColorStop(1, `rgb(${9 - 4 * k | 0},${14 - 6 * k | 0},${32 - 14 * k | 0})`);
      seaGr.push(gr);
    }
  }
  if (scene === 'fireflies' || scene === 'aurora') {
    const [f, y] = offscreen(W, H, dpr); front = f;
    if (scene === 'aurora') {
      ridge(y, H * .8, H * .05, '#0a1424', 1.3, 1.6); ridge(y, H * .88, H * .045, '#050a13', 4.2, 1.2);
    } else {
      ridge(y, H * .78, H * .035, '#061412', .7); ridge(y, H * .87, H * .03, '#030b0a', 3.1);
      y.strokeStyle = '#030b0a'; y.lineWidth = 1.2; y.beginPath(); // fili d'erba sul primo piano
      for (let i = 0; i < W; i += 3) {
        const base = ridgeY(i, H * .87, H * .03, 3.1) + 2, h = rnd(5, 18);
        y.moveTo(i, base); y.quadraticCurveTo(i + rnd(-3, 3), base - h * .6, i + rnd(-6, 6), base - h);
      }
      y.stroke();
    }
  }
}
function initParts() {
  bake();
  const area = W * H / (1280 * 800), n = c => Math.round(c * Math.min(1.6, Math.max(.45, area)));
  const star = maxY => ({ x: rnd(0, W), y: rnd(0, maxY), z: Math.random() ** 2.2, s: rnd(.4, 1.6), p: rnd(0, 6.28) });
  fx = [];
  parts = scene === 'stars' ? Array.from({ length: n(280) }, () => star(H))
    : scene === 'aurora' ? Array.from({ length: n(170) }, () => star(H * .8))
    : scene === 'waves' ? Array.from({ length: n(120) }, () => star(H * .57))
    : scene === 'rain' ? Array.from({ length: n(300) }, () => { const z = Math.random(); return { x: rnd(0, W * 1.2), y: rnd(-H, H), z, l: z < .45 ? 0 : z < .8 ? 1 : 2 }; }).sort((a, b) => a.l - b.l)
    : scene === 'fireflies' ? Array.from({ length: n(48) }, () => ({ x: rnd(0, W), y: rnd(H * .3, H), z: Math.random(), s: rnd(.6, 1.4), p: rnd(0, 6.28), a: rnd(0, 6.28) })).sort((a, b) => a.z - b.z)
    : scene === 'embers' ? Array.from({ length: n(110) }, () => ember({ y: rnd(0, H) }))
    : [];
}
function ember(p) {
  p.x = W / 2 + (Math.random() + Math.random() - 1) * W * .6; p.y ??= H + rnd(0, 40);
  p.z = Math.random(); p.v = rnd(25, 60); p.s = rnd(.5, 1.5); p.p = rnd(0, 6.28); return p;
}

function drawStars(t, dt, drift) {
  g.fillStyle = '#eef2ff';
  for (const p of parts) {
    p.x -= (1 + p.z * 8) * dt * drift; if (p.x < -10) p.x += W + 20; // parallasse: i vicini scorrono più in fretta
    const a = Math.min(1, Math.max(0, .3 + .55 * p.z + .3 * Math.sin(t / 1000 * p.s + p.p))), r = .6 + p.z * 1.5;
    g.globalAlpha = a; g.fillRect(p.x - r / 2, p.y - r / 2, r, r);
    if (p.z > .55) { const s = 3 + p.z * 9; g.globalAlpha = a * .6; g.drawImage(GLOW.star, p.x - s, p.y - s, s * 2, s * 2); }
  }
  g.globalAlpha = 1;
}
function drawShooting(dt) { // stella cadente ogni tanto
  if (Math.random() < dt / 7 && !fx.length) fx.push({ x: rnd(W * .3, W * 1.1), y: rnd(0, H * .35), vx: -rnd(450, 750), vy: rnd(150, 260), life: 1 });
  for (const f of fx) {
    f.x += f.vx * dt; f.y += f.vy * dt; f.life -= dt * .9;
    const tx = f.x - f.vx * .14, ty = f.y - f.vy * .14, gr = g.createLinearGradient(f.x, f.y, tx, ty);
    gr.addColorStop(0, `rgba(235,240,255,${Math.max(0, f.life) * .9})`); gr.addColorStop(1, 'rgba(235,240,255,0)');
    g.strokeStyle = gr; g.lineWidth = 1.4; g.beginPath(); g.moveTo(f.x, f.y); g.lineTo(tx, ty); g.stroke();
  }
  fx = fx.filter(f => f.life > 0);
}
function drawRain(dt) {
  const style = ['rgba(150,175,215,.16)', 'rgba(165,190,230,.28)', 'rgba(185,205,240,.42)'], width = [.7, 1, 1.4];
  let l = -1;
  for (const p of parts) { // un solo tracciato per strato di profondità
    if (p.l !== l) { if (l >= 0) g.stroke(); l = p.l; g.strokeStyle = style[l]; g.lineWidth = width[l]; g.beginPath(); }
    const v = 380 + p.z * 680, len = 7 + p.z * 22;
    p.y += v * dt; p.x -= v * .15 * dt;
    g.moveTo(p.x, p.y); g.lineTo(p.x + len * .15, p.y - len);
    if (p.y > H) {
      if (p.l === 2 && fx.length < 40) fx.push({ x: p.x, y: rnd(H * .86, H - 4), r: 1, life: 1 });
      p.y = rnd(-80, -10); p.x = rnd(0, W * 1.2);
    }
  }
  if (l >= 0) g.stroke();
  g.lineWidth = 1;
  for (const f of fx) { // cerchi d'acqua a terra
    f.r += 26 * dt; f.life -= dt * 1.5;
    g.strokeStyle = `rgba(180,200,240,${Math.max(0, f.life) * .3})`; g.beginPath(); g.ellipse(f.x, f.y, f.r, f.r * .28, 0, 0, 6.29); g.stroke();
  }
  fx = fx.filter(f => f.life > 0);
}
function drawFireflies(t, dt, near) {
  g.globalCompositeOperation = 'lighter';
  for (const p of parts) {
    if ((p.z > .5) !== near) continue;
    p.a += Math.sin(t / 1700 * p.s + p.p) * .9 * dt; // la direzione cambia piano piano
    const sp = 8 + p.z * 18;
    p.x += Math.cos(p.a) * sp * dt; p.y += Math.sin(p.a) * sp * .6 * dt;
    if (p.x < -20) p.x = W + 20; else if (p.x > W + 20) p.x = -20;
    if (p.y < H * .25 || p.y > H + 10) p.a = -p.a;
    const on = Math.max(0, Math.sin(t / 1000 * p.s * 1.2 + p.p)) ** 3, glow = .07 + .93 * on, R = 8 + p.z * 22;
    g.globalAlpha = glow * (.55 + .45 * p.z); g.drawImage(GLOW.fly, p.x - R, p.y - R, R * 2, R * 2);
    g.globalAlpha = .25 + .75 * glow; g.fillStyle = '#f2ffcc'; const r = .8 + p.z * 1.6; g.fillRect(p.x - r / 2, p.y - r / 2, r, r);
  }
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
}
function drawAurora(t) { // le cortine si disegnano a 1/4 di risoluzione e poi si ingrandiscono: più morbide e molto più leggere
  const s = t / 1000;
  aurX.clearRect(0, 0, W, H); aurX.globalCompositeOperation = 'lighter';
  for (let b = 0; b < 3; b++) {
    const img = CURTAIN[b === 1 ? 1 : 0];
    for (let x = -4; x < W + 4; x += 4) {
      const u = x / W, ray = Math.sin(x / 33 + s * .35 + b * 4) * .5 + Math.sin(x / 13 - s * .6 + b) * .5;
      const yb = H * (.42 + .07 * b) + Math.sin(u * 4.2 + s * .1 + b * 1.9) * H * .08 + Math.sin(x / 140 - s * .23 + b) * H * .02;
      const h = H * (.22 + .05 * b) * (.7 + .3 * ray);
      aurX.globalAlpha = (.3 - b * .07) * (.2 + .8 * Math.sin(u * 6 - s * .15 + b * 2.4) ** 2) * (.7 + .3 * ray);
      aurX.drawImage(img, x, yb - h, 4, h);
    }
  }
  g.globalCompositeOperation = 'lighter'; g.drawImage(aur, 0, 0, W, H); g.globalCompositeOperation = 'source-over';
}
function drawWaves(t) {
  const hz = H * .6, s = t / 1000, mx = W * .72;
  for (let i = 0; i < 6; i++) {
    const k = i / 5, base = hz + (H - hz) * .9 * k ** 1.4, amp = 1.5 + 15 * k ** 1.6, len = 50 + 240 * k, sp = .25 + .5 * k;
    g.fillStyle = seaGr[i]; g.beginPath(); g.moveTo(-12, H + 4);
    for (let x = -12; x <= W + 12; x += 12) g.lineTo(x, base + Math.sin(x / len + s * sp + i * 1.3) * amp + Math.sin(x / (len * .43) - s * sp * 1.4 + i) * amp * .35);
    g.lineTo(W + 12, H + 4); g.closePath(); g.fill();
    g.strokeStyle = `rgba(170,190,255,${.03 + .06 * k})`; g.lineWidth = 1; g.stroke(); // cresta illuminata dalla luna
  }
  g.globalCompositeOperation = 'lighter'; g.fillStyle = '#cdd8ff';
  g.globalAlpha = .3; g.drawImage(GLOW.moon, mx - 110, hz - (H - hz) * .25, 220, (H - hz) * 1.5); // scia di luce sull'acqua
  for (let k = 0; k < 44; k++) { // riflesso tremolante della luna
    const f = k / 43, y = hz + 2 + f ** 1.3 * (H - hz), w = (6 + 70 * f) * (.3 + .7 * Math.abs(Math.sin(s * 1.6 + k * 1.7)));
    g.globalAlpha = (.08 + .3 * (1 - f)) * (.5 + .5 * Math.sin(s * 2.3 + k * 2.9));
    g.fillRect(mx + Math.sin(s * 1.1 + k * 2.3) * (4 + f * 30) - w / 2, y, w, 1 + f * 2);
  }
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
}
function drawEmbers(t, dt) {
  g.globalCompositeOperation = 'lighter';
  const R = Math.max(W, H) * .55; // bagliore del fuoco che respira
  g.globalAlpha = .55 + .12 * Math.sin(t / 430) + .07 * Math.sin(t / 170 + 1);
  g.drawImage(GLOW.hearth, W / 2 - R, H - R * .35, R * 2, R * 2);
  for (const p of parts) {
    p.y -= p.v * (.6 + p.z) * dt; p.x += Math.sin(t / 1000 * p.s + p.p) * (8 + 18 * p.z) * dt + 6 * dt;
    if (p.y < -20) { p.y = undefined; ember(p); }
    const h = Math.min(1, Math.max(0, p.y / H)), a = h ** 1.3 * (.55 + .45 * Math.sin(t / 140 * p.s + p.p)), R2 = 4 + p.z * 12;
    g.globalAlpha = a * .8; g.drawImage(GLOW.ember, p.x - R2, p.y - R2, R2 * 2, R2 * 2);
    g.globalAlpha = a; g.fillStyle = '#ffd59a'; const r = .8 + p.z * 1.6; g.fillRect(p.x - r / 2, p.y - r / 2, r, r);
  }
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
}
function draw(t, dt) {
  g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(back, 0, 0);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (scene === 'stars') { drawStars(t, dt, 1); drawShooting(dt); }
  else if (scene === 'aurora') { drawStars(t, dt, 0); drawAurora(t); }
  else if (scene === 'waves') { drawStars(t, dt, .3); drawWaves(t); }
  else if (scene === 'rain') drawRain(dt);
  else if (scene === 'fireflies') drawFireflies(t, dt, false);
  else if (scene === 'embers') drawEmbers(t, dt);
  if (front) { g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(front, 0, 0); g.setTransform(dpr, 0, 0, dpr, 0, 0); }
  if (scene === 'fireflies') drawFireflies(t, dt, true); // le lucciole vicine stanno davanti all'erba
}
const bgVid = $('bgvideo'), bgImg = $('bgimg');
let saver = false; // risparmio energia: scena a 30 fps e risoluzione 1x
function frame(t) {
  raf = requestAnimationFrame(frame);
  if (saver && t - t0 < 30) return; // salta i fotogrammi in più (t0 resta fermo, così dt è quello reale)
  const dt = Math.min(.05, Math.max(0, (t - t0) / 1000)); t0 = t;
  if (bgVid.hidden && bgImg.hidden) draw(t, dt); // sotto un video/immagine la scena non si vede: niente lavoro inutile
}
$('saver').onchange = () => { saver = $('saver').checked; store.set('saver', saver); resize(); };
// Schermo sempre acceso (se il browser lo permette); il blocco va richiesto di nuovo quando la scheda torna visibile
let wakeLock = null;
async function setWake(on) {
  try {
    if (on) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    else { await wakeLock?.release(); wakeLock = null; }
  } catch { $('wake').checked = false; status('Impossibile mantenere lo schermo acceso.'); }
}
$('wake').onchange = () => setWake($('wake').checked);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && $('wake').checked && !wakeLock) setWake(true); });
function setScene(s) {
  if (!(s in SKY)) s = 'stars';
  scene = s; $('scene').value = s; store.set('scene', s); cancelAnimationFrame(raf);
  initParts();
  if (s === 'none' || still.matches || calm) return draw(8000, 0); // fotogramma fermo
  t0 = performance.now(); raf = requestAnimationFrame(frame);
}
still.addEventListener?.('change', () => setScene(scene));
$('scene').onchange = e => setScene(e.target.value);
let objUrl;
$('bgfile').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  clearBgMedia(); objUrl = URL.createObjectURL(f);
  const el = f.type.startsWith('video') ? $('bgvideo') : $('bgimg');
  el.src = objUrl; el.hidden = false; if (el.tagName === 'VIDEO') el.play().catch(() => {});
};
function clearBgMedia() {
  if (objUrl) URL.revokeObjectURL(objUrl); objUrl = null;
  $('bgvideo').pause(); $('bgvideo').removeAttribute('src'); $('bgvideo').hidden = true;
  $('bgimg').removeAttribute('src'); $('bgimg').hidden = true;
}
$('bgclear').onclick = () => { clearBgMedia(); $('bgfile').value = ''; $('bgcatalog').value = ''; $('bgcredit').textContent = ''; };
let videos = [];
$('bgcatalog').onchange = e => {
  const v = videos[e.target.value]; clearBgMedia(); $('bgcredit').textContent = '';
  if (!v) return;
  const el = $('bgvideo'); el.src = v.url; el.hidden = false;
  el.onerror = () => status('Video non riproducibile (formato non supportato o file non raggiungibile).');
  el.play().catch(() => {});
  const a = document.createElement('a'); a.href = v.source_page; a.target = '_blank'; a.rel = 'noopener';
  a.textContent = `${v.license}${v.author ? ' · ' + v.author : ''} · fonte`; $('bgcredit').append(a);
};

/* ---------- Cataloghi (gli elementi non verificati sono nascosti di default) ---------- */
const KIND_LABELS = { ambient: 'Ambiente', altro: 'Altro' };
const kindLabel = k => KIND_LABELS[k] ?? k.charAt(0).toUpperCase() + k.slice(1);
// In primo-passo.html (file singolo) esistono solo i file audio incorporati; gli altri loop sono della versione a più file
const usable = s => !(s.url.startsWith('audio/') && window.__AUDIO__ && !(s.url in window.__AUDIO__));
function renderCatalogs() {
  const all = $('showunverified').checked;
  const opt = (value, text, x) => {
    const o = document.createElement('option'); o.value = value;
    o.textContent = text + (x && !x.verified ? ' (non verificato)' : ''); return o;
  };
  // Suoni raggruppati per tipo (<optgroup>), nell'ordine in cui ogni tipo compare nel catalogo.
  // option.value resta l'indice nell'array del catalogo.
  const sel = $('catalog'), prev = sel.value, groups = new Map();
  sel.replaceChildren();
  catalog.forEach((s, i) => {
    if (!usable(s) || (!s.verified && !all)) return;
    const k = typeof s.kind === 'string' && s.kind ? s.kind : 'altro';
    if (!groups.has(k)) {
      const g = document.createElement('optgroup'); g.label = kindLabel(k); g.dataset.kind = k;
      groups.set(k, g); sel.appendChild(g);
    }
    groups.get(k).appendChild(opt(i, s.name, s));
  });
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev; // mantiene la scelta cambiando il filtro
  const vs = $('bgcatalog'), vprev = vs.value;
  vs.replaceChildren(opt('', 'Video del catalogo…'));
  videos.forEach((v, i) => { if (v.verified || all) vs.appendChild(opt(i, v.name, v)); });
  if ([...vs.options].some(o => o.value === vprev)) vs.value = vprev;
  const hidden = [...catalog.filter(usable), ...videos].filter(x => !x.verified).length;
  $('unverifiedcount').textContent = hidden ? `(${hidden} non verificati)` : '';
}
$('autovideo').onchange = () => store.set('autovideo', $('autovideo').checked);
$('showunverified').onchange = () => { store.set('showunverified', $('showunverified').checked); renderCatalogs(); };

/* ---------- Init ---------- */
async function init() {
  saver = store.get('saver', false); $('saver').checked = saver;
  addEventListener('resize', resize); resize(); setScene(store.get('scene', 'stars'));
  if (navigator.wakeLock) { $('wakewrap').hidden = false; $('wake').checked = false; } // il blocco non sopravvive al ricaricamento: si richiede con un clic
  $('presetextras').checked = store.get('presetextras', true);
  try {
    catalog = (window.__STREAMS__ ?? await (await fetch('streams.json')).json()).streams ?? [];
  } catch { status('Impossibile caricare il catalogo stream: puoi comunque aggiungere URL manuali.'); }
  try {
    videos = (window.__VIDEOS__ ?? await (await fetch('videos.json')).json()).videos ?? [];
  } catch {}
  $('showunverified').checked = store.get('showunverified', false);
  $('master').value = master;
  $('autovideo').checked = store.get('autovideo', true);
  renderCatalogs();
  loadChannels(store.get('channels', []));
  renderPresets(); refresh();
  const saved = store.get('timer', null); // timer rimasto in corso prima del ricaricamento
  if (saved && Number.isFinite(saved.end) && saved.end > Date.now() && saved.min >= 1 && saved.min <= MAX_TIMER_MIN) { showTimerUi(saved.min); startTimer(saved.min, saved.end); }
  else store.set('timer', null);
  if ('mediaSession' in navigator) {
    const action = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch {} };
    action('play', playAll); action('pause', stopAll); action('stop', stopAll);
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
}
function setCalm(on) { if (calm !== !!on) { calm = !!on; setScene(scene); } }
// API per i test e per focus.js (sessioni, parcheggio dei pensieri, sera); "ready" si risolve a catalogo e canali caricati
window.primoPasso = { get channels() { return channels; }, get catalog() { return catalog; }, get master() { return master; }, get scene() { return scene; },
  config, fmtTime, noiseChannel, store, status, notice, clamp01, isField, validUrl, playAll, stopAll, loadChannels, applyPreset, loadPresets,
  setMaster, setFade, setScene, setCalm, startTimer, showTimerUi, updateSession, ready: init() };

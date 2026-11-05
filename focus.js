'use strict';
/* Primo Passo: sessioni a blocchi, parcheggio dei pensieri, lista, sera e sonno, respirazione, promemoria.
   Si appoggia ad app.js (mixer, preset, timer, sfondo) tramite window.primoPasso.
   Tutti i dati restano in localStorage, sul dispositivo (chiavi "pp_…"). */
(() => {
  const A = window.primoPasso, $ = id => document.getElementById(id);
  const { store, status, notice } = A;
  const unit = () => A.config.minuteMs ?? 60000; // durata di un "minuto" in ms (ridotta dai test)
  const pad = n => String(n).padStart(2, '0');
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const uid = () => Math.random().toString(36).slice(2, 9);
  const txt = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
  const num = (v, min, max, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d; };
  const isTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  const arr = v => Array.isArray(v) ? v : [];
  const plain = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  /* ---------- Impostazioni ---------- */
  const DEF = { work: 25, brk: 5, cycles: 4 };
  function cfg() {
    const c = plain(store.get('pp_cfg', {}));
    return { work: Math.round(num(c.work, 1, 180, DEF.work)), brk: Math.round(num(c.brk, 1, 60, DEF.brk)), cycles: Math.round(num(c.cycles, 1, 12, DEF.cycles)),
      workPreset: txt(c.workPreset, 80), breakPreset: txt(c.breakPreset, 80), sleepPreset: txt(c.sleepPreset, 80),
      calm: c.calm !== false, graded: c.graded !== false, notify: c.notify === true };
  }
  const saveCfg = patch => store.set('pp_cfg', { ...cfg(), ...patch });

  /* ---------- Suoni predefiniti e preset ---------- */
  // Solo suoni presenti anche nel file singolo (noise: o loop con "embed")
  const BUILTIN = {
    lavoro: [['noise:brown', .35], ['audio/rain-indoors.mp3', .4]],
    pausa: [['audio/forest-birds.mp3', .5], ['audio/brook-mill.mp3', .3]],
    sonno: [['noise:brown', .3], ['audio/ocean-gentle.mp3', .35]],
    risveglio: [['audio/forest-birds.mp3', .5]]
  };
  function builtin(key) {
    const channels = BUILTIN[key].flatMap(([url, vol]) => {
      const s = A.catalog.find(x => x.url === url);
      return s ? [{ name: s.name, url, vol, loop: true }] : [];
    });
    return { channels, scene: A.scene };
  }
  function presetFor(name, key) { const p = name && A.loadPresets()[name]; return p || builtin(key); }
  // Il timer di un preset non deve fermare una sessione in corso: si applica tutto tranne quello
  function play(p) { const { timer, ...rest } = p; A.applyPreset(rest); A.playAll(); }

  /* ---------- Suoni e notifiche di sistema ---------- */
  let cctx;
  function chime(kind) { // campanella morbida; "tick" è più breve e leggera
    try {
      cctx ??= new AudioContext(); cctx.resume?.();
      const g0 = .12 * Math.max(.25, A.master), now = cctx.currentTime;
      const notes = kind === 'tick' ? [[880, 0, .6, .5]] : kind === 'start' ? [[523, 0, 1.2, 1], [784, .18, 1.5, 1]] : [[784, 0, 1.2, 1], [523, .2, 1.7, 1]];
      for (const [f, dt, dur, v] of notes) {
        const o = cctx.createOscillator(), g = cctx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0, now + dt); g.gain.linearRampToValueAtTime(g0 * v, now + dt + .03);
        g.gain.exponentialRampToValueAtTime(.0001, now + dt + dur);
        o.connect(g).connect(cctx.destination); o.start(now + dt); o.stop(now + dt + dur + .05);
      }
    } catch {}
  }
  function sysNotify(title, body, force) {
    if (!(force || cfg().notify) || !('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification(title, { body }); } catch {}
  }

  /* ---------- Statistiche del giorno (solo incoraggiamento, niente serie da non spezzare) ---------- */
  const readStats = () => plain(store.get('pp_stats', {}));
  function addStats(blocks, minutes, tasks = 0) {
    const all = readStats(), d = today(), c = plain(all[d]);
    const cur = { blocks: num(c.blocks, 0, 999, 0), min: num(c.min, 0, 9999, 0), tasks: num(c.tasks, 0, 999, 0) };
    cur.blocks += blocks; cur.min = Math.round((cur.min + minutes) * 10) / 10; cur.tasks = Math.max(0, cur.tasks + tasks);
    const out = {}; Object.keys(all).sort().slice(-13).forEach(k => { if (k !== d) out[k] = all[k]; });
    out[d] = cur; store.set('pp_stats', out); renderToday();
  }
  function renderToday() {
    const c = plain(readStats()[today()]), parts = [];
    if (c.blocks > 0) parts.push(`${c.blocks} ${c.blocks === 1 ? 'blocco' : 'blocchi'}`);
    if (c.min > 0) parts.push(`${Math.round(c.min)} min di lavoro`);
    if (c.tasks > 0) parts.push(`${c.tasks} ${c.tasks === 1 ? 'compito fatto' : 'compiti fatti'}`);
    $('today').textContent = parts.length ? `Oggi: ${parts.join(' · ')}. Ogni minuto conta.` : 'Oggi non hai ancora iniziato: va bene, il primo passo è anche solo aprire il file.';
  }

  /* ---------- Parcheggio dei pensieri e lista dei compiti ---------- */
  const getParked = () => arr(store.get('pp_parked', [])).filter(x => x && txt(x.text, 200)).slice(0, 50).map(x => ({ id: txt(x.id, 12) || uid(), text: txt(x.text, 200) }));
  const PRI = { A: 0, B: 1, C: 2 };
  const getTasks = () => arr(store.get('pp_tasks', [])).filter(x => x && txt(x.text, 120)).slice(0, 100)
    .map(x => ({ id: txt(x.id, 12) || uid(), text: txt(x.text, 120), pri: x.pri in PRI ? x.pri : 'B', done: x.done === true }));
  const setParked = l => store.set('pp_parked', l), setTasks = l => store.set('pp_tasks', l);

  function addPark(text) {
    text = txt(text, 200); if (!text) return false;
    const l = getParked(); if (l.length >= 50) { status('Hai già 50 pensieri parcheggiati: smistali prima.'); return false; }
    l.push({ id: uid(), text }); setParked(l); renderPark(); return true;
  }
  function parkAction(id, act) {
    const l = getParked(), i = l.findIndex(x => x.id === id); if (i < 0) return;
    const [it] = l.splice(i, 1); setParked(l);
    if (act === 'now' || act === 'list') { const t = getTasks(); t.push({ id: uid(), text: it.text, pri: act === 'now' ? 'A' : 'B', done: false }); setTasks(t); }
    renderPark(); renderTasks();
    if (!l.length && $('parkdlg').open) closeDialog($('parkdlg'));
  }
  function parkItems(ul) {
    ul.replaceChildren();
    const l = getParked();
    if (!l.length) { ul.append(el('li', 'empty-li', 'Nessun pensiero parcheggiato.')); return; }
    for (const it of l) {
      const li = el('li', 'parkitem'); li.dataset.id = it.id;
      li.append(el('span', 'name', it.text));
      for (const [act, label] of [['now', 'Fallo ora'], ['list', 'In lista'], ['drop', 'Scarta']]) {
        const b = el('button', act, label); b.type = 'button'; b.setAttribute('aria-label', `${label}: ${it.text}`); b.onclick = () => parkAction(it.id, act); li.append(b);
      }
      ul.append(li);
    }
  }
  function renderPark() {
    parkItems($('parklist'));
    if ($('parkdlg').open) parkItems($('parkdlglist'));
    const n = getParked().length, b = $('parkcount');
    b.hidden = !n; b.textContent = n === 1 ? '1 pensiero da smistare' : `${n} pensieri da smistare`;
  }
  function renderTasks() {
    const ul = $('tasklist'); ul.replaceChildren();
    const l = getTasks().sort((a, b) => a.done - b.done || PRI[a.pri] - PRI[b.pri]);
    if (!l.length) { ul.append(el('li', 'empty-li', 'Nessun compito in lista.')); return; }
    for (const t of l) {
      const li = el('li', 'taskitem' + (t.done ? ' done' : '')); li.dataset.id = t.id;
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = t.done; cb.setAttribute('aria-label', `Fatto: ${t.text}`);
      cb.onchange = () => { const all = getTasks(), x = all.find(y => y.id === t.id); if (!x) return; x.done = cb.checked; setTasks(all); addStats(0, 0, x.done ? 1 : -1); renderTasks(); };
      const rm = el('button', 'rm', '✕'); rm.type = 'button'; rm.setAttribute('aria-label', `Elimina: ${t.text}`);
      rm.onclick = () => { setTasks(getTasks().filter(y => y.id !== t.id)); renderTasks(); };
      li.append(cb, el('span', 'pri', t.pri), el('span', 'name', t.text), rm); ul.append(li);
    }
  }
  const openDialog = d => { if (d.open) return; d.showModal ? d.showModal() : d.setAttribute('open', ''); };
  const closeDialog = d => { d.close ? d.close() : d.removeAttribute('open'); };
  function openParkDialog() { if (!getParked().length) return; parkItems($('parkdlglist')); openDialog($('parkdlg')); }

  /* ---------- Sessione a blocchi ---------- */
  const S = { phase: 'idle', n: 0, cfg: null, t0: 0, end: 0, dur: 0, start: 0, id: 0, half: false, five: false, step: '' };
  const CIRC = 2 * Math.PI * 52;
  const PRAISE = ['Un blocco in più: bel lavoro.', 'Fatto. Anche i blocchi piccoli contano.', 'Ottimo, hai tenuto il filo fino alla fine del blocco.'];
  const origTitle = document.title;
  const setText = (e, t) => { if (e.textContent !== t) e.textContent = t; };

  function startSession() {
    if (S.phase !== 'idle') return;
    S.cfg = cfg(); S.n = 0; S.start = Date.now();
    S.step = txt($('firststep').value, 120); store.set('pp_step', S.step);
    $('sessionidle').hidden = true; $('sessionrun').hidden = false;
    beginPhase('work');
  }
  function beginPhase(ph) {
    S.phase = ph; if (ph === 'work') S.n++;
    S.dur = (ph === 'work' ? S.cfg.work : S.cfg.brk) * unit(); S.t0 = Date.now(); S.end = S.t0 + S.dur; S.half = S.five = false;
    A.setFade(1);
    play(ph === 'work' ? presetFor(S.cfg.workPreset, 'lavoro') : presetFor(S.cfg.breakPreset, 'pausa'));
    A.setCalm(ph === 'work' && S.cfg.calm);
    chime(ph === 'work' ? 'start' : 'end');
    sysNotify(ph === 'work' ? 'Si lavora' : 'Pausa', ph === 'work' ? `Blocco ${S.n} di ${S.cfg.cycles}.` : 'Respira, muoviti, bevi qualcosa.');
    clearInterval(S.id); S.id = setInterval(tick, 200); tick();
  }
  function tick() {
    const now = Date.now(), left = Math.max(0, S.end - now);
    if (S.phase === 'idle') return;
    if (now >= S.end) return endPhase(true);
    // fade-out morbido sugli ultimi secondi della fase
    const f = Math.min(15000, S.dur / 4); A.setFade(left < f ? left / f : 1);
    // avvisi graduali, solo per fasi di lavoro abbastanza lunghe
    if (S.phase === 'work' && S.cfg.graded && S.cfg.work >= 10) {
      if (!S.half && now - S.t0 >= S.dur / 2) { S.half = true; chime('tick'); }
      if (!S.five && left <= 5 * unit() && left > 0) { S.five = true; chime('tick'); }
    }
    const frac = S.dur ? left / S.dur : 0;
    $('ringfg').style.strokeDasharray = CIRC; $('ringfg').style.strokeDashoffset = CIRC * (1 - frac);
    setText($('ringtime'), A.fmtTime(left));
    setText($('phaselabel'), S.phase === 'work' ? `Lavoro ${S.n}/${S.cfg.cycles}` : 'Pausa');
    setText($('stepshow'), S.phase === 'work' && S.step ? `Primo passo: ${S.step}` : '');
    setText($('elapsed'), `Trascorso ${A.fmtTime(now - S.start)}`);
    document.title = `${A.fmtTime(left)} · ${S.phase === 'work' ? 'Lavoro' : 'Pausa'} — Primo Passo`;
  }
  function endPhase(completed) {
    if (S.phase === 'idle') return;
    const wasWork = S.phase === 'work';
    if (wasWork) addStats(completed ? 1 : 0, Math.min(S.cfg.work, (Date.now() - S.t0) / unit()));
    if (wasWork && completed) { notice(PRAISE[S.n % PRAISE.length]); openParkDialog(); }
    if (wasWork && S.n >= S.cfg.cycles) return finishSession(completed);
    beginPhase(wasWork ? 'break' : 'work');
  }
  function finishSession(completed) {
    clearInterval(S.id); S.id = 0; S.phase = 'idle';
    A.setFade(1); A.setCalm(false); A.stopAll();
    document.title = origTitle;
    $('sessionrun').hidden = true; $('sessionidle').hidden = false;
    if (completed) { chime('end'); sysNotify('Sessione finita', 'Hai completato tutti i blocchi.'); status(`Sessione completata: ${S.cfg.cycles} ${S.cfg.cycles === 1 ? 'blocco' : 'blocchi'}. Un bel risultato.`); }
    else status('Sessione terminata. Quello che hai fatto è registrato.');
  }
  function endSession() {
    if (S.phase === 'idle') return;
    if (S.phase === 'work') addStats(0, Math.min(S.cfg.work, (Date.now() - S.t0) / unit()));
    finishSession(false);
  }
  async function share() {
    const t = `Inizio ${S.cfg?.work ?? cfg().work} minuti${S.step ? ` su: ${S.step}` : ''}. Ti scrivo alla fine.`;
    try {
      if (navigator.share) await navigator.share({ text: t });
      else { await navigator.clipboard.writeText(t); status('Testo copiato: incollalo in un messaggio al tuo partner.'); }
    } catch (e) { if (e?.name !== 'AbortError') status(`Testo per il tuo partner: «${t}»`); }
  }

  /* ---------- Pausa e sonno (avvio rapido) ---------- */
  function quickBreak() {
    const c = cfg(); play(presetFor(c.breakPreset, 'pausa')); A.setCalm(false);
    A.showTimerUi(c.brk); A.startTimer(c.brk);
    chime('end'); status(`Pausa di ${c.brk} minuti: i suoni si spengono da soli.`);
  }
  function startSleep() {
    const c = cfg(), min = +$('sleepmin').value || 30;
    endSession(); A.setCalm(true); play(presetFor(c.sleepPreset, 'sonno'));
    A.showTimerUi(min); A.startTimer(min);
    status(`Routine del sonno: i suoni si spengono tra ${min} minuti. Se vuoi, prova la respirazione guidata.`);
  }

  /* ---------- Misura della soglia di attenzione ---------- */
  let mT0 = 0, mId = 0;
  const attn = () => arr(store.get('pp_attn', [])).map(Number).filter(v => Number.isFinite(v) && v > 0 && v < 600).slice(-10);
  const median = l => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  function suggested() { const l = attn().slice(-5); if (l.length < 2) return 0; const m = median(l); return Math.max(1, m < 10 ? Math.round(m) : Math.round(m / 5) * 5); }
  function renderMeasure() {
    const ul = $('measurelist'); ul.replaceChildren();
    attn().forEach(v => ul.append(el('li', '', `${Math.round(v * 10) / 10} min`)));
    const s = suggested();
    $('measuresuggest').textContent = s ? `Il tuo tempo tipico è di circa ${s} min: ti consiglio blocchi di questa durata.` : (attn().length ? 'Ancora una misura e ti darò un consiglio.' : '');
    $('measureuse').hidden = !s; if (s) $('measureuse').textContent = `Usa ${s} min come durata del blocco`;
  }
  function measureTick() { setText($('measureclock'), A.fmtTime((Date.now() - mT0) / unit() * 60000)); }
  $('measurestart').onclick = () => { mT0 = Date.now(); clearInterval(mId); mId = setInterval(measureTick, 500); measureTick(); $('measurestart').disabled = true; $('measurestop').disabled = false; };
  $('measurestop').onclick = () => {
    clearInterval(mId); mId = 0; const min = Math.round((Date.now() - mT0) / unit() * 10) / 10;
    $('measureclock').textContent = ''; $('measurestart').disabled = false; $('measurestop').disabled = true;
    if (min > 0) store.set('pp_attn', [...attn(), min].slice(-10));
    renderMeasure();
  };
  $('measureuse').onclick = () => { const s = suggested(); if (!s) return; saveCfg({ work: Math.min(180, s) }); fillCfg(); status(`Durata del blocco impostata a ${s} minuti.`); };

  /* ---------- Sera e sonno ---------- */
  const EVE_DEF = ['Preparare i vestiti per domani', 'Preparare lo zaino o la borsa', 'Mettere in carica i dispositivi', 'Abbassare le luci e passare alla modalità sonno'];
  function eve() {
    const e = plain(store.get('pp_eve', {})), has = Array.isArray(e.items);
    return { bed: isTime(e.bed) ? e.bed : '', wake: isTime(e.wake) ? e.wake : '', bedOn: e.bedOn === true, wakeOn: e.wakeOn === true,
      items: (has ? e.items : EVE_DEF.map(text => ({ text }))).filter(x => x && txt(x.text, 80)).slice(0, 30).map(x => ({ id: txt(x.id, 12) || uid(), text: txt(x.text, 80) })),
      done: plain(e.done).date === today() ? arr(e.done.ids).map(String).slice(0, 30) : [] };
  }
  const saveEve = patch => { const e = eve(); store.set('pp_eve', { ...e, ...patch, done: { date: today(), ids: (patch.done ?? e.done) } }); };
  function renderEve() {
    const ul = $('eveninglist'); ul.replaceChildren();
    const e = eve();
    for (const it of e.items) {
      const li = el('li', 'taskitem' + (e.done.includes(it.id) ? ' done' : ''));
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = e.done.includes(it.id); cb.setAttribute('aria-label', `Fatto: ${it.text}`);
      cb.onchange = () => { const d = eve().done.filter(x => x !== it.id); if (cb.checked) d.push(it.id); saveEve({ done: d }); renderEve(); };
      const rm = el('button', 'rm', '✕'); rm.type = 'button'; rm.setAttribute('aria-label', `Elimina: ${it.text}`);
      rm.onclick = () => { saveEve({ items: eve().items.filter(x => x.id !== it.id) }); renderEve(); };
      li.append(cb, el('span', 'name', it.text), rm); ul.append(li);
    }
  }

  /* ---------- Promemoria (a pagina aperta) ---------- */
  const intent = () => { const i = plain(store.get('pp_intent', {})); return { when: txt(i.when, 80), then: txt(i.then, 80), time: isTime(i.time) ? i.time : '', on: i.on === true }; };
  function fireReminder(key) {
    if (key === 'start') {
      const i = intent(); chime('start');
      notice(i.when && i.then ? `Quando ${i.when}, allora ${i.then}.` : 'È ora di iniziare: un passo piccolo basta.'); sysNotify('È ora di iniziare', i.then || 'Un passo piccolo basta.', true);
    } else if (key === 'bed') {
      chime('end'); notice('È ora di prepararti per dormire: guarda la lista della sera.'); sysNotify('Ora di prepararsi per dormire', 'Segui i passi della sera.', true);
    } else if (key === 'wake') { // sveglia graduale: i suoni salgono piano per un minuto
      const old = A.config.fadeIn; A.config.fadeIn = 60 * 1000;
      play(builtin('risveglio')); A.setCalm(false); chime('start');
      notice('Buongiorno. I suoni salgono piano: alzati con calma.'); sysNotify('Buongiorno', 'È ora di alzarsi.', true);
      setTimeout(() => { A.config.fadeIn = old; }, 90 * 1000);
    }
  }
  function checkReminders() {
    const d = new Date(), hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`, fired = plain(store.get('pp_fired', {})), e = eve(), i = intent();
    for (const [key, on, time] of [['start', i.on, i.time], ['bed', e.bedOn, e.bed], ['wake', e.wakeOn, e.wake]]) {
      if (on && time === hm && fired[key] !== today()) { fired[key] = today(); store.set('pp_fired', fired); fireReminder(key); }
    }
  }

  /* ---------- Respirazione guidata ---------- */
  const PATTERNS = { '4-6': [['Inspira', 4, 1], ['Espira', 6, 0]], box: [['Inspira', 4, 1], ['Trattieni', 4, 1], ['Espira', 4, 0], ['Trattieni', 4, 0]], '478': [['Inspira', 4, 1], ['Trattieni', 7, 1], ['Espira', 8, 0]] };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let bId = 0;
  function breathStop(msg) { clearInterval(bId); bId = 0; $('breathgo').textContent = 'Inizia'; if (msg) $('breathtext').textContent = msg; $('breathcircle').style.transform = ''; }
  function breathStart() {
    if (bId) return breathStop('Fermato');
    const ph = PATTERNS[$('breathpattern').value] ?? PATTERNS['4-6'], sec = unit() / 60, total = (+$('breathmin').value || 3) * unit();
    const cycle = ph.reduce((a, p) => a + p[1], 0) * sec, t0 = Date.now(); let last = -1;
    $('breathgo').textContent = 'Ferma';
    const step = () => {
      const el0 = Date.now() - t0;
      if (el0 >= total) { breathStop('Fatto. Come ti senti?'); chime('end'); return; }
      let t = el0 % cycle, i = 0; while (i < ph.length - 1 && t >= ph[i][1] * sec) { t -= ph[i][1] * sec; i++; }
      const p = t / (ph[i][1] * sec), from = ph[(i + ph.length - 1) % ph.length][2], to = ph[i][2];
      if (i !== last) { last = i; $('breathtext').textContent = ph[i][0]; }
      const k = from + (to - from) * (1 - Math.cos(Math.PI * p)) / 2; // andamento morbido
      if (!reduced.matches) $('breathcircle').style.transform = `scale(${.55 + .45 * k})`;
    };
    bId = setInterval(step, 100); step();
  }
  $('breathopen').onclick = () => { openDialog($('breathdlg')); };
  $('breathgo').onclick = breathStart;
  $('breathclose').onclick = () => closeDialog($('breathdlg'));
  $('breathdlg').addEventListener('close', () => breathStop('Pronto'));

  /* ---------- Vista semplice / completa ---------- */
  function setMode(m) {
    m = m === 'full' ? 'full' : 'simple'; document.body.dataset.mode = m; store.set('pp_mode', m);
    $('modesimple').setAttribute('aria-pressed', String(m === 'simple')); $('modefull').setAttribute('aria-pressed', String(m === 'full'));
  }

  /* ---------- Impostazioni nella pagina ---------- */
  function fillPresetSelects() {
    const names = Object.keys(A.loadPresets()), c = cfg();
    for (const [id, cur] of [['cfgworkpreset', c.workPreset], ['cfgbreakpreset', c.breakPreset], ['cfgsleeppreset', c.sleepPreset]]) {
      const sel = $(id); sel.replaceChildren();
      const o = el('option', '', 'Predefinito'); o.value = ''; sel.append(o);
      names.forEach(n => { const x = el('option', '', n); x.value = n; sel.append(x); });
      sel.value = names.includes(cur) ? cur : '';
    }
  }
  function fillCfg() {
    const c = cfg();
    $('cfgwork').value = c.work; $('cfgbreak').value = c.brk; $('cfgcycles').value = c.cycles;
    $('cfgcalm').checked = c.calm; $('cfggraded').checked = c.graded; $('cfgnotify').checked = c.notify;
    fillPresetSelects();
  }
  for (const [id, key, min, max] of [['cfgwork', 'work', 1, 180], ['cfgbreak', 'brk', 1, 60], ['cfgcycles', 'cycles', 1, 12]]) {
    $(id).onchange = () => { saveCfg({ [key]: Math.round(num($(id).value, min, max, DEF[key])) }); fillCfg(); };
  }
  for (const [id, key] of [['cfgworkpreset', 'workPreset'], ['cfgbreakpreset', 'breakPreset'], ['cfgsleeppreset', 'sleepPreset']]) $(id).onchange = () => saveCfg({ [key]: $(id).value });
  $('cfgcalm').onchange = () => saveCfg({ calm: $('cfgcalm').checked });
  $('cfggraded').onchange = () => saveCfg({ graded: $('cfggraded').checked });
  $('cfgnotify').onchange = async () => {
    const on = $('cfgnotify').checked;
    if (on && 'Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch {} }
    if (on && (!('Notification' in window) || Notification.permission !== 'granted')) { $('cfgnotify').checked = false; saveCfg({ notify: false }); status('Le notifiche non sono permesse dal browser: restano i suoni e i messaggi nella pagina.'); return; }
    saveCfg({ notify: on });
  };
  const saveIntent = () => {
    store.set('pp_intent', { when: txt($('intentwhen').value, 80), then: txt($('intentthen').value, 80), time: isTime($('intenttime').value) ? $('intenttime').value : '', on: $('intenton').checked }); renderIntent();
  };
  function renderIntent() { const i = intent(); $('intentshow').textContent = i.when && i.then ? `Quando ${i.when}, allora ${i.then}.` : ''; }
  for (const id of ['intentwhen', 'intentthen', 'intenttime', 'intenton']) $(id).onchange = saveIntent;
  const saveEveFields = () => saveEve({ bed: isTime($('bedtime').value) ? $('bedtime').value : '', wake: isTime($('waketime').value) ? $('waketime').value : '', bedOn: $('bedon').checked, wakeOn: $('wakeon').checked });
  for (const id of ['bedtime', 'waketime', 'bedon', 'wakeon']) $(id).onchange = saveEveFields;

  /* ---------- Collegamenti ---------- */
  $('startsession').onclick = startSession;
  $('skipphase').onclick = () => endPhase(false);
  $('endsession').onclick = endSession;
  $('partner').onclick = share;
  $('qbreak').onclick = quickBreak;
  $('qsleep').onclick = startSleep;
  $('startsleep').onclick = startSleep;
  $('modesimple').onclick = () => setMode('simple');
  $('modefull').onclick = () => setMode('full');
  $('firststep').onchange = () => store.set('pp_step', txt($('firststep').value, 120));
  const doPark = () => { if (addPark($('parkinput').value)) { $('parkinput').value = ''; status('Parcheggiato. Ora torna al compito: lo ritrovi a fine blocco.'); } };
  $('parkadd').onclick = doPark;
  $('parkinput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); doPark(); } };
  $('parkcount').onclick = openParkDialog;
  $('parkdlgclose').onclick = () => closeDialog($('parkdlg'));
  $('parkdlg').addEventListener('close', renderPark);
  const doTask = () => {
    const text = txt($('taskinput').value, 120); if (!text) return;
    const l = getTasks(); if (l.length >= 100) return status('La lista ha già 100 compiti: completa o elimina qualcosa.');
    l.push({ id: uid(), text, pri: $('taskpri').value in PRI ? $('taskpri').value : 'B', done: false }); setTasks(l); $('taskinput').value = ''; renderTasks();
  };
  $('taskadd').onclick = doTask;
  $('taskinput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); doTask(); } };
  const doEve = () => {
    const text = txt($('eveninginput').value, 80); if (!text) return;
    const e = eve(); if (e.items.length >= 30) return;
    saveEve({ items: [...e.items, { id: uid(), text }] }); $('eveninginput').value = ''; renderEve();
  };
  $('eveningadd').onclick = doEve;
  $('eveninginput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); doEve(); } };
  document.addEventListener('keydown', e => { // P = parcheggia un pensiero
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || A.isField(e.target) || e.repeat) return;
    if (e.key === 'p' || e.key === 'P') { e.preventDefault(); $('parkinput').focus(); }
  });
  new MutationObserver(fillPresetSelects).observe($('presets'), { childList: true });

  /* ---------- Avvio ---------- */
  const ACTIONS = { concentrazione: 'startsession', pausa: 'qbreak', sonno: 'qsleep' };
  A.ready.then(() => {
    const m = A.config.mode ?? 'simple'; setMode(store.get('pp_mode', m));
    $('firststep').value = txt(store.get('pp_step', ''), 120);
    fillCfg(); renderMeasure(); renderPark(); renderTasks(); renderEve(); renderToday();
    const i = intent(); $('intentwhen').value = i.when; $('intentthen').value = i.then; $('intenttime').value = i.time; $('intenton').checked = i.on; renderIntent();
    const e = eve(); $('bedtime').value = e.bed; $('waketime').value = e.wake; $('bedon').checked = e.bedOn; $('wakeon').checked = e.wakeOn;
    setInterval(checkReminders, 10000); checkReminders();
    const act = ACTIONS[new URLSearchParams(location.search).get('azione')]; // collegamenti rapidi della PWA
    if (act) { $(act).focus(); status('Premi il pulsante evidenziato per iniziare: il browser non permette di far partire l\'audio da solo.'); }
  });
  Object.assign(A, { focus: { get S() { return S; }, cfg, startSession, endPhase, endSession, startSleep, quickBreak, addPark, parkAction, fireReminder, checkReminders, builtin, suggested, getTasks, getParked } });
})();

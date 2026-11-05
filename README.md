# Primo Passo

Web app / PWA (HTML + CSS + JavaScript vanilla, nessuna dipendenza) pensata per chi ha l'ADHD, o semplicemente fatica ad **iniziare** e a **restare** su un compito: sessioni a blocchi calibrate sulla propria soglia di attenzione, un posto dove "parcheggiare" i pensieri che distraggono, una routine per la sera e il sonno, e suoni di sottofondo (rumori, loop, musica, video) per accompagnare tutto.

Nasce da **Quiete** (un mixer di suoni di sottofondo) e ne conserva tutte le funzioni. Le idee vengono dalle strategie cognitivo-comportamentali per l'ADHD adulto descritte da Safren e Sprich (*Mastering Your Adult ADHD*) e da J. Russell Ramsay (*Rethinking Adult ADHD*, *The Adult ADHD and Anxiety Workbook*).

> **Non è una terapia né un dispositivo medico.** Sono strumenti di autogestione che affiancano, non sostituiscono, il lavoro con un professionista. Non c'è nessuna prova, in queste fonti, che un suono di fondo migliori la concentrazione: se ti aiuta lo scopri tu.

## Due viste
- **Semplice** (di default): tre pulsanti grandi, **Concentrazione**, **Pausa**, **Sonno**, il campo del "primo passo" e quello per parcheggiare i pensieri. Poche scelte, perché decidere costa energia.
- **Completa**: in più il mixer dei suoni, il timer, gli sfondi, i preset e i pannelli per blocchi di lavoro, lista dei compiti e sera.

La scelta si ricorda. Dalla PWA installata, le scorciatoie sull'icona (`?azione=concentrazione|pausa|sonno`) portano direttamente al pulsante giusto.

## Funzioni

### Sessione a blocchi
- **Primo passo**: scrivi quale piccolo passo (da 10 minuti) farai per iniziare; resta visibile durante il lavoro. In più, un promemoria "**Quando… allora…**" (intenzione di implementazione) con un'ora facoltativa.
- **Blocchi lavoro/pausa**: durata del blocco, della pausa e numero di blocchi si impostano; la pausa ha sempre una durata fissa. Ogni fase usa i suoi suoni (predefiniti o un tuo preset) e il passaggio è morbido: fade-out sugli ultimi secondi e una campanella leggera.
- **Tempo visibile**: anello che si svuota, tempo rimasto, tempo trascorso e titolo della scheda con il conto alla rovescia. Per i blocchi da 10 minuti o più, un suono leggero a metà e a 5 minuti dalla fine (facoltativo).
- **Sfondo fermo in concentrazione** (facoltativo): meno stimoli visivi mentre lavori.
- **Misura la tua soglia di attenzione**: scegli un compito noioso, avvia il cronometro e fermati quando ti distrai; dopo un paio di misure l'app propone una durata del blocco basata sulla mediana, non su un numero ideale.
- **Avvisa un partner**: un testo pronto ("Inizio 25 minuti su…, ti scrivo alla fine") da condividere o copiare, per avere qualcuno che sa che stai lavorando.

### Parcheggio dei pensieri e lista
- Quando un pensiero ti distrae, scrivilo (tasto <kbd>P</kbd>) e torna al compito. A fine blocco si apre la finestra per **smistarli**: farlo ora (priorità A), metterlo in lista (B) oppure scartarlo.
- Lista dei compiti con priorità A/B/C: i compiti fatti vanno in fondo.

### Sera e sonno
- Ora di andare a letto e ora della sveglia (avviso e **sveglia graduale**, con i suoni che salgono piano per un minuto).
- **Lista della sera** personalizzabile, che si azzera ogni giorno.
- **Routine del sonno**: suoni familiari (scegli un tuo preset) e timer con fade-out.
- **Respirazione guidata**: cerchio che si espande e si contrae, con tre ritmi (4-6, quadrato, 4-7-8).
- Avvisi e sveglia funzionano solo a pagina aperta, e il browser può bloccare l'audio senza un tocco: **non sostituiscono la sveglia del telefono**.

### Incoraggiamento, non colpa
In alto un riepilogo del giorno (blocchi, minuti di lavoro, compiti fatti). Niente serie da non spezzare, niente punteggi: contano anche i minuti di un blocco interrotto.

### Dati e privacy
Tutto resta nel browser (`localStorage`, chiavi `pp_…`). Nessun account, nessun server, nessun tracciamento.

## Funzioni ereditate da Quiete (mixer dei suoni)
Mixer multi-canale con volumi, muto e solo per canale, fade-in; timer con fade-out e persistente; preset salvati ed esportabili (con volume generale, timer e video); sfondi animati o video; catalogo di stream, loop CC0, musica e video con licenza e crediti; rumori generati nel browser (bianco, rosa, marrone, ventilatore, vento); riconnessione automatica; scorciatoie da tastiera (<kbd>Spazio</kbd> avvia/ferma tutto, <kbd>M</kbd> muto, <kbd>↑</kbd>/<kbd>↓</kbd> volume, <kbd>P</kbd> parcheggia un pensiero); risparmio energia e schermo sempre acceso.

## Avvio
Apri `primo-passo.html` con un doppio clic: è un unico file con tutto incorporato, anche `focus.js` (serve solo la connessione per gli stream e per hls.js). Per rigenerarlo dopo aver modificato i sorgenti: `node scripts/build-html.mjs` (aggiorna anche la versione della cache di `sw.js`). Da `file://` non funzionano l'installazione come PWA né il funzionamento offline.

Per la versione a più file (PWA installabile):

    python3 -m http.server 8080   # poi apri http://localhost:8080

## Stream
`streams.json` contiene il catalogo. Gli stream segnati `verified: true` hanno risposto a richieste HTTP reali: audio valido per MP3/AAC, playlist valida per HLS, file presente per i file locali. Il controllo non garantisce che il contenuto sia sempre privo di parlato o testi: ascoltali. Gli elementi non verificati (oggi uno stream, Ocean Waves Radio, che risponde 401) sono nascosti di default: si mostrano con la casella "Mostra anche gli elementi non verificati". Non esistono stream di camino: per il camino c'è un file CC0 in ciclo (vedi sotto).

Per ricontrollare tutto (esce con errore se uno stream verificato ha smesso di funzionare):

    node scripts/verify-streams.mjs --write
    # dietro un proxy: NODE_USE_ENV_PROXY=1 node scripts/verify-streams.mjs --write

Puoi anche incollare qualsiasi URL di stream audio dall'interfaccia. Nota: alcuni server bloccano la riproduzione da altri domini o via HTTP su pagine HTTPS.

## Video di sfondo
`videos.json` elenca 19 clip da Wikimedia Commons (camino e candele, mare, pioggia, temporale, vento, foresta, uccelli, cascata, ruscello, lago, notte, neve, nuvole, fiume), nelle ricodifiche 480p WebM di Commons. Licenze: CC0, pubblico dominio, CC BY; l'app mostra licenza, autore e link alla fonte. Tutte verificate il 2026-11-05. Con la casella "Abbina automaticamente un video" (attiva di default), aggiungendo un suono parte un video dello stesso tipo (uno a caso, se ce n'è più d'uno).

## HLS
Gli stream `.m3u8` (es. Light Rain di LiSTNR) usano hls.js 1.6.16 da cdnjs, con controllo SRI. Dove il browser non ha MSE (es. iPhone) si usa la riproduzione HLS nativa. Provato in Chromium headless: l'audio parte e `currentTime` avanza. Nota: l'indirizzo `playlist.m3u8` genera un ID di sessione a ogni richiesta, quindi non va salvato come URL finale.

## Loop locali (file in ciclo)
`audio/` contiene 16 loop MP3: il camino (OpenGameArt, CC0) e 15 da Freesound, tutti **CC0** (pioggia, temporale, mare, bosco con uccelli, vento, cascata e ruscello, grilli, treno, biblioteca, orologio, campanelli a vento). Sono anteprime MP3 "hq" di Freesound, senza modifiche; l'elenco con le pagine sorgente è in `audio/CREDITS.md`. Il ciclo usa la Web Audio API: il file viene decodificato, si tolgono i silenzi iniziali e finali e il buffer si ripete senza la pausa tipica di `<audio loop>` con gli MP3. Verificato con i test automatici (ogni loop si decodifica e parte), non all'orecchio: alcuni file non sono nati come loop perfetti, ascoltali.

**Peso:** i loop pesano ~12 MB in totale. `primo-passo.html` incorpora solo quelli con `"embed": true` in `streams.json` (camino, pioggia dall'interno, onde dolci, bosco con uccelli, ruscello del mulino: circa 4 MB in tutto); gli altri esistono solo nella versione a più file e in `primo-passo.html` sono nascosti. Nella versione PWA i loop si salvano per l'uso offline la prima volta che si usano.

## Musica
Undici brani lo-fi, ambient e pianoforte (Lukrembo, massobeats, Hazelwood, Aylex, Project Ex, Epic Spectrum, Pufino, Aeris) da [Free To Use](https://freetouse.com/music), con la *Free To Use License*: uso libero con credito all'autore, che l'app mostra nel pannello "Crediti". Sono URL diretti (nessun file nel repository), in ciclo, e li controlla anche lo script di verifica. Cercati con l'MCP `free-music-mcp`; i brani di Jamendo trovati erano tutti NC/ND e sono stati scartati.

## Controllo automatico
La GitHub Action `.github/workflows/verify-streams.yml` esegue `scripts/verify-streams.mjs` ogni lunedì (e a mano da Actions → Verifica stream → Run workflow). Se uno stream verificato non risponde più, apre o aggiorna una issue "Stream non più funzionanti" con il riepilogo. Non modifica il catalogo da sola.

## Sviluppo e test
I sorgenti sono `index.html`, `style.css`, `app.js` (mixer, preset, timer, sfondo) e `focus.js` (sessioni, parcheggio, lista, sera, respirazione, promemoria: usa l'API esposta da `app.js` in `window.primoPasso`). Nei test un "minuto" dura pochi centinaia di millisecondi (`window.__PP_CONFIG__ = { minuteMs: … }`).

    npm ci                         # installa Playwright (solo per i test)
    npx playwright install chromium  # una volta, se il browser non è già installato
    npm test                       # test dell'interfaccia; RUN_NETWORK=1 aggiunge un test su uno stream HLS reale
    npm run build                  # rigenera primo-passo.html e sw.js dopo ogni modifica ai sorgenti
    node scripts/make-icons.mjs    # rigenera le icone PNG in icons/ (solo se cambia icon.svg)

La GitHub Action `Test` esegue i test a ogni push e PR e fallisce se `primo-passo.html` o `sw.js` non sono stati rigenerati.

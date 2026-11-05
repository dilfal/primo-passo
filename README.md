# Primo Passo

Web app / PWA minimale (HTML + CSS + JavaScript vanilla, nessuna dipendenza né build) per ascoltare suoni di sottofondo in streaming, senza testi.

Funzioni: mixer multi-canale con volumi separati e volume generale, timer con fade-out (durate predefinite o personalizzate, tempo rimanente in mm:ss), sfondi animati (stelle, pioggia, lucciole, aurora, onde, brace) o immagine/video locale, preset salvati in `localStorage` ed esportabili/importabili come file JSON, installabile come PWA.

- **Riconnessione automatica**: se uno stream che stava suonando si interrompe (errore di rete, radio che chiude la connessione, stream bloccato senza dati per 20 s, errore fatale di hls.js), l'app riprova da sola dopo 2, 5, 10, 30 e 30 s, mostrando "riconnessione…" nella riga del canale. Non riprova se il canale è stato messo in pausa o rimosso, né se lo stream non è mai partito (in quel caso mostra subito l'errore). Al ritorno della rete (evento `online`) riprova subito.
- **Scorciatoie da tastiera**: <kbd>Spazio</kbd> avvia/ferma tutto, <kbd>M</kbd> muto generale (ricorda il volume precedente), <kbd>↑</kbd>/<kbd>↓</kbd> volume generale. Sono ignorate quando il cursore è in un campo di testo o in un menu.
- **Preset su file**: "Esporta preset" scarica tutti i preset in un file JSON; "Importa preset" li aggiunge senza sovrascrivere quelli esistenti. Il file importato viene validato: si tengono solo nome, URL (`http(s)://` o `audio/…`), volume (0–1) e ciclo dei canali, e la scena se è tra quelle note.
- Il catalogo dei suoni è raggruppato per tipo (pioggia, mare, uccelli, camino…).
- **Rumori generati**: rumore bianco, rosa, marrone, ventilatore e vento sono sintetizzati nel browser con la Web Audio API (URL `noise:<tipo>`): non usano rete né file, quindi funzionano anche offline. Sono buffer di 8 s in ciclo, con la giunzione sfumata.
- **Fade-in** di 1,5 s quando si avvia un canale (non dopo una riconnessione); **muto** (M) e **solo** (S) per ogni canale; etichette accessibili con il nome del canale.
- **Preset completi**: oltre a canali e scena salvano (con la casella "Includi…", attiva di default) il volume generale, il timer in corso e il video del catalogo. Sovrascrivere o eliminare un preset si può annullare per 10 secondi. I preset vecchi, senza questi campi, si caricano come prima.
- **Timer persistente**: se si ricarica la pagina, il timer riparte dal tempo che resta (non riparte da solo l'audio: i browser lo vietano senza un clic).
- **Risparmio energia** (scena a 30 fps, risoluzione 1x) e **schermo sempre acceso** (Wake Lock, dove il browser lo supporta).
- **Crediti**: sotto il mixer, "Crediti dei suoni in uso" mostra licenza e autore dei suoni del catalogo presenti nel mixer.

## Avvio
Apri `primo-passo.html` con un doppio clic: è un unico file con tutto incorporato (serve solo la connessione per gli stream e per hls.js). Per rigenerarlo dopo aver modificato i sorgenti: `node scripts/build-html.mjs` (aggiorna anche la versione della cache di `sw.js`). Da `file://` non funzionano l'installazione come PWA né il funzionamento offline.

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
    npm ci                         # installa Playwright (solo per i test)
    npx playwright install chromium  # una volta, se il browser non è già installato
    npm test                       # test dell'interfaccia; RUN_NETWORK=1 aggiunge un test su uno stream HLS reale
    npm run build                  # rigenera primo-passo.html e sw.js dopo ogni modifica ai sorgenti
    node scripts/make-icons.mjs    # rigenera le icone PNG in icons/ (solo se cambia icon.svg)

La GitHub Action `Test` esegue i test a ogni push e PR e fallisce se `primo-passo.html` o `sw.js` non sono stati rigenerati.

# Verifica dell'avvio su PC, tablet e smartphone

Verifica del 23 dicembre 2026. Modifiche locali, non pubblicate da questa sessione.

## Risultato

- 239 test automatici superati, nessun fallimento.
- 36 prove nel browser integrato superate: 12 scenari per tre dimensioni.
- Compilazione di client e server superata.
- Compilazione di produzione con la configurazione installata di `@meteorjs/rspack` superata: un gruppo iniziale e sette gruppi caricati successivamente.
- Due avvisi di Rspack riguardano le dimensioni di CSS e alcuni moduli. Non sono errori di compilazione; su connessioni lente il caricamento può comunque richiedere tempo.

Il backend delle prove nel browser è una fixture locale con utenti fittizi, senza DDP e senza collegamento al database di produzione. Le dimensioni della finestra e alcune limitazioni delle API sono simulate: queste prove non equivalgono a verifiche su un Lenovo fisico, su Safari/iPadOS o su Firefox reali. La causa esatta della segnalazione del cliente non è stata osservata direttamente sul suo dispositivo.

## Correzioni verificate

1. Il login non importa più anticipatamente pagine cliniche, report o moduli di cifratura del backup. L'area di lavoro viene caricata dopo l'accesso, sotto una schermata di attesa e una gestione esplicita degli errori.
2. Il caricamento dell'area di lavoro ritenta una volta in caso di download interrotto e termina con un errore leggibile dopo un massimo di 30 secondi. Un errore di inizializzazione del modulo non viene eseguito nuovamente automaticamente.
3. Notifiche, badge e preferenze di visualizzazione non possono interrompere il login con errori sincroni, rifiuti del browser o storage non accessibile. L'attesa della registrazione delle notifiche è limitata a cinque secondi.
4. Gli accessi a `sessionStorage` nella pagina principale, nelle schede paziente e nell'assistenza sono protetti. Non viene introdotto alcun archivio alternativo di credenziali. L'assistenza richiede che la sua sessione possa essere conservata correttamente.
5. La mancata disponibilità degli osservatori delle dimensioni usa il ridimensionamento della finestra; l'osservazione delle modali non blocca l'avvio se la relativa API manca.
6. Dopo un errore dell'area di lavoro sono disponibili ricaricamento e ritorno all'accesso. Lo smontaggio della parte pazienti richiama il reset della sessione in memoria già previsto dal vault.
7. Il recupero automatico di un errore HTML/JavaScript è limitato all'avvio: non ricarica una scheda di lavoro già aperta con eventuali modifiche non salvate.
8. La mancanza di collegamento al server viene indicata nel login e impedisce l'invio della richiesta finché la connessione non è disponibile. I dati digitati restano nel modulo.
9. La diagnostica precedente al caricamento dell'app riconosce anche le famiglie di browser diverse da Chrome e impedisce clic multipli sul medesimo tentativo di recupero.

## Prove nel browser

Ogni riga è stata verificata a 1366×768, 768×1024 e 390×844.

| Scenario | Risultato atteso e osservato |
| --- | --- |
| Primo accesso senza sessione | Login visibile |
| API facoltative e storage bloccati | Login visibile, nessun errore non gestito |
| Sessione Admin con storage bloccato | Area amministrativa visibile |
| Password iniziale ancora da sostituire | Cambio password obbligatorio visibile |
| Primo accesso del Presidente | Procedura backup iniziale visibile |
| Sessione GVP | Modalità backup prevista per il ruolo visibile |
| Primo download del modulo interrotto | Secondo tentativo riuscito |
| Download del modulo sempre non disponibile | Errore leggibile e pulsanti di recupero |
| API moderna mancante, prima del login | Login comunque visibile |
| API moderna mancante, sessione aperta | Indicazione di aggiornamento del browser, senza schermata vuota |
| Server non collegato | Avviso di connessione e invio del login disabilitato |
| Memoria cifrata del browser | Creazione di una chiave non esportabile, cifratura, persistenza in un database IndexedDB di prova, rilettura e decifratura riuscite |

Le eccezioni introdotte intenzionalmente nei casi di download sempre fallito e browser incompatibile vengono intercettate dall'error boundary. React in modalità sviluppo le segnala anche nella console: sono errori attesi gestiti, non schermate bianche.

La prova della memoria cifrata usa esclusivamente il valore fittizio `fixture-only` in un database dedicato `hlc-startup-fixture-*`, chiuso e rimosso dopo il controllo. Non usa l'archivio locale dei pazienti.

## Compatibilità e limiti

L'applicazione richiede ancora HTTPS per le funzioni del backup e un browser aggiornato con le API utilizzate. Il controllo impedisce che una funzione mancante provochi un errore silenzioso; non installa sostituti della cifratura o del salvataggio sicuro.

Per esempio, `structuredClone` è supportato da Chrome 98, Firefox 94 e Safari 15.4: questa è la soglia di una singola API, non una certificazione completa di tutte queste versioni. [Dati di compatibilità MDN](https://github.com/mdn/browser-compat-data/blob/main/api/_globals/structuredClone.json). `crypto.randomUUID` richiede un contesto sicuro nei browser che lo espongono. [Documentazione MDN](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/randomUUID).

È ancora necessaria una prova del cliente sul Lenovo reale dopo la pubblicazione. Se fallisce prima del login, il codice diagnostico e la versione del browser consentono di distinguere un download non riuscito, una sintassi non supportata e un'API bloccata. Nessun test può garantire il funzionamento con JavaScript disabilitato, connessione assente o qualunque versione storica di browser.

## Riproduzione delle verifiche

```text
node tests/runPatientBackupAudit.cjs
node scripts/audit-browser-startup.cjs
```

Il secondo comando avvia soltanto una fixture su `http://127.0.0.1:4141/`; non avvia Meteor e non usa configurazioni del database. I casi sono selezionabili con i parametri `case` e `role`, come nelle prove sopra. Interrompere il processo con Ctrl+C al termine.

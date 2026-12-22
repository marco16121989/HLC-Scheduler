# Verifica del flusso backup pazienti

Ultimo collaudo dell’unione automatica: **176 test automatici superati, 0 fallimenti**, inclusa la compilazione client/server.

Collaudo precedente del deposito MongoDB: **165 test automatici superati, 0 fallimenti**: 151 regressioni e 14 verifiche del deposito su MongoDB reale isolato. Le **9 verifiche Web Crypto/IndexedDB nel browser reale** del collaudo precedente restano documentate qui sotto. Il nuovo modal di salvataggio è stato inoltre verificato in un'anteprima isolata nel browser, con il componente React e il CSS effettivi: apertura, blocco di Escape, centratura su mobile, chiusura automatica, ripristino del focus e dello scorrimento. Questa anteprima usa un salvataggio simulato e non si collega al gestionale.

## Metodo

Collaudo eseguito su una copia isolata del sorgente, con utenti e pazienti fittizi, cartelle temporanee e senza connessioni ai dati del gestionale. Le prove integrate eseguono il codice effettivo del client e dei metodi server, collegati da un trasporto di test; Meteor e la collezione MongoDB sono simulati. Il salvataggio dei file cifrati usa il filesystem reale della cartella temporanea.

Le ulteriori prove Galaxy avviano un MongoDB reale locale in una directory temporanea e su una porta libera vincolata a `127.0.0.1`. Il deposito degli archivi viene realmente scritto e riletto dal database di collaudo; non viene usata `MONGO_URL`. Per includerle impostare `HLC_TEST_MONGOD` e `HLC_TEST_MONGODB_DRIVER`. Il trasferimento successivo degli archivi cifrati verso Galaxy è un'operazione distinta dai test, documentata in [galaxy-backup-storage.md](galaxy-backup-storage.md).

Comando ripetibile: `node tests/runPatientBackupAudit.cjs`. La suite comprende le prove backup, i nuovi percorsi integrati e le regressioni su utenti, permessi, note, privacy, follow-up, contatti, calendario e report. La compilazione di client e server è inclusa.

È stata eseguita anche una prova separata nel browser integrato, su un’origine localhost dedicata: 9 verifiche su Web Crypto, chiave non esportabile, salvataggio IndexedDB, apertura con password, ricaricamento della pagina, lettura e aggiornamento della copia. I dati fittizi del browser sono stati rimossi al termine.

## Percorsi verificati

| Percorso | Verifica |
|---|---|
| Deposito cifrato su Galaxy | Persistenza MongoDB, riavvio, scrittori concorrenti, archivi oltre 16 MiB, venti revisioni, cifrati dei casi archiviati rimossi dalle revisioni, risposte perse e parti mancanti; trasferimento additivo con verifica di password e cronologia invariata. |
| Blocco accesso Admin | Login e sessioni non admin bloccati, metodi e sottoscrizioni operative controllati dal server, Admin ancora abilitato allo sblocco, persistenza e revisione, nessuna scrittura iniziale, protezione del profilo e del flag, schermata client e ripresa di una modifica cifrata in attesa. Dettagli in [software-access.md](software-access.md). |
| Modal di salvataggio paziente | Compare subito, anche per operazioni in coda, resta aperto fino alla conferma di tutte le scritture e si chiude anche in caso di errore. Copre le note GVP. Letture del dettaglio e sincronizzazioni automatiche non aprono il modal. |
| Note GVP in attesa del CAS | Visibili subito, con indicazione di attesa, su ricoverati e dimessi archiviati; dettaglio, aggiornamento, ricaricamento e secondo dispositivo. Modifica/eliminazione prima dell'integrazione, invio fallito e risposta persa, nessun duplicato dopo la conferma CAS. Testo conservato cifrato nella memoria persistente. |
| Presidente al primo accesso, CAS vuoto | Configurazione password/codice, primo backup vuoto, completamento, creazione primo paziente, accesso successivo |
| Presidente con pazienti già presenti | Trasferimento di 121 schede, più gruppi, originali invariati, report senza duplicati |
| Due finestre al primo accesso | Una sola inizializzazione, nessuna sostituzione del codice creato nell’altra finestra |
| Risposta persa dopo inizializzazione | Riconoscimento della copia effettivamente creata e prosecuzione del flusso |
| Trasferimento iniziale interrotto | Ripresa della richiesta conservata, conteggi corretti |
| Risposta persa al completamento | Riconoscimento del completamento; impossibilità di ricopiare gli originali sopra le modifiche successive |
| Originali modificati durante il trasferimento | Rilevamento della variazione e nuova verifica prima del completamento |
| Memoria locale o download indisponibile | Errore visibile, primo trasferimento non dichiarato completo prematuramente |
| Copia o chiave locale corrotta | Nuova richiesta delle credenziali; conservazione e verifica delle modifiche non inviate |
| CAS/GVP prima del Presidente | Attesa, successivo caricamento con la stessa password del CAS |
| Associazioni utenti precedenti | Risoluzione tramite presidentId, associationId e CAS collegato |
| GVP | Solo pazienti assegnati nelle viste, campi condivisi, note autorizzate e sincronizzazione |
| Note GVP con risposta persa | Ritentativo con lo stesso identificativo e nessun duplicato |
| Cambio account durante un trasferimento | Nessun invio dei pazienti del vecchio CAS al nuovo CAS |
| Cambio ruolo o autorizzazione | Svuotamento delle vecchie viste e nuova autenticazione del flusso |
| Cambio CAS con modifiche non inviate | Blocco della sostituzione della copia precedente, senza cancellare la coda |
| Due dispositivi modificano lo stesso caso | Unione e salvataggio automatici dei campi diversi, senza richieste di ricaricamento. Modal già pronto per la scelta solo sui dati realmente concorrenti, conservando gli altri valori compatibili. Test su schede obsolete, collisioni atomiche, ulteriori aggiornamenti durante il tentativo e limite di ripetizione. Gli aggiornamenti remoti non diventano modifiche locali nei tentativi successivi. Finestra di caricamento continua durante il flusso; uscita sicura su cambio sessione, errore di rete o dati uniti non validi. Recupero locale cifrato conservato fino alla conferma del salvataggio. |
| Chiusura annullata | Backup e database invariati |
| Dimissione, decesso, trasferimento esterno | Tre campi sostituiti da asterischi, altri dati conservati nel DB, report mantenuti |
| Follow-up e trasferimento interno | Permanenza nel backup completo fino all’effettiva regola di mascheramento |
| Errore DB o file durante archiviazione | Copia conservata e recupero dei salvataggi rimasti a metà |
| Vecchi backup e importazioni | Verifica prima della conferma; nessuna riattivazione dell’identità già archiviata |
| Ripartenza da vecchia cache | Rimozione dei cifrati storici conclusi dopo sincronizzazione, report caricati dal DB |
| Password e codice di recupero | Configurazione, cambio, accesso da nuovo dispositivo, vecchie password ancora utilizzabili |
| Admin, GVP, altri CAS, utente disabilitato, assistenza | Rispetto dei limiti dei metodi server |
| Funzioni esterne al backup | Le normali chiamate asincrone dell’applicazione restano indipendenti dall’inizializzazione |

## Problemi corretti durante il collaudo

- Rilancio del primo trasferimento dopo il completamento: poteva riscrivere gli originali iniziali. Ora il client riconosce il completamento e il server rifiuta una nuova lettura di migrazione.
- Inizializzazione salvata con risposta persa: il dispositivo verifica la copia esistente e prosegue, senza crearne un’altra.
- Cache non leggibile: viene consentito il recupero con password/codice; la coda locale non viene eliminata e viene verificata prima di riprenderla.
- Cambio utente/CAS durante richieste asincrone: controllo della sessione prima e dopo le chiamate, conservazione dell’isolamento tra CAS.
- Cambio di permessi: le vecchie collezioni visualizzate vengono svuotate.
- Cambio CAS con coda locale: la nuova copia non può sovrascrivere una modifica del CAS precedente ancora da salvare.
- Apertura IndexedDB fallita o bloccata: il tentativo è ripetibile e una connessione arrivata dopo l’abbandono viene chiusa.
- Copia di recupero dei conflitti: include le richieste cifrate ancora in attesa, anche per i casi nel DB. L’abbandono di quelle richieste richiede prima l’esportazione.
- Una prova preesistente sulla creazione utenti estraeva il blocco server con il vecchio delimitatore: è stata aggiornata al blocco attuale.

## Condizioni operative

Le copie in conflitto con modifiche a casi già archiviati richiedono verifica manuale prima di applicare i dati: il sistema conserva il contenuto cifrato e impedisce un’importazione automatica che potrebbe sovrascrivere modifiche cliniche concorrenti.

Se un operatore cambia CAS con una modifica locale ancora non inviata, deve completare quel salvataggio con il CAS precedente; la coda precedente resta sul dispositivo. Nessun recupero automatico sposta quei dati nella nuova organizzazione.

Le prove non hanno eseguito il login sul server di produzione né usato MongoDB di produzione. La verifica del browser riguarda il motore integrato: iPhone, iPad, Android fisici, quote reali del piano hosting e ripristino infrastrutturale di MongoDB richiedono un collaudo nel relativo ambiente. Prima della pubblicazione client e server devono essere aggiornati insieme; i casi già conclusi rimangono soggetti alla conferma del Presidente.

Le note, i contatti e gli altri campi conservati nel database restano leggibili secondo la scelta di cancellare solo nome, cognome e cognome da nubile. I file esterni già scaricati non vengono modificati a distanza.

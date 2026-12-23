# Archivio pazienti cifrato sui dispositivi

## Avvio e uso

Dopo l'accesso di un Presidente, CAS o GVP compare il modal **Caricamento backup pazienti**. L'archivio resta bloccato finché non è caricato. Al termine si prosegue con **Continua nel gestionale**. Il pulsante **Backup pazienti** riapre il pannello per esportare una copia cifrata; il Presidente può recuperare un file o scaricare una delle ultime venti revisioni.

Il Presidente sceglie e conferma una password dedicata al backup e scarica un codice casuale di recupero. Il codice deve essere conservato separatamente; agli utenti CAS e GVP autorizzati si può comunicare la password del backup attraverso un canale fidato. Su ogni nuovo dispositivo basta inserire la stessa password oppure il codice di recupero del CAS.

Anche il GVP carica e conserva il backup completo cifrato. Nel gestionale, però, elenchi, schede, report e notifiche sono ricostruiti soltanto per i pazienti assegnati a quell’utente e per i campi condivisi dal CAS, senza le note CAS né i pazienti in follow up. I permessi GVP restano invariati: questa modifica non concede la modifica delle schede, le note CAS, la sezione Backup del Presidente/CAS o il cambio della password.

I dispositivi GVP con la vecchia chiave personale chiedono una volta la password o il codice CAS; la copia precedente rimane conservata finché le nuove credenziali non sono verificate. Le eventuali note cifrate in attesa di invio vengono trasferite e sincronizzate con lo stesso identificativo, senza duplicarle. I lettori precedenti restano compatibili attraverso il vecchio protocollo; chiavi e proiezioni precedenti restano nell’archivio per gestire le note e i dispositivi non ancora aggiornati, ma non vengono più presentate come credenziali da distribuire.

Gli archivi già esistenti continuano ad aprirsi con il codice precedente e con le chiavi salvate sui dispositivi. Nessuna password viene impostata automaticamente e nessun dato viene convertito da questa aggiunta. Il Presidente può usare **Imposta la password del backup** nella sezione Backup, fornendo il codice originale.

### Cambio della password

Per le nuove password e per i cambi vengono verificati in tempo reale tre requisiti: almeno 12 caratteri, almeno 2 cifre da 0 a 9 e almeno un carattere speciale. Gli spazi e le lettere accentate non valgono come caratteri speciali. Viene controllata anche la corrispondenza della conferma; i pulsanti restano disabilitati finché i requisiti non sono soddisfatti. La verifica avviene sul dispositivo, senza inviare la password a servizi esterni e senza imporre regole aggiuntive su maiuscole, minuscole, sequenze o parole comuni.

La stessa verifica viene applicata dalla funzione che crea o aggiorna la protezione del backup. La password usata per aprire un archivio già esistente non viene rivalidata con i nuovi requisiti: gli accessi e le copie precedenti restano compatibili. Il limite massimo già esistente di 256 caratteri resta invariato. L'indicatore descrive il rispetto dei requisiti, non una garanzia assoluta di sicurezza.

Solo il Presidente vede il modulo **Cambia password del backup**. Deve fornire la password attuale, la nuova password e la conferma; può usare il codice di recupero se ha dimenticato la password. Il server controlla ruolo, appartenenza al CAS e versione della protezione per impedire sovrascritture concorrenti. Gli utenti CAS, compresi i Segretari, possono scaricare i file ma non caricarli né modificare la password, anche chiamando direttamente i metodi del server.

La password protegge il codice che apre la chiave CAS, usando Web Crypto AES-GCM e PBKDF2-HMAC-SHA-256 con sale casuale e 600.000 iterazioni, parametro coerente con il [riferimento OWASP per PBKDF2](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Il server riceve esclusivamente la protezione cifrata e i suoi parametri, mai la password o il codice di recupero in chiaro. La chiave già salvata sul dispositivo resta non esportabile.

Il cambio aggiorna la protezione della chiave, senza cambiare la chiave CAS né i contenuti cifrati dei pazienti. Gli originali MongoDB non vengono modificati. I dispositivi già autorizzati restano operativi; il cambio non è una revoca degli accessi. Le vecchie copie non vengono riscritte: restano compatibili con il codice di recupero, con la password della relativa copia e con la chiave CAS già aperta nel gestionale. Dopo il cambio è opportuno scaricare una nuova copia aggiornata.

La chiave comune stabilisce il CAS come confine crittografico: chi possiede la password o il codice del CAS può tecnicamente aprire tutto il suo archivio. Anche per i GVP la limitazione ai pazienti assegnati e ai campi condivisi è ora un controllo applicativo, non una separazione delle chiavi. Il backup completo rimane cifrato sul dispositivo; le collezioni usate dall’interfaccia GVP ricevono soltanto i dati filtrati.

Per i dati preesistenti il Presidente avvia esplicitamente la creazione della copia: il browser carica i pazienti originali, li cifra, rilegge e verifica le copie dal server ed esporta una copia cifrata. I documenti originali nella collezione MongoDB `patients` e le notifiche esistenti vengono conservati senza modifiche. Il completamento del backup non autorizza alcuna cancellazione dal database. Gli altri CAS restano separati.

Per un backup già completato dalla precedente versione, all'accesso il dispositivo del Presidente verifica gli originali nel database. Se ne mancano, decifra la copia storica precedente al completamento e reinserisce esclusivamente i record assenti tramite `$setOnInsert`. I pazienti già presenti non vengono sovrascritti. Questa riparazione richiede la connessione al database e la chiave già conservata dal Presidente; il gestore del software non riceve il codice di recupero. Se la copia storica necessaria non è disponibile, la procedura si interrompe con un errore e non usa una versione alternativa senza verifica.

Per i pazienti ancora nel backup, MongoDB conserva gli originali iniziali eventualmente già presenti: non è uno specchio aggiornato delle modifiche al backup e questa modifica non cancella quegli originali. I casi conclusi trasferiti esplicitamente con la nuova procedura vengono invece aggiornati nel database con i tre campi identificativi sostituiti definitivamente da asterischi.

### Casi conclusi nel database

Si applica la stessa regola dell’interfaccia: Dimesso senza follow-up attivo, Deceduto e Trasferito verso una destinazione esterna/non documentata come interna. Follow-up attivi e trasferimenti interni restano nel backup completo. Alla chiusura o alla fine del follow-up, il salvataggio richiede una conferma che descrive la sostituzione definitiva.

Il dispositivo prepara la scheda sostituendo soltanto `firstName`, `lastName` e `details.maidenName` con `********`, anche nei valori precedenti e successivi delle relative voci di `changeHistory`. Il server applica nuovamente la stessa regola. Telefoni, note, dati clinici e tutti gli altri campi restano conservati: questa operazione non rende il caso completamente anonimo e non elimina i nomi eventualmente scritti nei testi liberi.

Il server verifica appartenenza al CAS, autorizzazioni e versione; salva e rilegge la scheda nel database prima di rimuovere i cifrati. Un errore nel database mantiene il caso nel backup; un errore successivo sui file mantiene la copia nel database e la richiesta può essere ritentata. La coda locale conserva la richiesta cifrata; risposte perse non duplicano i casi. Nel backup rimangono soltanto identificativo e versione di chiusura per bloccare il ripristino involontario dei dati originali.

Le collezioni visualizzate dal gestionale uniscono pazienti ancora nel backup e casi del database, usando l’identificativo per contarli una sola volta nei report. Il GVP continua a ricevere nelle viste solo i casi assegnati e i campi condivisi. Le note sui casi conclusi continuano a sincronizzarsi nel database.

Per lo storico già esistente non parte alcuna conversione all’avvio o durante la sincronizzazione delle impostazioni. Il Presidente trova in **Backup → Archivia i casi conclusi** il numero dei casi idonei: spunta la conferma della sostituzione definitiva e avvia l’archiviazione in gruppi di 50. Non eseguire questa azione come parte automatica di un deploy.

I cifrati di quei casi vengono rimossi dall’archivio corrente, dalle revisioni gestite sul server e dalla cronologia locale dei dispositivi aggiornati quando ricevono la sincronizzazione. Download, esportazioni e revisioni successive non contengono le schede concluse; un vecchio file non può ripristinarne l’identità. Le copie esterne già scaricate e i backup infrastrutturali precedenti non vengono riscritti a distanza.

I download dell’applicazione proteggono ora le schede ancora nel backup; per recuperare anche i casi conclusi in caso di guasto occorre conservare i backup infrastrutturali di MongoDB. Aggiornare insieme client e server: le versioni precedenti del client non uniscono lo storico del database ai report.

## Conservazione e sincronizzazione

### Sezione Backup

La voce **Backup** del menu laterale è visibile al Presidente e a tutti gli utenti CAS, compresi i Segretari. Il pulsante **Scarica backup aggiornato** richiede una nuova lettura dell'archivio cifrato dal server, verifica sul dispositivo che la copia sia decifrabile e scarica un file JSON con data e ora nel nome. I casi già trasferiti nel database non fanno parte di questo file. Il download legge soltanto: non completa migrazioni, non ripristina dati, non modifica gli originali o l'archivio condiviso.

Il download richiede la connessione. In caso di errore o di modifiche locali ancora in attesa di salvataggio non viene proposta una copia precedente come se fosse aggiornata. La data dell'ultimo download avviato viene registrata sul solo dispositivo, senza dati paziente: non attesta che il file sia stato effettivamente conservato dall'utente. Il Presidente e gli utenti CAS possono ripetere manualmente il download con la periodicità desiderata.

Solo il Presidente autorizzato può vedere e utilizzare **Carica un backup**, che accetta un file JSON cifrato di questo CAS (massimo 50 MB). La verifica decifra il file soltanto sul dispositivo e mostra un'anteprima con le schede nuove, quelle già presenti e quelle ignorate. Solo dopo la spunta di conferma e il comando **Conferma caricamento** vengono aggiunti i pazienti nuovi all'archivio cifrato. Il caricamento richiede anche il permesso di modificare i pazienti.

Questa modalità non aggiorna i pazienti esistenti e non riattiva schede precedentemente eliminate o trasferite nel database. I casi conclusi nuovi presenti in un vecchio file vengono segnalati nell’anteprima e, dopo conferma, conservati nel database con i tre campi mascherati, senza ricrearli nel backup cifrato. Il server impone che ogni scheda aggiunta abbia un identificativo assente e rifiuta sovrascritture anche in caso di modifiche contemporanee. I file non validi, danneggiati, con duplicati o appartenenti a un altro CAS vengono rifiutati prima di aggiungere dati. Una selezione non confermata non modifica l'archivio.

I caricamenti grandi procedono a gruppi di 50 schede. Se la connessione si interrompe, i gruppi già completati restano aggiunti; il messaggio segnala il possibile completamento parziale e il comando può essere ritentato senza duplicare o sovrascrivere i record. L'anteprima scade dopo 15 minuti o al cambio di sessione.

- Sul dispositivo: IndexedDB, chiave Web Crypto non esportabile e contenuti cifrati AES-256-GCM. I pazienti e i dati per i report sono decifrati soltanto nella memoria del browser. Il browser viene invitato a rendere persistente lo spazio, ma può negarlo: scaricare anche copie cifrate esterne rimane necessario.
- Sul server: archivi cifrati usati per distribuire gli aggiornamenti e conservare venti revisioni, senza la chiave del CAS. Il deposito predefinito è MongoDB, nelle collezioni private `patientBackupArchives` e `patientBackupChunks`: il contenuto è lo stesso JSON cifrato del precedente backend su file. Le credenziali degli utenti e gli altri moduli continuano a usare il database esistente.
- Ogni dispositivo aperto verifica gli aggiornamenti ogni tre secondi e al ritorno sulla finestra. Per accedere, recuperare gli aggiornamenti e iniziare una nuova modifica serve la connessione. Un salvataggio interrotto dopo la preparazione locale resta cifrato sul dispositivo e viene ritentato. Non è un sistema di modifica completamente offline.
- Due scritture sulla stessa versione non si sovrascrivono. Al salvataggio della scheda, il gestionale confronta la versione iniziale, le modifiche locali e l'ultima copia condivisa: se sono stati modificati campi diversi, unisce i valori e salva automaticamente una nuova revisione cifrata senza chiedere di ricaricare il paziente. Anche modifiche identiche allo stesso campo sono compatibili. Il modal **Il paziente è stato aggiornato** compare con le scelte già disponibili solo se un dato è stato modificato da entrambi con valori diversi; conserva comunque gli altri campi compatibili. Gli ID principali e i rispettivi elenchi CAS/GVP rappresentano la stessa assegnazione e vengono confrontati insieme. Note condivise, storico e metadati provengono sempre dalla copia remota. Dopo una scelta manuale il risultato torna nella scheda e richiede **Salva**. Se arrivano altri aggiornamenti durante l'unione, il confronto riparte dalla versione iniziale e dalle modifiche originali, fino a quattro tentativi; poi conserva i dati nella scheda e invita a riprovare il salvataggio. Gli orari e i campi obbligatori vengono ricontrollati anche dopo l'unione. Pazienti rimossi, conclusi o archiviati non vengono ripristinati. In caso di collisione durante l'invio, la richiesta cifrata locale viene conservata separatamente sul dispositivo fino al salvataggio riuscito ed è inclusa nell'esportazione di recupero. Le code con più operazioni richiedono la gestione dalla sezione Backup.
- Le note dei GVP sono inviate come richieste cifrate. Serve un dispositivo CAS aperto per verificarle e integrarle nell'archivio condiviso. I destinatari vedono poi l'aggiornamento alla successiva sincronizzazione.
- Notifiche paziente e promemoria dei ricoveri vengono ricostruiti nel browser dai dati decifrati. Lo stato letto/non letto di queste notifiche è cifrato sul singolo dispositivo. Il server non genera email o push con nomi o testi delle note dei pazienti; i promemoria richiedono un gestionale aperto.
- Il recupero da file aggiunge o aggiorna i pazienti del file; non elimina quelli che non vi compaiono. Richiede il codice originale dello stesso CAS e conserva le revisioni precedenti.

## Configurazione del server

Il deposito predefinito, sia in produzione sia in sviluppo, è il MongoDB collegato all'applicazione. Su Galaxy usare `HLC_PATIENT_BACKUP_STORAGE=mongo` oppure lasciare assenti entrambe le variabili del deposito. Non impostare una cartella temporanea del container: non conserverebbe i dati attraverso deploy e riavvii. Se è presente una vecchia `HLC_PATIENT_BACKUP_DIR`, il valore esplicito `HLC_PATIENT_BACKUP_STORAGE=mongo` seleziona comunque MongoDB.

I JSON cifrati sono compressi, suddivisi in parti inferiori al limite del documento MongoDB e verificati tramite lunghezza e checksum alla lettura. Il riferimento alla revisione corrente viene aggiornato con confronto atomico della revisione precedente: istanze concorrenti non sovrascrivono silenziosamente gli archivi. Un errore di rete ambiguo conserva i contenuti per consentirne il recupero. Le venti revisioni e il contenuto corrente devono rientrare nel backup infrastrutturale del database.

Per un server con disco persistente è ancora possibile scegliere `HLC_PATIENT_BACKUP_STORAGE=file` e `HLC_PATIENT_BACKUP_DIR` fuori dalla directory di deploy; il backend su file supporta un solo processo scrittore. La vecchia cartella di sviluppo `.patient-backups/` resta esclusa da Git, ma non viene trasferita da un deploy: usare la procedura in [galaxy-backup-storage.md](galaxy-backup-storage.md) per conservarne password, archivi e revisioni. Non inizializzare un nuovo archivio per sostituire quello esistente.

Il gestionale deve essere servito tramite HTTPS; `localhost` è ammesso per lo sviluppo. Non registrare contenuti dei metodi di migrazione nei log di proxy o strumenti APM. Eventuali vecchi dump di MongoDB, log o esportazioni già esistenti non vengono cancellati da questa migrazione e devono essere gestiti dal titolare dell'installazione.

## Limite della riservatezza

L'account Admin e la modalità assistenza non ricevono l'archivio cifrato né i codici. I file del backup contengono cifrati e metadati tecnici (CAS, identificativi casuali dei record e destinatari, versioni e orari). **Gli originali mantenuti in MongoDB restano però leggibili da chi ha accesso al database**: in questa fase la sola presenza del backup cifrato non elimina tale accesso.

Questo **non garantisce l'impossibilità assoluta di accesso per chi controlla e può modificare il software distribuito**. Il gestore del sito potrebbe alterare il JavaScript che il browser riceve e tentare di sottrarre dati durante l'uso. Per escludere anche il creatore del software da questa minaccia occorrono controllo del client e degli aggiornamenti indipendente dal creatore, verifiche e distribuzione approvata dal CAS. Una chiave non esportabile non protegge da codice ostile eseguito nello stesso browser. Anche copie già scaricate da un utente autorizzato non possono essere revocate a distanza con certezza.

I testi liberi inseriti in altri moduli, i file caricati e le esportazioni manuali non vengono automaticamente riconosciuti e cifrati come pazienti. La separazione riguarda l'archivio pazienti, le sue note e i report ricostruiti sul dispositivo.

## Verifica

Le note del GVP compaiono subito sul proprio dispositivo con l'indicazione **In attesa di sincronizzazione**, anche per i pazienti dimessi conservati nel database. I comandi personali ancora in coda vengono letti dalla copia cifrata del dispositivo e dal server; il GVP continua a vedere soltanto le schede assegnate. Quando un dispositivo CAS integra i comandi, le note mantengono lo stesso identificativo e l'indicazione di attesa scompare senza duplicarle. Modifica ed eliminazione delle proprie note sono disponibili anche prima dell'integrazione. La finestra delle note resta aperta dopo l'aggiunta.

`npm run test:patient-backups` esegue prove automatiche senza avviare Meteor e senza collegarsi ai dati del gestionale: cifratura e manomissioni, isolamento CAS/GVP, conflitti, concorrenza, recupero dopo interruzioni, sincronizzazione tra dispositivi simulati, ripristino da file e autorizzazioni della migrazione. Le prove usano cartelle temporanee e dati fittizi.

`node tests/runPatientBackupAudit.cjs` aggiunge il flusso integrato dal primo accesso del Presidente e le regressioni su creazione utenti, permessi, note, calendario e report. Il dettaglio delle casistiche e dei limiti del collaudo è in [patient-backup-flow-audit.md](patient-backup-flow-audit.md).

La copia locale scaricata durante un conflitto include anche le richieste cifrate non ancora inviate. Per i casi già archiviati il file è una copia di recupero da verificare manualmente: il gestionale blocca l’importazione automatica di queste richieste e richiede l’esportazione prima di consentirne l’abbandono.

## Visualizzazione del codice di recupero

Solo il Presidente vede il riquadro dedicato nella sezione Backup. Dopo aver aperto l’archivio, conferma la password del backup per leggere il codice di recupero. Il codice viene aperto localmente dall’involucro cifrato esistente e verificato sul CAS corrente: nessuna nuova scrittura sul server o nella memoria persistente del dispositivo. Per gli archivi senza password occorre prima impostarla usando il codice già conservato; una chiave locale non esportabile non viene convertita in codice.

Il codice si nasconde dopo 60 secondi, quando la scheda diventa nascosta, quando l’archivio non è più disponibile o quando si lascia la pagina. Segretario, CAS, GVP, Admin e modalità assistenza non possono usare questa funzione. La lettura non modifica pazienti, backup o password.

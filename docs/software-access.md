# Blocco dell'accesso al software

In **Strumenti Admin → Accesso al software** sono disponibili lo stato attuale, il messaggio per gli utenti e i comandi **Blocca accesso** / **Sblocca accesso**. Durante il blocco il messaggio può essere aggiornato con **Salva messaggio**.

Il blocco riguarda Presidente, CAS e GVP di tutte le organizzazioni. Gli Admin abilitati mantengono l'accesso e possono riaprire il gestionale. Solo un Admin può modificare questa impostazione. Non viene attivata automaticamente all'aggiornamento: se il documento di configurazione non esiste, l'accesso resta consentito.

## Comportamento

- I nuovi accessi e il ripristino delle sessioni non admin vengono rifiutati dal server durante il blocco. La pagina di login rimane disponibile per l'Admin.
- Gli utenti già collegati ricevono lo stato aggiornato e vedono una pagina di sospensione. Le sottoscrizioni operative vengono fermate e le successive chiamate ai metodi applicativi, inclusi quelli del backup pazienti, vengono rifiutate dal server.
- Alla riapertura, la pagina degli utenti collegati si aggiorna automaticamente e il gestionale carica nuovamente la sessione. Le modifiche già conservate nella coda cifrata locale restano disponibili per la sincronizzazione.
- Il blocco non interrompe né annulla transazioni o metodi già in esecuzione. Prima di fare manutenzione è necessario avvisare gli utenti, far salvare le schede aperte e lasciare terminare le operazioni avviate. I campi di una scheda non ancora salvata non sono un backup.
- Il controllo non revoca copie e dati già scaricati su dispositivi autorizzati; i dispositivi scollegati ricevono il nuovo stato quando tornano in comunicazione con il server.

## Persistenza e autorizzazioni

La collezione MongoDB `softwareAccess` contiene un solo documento `_id: global`: `blocked`, `message`, `revision`, `updatedAt`, `updatedBy`. Lo stato rimane disponibile dopo il riavvio del server. Non contiene dati dei pazienti e il cambio di stato non modifica i pazienti né l'archivio cifrato.

La pubblicazione dello stato espone solo disponibilità, messaggio, revisione e data. Le modifiche contemporanee di due Admin vengono controllate tramite revisione, evitando che un comando basato su uno stato precedente sovrascriva quello appena applicato.

Gli aggiornamenti diretti dal client alla collezione utenti sono negati: ruolo e altri dati del profilo continuano a essere modificati tramite i metodi server autorizzati, impedendo l'autoassegnazione del ruolo Admin. Anche le scritture dirette alla configurazione del blocco sono negate.

## Collaudo

`node tests/softwareAccess.cjs` verifica autorizzazioni, login e ripristino sessione, persistenza, blocco delle sessioni attive, sottoscrizioni, concorrenza tra Admin, protezione del profilo e del flag, schermata client e conservazione/recupero di una modifica paziente in attesa. Le prove usano account fittizi, configurazione simulata e cartelle temporanee, senza accedere alla produzione.

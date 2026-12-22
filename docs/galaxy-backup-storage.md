# Archivio cifrato persistente su Galaxy

## Causa dell'incidente

Il precedente deposito degli archivi era basato su file: durante i test da localhost veniva usata la cartella locale `.patient-backups/`, esclusa da Git. Pubblicare il codice non trasferiva quella cartella. In produzione, in assenza di `HLC_PATIENT_BACKUP_DIR`, il gestionale interrompeva l'apertura del backup. Galaxy non offre un disco locale persistente per i container: impostare un percorso temporaneo avrebbe nascosto il problema senza rendere sicura la conservazione dei dati.

## Correzione

Il backend predefinito usa il database MongoDB già collegato all'applicazione. Le collezioni `patientBackupArchives` e `patientBackupChunks` conservano soltanto i JSON già cifrati e i metadati tecnici; password, codice di recupero e chiave CAS non vengono decifrati né salvati in chiaro da questa correzione.

I payload vengono compressi e suddivisi in parti da 1 MiB prima della codifica, evitando il limite di 16 MiB per documento. La pubblicazione del puntatore è atomica con confronto della revisione precedente e scritture confermate a maggioranza. La lettura verifica tutte le parti, la lunghezza, il checksum e la revisione. Un archivio incompleto genera errore e non viene scambiato per un nuovo CAS da inizializzare.

La cronologia conserva venti revisioni. Per i casi chiusi, le revisioni gestite vengono riscritte senza i cifrati del caso e pubblicate prima della rimozione dei vecchi payload. Le scritture del caso archiviato in `patients` verificano anche la versione dei metadati, evitando sovrascritture tra istanze concorrenti. In caso di risposta di rete ambigua si conservano i payload potenzialmente pubblicati; eventuali parti non referenziate dopo un arresto richiedono una verifica amministrativa, non vengono cancellate automaticamente mentre ci sono scritture attive.

## Trasferimento eseguito il 22 dicembre 2026

Prima delle modifiche è stata creata una copia separata e verificata dei due archivi locali (27 file, escluso il blocco del processo scrittore). Sono stati trasferiti nel database Galaxy già in uso:

- Archivio revisione 24: 5 record, 20 revisioni storiche, protezione con password conservata.
- Archivio revisione 6: 31 record, 5 revisioni storiche, configurazione legacy conservata.

La destinazione era priva di archivi cifrati. Prima di scrivere sono stati controllati hostname, database e corrispondenza dei CAS agli account Presidente. Il trasferimento aggiunge soltanto gli archivi assenti e rifiuta qualsiasi archivio diverso già presente. La rilettura ha confrontato integralmente i JSON cifrati correnti e tutte le revisioni storiche con le sorgenti. Non sono stati modificati i documenti dei pazienti durante il trasferimento. Il resoconto, privo dei contenuti dei pazienti, è in `maintenance/galaxy-encrypted-archive-transfer-2026-12-22.json`.

Va pubblicato il progetto aggiornato. In Galaxy impostare `HLC_PATIENT_BACKUP_STORAGE=mongo` se sono presenti altre variabili relative al deposito; in loro assenza MongoDB viene selezionato automaticamente. Non serve `HLC_PATIENT_BACKUP_DIR`. Sul dominio pubblicato il browser può chiedere la password o il codice CAS già esistenti, perché la memoria del browser è separata da quella di localhost. Non creare un nuovo codice per superare questo passaggio.

Da questo momento usare lo stesso MongoDB per localhost e produzione se si vuole accedere allo stesso archivio. Un database locale separato resta un ambiente separato. Non riattivare il vecchio backend su file per continuare a modificare le copie trasferite: produrrebbe due archivi indipendenti.

## Strumento di manutenzione

`scripts/transfer-patient-backups-to-mongo.cjs` usa `MONGO_URL` dal terminale senza stamparla. Richiede `--source`, `--expected-db` e `--expected-host`. Senza `--apply` effettua soltanto verifiche. La sorgente deve essere una copia consistente dell'archivio server, comprendente le revisioni, non un file pazienti in chiaro. Su Windows può usare il driver MongoDB già installato da Meteor; altrove impostare `HLC_MONGODB_DRIVER` sul modulo ufficiale installato. Il comando è ripetibile soltanto quando gli archivi già presenti coincidono esattamente con quelli sorgenti; non è uno strumento per sovrascrivere una produzione che ha già ricevuto nuove modifiche.

## Collaudo

165 test superati: le 151 regressioni esistenti e 14 verifiche con un MongoDB reale isolato sul PC. Sono inclusi riavvio, due scrittori indipendenti, archivi oltre 16 MiB, venti revisioni, rimozione dei cifrati archiviati, risposte perse, parti mancanti, trasferimento e flusso completo Presidente/GVP/paziente dimesso.

Per ripetere anche le prove reali impostare `HLC_TEST_MONGOD` sul binario MongoDB di test e `HLC_TEST_MONGODB_DRIVER` sul modulo ufficiale MongoDB, poi eseguire `node tests/runPatientBackupAudit.cjs`. Il collaudo avvia un processo vincolato a `127.0.0.1`, una porta libera e una cartella temporanea dedicata; non usa `MONGO_URL` né i dati di produzione.

# Cambio del presidente del CAS

## Utilizzo

Nella pagina CAS il pulsante **Cambia presidente** è disponibile soltanto al
presidente. La finestra permette di scegliere un membro CAS attivo della stessa
squadra; una seconda conferma riepiloga il passaggio.

Dopo la conferma il candidato diventa Presidente e il presidente uscente diventa
CAS. Entrambi devono accedere di nuovo con le proprie credenziali, che restano
invariate. Le rispettive assegnazioni personali restano sui medesimi account.
Le autorizzazioni specifiche dei due account vengono azzerate, lasciando quelle
previste dal nuovo ruolo; l'eventuale incarico di segretario viene rimosso.

## Identità dell'organizzazione e archivi

`profile.presidentId` identifica stabilmente il CAS. Negli archivi precedenti
coincide con l'ID del primo presidente. Dopo un cambio il presidente effettivo ha
un proprio ID account e conserva in `profile.presidentId` l'identità originale
del CAS. Il codice deve distinguere queste due identità.

Il cambio aggiorna soltanto gli account e registra l'operazione nella collection
`presidentChanges`. Mantiene gli identificativi organizzativi di pazienti,
medici, ospedali, report e archivi. Non riscrive né ricrea i backup cifrati; la
password del backup resta invariata. Trasferisce al nuovo presidente il nome del
CAS (`casMembership`) e la configurazione dei campi condivisi con i GVP.
Le nuove notifiche destinate al presidente utilizzano l'ID del suo account;
quelle storiche conservano i destinatari originali.

## Transazioni e compatibilità standalone

La procedura server `hlc.changePresident` rilegge ruoli e appartenenza nel
database. Rifiuta account disattivati, utenti di altre squadre, ruoli diversi da
CAS e richieste in modalità assistenza. Usa normalmente una transazione MongoDB
con lettura snapshot e scrittura majority. Un identificativo univoco rende
idempotenti le ripetizioni della stessa richiesta.

Il messaggio MongoDB `Transaction numbers are only allowed on a replica set
member or mongos` attiva la procedura compatibile con standalone. Gli altri
errori di transazione restano errori e non attivano questa procedura.
Aprire l'app su localhost non implica che il database sia locale: controllare
la destinazione effettiva di `MONGO_URL` prima di intervenire.

Lo standalone utilizza una procedura persistente a fasi, non una transazione
su più documenti:

1. Salva il piano in `presidentHandoverPlans` e acquisisce il blocco univoco del
   CAS in `presidentHandoverLocks`.
2. Verifica di nuovo account e appartenenza; contrassegna entrambi gli account
   con `presidentHandover` e ne revoca le sessioni. Prima di questa fase un
   candidato non più valido annulla il passaggio senza cambiare i ruoli.
3. Con entrambi gli account bloccati, normalizza i collegamenti precedenti del
   CAS e applica i due ruoli con scritture condizionate all'identificativo del
   comando. Il nuovo ruolo viene scritto prima di rimuovere quello precedente,
   mantenendo disponibile il riferimento del CAS per i servizi condivisi.
4. Verifica il risultato e registra il cambio in `presidentChanges`.
5. Sblocca gli account soltanto dopo la verifica di entrambi i ruoli.

Il controllo account impedisce ai profili contrassegnati di eseguire metodi,
caricare publication o completare il login senza il recupero del passaggio;
le publication attive vengono chiuse. Le modifiche e cancellazioni del gruppo
non possono sovrascrivere account coinvolti nel cambio.

Il marcatore persistente `lastPresidentChangeId` viene scritto anche nel percorso
con transazione. Per gli account coinvolti, i metodi e le nuove publication
verificano che il token della connessione sia ancora presente nel database;
le sessioni revocate vengono respinte senza attendere il polling degli observer.
Le publication attive si fermano anche quando rilevano il marcatore persistente,
qualora non abbiano osservato quello temporaneo. La verifica del token usa
l'implementazione Accounts della versione Meteor installata ed è coperta da
prove DDP con login reali.

La sincronizzazione generica utenti non può promuovere un account esistente a
Presidente. Questo impedisce a una vecchia finestra dell'Admin di ripristinare
il ruolo del presidente uscente dopo il passaggio.

Un'interruzione lascia il piano persistente. Il server lo riprende all'avvio,
ogni 15 secondi e prima di consentire nuovamente l'accesso a un account bloccato.
Dopo l'avvio della fase di applicazione completa lo stesso piano; non promette
un rollback dei ruoli. Una indisponibilità persistente del database mantiene gli
account bloccati e impedisce di utilizzare ruoli intermedi. I comandi precedenti
non possono riapplicarsi su un passaggio successivo grazie alle condizioni sui
marcatori e al valore persistente `lastPresidentChangeId`.

La procedura non riconfigura MongoDB e non richiede un riavvio del database.
I piani contengono solo identificativi e impostazioni del cambio, non pazienti,
password o chiavi dei backup. Le prove non vanno eseguite su account reali.

## Pubblicazione e manutenzione

Pubblicare insieme client, server e moduli condivisi. La sola pubblicazione non
avvia nuovi cambi di ruolo o migrazioni degli archivi.
Può riprendere soltanto passaggi già confermati e rimasti pendenti. Completare
tali operazioni prima di tornare a una versione priva del recupero standalone.

Dopo il primo passaggio, una versione precedente che identifica sempre il CAS
con l'ID dell'account Presidente non è compatibile con il nuovo presidente.
Prima di un eventuale ripristino di tale versione occorre pianificare il ritorno
al presidente originario tramite la procedura compatibile, preservando gli
account necessari. Non sostituire manualmente gli identificativi dei backup.

## Verifiche

I test `presidentHandover.cjs` e `presidentHandoverDialog.cjs` fanno parte
dell'audit `node tests/runPatientBackupAudit.cjs`: coprono autorizzazioni,
candidati, conferma e annullamento, errori intermedi, ripetizioni, concorrenza,
continuità organizzativa, notifiche e passaggi successivi. L'audit comprende
anche compilazione client/server e regressioni dei backup.

`presidentHandoverMongo.cjs` verifica separatamente commit, rollback e richieste
concorrenti su un replica set MongoDB temporaneo e isolato. Si attiva soltanto
con le variabili dedicate `HLC_HANDOVER_TEST_URI`, `HLC_HANDOVER_TEST_DIR` e
`HLC_TEST_MONGODB_DRIVER`; controlla che l'istanza appartenga alla directory di
test prima di scrivere. Non usare il database del progetto per questa prova.

La stessa suite verifica su standalone isolato il cambio completo e il recupero
dopo una modifica di ruolo, con le variabili
`HLC_HANDOVER_TEST_STANDALONE_URI` e `HLC_HANDOVER_TEST_STANDALONE_DIR`.
`presidentHandoverStandalone.cjs` copre anche interruzioni prima e dopo ciascuna
scrittura, concorrenza, ripetizioni e preservazione delle credenziali.

Per il dettaglio delle prove aggiuntive, dei limiti e della riproduzione vedere
[verifica-cambio-presidente.md](verifica-cambio-presidente.md).

# Associazione facoltativa dei medici ai membri CAS

Al salvataggio di un membro CAS con strutture assegnate, il gestionale propone una conferma:

- **Sì, associa i medici**: salva il membro e aggiunge il suo identificativo ai medici dei reparti selezionati.
- **No, salva solo i reparti**: salva il membro senza modificare le assegnazioni dei medici.

Se una struttura non ha reparti specifici selezionati, viene considerata tutta la struttura, coerentemente con l'anagrafica CAS. La conferma lo specifica. La domanda viene riproposta anche nei salvataggi successivi, così è possibile richiedere nuovamente l'associazione.

L'operazione conserva gli altri membri CAS già associati ai medici. Ripeterla non duplica i collegamenti. Rimuovere un reparto dal membro non elimina collegamenti esistenti: questa funzione aggiunge soltanto associazioni.

Non viene attivata alcuna sincronizzazione successiva. I medici creati o importati in seguito non vengono assegnati automaticamente.

## Implementazione e verifiche

Il metodo `hlc.assignDoctorsFromCasDepartments` legge le assegnazioni salvate del membro, verifica strutture e identificativi dei reparti nell'organizzazione del gestore e applica `$addToSet` al solo campo `casIds` dei medici corrispondenti. Sono autorizzati il Presidente e i gestori CAS/SM con permesso di modifica della pagina CAS, secondo gli stessi vincoli dell'editor. Non utilizza dati dei pazienti.

`hlc.syncUsers` restituisce la corrispondenza tra identificativo temporaneo e identificativo reale degli account appena creati, per consentire l'operazione anche in fase di inserimento. In caso di errore nell'associazione dopo il salvataggio, l'interfaccia comunica che l'utente è già salvato e consente di riprovare dalla stessa scheda.

La suite `node tests/casDoctorAssignments.cjs` verifica conferma Sì/No, nuovo account, errori e retry, doppio invio, autorizzazioni, separazione delle organizzazioni e delle strutture, intera struttura, compatibilità dei campi precedenti, conservazione delle associazioni e assenza di sincronizzazione automatica. È inclusa nell'audit `node tests/runPatientBackupAudit.cjs`, con compilazione di client e server in ambiente isolato.

La modifica non richiede migrazioni né esegue aggiornamenti dei medici all'avvio o alla pubblicazione.

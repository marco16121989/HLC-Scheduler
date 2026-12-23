# Associazione reparto per Hlc-30

La scheda medico contiene un box aggiuntivo, visibile al Presidente e agli utenti CAS con `isSecretary: true`. Le selezioni multiple usano esattamente le categorie di `SPECIALIZATION_COLUMNS`, condivise con il report annuale, e si salvano insieme alla scheda nel campo `hlc30Specializations`.

I reparti ospedalieri restano gestiti separatamente. Nel report annuale ogni medico viene contato una volta per ciascuna categoria Hlc-30 selezionata, all'interno del proprio CAS. Nessuna associazione, nemmeno “Altro” o “Anestesiologia”, viene dedotta dai reparti ospedalieri o dal ruolo professionale. I medici esistenti senza associazioni esplicite non sono conteggiati finché un Presidente o Segretario non le seleziona. Non viene eseguita una migrazione automatica dei dati.

I rapporti già contrassegnati come inviati conservano i totali salvati. Le bozze e le relative esportazioni usano i nuovi conteggi.

Entrambi gli endpoint di scrittura medici validano le categorie per gli utenti autorizzati. Per gli altri utenti il campo viene escluso dagli aggiornamenti `$set`, così le normali modifiche all'anagrafica non possono alterarlo, anche in presenza di aggiornamenti concorrenti. Gli identificativi di medici di altri CAS vengono rifiutati.

Verifiche: `node tests/doctorAssignments.cjs` copre visibilità, selezione, salvataggio, riapertura, svuotamento, permessi e i due endpoint. `tests/annualReport.test.js` copre i conteggi e i rapporti inviati. Entrambe le prove sono incluse in `node tests/runPatientBackupAudit.cjs`, insieme alla compilazione client/server.

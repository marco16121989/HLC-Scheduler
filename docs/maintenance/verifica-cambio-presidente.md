# Verifica approfondita del cambio presidente

Le prove utilizzano soltanto account fittizi e database temporanei su loopback.
Non è stato eseguito alcun cambio di presidente su account reali. Il runtime
Meteor di prova è una copia separata: il normale avvio del gestionale viene
sostituito da una fixture che rifiuta connessioni a database diversi da quelli
di test. Il progetto aperto su localhost resta collegato al suo database abituale
e non viene usato come ambiente di prova.

## Risultati

| Verifica | Risultato |
| --- | --- |
| Audit generale `runPatientBackupAudit.cjs` | 392 test superati, comprese compilazione client/server e regressioni dei backup |
| Concorrenza standalone | 80 sequenze riproducibili con richieste duplicate, candidati concorrenti e recuperi simultanei |
| Interruzioni su MongoDB effettivo | 30 punti: prima e dopo ciascuna scrittura della procedura |
| Arresto effettivo del processo | Un processo separato termina immediatamente dopo la promozione del successore; un nuovo processo recupera il piano |
| Login Meteor/DDP su standalone | Autorizzazioni, vecchie sessioni revocate, nuovi accessi e credenziali invarianti verificati |
| Login Meteor/DDP su replica set | Stessi controlli verificati sul percorso con transazione |
| Successore senza accessi precedenti | La password temporanea 1234 deve essere sostituita prima di accedere ai dati |
| Continuità dei dati | Nei test di recupero restano identici pazienti fittizi, backup, medici, ospedali e report |

Le 80 sequenze e i punti di interruzione sono casi interni alle rispettive suite:
non vanno sommati ai 392 test per produrre un totale artificiale.

## Problemi individuati e corretti

Una vecchia schermata dell'Admin poteva inviare nuovamente il ruolo Presidente
per l'account appena tornato CAS. La sincronizzazione generica ora rifiuta la
promozione di account esistenti: il passaggio avviene dalla procedura dedicata.
Una regressione verifica il rifiuto prima di qualsiasi modifica dell'account.

In una prova DDP reale, il token della sessione già aperta del candidato era
revocato nel database ma l'observer di Accounts non aveva ancora chiuso la
connessione. La sessione poteva quindi ottenere i nuovi privilegi prima di un
nuovo login. Il controllo account verifica ora il token effettivo per tutti
gli account che hanno partecipato al passaggio, anche nel percorso con
transazione, e chiude le connessioni revocate. Il medesimo test DDP, prima
fallito, passa su entrambe le configurazioni.

## Casi coperti

- Annullamento del modal, selezione limitata ai CAS attivi della stessa squadra,
  doppio clic e conservazione della selezione quando un salvataggio fallisce.
- Esclusione di utenti non autenticati, Admin, GVP, servitori, altri CAS,
  account disabilitati e modalità assistenza dalla procedura di cambio.
- Candidato trasferito ad altra squadra durante la preparazione, interruzione
  dopo ogni scrittura, risposta persa, più processi di recupero e worker in ritardo.
- Blocco degli account durante le fasi intermedie; mancato accesso se il
  database resta indisponibile; recupero indipendente di CAS diversi.
- Passaggi successivi e ripetizione di vecchi comandi senza ripristino dei ruoli
  precedenti, anche dopo la rimozione dell'account del primo presidente.
- Conservazione di ID, password, assegnazioni personali, identità del CAS,
  configurazione GVP, archivi e riferimenti per report e notifiche.
- Vecchie sessioni prive dei nuovi diritti, nuovi accessi con i ruoli corretti
  e cambio obbligatorio della password temporanea al primo accesso.

## Riproduzione

L'audit generale è eseguibile senza avviare Meteor con:

```text
node tests/runPatientBackupAudit.cjs
```

La verifica nativa `tests/presidentHandoverResilienceMongo.cjs` richiede un
MongoDB standalone temporaneo sulla porta 63020 e le variabili
`HLC_HANDOVER_TEST_AUDIT_URI`, `HLC_HANDOVER_TEST_AUDIT_DIR` e
`HLC_TEST_MONGODB_DRIVER`. Prima di scrivere controlla che la directory effettiva
del processo MongoDB sia quella temporanea autorizzata. Ogni database usato ha
un nome univoco `hlc_handover_audit_*`; la pulizia è limitata a quei nomi.

`tests/presidentHandoverMeteorFixture.cjs` va caricata esclusivamente al posto
di `app/app.js` in una copia del runtime Meteor, non nel gestionale in esecuzione.
Richiede `HLC_HANDOVER_AUDIT_STAGE` in una directory temporanea con prefisso
`hlc-handover-audit-`, MongoDB sulle porte 63020/63021, un database univoco con
prefisso `hlc_handover_meteor_` e il server HTTP su loopback alla porta 4145.
Per il replica set impostare `HLC_HANDOVER_TEST_REPLICA=1`; il set di test si
chiama `hlc_handover_audit`. I controlli della fixture rifiutano altre destinazioni.
Il risultato viene scritto in `_meteor-report.json` nella directory temporanea.

## Limiti e manutenzione

Queste prove non equivalgono a una prova su account o dati di produzione e non
costituiscono una garanzia contro ogni possibile guasto infrastrutturale.
Un'indisponibilità persistente del database mantiene il passaggio bloccato;
quando il database torna disponibile il recupero riprende il piano confermato.
Non cancellare manualmente piani o marcatori per forzare l'accesso.

Pubblicare insieme tutte le modifiche server relative al passaggio e al controllo
account. Prima di tornare a una versione precedente, completare i piani pendenti.
Ripetere le prove di login reale quando cambia la versione di Meteor/Accounts.

# Ruolo Servitore di ministero

Il ruolo interno `SM` è collegato al Presidente tramite `presidentId` ed è dedicato alle attività amministrative.

## Utilizzo

1. Il Presidente apre **Servitori di ministero** e crea l'utente con nome utente, dati di contatto e password iniziale.
2. Il nuovo account nasce sempre senza permessi, anche quando ai servitori già presenti sono stati attribuiti permessi di gruppo.
3. In **Permessi**, il Presidente seleziona il singolo utente oppure **Tutti i servitori di ministero** e abilita Visualizza e/o Modifica.
4. L'utente vede soltanto le sezioni amministrative abilitate. Senza abilitazioni compare una schermata informativa; restano disponibili account e uscita.

Le sezioni abilitabili sono Eventi, File utili, CAS, GVP, Servitori di ministero, Ospedali, Reparti, Medici, Importazione medici, Presentazioni, Ospitalità e Permessi. Gli utenti che ricevono esplicitamente la modifica della gestione squadra possono gestire soltanto i ruoli e l'organizzazione autorizzati. La qualifica di Segretario e le deleghe protette non possono essere attribuite da un SM.

Pazienti, backup, condivisione clinica, follow-up, report pazienti e report annuale sono esclusi. Le associazioni Hlc-30 dei medici restano riservate a Presidente e Segretario.

## Controlli

- Permessi iniziali vuoti applicati sul server durante creazione/conversione a SM; le normali modifiche anagrafiche conservano i permessi esistenti.
- Metodi remoti consentiti solo attraverso una lista esplicita, con distinzione fra lettura e modifica.
- Pubblicazioni dedicate ai soli dati amministrativi della propria organizzazione, senza collezioni pazienti o materiale del backup.
- Revoca, disattivazione e cambio organizzazione/ruolo interrompono le sottoscrizioni già aperte.
- Anche i token temporanei di download dei file utili rispettano la revoca e il cambio organizzazione.
- La nuova area non avvia il caricamento del backup pazienti.

## Verifica

Test isolati, senza avviare Meteor né collegarsi al database di produzione:

- `node tests/runPatientBackupAudit.cjs`: suite completa di regressione.
- `node tests/ministryServants.cjs`: autorizzazioni, pubblicazioni, revoca, interfaccia e download dei file.
- `node tests/userCreation.cjs` e `node tests/casProfileFields.cjs`: creazione e modifica dell'anagrafica.
- Compilazione client e server ES2015 e compilazione client di produzione Rspack.
- Prova nel browser con utenti sintetici: accesso SM senza permessi, menu dopo le abilitazioni, sezioni amministrative e selezione del gruppo in Permessi.

Nessuna migrazione automatica degli utenti esistenti e nessuna modifica al database richiesta. Le modifiche del codice sono locali e non costituiscono una pubblicazione su Galaxy.

Esito della verifica: 257 test superati, nessun errore di compilazione client/server o di produzione. La build di produzione segnala due avvisi di dimensione degli asset.

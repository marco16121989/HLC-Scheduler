# Bozze dell'importazione Excel dei medici

L'importazione conserva automaticamente una bozza nel browser tramite IndexedDB, distinta per account e CAS. La bozza comprende nome del file, cartella Excel, foglio selezionato, righe e associazioni corrette, righe eliminate e correzione ancora aperta nella finestra di modifica. Anche i fogli non ancora visitati restano disponibili senza ricaricare il file.

Alla riapertura compare la bozza recuperata. I problemi delle righe vengono ricalcolati confrontandoli con ospedali, reparti e medici attuali del gestionale. Il recupero non esegue importazioni automatiche: validazione e conferma finale rimangono obbligatorie.

Lo stato di salvataggio diventa confermato solo al completamento della transazione locale. Errori di accesso, spazio esaurito, memoria bloccata o bozze illeggibili generano un avviso visibile. L'importazione può continuare in memoria, ma l'avviso specifica che il lavoro non è protetto da un ricaricamento. Due schede non possono sovrascriversi silenziosamente: la revisione salvata viene verificata in una transazione prima di ogni aggiornamento.

Le righe importate con successo vengono rimosse dalla bozza. In un file con più fogli, gli altri fogli e le correzioni restano disponibili. Quando tutti sono completati la bozza viene azzerata, conservando una revisione per impedire che una vecchia scheda la ripristini. L'utente può anche eliminare la bozza dopo la conferma nel modal.

La copia resta sullo stesso browser e sito. Non è condivisa fra dispositivi o fra localhost e produzione; cancellare i dati del sito può eliminarla. Il codice non interviene sul meccanismo di aggiornamento dell'applicazione e non introduce salvataggi nel database del server.

Verifiche eseguite in ambiente isolato:

- Suite completa: 308 test superati, inclusi 44 test dell'importazione e 7 del salvataggio/recupero.
- Compilazione client/server e client di produzione senza errori; due avvisi di dimensione degli asset nella build di produzione.
- Browser con IndexedDB reale e dati sintetici: caricamento, correzioni, cambio foglio, ricaricamento, recupero della finestra di correzione, importazione simulata e rimozione della bozza, gestione della memoria locale negata.
- Nessun avvio di Meteor, accesso al database di produzione o pubblicazione su Galaxy.

L’anteprima offre Ordine del file Excel (predefinito) e Alfabetico per cognome e nome, con confronto italiano e numero di riga come spareggio. La scelta resta nella bozza. L’ordinamento cambia soltanto la visualizzazione: correzioni, eliminazioni, segnalazioni e accorpamento finale continuano a usare le righe originali. Le bozze precedenti vengono mostrate in ordine Excel senza spostare i dati salvati.

Verifica dopo l’aggiunta del selettore di ordinamento: 311 test superati, inclusi i controlli sulle modifiche ed eliminazioni nelle viste ordinate, sul recupero della preferenza e sulla compatibilità con bozze precedenti.

L’importazione consente email e telefoni condivisi da più medici o già usati nell’anagrafica, senza vincoli di unicità sui recapiti. Le righe dello stesso medico continuano a essere accorpate con tutti i reparti. Restano i controlli sui recapiti discordanti dello stesso nominativo, sui medici già presenti, sui reparti e sui permessi. La modifica è applicata sia alla preparazione dell’importazione sia al metodo server.

Le schede dei medici importati con email condivisa possono essere modificate mantenendo il recapito già salvato. Verifiche: suite completa da 322 test superata, più 2 controlli aggiuntivi sulla modifica della scheda e compilazione client/server dopo l’adeguamento. I casi T18 e T20 della guida Excel sono aggiornati come ammessi.

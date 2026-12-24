export const doctorImportDraftKey = (userId, presidentId) =>
  userId && presidentId ? JSON.stringify([userId, presidentId]) : null;

export function validateDoctorImportDraft(draft) {
  if (draft === null) return;
  const validRows = rows => Array.isArray(rows) && rows.every(row => row &&
    Number.isInteger(row.rowNumber) && Array.isArray(row.sourceCells) &&
    row.sourceCells.every(cell => typeof cell === 'string') && Array.isArray(row.sourceColumns) &&
    row.sourceColumns.every(column => Number.isInteger(column.index) && typeof column.label === 'string') &&
    ['firstName','lastName','hospitalName','departmentName','professionalRole','phone','email','notes'].every(field => typeof row[field] === 'string'));
  if (!draft || draft.version !== 1 || typeof draft.fileName !== 'string' ||
    !Array.isArray(draft.workbook?.SheetNames) || !draft.workbook.SheetNames.length ||
    !draft.workbook.SheetNames.every(name => typeof name === 'string' && draft.workbook.Sheets?.[name]) ||
    !draft.workbook.SheetNames.includes(draft.sheetName) || !validRows(draft.rows) ||
    !draft.sheetRows || !Object.values(draft.sheetRows).every(validRows) ||
    (draft.sheetErrors && !Object.values(draft.sheetErrors).every(error => typeof error === 'string')) ||
    (draft.editing && (!Number.isInteger(draft.editing.index) || !draft.rows[draft.editing.index] ||
      !['hospitalId','departmentId','professionalRole'].includes(draft.editing.field) || typeof draft.editing.value !== 'string' || typeof draft.editing.label !== 'string'))) {
    throw new Error('La bozza salvata non è leggibile. Nessun dato è stato importato.');
  }
}

export function createDoctorImportDraftStore({ getIndexedDB = () => globalThis.indexedDB, timeoutMs = 8000 } = {}) {
  let connection;
  const unavailable = () => new Error('Il browser non consente il salvataggio della bozza su questo dispositivo.');
  function open() {
    if (connection) return connection;
    const attempt = new Promise((resolve, reject) => {
      let request, abandoned = false;
      const timer = setTimeout(() => { abandoned = true; reject(unavailable()); }, timeoutMs);
      const fail = error => { abandoned = true; clearTimeout(timer); reject(error || unavailable()); };
      try {
        const indexedDB = getIndexedDB();
        if (!indexedDB) throw unavailable();
        request = indexedDB.open('hlc-doctor-import-drafts', 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('drafts')) request.result.createObjectStore('drafts');
        };
        request.onerror = () => fail(request.error);
        request.onblocked = () => fail(new Error('Chiudi le altre schede del gestionale e riprova ad aprire la bozza.'));
        request.onsuccess = () => {
          clearTimeout(timer);
          const database = request.result;
          if (abandoned) { database.close(); return; }
          database.onversionchange = () => { database.close(); connection = null; };
          resolve(database);
        };
      } catch (error) { fail(error); }
    });
    connection = attempt;
    attempt.catch(() => { if (connection === attempt) connection = null; });
    return attempt;
  }

  async function transaction(key, change) {
    if (!key) throw unavailable();
    const database = await open();
    return new Promise((resolve, reject) => {
      let tx, result, failure;
      const timer = setTimeout(() => { failure = unavailable(); try { tx?.abort(); } catch {} reject(failure); }, timeoutMs);
      const fail = error => { clearTimeout(timer); reject(failure || error || unavailable()); };
      try {
        tx = database.transaction('drafts', change ? 'readwrite' : 'readonly');
        const store = tx.objectStore('drafts'), request = store.get(key);
        request.onsuccess = () => {
          try {
            const previous = request.result || { revision: 0, draft: null, updatedAt: null };
            result = change ? change(previous) : previous;
            if (change) store.put(result, key);
          } catch (error) { failure = error; tx.abort(); }
        };
        tx.oncomplete = () => { clearTimeout(timer); resolve(result); };
        tx.onerror = tx.onabort = () => fail(tx.error);
      } catch (error) { fail(error); }
    });
  }

  return {
    async read(key) {
      const record = await transaction(key);
      validateDoctorImportDraft(record.draft);
      return record;
    },
    async write(key, draft, revision) {
      validateDoctorImportDraft(draft);
      return transaction(key, previous => {
        if (previous.revision !== revision) throw new Error('La bozza è stata modificata in un’altra scheda. Le modifiche aperte qui non hanno sovrascritto la copia salvata.');
        // Anche la rimozione conserva la revisione, impedendo a una vecchia scheda di ripristinare righe già importate.
        return { revision: revision + 1, updatedAt: new Date().toISOString(), draft };
      });
    },
  };
}

export const doctorImportDraftStore = createDoctorImportDraftStore();

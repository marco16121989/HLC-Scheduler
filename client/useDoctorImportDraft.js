import { useEffect, useRef, useState } from 'react';
import { doctorImportDraftKey, doctorImportDraftStore } from './doctorImportDraftStore.js';

const pendingStores = new WeakMap();

export function useDoctorImportDraft(userId, presidentId, store = doctorImportDraftStore) {
  const key = doctorImportDraftKey(userId, presidentId);
  const sessionRef = useRef(null);
  const [state, setState] = useState({ key: null, ready: false, draft: null, change: 0 });
  useEffect(() => {
    const session = { key, active: true, revision: 0, readable: false, queue: Promise.resolve() };
    sessionRef.current = session;
    setState({ key, ready: false, draft: null, change: 0 });
    const pending = pendingStores.get(store)?.get(key) || Promise.resolve();
    pending.then(() => store.read(key)).then(record => {
      session.readable = true;
      session.revision = record.revision;
      if (session.active) setState({ key, ready: true, draft: record.draft, change: 0, status: 'saved', savedAt: record.updatedAt, restored: Boolean(record.draft) });
    }).catch(error => {
      if (session.active) setState({ key, ready: true, draft: null, change: 0, status: 'error', error: error.message });
    });
    return () => { session.active = false; };
  }, [key, store]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!state.ready || state.key !== key || !state.change || session?.key !== key || !session.readable) return;
    const { draft, change } = state;
    // Ordine stabile anche con modifiche rapide, uscita dalla pagina o risposte lente dello storage.
    session.queue = session.queue.then(async () => {
      const record = await store.write(key, draft, session.revision);
      session.revision = record.revision;
      if (session.active) setState(current => current.change === change
        ? { ...current, status: 'saved', savedAt: record.updatedAt, error: '' } : current);
    }).catch(error => {
      if (session.active) setState(current => ({ ...current, status: 'error', error: error.message }));
    });
    if (!pendingStores.has(store)) pendingStores.set(store, new Map());
    const queue = pendingStores.get(store), writing = session.queue;
    queue.set(key, writing);
    writing.then(() => { if (queue.get(key) === writing) queue.delete(key); });
  }, [key, state.ready, state.key, state.change, state.draft, store]);

  const changeDraft = update => setState(current => {
    if (current.key !== key || !current.ready) return current;
    const draft = typeof update === 'function' ? update(current.draft) : update;
    return { ...current, draft, change: current.change + 1, status: sessionRef.current?.readable ? 'saving' : 'error' };
  });
  const ready = state.key === key && state.ready;
  return { ...state, ready, draft: ready ? state.draft : null, changeDraft };
}

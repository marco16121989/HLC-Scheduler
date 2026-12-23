// Nessun ripiego in memoria per sessioni o credenziali: il server resta l'autorità.
export const browserSession = {
  getItem(key) {
    try { return globalThis.sessionStorage?.getItem(key) ?? null; }
    catch { return null; }
  },
  setItem(key, value) {
    try {
      if (!globalThis.sessionStorage) return false;
      globalThis.sessionStorage.setItem(key, value);
      return true;
    } catch { return false; }
  },
  removeItem(key) {
    try { globalThis.sessionStorage?.removeItem(key); }
    catch { /* Il blocco dello storage non deve fermare il rendering. */ }
  },
  available() {
    const key = 'hlc-session-storage-check';
    if (!this.setItem(key, '1')) return false;
    this.removeItem(key);
    return true;
  },
};

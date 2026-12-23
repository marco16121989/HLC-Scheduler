// Preferences may be unavailable when the browser restricts storage. Authentication
// and the encrypted patient archive deliberately do not use this fallback.
export const browserPreferences = {
  getItem(key) {
    try { return globalThis.localStorage?.getItem(key) ?? null; }
    catch { return null; }
  },
  setItem(key,value) {
    try { globalThis.localStorage?.setItem(key,value); }
    catch { /* Keep the preference in React state for this session. */ }
  },
  removeItem(key) {
    try { globalThis.localStorage?.removeItem(key); }
    catch { /* An inaccessible saved preference must not prevent login. */ }
  },
};

export const matchesMedia = query => {
  try { return Boolean(globalThis.matchMedia?.(query)?.matches); }
  catch { return false; }
};

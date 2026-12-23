export async function loadWorkspace(importer = () => import('./templates/Workspace.js'), timeoutMs = 30000) {
  if (['TextEncoder', 'TextDecoder', 'structuredClone'].some(name => typeof globalThis[name] !== 'function')) {
    const error = new Error('Aggiorna il browser per utilizzare il gestionale.');
    error.name = 'BrowserCompatibilityError';
    throw error;
  }
  let timer;
  const expired = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Caricamento del gestionale non completato.');
      error.name = 'WorkspaceLoadError';
      reject(error);
    }, timeoutMs);
  });
  const load = async () => {
    try { return await importer(); }
    catch (error) {
      // Un solo nuovo tentativo per un file non scaricato, senza ricaricare la pagina.
      if (!/ChunkLoadError|CSS_CHUNK_LOAD_FAILED|Loading (?:CSS )?chunk|dynamically imported module|Importing a module script failed/i.test(`${error?.name} ${error?.message}`)) throw error;
      return importer();
    }
  };
  try { return await Promise.race([load(), expired]); }
  finally { clearTimeout(timer); }
}

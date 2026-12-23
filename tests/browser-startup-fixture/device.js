export async function readDevice() {
  if (!globalThis.indexedDB) throw Error('Memoria locale non disponibile.');
  return null;
}
export async function saveDevice() { throw Error('Scrittura backup disabilitata nella fixture.'); }
export function downloadFile() { throw Error('Download disabilitato nella fixture.'); }

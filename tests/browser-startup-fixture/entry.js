import '../../client/main.js';

const fixture = window.__startupFixture;
const started = performance.now();
let stableSince = 0;
let deviceVerified = false;
if (fixture.case === 'device-roundtrip') {
  (async () => {
    const {createCode,keyFromCode,encrypt,decrypt} = await import('../../imports/patient-backup/crypto.js');
    const key = await keyFromCode(createCode()), box = await encrypt(key,{value:'fixture-only'},'startup-fixture');
    const name = 'hlc-startup-fixture-' + Date.now();
    let database;
    try {
      database = await new Promise((resolve,reject) => {
        const request = indexedDB.open(name,1);
        request.onupgradeneeded = () => request.result.createObjectStore('test');
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      await new Promise((resolve,reject) => {
        const transaction = database.transaction('test','readwrite');
        transaction.objectStore('test').put({key,box},'test');
        transaction.oncomplete = resolve; transaction.onerror = transaction.onabort = () => reject(transaction.error);
      });
      const restored = await new Promise((resolve,reject) => {
        const request = database.transaction('test').objectStore('test').get('test');
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      const opened = await decrypt(restored.key,restored.box,'startup-fixture');
      deviceVerified = opened.value === 'fixture-only' && restored.key.extractable === false;
    } finally { database?.close(); indexedDB.deleteDatabase(name); }
  })().catch(error => fixture.errors.push(error.name || 'Error'));
}
function outcome() {
  if (fixture.case === 'device-roundtrip') return deviceVerified && !!document.querySelector('.login-form');
  if (fixture.case === 'offline') return !!document.querySelector('.login-form button[type="submit"]:disabled') && document.body.innerText.includes('Connessione al server in corso');
  if (fixture.case === 'initial-password') return !!document.querySelector('.initial-password-screen');
  if (!fixture.role) return !!document.querySelector('.login-form');
  if (fixture.case === 'old-browser') return document.body.innerText.includes('HLC-AVVIO-04');
  if (fixture.case === 'chunk-failure') return document.body.innerText.includes('HLC-AVVIO-03');
  if (fixture.role === 'SM') return !!document.querySelector('.app-wrapper') && !document.querySelector('.patient-backup-dialog') && document.body.innerText.includes('Servitore di ministero');
  if (fixture.role !== 'Admin') return !!document.querySelector('.patient-backup-dialog');
  return !!document.querySelector('.app-wrapper');
}
const timer = setInterval(() => {
  const ready = outcome();
  if (ready && !stableSince) stableSince = performance.now();
  if (!ready) stableSince = 0;
  if (performance.now() - started > 12000 || (stableSince && performance.now() - stableSince > 500)) {
    clearInterval(timer);
    const expectedError = fixture.case === 'chunk-failure' ? 'ChunkLoadError' : fixture.case === 'old-browser' && fixture.role ? 'BrowserCompatibilityError' : null;
    const unexpected = fixture.errors.filter(name => name !== expectedError);
    const passed = ready && unexpected.length === 0;
    const panel = document.getElementById('fixture-result');
    panel.textContent = `${passed ? 'PASS' : 'FAIL'} · ${fixture.case} · ${fixture.role || 'login'} · ${innerWidth}×${innerHeight} · errori non gestiti: ${unexpected.length} · errori previsti gestiti: ${fixture.errors.length - unexpected.length}`;
    panel.dataset.result = passed ? 'pass' : 'fail';
  }
}, 100);

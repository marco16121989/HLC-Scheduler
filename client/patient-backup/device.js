let database;
function open() {
  if(!globalThis.indexedDB) return Promise.reject(new Error('Il browser non consente il salvataggio della copia locale.'));
  if(database)return database;
  const attempt=new Promise((resolve,reject)=>{
    let abandoned=false;
    const request=indexedDB.open('hlc-patient-backups',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('vaults');
    request.onsuccess=()=>{
      if(abandoned){request.result.close();return;}
      request.result.onversionchange=()=>{request.result.close();if(database===attempt)database=null;};resolve(request.result);
    };
    request.onerror=()=>{abandoned=true;reject(request.error);};
    request.onblocked=()=>{abandoned=true;reject(new Error('Chiudi le altre finestre del gestionale e riprova ad aprire il backup locale.'));};
  });
  database=attempt;attempt.catch(()=>{if(database===attempt)database=null;});
  return attempt;
}
export async function readDevice(id) {
  const db=await open();return new Promise((resolve,reject)=>{
    const request=db.transaction('vaults').objectStore('vaults').get(id);
    request.onsuccess=()=>resolve(request.result || null);request.onerror=()=>reject(request.error);
  });
}
export async function saveDevice(id,value) {
  const db=await open();return new Promise((resolve,reject)=>{
    const transaction=db.transaction('vaults','readwrite');transaction.objectStore('vaults').put(value,id);
    transaction.oncomplete=resolve;transaction.onabort=transaction.onerror=()=>reject(transaction.error || new Error('Copia locale non salvata.'));
  });
}
export function downloadFile(name,value,type='application/json') {
  const url=URL.createObjectURL(new Blob([typeof value==='string'?value:JSON.stringify(value)],{type}));
  const link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

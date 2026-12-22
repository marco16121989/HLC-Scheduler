const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path');
function load(indexedDB) {
  const source=fs.readFileSync(path.join(__dirname,'../client/patient-backup/device.js'),'utf8').replace(/\bexport /g,'');
  const context=vm.createContext({indexedDB,queueMicrotask});
  vm.runInContext(source+'\nglobalThis.api={readDevice,saveDevice};',context);return context.api;
}
test('browser storage can be retried after a synchronous IndexedDB permission error',async()=>{
  let calls=0;
  const api=load({open:()=>{
    if(++calls===1)throw new Error('Accesso locale negato');
    const request={result:{transaction:()=>({objectStore:()=>({get:()=>{const read={result:{fixture:true}};queueMicrotask(()=>read.onsuccess());return read;}})}),close(){}}};
    queueMicrotask(()=>request.onsuccess());return request;
  }});
  await assert.rejects(api.readDevice('fixture'),/negato/);
  assert.equal((await api.readDevice('fixture')).fixture,true);assert.equal(calls,2);
});
test('an IndexedDB opening abandoned while blocked closes a connection that arrives later',async()=>{
  let closed=0;
  const api=load({open:()=>{
    const request={result:{close:()=>closed++}};
    queueMicrotask(()=>{request.onblocked();queueMicrotask(()=>request.onsuccess());});return request;
  }});
  await assert.rejects(api.readDevice('fixture'),/Chiudi le altre finestre/);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,1);
});

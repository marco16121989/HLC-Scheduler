const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),swc=require('@swc/core');
function load(file,customRequire=require) {
  const mod={exports:{}};
  const {code}=swc.transformSync(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),{swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript'}}});
  new Function('require','module','exports',code)(customRequire,mod,mod.exports);return mod.exports;
}
const storage=load('client/doctorImportDraftStore.js');
let activeReact;
const bridge=Object.fromEntries(['useState','useRef','useEffect'].map(name=>[name,(...args)=>activeReact[name](...args)]));
const {useDoctorImportDraft}=load('client/useDoctorImportDraft.js',name=>name==='react'?bridge:storage);
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function memoryStore() {
  const records=new Map(),writes=[];
  return {records,writes,gate:null,failRead:false,failWrite:false,
    async read(key){if(this.failRead)throw Error('Storage bloccato');return structuredClone(records.get(key)||{revision:0,draft:null});},
    async write(key,draft,revision){if(this.gate)await this.gate.promise;if(this.failWrite)throw Error('Spazio esaurito');
      const current=records.get(key)||{revision:0};if(current.revision!==revision)throw Error('Altra scheda');
      const record={draft:structuredClone(draft),revision:revision+1,updatedAt:new Date().toISOString()};records.set(key,record);writes.push(record);return record;},
  };
}
function hookFixture(store,user='u',cas='p') {
  const slots=[],effects=[];let cursor=0,result,dirty=false;
  const react={
    useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],update=>{slots[i]=typeof update==='function'?update(slots[i]):update;dirty=true;}];},
    useRef(initial){const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];},
    useEffect(effect,deps){const i=cursor++,old=slots[i];if(!old||deps.some((value,j)=>!Object.is(value,old.deps[j]))){slots[i]={deps,cleanup:old?.cleanup};effects.push(()=>{old?.cleanup?.();slots[i].cleanup=effect();});}},
  };
  function render(){activeReact=react;cursor=0;dirty=false;result=useDoctorImportDraft(user,cas,store);effects.splice(0).forEach(effect=>effect());return result;}
  async function settle(){for(let i=0;i<30;i++){await Promise.resolve();if(dirty)render();}return result;}
  return {render,settle,get current(){return result;},setScope(nextUser,nextCas){user=nextUser;cas=nextCas;return render();},unmount(){slots.forEach(slot=>slot?.cleanup?.());}};
}

test('autosave restores work on reopening without writing over the initial load',async()=>{
  const store=memoryStore(),first=hookFixture(store);
  first.render();await first.settle();assert.equal(store.writes.length,0);
  first.current.changeDraft({fileName:'medici.xlsx',rows:['correzione']});first.render();await first.settle();
  assert.equal(first.current.status,'saved');assert.equal(store.writes.length,1);
  first.unmount();const next=hookFixture(store);next.render();await next.settle();
  assert.deepEqual(next.current.draft.rows,['correzione']);assert.equal(next.current.restored,true);assert.equal(store.writes.length,1);
});

test('rapid updates queue in order and immediate reopening waits for the last pending write',async()=>{
  const store=memoryStore(),first=hookFixture(store);first.render();await first.settle();store.gate=deferred();
  first.current.changeDraft({rows:['prima']});first.render();await Promise.resolve();
  first.current.changeDraft({rows:['ultima']});first.render();first.unmount();
  const next=hookFixture(store);next.render();await next.settle();assert.equal(next.current.ready,false);
  store.gate.resolve();await first.settle();await next.settle();
  assert.deepEqual(store.writes.map(write=>write.draft.rows),[['prima'],['ultima']]);assert.deepEqual(next.current.draft.rows,['ultima']);
});

test('users and CAS have separate drafts; delayed old writes never enter the new session',async()=>{
  const store=memoryStore(),first=hookFixture(store);first.render();await first.settle();store.gate=deferred();
  first.current.changeDraft({rows:['privata']});first.render();await Promise.resolve();
  assert.equal(first.setScope('other','p').draft,null);await first.settle();assert.equal(first.current.draft,null);
  store.gate.resolve();await first.settle();assert.equal(first.current.draft,null);
  first.setScope('u','other-cas');await first.settle();assert.equal(first.current.draft,null);
  first.setScope('u','p');await first.settle();assert.deepEqual(first.current.draft.rows,['privata']);
});

test('failed reads and writes never claim the draft is saved and keep current work in memory',async()=>{
  const unavailable=memoryStore();unavailable.failRead=true;const denied=hookFixture(unavailable);denied.render();await denied.settle();
  assert.equal(denied.current.ready,true);assert.equal(denied.current.status,'error');
  denied.current.changeDraft({rows:['work']});denied.render();await denied.settle();assert.equal(denied.current.status,'error');assert.equal(unavailable.writes.length,0);
  const store=memoryStore(),first=hookFixture(store);first.render();await first.settle();store.failWrite=true;
  first.current.changeDraft({rows:['non persa in memoria']});first.render();await first.settle();
  assert.equal(first.current.status,'error');assert.deepEqual(first.current.draft.rows,['non persa in memoria']);assert.equal(store.writes.length,0);
});

test('clearing after import persists an empty revision and an older tab cannot resurrect the preview',async()=>{
  const store=memoryStore(),first=hookFixture(store);first.render();await first.settle();
  first.current.changeDraft({rows:['medico']});first.render();await first.settle();
  const other=hookFixture(store);other.render();await other.settle();
  first.current.changeDraft(null);first.render();await first.settle();
  other.current.changeDraft({rows:['obsoleta']});other.render();await other.settle();assert.equal(other.current.status,'error');
  assert.equal(store.records.get(storage.doctorImportDraftKey('u','p')).draft,null);
  const next=hookFixture(store);next.render();await next.settle();assert.equal(next.current.draft,null);
});

test('unavailable, denied and blocked IndexedDB fail safely and late connections are closed',async()=>{
  for(const getIndexedDB of [()=>undefined,()=>{throw Error('SecurityError');}])await assert.rejects(storage.createDoctorImportDraftStore({getIndexedDB}).read('scope'));
  let request,closed=false;
  const store=storage.createDoctorImportDraftStore({getIndexedDB:()=>({open(){request={};queueMicrotask(()=>request.onblocked());return request;}})});
  await assert.rejects(store.read('scope'),/altre schede/);
  request.result={close(){closed=true;}};request.onsuccess();assert.equal(closed,true);
});

test('draft format validation rejects corrupt rows without deleting the stored record',()=>{
  assert.equal(storage.doctorImportDraftKey('', 'p'),null);
  assert.notEqual(storage.doctorImportDraftKey('u','p'),storage.doctorImportDraftKey('u','other'));
  storage.validateDoctorImportDraft(null);
  assert.throws(()=>storage.validateDoctorImportDraft({version:1,rows:[{}]}),/non è leggibile/);
});

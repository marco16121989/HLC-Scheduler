const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createCode,keyFromCode,encrypt,decrypt} = require('../imports/patient-backup/crypto.js');
const {createPatientBackupStore} = require('../server/patient-backup-store.js');

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hlc-patient-test-'));
  const store=createPatientBackupStore(root), code=createCode(),key=await keyFromCode(code);
  t.after(async()=>{await store.close();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'hlc-patient-test-'));await fs.rm(root,{recursive:true,force:true});});
  const box=await encrypt(key,{secret:'Rossi diagnosi riservata'},'test');
  await store.initialize('cas1',box,box);
  return {root,store,key,code,box};
}
test('AES-GCM: code, non-exportable key, wrong key, tampering and scope',async()=>{
  const code=createCode(),key=await keyFromCode(code),value={name:'Paziente riservato',date:'2026-12-17'};
  assert.equal(key.extractable,false);
  const box=await encrypt(key,value,'casA:record:1');
  assert.deepEqual(await decrypt(key,box,'casA:record:1'),value);
  await assert.rejects(decrypt(await keyFromCode(createCode()),box,'casA:record:1'));
  await assert.rejects(decrypt(key,box,'casB:record:1'));
  await assert.rejects(decrypt(key,{...box,data:(box.data[0]==='A'?'B':'A')+box.data.slice(1)},'casA:record:1'));
  await assert.rejects(keyFromCode('1234'));
});
test('encrypted relay: atomic conflict handling and GVP isolation/revocation',async t=>{
  const {store,root,code,box}=await fixture(t);
  await store.commit('cas1',{records:[{id:'p1',expectedVersion:0,box,views:{gvp1:box}}]},'author',new Set(['gvp1']));
  const before=await store.read('cas1');
  await assert.rejects(store.commit('cas1',{records:[{id:'p2',expectedVersion:0,box},{id:'p1',expectedVersion:0,box}]},'other',new Set()),{code:'backup-conflict'});
  assert.deepEqual(await store.read('cas1'),before);
  const own=store.snapshot(before,'GVP','gvp1');
  assert.equal(own.config,null);assert.equal(own.verifier,null);assert.equal(own.records.length,1);
  assert.deepEqual(store.snapshot(before,'GVP','gvp2').records,[]);
  await store.commit('cas1',{records:[{id:'p1',expectedVersion:1,box,views:{}}]},'author',new Set());
  assert.equal(store.snapshot(await store.read('cas1'),'GVP','gvp1',before.revision).records[0].revoked,true);
  assert.equal(await store.read('cas2'),null);
  await assert.rejects(store.read('../elsewhere'),{code:'invalid-cas'});
  assert.throws(()=>store.snapshot(before,'CAS','author',before.revision+1),{code:'backup-rollback'});
  const raw=await fs.readFile(path.join(root,Buffer.from('cas1').toString('hex'),'archive.json'),'utf8');
  assert.ok(!raw.includes('Rossi'));assert.ok(!raw.includes(code));
  assert.ok((await fs.readdir(path.join(root,Buffer.from('cas1').toString('hex'),'history'))).length>0);
  await store.initialize('CAS1',box,box);
  assert.equal(Object.keys((await store.read('CAS1')).records).length,0);
  assert.equal(Object.keys((await store.read('cas1')).records).length,1);
  await assert.rejects(store.read('__proto__'),{code:'invalid-cas'});
});
test('concurrent changes never silently overwrite; pending GVP commands cannot replay',async t=>{
  const {store,box}=await fixture(t);
  const update=()=>store.commit('cas1',{records:[{id:'p1',expectedVersion:0,box}]},'author',new Set());
  const results=await Promise.allSettled([update(),update()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await store.command('cas1','gvp1','cmd1',box);await store.command('cas1','gvp1','cmd1',box);
  assert.equal((await store.read('cas1')).commands.length,1);
  await store.commit('cas1',{records:[],acknowledge:['cmd1']},'author',new Set());
  await store.command('cas1','gvp1','cmd1',box);
  assert.equal((await store.read('cas1')).commands.length,0);
  await assert.rejects(store.markMigrated('cas1',['missing']),{code:'migration-incomplete'});
  await store.markMigrated('cas1',['p1']);assert.equal((await store.read('cas1')).migrated,true);
});
test('relay rejects plaintext payloads and an independent writer',async t=>{
  const {store,root,box}=await fixture(t),second=createPatientBackupStore(root);
  await assert.rejects(second.read('cas1'),{code:'storage-busy'});await second.close();
  await assert.rejects(store.commit('cas1',{records:[{id:'p1',expectedVersion:0,box:{...box,name:'Rossi'}}]},'author',new Set()),{code:'invalid-ciphertext'});
  await assert.rejects(store.commit('cas1',{records:[{id:'p1',expectedVersion:0,box,views:{foreign:box}}]},'author',new Set()),{code:'invalid-recipient'});
  assert.equal(Object.keys((await store.read('cas1')).records).length,0);
});

test('patient operations: stale forms, CAS scope, assignment, note authorship and follow up',async()=>{
  const {applyPatientOperation}=await import('../imports/patient-backup/operations.js');
  const actor={_id:'cas1',username:'Presidente',profile:{role:'Presidente'}};
  const member={_id:'gvp1',profile:{role:'GVP'}};
  const current={_id:'p1',id:'p1',presidentId:'cas1',status:'Ricoverato',__backupVersion:2,gvpIds:['gvp1'],casIds:[]};
  const patients=new Map([['p1',current]]),base={patients,actor,casId:'cas1',members:[actor,member]};
  const write=patient=>applyPatientOperation({...base,method:'applyPatientChanges',args:[{upserts:[patient],removedIds:[]}]});
  assert.throws(()=>write({...current,__backupVersion:1}),/aggiornato/);
  assert.throws(()=>write({...current,presidentId:'cas2'}),/altro CAS/);
  assert.throws(()=>write({...current,gvpIds:['foreign']}),/Assegnazione/);
  assert.equal(write({...current,firstName:'Nuovo'}).changes[0].firstName,'Nuovo');
  const note=applyPatientOperation({...base,actor:member,method:'addPatientNote',args:['p1','Nota GVP']});
  assert.equal(note.changes[0].gvpNotes[0].authorId,'gvp1');
  assert.throws(()=>applyPatientOperation({...base,actor:member,method:'addPatientCasNote',args:['p1','riservato']}),/autorizzata/);
  const foreign={...member,_id:'foreign'};
  assert.throws(()=>applyPatientOperation({...base,actor:foreign,method:'addPatientNote',args:['p1','test']}),/autorizzata/);
});

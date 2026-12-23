const test=require('node:test'),assert=require('node:assert/strict');
const {createServer,createClient}=require('./backupFlowHarness.cjs');
const {createCode}=require('../imports/patient-backup/crypto.js');
const password='Password primo accesso CAS 27!';
const add=(api,record)=>api.invoke('applyPatientChanges',[{upserts:[record],removedIds:[]}]);
async function firstAccess(t,patients=[]) {
  const server=await createServer(t,{patients}),client=await createClient(server,'pres1'),code=createCode();
  await client.begin();await client.api.initialize(code,password);await client.api.migrate();
  assert.equal(client.api.getState().phase,'ready',client.api.getState().message);
  return {server,client,code};
}

test('patient saving indicator starts immediately and stays active until every queued write is confirmed',async t=>{
  const {client:a}=await firstAccess(t);
  const firstPause=a.pauseResponse('Commit');
  const first=add(a.api,{id:'saving1',firstName:'Uno',presidentId:'pres1',status:'Ricoverato'});
  assert.equal(a.api.getState().saving,true);
  await firstPause.hit;assert.equal(a.api.getState().saving,true);
  const second=add(a.api,{id:'saving2',firstName:'Due',presidentId:'pres1',status:'Ricoverato'});
  const secondPause=a.pauseResponse('Commit');firstPause.release();
  await first;assert.equal(a.api.getState().saving,true);
  await secondPause.hit;assert.equal(a.api.getState().saving,true);
  secondPause.release();await second;
  assert.equal(a.api.getState().saving,false);
  assert.equal(a.patients.data.size,2);
});

test('patient saving indicator closes on error and ignores details and background synchronization',async t=>{
  const {client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',firstName:'Prova',presidentId:'pres1',status:'Ricoverato'});
  const details=a.api.invoke('getPatientDetails',['p1']);
  assert.equal(a.api.getState().saving,false);await details;
  const pause=a.pauseResponse('Load'),refresh=a.api.refresh();
  await pause.hit;assert.equal(a.api.getState().saving,false);pause.release();await refresh;
  a.failBefore('Commit');
  const saving=assert.rejects(add(a.api,{...a.patients.data.get('p1'),firstName:'Modifica'}),/Connessione/);
  assert.equal(a.api.getState().saving,true);await saving;
  assert.equal(a.api.getState().saving,false);
  assert.equal(a.api.getState().pending,true);
});

test('GVP saving indicator covers note delivery and closes when the note is visibly queued for CAS',async t=>{
  const {server,client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',presidentId:'pres1',status:'Ricoverato',gvpIds:['gvp1']});
  const g=await createClient(server,'gvp1');await g.begin();await g.api.unlock(password);
  const pause=g.pauseResponse('Command'),saving=g.api.invoke('addPatientNote',['p1','Nota fittizia']);
  assert.equal(g.api.getState().saving,true);await pause.hit;
  assert.equal(g.api.getState().saving,true);pause.release();await saving;
  assert.equal(g.api.getState().saving,false);
  assert.equal(g.patients.data.get('p1').gvpNotes[0].pendingSync,true);
});

test('integrated first access: completely new President, empty CAS, first patient, reload, CAS and GVP',async t=>{
  const {server,client:a,code}=await firstAccess(t);
  assert.equal(a.reports.data.size,0);assert.equal((await server.store().read('pres1')).migrated,true);
  await assert.rejects(server.call('pres1','MigrationRead'),{error:'already-migrated'});
  assert.ok(a.downloads.length>0);
  await add(a.api,{id:'first',firstName:'Paziente fittizio',lastName:'Uno',presidentId:'pres1',status:'Ricoverato',casIds:['cas1'],gvpIds:['gvp1']});
  const resumed=await createClient(server,'pres1',{cache:a.cache});await resumed.begin();
  assert.equal(resumed.api.getState().phase,'ready');assert.equal(resumed.patients.data.get('first').firstName,'Paziente fittizio');
  for(const id of ['cas1','gvp1']) {
    const member=await createClient(server,id);await member.begin();await member.api.unlock(password);
    assert.equal(member.api.getState().phase,'ready',member.api.getState().message);assert.equal(member.patients.data.size,1);
  }
  const sent=JSON.stringify(a.requests);assert.ok(!sent.includes(password));assert.ok(!sent.includes(code));
});

test('integrated first access with 121 existing patients migrates all batches without changing originals',async t=>{
  const patients=Array.from({length:121},(_,i)=>({_id:'old'+i,presidentId:'pres1',firstName:'Nome '+i,lastName:'Cognome '+i,
    status:i%2?'Ricoverato':'Dimesso',admissionDate:'2026-03-01',gvpIds:i%3?[]:['gvp1']}));
  const {server,client}=await firstAccess(t,patients);
  assert.equal(client.patients.data.size,121);assert.equal(client.reports.data.size,121);
  assert.equal(JSON.stringify(server.patients.records),JSON.stringify(patients));
  assert.equal(Object.keys((await server.store().read('pres1')).records).length,121);
  assert.equal(client.api.getState().closedCandidateCount,61);
});

test('initialization response lost after saving still recovers into the first backup workflow',async t=>{
  const server=await createServer(t),a=await createClient(server,'pres1'),code=createCode();
  await a.begin();a.loseResponse('Initialize');await a.api.initialize(code,password);
  assert.equal(a.api.getState().phase,'migration',a.api.getState().message);
  await a.api.migrate();assert.equal(a.api.getState().phase,'ready');
});

test('migration completion response lost cannot re-copy obsolete MongoDB originals over current patients',async t=>{
  const original={_id:'p1',presidentId:'pres1',firstName:'Versione iniziale',status:'Ricoverato'};
  const server=await createServer(t,{patients:[original]}),a=await createClient(server,'pres1'),code=createCode();
  await a.begin();await a.api.initialize(code,password);
  a.loseResponse('MigrationComplete');await a.api.migrate();
  await a.api.migrate();assert.equal(a.api.getState().phase,'ready',a.api.getState().message);
  await add(a.api,{...a.patients.data.get('p1'),firstName:'Versione modificata'});
  const before=JSON.stringify(await server.store().read('pres1'));
  await a.api.migrate();
  assert.equal(a.patients.data.get('p1').firstName,'Versione modificata');
  assert.equal(JSON.stringify(await server.store().read('pres1')),before);
});

test('cancelled closing leaves patient identity, backup and database unchanged',async t=>{
  const {server,client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',firstName:'Da conservare',lastName:'Intatto',presidentId:'pres1',status:'Ricoverato'});
  const before=JSON.stringify(await server.store().read('pres1'));a.confirm(false);
  await assert.rejects(add(a.api,{...a.patients.data.get('p1'),status:'Dimesso'}),/annullata/);
  assert.equal(JSON.stringify(await server.store().read('pres1')),before);assert.equal(server.patients.records.length,0);
});

test('corrupt local key can be recovered with the backup password without overwriting pending clinical changes',async t=>{
  const {server,client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',firstName:'Prima',presidentId:'pres1',status:'Ricoverato'});
  a.failBefore('Commit');await assert.rejects(add(a.api,{...a.patients.data.get('p1'),firstName:'Modifica non ancora inviata'}));
  const saved=a.cache.get('pres1'),{keyFromCode}=require('../imports/patient-backup/crypto.js');
  saved.key=await keyFromCode(createCode());a.cache.set('pres1',saved);
  const resumed=await createClient(server,'pres1',{cache:a.cache});await resumed.begin();
  assert.equal(resumed.api.getState().phase,'unlock');
  await resumed.api.unlock(password);assert.equal(resumed.api.getState().phase,'ready',resumed.api.getState().message);
  assert.equal(resumed.patients.data.get('p1').firstName,'Modifica non ancora inviata');
});

test('logout while a server reply is delayed does not republish the previous CAS data or notices',async t=>{
  const {server,client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',firstName:'Vecchia sessione',presidentId:'pres1',status:'Ricoverato',casIds:['cas1'],gvpIds:['gvp1']});
  const pause=a.pauseResponse('Status'),refresh=a.api.refresh();await pause.hit;
  const switching=a.switchAccount('admin');pause.release();await refresh;await switching;
  assert.equal(a.patients.data.size,0);assert.equal(a.reports.data.size,0);assert.equal(a.notifications.data.size,0);
  assert.equal(a.api.getState().phase,'idle');
});

test('switching CAS while the first migration read is delayed cannot copy patients into another CAS',async t=>{
  const server=await createServer(t,{patients:[{_id:'private',presidentId:'pres1',firstName:'Solo primo CAS',status:'Ricoverato'}]});
  const other=await createClient(server,'pres2');await other.begin();await other.api.initialize(createCode(),password);await other.api.migrate();
  const a=await createClient(server,'pres1');await a.begin();await a.api.initialize(createCode(),password);
  a.cache.set('pres2',other.cache.get('pres2'));
  const pause=a.pauseResponse('MigrationRead'),migration=a.api.migrate();await pause.hit;
  await a.switchAccount('pres2');pause.release();await migration;
  assert.equal(Object.keys((await server.store().read('pres2')).records).length,0);
  assert.equal(a.api.getState().phase,'ready');
});

test('server permission change clears old CAS views before allowing further patient access',async t=>{
  const {server,client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',firstName:'Non assegnato al nuovo GVP',presidentId:'pres1',status:'Ricoverato',casIds:['cas1'],gvpIds:[]});
  const member=await createClient(server,'cas1');await member.begin();await member.api.unlock(password);assert.equal(member.patients.data.size,1);
  server.accounts.records.find(account=>account._id==='cas1').profile.role='GVP';
  await member.api.refresh();
  assert.equal(member.patients.data.size,0);assert.equal(member.reports.data.size,0);assert.notEqual(member.api.getState().phase,'ready');
});

test('CAS and linked GVP wait for the first President and later open the same archive with their existing profiles',async t=>{
  const server=await createServer(t);
  server.accounts.records.find(account=>account._id==='cas1').profile={role:'CAS',associationId:'pres1'};
  server.accounts.records.find(account=>account._id==='gvp1').profile={role:'GVP',casIds:['cas1']};
  const cas=await createClient(server,'cas1'),gvp=await createClient(server,'gvp1');
  await cas.begin();await gvp.begin();assert.equal(cas.api.getState().phase,'waiting');assert.equal(gvp.api.getState().phase,'waiting');
  const president=await createClient(server,'pres1');await president.begin();await president.api.initialize(createCode(),password);await president.api.migrate();
  await add(president.api,{id:'p1',firstName:'Assegnato',presidentId:'pres1',status:'Ricoverato',casIds:['cas1'],gvpIds:['gvp1']});
  for(const client of [cas,gvp]){await client.begin();await client.api.unlock(password);assert.equal(client.api.getState().phase,'ready');assert.equal(client.patients.data.size,1);}
});

test('two first-login tabs cannot replace the archive initialized by the other',async t=>{
  const server=await createServer(t),a=await createClient(server,'pres1'),b=await createClient(server,'pres1');
  await a.begin();await b.begin();
  const results=await Promise.all([a.api.initialize(createCode(),password),b.api.initialize(createCode(),password)]);
  assert.equal(results.filter(Boolean).length,1);
  const winner=results[0]?a:b,other=results[0]?b:a;
  assert.equal(other.api.getState().phase,'unlock');
  await winner.api.migrate();await other.api.unlock(password);assert.equal(other.api.getState().phase,'ready');
});

test('migration resumes after a later batch fails without dropping patients or changing original DB records',async t=>{
  const originals=Array.from({length:103},(_,i)=>({_id:'p'+i,presidentId:'pres1',firstName:'Caso '+i,status:'Ricoverato'}));
  const server=await createServer(t,{patients:originals}),a=await createClient(server,'pres1');
  await a.begin();await a.api.initialize(createCode(),password);
  const commit=server.methods['hlc.patientBackupCommit'];let batches=0;
  server.methods['hlc.patientBackupCommit']=function(changes){if(changes.records.length && ++batches===2)throw new Error('Secondo gruppo interrotto');return commit.call(this,changes);};
  await a.api.migrate();assert.notEqual(a.api.getState().phase,'ready');assert.equal(a.cache.get('pres1').pending.changes.records.length,50);
  server.methods['hlc.patientBackupCommit']=commit;
  await a.api.migrate();assert.equal(a.api.getState().phase,'ready',a.api.getState().message);
  assert.equal(a.reports.data.size,103);assert.equal(JSON.stringify(server.patients.records),JSON.stringify(originals));
});

test('changes to original MongoDB patients during initial migration are detected and re-verified on retry',async t=>{
  const server=await createServer(t,{patients:[{_id:'p1',presidentId:'pres1',firstName:'Prima',status:'Ricoverato'}]}),a=await createClient(server,'pres1');
  await a.begin();await a.api.initialize(createCode(),password);
  const complete=server.methods['hlc.patientBackupMigrationComplete'];let changed=false;
  server.methods['hlc.patientBackupMigrationComplete']=function(token){if(!changed){changed=true;server.patients.records[0].firstName='Aggiornato alla fonte';}return complete.call(this,token);};
  await a.api.migrate();assert.notEqual(a.api.getState().phase,'ready');
  await a.api.migrate();assert.equal(a.api.getState().phase,'ready');assert.equal(a.patients.data.get('p1').firstName,'Aggiornato alla fonte');
});

test('unavailable browser storage and failed first download never mark an incomplete migration as ready',async t=>{
  const server=await createServer(t),a=await createClient(server,'pres1');
  a.failRead();await a.begin();assert.equal(a.api.getState().phase,'error');assert.equal(await server.store().read('pres1'),null);
  await a.begin();a.failWrite();const code=createCode();
  assert.equal(await a.api.initialize(code,password),false);assert.equal(a.api.getState().phase,'unlock');
  await a.api.unlock(code);assert.equal(a.api.getState().phase,'migration');
  a.failDownload();await a.api.migrate();assert.equal((await server.store().read('pres1')).migrated,false);
  await a.api.migrate();assert.equal(a.api.getState().phase,'ready');
});

test('two devices editing one patient retain the losing change as a conflict instead of silently overwriting',async t=>{
  const {server,client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',firstName:'Base',presidentId:'pres1',status:'Ricoverato'});
  const b=await createClient(server,'pres1');await b.begin();await b.api.unlock(password);
  const first={...a.patients.data.get('p1'),firstName:'Modifica A'},second={...b.patients.data.get('p1'),firstName:'Modifica B'};
  const results=await Promise.allSettled([add(a.api,first),add(b.api,second)]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  const current=await createClient(server,'pres1');await current.begin();await current.api.unlock(password);
  assert.ok(['Modifica A','Modifica B'].includes(current.patients.data.get('p1').firstName));assert.equal(current.reports.data.size,1);
});

test('lost GVP note responses are retried once and remain compatible with closed patient archiving',async t=>{
  const {server,client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',firstName:'Note',presidentId:'pres1',status:'Ricoverato',gvpIds:['gvp1']});
  const g=await createClient(server,'gvp1');await g.begin();await g.api.unlock(password);
  g.loseResponse('Command');await assert.rejects(g.api.invoke('addPatientNote',['p1','Nota unica']));
  assert.equal(g.patients.data.get('p1').gvpNotes[0].text,'Nota unica');
  assert.equal(g.patients.data.get('p1').gvpNotes[0].pendingSync,true);
  await a.api.refresh();await g.api.refresh();await a.api.refresh();
  assert.equal(a.patients.data.get('p1').gvpNotes.filter(note=>note.text==='Nota unica').length,1);
  await add(a.api,{...a.patients.data.get('p1'),status:'Dimesso'});
  await g.api.refresh();await g.api.invoke('addPatientNote',['p1','Nota dopo archiviazione']);await a.api.refresh();await g.api.refresh();
  assert.equal(server.patients.records.find(patient=>patient._id==='p1').gvpNotes.length,2);
  assert.equal(g.reports.data.size,1);assert.equal(g.patients.data.get('p1').firstName,'********');
});

test('moving an operator to another CAS cannot overwrite an unsent local change',async t=>{
  const {server,client:a}=await firstAccess(t);
  const other=await createClient(server,'pres2');await other.begin();await other.api.initialize(createCode(),password);await other.api.migrate();
  await add(a.api,{id:'p1',firstName:'Vecchio CAS',presidentId:'pres1',status:'Ricoverato'});
  const member=await createClient(server,'cas1');await member.begin();await member.api.unlock(password);
  member.failBefore('Commit');await assert.rejects(add(member.api,{...member.patients.data.get('p1'),firstName:'Modifica da conservare'}));
  const before=JSON.stringify(member.cache.get('cas1'));
  server.accounts.records.find(account=>account._id==='cas1').profile.presidentId='pres2';
  await member.switchAccount('cas1');assert.equal(member.api.getState().phase,'error');
  await member.api.unlock(password);
  assert.equal(JSON.stringify(member.cache.get('cas1')),before);
});

test('closed-patient pending changes must be included in the exported recovery copy before discarding a conflict',async t=>{
  const {server,client:a}=await firstAccess(t);
  await add(a.api,{id:'p1',firstName:'Concluso',presidentId:'pres1',status:'Deceduto'});
  a.failBefore('Commit');await assert.rejects(a.api.invoke('addPatientCasNote',['p1','Nota non ancora inviata']));
  await assert.rejects(a.api.useRemoteCopy(),/Scarica prima/);
  await a.api.exportBackup();
  const file=a.downloads.at(-1).value;assert.equal(file.pendingChanges.archives.length,1);
  assert.ok(!JSON.stringify(file).includes('Nota non ancora inviata'));
  await a.api.useRemoteCopy();assert.equal(a.api.getState().pending,false);
  await assert.rejects(a.api.restoreBackup({text:async()=>JSON.stringify(file)}),/verifica manuale/);
});

test('ordinary application RPCs remain independent from backup initialization',async t=>{
  const server=await createServer(t),a=await createClient(server,'pres1');
  server.methods['hlc.auditNonPatient']=function(){return this.userId;};
  assert.equal(await a.callAsync('hlc.auditNonPatient'),'pres1');
});


test('unlock diagnostics distinguish a wrong password, a foreign recovery code and later browser failures',async t=>{
 const {server,code}=await firstAccess(t);
 const wrongPassword=await createClient(server,'cas1');await wrongPassword.begin();assert.equal(await wrongPassword.api.unlock('Password diversa 88!'),false);assert.match(wrongPassword.api.getState().message,/HLC-BKP-01/);
 const wrongCode=await createClient(server,'cas1');await wrongCode.begin();assert.equal(await wrongCode.api.unlock(createCode()),false);assert.match(wrongCode.api.getState().message,/HLC-BKP-02/);
 const storage=await createClient(server,'cas1');await storage.begin();storage.failWrite();assert.equal(await storage.api.unlock(code),false);assert.match(storage.api.getState().message,/codice è stato verificato/);assert.match(storage.api.getState().message,/HLC-BKP-03/);
 const remote=await createClient(server,'cas1');await remote.begin();remote.failBefore('Load');assert.equal(await remote.api.unlock(code),false);assert.match(remote.api.getState().message,/accesso è stato verificato/);assert.match(remote.api.getState().message,/HLC-BKP-05/);
 const success=await createClient(server,'cas1');await success.begin();assert.equal(await success.api.unlock(code),true);assert.equal(success.api.getState().phase,'ready');
});

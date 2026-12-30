const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs/promises'),fsSync=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createPatientBackupStore}=require('../server/patient-backup-store.js');
const {createCode,keyFromCode,encrypt,createPasswordAccess}=require('../imports/patient-backup/crypto.js');
const field=(o,key)=>key.split('.').reduce((value,k)=>value?.[k],o);
function matches(o,query) {return Object.entries(query).every(([key,wanted])=>{
  if(key==='$or')return wanted.some(q=>matches(o,q));
  const actual=field(o,key);
  if(wanted && typeof wanted==='object')return Object.entries(wanted).every(([op,v])=>op==='$in'?v.includes(actual):op==='$ne'?actual!==v:op==='$exists'?(actual!==undefined)===v:false);
  return actual===wanted;
});}
function collection(records) {return {
  records,findOneAsync:async selector=>records.find(row=>typeof selector==='string'?row._id===selector:matches(row,selector)),
  find(selector={}){return {fetchAsync:async()=>structuredClone(records.filter(row=>matches(row,selector))),countAsync:async()=>records.filter(row=>matches(row,selector)).length};},
  async removeAsync(selector){for(let i=records.length-1;i>=0;i--)if(matches(records[i],selector))records.splice(i,1);},
  async upsertAsync(selector,changes){
    const existing=records.find(row=>matches(row,selector));
    if(existing){if(changes.$set)Object.assign(existing,structuredClone(changes.$set));return {numberAffected:1};}
    if(records.some(row=>row._id===selector._id))throw new Error('Duplicate id');
    records.push(structuredClone({...selector,...changes.$setOnInsert,...changes.$set}));return {insertedId:selector._id,numberAffected:1};
  },
  async updateAsync(selector,changes){for(const row of records.filter(row=>matches(row,selector))){for(const [field,value] of Object.entries(changes.$set || {})){const parts=field.split('.');let current=row;for(const part of parts.slice(0,-1))current=current[part] ||= {};current[parts.at(-1)]=value;}for(const key of Object.keys(changes.$unset || {}))delete row[key];}}
};}
async function setup(t, notificationEmails) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hlc-patient-test-')),stores=[];
  t.after(async()=>{for(const store of stores)await store.close();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'hlc-patient-test-'));await fs.rm(root,{recursive:true,force:true});});
  const accounts=collection([{_id:'pres1',profile:{role:'Presidente'}},{_id:'cas1',profile:{role:'CAS',presidentId:'pres1'}},{_id:'gvp1',profile:{role:'GVP',presidentId:'pres1'}},
    {_id:'secretary',profile:{role:'CAS',presidentId:'pres1',isSecretary:true}},
    {_id:'gvp-secretary',profile:{role:'GVP',presidentId:'pres1',isSecretary:true}},
    {_id:'pres2',profile:{role:'Presidente'}},{_id:'admin',profile:{role:'Admin'}},{_id:'disabled',profile:{role:'CAS',presidentId:'pres1',disabled:true}}]);
  const patients=collection([{_id:'p1',presidentId:'pres1',firstName:'Riservato'},{_id:'p2',presidentId:'pres2',firstName:'Altro CAS'}]);
  const notifications=collection([{_id:'n1',recipientId:'gvp1',patientId:'p1',patientName:'Riservato',noteText:'Diagnosi',message:'Riservato Diagnosi',admissionDate:'2026-12-17'}]);
  const methods={};class MeteorError extends Error{constructor(code,message){super(message);this.error=code;}}
  const Meteor={isProduction:true,users:accounts,Error:MeteorError,methods:value=>Object.assign(methods,value)};
  const {getPagePermission}=await import('../imports/constants/pagePermissions.js');
  const {DEFAULT_GVP_PATIENT_SHARED_FIELDS}=await import('../imports/constants/gvpPatientSharing.js');
  const {prepareClosedPatient}=await import('../imports/patient-backup/closedPatients.js');
  const {pickGvpPatientFields}=await import('../imports/api/gvpPatientVisibility.js');
  const source=(await fs.readFile(path.join(__dirname,'../server/patient-backups.js'),'utf8')).replace(/^import .*;\r?\n/gm,'').replace(/\bexport /g,'');
  const context=vm.createContext({Meteor,fs:fsSync,path,crypto,EJSON:{stringify:JSON.stringify},getPagePermission,DEFAULT_GVP_PATIENT_SHARED_FIELDS,prepareClosedPatient,pickGvpPatientFields,
    process:{env:{HLC_PATIENT_BACKUP_DIR:root}},console,createPatientBackupStore:(...args)=>{const s=createPatientBackupStore(...args);stores.push(s);return s;}});
  vm.runInContext(source+'\nglobalThis.registerPatientBackups=registerPatientBackups;globalThis.patientDeviceMethods=patientDeviceMethods;',context);
  context.registerPatientBackups({notificationEmails,PatientsCollection:patients,NotificationsCollection:notifications,getActorPresidentId:async u=>u.profile.presidentId || (u.profile.role==='Presidente'?u._id:''),isImpersonating:id=>id==='support'});
  const call=(user,name,...args)=>methods['hlc.patientBackup'+name].apply({userId:user,connection:{id:'normal'}},args);
  const key=await keyFromCode(createCode()),box=await encrypt(key,{value:'Cifrato'},'test');
  return {methods,call,box,patients,notifications,accounts,context,store:()=>stores[0]};
}
test('server denies admin, disabled users, impersonation and cross-CAS access',async t=>{
  const f=await setup(t);
  for(const user of ['admin','disabled',null])await assert.rejects(f.call(user,'Status'),{error:'not-authorized'});
  await assert.rejects(f.methods['hlc.patientBackupStatus'].apply({userId:'pres1',connection:{id:'support'}}),{error:'not-authorized'});
  await assert.rejects(f.call('cas1','Initialize',f.box,f.box),{error:'not-authorized'});
  await f.call('pres1','Initialize',f.box,f.box);
  assert.equal((await f.call('pres2','Status')).initialized,false);
  await assert.rejects(f.call('gvp1','Commit',{records:[]}),{error:'not-authorized'});
  assert.equal((await f.call('gvp1','Load')).config,null);
  await assert.rejects(f.call('cas1','Commit',{records:[]}),{error:'migration-required'});
  await assert.rejects(f.call('gvp1','History'),{error:'not-authorized'});
});

test('shared GVP backup uses CAS access metadata without granting CAS writes or breaking legacy readers',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{}}]});
  const access=await createPasswordAccess(createCode(),'Password CAS condivisa 27!','pres1');
  await f.call('pres1','SetPassword',0,access);
  const before=JSON.stringify(await f.store().read('pres1')),originals=JSON.stringify(f.patients.records);
  const status=await f.call('gvp1','Status','cas'),president=await f.call('pres1','Status');
  assert.equal(status.archiveMode,'cas');assert.equal(status.role,'GVP');assert.equal(status.canWrite,false);
  assert.equal(status.members.length,0);assert.equal(JSON.stringify(status.verifier),JSON.stringify(president.verifier));
  assert.equal(JSON.stringify(status.passwordAccess),JSON.stringify(president.passwordAccess));
  const full=await f.call('gvp1','Load',0,'cas'),legacy=await f.call('gvp1','Load');
  assert.equal(full.records.length,1);assert.equal(full.archiveMode,'cas');assert.ok(full.config);
  assert.equal(legacy.records.length,0);assert.equal(legacy.config,null);assert.equal(legacy.passwordAccess,null);
  assert.equal((await f.call('gvp1','Status')).archiveMode,'gvp');
  assert.equal((await f.call('gvp1','Export','cas')).records.length,1);
  assert.equal((await f.call('pres2','Load',0,'cas')),null);
  await assert.rejects(f.call('gvp1','Commit',{records:[]}),{error:'not-authorized'});
  await assert.rejects(f.call('gvp1','SetPassword',1,access),{error:'not-authorized'});
  await assert.rejects(f.call('gvp1','Import',[{id:'p2',expectedVersion:0,box:f.box}]),{error:'not-authorized'});
  await assert.rejects(f.methods['hlc.patientBackupStatus'].apply({userId:'gvp1',connection:{id:'support'}},['cas']),{error:'not-authorized'});
  assert.equal(JSON.stringify(await f.store().read('pres1')),before);assert.equal(JSON.stringify(f.patients.records),originals);
});

test('server archives only eligible cases, enforces three masked fields and keeps report data and scoped reads',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{}}]});await f.store().markMigrated('pres1',['p1'],true);
  const patient={_id:'p1',presidentId:'pres1',firstName:'Nome originale',lastName:'Cognome originale',status:'Dimesso',admissionDate:'2026-03-14',
    casIds:['cas1'],gvpIds:['gvp1'],details:{maidenName:'Nubile originale',patientPhone:'1234',healthProblems:'Mantenuto'},
    casNotes:[{id:'n',text:'Testo conservato'}],changeHistory:[{field:'firstName',oldValue:'Prima',newValue:'Dopo'},{field:'status',oldValue:'Ricoverato',newValue:'Dimesso'}]};
  await f.call('cas1','Commit',{records:[],archives:[{id:'p1',expectedVersion:1,patient}]});
  const saved=f.patients.records.find(row=>row._id==='p1');
  assert.equal(saved.firstName,'********');assert.equal(saved.lastName,'********');assert.equal(saved.details.maidenName,'********');
  assert.equal(saved.details.patientPhone,'1234');assert.equal(saved.details.healthProblems,'Mantenuto');assert.equal(saved.casNotes[0].text,'Testo conservato');
  assert.equal(saved.changeHistory[0].oldValue,'********');assert.equal(saved.changeHistory[1].oldValue,'Ricoverato');
  const load=await f.call('cas1','Load',0,'cas',true);
  assert.equal(load.records[0].archived,true);assert.equal(load.records[0].box,undefined);assert.equal(load.databasePatients.length,1);
  const gvp=await f.call('gvp1','Load',0,'cas',true);assert.equal(gvp.databasePatients.length,1);assert.equal(gvp.databasePatients[0].casNotes,undefined);
  assert.equal((await f.call('gvp-secretary','Load',0,'cas',true)).databasePatients.length,0);
  assert.equal((await f.call('pres1','Download')).records.length,0);
  for(const revision of await f.store().history('pres1'))assert.equal((await f.store().history('pres1',revision)).records.p1?.box,undefined);
  await assert.rejects(f.call('cas1','Commit',{records:[{id:'p1',expectedVersion:2,box:f.box}]}),{error:'patient-archived'});
  await assert.rejects(f.call('cas1','Commit',{records:[],archives:[{id:'p1',expectedVersion:1,patient}]}),{error:'backup-conflict'});
  await assert.rejects(f.call('gvp1','Commit',{records:[],archives:[{id:'p1',expectedVersion:2,patient}]}),{error:'not-authorized'});
});

test('invalid states, foreign IDs and failed DB persistence cannot remove the encrypted patient',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{}}]});await f.store().markMigrated('pres1',['p1'],true);
  const patient={_id:'p1',presidentId:'pres1',firstName:'Nome',lastName:'Cognome',status:'Dimesso'};
  const before=JSON.stringify(await f.store().read('pres1'));
  for(const fields of [{status:'Ricoverato'},{followUpEnabled:true},{status:'Trasferito',departmentHistory:[{toDepartmentId:'internal',external:false}]}]) {
    await assert.rejects(f.call('pres1','Commit',{records:[],archives:[{id:'p1',expectedVersion:1,patient:{...patient,...fields}}]}));
  }
  await assert.rejects(f.call('pres1','Commit',{records:[],archives:[{id:'p2',expectedVersion:0,patient:{...patient,_id:'p2'}}]}),{error:'invalid-archive'});
  const original=f.patients.upsertAsync;f.patients.upsertAsync=async()=>{throw new Error('Database unavailable');};
  await assert.rejects(f.call('pres1','Commit',{records:[],archives:[{id:'p1',expectedVersion:1,patient}]}),{error:'backup-error'});
  assert.equal(JSON.stringify(await f.store().read('pres1')),before);
  f.patients.upsertAsync=async()=>({});
  await assert.rejects(f.call('pres1','Commit',{records:[],archives:[{id:'p1',expectedVersion:1,patient}]}),{error:'archive-verification-failed'});
  assert.equal(JSON.stringify(await f.store().read('pres1')),before);
  f.patients.upsertAsync=original;
  const corruptHistory=path.join(f.context.process.env.HLC_PATIENT_BACKUP_DIR,Buffer.from('pres1').toString('hex'),'history','999999.json');
  await fs.writeFile(corruptHistory,'not-json');
  await assert.rejects(f.call('pres1','Commit',{records:[],archives:[{id:'p1',expectedVersion:1,patient}]}),{error:'backup-error'});
  assert.equal(JSON.stringify(await f.store().read('pres1')),before);
  assert.equal(f.patients.records.find(row=>row._id==='p1').firstName,'********');
  await assert.rejects(f.call('cas1','Commit',{records:[],archives:[{id:'p1',expectedVersion:1,patient:{...patient,casNotes:[{id:'other',text:'Non deve sovrascrivere il salvataggio sospeso'}]}}]}),{error:'backup-conflict'});
  assert.equal((await f.call('pres1','Status')).pendingClosedArchiveCount,1);
  await fs.unlink(corruptHistory);
  await assert.rejects(f.call('gvp1','ResumeClosed'),{error:'not-authorized'});
  await f.call('cas1','ResumeClosed');
  assert.equal((await f.store().read('pres1')).records.p1.archived,true);
  assert.equal((await f.call('pres1','Status')).pendingClosedArchiveCount,0);
});
test('completing a backup never changes original patients or notifications in the database',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  const originalNotifications=structuredClone(f.notifications.records);
  await assert.rejects(f.call('cas1','MigrationRead'),{error:'not-authorized'});
  const migration=await f.call('pres1','MigrationRead');assert.equal(migration.records.length,1);
  await assert.rejects(f.call('pres2','MigrationComplete',migration.token),{error:'invalid-migration'});
  await assert.rejects(f.call('pres1','MigrationComplete',migration.token),{error:'migration-incomplete'});
  assert.equal(f.patients.records.length,2);
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{}}]});
  f.patients.records[0].firstName='Modificato';
  await assert.rejects(f.call('pres1','MigrationComplete',migration.token),{error:'migration-conflict'});
  const fresh=await f.call('pres1','MigrationRead');await f.call('pres1','MigrationComplete',fresh.token);
  assert.deepEqual(f.patients.records,[{_id:'p1',presidentId:'pres1',firstName:'Modificato'},{_id:'p2',presidentId:'pres2',firstName:'Altro CAS'}]);
  const status=await f.call('pres1','Status');assert.equal(status.migrated,true);assert.equal(status.databaseRecoveryRequired,false);
  assert.deepEqual(f.notifications.records,originalNotifications);
});
test('legacy recovery adds missing originals without overwriting existing or foreign patients',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  await f.call('pres1','Commit',{records:['p1','p3'].map(id=>({id,expectedVersion:0,box:f.box,views:{}}))});
  await f.store().markMigrated('pres1',['p1','p3']);
  f.patients.records[0].firstName='Presente aggiornato';
  assert.equal((await f.call('pres1','Status')).databaseRecoveryRequired,true);
  for(const user of ['cas1','gvp1','admin'])await assert.rejects(f.call(user,'DatabaseRecoveryRead'),{error:'not-authorized'});
  const recovery=await f.call('pres1','DatabaseRecoveryRead');assert.equal(recovery.required,true);
  await assert.rejects(f.call('pres2','DatabaseRecoveryApply',recovery.token,[{_id:'p3',presidentId:'pres1'}]),{error:'invalid-recovery'});
  await assert.rejects(f.call('pres1','DatabaseRecoveryApply',recovery.token,[{_id:'p1',presidentId:'pres1'},{_id:'p3',presidentId:'pres2'}]),{error:'invalid-recovery'});
  const result=await f.call('pres1','DatabaseRecoveryApply',recovery.token,[{_id:'p1',presidentId:'pres1',firstName:'Vecchio'},{_id:'p3',presidentId:'pres1',firstName:'Ripristinato'}]);
  assert.equal(result.completed,true);
  assert.equal(f.patients.records.find(p=>p._id==='p1').firstName,'Presente aggiornato');
  assert.equal(f.patients.records.find(p=>p._id==='p3').firstName,'Ripristinato');
  assert.equal(f.patients.records.find(p=>p._id==='p2').presidentId,'pres2');
  assert.equal((await f.call('pres1','Status')).databaseRecoveryRequired,false);
  await assert.rejects(f.call('pres1','DatabaseRecoveryApply',recovery.token,[{_id:'p3',presidentId:'pres1'}]),{error:'invalid-recovery'});
});
test('legacy archives whose original patients are still present require no data writes',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{}}]});
  await f.store().markMigrated('pres1',['p1']);
  const before=structuredClone(f.patients.records);
  f.patients.upsertAsync=async()=>{throw new Error('Unexpected database write');};
  assert.equal((await f.call('pres1','DatabaseRecoveryRead')).required,false);
  assert.deepEqual(f.patients.records,before);
  assert.equal((await f.call('pres1','Status')).databaseRecoveryRequired,false);
});
test('all legacy patient write/read methods are blocked on the server',async t=>{
  const {context}=await setup(t);let executed=false;
  const original=()=>{executed=true;};
  const methods=context.patientDeviceMethods(Object.fromEntries(['hlc.applyPatientChanges','hlc.getPatientDetails','hlc.addPatientNote','hlc.replaceRecords','hlc.applyRecordChanges','hlc.other'].map(name=>[name,original])));
  for(const name of ['hlc.applyPatientChanges','hlc.getPatientDetails','hlc.addPatientNote'])assert.throws(()=>methods[name](),{error:'patient-device-required'});
  for(const name of ['hlc.replaceRecords','hlc.applyRecordChanges'])assert.throws(()=>methods[name]('patients'),{error:'patient-device-required'});
  assert.equal(executed,false);methods['hlc.other']();assert.equal(executed,true);
});
test('President and all CAS can download without writing database or archive',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  await assert.rejects(f.call('pres1','Download'),{error:'backup-not-ready'});
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{}}]});
  await f.store().markMigrated('pres1',['p1'],true);
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:1,box:f.box,views:{}}]});
  const archiveBefore=JSON.stringify(await f.store().read('pres1')),patientsBefore=structuredClone(f.patients.records),notificationsBefore=structuredClone(f.notifications.records);
  for(const user of ['gvp1','gvp-secretary','admin','disabled',null])await assert.rejects(f.call(user,'Download'),{error:'not-authorized'});
  for(const user of ['pres1','cas1','secretary']){
    const backup=await f.call(user,'Download');
    assert.equal(backup.format,'hlc-patient-backup');assert.equal(backup.casId,'pres1');assert.equal(backup.records[0].version,2);
    assert.ok(Number.isFinite(Date.parse(backup.createdAt)));
  }
  await assert.rejects(f.call('pres2','Download'),{error:'backup-not-ready'});
  await assert.rejects(f.methods['hlc.patientBackupDownload'].apply({userId:'pres1',connection:{id:'support'}}),{error:'not-authorized'});
  assert.equal(JSON.stringify(await f.store().read('pres1')),archiveBefore);
  assert.deepEqual(f.patients.records,patientsBefore);assert.deepEqual(f.notifications.records,notificationsBefore);
});
test('backup section role permissions cannot be expanded through ordinary page settings',async()=>{
  const {getPagePermission}=await import('../imports/constants/pagePermissions.js');
  assert.deepEqual(getPagePermission({role:'Presidente'},'backups'),{view:true,edit:true});
  for(const profile of [{role:'CAS'},{role:'CAS',isSecretary:true},{role:'CAS',pagePermissions:{backups:{view:true,edit:true}}}])assert.deepEqual(getPagePermission(profile,'backups'),{view:true,edit:false});
  assert.deepEqual(getPagePermission({role:'Presidente',pagePermissions:{patients:{view:true,edit:false}}},'backups'),{view:true,edit:false});
  for(const role of ['Admin','GVP','Other'])assert.deepEqual(getPagePermission({role,pagePermissions:{backups:{view:true,edit:true}}},'backups'),{view:false,edit:false});
  assert.deepEqual(getPagePermission({role:'CAS',isSecretary:'true'},'backups'),{view:true,edit:false});
});
test('backup import adds only new IDs, checks roles and never changes original database records',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  await assert.rejects(f.call('pres1','Import',[{id:'p3',expectedVersion:0,box:f.box,views:{}}]),{error:'backup-not-ready'});
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{}}]});await f.store().markMigrated('pres1',['p1'],true);
  const before=JSON.stringify(await f.store().read('pres1')),patientsBefore=structuredClone(f.patients.records);
  for(const user of ['cas1','secretary','gvp1','gvp-secretary','admin','disabled',null])await assert.rejects(f.call(user,'Import',[{id:'p3',expectedVersion:0,box:f.box,views:{}}]),{error:'not-authorized'});
  await assert.rejects(f.call('pres1','Import',[{id:'p1',expectedVersion:1,box:f.box,views:{}}]),{error:'invalid-backup-import'});
  await assert.rejects(f.call('pres1','Import',[{id:'p3',expectedVersion:0,box:f.box,views:{}},{id:'p1',expectedVersion:0,box:f.box,views:{}}]),{error:'backup-conflict'});
  assert.equal(JSON.stringify(await f.store().read('pres1')),before);
  assert.equal((await f.call('pres1','Import',[{id:'p3',expectedVersion:0,box:f.box,views:{}}])).added,1);
  assert.deepEqual(f.patients.records,patientsBefore);
  const after=await f.store().read('pres1');assert.equal(after.records.p1.version,1);assert.equal(after.records.p3.version,1);
});
test('only the President can set password metadata; patient records and MongoDB remain unchanged',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{gvp1:f.box}}]});
  const before=await f.store().read('pres1'),patientsBefore=structuredClone(f.patients.records),notificationsBefore=structuredClone(f.notifications.records);
  const access=await createPasswordAccess(createCode(),'Password di prova molto lunga 27!','pres1');
  for(const user of ['secretary','cas1','gvp1','admin','disabled',null])await assert.rejects(f.call(user,'SetPassword',0,access),{error:'not-authorized'});
  await assert.rejects(f.methods['hlc.patientBackupSetPassword'].apply({userId:'pres1',connection:{id:'support'}},[0,access]),{error:'not-authorized'});
  await assert.rejects(f.call('pres1','SetPassword',0,{...access,password:'Non consentita'}),{error:'invalid-password-access'});
  assert.equal((await f.call('pres1','SetPassword',0,access)).version,1);
  const after=await f.store().read('pres1');assert.deepEqual(after.records,before.records);assert.deepEqual(after.config,before.config);assert.deepEqual(after.verifier,before.verifier);
  assert.deepEqual(f.patients.records,patientsBefore);assert.deepEqual(f.notifications.records,notificationsBefore);
  assert.equal((await f.call('gvp1','Status')).passwordAccess,null);
  assert.equal((await f.call('secretary','Status')).passwordAccess.version,1);
  await assert.rejects(f.call('pres2','SetPassword',0,access),{error:'not-initialized'});
});
test('concurrent password updates cannot overwrite a newer password version',async t=>{
  const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
  const code=createCode(),first=await createPasswordAccess(code,'Prima password della prova 27!','pres1'),second=await createPasswordAccess(code,'Seconda password della prova 28!','pres1');
  const results=await Promise.allSettled([f.call('pres1','SetPassword',0,first),f.call('pres1','SetPassword',0,second)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.error,'backup-password-conflict');
  assert.equal((await f.store().read('pres1')).passwordAccess.version,1);
});


test('President handover reopens the exact existing archive under the new account and preserves sharing after the original account is disabled',async t=>{
 const f=await setup(t);await f.call('pres1','Initialize',f.box,f.box);
 await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:0,box:f.box,views:{}}]});
 const access=await createPasswordAccess(createCode(),'Password di prova 27!','pres1');await f.call('pres1','SetPassword',0,access);
 const before=JSON.stringify(await f.store().read('pres1'));
 const old=f.accounts.records.find(user=>user._id==='pres1'),current=f.accounts.records.find(user=>user._id==='cas1');
 old.profile={...old.profile,role:'CAS',presidentId:'pres1',disabled:true};
 current.profile={...current.profile,role:'Presidente',presidentId:'pres1',gvpPatientSharedFields:['firstName']};
 const status=await f.call('cas1','Status');assert.equal(status.casId,'pres1');assert.equal(status.initialized,true);assert.equal(status.role,'Presidente');assert.equal(status.passwordAccess.version,1);
 assert.deepEqual(Array.from((await f.call('gvp1','Status')).sharedFields),['firstName']);
 await f.call('cas1','Load');assert.equal(JSON.stringify(await f.store().read('pres1')),before);
 await assert.rejects(f.call('pres1','Status'),{error:'not-authorized'});
});

 test('encrypted commit queues email only after saving, recovers lost responses, and does not enqueue conflicting edits',async t=>{
  const queued=[];let fail=false;
  const queue={prepare:(changes)=>changes.emailNotices,enqueue:async(cas,events)=>{if(fail)throw Error('Synthetic queue unavailable');queued.push({cas,events});},drain:async()=>{}};
  const f=await setup(t,queue);await f.call('pres1','Initialize',f.box,f.box);
  const changes={records:[{id:'p1',expectedVersion:0,box:f.box,views:{gvp1:f.box}}],emailNotices:[{patientId:'p1',recipientId:'gvp1',type:'patient-note'}]};
  fail=true;await assert.rejects(f.call('pres1','Commit',changes),{error:'backup-error'});
  assert.equal((await f.store().read('pres1')).records.p1.version,1);assert.equal(queued.length,0);
  fail=false;await f.call('pres1','Commit',changes);assert.equal(queued.length,1);
  await f.call('pres1','Commit',{records:[{id:'p1',expectedVersion:1,box:f.box,views:{gvp1:f.box}}]});
  await assert.rejects(f.call('pres1','Commit',changes),{error:'backup-conflict'});assert.equal(queued.length,1);
 });

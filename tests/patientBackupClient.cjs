const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const cryptoTools=require('../imports/patient-backup/crypto.js');
const {createPatientBackupStore}=require('../server/patient-backup-store.js');
class Collection {
  constructor(){this.data=new Map();}
  remove(){this.data.clear();}
  insert(value){this.data.set(value._id,structuredClone(value));}
  find(){return {fetch:()=>[...this.data.values()]};}
}
async function setup(t,options={}) {
  const operations=await import('../imports/patient-backup/operations.js');
  const notifications=await import('../imports/patient-backup/notifications.js');
  const followup=await import('../imports/api/patientFollowUp.js');
  const {pickGvpPatientFields}=await import('../imports/api/gvpPatientVisibility.js');
  const {DEFAULT_GVP_PATIENT_SHARED_FIELDS}=await import('../imports/constants/gvpPatientSharing.js');
  const closedTools=await import('../imports/patient-backup/closedPatients.js'),privacy=await import('../imports/api/patientPrivacy.js');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hlc-patient-test-')),store=createPatientBackupStore(root);
  t.after(async()=>{await store.close();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'hlc-patient-test-'));await fs.rm(root,{recursive:true,force:true});});
  const cas='pres1',code=options.code || cryptoTools.createCode(),key=await cryptoTools.keyFromCode(code);
  const members=[{_id:cas,username:'Presidente',profile:{role:'Presidente'}},{_id:'cas2',username:'CAS',profile:{role:'CAS',presidentId:cas}},
    {_id:'gvp1',username:'GVP',profile:{role:'GVP',presidentId:cas}}];
  if(!options.emptyArchive)await store.initialize(cas,await cryptoTools.encrypt(key,{kind:'cas-patient-backup'},cas+':verifier'),
    await cryptoTools.encrypt(key,JSON.stringify({gvpKeys:{},sharedFields:DEFAULT_GVP_PATIENT_SHARED_FIELDS}),`hlc-patients:1:${cas}:config:1:cas`));
  const originals=options.legacyOriginals || [];
  if(originals.length) {
    const records=[];
    for(const original of originals)records.push({id:original._id,expectedVersion:0,views:{},box:await cryptoTools.encrypt(key,JSON.stringify(original),`hlc-patients:1:${cas}:${original._id}:1:cas`)});
    await store.commit(cas,{records},cas,new Set());
  }
  if(!options.emptyArchive)await store.markMigrated(cas,originals.map(p=>p._id),!originals.length);
  const database=new Map((options.databaseRecords || []).map(p=>[p._id,structuredClone(p)]));
  const source=(await fs.readFile(path.join(__dirname,'../client/patient-backup/vault.js'),'utf8')).replace(/^import .*;\r?\n/gm,'').replace(/^export \{.*;\r?\n/gm,'').replace(/\bexport /g,'');
  const downloads=[],requests=[];
  function client(account=members[0],cache=new Map(),{legacyProtocol=false}={}) {
    let commitGate=null;
    let active=account,failCommit=false,loseResponse=false,failDownload=false,importedBatches=0,failImportAt=null,losePasswordResponse=false,failCommand=false,failArchiveDatabase=false;
    const patients=new Collection(),reports=new Collection(),notices=new Collection();
    const rpc=async(name,...args)=>{
      requests.push({name,args:structuredClone(args)});
      const state=await store.read(cas),role=active.profile.role;
      switch(name) {
        case 'hlc.patientBackupStatus': {
          const sharedArchive=role!=='GVP' || (!legacyProtocol && args[0]==='cas');
          return {casId:cas,role,closedPatientStorage:options.closedPatientStorage===true,archiveMode:sharedArchive?'cas':'gvp',canWrite:role!=='GVP',initialized:!!state,migrated:state?.migrated===true,revision:state?.revision || 0,
          databaseRecoveryRequired:state?.migrated===true && state.databaseOriginalsRetained!==true,
          passwordAccess:sharedArchive?state?.passwordAccess || null:null,
          sharedFields:options.sharedFields || DEFAULT_GVP_PATIENT_SHARED_FIELDS,members:role==='GVP'?[]:members,verifier:sharedArchive?state?.verifier || null:state?.proofs?.[active._id]};
        }
        case 'hlc.patientBackupSyncEmailReminders':return true;
        case 'hlc.patientBackupInitialize':assert.equal(role,'Presidente');await store.initialize(cas,...args);return true;
        case 'hlc.patientBackupSetPassword': {
          assert.equal(role,'Presidente');
          let result;try{result=await store.setPassword(cas,...args);}catch(e){e.error=e.code;throw e;}
          if(losePasswordResponse){losePasswordResponse=false;throw new Error('Risposta password persa');}
          return result;
        }
        case 'hlc.patientBackupLoad': {
          const snapshot=store.snapshot(state,role,active._id,args[0],legacyProtocol?undefined:args[1]);
          if(!snapshot || !options.closedPatientStorage)return snapshot;
          if(args[2])for(const [id,record] of Object.entries(state.records))if(record.archived && !snapshot.records.some(row=>row.id===id))
            snapshot.records.push({id,version:record.version,seq:record.seq,archived:true,deleted:record.deleted===true,revoked:true});
          const ids=args[2]?Object.keys(state.records).filter(id=>state.records[id].archived && !state.records[id].deleted):snapshot.records.filter(record=>record.archived && !record.deleted).map(record=>record.id);
          const databasePatients=ids.flatMap(id=>{
            const patient=database.get(id);if(!patient)throw new Error('Caso archiviato mancante');
            if(role==='GVP' && ![...(patient.gvpIds || []),patient.gvpId].includes(active._id))return [];
            const fields=role==='GVP'?pickGvpPatientFields(patient,options.sharedFields || DEFAULT_GVP_PATIENT_SHARED_FIELDS):patient;
            return [{...fields,__storedInDatabase:true,__backupVersion:state.records[id].version}];
          });
          return {...snapshot,databasePatients,closedPatientsLoaded:true,allClosedPatients:args[2]===true};
        }
        case 'hlc.patientBackupCommit': {
          if(commitGate){const gate=commitGate;commitGate=null;gate.started();await gate.wait;}
          if(failCommit){failCommit=false;throw new Error('Offline');}
          let result;try{result=await store.commit(cas,args[0],active._id,new Set(['gvp1']),async entries=>{
            if(failArchiveDatabase){failArchiveDatabase=false;throw new Error('Database archivio non disponibile');}
            for(const entry of entries)database.set(entry.id,{...(entry.deleted?database.get(entry.id):closedTools.prepareClosedPatient(entry.patient)),
              __patientArchive:{version:entry.expectedVersion+1,deleted:entry.deleted===true}});
          });}catch(e){e.error=e.code;throw e;}
          if(loseResponse){loseResponse=false;throw new Error('Risposta persa');}return result;
        }
        case 'hlc.patientBackupCommand':
          if(failCommand){failCommand=false;throw new Error('Invio nota offline');}
          return store.command(cas,active._id,...args);
        case 'hlc.patientBackupDatabaseRecoveryRead': {
          assert.equal(role,'Presidente');let original;
          for(const revision of await store.history(cas)){const candidate=await store.history(cas,revision);if(!candidate.migrated){original=candidate;break;}}
          return {required:true,token:'recovery',records:store.snapshot(original,role,active._id,0).records};
        }
        case 'hlc.patientBackupDatabaseRecoveryApply': {
          assert.equal(role,'Presidente');assert.equal(args[0],'recovery');
          for(const original of args[1])if(!database.has(original._id))database.set(original._id,structuredClone(original));
          const completed=originals.every(p=>database.has(p._id));
          if(completed)await store.markMigrated(cas,originals.map(p=>p._id),true);
          return {completed};
        }
        case 'hlc.patientBackupImport': {
          if(role!=='Presidente')throw new Error('Non autorizzato');
          assert.ok(args[0].every(r=>r.expectedVersion===0));
          if(failImportAt===importedBatches){failImportAt=null;throw new Error('Rete interrotta');}
          try{await store.commit(cas,{records:args[0],archives:args[1] || []},active._id,new Set(['gvp1']),async entries=>{
            for(const entry of entries)database.set(entry.id,{...closedTools.prepareClosedPatient(entry.patient),__patientArchive:{version:1,deleted:false}});
          });}
          catch(e){e.error=e.code;throw e;}
          importedBatches++;return {added:args[0].length};
        }
        case 'hlc.patientBackupDownload':
          if(failDownload)throw new Error('Download non disponibile');
          if(!['Presidente','CAS'].includes(role))throw new Error('Non autorizzato');
          {const snapshot=store.snapshot(state,role,active._id,0);return {format:'hlc-patient-backup',casId:cas,createdAt:new Date().toISOString(),...snapshot,
            records:snapshot.records.filter(record=>!record.archived),retiredIds:snapshot.records.filter(record=>record.archived).map(record=>record.id)};}
        case 'hlc.patientBackupExport': {
          const snapshot=store.snapshot(state,role,active._id,0,legacyProtocol?undefined:args[0]);
          return {format:'hlc-patient-backup',casId:cas,...snapshot,records:snapshot.records.filter(record=>!record.archived),retiredIds:snapshot.records.filter(record=>record.archived).map(record=>record.id)};
        }
        default:throw new Error('Unexpected raw patient RPC: '+name);
      }
    };
    const Meteor={user:()=>active,userId:()=>active?._id,callAsync:rpc,call:()=>{throw new Error('Unexpected legacy RPC');},Error:class extends Error{constructor(code,message){super(message);this.error=code;}}};
    const context=vm.createContext({...cryptoTools,...operations,...notifications,...followup,...closedTools,...privacy,pickGvpPatientFields,DEFAULT_GVP_PATIENT_SHARED_FIELDS,
      Meteor,EJSON:{stringify:JSON.stringify,parse:JSON.parse},PatientsCollection:patients,PatientReportDataCollection:reports,PatientNotificationsCollection:notices,
      readDevice:async id=>structuredClone(cache.get(id)),saveDevice:async(id,value)=>cache.set(id,structuredClone(value)),downloadFile:(name,value)=>downloads.push({name,value}),
      crypto:globalThis.crypto,structuredClone,navigator:{storage:{persist:async()=>true}},confirm:()=>true,alert:()=>{},console});
    vm.runInContext(source+'\nglobalThis.api={begin,initialize,unlock,getState,getGvpCodes,invoke,refresh,reloadPatientForMerge,setPatientMergeActive,withPatientSaving,exportBackup,restoreBackup,downloadCurrentBackup,inspectBackupFile,importPreparedBackup,cancelBackupImport,changeBackupPassword,revealBackupRecoveryCode,archiveClosedPatients};',context);
    return {api:context.api,patients,reports,notices,cache,Meteor,
      pauseNextCommit:()=>{let started,release;const entered=new Promise(resolve=>started=resolve),wait=new Promise(resolve=>release=resolve);commitGate={started,wait};return {entered,release};},failCommit:()=>{failCommit=true;},loseResponse:()=>{loseResponse=true;},failDownload:()=>{failDownload=true;},failImportAfter:n=>{failImportAt=n;},losePasswordResponse:()=>{losePasswordResponse=true;},failNextCommand:()=>{failCommand=true;},failNextArchiveDatabase:()=>{failArchiveDatabase=true;},switchUser:async user=>{active=user;await context.api.begin(user);}};
  }
  return {client,code,key,store,members,cas,downloads,database,requests};
}
const add=(api,record)=>api.invoke('applyPatientChanges',[{upserts:[record],removedIds:[]}]);
test('GVP sees pending notes immediately, after refresh and reload, including archived discharged patients',async t=>{
  for(const status of ['Ricoverato','Dimesso']) {
    const f=await setup(t,{closedPatientStorage:true}),a=f.client();
    await a.api.begin(f.members[0]);await a.api.unlock(f.code);
    await add(a.api,{id:'p1',firstName:'Paziente fittizio',lastName:'Prova',presidentId:f.cas,status,gvpIds:['gvp1']});
    const g=f.client(f.members[2]);await g.api.begin(f.members[2]);await g.api.unlock(f.code);
    const note=await g.api.invoke('addPatientNote',['p1','Nota immediata riservata']);
    assert.ok(note.id);assert.equal(note.pendingSync,true);
    assert.equal(g.patients.data.get('p1').gvpNotes[0].text,'Nota immediata riservata');
    assert.equal((await g.api.invoke('getPatientDetails',['p1'])).gvpNotes[0].pendingSync,true);
    assert.equal((await f.store.read(f.cas)).commands.length,1);
    assert.ok(!JSON.stringify(g.cache.get('gvp1')).includes('Nota immediata riservata'));
    await g.api.refresh();await g.api.refresh();
    assert.equal(g.patients.data.get('p1').gvpNotes.length,1);
    const resumed=f.client(f.members[2],g.cache);await resumed.api.begin(f.members[2]);
    assert.equal(resumed.api.getState().phase,'ready');
    assert.equal(resumed.patients.data.get('p1').gvpNotes[0].id,note.id);
    const secondDevice=f.client(f.members[2]);await secondDevice.api.begin(f.members[2]);await secondDevice.api.unlock(f.code);
    assert.equal(secondDevice.patients.data.get('p1').gvpNotes[0].id,note.id);
    await a.api.refresh();await resumed.api.refresh();
    const saved=resumed.patients.data.get('p1').gvpNotes;
    assert.equal(saved.length,1);assert.equal(saved[0].id,note.id);
    assert.equal(new Date(saved[0].createdAt).toISOString(),new Date(note.createdAt).toISOString());
    assert.equal(saved[0].pendingSync,undefined);
    assert.equal((await f.store.read(f.cas)).commands.length,0);
    if(status==='Dimesso')assert.equal(f.database.get('p1').gvpNotes[0].id,note.id);
    await resumed.api.refresh();assert.equal(resumed.patients.data.get('p1').gvpNotes.length,1);
  }
});

test('GVP can edit and delete queued notes before CAS synchronization without resurrecting or duplicating them',async t=>{
  const f=await setup(t,{closedPatientStorage:true}),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'p1',presidentId:f.cas,status:'Dimesso',gvpIds:['gvp1']});
  const g=f.client(f.members[2]);await g.api.begin(f.members[2]);await g.api.unlock(f.code);
  const first=await g.api.invoke('addPatientNote',['p1','Prima versione']);
  await g.api.invoke('updatePatientNote',['p1',first.id,'Versione corretta']);
  assert.equal(g.patients.data.get('p1').gvpNotes.length,1);
  assert.equal(g.patients.data.get('p1').gvpNotes[0].text,'Versione corretta');
  const second=await g.api.invoke('addPatientNote',['p1','Da eliminare']);
  await g.api.invoke('deletePatientNote',['p1',second.id]);
  assert.equal(g.patients.data.get('p1').gvpNotes.length,1);
  await assert.rejects(g.api.invoke('updatePatientNote',['p1','nota-altrui','Vietato']),/soltanto le tue/);
  const resumed=f.client(f.members[2],g.cache);await resumed.api.begin(f.members[2]);
  assert.equal(resumed.patients.data.get('p1').gvpNotes[0].text,'Versione corretta');
  await a.api.refresh();await resumed.api.refresh();
  assert.equal(f.database.get('p1').gvpNotes.length,1);
  assert.equal(f.database.get('p1').gvpNotes[0].id,first.id);
  assert.equal(f.database.get('p1').gvpNotes[0].text,'Versione corretta');
  assert.equal(resumed.patients.data.get('p1').gvpNotes[0].pendingSync,undefined);
});

test('unsent GVP note remains encrypted and visible after reload and is sent only once on retry',async t=>{
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'p1',presidentId:f.cas,status:'Ricoverato',gvpIds:['gvp1']});
  const g=f.client(f.members[2]);await g.api.begin(f.members[2]);await g.api.unlock(f.code);
  g.failNextCommand();await assert.rejects(g.api.invoke('addPatientNote',['p1','Testo offline privato']),/offline/);
  assert.equal(g.patients.data.get('p1').gvpNotes[0].text,'Testo offline privato');
  assert.ok(g.cache.get('gvp1').gvpPending);
  assert.ok(!JSON.stringify(g.cache.get('gvp1')).includes('Testo offline privato'));
  const resumed=f.client(f.members[2],g.cache);await resumed.api.begin(f.members[2]);
  assert.equal(resumed.patients.data.get('p1').gvpNotes[0].text,'Testo offline privato');
  assert.equal(resumed.patients.data.get('p1').gvpNotes[0].pendingSync,true);
  assert.equal(resumed.cache.get('gvp1').gvpPending,null);
  assert.equal((await f.store.read(f.cas)).commands.length,1);
  await a.api.refresh();await resumed.api.refresh();
  assert.equal(resumed.patients.data.get('p1').gvpNotes.length,1);
  assert.equal(resumed.patients.data.get('p1').gvpNotes[0].pendingSync,undefined);
});

test('startup modal states, two-device sync, GVP least privilege and encrypted local copy',async t=>{
  const f=await setup(t),a=f.client(),b=f.client(f.members[1]);
  const task=a.api.begin(f.members[0]);assert.equal(a.api.getState().phase,'loading');await task;
  assert.equal(a.api.getState().phase,'unlock');await a.api.unlock(f.code);assert.equal(a.api.getState().phase,'ready');
  await add(a.api,{id:'p1',firstName:'Riservato',lastName:'Rossi',presidentId:f.cas,status:'Ricoverato',casIds:['cas2'],gvpIds:['gvp1'],casNotes:[{id:'secret',text:'Solo CAS'}]});
  await b.api.begin(f.members[1]);await b.api.unlock(f.code);
  assert.equal(b.patients.data.get('p1').firstName,'Riservato');
  const g=f.client(f.members[2]);await g.api.begin(f.members[2]);await g.api.unlock(f.code);
  assert.equal(g.api.getState().phase,'ready');assert.equal(g.patients.data.get('p1').casNotes,undefined);
  await g.api.invoke('addPatientNote',['p1','Messaggio riservato GVP']);await a.api.refresh();await g.api.refresh();
  assert.equal(a.patients.data.get('p1').gvpNotes[0].text,'Messaggio riservato GVP');
  assert.equal(g.patients.data.get('p1').gvpNotes.length,1);
  assert.ok(a.notices.find().fetch().some(n=>n.type==='patient-note'));
  const cached=a.cache.get(f.members[0]._id);
  assert.ok(!JSON.stringify(cached).includes('Riservato'));assert.ok(!JSON.stringify(cached).includes('Solo CAS'));
  assert.equal(cached.key.extractable,false);
  const restarted=f.client(f.members[0],a.cache);await restarted.api.begin(f.members[0]);
  assert.equal(restarted.api.getState().phase,'ready');assert.equal(restarted.patients.data.get('p1').firstName,'Riservato');
  await a.switchUser({_id:'admin',profile:{role:'Admin'}});assert.equal(a.patients.data.size,0);assert.equal(a.notices.data.size,0);
});
test('failed save survives reload; lost response is idempotent; stale edits are rejected',async t=>{
  const f=await setup(t),a=f.client(),b=f.client(f.members[1]);await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  a.failCommit();await assert.rejects(add(a.api,{id:'p1',firstName:'Da recuperare',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:[]}),/Offline/);
  assert.ok(a.cache.get(f.members[0]._id).pending);
  const restored=f.client(f.members[0],a.cache);await restored.api.begin(f.members[0]);assert.equal(restored.patients.data.get('p1').firstName,'Da recuperare');
  await b.api.begin(f.members[1]);await b.api.unlock(f.code);const stale=b.patients.data.get('p1');
  restored.loseResponse();await assert.rejects(add(restored.api,{...restored.patients.data.get('p1'),firstName:'Risposta persa'}),/persa/);
  await restored.api.refresh();assert.equal(restored.patients.data.get('p1').firstName,'Risposta persa');
  await assert.rejects(add(b.api,{...stale,firstName:'Vecchio'}),/aggiornato/);
  assert.equal((await f.store.read(f.cas)).records.p1.version,2);
});
test('encrypted file recovery restores a deleted patient without resetting its version',async t=>{
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'p1',firstName:'Recupero',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:[]});
  await a.api.exportBackup();const backup=f.downloads.at(-1).value;
  await a.api.invoke('applyPatientChanges',[{upserts:[],removedIds:['p1']}]);assert.equal(a.patients.data.has('p1'),false);
  await a.api.restoreBackup({text:async()=>JSON.stringify(backup)});
  assert.equal(a.patients.data.get('p1').firstName,'Recupero');assert.equal((await f.store.read(f.cas)).records.p1.version,3);
});
test('President startup recovers a legacy database copy before opening the application',async t=>{
  const originals=[{_id:'p1',presidentId:'pres1',firstName:'Originale'},{_id:'p3',presidentId:'pres1',firstName:'Da recuperare'}];
  const f=await setup(t,{legacyOriginals:originals,databaseRecords:[{...originals[0],firstName:'Già aggiornato'}]});
  const cas=f.client(f.members[1]);await cas.api.begin(f.members[1]);await cas.api.unlock(f.code);
  assert.equal(cas.api.getState().phase,'waiting');assert.equal(f.database.has('p3'),false);
  const president=f.client();await president.api.begin(f.members[0]);await president.api.unlock(f.code);
  assert.equal(president.api.getState().phase,'ready');
  assert.equal(f.database.get('p1').firstName,'Già aggiornato');assert.equal(f.database.get('p3').firstName,'Da recuperare');
  assert.equal((await f.store.read(f.cas)).databaseOriginalsRetained,true);
  await cas.api.refresh();assert.equal(cas.api.getState().phase,'ready');
});
test('Backup page download reads the latest server version without synchronizing or changing data',async t=>{
  const f=await setup(t);
  const a=f.client(),b=f.client(f.members[1]);await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'p1',firstName:'Prima versione',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:[]});
  await b.api.begin(f.members[1]);await b.api.unlock(f.code);
  await add(a.api,{...a.patients.data.get('p1'),firstName:'Versione aggiornata'});
  assert.equal(b.patients.data.get('p1').firstName,'Prima versione');
  const before=JSON.stringify(await f.store.read(f.cas));
  const result=await b.api.downloadCurrentBackup();assert.equal(result.patientCount,1);
  const backup=f.downloads.at(-1).value,record=backup.records.find(r=>r.id==='p1');
  const patient=JSON.parse(await cryptoTools.decrypt(f.key,record.box,`hlc-patients:1:${f.cas}:p1:${record.version}:cas`));
  assert.equal(patient.firstName,'Versione aggiornata');
  assert.equal(JSON.stringify(await f.store.read(f.cas)),before);
  const count=f.downloads.length;b.failDownload();await assert.rejects(b.api.downloadCurrentBackup(),/non disponibile/);
  assert.equal(f.downloads.length,count);
});
test('Backup page refuses an updated download while a local save is still pending',async t=>{
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  a.failCommit();await assert.rejects(add(a.api,{id:'p1',firstName:'In attesa',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:[]}),/Offline/);
  const before=JSON.stringify(await f.store.read(f.cas));
  await assert.rejects(a.api.downloadCurrentBackup(),/attesa di salvataggio/);
  assert.equal(f.downloads.length,0);assert.equal(JSON.stringify(await f.store.read(f.cas)),before);
});
const backupFile=value=>({name:'copia.json',size:Buffer.byteLength(JSON.stringify(value)),text:async()=>JSON.stringify(value)});
async function sourceBackup(t,count=2) {
  const f=await setup(t),client=f.client();await client.api.begin(f.members[0]);await client.api.unlock(f.code);
  await client.api.invoke('applyPatientChanges',[{upserts:Array.from({length:count},(_,i)=>({id:'patient'+i,firstName:'Copia '+i,presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:[]})),removedIds:[]}]);
  await client.api.downloadCurrentBackup();return {...f,client,backup:f.downloads.at(-1).value};
}
test('backup preview is read only; President confirmation adds missing patients without overwrites',async t=>{
  const src=await sourceBackup(t),dst=await setup(t,{code:src.code});
  const client=dst.client();await client.api.begin(dst.members[0]);await client.api.unlock(dst.code);
  await add(client.api,{id:'patient0',firstName:'Versione attuale',presidentId:dst.cas,status:'Ricoverato',casIds:[],gvpIds:[]});
  const before=JSON.stringify(await dst.store.read(dst.cas)),preview=await client.api.inspectBackupFile(backupFile(src.backup));
  assert.equal(preview.newCount,1);assert.equal(preview.existingCount,1);assert.equal(JSON.stringify(await dst.store.read(dst.cas)),before);
  const result=await client.api.importPreparedBackup(preview.ticket);assert.equal(result.added,1);
  assert.equal(client.patients.data.get('patient0').firstName,'Versione attuale');assert.equal(client.patients.data.get('patient1').firstName,'Copia 1');
  assert.equal(dst.database.size,0);
  await assert.rejects(client.api.importPreparedBackup(preview.ticket),/anteprima|Anteprima/);
});
test('invalid, foreign, corrupt and duplicate backup files never change the archive',async t=>{
  const src=await sourceBackup(t),dst=await setup(t,{code:src.code}),client=dst.client();await client.api.begin(dst.members[0]);await client.api.unlock(dst.code);
  const before=JSON.stringify(await dst.store.read(dst.cas));
  await assert.rejects(client.api.inspectBackupFile({text:async()=>'{'}),/JSON valido/);
  await assert.rejects(client.api.inspectBackupFile(backupFile({...src.backup,casId:'other'})),/compatibile/);
  await assert.rejects(client.api.inspectBackupFile(backupFile({...src.backup,records:[src.backup.records[0],src.backup.records[0]]})),/duplicate/);
  const damaged=structuredClone(src.backup);damaged.records[1].box.data=(damaged.records[1].box.data[0]==='A'?'B':'A')+damaged.records[1].box.data.slice(1);
  await assert.rejects(client.api.inspectBackupFile(backupFile(damaged)),/danneggiato/);
  const wrongKey=await setup(t),wrongClient=wrongKey.client();await wrongClient.api.begin(wrongKey.members[0]);await wrongClient.api.unlock(wrongKey.code);
  await assert.rejects(wrongClient.api.inspectBackupFile(backupFile(src.backup)),/codice del CAS diverso/);
  assert.equal(JSON.stringify(await dst.store.read(dst.cas)),before);
});
test('cancellation and concurrent additions preserve current patients',async t=>{
  const src=await sourceBackup(t),dst=await setup(t,{code:src.code}),client=dst.client();await client.api.begin(dst.members[0]);await client.api.unlock(dst.code);
  const cancelled=await client.api.inspectBackupFile(backupFile(src.backup));client.api.cancelBackupImport();
  await assert.rejects(client.api.importPreparedBackup(cancelled.ticket),/anteprima|Anteprima/);
  const preview=await client.api.inspectBackupFile(backupFile(src.backup));
  await add(client.api,{id:'patient0',firstName:'Creato dopo anteprima',presidentId:dst.cas,status:'Ricoverato',casIds:[],gvpIds:[]});
  const result=await client.api.importPreparedBackup(preview.ticket);assert.equal(result.added,1);assert.equal(result.skipped,1);
  assert.equal(client.patients.data.get('patient0').firstName,'Creato dopo anteprima');
});
test('interrupted multi-batch imports can retry safely without duplicates or overwrites',async t=>{
  const src=await sourceBackup(t,51),dst=await setup(t,{code:src.code}),client=dst.client();await client.api.begin(dst.members[0]);await client.api.unlock(dst.code);
  const preview=await client.api.inspectBackupFile(backupFile(src.backup));client.failImportAfter(1);
  await assert.rejects(client.api.importPreparedBackup(preview.ticket),/Alcune schede/);
  assert.equal(Object.keys((await dst.store.read(dst.cas)).records).length,50);
  const result=await client.api.importPreparedBackup(preview.ticket);assert.equal(result.added,1);assert.equal(result.skipped,50);
  const records=Object.values((await dst.store.read(dst.cas)).records);
  assert.equal(records.length,51);assert.ok(records.every(record=>record.version===1));
});
test('President chooses a password at initialization; password and recovery code both open the same archive',async t=>{
  const f=await setup(t,{emptyArchive:true}),a=f.client(),password='Password iniziale di prova 2026!';
  await a.api.begin(f.members[0]);assert.equal(a.api.getState().phase,'initialize');
  await a.api.initialize(f.code,password);assert.equal(a.api.getState().phase,'migration');
  assert.equal((await f.store.read(f.cas)).passwordAccess.version,1);
  const b=f.client();await b.api.begin(f.members[0]);await b.api.unlock('Password sbagliata di prova');
  assert.equal(b.api.getState().phase,'unlock');
  await b.api.unlock(password);assert.equal(b.api.getState().phase,'migration');
  const recovery=f.client();await recovery.api.begin(f.members[0]);await recovery.api.unlock(f.code);
  assert.equal(recovery.api.getState().phase,'migration');
  const sent=JSON.stringify(f.requests);assert.ok(!sent.includes(password));assert.ok(!sent.includes(f.code));
});
test('adding and changing a password preserves patient ciphertext, legacy files and authorized devices',async t=>{
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'p1',firstName:'Invariato',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:[]});
  await a.api.downloadCurrentBackup();const legacyFile=f.downloads.at(-1).value;
  const before=JSON.stringify((await f.store.read(f.cas)).records);
  const first='Prima password dedicata 2026!',second='Seconda password dedicata 2027!';
  await a.api.changeBackupPassword(f.code,first);
  assert.equal(a.api.getState().status.passwordAccess.version,1);
  await a.api.downloadCurrentBackup();const passwordFile=f.downloads.at(-1).value;
  await a.api.changeBackupPassword(first,second);
  assert.equal(JSON.stringify((await f.store.read(f.cas)).records),before);
  assert.equal((await f.store.read(f.cas)).passwordAccess.version,2);
  const fresh=f.client();await fresh.api.begin(f.members[0]);await fresh.api.unlock(first);assert.equal(fresh.api.getState().phase,'unlock');
  await fresh.api.unlock(second);assert.equal(fresh.api.getState().phase,'ready');
  assert.equal(fresh.patients.data.get('p1').firstName,'Invariato');
  const cached=f.client(f.members[0],a.cache);await cached.api.begin(f.members[0]);assert.equal(cached.api.getState().phase,'ready');
  const imported=await fresh.api.inspectBackupFile(backupFile(legacyFile));assert.equal(imported.existingCount,1);
  assert.equal(await cryptoTools.openPasswordAccess(first,passwordFile.passwordAccess,f.cas),f.code);
  assert.equal((await fresh.api.inspectBackupFile(backupFile(passwordFile))).existingCount,1);
  const recovery=f.client();await recovery.api.begin(f.members[0]);await recovery.api.unlock(f.code);assert.equal(recovery.api.getState().phase,'ready');
  const sent=JSON.stringify(f.requests);for(const secret of [f.code,first,second])assert.ok(!sent.includes(secret));
});
test('incorrect credentials cannot change the backup password and a lost response does not double-save',async t=>{
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  const first='Una password lunga di prova 27!',next='Un’altra password lunga di prova 28!';
  await a.api.changeBackupPassword(f.code,first);const before=JSON.stringify(await f.store.read(f.cas));
  await assert.rejects(a.api.changeBackupPassword('Password errata',next),/non corretta/);
  await assert.rejects(a.api.changeBackupPassword(cryptoTools.createCode(),next,{useRecoveryCode:true}),/non corrisponde/);
  assert.equal(JSON.stringify(await f.store.read(f.cas)),before);
  a.losePasswordResponse();await a.api.changeBackupPassword(first,next);
  assert.equal((await f.store.read(f.cas)).passwordAccess.version,2);
  await a.api.changeBackupPassword(f.code,first,{useRecoveryCode:true});
  assert.equal((await f.store.read(f.cas)).passwordAccess.version,3);
  const secretary=f.client(f.members[1]);await secretary.api.begin(f.members[1]);await secretary.api.unlock(first);
  await assert.rejects(secretary.api.changeBackupPassword(first,next),/Solo il Presidente/);
});

test('President reads the recovery code locally with the backup password without changing or transmitting it',async t=>{
  const f=await setup(t),a=f.client(),password='Password recupero di prova 27!';
  await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await assert.rejects(a.api.revealBackupRecoveryCode(password),/Imposta prima/);
  await a.api.changeBackupPassword(f.code,password);
  const before=JSON.stringify(await f.store.read(f.cas)),cached=JSON.stringify(a.cache.get(f.members[0]._id)),offset=f.requests.length;
  await assert.rejects(a.api.revealBackupRecoveryCode('Password errata'),/non corretta/);
  assert.equal(await a.api.revealBackupRecoveryCode(password),f.code);
  assert.equal(JSON.stringify(await f.store.read(f.cas)),before);
  assert.equal(JSON.stringify(a.cache.get(f.members[0]._id)),cached);
  assert.ok(f.requests.slice(offset).every(request=>request.name==='hlc.patientBackupStatus' && request.args.length===0));
  const sent=JSON.stringify(f.requests);assert.ok(!sent.includes(password));assert.ok(!sent.includes(f.code));
});

test('recovery code display rejects secretary, CAS, GVP and Admin accounts',async t=>{
  const f=await setup(t),a=f.client(),password='Password recupero di prova 27!';
  await a.api.begin(f.members[0]);await a.api.unlock(f.code);await a.api.changeBackupPassword(f.code,password);
  for(const account of [f.members[1],{...f.members[1],profile:{...f.members[1].profile,isSecretary:true}},f.members[2],{_id:'admin',profile:{role:'Admin'}}]) {
    const client=f.client(account);await client.api.begin(account);
    if(account.profile.role==='CAS')await client.api.unlock(password);
    await assert.rejects(client.api.revealBackupRecoveryCode(password),/Solo il Presidente/);
  }
});

test('changing session while the recovery code is being read prevents its disclosure',async t=>{
  const f=await setup(t),a=f.client(),password='Password recupero di prova 27!';
  await a.api.begin(f.members[0]);await a.api.unlock(f.code);await a.api.changeBackupPassword(f.code,password);
  const offset=f.requests.length;
  const reading=assert.rejects(a.api.revealBackupRecoveryCode(password),/sessione è cambiata/);
  while(f.requests.length===offset)await new Promise(resolve=>setImmediate(resolve));
  const switching=a.switchUser({_id:'admin',profile:{role:'Admin'}});
  await reading;await switching;
});

test('GVP loads the complete encrypted backup with the CAS password and publishes only assigned shared fields',async t=>{
  const f=await setup(t,{sharedFields:['firstName','lastName','status']}),a=f.client(),password='Password condivisa CAS 27!';
  await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await a.api.changeBackupPassword(f.code,password);
  await add(a.api,{id:'assigned',firstName:'Visibile',lastName:'Uno',presidentId:f.cas,status:'Ricoverato',casIds:['cas2'],gvpIds:['gvp1'],details:{healthProblems:'Campo non condiviso'},casNotes:[{id:'secret',text:'Nota solo CAS'}]});
  await add(a.api,{id:'other',firstName:'Non assegnato',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:[]});
  await add(a.api,{id:'followup',firstName:'Follow up',presidentId:f.cas,status:'Dimesso',followUpEnabled:true,casIds:[],gvpIds:['gvp1']});
  const g=f.client(f.members[2]);await g.api.begin(f.members[2]);await g.api.unlock(password);
  assert.equal(g.api.getState().phase,'ready');assert.equal(g.api.getState().status.role,'GVP');assert.equal(g.api.getState().status.canWrite,false);
  const cached=g.cache.get('gvp1');
  assert.equal(cached.archiveMode,'cas');assert.equal(Object.keys(cached.records).length,3);assert.equal(cached.key.extractable,false);
  for(const name of ['Visibile','Non assegnato','Nota solo CAS',password,f.code])assert.ok(!JSON.stringify(cached).includes(name));
  assert.deepEqual([...g.patients.data.keys()],['assigned']);assert.deepEqual([...g.reports.data.keys()],['assigned']);
  const patient=await g.api.invoke('getPatientDetails',['assigned']);
  assert.equal(patient.firstName,'Visibile');assert.equal(patient.details,undefined);assert.equal(patient.casNotes,undefined);
  await assert.rejects(g.api.invoke('getPatientDetails',['other']),/non disponibile/);
  await assert.rejects(g.api.invoke('getPatientDetails',['followup']),/non disponibile/);
  await assert.rejects(g.api.invoke('addPatientCasNote',['assigned','Non consentita']),/non autorizzata/);
  await assert.rejects(add(g.api,{id:'new',firstName:'Non consentito',presidentId:f.cas,casIds:[],gvpIds:[]}),/Non puoi modificare/);
  assert.ok([...g.notices.data.values()].every(notice=>notice.recipientId==='gvp1' && notice.patientId==='assigned'));
  const resumed=f.client(f.members[2],g.cache);await resumed.api.begin(f.members[2]);
  assert.equal(resumed.api.getState().phase,'ready');assert.deepEqual([...resumed.patients.data.keys()],['assigned']);
  await g.api.exportBackup();const backup=f.downloads.at(-1).value;
  assert.equal(backup.archiveMode,'cas');assert.equal(backup.records.length,3);
  const other=backup.records.find(record=>record.id==='other');
  assert.equal(JSON.parse(await cryptoTools.decrypt(f.key,other.box,'hlc-patients:1:'+f.cas+':other:'+other.version+':cas')).firstName,'Non assegnato');
  const recovery=f.client(f.members[2]);await recovery.api.begin(f.members[2]);await recovery.api.unlock(f.code);
  assert.equal(recovery.api.getState().phase,'ready');assert.deepEqual([...recovery.patients.data.keys()],['assigned']);
});

test('GVP assignment and sharing changes also filter details, reports and cached-device reloads',async t=>{
  const options={sharedFields:['firstName','lastName','details.healthProblems']},f=await setup(t,options),a=f.client();
  await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'p1',firstName:'Assegnato',lastName:'Prova',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpId:'gvp1',details:{healthProblems:'Condiviso inizialmente'}});
  const g=f.client(f.members[2]);await g.api.begin(f.members[2]);await g.api.unlock(f.code);
  assert.equal(g.patients.data.get('p1').details.healthProblems,'Condiviso inizialmente');
  const revision=g.cache.get('gvp1').revision;
  options.sharedFields=['lastName'];await g.api.refresh();
  assert.equal(g.cache.get('gvp1').revision,revision);
  assert.equal(g.patients.data.get('p1').firstName,undefined);assert.equal(g.patients.data.get('p1').details,undefined);
  assert.equal((await g.api.invoke('getPatientDetails',['p1'])).firstName,undefined);
  await a.api.refresh();
  await add(a.api,{...a.patients.data.get('p1'),gvpId:'',gvpIds:[]});await g.api.refresh();
  assert.equal(Object.keys(g.cache.get('gvp1').records).length,1);assert.equal(g.patients.data.size,0);assert.equal(g.reports.data.size,0);
  await assert.rejects(g.api.invoke('getPatientDetails',['p1']),/non disponibile/);
  const resumed=f.client(f.members[2],g.cache);await resumed.api.begin(f.members[2]);
  assert.equal(resumed.patients.data.size,0);assert.equal(resumed.reports.data.size,0);
});

test('switching a legacy GVP cache to the CAS password preserves pending notes until synchronization',async t=>{
  const f=await setup(t),a=f.client(),password='Password nuovo accesso CAS 27!';
  await a.api.begin(f.members[0]);await a.api.unlock(f.code);await a.api.changeBackupPassword(f.code,password);
  await add(a.api,{id:'p1',firstName:'Note da conservare',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:['gvp1']});
  const legacy=f.client(f.members[2],new Map(),{legacyProtocol:true});
  await legacy.api.begin(f.members[2]);await legacy.api.unlock(a.api.getGvpCodes()[0].code);
  assert.equal(legacy.api.getState().phase,'ready');
  legacy.failNextCommand();await assert.rejects(legacy.api.invoke('addPatientNote',['p1','Nota rimasta offline']),/offline/);
  const old=JSON.stringify(legacy.cache.get('gvp1'));assert.ok(legacy.cache.get('gvp1').gvpPending);
  const updated=f.client(f.members[2],legacy.cache);await updated.api.begin(f.members[2]);
  assert.equal(updated.api.getState().phase,'unlock');assert.equal(JSON.stringify(legacy.cache.get('gvp1')),old);
  await updated.api.unlock('Password errata');assert.equal(updated.api.getState().phase,'unlock');
  assert.equal(JSON.stringify(legacy.cache.get('gvp1')),old);
  await updated.api.unlock(password);assert.equal(updated.api.getState().phase,'ready');
  assert.equal(updated.cache.get('gvp1').archiveMode,'cas');assert.equal(updated.cache.get('gvp1').gvpPending,null);
  await a.api.refresh();await updated.api.refresh();await a.api.refresh();
  assert.equal(a.patients.data.get('p1').gvpNotes.filter(note=>note.text==='Nota rimasta offline').length,1);
  assert.equal(updated.patients.data.get('p1').gvpNotes[0].text,'Nota rimasta offline');
  assert.equal((await f.store.read(f.cas)).commands.length,0);
});

test('closing a patient stores only the three masked identity fields in DB and preserves reports without encrypted copies',async t=>{
  const f=await setup(t,{closedPatientStorage:true}),a=f.client();
  await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'p1',firstName:'Nome privato',lastName:'Cognome privato',presidentId:f.cas,status:'Ricoverato',admissionDate:'2026-05-12',
    casIds:['cas2'],gvpIds:['gvp1'],details:{maidenName:'Nubile privato',patientPhone:'012345',healthProblems:'Dato mantenuto'},casNotes:[{id:'note',text:'Nota da mantenere'}]});
  await a.api.downloadCurrentBackup();const oldFile=f.downloads.at(-1).value;
  const stale=f.client();await stale.api.begin(f.members[0]);await stale.api.unlock(f.code);
  await add(a.api,{...a.patients.data.get('p1'),status:'Dimesso'});
  const saved=f.database.get('p1'),state=await f.store.read(f.cas),cached=a.cache.get(f.members[0]._id);
  assert.equal(saved.firstName,'********');assert.equal(saved.lastName,'********');assert.equal(saved.details.maidenName,'********');
  assert.equal(saved.details.patientPhone,'012345');assert.equal(saved.details.healthProblems,'Dato mantenuto');assert.equal(saved.casNotes[0].text,'Nota da mantenere');
  assert.ok(saved.changeHistory.filter(entry=>['firstName','lastName','details.maidenName'].includes(entry.field)).every(entry=>entry.oldValue==='********' && entry.newValue==='********'));
  assert.equal(state.records.p1.archived,true);assert.equal(state.records.p1.box,undefined);assert.equal(cached.records.p1.box,undefined);
  for(const historic of cached.history || [])assert.equal(historic.records.p1,undefined);
  for(const revision of await f.store.history(f.cas))assert.equal((await f.store.history(f.cas,revision)).records.p1?.box,undefined);
  const {buildActivityReport}=await import('../imports/api/activityReports.js');
  const report=buildActivityReport({patients:[...a.reports.data.values()],presidentId:f.cas,year:'2026'});
  assert.equal(report.totals.total,1);assert.equal(report.totals.discharged,1);
  await a.api.downloadCurrentBackup();assert.equal(f.downloads.at(-1).value.records.length,0);
  assert.equal((await a.api.inspectBackupFile(backupFile(oldFile))).newCount,0);
  await a.api.restoreBackup(backupFile(oldFile));assert.equal(f.database.get('p1').firstName,'********');
  await stale.api.restoreBackup(backupFile(oldFile));assert.equal(stale.api.getState().pending,false);
  assert.equal(f.database.get('p1').firstName,'********');
  const resumed=f.client(f.members[0],a.cache);await resumed.api.begin(f.members[0]);
  assert.equal(resumed.api.getState().phase,'ready');assert.equal(resumed.patients.data.get('p1').firstName,'********');assert.equal(resumed.reports.data.size,1);
  const legacyCache=new Map(a.cache),oldDevice=structuredClone(legacyCache.get(f.members[0]._id));
  delete oldDevice.records.p1;oldDevice.history=[{revision:1,records:{p1:oldFile.records[0]}}];legacyCache.set(f.members[0]._id,oldDevice);
  const upgraded=f.client(f.members[0],legacyCache);await upgraded.api.begin(f.members[0]);
  assert.equal(upgraded.cache.get(f.members[0]._id).history[0].records.p1,undefined);
  assert.equal(upgraded.patients.data.get('p1').firstName,'********');
  const g=f.client(f.members[2]);await g.api.begin(f.members[2]);await g.api.unlock(f.code);
  assert.equal(g.patients.data.get('p1').firstName,'********');assert.equal(g.patients.data.get('p1').casNotes,undefined);
  await g.api.invoke('addPatientNote',['p1','Nota dopo dimissione']);await a.api.refresh();await g.api.refresh();
  assert.equal(f.database.get('p1').gvpNotes[0].text,'Nota dopo dimissione');
  assert.equal((await f.store.read(f.cas)).records.p1.box,undefined);assert.equal(g.reports.data.size,1);
  await a.api.invoke('applyPatientChanges',[{upserts:[],removedIds:['p1']}]);
  assert.equal(a.reports.data.size,0);assert.equal(f.database.get('p1').__patientArchive.deleted,true);
});

test('archive DB failures and lost responses retain pending data and recover without duplicate cases',async t=>{
  for(const failure of ['database','response']) {
    const f=await setup(t,{closedPatientStorage:true}),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
    await add(a.api,{id:'p1',firstName:'Conservare fino al salvataggio',lastName:'Prova',presidentId:f.cas,status:'Ricoverato',casIds:[],gvpIds:[]});
    const oldBox=(await f.store.read(f.cas)).records.p1.box.data;
    if(failure==='database')a.failNextArchiveDatabase();else a.loseResponse();
    await assert.rejects(add(a.api,{...a.patients.data.get('p1'),status:'Deceduto'}),/Database|persa/);
    assert.ok(a.cache.get(f.members[0]._id).pending.changes.archives[0].box);
    if(failure==='database'){assert.equal((await f.store.read(f.cas)).records.p1.box.data,oldBox);assert.equal(f.database.size,0);}
    await a.api.refresh();assert.equal(a.api.getState().pending,false);assert.equal(a.reports.data.size,1);
    assert.equal(f.database.get('p1').firstName,'********');assert.equal((await f.store.read(f.cas)).records.p1.box,undefined);
  }
});

test('follow up and internal transfers remain in encrypted backup until the actual masking rule applies',async t=>{
  const f=await setup(t,{closedPatientStorage:true}),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'follow',firstName:'Follow',lastName:'Up',presidentId:f.cas,status:'Dimesso',followUpEnabled:true,casIds:[],gvpIds:[]});
  await add(a.api,{id:'internal',firstName:'Interno',presidentId:f.cas,status:'Trasferito',departmentHistory:[{toDepartmentId:'ward2',external:false}],casIds:[],gvpIds:[]});
  assert.equal(f.database.size,0);assert.ok((await f.store.read(f.cas)).records.follow.box);assert.ok((await f.store.read(f.cas)).records.internal.box);
  await a.api.invoke('stopPatientFollowUp',['follow']);
  assert.equal(f.database.get('follow').firstName,'********');assert.ok((await f.store.read(f.cas)).records.internal.box);
});

test('existing closed cases wait for explicit President conversion and permission sync does not archive them',async t=>{
  const options={closedPatientStorage:false},f=await setup(t,options),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'old',firstName:'Vecchio nome',lastName:'Vecchio cognome',presidentId:f.cas,status:'Deceduto',casIds:[],gvpIds:[]});
  options.closedPatientStorage=true;f.members[1].username='CAS modificato';await a.api.refresh();
  const fresh=f.client(f.members[0],a.cache);await fresh.api.begin(f.members[0]);
  assert.equal(fresh.api.getState().closedCandidateCount,1);assert.equal(f.database.size,0);assert.ok((await f.store.read(f.cas)).records.old.box);
  const denied=f.client(f.members[1]);await denied.api.begin(f.members[1]);await denied.api.unlock(f.code);
  await assert.rejects(denied.api.archiveClosedPatients(),/Presidente/);
  assert.equal((await fresh.api.archiveClosedPatients()).archived,1);
  assert.equal(fresh.api.getState().closedCandidateCount,0);assert.equal(f.database.get('old').firstName,'********');
});

test('importing an old file archives concluded cases without reintroducing identities into new encrypted backups',async t=>{
  const src=await setup(t),a=src.client();await a.api.begin(src.members[0]);await a.api.unlock(src.code);
  await add(a.api,{id:'old',firstName:'Nome del vecchio file',lastName:'Cognome del vecchio file',presidentId:src.cas,status:'Deceduto',casIds:[],gvpIds:[]});
  await a.api.exportBackup();const file=backupFile(src.downloads.at(-1).value);
  const dst=await setup(t,{code:src.code,closedPatientStorage:true}),b=dst.client();await b.api.begin(dst.members[0]);await b.api.unlock(dst.code);
  const preview=await b.api.inspectBackupFile(file);assert.equal(preview.closedCount,1);assert.equal(preview.newCount,1);
  assert.equal((await b.api.importPreparedBackup(preview.ticket)).added,1);
  assert.equal(dst.database.get('old').firstName,'********');assert.equal(b.reports.data.size,1);
  await b.api.exportBackup();assert.equal(dst.downloads.at(-1).value.records.length,0);
  assert.ok(!JSON.stringify(dst.requests).includes('Nome del vecchio file'));
});


test('patient merge reload: retains disjoint form edits across a stale save and preserves shared notes',async t=>{
  const {mergePatientDraft}=await import('../imports/patient-backup/patientMerge.js');
  const f=await setup(t),a=f.client(),b=f.client();
  for(const c of [a,b]){await c.api.begin(f.members[0]);await c.api.unlock(f.code);}
  await add(a.api,{id:'merge',firstName:'Nome fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato',notes:'Originale',details:{patientPhone:'111'}});
  await b.api.refresh();
  const base=await b.api.invoke('getPatientDetails',['merge']),draft={...base,details:{...base.details,patientPhone:'222'}};
  const first=await a.api.invoke('getPatientDetails',['merge']);await add(a.api,{...first,pathology:'Patologia remota'});
  await assert.rejects(add(b.api,draft),/Il paziente è stato aggiornato/);
  assert.equal(b.api.getState().pending,false);
  const latest=await b.api.reloadPatientForMerge('merge'),merged=mergePatientDraft(base,draft,latest);
  assert.equal(merged.conflicts.length,0);assert.equal(merged.patient.pathology,'Patologia remota');assert.equal(merged.patient.details.patientPhone,'222');
  await add(b.api,merged.patient);await a.api.refresh();
  assert.equal(a.patients.data.get('merge').details.patientPhone,'222');assert.equal(a.patients.data.get('merge').pathology,'Patologia remota');
});
test('patient merge reload: atomic simultaneous save keeps encrypted recovery until successful manual merge',async t=>{
  const {mergePatientDraft}=await import('../imports/patient-backup/patientMerge.js');
  const f=await setup(t),a=f.client(),b=f.client();
  for(const c of [a,b]){await c.api.begin(f.members[0]);await c.api.unlock(f.code);}
  await add(a.api,{id:'race',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato',notes:'Iniziale'});await b.api.refresh();
  const base=await b.api.invoke('getPatientDetails',['race']),draft={...base,notes:'Locale da mantenere'};
  const gate=b.pauseNextCommit(),saving=add(b.api,draft),rejected=assert.rejects(saving,error=>error.error==='backup-conflict');
  await gate.entered;const other=await a.api.invoke('getPatientDetails',['race']);await add(a.api,{...other,pathology:'Remota'});gate.release();await rejected;
  assert.equal(b.api.getState().phase,'conflict');assert.equal(b.api.getState().pending,true);
  b.api.setPatientMergeActive(true);assert.equal(b.api.getState().patientMergeActive,true);
  const latest=await b.api.reloadPatientForMerge('race');
  assert.equal(b.api.getState().phase,'ready');assert.equal(b.api.getState().pending,false);
  const device=b.cache.get(f.members[0]._id);assert.equal(device.mergeRecoveries.length,1);assert.ok(!JSON.stringify(device).includes('Locale da mantenere'));
  await b.api.exportBackup();assert.equal(f.downloads.at(-1).value.mergeRecoveries.length,1);
  const merged=mergePatientDraft(base,draft,latest);assert.equal(merged.conflicts.length,0);await add(b.api,merged.patient);
  assert.equal(b.cache.get(f.members[0]._id).mergeRecoveries.length,0);await a.api.refresh();assert.equal(a.patients.data.get('race').notes,draft.notes);assert.equal(a.patients.data.get('race').pathology,'Remota');
});
test('patient merge reload: a second remote edit blocks stale merged data again',async t=>{
  const f=await setup(t),a=f.client(),b=f.client();for(const c of [a,b]){await c.api.begin(f.members[0]);await c.api.unlock(f.code);}
  await add(a.api,{id:'again',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato'});await b.api.refresh();
  const latest=await b.api.reloadPatientForMerge('again');const other=await a.api.invoke('getPatientDetails',['again']);await add(a.api,{...other,notes:'Modifica successiva'});
  await assert.rejects(add(b.api,{...latest,pathology:'Locale'}),/Il paziente è stato aggiornato/);await a.api.refresh();assert.equal(a.patients.data.get('again').notes,'Modifica successiva');
});
test('patient merge reload: refuses concluded patients and GVP editing',async t=>{
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'closed-merge',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Dimesso',gvpIds:['gvp1']});
  await assert.rejects(a.api.reloadPatientForMerge('closed-merge'),/concluso|archiviato/);
  const g=f.client(f.members[2]);await g.api.begin(f.members[2]);await g.api.unlock(f.code);await assert.rejects(g.api.reloadPatientForMerge('closed-merge'),/Riapri il backup/);
});


test('automatic patient merge: stale form saves the union to a new encrypted backup with no modal',async t=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const f=await setup(t),a=f.client(),b=f.client();for(const c of [a,b]){await c.api.begin(f.members[0]);await c.api.unlock(f.code);}
  await add(a.api,{id:'auto',firstName:'Nome fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato',notes:'Originale',details:{patientPhone:'111'}});await b.api.refresh();
  const base=await b.api.invoke('getPatientDetails',['auto']),draft={...base,details:{...base.details,patientPhone:'222'}};
  const other=await a.api.invoke('getPatientDetails',['auto']);await add(a.api,{...other,notes:'Nota remota'});
  let attempts=0,reloads=0,dialogs=0;
  const saved=await b.api.withPatientSaving(()=>savePatientWithMerge({base,draft,save:async candidate=>{attempts++;assert.equal(b.api.getState().saving,true);await add(b.api,candidate);},reload:async id=>{reloads++;assert.equal(b.api.getState().saving,true);return b.api.reloadPatientForMerge(id);},onConflict:()=>dialogs++}));
  assert.equal(attempts,2);assert.equal(reloads,1);assert.equal(dialogs,0);assert.equal(b.api.getState().saving,false);assert.equal(saved.notes,'Nota remota');
  await a.api.refresh();const final=a.patients.data.get('auto');assert.equal(final.notes,'Nota remota');assert.equal(final.details.patientPhone,'222');assert.equal(final.__backupVersion,3);
  assert.ok(final.changeHistory.some(entry=>entry.field==='notes'));assert.ok(final.changeHistory.some(entry=>entry.field==='details.patientPhone'));
  assert.ok(!JSON.stringify(await f.store.read(f.cas)).includes('Nota remota'));
});
test('automatic patient merge: simultaneous independent writes retry without dropping encrypted recovery or asking reload',async t=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const f=await setup(t),a=f.client(),b=f.client();for(const c of [a,b]){await c.api.begin(f.members[0]);await c.api.unlock(f.code);}
  await add(a.api,{id:'auto-race',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato',notes:'Originale'});await b.api.refresh();
  const base=await b.api.invoke('getPatientDetails',['auto-race']),draft={...base,pathology:'Patologia locale'},gate=b.pauseNextCommit();let dialogs=0;
  const saving=b.api.withPatientSaving(()=>savePatientWithMerge({base,draft,save:candidate=>add(b.api,candidate),reload:id=>b.api.reloadPatientForMerge(id),onConflict:()=>dialogs++}));
  await gate.entered;const other=await a.api.invoke('getPatientDetails',['auto-race']);await add(a.api,{...other,notes:'Nota remota'});gate.release();await saving;
  assert.equal(dialogs,0);assert.equal(b.api.getState().phase,'ready');assert.equal(b.api.getState().pending,false);assert.equal(b.api.getState().saving,false);assert.equal(b.cache.get(f.members[0]._id).mergeRecoveries.length,0);
  await a.api.refresh();assert.equal(a.patients.data.get('auto-race').pathology,'Patologia locale');assert.equal(a.patients.data.get('auto-race').notes,'Nota remota');
});
test('automatic patient merge: a further concurrent remote edit is not treated as a local edit',async t=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const f=await setup(t),a=f.client(),b=f.client();for(const c of [a,b]){await c.api.begin(f.members[0]);await c.api.unlock(f.code);}
  await add(a.api,{id:'auto-again',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato',notes:'Originale'});await b.api.refresh();
  const base=await b.api.invoke('getPatientDetails',['auto-again']),draft={...base,pathology:'Locale'};
  await add(a.api,{...await a.api.invoke('getPatientDetails',['auto-again']),notes:'Remota 1'});let attempts=0;
  await savePatientWithMerge({base,draft,save:async candidate=>{attempts++;if(attempts===2)await add(a.api,{...await a.api.invoke('getPatientDetails',['auto-again']),notes:'Remota 2'});return add(b.api,candidate);},reload:id=>b.api.reloadPatientForMerge(id),onConflict:()=>assert.fail('Independent edits must not open modal')});
  assert.equal(attempts,3);await a.api.refresh();assert.equal(a.patients.data.get('auto-again').notes,'Remota 2');assert.equal(a.patients.data.get('auto-again').pathology,'Locale');
});
test('automatic patient merge: truly overlapping field opens choices without writing over the latest backup',async t=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const f=await setup(t),a=f.client(),b=f.client();for(const c of [a,b]){await c.api.begin(f.members[0]);await c.api.unlock(f.code);}
  await add(a.api,{id:'auto-overlap',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato',notes:'Originale'});await b.api.refresh();
  const base=await b.api.invoke('getPatientDetails',['auto-overlap']),draft={...base,notes:'Locale',pathology:'Patologia locale'};
  await add(a.api,{...await a.api.invoke('getPatientDetails',['auto-overlap']),notes:'Remota'});const revision=(await f.store.read(f.cas)).revision;let comparison;
  const result=await b.api.withPatientSaving(()=>savePatientWithMerge({base,draft,save:candidate=>add(b.api,candidate),reload:id=>b.api.reloadPatientForMerge(id),onConflict:value=>comparison=value}));
  assert.equal(result,false);assert.equal(comparison.remote.notes,'Remota');assert.equal(comparison.draft.notes,'Locale');assert.equal(comparison.draft.pathology,'Patologia locale');assert.equal((await f.store.read(f.cas)).revision,revision);assert.equal(b.api.getState().saving,false);
});


test('automatic patient merge: failed network write keeps encrypted outbox and closes loading without retry or modal',async t=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'auto-offline',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato',notes:'Originale'});
  const base=await a.api.invoke('getPatientDetails',['auto-offline']),draft={...base,notes:'Da conservare'};a.failCommit();let attempts=0;
  await assert.rejects(a.api.withPatientSaving(checkSession=>savePatientWithMerge({base,draft,checkSession,save:async candidate=>{attempts++;return add(a.api,candidate);},reload:()=>assert.fail('Offline must not reload'),onConflict:()=>assert.fail('Offline must not open conflict')})),/Offline/);
  assert.equal(attempts,1);assert.equal(a.api.getState().pending,true);assert.equal(a.api.getState().saving,false);assert.equal(draft.notes,'Da conservare');assert.ok(!JSON.stringify(a.cache.get(f.members[0]._id)).includes('Da conservare'));
});


test('first access after archive reset ignores old cached keys and offers President initialization',async t=>{
  const f=await setup(t,{emptyArchive:true}),cache=new Map();cache.set(f.cas,{casId:f.cas,key:f.key,revision:6,records:{old:{id:'old'}}});
  const a=f.client(f.members[0],cache);await a.api.begin(f.members[0]);
  assert.equal(a.api.getState().phase,'initialize');assert.equal(a.patients.data.size,0);assert.equal(a.api.getState().saving,false);
  assert.equal((await f.store.read(f.cas)),null);assert.equal(cache.get(f.cas).revision,6);
  await a.api.initialize(cryptoTools.createCode(),'Nuova password 27!');assert.ok((await f.store.read(f.cas)).passwordAccess);
});
test('missing archive never asks CAS or GVP for an obsolete code, and preserves unsent local work',async t=>{
  const f=await setup(t,{emptyArchive:true});
  for(const account of f.members.slice(1)){
    const cache=new Map([[account._id,{casId:f.cas,key:f.key,revision:6,records:{}}]]),client=f.client(account,cache);await client.api.begin(account);assert.equal(client.api.getState().phase,'waiting');
  }
  const pending={changes:{records:[{id:'unsent',box:{data:'encrypted-work'}}]}},cache=new Map([[f.cas,{casId:f.cas,key:f.key,pending,records:{}}]]),a=f.client(f.members[0],cache);await a.api.begin(f.members[0]);
  assert.equal(a.api.getState().phase,'error');assert.match(a.api.getState().message,/modifiche non inviate/);assert.equal(cache.get(f.cas).pending.changes.records[0].id,'unsent');assert.equal(await f.store.read(f.cas),null);
});
test('connected device notices a removed archive, hides stale patients and returns to initialization',async t=>{
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'old-visible',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato'});assert.equal(a.patients.data.size,1);
  const read=f.store.read;f.store.read=async()=>null;
  await a.api.refresh();assert.equal(a.api.getState().phase,'initialize');assert.equal(a.patients.data.size,0);f.store.read=read;
});


test('all CAS can download the archive but cannot inspect or import backup files, including Secretary',async t=>{
 const f=await setup(t),president=f.client();await president.api.begin(f.members[0]);await president.api.unlock(f.code);
 await add(president.api,{id:'cas-download',firstName:'Fittizio',lastName:'Test',presidentId:f.cas,status:'Ricoverato'});
 for(const isSecretary of [false,true]){
  const account={...f.members[1],profile:{...f.members[1].profile,isSecretary}},client=f.client(account);await client.api.begin(account);await client.api.unlock(f.code);
  assert.equal((await client.api.downloadCurrentBackup()).patientCount,1);
  let read=false;await assert.rejects(client.api.inspectBackupFile({text:async()=>{read=true;return '{}';}}),/riservato al Presidente/);assert.equal(read,false);
  await assert.rejects(client.api.importPreparedBackup('forged-ticket'),/riservato al Presidente/);
 }
});

 test('CAS note commit carries only new technical email references and preserves them after an offline failure',async t=>{
  const f=await setup(t),a=f.client();await a.api.begin(f.members[0]);await a.api.unlock(f.code);
  await add(a.api,{id:'email-patient',firstName:'Nome segreto',lastName:'Cognome segreto',presidentId:f.cas,status:'Ricoverato',gvpIds:['gvp1']});
  await a.api.invoke('addPatientNote',['email-patient','Testo clinico da non inviare in chiaro']);
  const request=f.requests.filter(item=>item.name==='hlc.patientBackupCommit' && item.args[0].emailNotices?.length).at(-1);
  assert.deepEqual(request.args[0].emailNotices.map(({notificationId,...notice})=>notice),[{patientId:'email-patient',recipientId:'gvp1',type:'patient-note'}]);
  assert.ok(!JSON.stringify(request.args).includes('Testo clinico'));assert.ok(!JSON.stringify(request.args).includes('Nome segreto'));
  const count=f.requests.filter(item=>item.args[0]?.emailNotices?.length).length;await a.api.refresh();
  assert.equal(f.requests.filter(item=>item.args[0]?.emailNotices?.length).length,count);
  a.failCommit();await assert.rejects(a.api.invoke('addPatientNote',['email-patient','Seconda nota offline']));
  assert.ok(a.cache.get(f.members[0]._id).pending.changes.emailNotices.length);
  assert.ok(!JSON.stringify(a.cache.get(f.members[0]._id).pending.changes).includes('Seconda nota offline'));
 });

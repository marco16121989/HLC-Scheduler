const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),fsSync=require('node:fs');
const os=require('node:os'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const {createCode,keyFromCode,encrypt,createPasswordAccess}=require('../imports/patient-backup/crypto.js');
const {createPatientBackupStore}=require('../server/patient-backup-store.js');

test('real local MongoDB: encrypted backup persistence and Galaxy deployment paths',{
  skip:!process.env.HLC_TEST_MONGOD || !process.env.HLC_TEST_MONGODB_DRIVER,
},async t=>{
  const {MongoClient}=require(process.env.HLC_TEST_MONGODB_DRIVER);
  const {createMongoPatientBackupStore,createMongoBackupPersistence,validateEncryptedArchive}=await import('../server/patient-backup-mongo.js');
  const {transferLocalBackupArchives}=await import('../server/patient-backup-transfer.js');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hlc-mongo-persistence-test-'));
  const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
  const log=fsSync.openSync(path.join(root,'mongod.log'),'w');
  const child=spawn(process.env.HLC_TEST_MONGOD,['--dbpath',root,'--bind_ip','127.0.0.1','--port',String(port),'--wiredTigerCacheSizeGB','0.25'],{stdio:['ignore',log,log],windowsHide:true});
  let spawnError;child.on('error',error=>{spawnError=error;});
  const exited=new Promise(resolve=>child.once('exit',resolve));
  const client=new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`,{serverSelectionTimeoutMS:1000});
  let connected=false;
  t.after(async()=>{
    await client.close();child.kill();await exited;fsSync.closeSync(log);
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'hlc-mongo-persistence-test-'));
    await fs.rm(root,{recursive:true,force:true});
  });
  for(let attempt=0;attempt<30;attempt++) {
    if(spawnError)throw spawnError;
    try {await client.connect();connected=true;break;}catch {await new Promise(resolve=>setTimeout(resolve,100));}
  }
  assert.ok(connected,'Il MongoDB isolato di collaudo non si è avviato.');
  const db=client.db('hlc_backup_test_'+crypto.randomUUID().replaceAll('-',''));
  const key=await keyFromCode(createCode()),box=await encrypt(key,{value:'Dato esclusivamente fittizio'},'fixture');
  const create=async cas=>{const store=createMongoPatientBackupStore(db);await store.initialize(cas,box,box);return store;};
  const record=(id,version=0)=>({id,expectedVersion:version,box,views:{}});
  const wrap=overrides=>({collection(name){const collection=db.collection(name);return new Proxy(collection,{get(target,property){
    if(overrides[name]?.[property])return (...args)=>overrides[name][property](target,...args);
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});}});

  await t.test('survives store restart with ciphertext and original password metadata unchanged',async()=>{
    const store=await create('restart');await store.commit('restart',{records:[record('p1')]},'pres1',new Set());
    const before=await store.read('restart');await store.close();
    const reopened=createMongoPatientBackupStore(db);assert.deepEqual(await reopened.read('restart'),before);
    const raw=JSON.stringify(await db.collection('patientBackupChunks').find({cas:'restart'}).toArray());
    assert.ok(!raw.includes('Dato esclusivamente fittizio'));assert.equal((await reopened.read('restart')).records.p1.box.data,box.data);
  });
  await t.test('two independent instances cannot overwrite one another',async()=>{
    const first=await create('race'),second=createMongoPatientBackupStore(db);
    const results=await Promise.allSettled([first.commit('race',{records:[record('p1')]},'pres1',new Set()),second.commit('race',{records:[record('p1')]},'cas1',new Set())]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
    assert.equal(results.find(result=>result.status==='rejected').reason.code,'backup-conflict');
    assert.equal((await first.read('race')).records.p1.version,1);
  });
  await t.test('imports file archives and twenty revisions without changing password, version or ciphertext',async()=>{
    const file=createPatientBackupStore(path.join(root,'file-source')),code=createCode(),access=await createPasswordAccess(code,'Password archivio 27!','imported',1);
    await file.initialize('imported',box,box,access);await file.commit('imported',{records:[record('p1')]},'pres1',new Set());
    await file.markMigrated('imported',['p1'],true);
    const state=await file.read('imported'),history=await Promise.all((await file.history('imported')).map(revision=>file.history('imported',revision)));
    const repo=createMongoBackupPersistence(db);
    await db.collection('users').insertOne({_id:'imported',profile:{role:'Presidente'}});
    const transfer={source:path.join(root,'file-source'),db,expectedDatabase:db.databaseName,expectedHost:'127.0.0.1'};
    await assert.rejects(transferLocalBackupArchives({...transfer,expectedHost:'wrong-host',apply:true}),{code:'wrong-database'});
    const preview=await transferLocalBackupArchives(transfer);assert.equal(preview.applied,false);assert.equal(await repo.read('imported'),null);
    const copied=await transferLocalBackupArchives({...transfer,apply:true});assert.equal(copied.archives[0].verified,true);
    assert.deepEqual(await repo.read('imported'),state);assert.deepEqual(await repo.history('imported'),history.map(item=>item.revision));
    assert.deepEqual((await repo.read('imported')).passwordAccess,access);
    assert.equal((await repo.importArchive('imported',state,history)).skipped,true);
    await assert.rejects(repo.importArchive('imported',{...state,revision:state.revision+1},history),{code:'backup-conflict'});
    assert.deepEqual(await repo.read('imported'),state);await file.close();
  });
  await t.test('states exceeding the MongoDB document limit are stored as checked chunks',async()=>{
    const store=await create('large');
    const records=Array.from({length:18},(_,index)=>({...record('p'+index),box:{iv:box.iv,data:crypto.randomBytes(720*1024).toString('base64')}}));
    await store.commit('large',{records},'pres1',new Set());
    const current=await store.read('large');assert.ok(Buffer.byteLength(JSON.stringify(current))>16*1024*1024);
    assert.equal(Object.keys(current.records).length,18);
    const head=await db.collection('patientBackupArchives').findOne({_id:'large'});assert.ok(head.current.parts>1);
    assert.equal(current.records.p17.box.data,records[17].box.data);
  });
  await t.test('retains only the last twenty revisions and removes unreferenced normal payloads',async()=>{
    const store=await create('history');
    for(let version=0;version<24;version++)await store.commit('history',{records:[record('p1',version)]},'pres1',new Set());
    const revisions=await store.history('history');assert.equal(revisions.length,20);assert.equal(revisions[0],24);
    assert.equal((await store.history('history',revisions[0])).records.p1.version,23);
    assert.equal(await db.collection('patientBackupChunks').countDocuments({cas:'history'}),21);
  });
  await t.test('archiving purges the case ciphertext from current and retained historical payloads',async()=>{
    const store=await create('purge');await store.commit('purge',{records:[record('p1')]},'pres1',new Set());
    await store.commit('purge',{records:[record('p1',1)]},'pres1',new Set());
    let persisted=false;
    await store.commit('purge',{records:[],archives:[{id:'p1',expectedVersion:2,patient:{_id:'p1'}}]},'pres1',new Set(),async()=>{persisted=true;});
    assert.ok(persisted);assert.equal((await store.read('purge')).records.p1.archived,true);
    assert.equal((await store.read('purge')).records.p1.box,undefined);
    for(const revision of await store.history('purge'))assert.equal((await store.history('purge',revision)).records.p1?.box,undefined);
    assert.equal(await db.collection('patientBackupChunks').countDocuments({cas:'purge'}),(await store.history('purge')).length+1);
  });
  await t.test('lost acknowledgement after pointer publication cannot delete committed data',async()=>{
    const store=await create('lost');
    const broken=createMongoPatientBackupStore(wrap({patientBackupArchives:{async updateOne(collection,...args){await collection.updateOne(...args);throw new Error('Risposta persa');}}}));
    await broken.commit('lost',{records:[record('p1')]},'pres1',new Set());
    assert.equal((await store.read('lost')).records.p1.version,1);
  });
  await t.test('failed pointer publication leaves the previous archive readable and can be retried',async()=>{
    const store=await create('failed'),before=await store.read('failed');
    const broken=createMongoPatientBackupStore(wrap({patientBackupArchives:{async updateOne(){throw new Error('Scrittura interrotta');}}}));
    await assert.rejects(broken.commit('failed',{records:[record('p1')]},'pres1',new Set()),/interrotta/);
    assert.deepEqual(await store.read('failed'),before);
    assert.equal(await db.collection('patientBackupChunks').countDocuments({cas:'failed'}),1);
    await store.commit('failed',{records:[record('p1')]},'pres1',new Set());assert.equal((await store.read('failed')).records.p1.version,1);
  });
  await t.test('partial chunk writes are removed without changing the current archive',async()=>{
    const store=await create('partial'),before=await store.read('partial');
    const broken=createMongoPatientBackupStore(wrap({patientBackupChunks:{async insertMany(collection,documents,options){await collection.insertOne(documents[0],options);throw new Error('Invio parti interrotto');}}}));
    await assert.rejects(broken.commit('partial',{records:[record('p1')]},'pres1',new Set()),/interrotto/);
    assert.deepEqual(await store.read('partial'),before);
    assert.equal(await db.collection('patientBackupChunks').countDocuments({cas:'partial'}),1);
  });
  await t.test('ambiguous network failures retain published payloads for recovery',async()=>{
    const store=await create('ambiguous');let failReads=false;
    const broken=createMongoPatientBackupStore(wrap({patientBackupArchives:{
      async updateOne(collection,...args){await collection.updateOne(...args);failReads=true;throw new Error('Risposta persa');},
      async findOne(collection,...args){if(failReads)throw new Error('Rete non disponibile');return collection.findOne(...args);},
    }}));
    await assert.rejects(broken.commit('ambiguous',{records:[record('p1')]},'pres1',new Set()),/persa/);
    assert.equal((await store.read('ambiguous')).records.p1.version,1);
  });
  await t.test('missing and corrupt chunks cannot be mistaken for an uninitialized CAS',async()=>{
    const store=await create('corrupt'),head=await db.collection('patientBackupArchives').findOne({_id:'corrupt'});
    await db.collection('patientBackupChunks').deleteOne({payloadId:head.current.id});
    await assert.rejects(store.read('corrupt'),{code:'backup-storage-corrupt'});
    await assert.rejects(store.initialize('corrupt',box,box),{code:'backup-storage-corrupt'});
  });
  await t.test('imports reject plaintext fields, malformed records and inconsistent history before publication',async()=>{
    const store=await create('valid'),state=await store.read('valid'),repo=createMongoBackupPersistence(db);
    assert.throws(()=>validateEncryptedArchive({...state,firstName:'Nome in chiaro'}),{code:'invalid-encrypted-archive'});
    await assert.rejects(repo.importArchive('notImported',{...state,records:{p1:{firstName:'Vietato'}}}),{code:'invalid-encrypted-archive'});
    await assert.rejects(repo.importArchive('notImported',state,[state]),{code:'invalid-encrypted-archive'});
    assert.equal(await repo.read('notImported'),null);
  });
  await t.test('complete President, CAS, GVP and discharged-patient flows use the real Mongo backend',async()=>{
    const {createServer,createClient}=require('./backupFlowHarness.cjs');
    const server=await createServer(t,{mongoDb:db}),a=await createClient(server,'pres1');await a.begin();
    const code=createCode();await a.api.initialize(code,'Password flusso 27!');await a.api.migrate();
    const add=record=>a.api.invoke('applyPatientChanges',[{upserts:[record],removedIds:[]}]);
    await add({id:'flow',presidentId:'pres1',firstName:'Paziente fittizio',lastName:'Prova',status:'Ricoverato',gvpIds:['gvp1']});
    const g=await createClient(server,'gvp1');await g.begin();await g.api.unlock('Password flusso 27!');
    await g.api.invoke('addPatientNote',['flow','Nota fittizia']);assert.equal(g.patients.data.get('flow').gvpNotes[0].pendingSync,true);
    await a.api.refresh();await g.api.refresh();assert.equal(g.patients.data.get('flow').gvpNotes[0].pendingSync,undefined);
    await add({...a.patients.data.get('flow'),status:'Dimesso'});await g.api.refresh();
    assert.equal(g.patients.data.get('flow').firstName,'********');
    await g.api.invoke('addPatientNote',['flow','Nota dopo dimissione']);await a.api.refresh();await g.api.refresh();
    assert.equal(g.patients.data.get('flow').gvpNotes.length,2);
    const restarted=await createClient(server,'pres1');await restarted.begin();await restarted.api.unlock('Password flusso 27!');
    assert.equal(restarted.patients.data.get('flow').firstName,'********');assert.equal(restarted.patients.data.get('flow').gvpNotes.length,2);
  });
});

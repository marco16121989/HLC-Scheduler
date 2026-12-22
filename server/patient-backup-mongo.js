import crypto from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createPatientBackupStore,validId} from './patient-backup-store.js';
import {normalizePasswordAccess} from '../imports/patient-backup/passwordAccessFormat.js';

const problem=(code,message)=>Object.assign(new Error(message),{code});
const chunkSize=1024*1024;
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');

export function validateEncryptedArchive(state) {
  const keys=(value,allowed)=>value && !Array.isArray(value) && typeof value==='object' && Object.keys(value).every(key=>allowed.includes(key));
  const box=value=>keys(value,['iv','data']) && typeof value.iv==='string' && /^[A-Za-z0-9+/]{16}$/.test(value.iv) &&
    typeof value.data==='string' && value.data.length<=8*1024*1024 && /^[A-Za-z0-9+/]+={0,2}$/.test(value.data);
  const integer=value=>Number.isSafeInteger(value) && value>=1;
  const ids=value=>Array.isArray(value) && value.every(validId);
  if(!keys(state,['schema','revision','verifier','config','records','commands','migrated','proofs','doneCommands','passwordAccess','savedAt','databaseOriginalsRetained']) ||
    state.schema!==1 || !integer(state.revision) || !box(state.verifier) || !keys(state.config,['version','box']) || !integer(state.config.version) || !box(state.config.box) ||
    !state.records || typeof state.records!=='object' || Array.isArray(state.records) || typeof state.migrated!=='boolean' || !Array.isArray(state.commands))
    throw problem('invalid-encrypted-archive','Il file non è un archivio cifrato valido. Nessun dato è stato importato.');
  for(const [id,record] of Object.entries(state.records)) {
    if(!validId(id) || !keys(record,['version','seq','box','views','revoked','writer','archived','deleted']) || !integer(record.version) || !integer(record.seq) || record.seq>state.revision || !validId(record.writer) ||
      (record.archived===true
        ? record.box!==undefined || record.views!==undefined || record.deleted!==undefined && typeof record.deleted!=='boolean'
        : !box(record.box) || !keys(record.views,Object.keys(record.views || {})) || !Object.entries(record.views).every(([userId,value])=>validId(userId) && box(value)) || !ids(record.revoked)))
      throw problem('invalid-encrypted-archive','Scheda cifrata non valida: importazione interrotta.');
  }
  for(const command of state.commands)if(!keys(command,['id','userId','box']) || !validId(command.id) || !validId(command.userId) || !box(command.box))
    throw problem('invalid-encrypted-archive','Comando cifrato non valido.');
  if(state.proofs!==undefined && (!keys(state.proofs,Object.keys(state.proofs || {})) || !Object.entries(state.proofs).every(([id,value])=>validId(id) && box(value))))throw problem('invalid-encrypted-archive','Destinatari non validi.');
  if(state.doneCommands!==undefined && !ids(state.doneCommands))throw problem('invalid-encrypted-archive','Conferme non valide.');
  if(state.passwordAccess!==undefined)normalizePasswordAccess(state.passwordAccess);
  if(state.savedAt!==undefined && (typeof state.savedAt!=='string' || !Number.isFinite(Date.parse(state.savedAt))))throw problem('invalid-encrypted-archive','Data archivio non valida.');
  if(state.databaseOriginalsRetained!==undefined && typeof state.databaseOriginalsRetained!=='boolean')throw problem('invalid-encrypted-archive','Metadati archivio non validi.');
  return state;
}

// Non contiene chiavi o pazienti in chiaro: conserva gli stessi JSON cifrati
// del backend su file. Il puntatore alla revisione corrente cambia con CAS atomico.
export function createMongoBackupPersistence(db) {
  const heads=db.collection('patientBackupArchives'),chunks=db.collection('patientBackupChunks');
  const writeConcern={w:'majority'};
  let indexing;
  const ensureIndex=()=>indexing ||= chunks.createIndex({cas:1,payloadId:1,part:1},{unique:true}).catch(error=>{indexing=null;throw error;});
  const checkCas=cas=>{if(!validId(cas))throw problem('invalid-cas','CAS non valido.');};
  async function writePayload(cas,state) {
    await ensureIndex();
    const raw=Buffer.from(JSON.stringify(state)),compressed=gzipSync(raw,{level:1}),id=crypto.randomUUID();
    const documents=[];
    for(let offset=0,part=0;offset<compressed.length;offset+=chunkSize,part++)documents.push({
      _id:`${id}:${part}`,cas,payloadId:id,part,data:compressed.subarray(offset,offset+chunkSize).toString('base64'),createdAt:new Date(),
    });
    try {await chunks.insertMany(documents,{ordered:true,writeConcern});}
    catch(error){await chunks.deleteMany({cas,payloadId:id},{writeConcern}).catch(()=>{});throw error;}
    return {id,revision:state.revision,parts:documents.length,bytes:raw.length,sha256:digest(raw)};
  }
  async function readPayload(cas,reference) {
    if(!reference || typeof reference.id!=='string' || !Number.isSafeInteger(reference.parts) || reference.parts<1)
      throw problem('backup-storage-corrupt','Riferimento archivio non valido.');
    const documents=await chunks.find({cas,payloadId:reference.id}).sort({part:1}).toArray();
    if(documents.length!==reference.parts || documents.some((item,index)=>item.part!==index))
      throw problem('backup-storage-corrupt','Archivio cifrato incompleto. Nessun dato è stato sovrascritto.');
    const raw=gunzipSync(Buffer.concat(documents.map(item=>Buffer.from(item.data,'base64'))),{maxOutputLength:512*1024*1024});
    if(raw.length!==reference.bytes || digest(raw)!==reference.sha256)
      throw problem('backup-storage-corrupt','Verifica dell’archivio cifrato non riuscita.');
    const state=JSON.parse(raw.toString('utf8'));
    if(state.revision!==reference.revision)throw problem('backup-storage-corrupt','Revisione archivio non coerente.');
    return state;
  }
  async function cleanup(cas,references) {
    if(references.length)await chunks.deleteMany({cas,payloadId:{$in:references.map(reference=>reference.id)}},{writeConcern});
  }
  async function head(cas){checkCas(cas);return heads.findOne({_id:cas},{readPreference:'primary'});}
  async function read(cas) {
    // Un lettore che incontra la rimozione di una vecchia revisione riparte dal
    // puntatore corrente, invece di confondere l'assenza del file con CAS vuoto.
    for(let attempt=0;attempt<3;attempt++) {
      const current=await head(cas);if(!current)return null;
      try{return await readPayload(cas,current.current);}
      catch(error){const latest=await head(cas);if(latest?.current.id===current.current.id || attempt===2)throw error;}
    }
  }
  function purge(state,ids) {
    const next=structuredClone(state);
    for(const id of ids)if(next.records[id]) {
      const record=next.records[id];next.records[id]={version:record.version,seq:record.seq,archived:true,writer:record.writer};
    }
    return next;
  }
  async function save(cas,value,previous,purgeIds=[],importedHistory=[]) {
    validateEncryptedArchive(value);
    checkCas(cas);const before=await head(cas);
    if((before?.revision || 0)!==(previous?.revision || 0))throw problem('backup-conflict','Il backup è stato aggiornato da un altro dispositivo. La copia locale è conservata.');
    const staged=[],obsolete=[];let committed=false;
    try {
      let history=before?.history || [];
      if(importedHistory.length) {
        if(before)throw problem('backup-conflict','Non è consentito sovrascrivere un archivio esistente.');
        for(const historic of importedHistory) {
          const reference=await writePayload(cas,validateEncryptedArchive(historic));staged.push(reference);history.push(reference);
        }
      }
      if(purgeIds.length) {
        const cleaned=[];
        for(const reference of history) {
          const next=await writePayload(cas,purge(await readPayload(cas,reference),purgeIds));
          staged.push(next);cleaned.push(next);obsolete.push(reference);
        }
        history=cleaned;
      }
      if(before) {
        if(purgeIds.length) {
          const previousRef=await writePayload(cas,purge(previous,purgeIds));staged.push(previousRef);
          history=[previousRef,...history];obsolete.push(before.current);
        } else history=[before.current,...history];
      }
      obsolete.push(...history.slice(20));history=history.slice(0,20);
      const current=await writePayload(cas,value);staged.push(current);
      const next={revision:value.revision,current,history,updatedAt:new Date()};
      try {
        if(before) {
          const updated=await heads.updateOne({_id:cas,revision:before.revision,'current.id':before.current.id},{$set:next},{writeConcern});
          if(updated.matchedCount!==1)throw problem('backup-conflict','Un altro dispositivo ha aggiornato il backup. La copia locale è conservata.');
        } else await heads.insertOne({_id:cas,...next},{writeConcern});
        committed=true;
      }catch(error) {
        // Una risposta di rete persa non autorizza a rimuovere i dati eventualmente
        // già pubblicati: prima viene riletto e verificato il puntatore.
        const observed=await head(cas).catch(()=>null);
        if(observed?.current.id===current.id)committed=true;
        else if(error.code===11000)throw problem('backup-conflict','Archivio già presente: usa la configurazione esistente.');
        else throw error;
      }
      if(obsolete.length)await cleanup(cas,obsolete);
    }catch(error) {
      if(!committed) {
        // Elimina solo payload sicuramente estranei alla revisione pubblicata.
        const observed=await head(cas).catch(()=>undefined);
        if(observed!==undefined) {
          const retained=new Set([observed?.current,...(observed?.history || [])].filter(Boolean).map(reference=>reference.id));
          await cleanup(cas,staged.filter(reference=>!retained.has(reference.id))).catch(()=>{});
        }
      }
      throw error;
    }
  }
  async function history(cas,revision) {
    const current=await head(cas);if(!current)return revision===undefined?[]:Promise.reject(problem('invalid-revision','Revisione non disponibile.'));
    if(revision===undefined)return current.history.map(reference=>reference.revision);
    if(!Number.isSafeInteger(revision) || revision<1)throw problem('invalid-revision','Versione non valida.');
    const reference=current.history.find(item=>item.revision===revision);
    if(!reference)throw problem('invalid-revision','Revisione non disponibile.');
    return readPayload(cas,reference);
  }
  async function importArchive(cas,state,historical=[]) {
    validateEncryptedArchive(state);
    if(!Array.isArray(historical) || new Set(historical.map(item=>item.revision)).size!==historical.length || historical.some(item=>item.revision>=state.revision))
      throw problem('invalid-encrypted-archive','Cronologia archivio non valida.');
    historical.forEach(validateEncryptedArchive);
    const existing=await read(cas);
    if(existing) {
      if(JSON.stringify(existing)===JSON.stringify(state))return {skipped:true,revision:state.revision};
      throw problem('backup-conflict','Esiste già un archivio diverso per questo CAS. Nessun dato è stato sovrascritto.');
    }
    await save(cas,state,undefined,[],[...historical].sort((a,b)=>b.revision-a.revision).slice(0,20));
    if(JSON.stringify(await read(cas))!==JSON.stringify(state))throw problem('backup-storage-corrupt','Trasferimento non verificato. Conservare la copia originale.');
    return {imported:true,revision:state.revision};
  }
  return {read,save,history,importArchive};
}

export function createMongoPatientBackupStore(db) {
  return createPatientBackupStore(null,{persistence:createMongoBackupPersistence(db)});
}

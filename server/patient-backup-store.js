import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import os from 'node:os';
import { normalizePasswordAccess } from '../imports/patient-backup/passwordAccessFormat.js';
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id) && !['__proto__','constructor','prototype'].includes(id);
const problem = (code, message) => Object.assign(new Error(message), {code});
function box(value) {
  if (!value || Object.keys(value).sort().join(',') !== 'data,iv' ||
      !/^[A-Za-z0-9+/]{16}$/.test(value.iv) || typeof value.data !== 'string' ||
      value.data.length > 8 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) {
    throw problem('invalid-ciphertext', 'Copia cifrata non valida.');
  }
  return {iv:value.iv, data:value.data};
}
function createPatientBackupStore(root,{persistence}={}) {
  const queues = new Map();
  let opening;const token=crypto.randomUUID(),lock=persistence?null:path.join(root,'.writer.lock');
  function release() {
    try {if(JSON.parse(fsSync.readFileSync(lock,'utf8')).token===token)fsSync.unlinkSync(lock);}catch(error){if(error.code!=='ENOENT')console.error('Blocco archivio non rilasciato:',error.code);}
  }
  async function ensureOpen() {
    return opening ||= (async()=>{
      await fs.mkdir(root,{recursive:true,mode:0o700});
      try {
        const owner=JSON.parse(await fs.readFile(lock,'utf8'));
        if(owner.host!==os.hostname())throw problem('storage-busy','Un altro server sta usando la cartella dei backup.');
        try {process.kill(owner.pid,0);throw problem('storage-busy','Un altro server sta usando la cartella dei backup.');}
        catch(error){if(error.code!=='ESRCH')throw error;}
        await fs.unlink(lock);
      }catch(error){if(error.code!=='ENOENT')throw error;}
      const handle=await fs.open(lock,'wx',0o600);
      try{await handle.writeFile(JSON.stringify({pid:process.pid,host:os.hostname(),token}));await handle.sync();}finally{await handle.close();}
      process.once('exit',release);
    })();
  }
  // Hex mantiene distinti gli ID anche sui filesystem Windows senza distinzione maiuscole/minuscole.
  const directory = cas => {if (!validId(cas)) throw problem('invalid-cas', 'CAS non valido.'); return path.join(root,Buffer.from(cas,'utf8').toString('hex'));};
  async function read(cas) {
    if(persistence){if(!validId(cas))throw problem('invalid-cas','CAS non valido.');return persistence.read(cas);}
    await ensureOpen();
    try {return JSON.parse(await fs.readFile(path.join(directory(cas),'archive.json'),'utf8'));}
    catch(error) {if(error.code === 'ENOENT') return null; throw error;}
  }
  function exclusive(cas, fn) {
    const task = (queues.get(cas) || Promise.resolve()).then(fn);
    const tail = task.catch(()=>{}); queues.set(cas,tail);
    tail.finally(()=>{if(queues.get(cas)===tail) queues.delete(cas);}); return task;
  }
  async function atomic(file, data) {
    const temporary=file+'.'+crypto.randomUUID()+'.tmp';
    const handle=await fs.open(temporary,'wx',0o600);
    try {await handle.writeFile(JSON.stringify(data)); await handle.sync();} finally {await handle.close();}
    try {await fs.rename(temporary,file);} catch(error) {await fs.unlink(temporary).catch(()=>{}); throw error;}
  }
  function withoutArchivedCiphertext(state,ids) {
    const copy=structuredClone(state);
    for(const id of ids)if(copy.records[id]) {
      const record=copy.records[id];
      copy.records[id]={version:record.version,seq:record.seq,archived:true,writer:record.writer};
    }
    return copy;
  }
  async function save(cas, value, previous, purgeIds=[]) {
    if(persistence)return persistence.save(cas,value,previous,purgeIds);
    const dir=directory(cas); await fs.mkdir(path.join(dir,'history'),{recursive:true,mode:0o700});
    if(purgeIds.length)for(const name of (await fs.readdir(path.join(dir,'history'))).filter(name=>/^\d+\.json$/.test(name))) {
      const file=path.join(dir,'history',name),historic=JSON.parse(await fs.readFile(file,'utf8'));
      await atomic(file,withoutArchivedCiphertext(historic,purgeIds));
    }
    if(previous) await atomic(path.join(dir,'history',previous.revision+'.json'),purgeIds.length?withoutArchivedCiphertext(previous,purgeIds):previous);
    await atomic(path.join(dir,'archive.json'),value);
    // Le ultime venti revisioni restano recuperabili.
    const revisions=(await fs.readdir(path.join(dir,'history'))).filter(name=>/^\d+\.json$/.test(name)).sort((a,b)=>parseInt(b)-parseInt(a));
    for(const name of revisions.slice(20))await fs.unlink(path.join(dir,'history',name)).catch(()=>{});
  }
  function passwordAccess(value) {
    try{return normalizePasswordAccess(value);}catch{throw problem('invalid-password-access','Protezione della password del backup non valida.');}
  }
  async function initialize(cas, verifier, config, access) {
    return exclusive(cas,async()=>{
      if(await read(cas)) throw problem('already-initialized','Archivio CAS già inizializzato: usa il codice esistente.');
      const state={schema:1, revision:1, verifier:box(verifier), config:{version:1,box:box(config)}, records:{}, commands:[], migrated:false};
      if(access!==undefined && access!==null) {
        state.passwordAccess=passwordAccess(access);
        if(state.passwordAccess.version!==1)throw problem('invalid-password-access','Versione iniziale della password non valida.');
      }
      await save(cas,state); return state;
    });
  }
  async function setPassword(cas,expectedVersion,access) {
    return exclusive(cas,async()=>{
      const previous=await read(cas);if(!previous)throw problem('not-initialized','Archivio CAS non ancora predisposto.');
      if(!Number.isSafeInteger(expectedVersion) || expectedVersion<0 || (previous.passwordAccess?.version || 0)!==expectedVersion)throw problem('backup-password-conflict','La password è stata modificata da un’altra sessione. Riapri la sezione Backup.');
      const normalized=passwordAccess(access);
      if(normalized.version!==expectedVersion+1)throw problem('invalid-password-access','Versione della nuova password non valida.');
      const next={...previous,passwordAccess:normalized,revision:previous.revision+1};
      await save(cas,next,previous);return {revision:next.revision,version:normalized.version};
    });
  }
  async function commit(cas, changes, writer, recipients, persistArchived) {
    return exclusive(cas,async()=>{
      const previous=await read(cas); if(!previous) throw problem('not-initialized','Archivio non ancora predisposto dal Presidente.');
      const next=structuredClone(previous), ids=new Set();
      if(!Array.isArray(changes.records) || changes.records.length>100) throw problem('invalid-changes','Modifiche non valide.');
      const archives=changes.archives || [];
      if(!Array.isArray(archives) || archives.length+changes.records.length>100 || (archives.length && typeof persistArchived!=='function'))throw problem('invalid-changes','Archiviazione non valida.');
      if(changes.config) {
        if(changes.config.expectedVersion!==previous.config.version) throw problem('backup-conflict','La configurazione del CAS è cambiata. Ricarica e riprova.');
        next.config={version:previous.config.version+1,box:box(changes.config.box)};
      }
      for(const [userId,value] of Object.entries(changes.proofs || {})) {
        if(!recipients.has(userId)) throw problem('invalid-recipient','Destinatario esterno al CAS.');
        (next.proofs ||= {})[userId]=box(value);
      }
      for(const record of changes.records) {
        if(!validId(record.id) || ids.has(record.id) || !Number.isSafeInteger(record.expectedVersion) || record.expectedVersion<0) throw problem('invalid-record','Riferimento paziente non valido.');
        ids.add(record.id);
        const old=previous.records[record.id];
        if(old?.archived)throw problem('patient-archived','Questo caso è già conservato nel database. Aggiorna il gestionale prima di continuare.');
        if((old?.version || 0)!==record.expectedVersion) throw problem('backup-conflict','Un altro utente ha modificato questo paziente. La tua copia è conservata sul dispositivo.');
        const views={};
        for(const [userId,value] of Object.entries(record.views || {})) {
          if(!recipients.has(userId)) throw problem('invalid-recipient','Destinatario esterno al CAS.');
          views[userId]=box(value);
        }
        next.records[record.id]={version:record.expectedVersion+1, seq:previous.revision+1,
          box:box(record.box), views, revoked:[...new Set([...(old?.revoked || []),...Object.keys(old?.views || {})])].filter(id=>!views[id]),
          writer};
      }
      for(const entry of archives) {
        if(!validId(entry.id) || ids.has(entry.id) || !Number.isSafeInteger(entry.expectedVersion) || entry.expectedVersion<0)throw problem('invalid-record','Riferimento di archiviazione non valido.');
        ids.add(entry.id);
        const old=previous.records[entry.id];
        if((old?.version || 0)!==entry.expectedVersion)throw problem('backup-conflict','Il caso è cambiato. Ricarica prima di archiviarlo.');
        if(old?.deleted)throw problem('patient-archived','Questo caso è stato eliminato.');
        next.records[entry.id]={version:entry.expectedVersion+1,seq:previous.revision+1,archived:true,deleted:entry.deleted===true,writer};
      }
      if(changes.acknowledge) {
        if(!Array.isArray(changes.acknowledge)) throw problem('invalid-changes','Conferme non valide.');
        next.commands=next.commands.filter(command=>!changes.acknowledge.includes(command.id));
        next.doneCommands=[...new Set([...(next.doneCommands || []),...changes.acknowledge])];
      }
      // Prima conserva e verifica il caso nel DB; solo dopo rimuove i cifrati.
      if(archives.length)await persistArchived(archives);
      next.revision++; next.savedAt=new Date().toISOString(); await save(cas,next,previous,archives.map(entry=>entry.id)); return next.revision;
    });
  }
  async function command(cas, userId, id, encrypted) {
    if(!validId(id)) throw problem('invalid-command','Riferimento modifica non valido.');
    return exclusive(cas,async()=>{
      const previous=await read(cas); if(!previous) throw problem('not-initialized','Archivio non disponibile.');
      if(previous.commands.some(c=>c.id===id) || previous.doneCommands?.includes(id)) return;
      const next=structuredClone(previous);
      next.commands.push({id,userId,box:box(encrypted)});next.revision++;next.savedAt=new Date().toISOString();
      await save(cas,next,previous);
    });
  }
  function snapshot(state, role, userId, since=0, archiveMode) {
    if(!state) return null;
    if(!Number.isSafeInteger(since) || since<0 || since>state.revision) throw problem('backup-rollback','La versione ricevuta è precedente alla copia locale.');
    const sharedArchive=role!=='GVP' || archiveMode==='cas';
    return {schema:1,revision:state.revision,archiveMode:sharedArchive?'cas':'gvp',config:sharedArchive?state.config:null,verifier:sharedArchive?state.verifier:null,
      passwordAccess:sharedArchive?state.passwordAccess || null:null,
      migrated:state.migrated,
      records:Object.entries(state.records).filter(([,r])=>r.seq>since).flatMap(([id,r])=>{
        if(r.archived)return [{id,version:r.version,seq:r.seq,archived:true,deleted:r.deleted===true,revoked:true}];
        if(sharedArchive) return [{id,version:r.version,seq:r.seq,box:r.box}];
        if(r.views[userId]) return [{id,version:r.version,seq:r.seq,box:r.views[userId]}];
        return r.revoked.includes(userId)?[{id,version:r.version,seq:r.seq,revoked:true}]:[];
      }),commands:role==='GVP'?state.commands.filter(c=>c.userId===userId):state.commands};
  }
  async function markMigrated(cas, ids, originalsRetained=false) {
    return exclusive(cas,async()=>{
      const previous=await read(cas); if(!previous || ids.some(id=>!previous.records[id])) throw problem('migration-incomplete','Copia cifrata incompleta: i dati originali restano conservati.');
      if(previous.migrated && (!originalsRetained || previous.databaseOriginalsRetained)) return;
      const next={...previous,migrated:true,databaseOriginalsRetained:previous.databaseOriginalsRetained || originalsRetained,revision:previous.revision+1}; await save(cas,next,previous);
    });
  }
  async function history(cas, revision) {
    if(persistence){if(!validId(cas))throw problem('invalid-cas','CAS non valido.');return persistence.history(cas,revision);}
    if(revision!==undefined) {
      if(!Number.isSafeInteger(revision) || revision<1)throw problem('invalid-revision','Versione non valida.');
      return JSON.parse(await fs.readFile(path.join(directory(cas),'history',revision+'.json'),'utf8'));
    }
    await ensureOpen();
    try {return (await fs.readdir(path.join(directory(cas),'history'))).filter(name=>/^\d+\.json$/.test(name)).map(name=>parseInt(name)).sort((a,b)=>b-a);}
    catch(error){if(error.code==='ENOENT')return [];throw error;}
  }
  return {read,initialize,setPassword,commit,command,snapshot,markMigrated,exclusive,history,
    async close(){await Promise.all(queues.values());if(persistence){await persistence.close?.();return;}if(opening)await opening.catch(()=>{});release();process.removeListener('exit',release);}};
}
export {createPatientBackupStore,validId};

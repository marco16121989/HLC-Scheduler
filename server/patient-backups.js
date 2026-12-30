import { Meteor } from 'meteor/meteor';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EJSON } from 'meteor/ejson';
import { createPatientBackupStore } from './patient-backup-store.js';
import { createMongoPatientBackupStore } from './patient-backup-mongo.js';
import { getPagePermission } from '../imports/constants/pagePermissions.js';
import { DEFAULT_GVP_PATIENT_SHARED_FIELDS } from '../imports/constants/gvpPatientSharing.js';
import { prepareClosedPatient } from '../imports/patient-backup/closedPatients.js';
import { pickGvpPatientFields } from '../imports/api/gvpPatientVisibility.js';

export function patientDeviceMethods(methods) {
  const local=new Set(['applyPatientChanges','getPatientDetails','updatePatientPhoneNumbers','stopPatientFollowUp',
    'updateTransferredPatientNotes','addPatientNote','updatePatientNote','deletePatientNote','addPatientCasNote','updatePatientCasNote','deletePatientCasNote']);
  return Object.fromEntries(Object.entries(methods).map(([name,method])=>[name,function(...args) {
    const short=name.replace(/^hlc\./,'');
    if(local.has(short) || (['replaceRecords','applyRecordChanges'].includes(short) && args[0]==='patients')) {
      throw new Meteor.Error('patient-device-required','I pazienti vengono aperti e modificati esclusivamente dal backup cifrato sul dispositivo.');
    }
    return method.apply(this,args);
  }]));
}

export function registerPatientBackups({PatientsCollection, NotificationsCollection, getActorPresidentId, isImpersonating,guardMethods=methods=>methods,getMongoDb,notificationEmails}) {
  async function casPresident(cas) {
    const original = await Meteor.users.findOneAsync(cas);
    return original?.profile?.role === 'Presidente' ? original : Meteor.users.findOneAsync({ 'profile.role': 'Presidente', 'profile.presidentId': cas });
  }
  let relay;
  function storage() {
    if(relay) return relay;
    let root=process.env.HLC_PATIENT_BACKUP_DIR;
    const mode=process.env.HLC_PATIENT_BACKUP_STORAGE || (root?'file':'mongo');
    if(mode==='mongo') {
      if(!getMongoDb)throw new Meteor.Error('backup-storage-required','Connessione persistente all’archivio cifrato non disponibile.');
      relay=createMongoPatientBackupStore(getMongoDb());return relay;
    }
    if(mode!=='file')throw new Meteor.Error('backup-storage-required','Tipo di archivio cifrato non valido.');
    if(!root && Meteor.isProduction) throw new Meteor.Error('backup-storage-required','Per il deposito su file occorre configurare una cartella persistente. Su Galaxy usare HLC_PATIENT_BACKUP_STORAGE=mongo.');
    if(!root) {
      let project=process.cwd();
      while(!fs.existsSync(path.join(project,'.meteor','release'))) {
        const parent=path.dirname(project);if(parent===project) throw new Error('Cartella progetto non trovata.');project=parent;
      }
      root=path.join(project,'.patient-backups');
    }
    relay=createPatientBackupStore(path.resolve(root));return relay;
  }
  async function actor(context, writing=false) {
    if(!context.userId || isImpersonating(context.connection?.id)) throw new Meteor.Error('not-authorized','L’archivio pazienti non è accessibile in modalità assistenza.');
    const user=await Meteor.users.findOneAsync(context.userId);
    if(!['Presidente','CAS','GVP'].includes(user?.profile?.role) || user.profile.disabled) throw new Meteor.Error('not-authorized','Archivio riservato agli utenti del CAS.');
    const cas=await getActorPresidentId(user), president=cas && await casPresident(cas);
    if(!president || president.profile?.disabled) throw new Meteor.Error('not-authorized','CAS non disponibile.');
    if(writing && (user.profile.role==='GVP' || !getPagePermission({...user.profile,role:user.profile.role},'patients').edit)) throw new Meteor.Error('not-authorized','Non puoi modificare i pazienti.');
    return {user,cas,role:user.profile.role};
  }
  async function recipients(cas) {
    const candidates=await Meteor.users.find({'profile.role':'GVP','profile.disabled':{$ne:true}}).fetchAsync();
    return new Set((await Promise.all(candidates.map(async user=>(await getActorPresidentId(user))===cas?user._id:null))).filter(Boolean));
  }
  async function roster(cas) {
    const candidates=await Meteor.users.find({'profile.role':{$in:['Presidente','CAS','GVP']}},
      {fields:{username:1,'profile.role':1,'profile.presidentId':1,'profile.associationId':1,'profile.casIds':1,'profile.casId':1,'profile.disabled':1}}).fetchAsync();
    return (await Promise.all(candidates.map(async user=>(await getActorPresidentId(user))===cas?user:null))).filter(Boolean);
  }
  const wrap=fn=>async function(...args) {
    try {return await fn.apply(this,args);} catch(error) {
      if(error instanceof Meteor.Error) throw error;
      if(error.code && /^[a-z][a-z-]+$/.test(error.code)) throw new Meteor.Error(error.code,error.message);
      console.error('Archivio pazienti: operazione non completata.',error.code || error.name);
      throw new Meteor.Error('backup-error','Impossibile aggiornare il backup. La copia locale è conservata.');
    }
  };
  const migrations=new Map(), recoveries=new Map();
  function fileSnapshot(state,role,userId,archiveMode) {
    const snapshot=storage().snapshot(state,role,userId,0,archiveMode);
    if(!snapshot)return snapshot;
    return {...snapshot,records:snapshot.records.filter(record=>!record.archived),
      retiredIds:Object.entries(state.records).filter(([,record])=>record.archived).map(([id])=>id)};
  }
  async function persistClosed(cas,role,entries) {
    const prepared=[];
    for(const entry of entries) {
      const current=await PatientsCollection.findOneAsync(entry.id);
      if(current && current.presidentId!==cas)throw new Meteor.Error('invalid-archive','Identificativo già usato da un altro CAS.');
      if(current?.__patientArchive && current.__patientArchive.version>entry.expectedVersion) {
        const proposed=entry.deleted?null:prepareClosedPatient(entry.patient);
        if(!current.__patientArchive.pending || current.__patientArchive.version!==entry.expectedVersion+1 || current.__patientArchive.deleted!==(entry.deleted===true) ||
          proposed && Object.entries(proposed).some(([field,value])=>EJSON.stringify(current[field])!==EJSON.stringify(value)))
          throw new Meteor.Error('backup-conflict','Un salvataggio nel database deve essere completato prima di modificare questo caso.');
      }
      if(entry.deleted) {
        if(role!=='Presidente' || !current?.__patientArchive)throw new Meteor.Error('not-authorized','Solo il Presidente può eliminare un caso archiviato.');
        prepared.push({entry,fields:null,expectedMetadata:current.__patientArchive});continue;
      }
      if(!entry.patient || entry.patient._id!==entry.id || entry.patient.presidentId!==cas)throw new Meteor.Error('invalid-archive','Caso non appartenente a questo CAS.');
      const fields=prepareClosedPatient(entry.patient);delete fields._id;
      if(EJSON.stringify(fields).length>8*1024*1024)throw new Meteor.Error('invalid-archive','Caso troppo grande.');
      prepared.push({entry,fields,expectedMetadata:current?.__patientArchive});
    }
    for(const {entry,fields,expectedMetadata} of prepared) {
      const metadata={version:entry.expectedVersion+1,expectedVersion:entry.expectedVersion,deleted:entry.deleted===true,pending:true};
      const selector={_id:entry.id,presidentId:cas,...(expectedMetadata
        ? {'__patientArchive.version':expectedMetadata.version,'__patientArchive.pending':expectedMetadata.pending,'__patientArchive.deleted':expectedMetadata.deleted}
        : {__patientArchive:{$exists:false}})};
      try {await PatientsCollection.upsertAsync(selector,{$set:{...fields,__patientArchive:metadata}});}
      catch(error){if(error.code===11000 || /duplicate/i.test(error.message || ''))throw new Meteor.Error('backup-conflict','Il caso è stato modificato da un altro dispositivo. La copia locale è conservata.');throw error;}
      const saved=await PatientsCollection.findOneAsync(entry.id);
      if(saved?.presidentId!==cas || saved.__patientArchive?.version!==metadata.version || saved.__patientArchive?.deleted!==metadata.deleted ||
        (fields && Object.entries(fields).some(([field,value])=>EJSON.stringify(saved[field])!==EJSON.stringify(value))))throw new Meteor.Error('archive-verification-failed','Salvataggio nel database non verificato. Il caso resta nel backup.');
    }
  }
  async function finishClosed(cas,entries) {
    for(const entry of entries)await PatientsCollection.updateAsync({_id:entry.id,presidentId:cas,'__patientArchive.version':entry.expectedVersion+1},
      {$set:{'__patientArchive.pending':false}});
  }
  async function resumeClosed(cas,role,ids) {
    const query={presidentId:cas,'__patientArchive.pending':true,...(ids?{_id:{$in:ids}}:{})};
    for(const patient of await PatientsCollection.find(query).fetchAsync()) {
      const metadata=patient.__patientArchive,state=await storage().read(cas),record=state?.records[patient._id];
      const entry={id:patient._id,expectedVersion:metadata.expectedVersion,...(metadata.deleted?{deleted:true}:{patient:prepareClosedPatient(patient)})};
      if(record?.version===metadata.version && record.archived) {
        await finishClosed(cas,[entry]);continue;
      }
      if((record?.version || 0)!==metadata.expectedVersion)throw new Meteor.Error('backup-conflict','Il recupero del caso richiede una verifica delle versioni. Nessun dato è stato sovrascritto.');
      await storage().commit(cas,{records:[],archives:[entry]},'archive-recovery',await recipients(cas),entries=>persistClosed(cas,role,entries));
      await finishClosed(cas,[entry]);
    }
    return true;
  }
  Meteor.methods(guardMethods({
    'hlc.patientBackupStatus':wrap(async function(archiveMode) {
      const {cas,role,user}=await actor(this), state=await storage().read(cas);
      const sharedArchive=role!=='GVP' || archiveMode==='cas';
      return {casId:cas,role,initialized:!!state,revision:state?.revision || 0,migrated:state?.migrated || false,
        closedPatientStorage:true,
        pendingClosedArchiveCount:role==='GVP'?0:await PatientsCollection.find({presidentId:cas,'__patientArchive.pending':true}).countAsync(),
        archiveMode:sharedArchive?'cas':'gvp',
        databaseRecoveryRequired:state?.migrated===true && state.databaseOriginalsRetained!==true,
        canWrite:role!=='GVP' && getPagePermission({...user.profile},'patients').edit,
        sharedFields:(await casPresident(cas))?.profile?.gvpPatientSharedFields || DEFAULT_GVP_PATIENT_SHARED_FIELDS,
        members:role==='GVP'?[]:await roster(cas),
        verifier:sharedArchive?state?.verifier || null:state?.proofs?.[user._id] || null,
        passwordAccess:sharedArchive?state?.passwordAccess || null:null,
        legacyCount:role==='Presidente'?await PatientsCollection.find({presidentId:cas}).countAsync():0};
    }),
    'hlc.patientBackupInitialize':wrap(async function(verifier,config,passwordAccess) {
      const {cas,role}=await actor(this,true);if(role!=='Presidente') throw new Meteor.Error('not-authorized','Il Presidente deve predisporre il primo backup.');
      await storage().initialize(cas,verifier,config,passwordAccess);return true;
    }),
    'hlc.patientBackupSetPassword':wrap(async function(expectedVersion,passwordAccess) {
      const {cas,role}=await actor(this);
      if(role!=='Presidente')throw new Meteor.Error('not-authorized','Solo il Presidente può impostare o cambiare la password del backup.');
      return storage().setPassword(cas,expectedVersion,passwordAccess);
    }),
    'hlc.patientBackupLoad':wrap(async function(since=0,archiveMode,includeAllClosed=false) {
      const {cas,role,user}=await actor(this), state=await storage().read(cas);
      const snapshot=storage().snapshot(state,role,user._id,since,archiveMode);
      if(!snapshot)return snapshot;
      if(includeAllClosed===true) {
        const present=new Set(snapshot.records.map(record=>record.id));
        for(const [id,record] of Object.entries(state.records))if(record.archived && !present.has(id))
          snapshot.records.push({id,version:record.version,seq:record.seq,archived:true,deleted:record.deleted===true,revoked:true});
      }
      const selected=new Set(includeAllClosed===true
        ?Object.entries(state.records).filter(([,record])=>record.archived && !record.deleted).map(([id])=>id)
        :snapshot.records.filter(record=>record.archived && !record.deleted).map(record=>record.id));
      const sharedFields=(await casPresident(cas))?.profile?.gvpPatientSharedFields || DEFAULT_GVP_PATIENT_SHARED_FIELDS;
      const databasePatients=[];
      if(selected.size)for(const patient of await PatientsCollection.find({presidentId:cas,_id:{$in:[...selected]}}).fetchAsync()) {
        if(!patient.__patientArchive || patient.__patientArchive.deleted)continue;
        selected.delete(patient._id);
        const cleaned=prepareClosedPatient(patient);
        if(role==='GVP' && ![...(cleaned.gvpIds || []),cleaned.gvpId].includes(user._id))continue;
        const visible=role==='GVP'?pickGvpPatientFields(cleaned,sharedFields):cleaned;
        visible._backupNotifications=(cleaned._backupNotifications || []).filter(notice=>role!=='GVP' || notice.recipientId===user._id);
        databasePatients.push({...visible,__backupVersion:state.records[patient._id].version,__storedInDatabase:true});
      }
      if(selected.size)throw new Meteor.Error('archive-missing','Un caso archiviato non è disponibile nel database. Nessun dato del backup è stato rimosso da questo dispositivo.');
      return {...snapshot,databasePatients,closedPatientsLoaded:true,allClosedPatients:includeAllClosed===true};
    }),
    'hlc.patientBackupCommit':wrap(async function(changes) {
      const {cas,user,role}=await actor(this,true);
      if(!changes || typeof changes!=='object') throw new Meteor.Error('invalid-changes','Modifiche non valide.');
      if(!(await storage().read(cas))?.migrated && role!=='Presidente')throw new Meteor.Error('migration-required','Attendi il completamento del primo backup da parte del Presidente.');
      if(changes.archives?.length && !(await storage().read(cas))?.migrated)throw new Meteor.Error('migration-required','Completa il primo backup prima di archiviare i casi conclusi.');
      if(Array.isArray(changes.records) && changes.records.length)await resumeClosed(cas,role,changes.records.map(record=>record.id));
      const previousForEmail=notificationEmails && (changes.emailNotices!==undefined || changes.emailReminderPlans!==undefined) ? await storage().read(cas) : null;
      const emailMembers=previousForEmail ? await roster(cas) : [];
      const emailNotices=changes.emailNotices!==undefined && notificationEmails ? notificationEmails.prepare(changes,emailMembers,user._id,previousForEmail) : [];
      const emailHeads={...(previousForEmail?.records || {})};
      for(const record of changes.records || [])emailHeads[record.id]={version:record.expectedVersion+1,views:record.views || {}};
      for(const record of changes.archives || [])emailHeads[record.id]={version:record.expectedVersion+1,archived:true};
      const emailPlans=changes.emailReminderPlans!==undefined && notificationEmails ? notificationEmails.prepareReminders(changes.emailReminderPlans,emailMembers,emailHeads) : [];
      let result;
      try { result=await storage().commit(cas,changes,user._id,await recipients(cas),entries=>persistClosed(cas,role,entries)); }
      catch(error) {
        // Riprende anche l'accodamento email se la prima risposta si perde dopo il commit.
        if(error.code!=='backup-conflict' || (!emailNotices.length && !emailPlans.length) || changes.config || changes.proofs)throw error;
        const current=await storage().read(cas);
        const applied=(changes.records?.length || changes.archives?.length) &&
          (changes.records || []).every(record=>{const saved=current?.records[record.id];return saved?.writer===user._id && saved.version===record.expectedVersion+1 && saved.box?.iv===record.box?.iv && saved.box?.data===record.box?.data;}) &&
          (changes.archives || []).every(record=>{const saved=current?.records[record.id];return saved?.writer===user._id && saved.version===record.expectedVersion+1 && saved.archived && saved.deleted===(record.deleted===true);}) &&
          (changes.acknowledge || []).every(id=>current.doneCommands?.includes(id));
        if(!applied)throw error;
        result=current.revision;
      }
      await finishClosed(cas,changes.archives || []).catch(()=>{});
      if(emailNotices.length)await notificationEmails.enqueue(cas,emailNotices);
      if(emailPlans.length)await notificationEmails.schedule(cas,emailPlans);
      if(emailNotices.length || emailPlans.length)void notificationEmails.drain().catch(()=>console.error('Coda email notifiche non disponibile.'));
      return result;
    }),
    'hlc.patientBackupSyncEmailReminders':wrap(async function(plans) {
      const {cas}=await actor(this,true);
      if(!notificationEmails)return true;
      const state=await storage().read(cas);
      if(!state?.migrated)throw new Meteor.Error('migration-required','Completa il primo backup prima dei promemoria.');
      const prepared=notificationEmails.prepareReminders(plans,await roster(cas),state.records);
      await notificationEmails.schedule(cas,prepared);void notificationEmails.drain().catch(()=>console.error('Coda email notifiche non disponibile.'));return true;
    }),
    'hlc.patientBackupResumeClosed':wrap(async function() {
      const {cas,role}=await actor(this,true);return resumeClosed(cas,role);
    }),
    'hlc.patientBackupCommand':wrap(async function(id,box) {
      const {cas,user,role}=await actor(this);
      if(role!=='GVP') throw new Meteor.Error('not-authorized','Operazione riservata al GVP.');
      await storage().command(cas,user._id,id,box);return true;
    }),
    'hlc.patientBackupImport':wrap(async function(records,archives=[]) {
      const {cas,role,user}=await actor(this,true);
      if(!getPagePermission({...user.profile},'backups').edit)throw new Meteor.Error('not-authorized','Il caricamento dei backup è riservato al Presidente autorizzato a modificare i pazienti.');
      if(!(await storage().read(cas))?.migrated)throw new Meteor.Error('backup-not-ready','Completa il primo backup prima di caricare una copia.');
      if(!Array.isArray(records) || !Array.isArray(archives) || !records.length && !archives.length || records.length+archives.length>50 ||
        [...records,...archives].some(record=>!record || record.expectedVersion!==0) || archives.some(entry=>entry.deleted))throw new Meteor.Error('invalid-backup-import','Il caricamento può aggiungere soltanto schede mancanti.');
      const revision=await storage().commit(cas,{records,archives},user._id,await recipients(cas),entries=>persistClosed(cas,role,entries));
      await finishClosed(cas,archives).catch(()=>{});
      return {revision,added:records.length+archives.length};
    }),
    'hlc.patientBackupDownload':wrap(async function() {
      const {cas,role,user}=await actor(this);
      if(!getPagePermission({...user.profile},'backups').view)throw new Meteor.Error('not-authorized','Il download dei backup è riservato al Presidente e agli utenti CAS.');
      const state=await storage().read(cas);
      if(!state?.migrated)throw new Meteor.Error('backup-not-ready','Completa il primo backup prima di scaricare una copia aggiornata.');
      return {format:'hlc-patient-backup',schema:1,casId:cas,createdAt:new Date().toISOString(),...fileSnapshot(state,role,user._id)};
    }),
    'hlc.patientBackupExport':wrap(async function(archiveMode) {
      const {cas,role,user}=await actor(this), state=await storage().read(cas);
      if(!state) throw new Meteor.Error('backup-missing','Nessun backup disponibile.');
      const snapshot=fileSnapshot(state,role,user._id,archiveMode);
      return {format:'hlc-patient-backup',schema:1,casId:cas,...snapshot};
    }),
    'hlc.patientBackupHistory':wrap(async function(revision) {
      const {cas,role,user}=await actor(this);
      if(role!=='Presidente')throw new Meteor.Error('not-authorized','Cronologia riservata al Presidente.');
      if(revision===undefined)return storage().history(cas);
      return {format:'hlc-patient-backup',schema:1,casId:cas,...fileSnapshot(await storage().history(cas,revision),role,user._id)};
    }),
    'hlc.patientBackupMigrationRead':wrap(async function() {
      const {cas,role}=await actor(this,true);
      if(role!=='Presidente') throw new Meteor.Error('not-authorized','La migrazione è riservata al Presidente.');
      const state=await storage().read(cas);
      if(!state)throw new Meteor.Error('not-initialized','Prepara prima la protezione del backup.');
      if(state.migrated)throw new Meteor.Error('already-migrated','Il primo trasferimento è già completo. I dati correnti non verranno riscritti.');
      const records=await PatientsCollection.find({presidentId:cas},{sort:{_id:1}}).fetchAsync();
      const digest=crypto.createHash('sha256').update(EJSON.stringify(records)).digest('hex'), token=crypto.randomUUID();
      migrations.set(token,{cas,userId:this.userId,digest,ids:records.map(r=>r._id),expires:Date.now()+60*60*1000});
      return {token,records};
    }),
    'hlc.patientBackupMigrationComplete':wrap(async function(token) {
      const {cas,role}=await actor(this,true), migration=migrations.get(token);
      if(role==='Presidente' && (await storage().read(cas))?.migrated)return true;
      if(role!=='Presidente' || !migration || migration.cas!==cas || migration.userId!==this.userId || migration.expires<Date.now()) throw new Meteor.Error('invalid-migration','Sessione di migrazione non valida.');
      const records=await PatientsCollection.find({presidentId:cas},{sort:{_id:1}}).fetchAsync();
      if(crypto.createHash('sha256').update(EJSON.stringify(records)).digest('hex')!==migration.digest) throw new Meteor.Error('migration-conflict','I dati originali sono cambiati. Ripeti la migrazione.');
      const state=await storage().read(cas);
      if(!state || migration.ids.some(id=>!state.records[id]))throw new Meteor.Error('migration-incomplete','Copia cifrata incompleta: gli originali restano conservati.');
      // Questa fase crea esclusivamente una copia: non modifica gli originali o le notifiche nel database.
      await storage().markMigrated(cas,migration.ids,true);
      migrations.delete(token);return true;
    }),
    'hlc.patientBackupDatabaseRecoveryRead':wrap(async function() {
      const {cas,role,user}=await actor(this,true);
      if(role!=='Presidente')throw new Meteor.Error('not-authorized','Il recupero nel database è riservato al Presidente.');
      const current=await storage().read(cas);
      if(!current?.migrated || current.databaseOriginalsRetained)return {required:false};
      // Recupera la copia precedente al completamento della vecchia procedura.
      // Il server legge soltanto dati cifrati; la decifratura resta sul dispositivo del Presidente.
      let original;
      for(const revision of await storage().history(cas)) {
        const candidate=await storage().history(cas,revision);
        if(!candidate.migrated){original=candidate;break;}
      }
      if(!original)throw new Meteor.Error('recovery-history-unavailable','Serve la copia cifrata originale per verificare il recupero nel database. Nessun dato è stato sovrascritto.');
      const ids=Object.keys(original.records);
      if(await PatientsCollection.find({presidentId:cas,_id:{$in:ids}}).countAsync()===ids.length) {
        await storage().markMigrated(cas,ids,true);return {required:false};
      }
      const token=crypto.randomUUID();
      for(const [id,recovery] of recoveries)if(recovery.expires<Date.now())recoveries.delete(id);
      recoveries.set(token,{cas,userId:user._id,ids,expires:Date.now()+60*60*1000});
      return {required:true,token,records:storage().snapshot(original,'Presidente',user._id,0).records};
    }),
    'hlc.patientBackupDatabaseRecoveryApply':wrap(async function(token,records) {
      const {cas,role,user}=await actor(this,true),recovery=recoveries.get(token);
      if(role!=='Presidente' || !recovery || recovery.cas!==cas || recovery.userId!==user._id || recovery.expires<Date.now())throw new Meteor.Error('invalid-recovery','Sessione di recupero non valida.');
      if(!Array.isArray(records) || !records.length || records.length>50 || new Set(records.map(r=>r?._id)).size!==records.length || records.some(r=>!r || r.presidentId!==cas || !recovery.ids.includes(r._id) || r.deleted))throw new Meteor.Error('invalid-recovery','I dati non corrispondono alla copia originale del CAS.');
      for(const record of records) {
        const {_id,__backupVersion,...fields}=record;
        // $setOnInsert aggiunge esclusivamente i record mancanti: i presenti rimangono invariati.
        await PatientsCollection.upsertAsync({_id,presidentId:cas},{$setOnInsert:fields});
      }
      const completed=await PatientsCollection.find({presidentId:cas,_id:{$in:recovery.ids}}).countAsync()===recovery.ids.length;
      if(completed){await storage().markMigrated(cas,recovery.ids,true);recoveries.delete(token);}
      return {completed};
    })
  }));
}

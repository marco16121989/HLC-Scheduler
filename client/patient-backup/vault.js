import { Meteor } from 'meteor/meteor';
import { EJSON } from 'meteor/ejson';
import { PatientsCollection, PatientReportDataCollection, PatientNotificationsCollection } from '../../imports/api/links.js';
import { withPatientNotifications, patientNotifications, newPatientEmailNotices, patientEmailReminderPlan } from '../../imports/patient-backup/notifications.js';
import { DEFAULT_GVP_PATIENT_SHARED_FIELDS } from '../../imports/constants/gvpPatientSharing.js';
import { pickGvpPatientFields } from '../../imports/api/gvpPatientVisibility.js';
import { isFollowUpPatient, canViewPatientFollowUp } from '../../imports/api/patientFollowUp.js';
import { applyPatientOperation, maskedPatient, patientMethods } from '../../imports/patient-backup/operations.js';
import { createCode, keyFromCode, encrypt, decrypt,validateNewBackupPassword,createPasswordAccess,openPasswordAccess } from '../../imports/patient-backup/crypto.js';
import { readDevice, saveDevice, downloadFile } from './device.js';
import { prepareClosedPatient, CLOSED_PATIENT_MASK } from '../../imports/patient-backup/closedPatients.js';
import { shouldMaskPatientIdentity } from '../../imports/api/patientPrivacy.js';

const callServer=Meteor.callAsync.bind(Meteor), originalCall=Meteor.call.bind(Meteor);
const sessionError=()=>new Meteor.Error('backup-session-changed','La sessione è cambiata. Riapri il gestionale con l’utente corretto.');
function sessionContext() {
  const owner=user?._id,role=user?.profile?.role,casId=status?.casId,session=generation;
  const valid=()=>!!owner && Meteor.userId()===owner && Meteor.user()?.profile?.role===role && user?._id===owner &&
    generation===session && (!casId || status?.casId===casId);
  return {valid,check:()=>{if(!valid())throw sessionError();}};
}
async function rpc(name,...args) {
  const operation=sessionContext();operation.check();
  const result=await callServer(name,...args);operation.check();return result;
}
const listeners=new Set();let version=0, generation=0, user=null, status=null, device=null, key=null, config=null, configVersion=0;
let state={phase:'idle',message:''}, queue=Promise.resolve(), patients=new Map(),reads={},preparedImport=null,importGeneration=0;
let databasePatients=new Map(),closedPatientsLoaded=false;
let pendingRecoveryExport=null,gvpCommands=[],savingCount=0,patientMergeActive=false;
const scope=()=>status.casId;
const context=(id,v,recipient='cas')=>`hlc-patients:1:${scope()}:${id}:${v}:${recipient}`;
const encode=value=>EJSON.stringify(value), decode=value=>EJSON.parse(value);
const seal=(value,id,v,k=key,recipient='cas')=>encrypt(k,encode(value),context(id,v,recipient));
const unseal=async(box,id,v,k=key,recipient='cas')=>decode(await decrypt(k,box,context(id,v,recipient)));
const casRole=()=>['Presidente','CAS'].includes(status?.role);
const usesCasKey=()=>casRole() || status?.archiveMode==='cas';
const readStatus=()=>user?.profile?.role==='GVP'?rpc('hlc.patientBackupStatus','cas'):rpc('hlc.patientBackupStatus');
const loadSnapshot=since=>usesCasKey()?rpc('hlc.patientBackupLoad',since,'cas',!closedPatientsLoaded):rpc('hlc.patientBackupLoad',since,undefined,!closedPatientsLoaded);
const archiveEnabled=()=>status?.closedPatientStorage && status.migrated;
function visiblePatient(patient) {
  if(patient.presidentId!==scope())throw new Error('Il backup contiene dati di un altro CAS.');
  if(status?.role!=='GVP')return patient;
  if(patient.deleted || isFollowUpPatient(patient) || ![...(patient.gvpIds || []),patient.gvpId].includes(user._id))return null;
  const projection=pickGvpPatientFields(maskedPatient(patient),status.sharedFields || DEFAULT_GVP_PATIENT_SHARED_FIELDS);
  projection._backupNotifications=(patient._backupNotifications || []).filter(notice=>notice.recipientId===user._id);
  return projection;
}
function visibleConfig(value) {
  return casRole()?value:{gvpKeys:{[user._id]:value.gvpKeys?.[user._id]},sharedFields:value.sharedFields};
}
async function restoreVisiblePatients() {
  const restored=new Map();
  for(const record of Object.values(device.records || {})) {
    if(record.archived)continue;
    const value=await unseal(record.box,record.id,record.version,key,usesCasKey()?'cas':user._id);
    const patient=visiblePatient(value);
    if(patient)restored.set(record.id,{...patient,__backupVersion:record.version});
  }
  patients=restored;
  mergeDatabasePatients();
  await restoreGvpCommands();
}
// Le note restano cifrate nella copia locale; la vista anticipa solo i comandi
// del GVP corrente ancora in attesa di integrazione da parte del CAS.
async function restoreGvpCommands() {
  gvpCommands=[];
  if(status?.role!=='GVP')return;
  const commandCode=config?.gvpKeys?.[user._id];
  const commandKey=usesCasKey()?(commandCode?await keyFromCode(commandCode):null):key;
  if(!commandKey)return;
  const commands=new Map((device.gvpCommands || []).filter(command=>command.userId===user._id).map(command=>[command.id,command]));
  if(device.gvpPending)commands.set(device.gvpPending.id,device.gvpPending);
  for(const command of commands.values()) {
    const input=decode(await decrypt(commandKey,command.box,scope()+':command:'+user._id+':'+command.id));
    if(['addPatientNote','updatePatientNote','deletePatientNote'].includes(input.method))gvpCommands.push({...input,commandId:command.id});
  }
}
function displayedPatients() {
  if(status?.role!=='GVP' || !gvpCommands.length)return patients;
  const visible=new Map(patients);
  for(const command of gvpCommands) {
    try {
      const change=applyPatientOperation({...command,commandCreatedAt:command.createdAt,patients:visible,actor:user,casId:scope(),members:[]});
      for(const patient of change.changes) {
        const noteId=command.method==='addPatientNote'?`${user._id}:${command.commandId}`:command.args[1];
        patient.gvpNotes=patient.gvpNotes.map(note=>note.id===noteId?{...note,pendingSync:true}:note);
        visible.set(patient._id,patient);
      }
    }catch{/* Un comando non può ripristinare pazienti rimossi o non più assegnati. */}
  }
  return visible;
}
function mergeDatabasePatients() {
  for(const [id,patient] of patients)if(patient.__storedInDatabase)patients.delete(id);
  for(const [id,patient] of databasePatients)patients.set(id,patient);
}
function acceptDatabasePatients(snapshot) {
  if(!snapshot.closedPatientsLoaded)return;
  const next=snapshot.allClosedPatients?new Map():new Map(databasePatients);
  for(const record of snapshot.records || [])if(record.archived)next.delete(record.id);
  for(const record of snapshot.databasePatients || []) {
    if(record.presidentId!==scope() || !record.__storedInDatabase || !Number.isSafeInteger(record.__backupVersion) ||
      [record.firstName,record.lastName,record.details?.maidenName].some(value=>value!==undefined && value!==CLOSED_PATIENT_MASK))throw new Error('Il caso archiviato non è correttamente mascherato.');
    const patient=visiblePatient(record);
    if(patient)next.set(record._id,{...patient,__storedInDatabase:true,__backupVersion:record.__backupVersion});
  }
  databasePatients=next;closedPatientsLoaded=true;
}
function purgeLocalHistory() {
  const ids=Object.values(device.records || {}).filter(record=>record.archived).map(record=>record.id);
  for(const historic of device.history || [])for(const id of ids)delete historic.records?.[id];
}
export const subscribe=listener=>{listeners.add(listener);return()=>listeners.delete(listener);};
export const getVersion=()=>version;
export const getState=()=>({...state,status,accountId:sessionContext().valid()?user?._id:null,patientMergeActive,pending:!!device?.pending,saving:savingCount>0 && Meteor.userId()===user?._id,
  closedCandidateCount:casRole()?[...patients.values()].filter(patient=>!patient.__storedInDatabase && !patient.deleted && shouldMaskPatientIdentity(patient)).length:0});
function emit(next={}) {state={...state,...next};version++;for(const listener of listeners)listener();}
function exclusive(fn) {const task=queue.then(fn);queue=task.catch(()=>{});return task;}
async function persist() {
  const operation=sessionContext();operation.check();
  await saveDevice(user._id,{...device,key,casId:scope()});operation.check();
}
function showPatients() {
  PatientsCollection.remove({});PatientReportDataCollection.remove({});PatientNotificationsCollection.remove({});
  if(Meteor.userId()!==user?._id || Meteor.user()?.profile?.role!==status?.role)return;
  for(const patient of displayedPatients().values()) {
    if(patient.deleted)continue;
    // Statistiche e schede vengono ricostruite soltanto nella memoria del dispositivo.
    PatientReportDataCollection.insert(structuredClone(patient));
    if(isFollowUpPatient(patient) && !canViewPatientFollowUp(user,patient))continue;
    PatientsCollection.insert(maskedPatient(patient));
  }
  showNotifications();
}
function showNotifications(){PatientNotificationsCollection.remove({});if(!sessionContext().valid())return;for(const notice of patientNotifications(patients.values(),user,reads))PatientNotificationsCollection.insert(notice);}
async function absorb(snapshot) {
  if(!snapshot)throw new Error('Il Presidente deve predisporre l’archivio del CAS.');
  if(snapshot.revision<device.revision)throw new Error('Il backup remoto è precedente alla copia locale. Recupero interrotto.');
  acceptDatabasePatients(snapshot);
  if(status.role==='GVP')device.gvpCommands=snapshot.commands || [];
  if(snapshot.revision===device.revision){
    const archived=snapshot.records.filter(record=>record.archived);
    for(const record of archived){device.records[record.id]=record;patients.delete(record.id);}
    if(archived.length){purgeLocalHistory();await persist();}
    mergeDatabasePatients();await restoreGvpCommands();await persist();showPatients();return;
  }
  const previous=device.revision?{revision:device.revision,records:device.records,config:device.config}:null;
  const next=structuredClone(device.records || {});
  if(usesCasKey())device.passwordAccess=snapshot.passwordAccess || null;
  if(snapshot.config) {
    config=visibleConfig(await unseal(snapshot.config.box,'config',snapshot.config.version));configVersion=snapshot.config.version;
    device.config=snapshot.config;
  }
  for(const record of snapshot.records) {
    if(record.archived){next[record.id]=record;patients.delete(record.id);continue;}
    if(record.revoked) {delete next[record.id];patients.delete(record.id);continue;}
    const value=await unseal(record.box,record.id,record.version,key,usesCasKey()?'cas':user._id);
    const patient=visiblePatient(value);
    next[record.id]=record;
    if(patient)patients.set(record.id,{...patient,__backupVersion:record.version});
    else patients.delete(record.id);
  }
  device.records=next;device.revision=snapshot.revision;
  if(previous)device.history=[previous,...(device.history || [])].slice(0,20);
  purgeLocalHistory();mergeDatabasePatients();
  await restoreGvpCommands();await persist();showPatients();
}
async function flush() {
  if(!device.pending)return;
  await persist();
  const pending=device.pending;
  const changes={...pending.changes};
  if(changes.archives)changes.archives=await Promise.all(changes.archives.map(async entry=>entry.deleted?entry:
    {id:entry.id,expectedVersion:entry.expectedVersion,patient:await unseal(entry.box,entry.id,entry.expectedVersion+1,key,'archive-pending')}));
  try {await rpc('hlc.patientBackupCommit',changes);}
  catch(error) {
    if(error.error!=='backup-conflict')throw error;
    // Una risposta persa dopo il salvataggio non deve duplicare la modifica.
    const remote=await loadSnapshot(0);
    const committed=pending.changes.records.length+(changes.archives?.length || 0)>0 && pending.changes.records.every(record=>
      remote.records.some(r=>r.id===record.id && r.version===record.expectedVersion+1 && r.box?.data===record.box.data)) &&
      (changes.archives || []).every(entry=>remote.records.some(record=>record.id===entry.id && record.archived && record.version===entry.expectedVersion+1 && record.deleted===(entry.deleted===true)));
    if(!committed){emit({phase:'conflict',message:error.reason || error.message});throw error;}
  }
  device.pending=null;await persist();
}
let nextEmailReminderSync=0;
async function syncEmailReminders() {
  if(Date.now()<nextEmailReminderSync || !device || !status?.canWrite)return;
  nextEmailReminderSync=Date.now()+60000;
  try {
    const plans=[...patients.values()].map(patient=>patientEmailReminderPlan(patient,status.members));
    const changed=plans.filter(plan=>plan.version && device.emailReminderPlans?.[plan.patientId]!==JSON.stringify(plan));
    for(let i=0;i<changed.length;i+=100){const batch=changed.slice(i,i+100);await rpc('hlc.patientBackupSyncEmailReminders',batch);device.emailReminderPlans ||= {};for(const plan of batch)device.emailReminderPlans[plan.patientId]=JSON.stringify(plan);await persist();}
  }catch(error){console.warn('Promemoria email: sincronizzazione da riprovare.',error.error || error.code || error.name);}
}
async function ensureConfig() {
  if(!casRole() || !status.canWrite)return;
  const next=structuredClone(config), proofs={};let changed=false;
  const policy=JSON.stringify([status.sharedFields,status.members.filter(u=>!u.profile.disabled).map(u=>[u._id,u.profile.role]).sort()]);
  if(next.policy!==policy) {next.sharedFields=status.sharedFields;next.policy=policy;changed=true;}
  for(const member of status.members.filter(u=>u.profile.role==='GVP' && !u.profile.disabled)) {
    if(!next.gvpKeys[member._id]) {
      const code=createCode(),memberKey=await keyFromCode(code);
      next.gvpKeys[member._id]=code;
      proofs[member._id]=await encrypt(memberKey,{kind:'gvp-patient-backup'},scope()+':gvp:'+member._id);
      changed=true;
    }
  }
  if(changed) {
    await rpc('hlc.patientBackupCommit',{records:[],config:{expectedVersion:configVersion,box:await seal(next,'config',configVersion+1)},proofs});
    await absorb(await loadSnapshot(device.revision));
  }
  if(config.appliedPolicy!==policy) {
    const records=[...patients.values()].filter(patient=>!patient.__storedInDatabase);
    for(let i=0;i<records.length;i+=50)await commit(records.slice(i,i+50),[],[],{keepClosedInBackup:true});
    const completed={...config,appliedPolicy:policy};
    await rpc('hlc.patientBackupCommit',{records:[],config:{expectedVersion:configVersion,box:await seal(completed,'config',configVersion+1)}});
    await absorb(await loadSnapshot(device.revision));
  }
}
async function prepareRecord(patient,expectedVersion,sharedFields=config.sharedFields || DEFAULT_GVP_PATIENT_SHARED_FIELDS) {
  const value=structuredClone(patient);delete value.__backupVersion;
  const views={},v=expectedVersion+1;
  if(!value.deleted && !isFollowUpPatient(value)) {
    for(const id of [...new Set([...(value.gvpIds || []),value.gvpId].filter(Boolean))]) {
      if(!config.gvpKeys[id] || !status.members.some(u=>u._id===id && !u.profile.disabled))continue;
      const memberKey=await keyFromCode(config.gvpKeys[id]);
      const projection=pickGvpPatientFields(maskedPatient(value),sharedFields);
      projection._backupNotifications=(value._backupNotifications || []).filter(n=>n.recipientId===id);
      views[id]=await seal(projection,value._id,v,memberKey,id);
    }
  }
  return {id:value._id,expectedVersion,box:await seal(value,value._id,v),views};
}
async function commit(changed,removed=[],acknowledge=[],{keepClosedInBackup=false}={}) {
  const records=[],archives=[];
  for(const patient of changed) {
    const expectedVersion=patients.get(patient._id)?.__backupVersion || device.records?.[patient._id]?.version || 0;
    if(archiveEnabled() && shouldMaskPatientIdentity(patient) && (patient.__storedInDatabase || !keepClosedInBackup))archives.push({id:patient._id,expectedVersion,box:await seal(prepareClosedPatient(patient),patient._id,expectedVersion+1,key,'archive-pending')});
    else records.push(await prepareRecord(patient,expectedVersion));
  }
  for(const patient of removed) {
    if(patient.__storedInDatabase)archives.push({id:patient._id,expectedVersion:patient.__backupVersion,deleted:true});
    else records.push(await prepareRecord({_id:patient._id,presidentId:scope(),deleted:true,_backupNotifications:patient._backupNotifications || []},patient.__backupVersion));
  }
  const emailNotices=[...changed,...removed].flatMap(patient=>newPatientEmailNotices(patients.get(patient._id),patient));
  const emailReminderPlans=[...changed,...removed].map(patient=>({...patientEmailReminderPlan(patient,status.members),version:(patients.get(patient._id)?.__backupVersion || device.records?.[patient._id]?.version || 0)+1}));
  device.pending={changes:{records,acknowledge,emailReminderPlans,...(archives.length?{archives}:{}),...(emailNotices.length?{emailNotices}:{})},savedAt:new Date().toISOString()};
  await persist(); // Nessuna scrittura remota finché la copia locale non è stata conservata.
  await flush();await absorb(await loadSnapshot(device.revision));
  const savedIds=new Set([...changed,...removed].map(patient=>patient._id));
  if(device.mergeRecoveries?.some(entry=>savedIds.has(entry.patientId))){
    device.mergeRecoveries=device.mergeRecoveries.filter(entry=>!savedIds.has(entry.patientId));await persist();
  }
}
async function processCommands(commands) {
  for(const command of commands || []) {
    const code=config.gvpKeys[command.userId],actor=status.members.find(u=>u._id===command.userId && !u.profile.disabled);
    if(!code || !actor)continue;
    const memberKey=await keyFromCode(code);
    try {
      const input=decode(await decrypt(memberKey,command.box,scope()+':command:'+command.userId+':'+command.id));
      if(!['addPatientNote','updatePatientNote','deletePatientNote'].includes(input.method))throw new Error('Modifica GVP non valida.');
      const change=applyPatientOperation({method:input.method,args:input.args,commandId:command.id,commandCreatedAt:input.createdAt,patients,actor,casId:scope(),members:status.members});
      await commit(change.changes.map(p=>withPatientNotifications(patients.get(p._id),p,actor,status.members)),change.removed,[command.id],{keepClosedInBackup:true});
    }catch(error){if(device.pending)throw error;await commit([],[],[command.id]);}
  }
}
function requireArchiveInitialization(stored) {
  key=null;patients.clear();databasePatients.clear();closedPatientsLoaded=false;
  PatientsCollection.remove({});PatientReportDataCollection.remove({});PatientNotificationsCollection.remove({});
  const pending=stored?.casId===scope() && (stored.pending || stored.gvpPending);
  emit({phase:pending?'error':status.role==='Presidente'?'initialize':'waiting',
    message:pending?'Il backup condiviso non è più presente, ma questo dispositivo conserva modifiche non inviate. La copia locale è conservata: verifica queste modifiche prima di creare un nuovo archivio.':''});
}
async function sync() {
  if(!key || !user || !status)return;
  const fresh=await readStatus();
  if(fresh.casId!==scope() || fresh.role!==status.role)throw new Meteor.Error('not-authorized','L’appartenenza al CAS o i permessi sono cambiati. Accedi nuovamente.');
  if(status.role==='GVP' && fresh.archiveMode!==status.archiveMode) {
    status=fresh;key=null;patients.clear();
    PatientsCollection.remove({});PatientReportDataCollection.remove({});PatientNotificationsCollection.remove({});
    emit({phase:'unlock',message:'Apri il backup completo con la password o il codice di recupero del CAS. Le eventuali note in attesa restano conservate.'});return;
  }
  const visibilityChanged=status.role==='GVP' && JSON.stringify(fresh.sharedFields)!==JSON.stringify(status.sharedFields);
  if(visibilityChanged)closedPatientsLoaded=false;
  status=fresh;
  if(!fresh.initialized){requireArchiveInitialization(device);return;}
  user=Meteor.user() || user;
  if(status.databaseRecoveryRequired) {
    if(status.role!=='Presidente' || !status.canWrite) {
      emit({phase:'waiting',message:'Il Presidente deve completare il recupero dei pazienti originali nel database.'});return;
    }
    emit({phase:'loading',message:'Verifica e recupero dei pazienti originali nel database. I record presenti non verranno sovrascritti…'});
    const recovery=await rpc('hlc.patientBackupDatabaseRecoveryRead');
    if(recovery.required) {
      // Verifica l'intera copia prima di inviare qualsiasi record al database originale.
      const originals=[];
      for(const record of recovery.records) {
        const original=await unseal(record.box,record.id,record.version);
        if(original._id!==record.id || original.presidentId!==scope() || original.deleted)throw new Error('La copia originale non è valida: recupero interrotto.');
        originals.push(original);
      }
      for(let i=0;i<originals.length;i+=50)await rpc('hlc.patientBackupDatabaseRecoveryApply',recovery.token,originals.slice(i,i+50));
    }
    status=await readStatus();
    if(status.databaseRecoveryRequired)throw new Error('Il recupero degli originali nel database non è ancora completo. Riprova.');
  }
  await flush();
  if(casRole() && status.canWrite && status.pendingClosedArchiveCount) {
    await rpc('hlc.patientBackupResumeClosed');status=await readStatus();
  }
  if(!casRole() && device.gvpPending) {
    await rpc('hlc.patientBackupCommand',device.gvpPending.id,device.gvpPending.box);
    device.gvpPending=null;await persist();
  }
  const snapshot=await loadSnapshot(device.revision);
  await absorb(snapshot);
  if(visibilityChanged && usesCasKey()){await restoreVisiblePatients();showPatients();}
  if(casRole() && status.canWrite) {await ensureConfig();await processCommands(snapshot.commands);await syncEmailReminders();}
  showNotifications();emit({phase:status.migrated?'ready':status.role==='Presidente'?'migration':'waiting',message:'Backup caricato e sincronizzato.'});
}
async function beginSession(account) {
  const session=++generation;nextEmailReminderSync=0;
  user=account;key=null;device=null;status=null;config=null;patients=new Map();
  databasePatients=new Map();closedPatientsLoaded=false;gvpCommands=[];savingCount=0;patientMergeActive=false;
  PatientsCollection.remove({});PatientReportDataCollection.remove({});PatientNotificationsCollection.remove({});
  if(!account || account.profile?.role==='Admin'){emit({phase:'idle',message:''});return;}
  emit({phase:'loading',message:'Caricamento del backup pazienti del tuo CAS…'});
  try {
    if(!globalThis.crypto?.subtle)throw new Error('Per aprire il backup cifrato usa HTTPS oppure localhost su questo computer.');
    const info=await readStatus();if(session!==generation)return;
    status=info;
    const stored=await readDevice(account._id);if(session!==generation)return;
    if(stored?.casId && stored.casId!==info.casId && (stored.pending || stored.gvpPending)) {
      emit({phase:'error',message:'Su questo dispositivo c’è una modifica in attesa del CAS precedente. È stata conservata: completa il salvataggio con il CAS precedente prima di sostituire la copia locale.'});return;
    }
    if(!info.initialized){requireArchiveInitialization(stored);return;}
    if(stored?.casId===info.casId && stored.key) {
      if(info.role==='GVP' && usesCasKey() && stored.archiveMode!=='cas') {
        device=stored;
        emit({phase:'unlock',message:'Il GVP ora carica il backup completo: inserisci la password o il codice di recupero del CAS. Continuerai a vedere solo i pazienti assegnati a te.'});return;
      }
      device=stored;key=stored.key;
      try {
        const proof=await decrypt(key,info.verifier,usesCasKey()?scope()+':verifier':scope()+':gvp:'+account._id);
        if(!proof.kind)throw new Error('Codice archivio non valido.');
        if(device.config) {config=visibleConfig(await unseal(device.config.box,'config',device.config.version));configVersion=device.config.version;}
        reads=device.reads?await unseal(device.reads,'reads',1):{};
        await restoreVisiblePatients();
      }catch {
        key=null;patients.clear();
        emit({phase:'unlock',message:'La copia locale non è leggibile. Inserisci la password o il codice del CAS per recuperarla. Le modifiche in attesa restano conservate.'});return;
      }
      showPatients();await sync();return;
    }
    emit({phase:!info.initialized?(info.role==='Presidente'?'initialize':'waiting'):info.verifier?'unlock':'waiting',message:''});
  } catch(error) {if(session===generation)emit({phase:'error',message:error.reason || error.message});}
}
export function begin(account) {
  cancelBackupImport();
  emit({phase:account && account.profile?.role!=='Admin'?'loading':'idle',message:'Caricamento del backup pazienti…'});
  PatientsCollection.remove({});PatientReportDataCollection.remove({});PatientNotificationsCollection.remove({});
  return exclusive(()=>beginSession(account));
}
export async function initialize(code,password) {
  const operation=sessionContext();
  emit({phase:'loading',message:'Preparazione del backup cifrato del CAS…'});
  try {
    const k=await keyFromCode(code),initial={gvpKeys:{},sharedFields:DEFAULT_GVP_PATIENT_SHARED_FIELDS};
    const passwordAccess=password===undefined?undefined:await createPasswordAccess(code,password,scope(),1);
    operation.check();
    try {
      await rpc('hlc.patientBackupInitialize',await encrypt(k,{kind:'cas-patient-backup'},scope()+':verifier'),
        await encrypt(k,encode(initial),context('config',1)),passwordAccess);
    }catch(error) {
      const observed=await readStatus().catch(()=>null);
      if(!observed?.initialized)throw error;
      try{await decrypt(k,observed.verifier,scope()+':verifier');}
      catch {
        status=observed;emit({phase:'unlock',message:'Il backup è già stato predisposto da un’altra sessione. Usa la password o il codice già conservati dal CAS.'});return false;
      }
      status=observed;
    }
    await unlock(code);
    operation.check();
    return ['migration','ready'].includes(state.phase);
  } catch(error) {if(operation.valid())emit({phase:'error',message:error.reason || error.message});return false;}
}
export async function unlock(credential) {
  const owner=user?._id,casId=status?.casId,session=generation;
  const sameSession=()=>owner && Meteor.userId()===owner && user?._id===owner && generation===session;
  let step='status';
  emit({phase:'loading',message:'Apertura e verifica del backup cifrato…'});
  try {
    status=await readStatus();let code=credential;
    if(!sameSession() || status.casId!==casId)throw new Error('La sessione è cambiata. Accedi nuovamente.');
    step='credential';
    if(usesCasKey() && status.passwordAccess) {
      try{code=await openPasswordAccess(credential,status.passwordAccess,scope());}
      catch(error){if(!/^HLC1-[A-Za-z0-9+/]{43}=$/.test(String(credential).trim()))throw error;}
    }
    const k=await keyFromCode(code);
    step='verifier';
    await decrypt(k,status.verifier,usesCasKey()?scope()+':verifier':scope()+':gvp:'+user._id);
    step='local-read';
    const previous=device || await readDevice(owner);let previousReads={};
    if(previous?.casId && previous.casId!==scope() && (previous.pending || previous.gvpPending))
      throw new Error('Una modifica del CAS precedente è ancora conservata sul dispositivo. Completa prima quel salvataggio; la copia locale non è stata sovrascritta.');
    if(previous?.reads) {
      try{previousReads=decode(await decrypt(k,previous.reads,context('reads',1)));}
      catch{try{if(previous.key)previousReads=decode(await decrypt(previous.key,previous.reads,context('reads',1)));}catch{/* Solo le preferenze di lettura possono essere ricostruite. */}}
    }
    const pending=previous?.pending || null;
    if(pending) {
      step='pending';
      if(status.role==='GVP')throw new Error('È presente una modifica locale da conservare. Contatta il CAS prima di cambiare copia.');
      const candidates=[...(pending.changes.records || []).map(record=>({...record,recipient:'cas'})),
        ...(pending.changes.archives || []).filter(record=>!record.deleted).map(record=>({...record,recipient:'archive-pending'}))];
      for(const record of candidates) {
        let value;
        try{value=decode(await decrypt(k,record.box,context(record.id,record.expectedVersion+1,record.recipient)));}
        catch{throw new Error('Una modifica in attesa non è leggibile. La copia locale non è stata sovrascritta: conserva questo dispositivo per il recupero.');}
        if(value._id!==record.id || value.presidentId!==scope())throw new Error('La modifica locale non appartiene a questo archivio. Nessun dato è stato sostituito.');
      }
    }
    if(!sameSession())throw new Error('La sessione è cambiata. Accedi nuovamente.');
    step='local-save';
    key=k;patients=new Map();reads=previousReads;databasePatients=new Map();closedPatientsLoaded=false;
    device={revision:0,records:{},pending,casId:scope(),archiveMode:usesCasKey()?'cas':'gvp',passwordAccess:status.passwordAccess || null};
    if(status.role==='GVP' && previous?.gvpPending)device.gvpPending=previous.gvpPending;
    if(Object.keys(reads).length)device.reads=await seal(reads,'reads',1);
    if(!sameSession())throw sessionError();
    await persist();step='sync';await exclusive(sync);
    try {navigator.storage?.persist?.()?.catch?.(()=>{});}catch{/* Persistence permission is optional; the encrypted local write above is required. */}
    return !!key && ['ready','migration','waiting'].includes(state.phase);
  } catch(error) {
    if(!sameSession())return false;
    const failures={
      status:['00','Impossibile verificare l’archivio condiviso. Controlla la connessione e riprova.'],
      credential:['01','Password del backup non corretta oppure formato del codice di recupero non valido.'],
      verifier:['02','Non è stato possibile verificare il codice per questo archivio. Controlla che il codice di recupero appartenga a questo CAS.'],
      'local-read':['03','Il codice è stato verificato, ma il browser non riesce a leggere la copia locale. Contatta l’assistenza senza cancellare i dati del sito.'],
      pending:['04','Il codice è stato verificato, ma ci sono modifiche locali in attesa che non è stato possibile recuperare. Conserva questo dispositivo e contatta l’assistenza.'],
      'local-save':['03','Il codice è stato verificato, ma il browser non riesce a salvare la copia locale. Verifica lo spazio disponibile e le impostazioni del browser.'],
      sync:['05','L’accesso è stato verificato, ma il caricamento o la sincronizzazione dell’archivio non sono riusciti. Controlla la connessione e contatta l’assistenza se il problema continua.'],
    };
    const [diagnostic,message]=failures[step];
    key=null;emit({phase:'unlock',message:message+' [HLC-BKP-'+diagnostic+']'});
    return false;
  }
}
export async function revealBackupRecoveryCode(password) {
  return exclusive(async()=>{
    const account=Meteor.user();
    if(!key || state.phase!=='ready' || status?.role!=='Presidente' || account?.profile?.role!=='Presidente' || account.profile.disabled || account._id!==user?._id)throw new Error('Solo il Presidente può visualizzare il codice di recupero dopo aver aperto l’archivio.');
    const owner=account._id,casId=scope(),info=await readStatus();
    const sameSession=()=>Meteor.userId()===owner && Meteor.user()?.profile?.role==='Presidente' && !Meteor.user()?.profile?.disabled && user?._id===owner && scope()===casId && state.phase==='ready';
    if(!sameSession() || info.casId!==casId || info.role!=='Presidente')throw new Error('La sessione è cambiata. Riapri la sezione Backup.');
    if(!info.passwordAccess)throw new Error('Imposta prima una password del backup usando il codice di recupero che hai conservato.');
    const code=await openPasswordAccess(password,info.passwordAccess,casId);
    await decrypt(await keyFromCode(code),info.verifier,casId+':verifier');
    if(!sameSession())throw new Error('La sessione è cambiata. Riapri la sezione Backup.');
    return code;
  });
}
export async function changeBackupPassword(currentCredential,newPassword,{useRecoveryCode=false}={}) {
  validateNewBackupPassword(newPassword);
  return exclusive(async()=>{
    if(!key || state.phase!=='ready' || status?.role!=='Presidente' || Meteor.user()?.profile?.role!=='Presidente')throw new Error('Solo il Presidente può cambiare la password del backup dopo aver aperto l’archivio.');
    const owner=user._id,casId=scope(),info=await readStatus();
    if(info.casId!==casId || info.role!=='Presidente' || Meteor.userId()!==owner)throw new Error('La sessione è cambiata. Riapri la sezione Backup.');
    let code;
    if(info.passwordAccess && !useRecoveryCode)code=await openPasswordAccess(currentCredential,info.passwordAccess,casId);
    else {code=String(currentCredential || '').trim();await keyFromCode(code);}
    const verifiedKey=await keyFromCode(code);
    try {await decrypt(verifiedKey,info.verifier,casId+':verifier');}
    catch{throw new Error('La password o il codice di recupero non corrisponde a questo CAS.');}
    const expectedVersion=info.passwordAccess?.version || 0;
    const access=await createPasswordAccess(code,newPassword,casId,expectedVersion+1);
    if(Meteor.userId()!==owner)throw new Error('La sessione è cambiata. Operazione annullata.');
    let saved;
    try {saved=await rpc('hlc.patientBackupSetPassword',expectedVersion,access);}
    catch(error) {
      // Se la risposta è andata persa, verifica il salvataggio senza generare un’altra password.
      const observed=await readStatus().catch(()=>null);
      if(observed?.casId!==casId || observed.passwordAccess?.version!==access.version || observed.passwordAccess?.salt!==access.salt || observed.passwordAccess?.box?.data!==access.box.data) {
        if(observed?.casId===casId && Meteor.userId()===owner){status=observed;emit();}
        if(!error.error)throw new Error('Impossibile confermare il cambio. La nuova password potrebbe essere già attiva; il codice di recupero resta valido.');
        throw error;
      }
      saved={version:observed.passwordAccess.version,revision:observed.revision};
    }
    if(Meteor.userId()!==owner || saved?.version!==access.version)throw new Error('La sessione è cambiata o la conferma non è valida. Riapri la sezione Backup.');
    status={...info,passwordAccess:access,revision:saved.revision};device.passwordAccess=access;
    await persist().catch(()=>{});emit();return {version:access.version};
  });
}
export async function refresh() {
  if(!key || (state.phase!=='ready' && !(state.phase==='waiting' && status?.databaseRecoveryRequired)) || !user)return;
  const operation=sessionContext();
  try {await exclusive(sync);}catch(error) {
    if(!operation.valid())return;
    if(error.error==='not-authorized' || error.error==='backup-session-changed') {
      key=null;patients.clear();PatientsCollection.remove({});PatientReportDataCollection.remove({});PatientNotificationsCollection.remove({});
      emit({phase:'error',message:error.reason || 'Accesso al backup non autorizzato.'});return;
    }
    if(state.phase!=='conflict')emit({message:error.reason || 'Sincronizzazione non disponibile. La copia locale è conservata.'});
  }
}
export async function migrate() {
  const operation=sessionContext();
  emit({phase:'loading',message:'Caricamento dei pazienti esistenti e creazione delle copie cifrate…'});
  try {
    const fresh=await readStatus();
    operation.check();
    if(fresh.casId!==scope() || fresh.role!=='Presidente')throw new Error('Il primo trasferimento è riservato al Presidente del CAS corrente.');
    status=fresh;
    if(fresh.migrated){await exclusive(sync);return true;}
    if(device.pending)await exclusive(sync);
    const migration=await rpc('hlc.patientBackupMigrationRead');
    operation.check();
    for(let i=0;i<migration.records.length;i+=50) {
      const records=migration.records.slice(i,i+50);
      await exclusive(()=>{operation.check();return commit(records);});
      operation.check();
      emit({message:`Backup cifrato: ${Math.min(i+50,migration.records.length)} di ${migration.records.length} pazienti verificati.`});
    }
    // Verifica leggendo nuovamente tutti i dati cifrati dal server; gli originali restano nel database.
    const encrypted=await loadSnapshot(0);
    operation.check();
    for(const original of migration.records) {
      const record=encrypted.records.find(r=>r.id===original._id);
      if(!record || encode(await unseal(record.box,record.id,record.version))!==encode(original))throw new Error('Verifica del backup non riuscita: i dati originali restano conservati.');
      operation.check();
    }
    downloadFile('HLC-backup-pazienti-cifrato-'+Date.now()+'.json',await rpc('hlc.patientBackupExport'));
    await rpc('hlc.patientBackupMigrationComplete',migration.token);await exclusive(sync);
  } catch(error) {
    if(!operation.valid())return false;
    const observed=await readStatus().catch(()=>null);
    if(observed?.casId===status?.casId && observed.migrated) {
      status=observed;
      try{await exclusive(sync);return true;}
      catch(syncError){if(operation.valid())emit({phase:'error',message:syncError.reason || syncError.message});return false;}
    }
    emit({phase:state.phase==='conflict'?'conflict':'migration',message:error.reason || error.message});return false;
  }
}
export function setPatientMergeActive(active) {patientMergeActive=!!active;emit();}

// Keep the loading dialog open across reloads and automatic merge retries.
export async function withPatientSaving(operation) {
  const session=generation;const owner=sessionContext();owner.check();
  savingCount++;emit();
  try {const result=await operation(owner.check);owner.check();return result;}
  finally {if(session===generation){savingCount=Math.max(0,savingCount-1);emit();}}
}

// Load the latest shared copy for automatic or manual merge. A rejected write stays in
// recovery, never retried over the newly loaded shared version.
export async function reloadPatientForMerge(id) {
  return exclusive(async()=>{
    const operation=sessionContext();operation.check();
    if(!key || !['ready','conflict'].includes(state.phase) || !casRole())throw new Error('Riapri il backup prima di ricaricare il paziente.');
    const freshStatus=await readStatus();
    if(freshStatus.casId!==scope() || !freshStatus.canWrite || freshStatus.role!==status.role)throw sessionError();
    const snapshot=await rpc('hlc.patientBackupLoad',0,'cas',true);
    if(!snapshot || snapshot.revision<device.revision)throw new Error('La versione condivisa non è disponibile. Le tue modifiche restano nella scheda.');
    const record=snapshot.records.find(record=>record.id===id);
    if(!record || record.revoked || record.archived)throw new Error('Il paziente è stato rimosso o archiviato. Le tue modifiche restano nella scheda.');
    const latest=visiblePatient(await unseal(record.box,id,record.version));operation.check();
    if(!latest || latest.deleted || ['Dimesso','Deceduto','Trasferito'].includes(latest.status))throw new Error('Il paziente è stato concluso o non è più disponibile. Le tue modifiche restano nella scheda.');
    const pending=device.pending;
    if(pending) {
      const changes=pending.changes,entries=[...(changes.records || []),...(changes.archives || [])];
      if(entries.length!==1 || entries[0].id!==id || entries[0].deleted || (changes.acknowledge || []).length ||
        Object.keys(changes).some(key=>!['records','archives','acknowledge','emailNotices','emailReminderPlans'].includes(key)) ||
        (changes.emailNotices || []).some(notice=>notice.patientId!==id) || (changes.emailReminderPlans || []).some(plan=>plan.patientId!==id))
        throw new Error('Ci sono altre modifiche in attesa. Conserva una copia dalla sezione Backup prima di proseguire.');
      device.mergeRecoveries=[...(device.mergeRecoveries || []),{patientId:id,pending:structuredClone(pending)}];
      device.pending=null;
      try {await persist();}catch(error){device.pending=pending;throw error;}
    }
    try {await absorb(snapshot);operation.check();}
    catch(error){if(pending){device.pending=pending;await persist();}throw error;}
    emit({phase:'ready',message:''});
    return applyPatientOperation({method:'getPatientDetails',args:[id],patients:displayedPatients(),actor:user,casId:scope(),members:status.members}).result;
  });
}

export async function invoke(method,args) {
  const writing=method!=='getPatientDetails',session=generation;
  if(writing){savingCount++;emit();}
  try {return await exclusive(async()=>{
    if(!key || state.phase!=='ready')throw new Error('Attendi il caricamento del backup pazienti.');
    if(method==='getPatientDetails')return applyPatientOperation({method,args,patients:displayedPatients(),actor:user,casId:scope(),members:status.members}).result;
    await sync();
    if(status.role==='GVP') {
      const id=crypto.randomUUID(),createdAt=new Date().toISOString();
      const change=applyPatientOperation({method,args,commandId:id,commandCreatedAt:createdAt,patients:displayedPatients(),actor:user,casId:scope(),members:[]});
      const commandCode=config?.gvpKeys?.[user._id];
      if(usesCasKey() && !commandCode)throw new Error('Il CAS deve aprire il gestionale per predisporre la sincronizzazione delle note GVP. Poi riprova.');
      const commandKey=usesCasKey()?await keyFromCode(commandCode):key;
      const box=await encrypt(commandKey,encode({method,args,createdAt}),scope()+':command:'+user._id+':'+id);
      device.gvpPending={id,box};await persist();await restoreGvpCommands();showPatients();emit();
      await rpc('hlc.patientBackupCommand',id,box);
      device.gvpCommands=[...(device.gvpCommands || []),{id,box,userId:user._id}];
      device.gvpPending=null;await persist();await restoreGvpCommands();showPatients();
      emit({message:'Nota cifrata inviata al CAS. Verrà integrata alla prossima sincronizzazione di un dispositivo CAS.'});
      return typeof change.result==='object'?{...change.result,pendingSync:true}:change.result;
    }
    if(!status.canWrite)throw new Error('Non puoi modificare i pazienti.');
    const change=applyPatientOperation({method,args,patients,actor:user,casId:scope(),members:status.members});
    const changed=change.changes.map(p=>withPatientNotifications(patients.get(p._id),p,user,status.members));
    const removed=change.removed.map(p=>withPatientNotifications(p,{...p,deleted:true},user,status.members));
    if(archiveEnabled() && changed.some(patient=>!patient.__storedInDatabase && shouldMaskPatientIdentity(patient)) &&
      !globalThis.confirm('Il caso verrà conservato nel database. Nome, cognome e cognome da nubile saranno sostituiti definitivamente da asterischi, anche nello storico modifiche. La scheda completa verrà rimossa dal backup e dalle revisioni sul server. Confermi?'))throw new Error('Archiviazione annullata.');
    await commit(changed,removed);emit();
    return method==='updatePatientPhoneNumbers'?{...change.result,__backupVersion:patients.get(args[0]).__backupVersion}:change.result;
  });} finally {
    if(writing && session===generation){savingCount=Math.max(0,savingCount-1);emit();}
  }
}
export async function archiveClosedPatients() {
  return exclusive(async()=>{
    if(status?.role!=='Presidente' || Meteor.user()?.profile?.role!=='Presidente' || !archiveEnabled() || state.phase!=='ready')throw new Error('Archiviazione riservata al Presidente dopo il caricamento del backup.');
    await sync();
    const ids=[...patients.values()].filter(patient=>!patient.__storedInDatabase && !patient.deleted && shouldMaskPatientIdentity(patient)).map(patient=>patient._id);
    let archived=0;
    for(let i=0;i<ids.length;i+=50) {
      await commit(ids.slice(i,i+50).map(id=>patients.get(id)));archived+=Math.min(50,ids.length-i);
    }
    emit();return {archived};
  });
}
export async function downloadCurrentBackup() {
  return exclusive(async()=>{
    if(!key || state.phase!=='ready')throw new Error('Attendi il caricamento del backup pazienti.');
    if(device.pending || device.gvpPending)throw new Error('Sono presenti modifiche in attesa di salvataggio. Completa la sincronizzazione prima di scaricare il backup.');
    const owner=user._id,casId=scope();
    const value=await rpc('hlc.patientBackupDownload');
    if(Meteor.userId()!==owner || scope()!==casId)throw new Error('La sessione è cambiata. Riapri la sezione Backup.');
    if(value.format!=='hlc-patient-backup' || value.schema!==1 || value.casId!==casId || !Array.isArray(value.records) ||
      !Number.isSafeInteger(value.revision) || value.revision<device.revision || !Number.isFinite(Date.parse(value.createdAt)))throw new Error('La copia ricevuta non è valida o aggiornata. Nessun file è stato scaricato.');
    let patientCount=0;
    for(const record of value.records) {
      const patient=await unseal(record.box,record.id,record.version);
      if(patient._id!==record.id || patient.presidentId!==casId)throw new Error('Verifica del backup non riuscita. Nessun file è stato scaricato.');
      if(!patient.deleted)patientCount++;
    }
    if(value.config)await unseal(value.config.box,'config',value.config.version);
    if(Meteor.userId()!==owner)throw new Error('La sessione è cambiata. Riapri la sezione Backup.');
    downloadFile('HLC-backup-pazienti-'+value.createdAt.replace(/[:.]/g,'-')+'.json',value);
    return {createdAt:value.createdAt,revision:value.revision,patientCount};
  });
}
function requireBackupImport() {
  const account=Meteor.user(),profile=account?.profile;
  if(!key || state.phase!=='ready' || !status?.canWrite || account?._id!==user?._id ||
    profile?.role!=='Presidente')throw new Error('Il caricamento è riservato al Presidente autorizzato, dopo l’apertura dell’archivio.');
  if(device.pending || device.gvpPending)throw new Error('Completa le modifiche in attesa di salvataggio prima di caricare il backup.');
}
export async function inspectBackupFile(file) {
  return exclusive(async()=>{
    preparedImport=null;const inspection=++importGeneration;requireBackupImport();
    const owner=user._id,casId=scope();
    if(typeof file?.text!=='function' || (Number.isFinite(file.size) && file.size>50*1024*1024))throw new Error('Seleziona un backup JSON del gestionale, di dimensione massima 50 MB.');
    let input;try{input=JSON.parse(await file.text());}catch{throw new Error('Il file non è un backup JSON valido.');}
    if(input?.pendingChanges?.archives?.length)throw new Error('Questa copia contiene modifiche in conflitto su casi già archiviati: serve una verifica manuale prima di applicarle.');
    if(input?.format!=='hlc-patient-backup' || input.schema!==1 || input.casId!==casId || !Array.isArray(input.records))throw new Error('Backup non compatibile con questo CAS.');
    const verified=[],ids=new Set();let deletedCount=0;
    for(const record of input.records) {
      if(!record || typeof record.id!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(record.id) || ['__proto__','constructor','prototype'].includes(record.id) ||
        ids.has(record.id) || !Number.isSafeInteger(record.version) || record.version<1)throw new Error('Il backup contiene schede duplicate o riferimenti non validi.');
      ids.add(record.id);
      let patient;try{patient=await unseal(record.box,record.id,record.version);}catch{throw new Error('Impossibile verificare il backup: file danneggiato o codice del CAS diverso.');}
      if(!patient || patient._id!==record.id || patient.presidentId!==casId)throw new Error('Il backup contiene schede non compatibili con questo CAS.');
      if(patient.deleted){deletedCount++;continue;}
      verified.push(patient);
    }
    if(Meteor.userId()!==owner || scope()!==casId)throw new Error('La sessione è cambiata. Seleziona nuovamente il file.');
    const latest=await rpc('hlc.patientBackupDownload');
    if(inspection!==importGeneration || Meteor.userId()!==owner || scope()!==casId)throw new Error('Verifica annullata o sessione cambiata. Seleziona nuovamente il file.');
    if(latest.casId!==casId || !Array.isArray(latest.records))throw new Error('Impossibile verificare l’archivio corrente.');
    const existing=new Set([...latest.records.map(record=>record.id),...(latest.retiredIds || [])]);
    const records=verified.filter(patient=>!existing.has(patient._id));
    const ticket=crypto.randomUUID();
    preparedImport={ticket,owner,casId,records,expires:Date.now()+15*60*1000};
    return {ticket,fileName:String(file.name || 'backup.json').slice(0,200),patientCount:verified.length,newCount:records.length,
      closedCount:archiveEnabled()?records.filter(patient=>shouldMaskPatientIdentity(patient)).length:0,
      existingCount:verified.length-records.length,deletedCount,createdAt:Number.isFinite(Date.parse(input.createdAt))?input.createdAt:null};
  });
}
export function cancelBackupImport(){preparedImport=null;importGeneration++;}
export async function importPreparedBackup(ticket) {
  return exclusive(async()=>{
    requireBackupImport();
    const prepared=preparedImport;
    if(!prepared || prepared.ticket!==ticket || prepared.owner!==Meteor.userId() || prepared.casId!==scope() || prepared.expires<Date.now())throw new Error('L’anteprima è scaduta. Seleziona e verifica nuovamente il file.');
    let added=0,skipped=0;
    try {
      const fresh=await readStatus();
      if(fresh.casId!==scope() || fresh.role!==status.role || !fresh.canWrite)throw new Error('Permessi o appartenenza al CAS modificati.');
      status=fresh;
      const latest=await rpc('hlc.patientBackupDownload');
      if(latest.casId!==prepared.casId || Meteor.userId()!==prepared.owner)throw new Error('La sessione è cambiata.');
      await absorb(await loadSnapshot(device.revision));
      for(let i=0;i<prepared.records.length;i+=50) {
        let batch=prepared.records.slice(i,i+50);
        for(let attempt=0;;attempt++) {
          const current=await rpc('hlc.patientBackupDownload'),existing=new Set([...current.records.map(record=>record.id),...(current.retiredIds || [])]);
          if(current.casId!==prepared.casId || Meteor.userId()!==prepared.owner)throw new Error('La sessione è cambiata.');
          const missing=batch.filter(patient=>!existing.has(patient._id));skipped+=batch.length-missing.length;batch=missing;
          if(!batch.length)break;
          const encrypted=[],archives=[];
          for(const patient of batch) {
            if(archiveEnabled() && shouldMaskPatientIdentity(patient))archives.push({id:patient._id,expectedVersion:0,patient:prepareClosedPatient(patient)});
            else encrypted.push(await prepareRecord(patient,0,status.sharedFields));
          }
          try {await rpc('hlc.patientBackupImport',encrypted,archives);added+=batch.length;break;}
          catch(error){if(error.error!=='backup-conflict' || attempt>=2)throw error;}
        }
      }
      await absorb(await loadSnapshot(device.revision));
      preparedImport=null;emit();return {added,skipped};
    }catch(error){
      throw new Error('Caricamento non completato. Alcune schede potrebbero essere già state aggiunte. Puoi riprovare: quelle presenti verranno ignorate. '+(error.reason || error.message));
    }
  });
}
export async function exportBackup() {
  const operation=sessionContext();operation.check();
  const value=await rpc('hlc.patientBackupExport',usesCasKey()?'cas':undefined).catch(error=>{
    operation.check();if(['not-authorized','backup-session-changed'].includes(error.error))throw error;
    return {format:'hlc-patient-backup',schema:1,casId:scope(),archiveMode:usesCasKey()?'cas':'gvp',
    revision:device.revision,records:Object.values(device.records || {}).filter(record=>!record.archived),
    retiredIds:Object.values(device.records || {}).filter(record=>record.archived).map(record=>record.id),
    config:device.config,passwordAccess:status?.passwordAccess || device.passwordAccess || null};
  });
  operation.check();
  if(device?.pending)value.records=[...value.records.filter(r=>!device.pending.changes.records.some(p=>p.id===r.id)),
    ...device.pending.changes.records.map(r=>({id:r.id,version:r.expectedVersion+1,box:r.box}))];
  if(device?.pending)value.pendingChanges=structuredClone(device.pending.changes);
  if(device?.mergeRecoveries?.length)value.mergeRecoveries=structuredClone(device.mergeRecoveries);
  downloadFile('HLC-backup-pazienti-cifrato-'+Date.now()+'.json',value);
  if(device?.pending)pendingRecoveryExport=encode(device.pending);
}
export async function restoreBackup(file) {
  if(status?.role!=='Presidente')throw new Error('Il ripristino è riservato al Presidente.');
  const input=JSON.parse(await file.text());
  if(input?.pendingChanges?.archives?.length)throw new Error('Questa copia contiene modifiche in conflitto su casi già archiviati: serve una verifica manuale prima di applicarle.');
  if(input.format!=='hlc-patient-backup' || input.casId!==scope() || !Array.isArray(input.records))throw new Error('Backup non compatibile con questo CAS.');
  const restored=[];
  for(const record of input.records) {
    if(device.records?.[record.id]?.archived)continue;
    const value=await unseal(record.box,record.id,record.version);
    if(value.presidentId!==scope())throw new Error('Backup di un altro CAS.');
    if(!value.deleted)restored.push(value);
  }
  if(!globalThis.confirm(`Recuperare ${restored.length} pazienti da questa copia? I pazienti presenti verranno aggiornati, quelli assenti dal file resteranno invariati. Le versioni precedenti resteranno nella cronologia cifrata.`))return;
  await exclusive(async()=>{
    await sync();
    const available=restored.filter(patient=>!device.records?.[patient._id]?.archived);
    for(let i=0;i<available.length;i+=50)await commit(available.slice(i,i+50));
  });
}
export const listHistory=()=>rpc('hlc.patientBackupHistory');
export async function downloadHistory(revision) {downloadFile('HLC-backup-revisione-'+revision+'.json',await rpc('hlc.patientBackupHistory',revision));}
export function getGvpCodes() {
  if(!casRole() || !config)return [];
  return status.members.filter(u=>u.profile.role==='GVP' && !u.profile.disabled).map(u=>({id:u._id,name:u.username,code:config.gvpKeys[u._id]}));
}
export async function useRemoteCopy() {
  if(device?.pending?.changes?.archives?.length && pendingRecoveryExport!==encode(device.pending))throw new Error('Scarica prima la copia locale cifrata: contiene modifiche ai casi archiviati che richiedono una verifica manuale.');
  const message=device?.pending?.changes?.archives?.length
    ?'Usare la copia condivisa e abbandonare la modifica locale? La copia cifrata appena scaricata conserva le modifiche ai casi archiviati, ma richiede una verifica manuale per recuperarle.'
    :'Abbandonare la modifica locale in conflitto? Scarica prima una copia se vuoi conservarla.';
  if(!globalThis.confirm(message))return;
  device.pending=null;await persist();emit({phase:'ready',message:''});await refresh();
}
export {createCode,downloadFile};

// Mantiene i componenti originali: i soli metodi paziente vengono eseguiti sul dispositivo.
function route(name,args) {
  let method=name.replace(/^hlc\./,'');
  if(['applyRecordChanges','replaceRecords'].includes(method) && args[0]==='patients') {
    if(method==='replaceRecords')throw new Error('Sostituzione integrale non consentita. Usa il ripristino del backup.');
    method='applyPatientChanges';args=args.slice(1);
  }
  return patientMethods.has(method)?{method,args}:null;
}
Meteor.call=function(name,...args) {
  const localNotice=['hlc.markNotificationAsRead','hlc.markNotificationAsUnread'].includes(name) && String(args[0]).startsWith('pb-');
  if(localNotice || name==='hlc.markAllNotificationsAsRead') {
    const callback=typeof args.at(-1)==='function'?args.pop():null;
    const task=exclusive(async()=>{
      if(key && device) {
        const ids=localNotice?[args[0]]:PatientNotificationsCollection.find().fetch().map(n=>n._id);
        for(const id of ids)reads[id]=name==='hlc.markNotificationAsUnread'?null:new Date();
        device.reads=await seal(reads,'reads',1);await persist();showNotifications();
      }
      if(!localNotice)await rpc(name,...args);
    });
    task.then(value=>callback?.(null,value)).catch(error=>callback?callback(error):globalThis.alert(error.reason || error.message));return;
  }
  const target=route(name,args);if(!target)return originalCall(name,...args);
  const callback=typeof args.at(-1)==='function'?args.pop():null;
  const actual=route(name,args);
  const task=invoke(actual.method,actual.args);
  if(callback)task.then(value=>callback(null,value)).catch(error=>callback(new Meteor.Error('patient-backup',error.reason || error.message)));
  else task.catch(error=>globalThis.alert(error.reason || error.message));
};
Meteor.callAsync=function(name,...args) {
  const target=route(name,args);return target?invoke(target.method,target.args):callServer(name,...args);
};

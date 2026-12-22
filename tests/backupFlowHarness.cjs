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
async function createServer(t,options={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hlc-patient-test-')),stores=[];
  t.after(async()=>{for(const store of stores)await store.close();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'hlc-patient-test-'));await fs.rm(root,{recursive:true,force:true});});
  const accounts=collection(options.accounts || [{_id:'pres1',profile:{role:'Presidente'}},{_id:'cas1',profile:{role:'CAS',presidentId:'pres1'}},{_id:'gvp1',profile:{role:'GVP',presidentId:'pres1'}},
    {_id:'secretary',profile:{role:'CAS',presidentId:'pres1',isSecretary:true}},
    {_id:'gvp-secretary',profile:{role:'GVP',presidentId:'pres1',isSecretary:true}},
    {_id:'pres2',profile:{role:'Presidente'}},{_id:'admin',profile:{role:'Admin'}},{_id:'disabled',profile:{role:'CAS',presidentId:'pres1',disabled:true}}]);
  const patients=collection(structuredClone(options.patients || []));
  const notifications=collection([{_id:'n1',recipientId:'gvp1',patientId:'p1',patientName:'Riservato',noteText:'Diagnosi',message:'Riservato Diagnosi',admissionDate:'2026-12-17'}]);
  const methods={};class MeteorError extends Error{constructor(code,message){super(message);this.error=code;}}
  const Meteor={isProduction:true,users:accounts,Error:MeteorError,methods:value=>Object.assign(methods,value)};
  const {getPagePermission}=await import('../imports/constants/pagePermissions.js');
  const {DEFAULT_GVP_PATIENT_SHARED_FIELDS}=await import('../imports/constants/gvpPatientSharing.js');
  const {prepareClosedPatient}=await import('../imports/patient-backup/closedPatients.js');
  const {pickGvpPatientFields}=await import('../imports/api/gvpPatientVisibility.js');
  const {createMongoPatientBackupStore}=await import('../server/patient-backup-mongo.js');
  const source=(await fs.readFile(path.join(__dirname,'../server/patient-backups.js'),'utf8')).replace(/^import .*;\r?\n/gm,'').replace(/\bexport /g,'');
  const context=vm.createContext({Meteor,fs:fsSync,path,crypto,EJSON:{stringify:JSON.stringify},getPagePermission,DEFAULT_GVP_PATIENT_SHARED_FIELDS,prepareClosedPatient,pickGvpPatientFields,
    process:{env:{HLC_PATIENT_BACKUP_DIR:root,...(options.mongoDb?{HLC_PATIENT_BACKUP_STORAGE:'mongo'}:{})}},console,
    createMongoPatientBackupStore:(...args)=>{const s=createMongoPatientBackupStore(...args);stores.push(s);return s;},
    createPatientBackupStore:(...args)=>{const s=createPatientBackupStore(...args);stores.push(s);return s;}});
  vm.runInContext(source+'\nglobalThis.registerPatientBackups=registerPatientBackups;globalThis.patientDeviceMethods=patientDeviceMethods;',context);
  const main=await fs.readFile(path.join(__dirname,'../server/main.js'),'utf8'),resolverStart=main.indexOf('const getActorPresidentId = async (actor) => {');
  const resolver=main.slice(resolverStart,main.indexOf('\n};',resolverStart)+3);
  vm.runInContext(resolver+'\nglobalThis.resolveAuditCas=getActorPresidentId;',context);
  context.registerPatientBackups({PatientsCollection:patients,NotificationsCollection:notifications,getActorPresidentId:context.resolveAuditCas,isImpersonating:id=>id==='support',getMongoDb:()=>options.mongoDb});
  const call=(user,name,...args)=>methods['hlc.patientBackup'+name].apply({userId:user,connection:{id:'normal'}},args);
  const key=await keyFromCode(createCode()),box=await encrypt(key,{value:'Cifrato'},'test');
  return {methods,call,box,patients,notifications,accounts,root,context,store:()=>stores[0]};
}

class LocalCollection {
  constructor(){this.data=new Map();}
  remove(){this.data.clear();}
  insert(value){this.data.set(value._id,structuredClone(value));}
  find(){return {fetch:()=>[...this.data.values()]};}
}
async function createClient(server,id,{cache=new Map(),connectionId='normal'}={}) {
  let account=structuredClone(await server.accounts.findOneAsync(id));
  const cryptoTools=await import('../imports/patient-backup/crypto.js');
  const operations=await import('../imports/patient-backup/operations.js'),notices=await import('../imports/patient-backup/notifications.js');
  const followup=await import('../imports/api/patientFollowUp.js'),closed=await import('../imports/patient-backup/closedPatients.js'),privacy=await import('../imports/api/patientPrivacy.js');
  const {pickGvpPatientFields}=await import('../imports/api/gvpPatientVisibility.js');
  const {DEFAULT_GVP_PATIENT_SHARED_FIELDS}=await import('../imports/constants/gvpPatientSharing.js');
  const patients=new LocalCollection(),reports=new LocalCollection(),notifications=new LocalCollection();
  const requests=[],downloads=[],before=new Map(),after=new Map(),pauses=new Map();
  let readError=null,writeError=null,downloadError=null,confirmation=true;
  const rpc=async(name,...args)=>{
    const userId=account?._id;requests.push({name,userId,args:structuredClone(args)});
    if(before.has(name)){const error=before.get(name);before.delete(name);throw error;}
    if(!server.methods[name])throw new Error('RPC non implementata nel test: '+name);
    const result=await server.methods[name].apply({userId,connection:{id:connectionId}},args);
    if(pauses.has(name)){const pause=pauses.get(name);pauses.delete(name);pause.hit();await pause.wait;}
    if(after.has(name)){const error=after.get(name);after.delete(name);throw error;}
    return structuredClone(result);
  };
  const Meteor={user:()=>account,userId:()=>account?._id,callAsync:rpc,call:()=>{throw new Error('Chiamata inattesa');},
    Error:class extends Error{constructor(code,message){super(message);this.error=code;}}};
  const context=vm.createContext({...cryptoTools,...operations,...notices,...followup,...closed,...privacy,pickGvpPatientFields,DEFAULT_GVP_PATIENT_SHARED_FIELDS,
    Meteor,EJSON:{stringify:JSON.stringify,parse:JSON.parse},PatientsCollection:patients,PatientReportDataCollection:reports,PatientNotificationsCollection:notifications,
    readDevice:async userId=>{if(readError){const error=readError;readError=null;throw error;}return structuredClone(cache.get(userId));},
    saveDevice:async(userId,value)=>{if(writeError){const error=writeError;writeError=null;throw error;}cache.set(userId,structuredClone(value));},
    downloadFile:(name,value)=>{if(downloadError){const error=downloadError;downloadError=null;throw error;}downloads.push({name,value:structuredClone(value)});},
    crypto:globalThis.crypto,structuredClone,navigator:{storage:{persist:async()=>true}},confirm:()=>confirmation,alert:()=>{},console});
  const source=(await fs.readFile(path.join(__dirname,'../client/patient-backup/vault.js'),'utf8')).replace(/^import .*;\r?\n/gm,'').replace(/^export \{.*;\r?\n/gm,'').replace(/\bexport /g,'');
  vm.runInContext(source+'\nglobalThis.api={begin,initialize,unlock,migrate,getState,invoke,refresh,downloadCurrentBackup,exportBackup,restoreBackup,inspectBackupFile,importPreparedBackup,cancelBackupImport,changeBackupPassword,revealBackupRecoveryCode,archiveClosedPatients,useRemoteCopy};',context);
  return {api:context.api,patients,reports,notifications,requests,downloads,cache,callAsync:(...args)=>Meteor.callAsync(...args),
    begin:()=>context.api.begin(account),
    switchAccount:async nextId=>{account=structuredClone(await server.accounts.findOneAsync(nextId));return context.api.begin(account);},
    failBefore:(name,error=new Error('Connessione non disponibile'))=>before.set('hlc.patientBackup'+name,error),
    loseResponse:(name,error=new Error('Risposta persa'))=>after.set('hlc.patientBackup'+name,error),
    pauseResponse:name=>{
      let release,hit;const wait=new Promise(resolve=>release=resolve),hitPromise=new Promise(resolve=>hit=resolve);
      pauses.set('hlc.patientBackup'+name,{wait,hit});return {release,hit:hitPromise};
    },
    failRead:(error=new Error('Memoria locale non disponibile'))=>{readError=error;},
    failWrite:(error=new Error('Spazio locale esaurito'))=>{writeError=error;},
    failDownload:(error=new Error('Download non disponibile'))=>{downloadError=error;},
    confirm:value=>{confirmation=value;}
  };
}
module.exports={createServer,createClient};

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {validId} from './patient-backup-store.js';
import {createMongoBackupPersistence,validateEncryptedArchive} from './patient-backup-mongo.js';

const problem=(code,message)=>Object.assign(new Error(message),{code});
export async function inspectLocalBackupArchives(source) {
  const root=path.resolve(source),bundles=[];
  for(const entry of await fs.readdir(root,{withFileTypes:true})) {
    if(!entry.isDirectory())continue;
    if(!/^(?:[a-fA-F0-9]{2})+$/.test(entry.name))throw problem('invalid-source','La cartella non contiene un archivio server riconosciuto.');
    const cas=Buffer.from(entry.name,'hex').toString('utf8');
    if(!validId(cas) || Buffer.from(cas).toString('hex')!==entry.name.toLowerCase())throw problem('invalid-source','Identificativo CAS non valido.');
    const current=await fs.readFile(path.join(root,entry.name,'archive.json'));
    const state=validateEncryptedArchive(JSON.parse(current.toString('utf8'))),history=[];
    const historicRoot=path.join(root,entry.name,'history');
    let names=[];try{names=await fs.readdir(historicRoot);}catch(error){if(error.code!=='ENOENT')throw error;}
    for(const name of names.filter(name=>/^\d+\.json$/.test(name))) {
      const historic=validateEncryptedArchive(JSON.parse(await fs.readFile(path.join(historicRoot,name),'utf8')));
      if(historic.revision!==Number(name.slice(0,-5)) || historic.revision>=state.revision)throw problem('invalid-source','Cronologia incoerente. Nessun dato trasferito.');
      history.push(historic);
    }
    bundles.push({cas,state,history,sha256:crypto.createHash('sha256').update(current).digest('hex')});
  }
  if(!bundles.length)throw problem('invalid-source','Nessun archivio cifrato da trasferire.');
  return bundles;
}

export async function transferLocalBackupArchives({source,db,expectedDatabase,expectedHost,apply=false}) {
  if(!expectedDatabase || db.databaseName!==expectedDatabase)throw problem('wrong-database','Il database non corrisponde alla destinazione attesa.');
  const hosts=[db.client.options.srvHost,...(db.client.options.hosts || []).map(host=>host.host)].filter(Boolean);
  if(!expectedHost || !hosts.includes(expectedHost))throw problem('wrong-database','Il server MongoDB non corrisponde alla destinazione attesa.');
  const bundles=await inspectLocalBackupArchives(source),repo=createMongoBackupPersistence(db),results=[];
  // Tutti i CAS sono verificati prima di qualsiasi scrittura. Non si può usare
  // un archivio locale per creare un nuovo account o sostituire un archivio diverso.
  for(const bundle of bundles) {
    const owner=await db.collection('users').findOne({'profile.role':'Presidente',$or:[{_id:bundle.cas},{'profile.presidentId':bundle.cas}]},{projection:{_id:1}});
    if(!owner)throw problem('wrong-cas','Un archivio non corrisponde a un Presidente nel database di destinazione.');
    const existing=await repo.read(bundle.cas);
    if(existing && JSON.stringify(existing)!==JSON.stringify(bundle.state))throw problem('backup-conflict','La destinazione contiene un archivio diverso. Nessuna sovrascrittura consentita.');
    results.push({revision:bundle.state.revision,records:Object.keys(bundle.state.records).length,history:Math.min(20,bundle.history.length),
      passwordConfigured:!!bundle.state.passwordAccess,sha256:bundle.sha256,alreadyPresent:!!existing});
  }
  if(apply)for(let index=0;index<bundles.length;index++) {
    const bundle=bundles[index];
    await repo.importArchive(bundle.cas,bundle.state,bundle.history);
    if(JSON.stringify(await repo.read(bundle.cas))!==JSON.stringify(bundle.state))throw problem('verification-failed','Il trasferimento non è stato verificato. Conservare la sorgente.');
    const historical=[...bundle.history].sort((a,b)=>b.revision-a.revision).slice(0,20);
    if(JSON.stringify(await repo.history(bundle.cas))!==JSON.stringify(historical.map(item=>item.revision)))throw problem('verification-failed','La cronologia trasferita non corrisponde alla sorgente.');
    for(const historic of historical)if(JSON.stringify(await repo.history(bundle.cas,historic.revision))!==JSON.stringify(historic))
      throw problem('verification-failed','Una revisione storica non corrisponde alla sorgente.');
    results[index].verified=true;
  }
  return {database:db.databaseName,host:expectedHost,applied:apply,archives:results};
}

// Esegue solo il controllo salvo presenza esplicita di --apply.
const fs=require('node:fs'),path=require('node:path');
(async()=>{
  const args=process.argv.slice(2),value=flag=>{const index=args.indexOf(flag);return index<0?undefined:args[index+1];};
  const source=value('--source'),expectedDatabase=value('--expected-db'),expectedHost=value('--expected-host');
  if(!source || !expectedDatabase || !expectedHost)throw new Error('Specificare --source CARTELLA --expected-db DATABASE --expected-host HOST; aggiungere --apply solo dopo il controllo.');
  if(!process.env.MONGO_URL)throw new Error('Impostare MONGO_URL nel terminale. Non incollare la connessione nei log o nella chat.');
  let driver=process.env.HLC_MONGODB_DRIVER || 'mongodb';
  try{require.resolve(driver);}catch {
    const versions=fs.readFileSync(path.join(__dirname,'../.meteor/versions'),'utf8'),version=versions.match(/^npm-mongo@(.+)$/m)?.[1]?.trim();
    if(!process.env.LOCALAPPDATA || !version)throw new Error('Driver MongoDB non trovato: impostare HLC_MONGODB_DRIVER sul modulo mongodb installato.');
    driver=path.join(process.env.LOCALAPPDATA,'.meteor/packages/npm-mongo',version,'npm/node_modules/mongodb');
  }
  const {MongoClient}=require(driver),{transferLocalBackupArchives}=await import('../server/patient-backup-transfer.js');
  const client=new MongoClient(process.env.MONGO_URL,{serverSelectionTimeoutMS:15000});
  try{await client.connect();const result=await transferLocalBackupArchives({source,db:client.db(),expectedDatabase,expectedHost,apply:args.includes('--apply')});console.log(JSON.stringify(result,null,2));}
  finally{await client.close();}
})().catch(error=>{console.error(error.code || 'transfer-error',error.message?.replace(/mongodb(?:\+srv)?:\/\/[^\s]+/g,'[connessione riservata]'));process.exitCode=1;});

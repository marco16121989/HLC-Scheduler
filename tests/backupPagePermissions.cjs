const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),swc=require('@swc/core'),React=require('react');

test('Backup page exposes download to every CAS, hides file import and management, retains President controls',async()=>{
  const {getPagePermission}=await import('../imports/constants/pagePermissions.js');
  const source=fs.readFileSync(path.join(__dirname,'../client/templates/Backups.js'),'utf8');
  const code=swc.transformSync(source,{swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',transform:{react:{runtime:'automatic'}}}}).code;
  let downloads=0;
  const controls={BackupPasswordSettings:()=>null,BackupRecoveryCode:()=>null,BackupClosedPatients:()=>null};
  const mod={exports:{}};
  new Function('require','exports','module',code)(name=>{
    if(name==='react')return {...React,useEffect:()=>{},useSyncExternalStore:()=>{},useState:initial=>[initial,()=>{}]};
    if(name.includes('pagePermissions'))return {getPagePermission};
    if(name.endsWith('vault.js'))return {subscribe:()=>()=>{},getVersion:()=>1,getState:()=>({phase:'ready',status:{casId:'p'}}),downloadCurrentBackup:async()=>{downloads++;return {createdAt:new Date().toISOString(),patientCount:1};}};
    if(name.endsWith('.css'))return {};
    if(name.includes('BackupPasswordSettings'))return {BackupPasswordSettings:controls.BackupPasswordSettings};
    if(name.includes('BackupRecoveryCode'))return {BackupRecoveryCode:controls.BackupRecoveryCode};
    if(name.includes('BackupClosedPatients'))return {BackupClosedPatients:controls.BackupClosedPatients};
    return require(name);
  },mod.exports,mod);
  const all=node=>!node || typeof node!=='object'?[]:[node,...[].concat(node.props?.children||[]).flat(Infinity).flatMap(all)];
  for(const currentUser of [{id:'cas',role:'CAS'},{id:'secretary',role:'CAS',isSecretary:true},{id:'p',role:'Presidente'}]){
    const nodes=all(mod.exports.Backups({currentUser,presidentId:'p'}));
    const download=nodes.find(node=>node.type==='button' && node.props.onClick && node.props.className==='backups-primary-button');
    assert.ok(download);await download.props.onClick();
    assert.equal(nodes.some(node=>node.props?.id==='backup-import-file'),currentUser.role==='Presidente');
    assert.equal(nodes.some(node=>node.type===controls.BackupPasswordSettings),currentUser.role==='Presidente');
  }
  assert.equal(downloads,3);
  for(const role of ['Admin','GVP'])assert.equal(mod.exports.Backups({currentUser:{id:'other',role,pagePermissions:{backups:{view:true,edit:true}}},presidentId:'p'}),null);
});

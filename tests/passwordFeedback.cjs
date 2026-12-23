const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),swc=require('@swc/core');
const {getBackupPasswordValidation}=require('../imports/patient-backup/passwordPolicy.js');
const {createCode,encrypt,openPasswordAccess,validateNewBackupPassword}=require('../imports/patient-backup/crypto.js');

test('new backup passwords require exactly the agreed length, numbers and special character checks',()=>{
  assert.equal(getBackupPasswordValidation('Abcdefgh12!x').valid,true);
  assert.equal(getBackupPasswordValidation('ABCDEFGHI12!').valid,true);
  assert.equal(getBackupPasswordValidation('1234567890!!').valid,true);
  assert.equal(getBackupPasswordValidation('Abcdefg12!x').valid,false);
  assert.equal(getBackupPasswordValidation('Abcdefghi1!x').checks.find(c=>c.id==='digits').valid,false);
  assert.equal(getBackupPasswordValidation('Abcdefghi12x').checks.find(c=>c.id==='special').valid,false);
  assert.equal(getBackupPasswordValidation('Abcdefghi12 ').checks.find(c=>c.id==='special').valid,false);
  assert.equal(getBackupPasswordValidation('Abcdefgh12éx').checks.find(c=>c.id==='special').valid,false);
  assert.equal(getBackupPasswordValidation('Abcdefgh12_x').valid,true);
  assert.equal(getBackupPasswordValidation('').valid,false);
  assert.equal(getBackupPasswordValidation(null).valid,false);
  assert.equal(getBackupPasswordValidation('a'.repeat(254)+'12!').valid,false);
  assert.throws(()=>validateNewBackupPassword('Abcdefghi12x'),/carattere speciale/);
});

test('feedback updates its checklist and confirmation state without displaying the password',()=>{
  const file=path.join(__dirname,'../client/patient-backup/PasswordFeedback.js');
  const source=fs.readFileSync(file,'utf8').replace(/^import .*;\r?\n/gm,'').replace(/\bexport /g,'');
  const code=swc.transformSync(source+'\nmodule.exports=PasswordFeedback;',{jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'classic'}}},module:{type:'commonjs'}}).code;
  const context={module:{exports:{}},React,getBackupPasswordValidation};
  vm.runInNewContext(code,context);const Component=context.module.exports;
  const render=(password,confirmation)=>renderToStaticMarkup(React.createElement(Component,{password,confirmation,id:'feedback-test'}));
  assert.match(render('',''),/aria-valuenow="0"/);
  const password='Abcdefgh12!x',pending=render(password,'');
  assert.match(pending,/Completa la conferma/);assert.match(pending,/aria-valuenow="3"/);
  assert.match(render(password,'diversa'),/Le password non coincidono/);
  const complete=render(password,password);
  assert.match(complete,/Requisiti soddisfatti/);assert.match(complete,/aria-valuenow="4"/);assert.match(complete,/data-complete="true"/);
  assert.ok(!complete.includes(password));
});

test('previously configured passwords still open their archives without the new composition requirements',async()=>{
  const oldPassword='Abcdefghijkl',code=createCode(),salt=crypto.getRandomValues(new Uint8Array(16));
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(oldPassword),'PBKDF2',false,['deriveKey']);
  const wrappingKey=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:600000},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const box=await encrypt(wrappingKey,{kind:'cas-backup-access',casId:'legacy',code},'hlc-backup-password:1:legacy:1');
  const access={version:1,kdf:'PBKDF2-SHA256',iterations:600000,salt:Buffer.from(salt).toString('base64'),box};
  assert.equal(await openPasswordAccess(oldPassword,access,'legacy'),code);
  assert.throws(()=>validateNewBackupPassword(oldPassword),/2 numeri/);
});


test('backup unlock form retains the entered credential on failure and clears it only after successful opening',async()=>{
 const code=swc.transformSync(fs.readFileSync(path.join(__dirname,'../client/patient-backup/PatientBackups.js'),'utf8'),{swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',transform:{react:{runtime:'automatic'}}}}).code;
 const states=[];let cursor=0,result=false;const exports={};
 const vault={getState:()=>({phase:'unlock',status:{archiveMode:'cas',passwordAccess:{}}}),subscribe:()=>()=>{},getVersion:()=>1,unlock:async()=>result};
 vm.runInNewContext(code,{exports,require(name){
  if(name==='react')return {...React,useEffect:()=>{},useRef:()=>({current:null}),useSyncExternalStore:()=>{},useState:initial=>{const index=cursor++;if(!(index in states))states[index]=initial;return [states[index],value=>states[index]=typeof value==='function'?value(states[index]):value];}};
  if(name==='meteor/meteor')return {Meteor:{user:()=>({_id:'operator',profile:{role:'CAS'}})}};
  if(name==='meteor/react-meteor-data')return {useTracker:fn=>fn()};
  if(name.endsWith('vault.js'))return vault;
  if(name.endsWith('PasswordInput.js'))return {PasswordInput:props=>React.createElement('input',props)};
  if(name.endsWith('PasswordFeedback.js'))return {PasswordFeedback:()=>null};
  if(name.endsWith('passwordPolicy.js'))return {getBackupPasswordValidation:()=>({valid:false}),BACKUP_PASSWORD_MIN_LENGTH:6};
  if(name.endsWith('.css'))return {};
  return require(name);
 }});
 const all=node=>!node || typeof node!=='object'?[]:[node,...[].concat(node.props?.children||[]).flat(Infinity).flatMap(all)];
 const render=()=>{cursor=0;return all(exports.PatientBackups());};
 render().find(node=>node.props?.id==='patient-backup-code').props.onChange({target:{value:'credential-di-prova'}});
 render().find(node=>node.type==='form').props.onSubmit({preventDefault(){}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(render().find(node=>node.props?.id==='patient-backup-code').props.value,'credential-di-prova');
 result=true;render().find(node=>node.type==='form').props.onSubmit({preventDefault(){}});await new Promise(resolve=>setImmediate(resolve));assert.equal(render().find(node=>node.props?.id==='patient-backup-code').props.value,'');
});

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const {getPagePermission, MANAGEABLE_PAGES} = new Function(read('imports/constants/pagePermissions.js').replace(/^export /gm, '') + ';return {getPagePermission,MANAGEABLE_PAGES};')();
const {createMinistryServantPolicy} = new Function(read('server/ministry-servants.js').replace(/^export /gm, '') + ';return {createMinistryServantPolicy};')();
const forbidden = ['patients','reports','patient-gvp-sharing','backups','annual-report','patient-reports','follow-up','calendar','profile','settings','support','absences','donations'];
const allow = (...pages) => Object.fromEntries(pages.map(page => [page,{view:true,edit:true}]));

function fixture(profile = {}) {
  const actor = {_id:'s', profile:{role:'SM',presidentId:'p',...profile}};
  const queries = [], observers = [], calls = [];
  let stops = 0, ready = 0, observerStops = 0;
  const collection = name => ({find(selector, options) {
    const cursor = {name,selector,options, async observeChangesAsync(callbacks) {
      observers.push(callbacks); callbacks.added('s',{profile:actor.profile});
      return {stop() {observerStops++;}};
    }};
    queries.push(cursor); return cursor;
  }});
  const Meteor = {Error: class extends Error {constructor(code,reason) {super(reason);this.error=code;}},users:{...collection('users'),findOneAsync:async()=>actor}};
  const collections = Object.fromEntries(['Hospitals','Departments','Doctors','Presentations','HospitalityOffers','UsefulFiles','Notifications'].map(name=>[name+'Collection',collection(name)]));
  const policy = createMinistryServantPolicy({Meteor,getPagePermission,collections});
  const cleanups = [];
  const context = {userId:'s',onStop(fn){cleanups.push(fn);},stop(){stops++;cleanups.forEach(fn=>fn());},ready(){ready++;}};
  return {actor,queries,observers,calls,policy,context,Meteor,get stops(){return stops;},get ready(){return ready;},get observerStops(){return observerStops;},
    publish:(name,...args)=>policy.guardPublication(name,function(...values){calls.push([name,...values]);return 'original';}).apply(context,args),
    method:(name,...args)=>policy.guardMethods({[name]:function(...values){calls.push([name,...values]);return 'executed';}})[name].apply(context,args)};
}

test('ministry servants start with no permissions; clinical pages remain forbidden with forged grants',()=>{
  for(const [page] of MANAGEABLE_PAGES) assert.deepEqual(getPagePermission({role:'SM'},page),{view:false,edit:false},page);
  for(const page of forbidden) assert.deepEqual(getPagePermission({role:'SM',pagePermissions:allow(page)},page),{view:false,edit:false},page);
  assert.deepEqual(getPagePermission({role:'SM',pagePermissions:{hospitals:{edit:true}}},'hospitals'),{view:false,edit:false});
  assert.deepEqual(getPagePermission({role:'SM',pagePermissions:{hospitals:{view:true,edit:false}}},'hospitals'),{view:true,edit:false});
  assert.equal(getPagePermission({role:'SM',pagePermissions:allow('departments')},'departments-import').edit,true);
  assert.equal(getPagePermission({role:'Presidente'},'sm').edit,true);
  for(const role of ['CAS','GVP']) assert.equal(getPagePermission({role},'sm').view,false);
});

test('zero-permission publication returns no administrative or clinical data',async()=>{
  const f=fixture();
  assert.deepEqual(await f.publish('hlc-data',['users','hospitals','patients','files','report-patients']),[]);
  for(const publication of ['hlc-events','hlc-notifications','hlc-admin-directory','unknown']) await f.publish(publication);
  assert.equal(f.calls.length,0); assert.equal(f.ready,4);
  assert.equal(f.queries.filter(q=>q.name!=='users').length,0);
});

test('granted administrative reads stay inside the organization and never publish patients',async()=>{
  const f=fixture({pagePermissions:allow('hospitals','useful-files','permissions','presentations','hospitality')});
  const cursors=await f.publish('hlc-data',['users','hospitals','departments','doctors','presentations','hospitality','files','patients','report-patients']);
  assert.deepEqual(cursors.map(c=>c.name),['users','Hospitals','Departments','Doctors','Presentations','HospitalityOffers','UsefulFiles']);
  for(const cursor of cursors.filter(c=>c.name!=='users')) assert.equal(cursor.selector.presidentId,'p');
  assert.equal(cursors.find(c=>c.name==='UsefulFiles').options.fields.dataUrl,0);
  const directory=cursors.find(c=>c.name==='users');
  assert.equal(directory.selector.$or[2].$or[0]['profile.presidentId'],'p');
  assert.equal(directory.options.fields['profile.pagePermissions'],1);
  assert.equal(directory.options.fields.services,undefined);
  assert.equal(directory.options.fields['profile.backupPassword'],undefined);
});

test('read-only sections reject mutations; unlisted and clinical RPCs fail before executing',async()=>{
  const f=fixture({pagePermissions:{...allow('patients','backups'),hospitals:{view:true,edit:false},doctors:{view:true,edit:false},'useful-files':{view:true,edit:false}}});
  assert.equal(await f.method('hlc.getUsefulFileData','file'),'executed');
  for(const [name,args] of [
    ['hlc.applyRecordChanges',['hospitals',{}]],['hlc.applyRecordChanges',['patients',{}]],
    ['hlc.replaceRecords',['patients',[]]],['hlc.uploadUsefulFile',[{}]],['hlc.addDoctorOperationalNote',['d','note']],
    ['hlc.patientBackupStatus',[]],['hlc.getPatientDetails',['patient']],['hlc.syncUsers',[[]]],['hlc.unknown',[]],
  ]) await assert.rejects(f.method(name,...args),error=>error.error==='not-authorized',name);
  assert.equal(f.calls.length,1);
  const edit=fixture({pagePermissions:allow('hospitals','events')});
  assert.equal(await edit.method('hlc.applyRecordChanges','hospitals',{}),'executed');
  assert.equal(await edit.method('hlc.createEvent',{}),'executed');
});

test('disabled or unlinked servants are rejected even with explicit permissions',async()=>{
  for(const profile of [{disabled:true},{presidentId:''}]) {
    const f=fixture({...profile,pagePermissions:allow('hospitals')});
    await assert.rejects(f.publish('hlc-data',['hospitals']),error=>error.error==='not-authorized');
    await assert.rejects(f.method('hlc.applyRecordChanges','hospitals',{}),error=>error.error==='not-authorized');
  }
});

test('live revocation, organization changes and switching into SM stop existing subscriptions',async()=>{
  for(const change of [{pagePermissions:{}},{presidentId:'elsewhere'},{disabled:true},{role:'CAS'}]) {
    const f=fixture({pagePermissions:allow('hospitals')});
    await f.publish('hlc-data',['hospitals']);
    assert.equal(f.stops,0);
    f.observers[0].changed('s',{profile:{...f.actor.profile,...change}});
    assert.equal(f.stops,1); assert.equal(f.observerStops,1);
  }
  const existing=fixture({role:'CAS'});
  assert.equal(await existing.publish('hlc-data',['users']),'original');
  existing.observers[0].changed('s',{profile:{role:'SM',presidentId:'p'}});
  assert.equal(existing.stops,1);
});

test('existing CAS/GVP methods and publications still delegate to their original handlers',async()=>{
  for(const role of ['Presidente','CAS','GVP','Admin']) {
    const f=fixture({role});
    assert.equal(await f.method('hlc.existingMethod'),'executed');
    assert.equal(await f.publish('hlc-data',['users']),'original');
  }
});

test('event notifications require authorization and expose only invitations addressed to the servant',async()=>{
  const f=fixture({pagePermissions:allow('events')});
  assert.equal(await f.publish('hlc-events'),'original');
  const cursor=await f.publish('hlc-notifications');
  assert.deepEqual(cursor.selector,{recipientId:'s',type:'event-invitation'});
});

function permissionMethods(actorProfile={role:'Presidente'},targetProfile={role:'SM',presidentId:'p'}) {
  const source=read('server/main.js'),start=source.indexOf('  async "hlc.updatePagePermissions"'),end=source.indexOf('  async "hlc.createLoginMessage"',start);
  const writes=[];
  const env={requireUser(){},check(){},Match:{OneOf(){}},publicUserFields:{},MANAGEABLE_PAGES,getPagePermission,
    getActorPresidentId:async()=> 'p',Meteor:{Error:fixture().Meteor.Error,users:{
      findOneAsync:async id=>id==='p'?{_id:'p',profile:actorProfile}:{_id:'s',profile:targetProfile},
      updateAsync:async(...args)=>writes.push(args),
    }}};
  const methods=new Function(...Object.keys(env),`return ({${source.slice(start,end)}});`)(...Object.values(env));
  return {writes,run:(method,...args)=>methods[method].apply({userId:'p'},args)};
}

test('individual and group permission assignment strips clinical grants and preserves organization scope',async()=>{
  const f=permissionMethods();
  const grants=allow('patients','reports','patient-gvp-sharing','hospitals');
  await f.run('hlc.updatePagePermissions','s',grants);
  await f.run('hlc.updateRolePagePermissions','SM',grants);
  for(const [,update] of f.writes) {
    const permissions=update.$set['profile.pagePermissions'];
    assert.equal(permissions.hospitals.edit,true);
    for(const page of ['patients','reports','patient-gvp-sharing']) assert.deepEqual(permissions[page],{view:false,edit:false});
  }
  assert.equal(f.writes[1][0]['profile.role'],'SM');
  assert.deepEqual(f.writes[1][0].$or,[{'profile.presidentId':'p'},{'profile.associationId':'p'}]);
  const outside=permissionMethods(undefined,{role:'SM',presidentId:'outside'});
  await assert.rejects(outside.run('hlc.updatePagePermissions','s',grants),error=>error.error==='not-authorized');
  assert.equal(outside.writes.length,0);
});

test('backup methods use the same servant guard and the workspace skips backup loading',()=>{
  assert.ok(read('server/main.js').includes('guardMethods:methods=>accountPolicy.guardMethods(softwareAccess.guardMethods(ministryServants.guardMethods(methods)))'));
  assert.ok(read('client/templates/Workspace.js').includes("if (props.user?.role === 'SM') return <Home {...props} />"));
});

test('administrative UI displays only granted menu entries and enables file changes only with edit permission',()=>{
  const React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),swc=require('@swc/core');
  const load=file=>{
    const mod={exports:{}};
    const {code}=swc.transformSync(read(file),{swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'automatic'}}}});
    new Function('require','module','exports',code)(name=>{
      if(name.includes('pagePermissions'))return {getPagePermission,MANAGEABLE_PAGES};
      if(name==='meteor/meteor')return {Meteor:{}};
      if(name.endsWith('ConfirmDialog.js'))return {};
      if(name.startsWith('.'))return load(path.join(path.dirname(file),name));
      return require(name);
    },mod,mod.exports);
    return mod.exports;
  };
  const {MinistryServantMenu}=load('client/templates/MinistryServantMenu.js');
  assert.equal(renderToStaticMarkup(React.createElement(MinistryServantMenu,{user:{role:'SM'},onOpen(){}})),'');
  const menu=renderToStaticMarkup(React.createElement(MinistryServantMenu,{user:{role:'SM',pagePermissions:allow('patients','hospitals','backups')},onOpen(){}}));
  assert.ok(menu.includes('Ospedali'));assert.ok(!/Pazienti|Backup/.test(menu));
  const {UsefulFiles}=load('client/templates/UsefulFiles.js');
  for(const edit of [false,true]) {
    const html=renderToStaticMarkup(React.createElement(UsefulFiles,{currentUser:{role:'SM',id:'s',pagePermissions:{'useful-files':{view:true,edit}}},files:[{id:'f',name:'test.pdf',size:10,createdBy:'s'}]}));
    assert.equal(html.includes('Carica file'),edit);assert.equal(html.includes('>Elimina<'),edit);
    assert.ok(html.includes('Scarica'));
  }
});

test('real file methods accept an authorized servant and bind download tokens to its organization',async()=>{
  const source=read('server/main.js'),start=source.indexOf('  async "hlc.getUsefulFileData"'),end=source.indexOf('  async "hlc.addDoctorOperationalNote"',start);
  const tokens=new Map(),actor={_id:'s',profile:{role:'SM',presidentId:'p',pagePermissions:allow('useful-files')}};
  const file={_id:'f',presidentId:'p',dataUrl:'data:text/plain;base64,eA==',name:'test.txt',type:'text/plain'};
  const env={requireUser(){},check(){},getPagePermission,getActorPresidentId:async user=>user.profile.presidentId,
    usefulFileDownloadTokens:tokens,Random:{secret:()=> 'synthetic-token'},
    Meteor:{Error:fixture().Meteor.Error,users:{findOneAsync:async()=>actor}},
    UsefulFilesCollection:{findOneAsync:async selector=>selector._id==='f'&&selector.presidentId==='p'?file:null}};
  const methods=new Function(...Object.keys(env),`return ({${source.slice(start,end)}});`)(...Object.values(env));
  assert.equal((await methods['hlc.getUsefulFileData'].call({userId:'s'},'f')).name,'test.txt');
  assert.equal(await methods['hlc.createUsefulFileDownload'].call({userId:'s'},'f'),'/useful-files/download?token=synthetic-token');
  assert.equal(tokens.get('synthetic-token').presidentId,'p');
  actor.profile.presidentId='outside';
  await assert.rejects(methods['hlc.getUsefulFileData'].call({userId:'s'},'f'),error=>error.error==='not-found');
  actor.profile.pagePermissions={};
  await assert.rejects(methods['hlc.createUsefulFileDownload'].call({userId:'s'},'f'),error=>error.error==='not-authorized');
});

test('HTTP file downloads honor permission revocation and organization changes after token creation',async()=>{
  const source=read('server/main.js'),start=source.indexOf('WebApp.connectHandlers.use("/useful-files/download"'),end=source.indexOf('\nMeteor.onConnection',start);
  for(const [profile,expected] of [
    [{role:'SM',presidentId:'p',pagePermissions:allow('useful-files')},200],
    [{role:'SM',presidentId:'p',pagePermissions:{}},403],
    [{role:'SM',presidentId:'other',pagePermissions:allow('useful-files')},403],
    [{role:'SM',presidentId:'p',disabled:true,pagePermissions:allow('useful-files')},403],
    [null,403],
  ]) {
    let handler,reads=0,status;
    const tokens=new Map([['test',{userId:'s',presidentId:'p',fileId:'f',expiresAt:Date.now()+60000}]]);
    const env={WebApp:{connectHandlers:{use(_path,fn){handler=fn;}}},softwareAccess:{isBlocked:async()=>false},getPagePermission,usefulFileDownloadTokens:tokens,
      Meteor:{users:{findOneAsync:async()=>profile?{_id:'s',profile}:null}},
      UsefulFilesCollection:{findOneAsync:async()=>{reads++;return {name:'fixture.txt',dataUrl:'data:text/plain;base64,eA=='};}}};
    new Function(...Object.keys(env),source.slice(start,end))(...Object.values(env));
    await new Promise(resolve=>handler({url:'/?token=test'},{writeHead(value){status=value;},end(){resolve();}}));
    assert.equal(status,expected); assert.equal(reads,expected===200?1:0); assert.equal(tokens.size,0);
  }
});

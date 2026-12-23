const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');

async function fixture() {
  const {createSoftwareAccess}=await import('../server/software-access.js');
  let state=null,writeCount=0;const observers=new Set(),methods={},publications={},logins=[],denials={};
  const users=[{_id:'admin',profile:{role:'Admin'}},{_id:'admin-disabled',profile:{role:'Admin',disabled:true}},
    ...['Presidente','CAS','GVP'].map(role=>({_id:role,profile:{role}}))];
  const collection={
    deny:rules=>{denials.settings=rules;},
    findOneAsync:async()=>structuredClone(state),
    find(selector,options){return {selector,options,observeChangesAsync:async handlers=>{
      observers.add(handlers);if(state)handlers.added?.(state._id,structuredClone(state));
      return {stop:()=>observers.delete(handlers)};
    }};},
    async insertAsync(record){if(state){const error=new Error('Duplicate');error.code=11000;throw error;}state=structuredClone(record);writeCount++;for(const observer of observers)observer.added?.(state._id,structuredClone(state));},
    async updateAsync(selector,update){if(!state || state.revision!==selector.revision)return 0;Object.assign(state,structuredClone(update.$set));state.revision+=update.$inc.revision;writeCount++;for(const observer of [...observers])observer.changed?.(state._id,structuredClone(state));return 1;},
  };
  const Meteor={Error:class extends Error{constructor(error,reason){super(reason);this.error=error;this.reason=reason;}},users:{deny:rules=>{denials.users=rules;},findOneAsync:async id=>users.find(user=>user._id===id)},
    methods:value=>Object.assign(methods,value),publish:(name,fn)=>{publications[name]=fn;}};
  const Accounts={validateLoginAttempt:fn=>logins.push(fn)};
  const deps={Meteor,Accounts,SoftwareAccessCollection:collection},service=createSoftwareAccess(deps);service.register();
  const toggle=(blocked,{userId='admin',expectedRevision=state?.revision || 0,message='Aggiornamento in corso'}={})=>methods['hlc.setSoftwareAccess'].call({userId},{blocked,expectedRevision,message});
  return {service,createSoftwareAccess,deps,Meteor,collection,methods,publications,logins,users,observers,denials,toggle,state:()=>structuredClone(state),writes:()=>writeCount};
}

test('software access defaults to open without writes and preserves failed login attempts',async()=>{
  const f=await fixture();assert.equal(await f.service.isBlocked(),false);
  for(const user of f.users.filter(user=>!user.profile.disabled))assert.equal(await f.logins[0]({allowed:true,user}),true);
  assert.equal(await f.logins[0]({allowed:false,user:f.users[0]}),false);
  assert.equal(await f.logins[0]({allowed:true,user:f.users[1]}),false);
  assert.equal(f.writes(),0);assert.equal(f.state(),null);
});

test('only an enabled Admin may persist block and unblock settings',async()=>{
  const f=await fixture();
  for(const userId of [undefined,'missing','Presidente','CAS','GVP','admin-disabled'])await assert.rejects(f.toggle(true,{userId:userId || null}),{error:'not-authorized'});
  assert.equal(f.writes(),0);
  await f.toggle(true);assert.equal(f.state().blocked,true);assert.equal(f.state().revision,1);assert.equal(f.state().updatedBy,'admin');
  assert.equal((await f.createSoftwareAccess(f.deps).isBlocked()),true);
  await f.toggle(false);assert.equal(f.state().blocked,false);assert.equal(f.state().revision,2);
});

test('direct client writes cannot promote their own profile to Admin or change the global access flag',async()=>{
  const f=await fixture();
  for(const rules of [f.denials.users,f.denials.settings])for(const operation of ['insert','update','remove'])assert.equal(rules[operation](),true);
  assert.equal(f.writes(),0);
});

test('blocked software rejects new and resumed non-admin logins while Admin retains access',async()=>{
  const f=await fixture();await f.toggle(true);
  for(const role of ['Presidente','CAS','GVP'])for(const type of ['password','resume'])
    await assert.rejects(f.logins[0]({allowed:true,type,user:f.users.find(user=>user._id===role)}),{error:'software-blocked'});
  assert.equal(await f.logins[0]({allowed:true,user:f.users[0]}),true);
  await f.toggle(false);assert.equal(await f.logins[0]({allowed:true,user:f.users[2]}),true);
});

test('existing sessions cannot call operational methods during a block; Admin can still manage access',async()=>{
  const f=await fixture();let writes=0;
  const methods=f.service.guardMethods({'hlc.example':async function(value){writes++;return [this.userId,value];}});
  assert.deepEqual(await methods['hlc.example'].call({userId:'CAS'},42),['CAS',42]);
  await f.toggle(true);
  for(const userId of ['Presidente','CAS','GVP',null])await assert.rejects(methods['hlc.example'].call({userId},42),{error:'software-blocked'});
  assert.equal(writes,1);
  assert.deepEqual(await methods['hlc.example'].call({userId:'admin'},43),['admin',43]);
  await f.toggle(false);assert.deepEqual(await methods['hlc.example'].call({userId:'GVP'},44),['GVP',44]);
});

test('active non-admin publications stop on blocking and clean observers; Admin publications continue',async()=>{
  const f=await fixture();let called=0,stopped=0;const callbacks=[];
  const publish=f.service.guardPublication(function(){called++;return 'cursor';});
  const context={userId:'CAS',onStop:fn=>callbacks.push(fn),stop(){stopped++;for(const fn of callbacks)fn();}};
  assert.equal(await publish.call(context),'cursor');assert.equal(f.observers.size,1);
  const admin={userId:'admin',onStop(){throw new Error('Admin must remain subscribed');}};
  assert.equal(await publish.call(admin),'cursor');assert.equal(called,2);
  await f.toggle(true);assert.equal(stopped,1);assert.equal(f.observers.size,0);
  await assert.rejects(publish.call(context),{error:'software-blocked'});
  assert.equal(await publish.call(admin),'cursor');
  await f.toggle(false);assert.equal(await publish.call({...context,userId:'GVP'}),'cursor');
});

test('status publication exposes only availability metadata and validates settings and concurrent edits',async()=>{
  const f=await fixture(),cursor=f.publications['hlc-software-access'].call({});
  assert.deepEqual(cursor.options.fields,{blocked:1,message:1,revision:1,updatedAt:1});
  for(const input of [null,{blocked:'yes',message:'',expectedRevision:0},{blocked:true,message:'x'.repeat(501),expectedRevision:0},{blocked:true,message:'',expectedRevision:-1}])
    await assert.rejects(f.methods['hlc.setSoftwareAccess'].call({userId:'admin'},input),{error:'invalid-access-settings'});
  assert.equal(f.writes(),0);
  const results=await Promise.allSettled([f.toggle(true,{expectedRevision:0}),f.toggle(false,{expectedRevision:0})]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(results.find(result=>result.status==='rejected').reason.error,'access-settings-conflict');
  await assert.rejects(f.toggle(false,{expectedRevision:99}),{error:'access-settings-conflict'});
  assert.equal(f.state().revision,1);
});

test('all operational server publications and main and backup methods are connected to access guards',()=>{
  const main=fs.readFileSync(path.join(__dirname,'../server/main.js'),'utf8');
  assert.ok(main.includes('registerHlcMethods(patientDeviceMethods({'));
  assert.ok(main.includes('guardMethods:methods=>accountPolicy.guardMethods(softwareAccess.guardMethods(ministryServants.guardMethods(methods)))'));
  assert.ok(main.includes('softwareAccess.guardPublication(ministryServants.guardPublication(name,publish))'));
  assert.equal(main.includes('Meteor.publish("hlc-'),false);
  assert.ok(main.includes('if(await softwareAccess.isBlocked())'));
});

test('blocking real backup methods preserves an unsent patient update and resumes it after unblocking',async t=>{
  const {createServer,createClient}=require('./backupFlowHarness.cjs');
  const {createCode}=require('../imports/patient-backup/crypto.js');
  const server=await createServer(t),f=await fixture();
  const access=f.createSoftwareAccess({...f.deps,Meteor:{...f.Meteor,users:server.accounts}});
  Object.assign(server.methods,access.guardMethods(server.methods));
  const a=await createClient(server,'pres1');await a.begin();
  await a.api.initialize(createCode(),'Password di prova 27!');await a.api.migrate();
  const add=record=>a.api.invoke('applyPatientChanges',[{upserts:[record],removedIds:[]}]);
  a.failBefore('Commit');await assert.rejects(add({id:'p1',firstName:'Solo fittizio',presidentId:'pres1',status:'Ricoverato'}));
  const pending=JSON.stringify(a.cache.get('pres1').pending);assert.ok(pending);
  await f.toggle(true);
  for(const name of ['Status','Load','Commit','Command','Download'])
    await assert.rejects(server.call('pres1',name),{error:'software-blocked'});
  await a.api.refresh();
  assert.equal(JSON.stringify(a.cache.get('pres1').pending),pending);
  assert.equal(Object.keys((await server.store().read('pres1')).records).length,0);
  await f.toggle(false);await a.api.refresh();
  assert.equal(a.api.getState().pending,false);
  assert.equal(a.patients.data.get('p1').firstName,'Solo fittizio');
  assert.equal(Object.keys((await server.store().read('pres1')).records).length,1);
});

test('access page gates logged-in operators, keeps Admin login available and safely renders maintenance text',()=>{
  const React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),vm=require('node:vm'),swc=require('@swc/core');
  let account=null,ready=true,settings={blocked:true,message:'Pausa <script>non eseguire</script>',revision:1};
  const source=fs.readFileSync(path.join(__dirname,'../client/templates/SoftwareAccess.js'),'utf8');
  const code=swc.transformSync(source,{swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'automatic'}}}}).code;
  const exports={};
  vm.runInNewContext(code,{exports,require:name=>{
    if(name==='meteor/react-meteor-data')return {useTracker:fn=>fn()};
    if(name==='meteor/meteor')return {Meteor:{user:()=>account,subscribe:()=>({ready:()=>ready})}};
    if(name.endsWith('links.js'))return {SoftwareAccessCollection:{findOne:()=>settings}};
    if(name.endsWith('ConfirmDialog.js'))return {confirmAction:async()=>true};
    if(name.endsWith('.css'))return {};
    return require(name);
  }});
  const render=()=>renderToStaticMarkup(React.createElement(exports.SoftwareAccessBoundary,null,React.createElement('span',null,'Pagina operativa')));
  assert.ok(render().includes('Pagina operativa'));
  account={profile:{role:'Admin'}};assert.ok(render().includes('Pagina operativa'));
  for(const role of ['Presidente','CAS','GVP']) {
    account={profile:{role}};
    const html=render();assert.ok(!html.includes('Pagina operativa'));assert.ok(html.includes('Torniamo tra poco'));
    assert.ok(html.includes('&lt;script&gt;'));assert.ok(!html.includes('<script>'));
  }
  settings={...settings,blocked:false};assert.ok(render().includes('Pagina operativa'));
  ready=false;assert.ok(render().includes('Verifica dell’accesso'));assert.ok(!render().includes('Pagina operativa'));
});

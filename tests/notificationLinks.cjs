const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const links=require('../imports/api/notificationLinks.js');
const {buildEmailHtml}=require('../server/emailTemplate.js');
const read=p=>fs.readFileSync(path.resolve(__dirname,'..',p),'utf8');

test('email actions point to the appropriate note, patient, event or safe notification fallback',()=>{
  for(const [type,section] of [['patient-note','notes'],['patient-cas-note','cas-notes'],['patient-assignment','details'],['patient-discharged','details'],['patient-deceased','details'],['scheduled-admission-reminder','details']])assert.deepEqual(links.notificationTarget({type,patientId:'p-123'}),{view:'patients',patientId:'p-123',section});
  for(const type of ['patient-deleted','patient-unassignment'])assert.deepEqual(links.notificationTarget({type,patientId:'p-123'}),{view:'notifications'});
  assert.deepEqual(links.notificationTarget({eventId:'event-1'}),{view:'events',eventId:'event-1'});
  assert.deepEqual(links.notificationTarget({}),{view:'notifications'});
});

test('links round-trip inside the installed app scope, contain no credentials or personal data, and reject malformed targets',()=>{
  const target={view:'patients',patientId:'p-123',section:'notes',patientName:'Nome segreto',noteText:'Diagnosi segreta',url:'https://outside.example/'};
  const url=links.emailActionUrl('https://hlc.example/app/',target);
  assert.equal(new URL(url).origin,'https://hlc.example');assert.equal(new URL(url).pathname,'/app/');
  assert.deepEqual(links.parseNotificationTarget(new URL(url).hash),{view:'patients',patientId:'p-123',section:'notes'});
  assert.ok(!url.includes('segreto'));assert.ok(!url.includes('Diagnosi'));assert.ok(!url.includes('outside'));
  assert.throws(()=>links.emailActionUrl('javascript:alert(1)',target));assert.throws(()=>links.emailActionUrl('https://user:password@hlc.example/',target));
  for(const hash of ['#hlc=patients&patientId=../secret','#hlc=patients&patientId=p&section=admin','#hlc=events&eventId=e&eventId=other','#hlc=events&eventId=e&token=secret','#hlc=admin-tools','#reset-password=x'])assert.equal(links.parseNotificationTarget(hash),null,hash);
});

test('every configured email gets an escaped action button and text link, with centered logo',()=>{
  const html=buildEmailHtml({subject:'Prova',text:'Test',actionUrl:'https://hlc.example/#hlc=patients&patientId=p&section=notes'});
  assert.match(html,/Apri in HlcScheduler/);assert.match(html,/href="https:\/\/hlc\.example\/#hlc=patients&amp;patientId=p&amp;section=notes"/);
  assert.match(html,/<td align="center"[^>]*text-align:center/);assert.match(html,/margin:0 auto/);
  assert.ok(!buildEmailHtml({subject:'X',text:'Y',actionUrl:'javascript:alert(1)'}).includes('href="javascript:'));
  assert.ok(buildEmailHtml({subject:'X',html:'<p>Corpo personalizzato</p>',actionUrl:'https://hlc.example/'}).includes('Apri in HlcScheduler'));
});

test('patient deep links wait for the correct authenticated backup and preserve role restrictions',()=>{
  const g={id:'g',role:'GVP',presidentId:'cas'};
  const vault={phase:'ready',accountId:'g',status:{role:'GVP',casId:'cas'}};
  assert.equal(links.patientLinkReady(g,vault),true);
  for(const other of [{...vault,phase:'unlock'},{...vault,phase:'loading'},{...vault,accountId:'other'},{...vault,status:{role:'GVP',casId:'foreign'}},{...vault,status:{role:'CAS',casId:'cas'}}])assert.equal(links.patientLinkReady(g,other),false);
  assert.equal(links.canOpenNotificationTarget(g,{view:'patients',patientId:'p',section:'notes'}),true);
  assert.equal(links.canOpenNotificationTarget(g,{view:'patients',patientId:'p',section:'cas-notes'}),false);
  assert.equal(links.canOpenNotificationTarget({id:'s',role:'SM',pagePermissions:{patients:{view:true}}},{view:'patients',patientId:'p'}),false);
  assert.equal(links.canOpenNotificationTarget({...g,pagePermissions:{events:{view:false}}},{view:'events',eventId:'e'}),false);
});

test('Home waits through unlock, holds links while a form is open, and opens an allowed destination without granting access',()=>{
  const source=read('client/templates/Home.js'),start=source.indexOf('    if (!incomingLink) return;'),end=source.indexOf('  }, [incomingLink, linkRetry',start);
  const body=source.slice(start,end);assert.ok(start>0&&end>start);
  const actions=[];let vault={phase:'unlock'},modal=false;
  const context=vm.createContext({incomingLink:{view:'patients',patientId:'p',section:'notes'},user:{id:'g',role:'GVP',presidentId:'cas'},canOpenNotificationTarget:links.canOpenNotificationTarget,patientLinkReady:links.patientLinkReady,
    patientVault:{getState:()=>vault},document:{querySelectorAll:()=>modal?[{getClientRects:()=>[1]}]:[]},history:{state:{},replaceState:()=>actions.push('history')},setActiveView:view=>actions.push(view),setSidebarOpen:()=>{},setLinkNotice:value=>actions.push(value),finishIncomingLink:message=>actions.push(message)});
  const run=()=>vm.runInContext('(()=>{'+body+'})()',context);
  run();assert.equal(actions.length,0);
  vault={phase:'ready',accountId:'g',status:{role:'GVP',casId:'cas'}};modal=true;run();assert.ok(!actions.includes('patients'));
  actions.length=0;modal=false;run();assert.ok(actions.includes('patients'));
  actions.length=0;context.incomingLink={view:'patients',patientId:'p',section:'cas-notes'};run();assert.ok(actions.includes('notifications'));assert.ok(!actions.includes('patients'));
});

test('patient links reuse the protected details method, route note tabs, handle denial and cancel late replies',()=>{
  const source=read('client/templates/Patients.js'),start=source.indexOf('    if (!openTarget || modalOpen || notePatient || casNotePatient) return;'),end=source.indexOf('  }, [openTarget, modalOpen',start),body=source.slice(start,end);assert.ok(start>0&&end>start);
  let callback;const opened=[],handled=[];
  const context=vm.createContext({openTarget:{patientId:'p',section:'notes'},modalOpen:false,notePatient:null,casNotePatient:null,currentUser:{id:'g',role:'GVP'},Meteor:{call:(name,id,done)=>{assert.equal(name,'hlc.getPatientDetails');assert.equal(id,'p');callback=done;}},openNotes:p=>opened.push(['notes',p.id]),openCasNotes:p=>opened.push(['cas',p.id]),populatePatientForm:p=>opened.push(['details',p.id]),onTargetHandled:message=>handled.push(message)});
  const run=()=>vm.runInContext('(()=>{'+body+'})()',context);
  const cleanup=run();callback(null,{_id:'p'});assert.deepEqual(opened,[['notes','p']]);assert.equal(handled.length,1);
  opened.length=0;handled.length=0;run();callback({reason:'Denied'});assert.equal(opened.length,0);assert.match(handled[0],/non è più disponibile/);
  handled.length=0;const cancel=run();cancel();callback(null,{_id:'p'});assert.equal(opened.length,0);assert.equal(handled.length,0);
  context.openTarget={patientId:'p',section:'cas-notes'};run();assert.match(handled[0],/Non hai accesso/);cleanup();
});

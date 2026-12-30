const test=require('node:test'),assert=require('node:assert/strict');
const {createPatientNotificationEmails}=require('../server/patient-notification-emails.js');
const {newPatientEmailNotices,withPatientNotifications,patientEmailReminderPlan}=require('../imports/patient-backup/notifications.js');

function fixture() {
  let time=Date.now(),failure=false;
  const rows=[],sent=[],logs=[],users=[{_id:'g',profile:{role:'GVP',presidentId:'p'}},{_id:'c',profile:{role:'CAS',presidentId:'p'}},{_id:'other',profile:{role:'GVP',presidentId:'q'}}];
  function match(row,query){if(typeof query==='string')return row._id===query;return Object.entries(query).every(([key,wanted])=>wanted&&typeof wanted==='object'&&!(wanted instanceof Date)?'$lte' in wanted?row[key]<=wanted.$lte:'$exists' in wanted?(row[key]!==undefined)===wanted.$exists:false:row[key]===wanted);}
  const collection={deny(rules){for(const rule of Object.values(rules))assert.equal(rule(),true);},findOneAsync:async query=>rows.find(row=>match(row,query)),find(query,options){return {fetchAsync:async()=>rows.filter(row=>match(row,query)).slice(0,options.limit)};},
    async upsertAsync(query,modifier){let row=rows.find(row=>match(row,query));if(!row){if(rows.some(row=>row._id===query._id))throw Object.assign(Error('Duplicate'),{code:11000});row={...query,...modifier.$setOnInsert};rows.push(row);}Object.assign(row,modifier.$set);},
    async updateAsync(query,modifier,options={}){let count=0;for(const row of rows.filter(row=>match(row,query))){Object.assign(row,modifier.$set);for(const [key,value]of Object.entries(modifier.$inc||{}))row[key]=(row[key]||0)+value;count++;if(!options.multi)break;}return count;}};
  const deps={collection,getRecipient:async id=>users.find(user=>user._id===id),organizationOf:async user=>user.profile.presidentId,now:()=>new Date(time),log:(...args)=>logs.push(args),sendEmail:async notice=>{if(failure)throw Object.assign(new Error('Synthetic SMTP failure'),{code:'ETIMEDOUT'});sent.push(notice);return users.find(user=>user._id===notice.recipientId)?.profile.emailNotifications!==false;}};
  const service=createPatientNotificationEmails(deps);
  const changes={records:[{id:'patient',expectedVersion:2,views:{g:{iv:'opaque',data:'opaque'}}}],emailNotices:[{patientId:'patient',recipientId:'g',type:'patient-note'}]};
  return {service,deps,rows,sent,logs,users,changes,advance:ms=>time+=ms,fail:value=>failure=value};
}
test('new note alerts export only technical references, preserving recipient rules and ignoring existing notes',()=>{
  const members=[{_id:'p',profile:{role:'Presidente'}},{_id:'c',profile:{role:'CAS'}},{_id:'g',profile:{role:'GVP'}}];
  const before={_id:'patient',presidentId:'p',firstName:'Riservato',lastName:'Test',casIds:['c'],gvpIds:['g'],gvpNotes:[]};
  const after=withPatientNotifications(before,{...before,gvpNotes:[{id:'n',text:'Diagnosi riservata'}]},members[1],members);
  const notices=newPatientEmailNotices(before,after);
  assert.deepEqual(notices.map(({notificationId,...notice})=>notice),[{patientId:'patient',recipientId:'g',type:'patient-note'}]);
  assert.ok(!JSON.stringify(notices).includes('Riservato'));assert.ok(!JSON.stringify(notices).includes('Diagnosi'));
  assert.deepEqual(newPatientEmailNotices(after,after),[]);
  const reply=withPatientNotifications(before,{...before,gvpNotes:[{id:'n2',text:'Nota GVP'}]},members[2],members);
  assert.deepEqual(newPatientEmailNotices(before,reply).map(item=>item.recipientId).sort(),['c','p']);
});
test('email queue validates organization recipients, encrypted GVP assignment and absence of clinical payload',()=>{
  const f=fixture();assert.equal(f.service.prepare(f.changes,f.users.slice(0,2),'c').length,1);
  for(const notice of [{patientId:'patient',recipientId:'other',type:'patient-note'},{patientId:'missing',recipientId:'g',type:'patient-note'},{patientId:'patient',recipientId:'g',type:'patient-cas-note'},{patientId:'patient',recipientId:'g',type:'patient-note',noteText:'private'}])assert.throws(()=>f.service.prepare({...f.changes,emailNotices:[notice]},f.users.slice(0,2),'c'),{code:'invalid-notification'});
  assert.throws(()=>f.service.prepare({...f.changes,records:[{id:'patient',expectedVersion:2,views:{}}]},f.users,'c'),{code:'invalid-notification'});
});
test('successful delivery is generic and is deduplicated across repeated saves and workers',async()=>{
  const f=fixture(),events=f.service.prepare(f.changes,f.users,'c');
  await Promise.all([f.service.enqueue('p',events),f.service.enqueue('p',events)]);assert.equal(f.rows.length,1);
  await Promise.all([f.service.drain(),createPatientNotificationEmails(f.deps).drain()]);assert.equal(f.sent.length,1);assert.equal(f.rows[0].status,'sent');
  assert.deepEqual(Object.keys(f.sent[0]).sort(),['message','recipientId','target']);assert.match(f.sent[0].message,/nota GVP/);
  await f.service.enqueue('p',events);await f.service.drain();assert.equal(f.sent.length,1);
});
test('SMTP failures retry without changing the saved note; current opt-out, disabled users and moved members are respected',async()=>{
  const f=fixture();f.fail(true);await f.service.enqueue('p',f.service.prepare(f.changes,f.users,'c'));await f.service.drain();assert.equal(f.rows[0].status,'queued');assert.equal(f.rows[0].attempts,1);
  f.fail(false);await f.service.drain();assert.equal(f.sent.length,0);f.advance(3*60000);await f.service.drain();assert.equal(f.sent.length,1);assert.equal(f.rows[0].status,'sent');
  for(const profile of [{role:'GVP',presidentId:'p',emailNotifications:false},{role:'GVP',presidentId:'p',disabled:true},{role:'GVP',presidentId:'q'}]){
    const other=fixture();other.users[0].profile=profile;await other.service.enqueue('p',[{patientId:'patient',version:3,recipientId:'g',type:'patient-note'}]);await other.service.drain();assert.equal(other.rows[0].status,'skipped');
  }
});

test('all patient notification types and archived notes have an email route, with GVP removals validated against prior access',()=>{
  const f=fixture(),members=[...f.users.slice(0,2),{_id:'p',profile:{role:'Presidente'}}];
  for(const type of ['patient-note','patient-assignment','patient-discharged'])assert.equal(f.service.prepare({...f.changes,emailNotices:[{patientId:'patient',recipientId:'g',type}]},members,'c').length,1);
  for(const type of ['patient-unassignment','patient-deleted'])assert.equal(f.service.prepare({records:[{id:'patient',expectedVersion:2,views:{}}],emailNotices:[{patientId:'patient',recipientId:'g',type}]},members,'c',{records:{patient:{views:{g:{}}}}}).length,1);
  assert.equal(f.service.prepare({records:[],archives:[{id:'patient',expectedVersion:2,patient:{gvpIds:['g'],status:'Dimesso'}}],emailNotices:[{patientId:'patient',recipientId:'g',type:'patient-note'}]},members,'c').length,1);
  for(const type of ['patient-cas-note','patient-deceased'])assert.equal(f.service.prepare({...f.changes,emailNotices:[{patientId:'patient',recipientId:'p',type}]},members,'c').length,1);
});

test('server notifications use the same persistent queue, including allowed ministry servants and revoked invitations',async()=>{
  const f=fixture();f.users.push({_id:'s',profile:{role:'SM',presidentId:'p',pagePermissions:{events:{view:true}}}});
  const events=[{_id:'e1',recipientId:'g',type:'event-invitation'},{_id:'e2',recipientId:'s',type:'event-invitation'}];
  for(const event of events)await f.service.enqueueSystem(event);
  await f.service.enqueueSystem(events[0]);await f.service.drain();assert.equal(f.sent.length,2);assert.ok(f.sent.every(item=>/invito a un evento/.test(item.message)));
  const other=fixture(),service=createPatientNotificationEmails({...other.deps,systemNotificationExists:async()=>false});
  await service.enqueueSystem(events[0]);await service.drain();assert.equal(other.sent.length,0);assert.equal(other.rows[0].status,'skipped');
});

test('scheduled admission emails run on the due day without a client and are cancelled by newer plans',async()=>{
  const f=fixture(),today=new Date(f.deps.now());const admission=new Date(+today+10*86400000).toISOString().slice(0,10);
  const patient={_id:'patient',presidentId:'p',__backupVersion:3,admissionType:'scheduled',admissionDate:admission,status:'In attesa di ricovero',gvpIds:['g']};
  const plan=patientEmailReminderPlan(patient,f.users.slice(0,2),today);assert.equal(plan.reminders.length,2);
  const plans=f.service.prepareReminders([plan],f.users,{patient:{version:3,views:{g:{}}}});await f.service.schedule('p',plans);
  await f.service.drain();assert.equal(f.sent.length,0);
  f.advance(3*86400000);await f.service.drain();assert.equal(f.sent.length,1);assert.match(f.sent[0].message,/7 giorni/);
  await f.service.schedule('p',plans);await f.service.drain();assert.equal(f.sent.length,1);
  await f.service.schedule('p',[{patientId:'patient',version:4,reminders:[]}]);
  await f.service.schedule('p',plans); // A late stale device must not restore a cancelled reminder.
  f.advance(5*86400000);await f.service.drain();assert.equal(f.sent.length,1);
  const closed=patientEmailReminderPlan({...patient,status:'Dimesso'},f.users,today);assert.equal(closed.reminders.length,0);
  const removed=patientEmailReminderPlan({...patient,deleted:true},f.users,today);assert.equal(removed.reminders.length,0);
  assert.throws(()=>f.service.prepareReminders([plan],f.users,{patient:{version:5,views:{g:{}}}}),{code:'backup-conflict'});
});

test('two distinct notifications in one patient revision each send an email, while retries do not duplicate them',async()=>{
 const f=fixture(),base=f.changes.emailNotices[0];
 const events=f.service.prepare({...f.changes,emailNotices:[{...base,notificationId:'first'},{...base,notificationId:'second'}]},f.users,'c');
 await f.service.enqueue('p',events);await f.service.drain();assert.equal(f.sent.length,2);
 await f.service.enqueue('p',events);await f.service.drain();assert.equal(f.sent.length,2);
});

test('real email preference gateway skips opt-outs, invalid addresses and disabled users and normalizes recipients',async()=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
  const source=fs.readFileSync(path.resolve(__dirname,'../server/main.js'),'utf8');
  const start=source.indexOf('export const canReceiveEmailNotification'),end=source.indexOf('const insertNotification',start);
  let profile,output=[];const context=vm.createContext({Boolean,String,notificationTarget:require('../imports/api/notificationLinks.js').notificationTarget,emailPattern:/^[^\s@]+@[^\s@]+\.[^\s@]+$/,Meteor:{users:{findOneAsync:async()=>({profile})}},sendConfiguredEmail:async mail=>output.push(mail)});
  vm.runInContext(source.slice(start,end).replace('export const','const')+'\nglobalThis.send=sendNotificationEmail;',context);
  for(const entry of [{email:'test@example.com',emailNotifications:false},{email:'invalid',emailNotifications:true},{email:'test@example.com',emailNotifications:true,disabled:true}]){profile=entry;assert.equal(await context.send({recipientId:'g',message:'Avviso generico'}),false);}
  assert.equal(output.length,0);profile={email:' GVP@Test.Example ',emailNotifications:true};
  assert.equal(await context.send({recipientId:'g',message:'Avviso generico'}),true);assert.equal(output[0].to,'gvp@test.example');
});

test('system notification persistence retains an email retry marker even if queue storage temporarily fails',async()=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');const source=fs.readFileSync(path.resolve(__dirname,'../server/main.js'),'utf8');
  const start=source.indexOf('const insertNotification ='),end=source.indexOf('const requireUser',start);let saved;
  const context=vm.createContext({NotificationsCollection:{insertAsync:async value=>{saved=value;return 'notification';}},sendDevicePush:async()=>{},queueSystemNotificationEmail:async()=>{throw Error('Synthetic queue unavailable');},patientNotificationEmails:{drain:async()=>{}},console:{error(){}}});
  vm.runInContext(source.slice(start,end)+'\nglobalThis.insert=insertNotification;',context);
  assert.equal(await context.insert({type:'event-invitation',recipientId:'g'}),'notification');assert.equal(saved.emailDeliveryPending,true);
});

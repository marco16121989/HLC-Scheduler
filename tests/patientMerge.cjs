const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../imports/patient-backup/patientMerge.js'),'utf8');
const context=vm.createContext({structuredClone});
vm.runInContext(source.replace(/\bexport /g,'')+'\nglobalThis.api={mergePatientDraft,isPatientVersionConflict};',context);
const {mergePatientDraft:merge,isPatientVersionConflict}=context.api;
const patient=()=>({id:'test',_id:'test',presidentId:'cas',firstName:'Nome fittizio',lastName:'Prova',status:'Ricoverato',notes:'Originale',details:{patientPhone:'111',sex:'Maschile'},__backupVersion:1});
test('merge: preserves disjoint nested edits, remote notes, metadata and audit history',()=>{
  const base=patient(),draft=structuredClone(base),remote=structuredClone(base);
  draft.details.patientPhone='222';draft.changeHistory=['local'];remote.pathology='Nuova patologia';remote.gvpNotes=['Nota remota'];remote.changeHistory=['audit remoto'];remote.__backupVersion=2;
  const merged=merge(base,draft,remote);
  assert.equal(merged.conflicts.length,0);assert.equal(merged.patient.details.patientPhone,'222');assert.equal(merged.patient.pathology,'Nuova patologia');
  assert.equal(merged.patient.__backupVersion,2);assert.equal(merged.patient.gvpNotes[0],'Nota remota');assert.equal(merged.patient.changeHistory[0],'audit remoto');
  assert.equal(base.details.patientPhone,'111');assert.equal(remote.details.patientPhone,'111');
});
test('merge: requires explicit choice on overlapping fields and retains unrelated local changes',()=>{
  const base=patient(),draft={...base,notes:'La mia nota',pathology:'Patologia locale'},remote={...base,notes:'Nota condivisa'};
  assert.equal(merge(base,draft,remote).unresolved.length,1);
  for(const choice of ['local','remote']){
    const result=merge(base,draft,remote,{notes:choice});assert.equal(result.unresolved.length,0);assert.equal(result.patient.notes,choice==='local'?draft.notes:remote.notes);assert.equal(result.patient.pathology,draft.pathology);
  }
});
test('merge: unchanged form defaults and identical concurrent edits are not conflicts',()=>{
  const base=patient(),draft={...base,admissionType:'emergency',followUpEnabled:false,casIds:[],gvpIds:[],recommendedDoctorIds:[],departmentHistory:[],details:{...base.details,sex:'Maschio',isMinorOrNewborn:'No',phoneContacts:[]},notes:'Identico'},remote={...base,notes:'Identico',pathology:'Remota'};
  assert.equal(merge(base,draft,remote).conflicts.length,0);assert.equal(merge(base,draft,remote).patient.pathology,'Remota');
});
test('merge: different clinical and assignment fields merge without false conflicts',()=>{
  const base=patient(),draft={...base,dischargeDate:'2026-12-30',doctorId:'doctor-local'},remote={...base,admissionDate:'2026-12-22',details:{...base.details,hospitalName:'Nuovo ospedale'}};
  const result=merge(base,draft,remote);
  assert.equal(result.conflicts.length,0);assert.equal(result.patient.doctorId,'doctor-local');assert.equal(result.patient.details.hospitalName,'Nuovo ospedale');assert.equal(result.patient.dischargeDate,'2026-12-30');assert.equal(result.patient.admissionDate,'2026-12-22');
});
test('merge: choosing an overlapping field never discards compatible edits in related fields',()=>{
  const base=patient(),draft={...base,doctorId:'local-doctor',dischargeDate:'2026-12-30'},remote={...base,doctorId:'remote-doctor',details:{...base.details,hospitalName:'Ospedale remoto'}};
  const result=merge(base,draft,remote,{doctorId:'remote'});assert.equal(result.conflicts.length,1);assert.equal(result.conflicts[0].id,'doctorId');assert.equal(result.patient.doctorId,'remote-doctor');assert.equal(result.patient.details.hospitalName,'Ospedale remoto');assert.equal(result.patient.dischargeDate,'2026-12-30');
});

test('merge: explicit deletion, false and array conflicts are preserved',()=>{
  const base=patient();base.details.phoneContacts=[{id:'one',name:'A',phone:'1'}];
  const draft={...base,notes:'',details:{...base.details,phoneContacts:[]}},remote={...base,details:{...base.details,phoneContacts:[{id:'two',name:'B',phone:'2'}]}};
  const result=merge(base,draft,remote,{'details.phoneContacts':'local'});assert.equal(result.patient.notes,'');assert.equal(result.patient.details.phoneContacts.length,0);
});
test('merge: refuses deleted, concluded, archived or foreign patients without changing drafts',()=>{
  const base=patient(),draft={...base,notes:'Non perdere'};
  for(const change of [{deleted:true},{status:'Dimesso'},{status:'Deceduto'},{status:'Trasferito'},{__storedInDatabase:true},{presidentId:'other'},{id:'other'}])assert.throws(()=>merge(base,draft,{...base,...change}));
  assert.equal(draft.notes,'Non perdere');
});
test('merge: recognizes native stale errors and atomic backup collisions only',()=>{
  assert.equal(isPatientVersionConflict({error:'backup-conflict'}),true);
  assert.equal(isPatientVersionConflict(new Error('Il paziente è stato aggiornato. Ricarica la scheda prima di salvare.')),true);
  assert.equal(isPatientVersionConflict(new Error('Offline')),false);
});

function dialogFixture(props={}) {
  const swc=require('@swc/core'),React=require('react'),states=[];let cursor=0;
  const compiled=swc.transformSync(fs.readFileSync(path.join(__dirname,'../client/patient-backup/PatientMergeDialog.js'),'utf8'),{
    swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',transform:{react:{runtime:'automatic'}}},
  }).code;
  const exports={},applied=[],closed=[];
  vm.runInNewContext(compiled,{exports,document:{body:{}},require(name){
    if(name==='react')return {...React,useEffect:()=>{},useRef:()=>({current:null}),useState(initial){const index=cursor++;if(!(index in states))states[index]=initial;return [states[index],value=>states[index]=typeof value==='function'?value(states[index]):value];}};
    if(name==='react-dom')return {createPortal:node=>node};
    if(name.endsWith('patientMerge.js'))return context.api;
    if(name.endsWith('.css'))return {};
    return require(name);
  }});
  const base=patient(),draft={...base,notes:'Locale',pathology:'Patologia locale'};
  const parameters={base,draft,onReload:async()=>({...base,notes:'Remota',__backupVersion:2}),onApply:(...args)=>applied.push(args),onClose:()=>closed.push(true),fieldLabel:field=>field,formatValue:(_field,value)=>String(value??'Non compilato'),...props};
  const all=node=>!node || typeof node!=='object'?[]:[node,...[].concat(node.props?.children || []).flat(Infinity).flatMap(all)];
  const render=()=>{cursor=0;return exports.PatientMergeDialog(parameters);};
  const button=(tree,label)=>all(tree).find(node=>node.type==='button' && node.props.children===label);
  return {render,button,all,applied,closed,parameters};
}
test('merge dialog: reload requires explicit overlapping choice and never saves automatically',async()=>{
  const f=dialogFixture();await f.button(f.render(),'Ricarica paziente').props.onClick();
  let tree=f.render();assert.equal(f.applied.length,0);assert.equal(f.button(tree,'Applica alla scheda').props.disabled,true);
  f.all(tree).find(node=>node.type==='input').props.onChange();tree=f.render();assert.equal(f.button(tree,'Applica alla scheda').props.disabled,false);
  f.button(tree,'Applica alla scheda').props.onClick();assert.equal(f.applied.length,1);assert.equal(f.applied[0][0].notes,'Locale');assert.equal(f.applied[0][0].pathology,'Patologia locale');assert.equal(f.applied[0][0].__backupVersion,2);
});
test('merge dialog: compatible edits return to form and read errors retain the draft',async()=>{
  const base=patient(),f=dialogFixture({onReload:async()=>({...base,details:{patientPhone:'333'}})});
  await f.button(f.render(),'Ricarica paziente').props.onClick();assert.equal(f.applied.length,1);assert.equal(f.applied[0][0].details.patientPhone,'333');assert.equal(f.applied[0][0].notes,'Locale');
  const broken=dialogFixture({onReload:async()=>{throw Error('Connessione assente');}});
  await broken.button(broken.render(),'Ricarica paziente').props.onClick();assert.equal(broken.applied.length,0);assert.equal(broken.parameters.draft.notes,'Locale');
  assert.ok(broken.all(broken.render()).find(node=>node.props?.role==='alert' && node.props.children==='Connessione assente'));
  broken.button(broken.render(),'Torna alla scheda').props.onClick();assert.equal(broken.closed.length,1);assert.equal(broken.parameters.draft.notes,'Locale');
});
test('merge dialog: real conflicts show choices immediately without requesting a reload',()=>{
  const f=dialogFixture({initialRemote:{...patient(),notes:'Nota remota',__backupVersion:2}});
  const tree=f.render();assert.equal(f.button(tree,'Ricarica paziente'),undefined);assert.equal(f.button(tree,'Applica alla scheda').props.disabled,true);assert.equal(f.all(tree).filter(node=>node.type==='input').length,2);
});

test('automatic merge: saves the union without requesting confirmation and retries against the original draft',async()=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const base=patient(),draft={...base,details:{...base.details,patientPhone:'222'}};
  const saved=[],snapshots=[{...base,notes:'Remota 1',__backupVersion:2},{...base,notes:'Remota 2',__backupVersion:3}];let attempts=0,dialogs=0;
  const result=await savePatientWithMerge({base,draft,save:async candidate=>{attempts++;if(attempts<3)throw Error('Il paziente è stato aggiornato. Ricarica la scheda prima di salvare.');saved.push(candidate);},reload:async()=>snapshots.shift(),onConflict:()=>dialogs++});
  assert.equal(attempts,3);assert.equal(dialogs,0);assert.equal(saved[0].notes,'Remota 2');assert.equal(result.details.patientPhone,'222');assert.equal(result.__backupVersion,3);assert.equal(base.details.patientPhone,'111');assert.equal(draft.notes,'Originale');
});
test('automatic merge: stops only on real overlapping edits, retaining local and remote versions',async()=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const base=patient(),draft={...base,notes:'Locale',pathology:'Patologia locale'},remote={...base,notes:'Remota',__backupVersion:2};let attempts=0,comparison;
  const result=await savePatientWithMerge({base,draft,save:async()=>{attempts++;throw {error:'backup-conflict'};},reload:async()=>remote,onConflict:value=>comparison=value});
  assert.equal(result,false);assert.equal(attempts,1);assert.equal(comparison.draft.notes,'Locale');assert.equal(comparison.draft.pathology,'Patologia locale');assert.equal(comparison.remote.notes,'Remota');assert.equal(comparison.remote.__backupVersion,2);
});
test('automatic merge: offline errors and invalid merged values never trigger another write',async()=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const base=patient(),draft={...base,pathology:'Locale'};let reloads=0;
  await assert.rejects(savePatientWithMerge({base,draft,save:async()=>{throw Error('Offline');},reload:async()=>reloads++,onConflict:()=>assert.fail('Unexpected modal')}),/Offline/);assert.equal(reloads,0);
  let attempts=0;
  await assert.rejects(savePatientWithMerge({base,draft,save:async()=>{attempts++;throw {error:'backup-conflict'};},reload:async()=>({...base,notes:'Remota',__backupVersion:2}),validate:candidate=>{if(candidate.__backupVersion===2)throw Error('Orari non validi');},onConflict:()=>assert.fail('Unexpected conflict')}),error=>error.message==='Orari non validi' && error.mergedPatient.pathology==='Locale' && error.mergeBase.notes==='Remota');assert.equal(attempts,1);
});
test('automatic merge: retry limit preserves the draft instead of overwriting continuously updated data',async()=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const base=patient(),draft={...base,pathology:'Locale'};let attempts=0,revision=1;
  await assert.rejects(savePatientWithMerge({base,draft,maxAttempts:3,save:async()=>{attempts++;throw {error:'backup-conflict'};},reload:async()=>({...base,notes:'Remota '+revision,__backupVersion:++revision}),onConflict:()=>assert.fail('Unexpected modal')}),/continua a ricevere aggiornamenti/);assert.equal(attempts,3);assert.equal(draft.pathology,'Locale');assert.equal(draft.__backupVersion,1);
});
test('automatic merge: changing session during reload cancels retries and modal callbacks',async()=>{
  const {savePatientWithMerge}=await import('../imports/patient-backup/savePatientWithMerge.js');
  const base=patient(),draft={...base,pathology:'Locale'};let valid=true,attempts=0;
  await assert.rejects(savePatientWithMerge({base,draft,checkSession:()=>{if(!valid)throw Error('Sessione cambiata');},save:async()=>{attempts++;throw {error:'backup-conflict'};},reload:async()=>{valid=false;return {...base,notes:'Remota',__backupVersion:2};},onConflict:()=>assert.fail('Unexpected modal')}),/Sessione cambiata/);
  assert.equal(attempts,1);assert.equal(draft.pathology,'Locale');
});

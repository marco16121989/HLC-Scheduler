const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const swc = require("@swc/core");
const React = require("react");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

function fixture(initialCasIds, currentUser = null, initialHlc30, contacts = {}) {
  let doctors = [{ id: "d", presidentId: "p", firstName: "Mario", lastName: "Rossi", departmentIds: ["dep"], ...(initialCasIds ? { casIds: initialCasIds } : {}), ...(initialHlc30 ? {hlc30Specializations:initialHlc30} : {}), ...contacts.primary }, ...(contacts.others || [])];
  const users = [
    { id: "p", role: "Presidente", username: "Presidente" },
    { id: "c1", role: "CAS", presidentId: "p", username: "Anna" },
    { id: "c2", role: "CAS", associationId: "p", username: "Luca" },
    { id: "foreign", role: "CAS", presidentId: "other", username: "Esterno" },
    { id: "g", role: "GVP", presidentId: "p", username: "GVP" },
  ];
  for (const patch of contacts.members || []) Object.assign(users.find(user => user.id === patch.id), patch);
  const state = [], confirmations = [];
  let choice = true;
  let cursor = 0;
  const fakeReact = { ...React, useEffect() {}, useRef: () => ({ current: null }), useState(initial) {
    const index = cursor++;
    if (!(index in state)) state[index] = initial;
    return [state[index], (value) => { state[index] = typeof value === "function" ? value(state[index]) : value; }];
  } };
  const mod = { exports: {} };
  const { code } = swc.transformSync(read("client/templates/Doctors.js"), { jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" } });
  new Function("require", "module", "exports", code)((name) => {
    if (name === "react") return fakeReact;
    if (name === './ConfirmDialog.js') return { confirmAction: async (message, options) => { confirmations.push({ message, options }); return choice; } };
    if(name.endsWith("/annualReport.js"))return require("../imports/api/annualReport.js");
    if(name.endsWith("/doctorHlc30.js"))return require("../imports/api/doctorHlc30.js");
    if(name.endsWith('/casDepartmentDoctors.js'))return require('../imports/api/casDepartmentDoctors.js');
    if (name === "./Pagination.js") return { usePagination: (items) => ({ pageItems: items }), PaginationControls: () => null };
    if (name === "./CasRoleBadge.js") return { formatCasUserLabel: (user) => user.username };
    if (name.startsWith("./")) return {};
    return require(name);
  }, mod, mod.exports);
  function render() {
    cursor = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== "object") return;
      nodes.push(node);
      visit(node.props?.children);
    }
    visit(mod.exports.Doctors({ doctors, setDoctors: (update) => { doctors = update(doctors); }, users, hospitals: contacts.hospitals || [{ id: "h", presidentId: "p", name: "Ospedale", departments: [{ id: "dep", name: "Reparto" }] }], presidentId: "p", currentUser: currentUser || users[0] }));
    return nodes;
  }
  const edit = () => render().find((node) => node.type === "tr" && node.key === "d").props.onClick();
  const select = (id, checked) => render().find((node) => node.props?.id === `doctor-cas-${id}`).props.onChange({ target: { checked } });
  const save = () => render().find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  const create = () => render().find(node => node.type === 'button' && node.props.children === 'Inserisci').props.onClick();
  const department = id => render().find(node => node.type === 'label' && node.key === id).props.children[0].props.onChange();
  return { render, edit, select, save, create, department, records: () => doctors, confirmations, confirm: value => { choice = value; } };
}

const departmentScenario = {
  primary: { departmentIds: ['dep', 'dep2'] },
  hospitals: [{ id: 'h', presidentId: 'p', name: 'Ospedale', departments: [{ id: 'dep', name: 'Cardiologia' }, { id: 'dep2', name: 'Chirurgia' }] }],
  members: [
    { id: 'c1', hospitalAssignments: [{ hospitalId: 'h', departmentIds: ['dep'] }] },
    { id: 'c2', hospitalAssignments: [{ hospitalId: 'h', departmentIds: ['dep2'] }] },
  ],
};
test('removing a doctor department asks to reconcile CAS links with named additions and removals', async () => {
  const view = fixture(['c1'], null, null, departmentScenario); view.edit(); view.department('dep'); await view.save();
  assert.equal(view.confirmations.length, 1);
  assert.deepEqual(view.confirmations[0].options.details[0].items, ['Rossi Mario → CAS Luca']);
  assert.deepEqual(view.confirmations[0].options.details[1].items, ['Rossi Mario → CAS Anna']);
  assert.deepEqual(view.records()[0].departmentIds, ['dep2']); assert.deepEqual(view.records()[0].casIds, ['c2']);
});
test('declining department reconciliation saves the doctor departments and retains the original CAS links', async () => {
  const view = fixture(['c1'], null, null, departmentScenario); view.edit(); view.department('dep'); view.confirm(false); await view.save();
  assert.equal(view.confirmations.length, 1); assert.deepEqual(view.records()[0].departmentIds, ['dep2']); assert.deepEqual(view.records()[0].casIds, ['c1']);
});
test('a CAS following another remaining doctor department is retained in the proposed update', async () => {
  const view = fixture(['c1', 'c2'], null, null, { ...departmentScenario, members: [{ id: 'c1', hospitalAssignments: [{ hospitalId: 'h', departmentIds: ['dep', 'dep2'] }] }, departmentScenario.members[1]] });
  view.edit(); view.department('dep'); await view.save();
  assert.equal(view.confirmations.length, 1); assert.deepEqual(view.confirmations[0].options.details[1].items, []);
  assert.deepEqual(view.records()[0].casIds, ['c1', 'c2']);
});
test('explicit manual CAS choices are respected when doctor departments change in the same save', async () => {
  const view = fixture(['c1', 'c2'], null, null, departmentScenario); view.edit(); view.department('dep'); view.select('c2', false); await view.save();
  assert.deepEqual(view.records()[0].casIds, []);
});

test("assigns multiple CAS, retains selections on reopening, and displays their names", async () => {
  const view = fixture();
  assert.ok(view.render().some((node) => node.props?.children === "Non assegnato"));
  view.edit();
  assert.ok(!view.render().some((node) => ["doctor-cas-foreign", "doctor-cas-g"].includes(node.props?.id)));
  view.select("c1", true);
  view.select("c2", true);
  await view.save();
  assert.deepEqual(view.records()[0].casIds, ["c1", "c2"]);
  const cell = view.render().find((node) => node.props?.["data-label"] === "CAS assegnato");
  assert.match(JSON.stringify(cell), /Anna/);
  assert.match(JSON.stringify(cell), /Luca/);
  view.edit();
  assert.equal(view.render().find((node) => node.props?.id === "doctor-cas-c1").props.checked, true);
  view.select("c1", false);
  await view.save();
  assert.deepEqual(view.records()[0].casIds, ["c2"]);
  view.edit();
  view.select("c2", false);
  await view.save();
  assert.deepEqual(view.records()[0].casIds, []);
});

test('doctor association confirmation names the doctor and each CAS for additions and removals; Cancel preserves the form', async () => {
  const view = fixture(['c1']); view.edit(); view.select('c1', false); view.select('c2', true); view.confirm(false);
  await view.save(); assert.deepEqual(view.records()[0].casIds, ['c1']);
  const dialog = view.confirmations[0]; assert.match(dialog.message, /Rossi Mario/);
  assert.deepEqual(dialog.options.details[0].items, ['Rossi Mario → CAS Luca']);
  assert.deepEqual(dialog.options.details[1].items, ['Rossi Mario → CAS Anna']);
  view.confirm(true); await view.save(); assert.deepEqual(view.records()[0].casIds, ['c2']);
});

test("server accepts organization CAS and rejects unknown, foreign and GVP assignments", async () => {
  const source = read("server/main.js");
  const block = source.slice(source.indexOf("const validateDoctorAssignments ="), source.indexOf("const validatePatientAssignments ="));
  const users = [
    { _id: "p", profile: { role: "Presidente", presidentId: "p" } },
    { _id: "c1", profile: { role: "CAS", presidentId: "p" } },
    { _id: "c2", profile: { role: "CAS", presidentId: "p" } },
    { _id: "foreign", profile: { role: "CAS", presidentId: "other" } },
    { _id: "gvp", profile: { role: "GVP", presidentId: "p" } },
  ];
  const validate = new Function("Meteor", "check", "publicUserFields", "getActorPresidentId", `${block}; return validateDoctorAssignments;`)(
    { users: { find: (selector) => ({ fetchAsync: async () => users.filter((user) => selector._id.$in.includes(user._id)) }) }, Error: class extends Error { constructor(code, message) { super(message); } } },
    (value) => { assert.ok(Array.isArray(value) && value.every((id) => typeof id === "string")); }, {}, async (user) => user.profile.presidentId,
  );
  await validate([{ presidentId: "p" }, { presidentId: "p", casIds: [] }, { presidentId: "p", casIds: ["p", "c1", "c2", "c1"] }]);
  for (const id of ["foreign", "gvp", "unknown"]) {
    await assert.rejects(validate([{ presidentId: "p", casIds: ["c1", id] }]), /CAS non valido/);
  }

});


test('Hlc-30 box is available only for President and Secretary; edits persist independently of hospital departments',()=>{
 const roles=[{role:'Presidente',id:'p'},{role:'CAS',id:'c1',isSecretary:true},{role:'CAS',id:'c1'},{role:'GVP',id:'g'},{role:'Admin',id:'admin'}];
 for(const user of roles){
  const view=fixture([],user,['Oncologia']);view.edit();const label=nodes=>nodes.find(node=>node.type==='legend' && node.props.children==='Associazione reparto per Hlc-30');
  assert.equal(!!label(view.render()),user.role==='Presidente'||user.isSecretary===true);
  if(user.role==='Presidente'||user.isSecretary){
   const checkbox=name=>view.render().find(node=>node.type==='label' && Array.isArray(node.props.children) && node.props.children.some(child=>child?.props?.children===name)).props.children.find(child=>child?.type==='input');
   assert.equal(checkbox('Oncologia').props.checked,true);checkbox('Chirurgia generale').props.onChange({target:{checked:true}});view.save();
   assert.deepEqual(view.records()[0].hlc30Specializations,['Oncologia','Chirurgia generale']);assert.deepEqual(view.records()[0].departmentIds,['dep']);
   view.edit();assert.equal(checkbox('Chirurgia generale').props.checked,true);checkbox('Oncologia').props.onChange({target:{checked:false}});checkbox('Chirurgia generale').props.onChange({target:{checked:false}});view.save();assert.deepEqual(view.records()[0].hlc30Specializations,[]);
  }
 }
});
test('Hlc-30 server guard validates categories, preserves protected values and rejects foreign IDs',async()=>{
 const {prepareDoctorHlc30Records:prepare}=await import('../imports/api/doctorHlc30.js');
 const existing={_id:'d',presidentId:'p',hlc30Specializations:['Oncologia']},lookup=async()=>existing;
 for(const role of ['Admin','CAS','GVP']){
  const result=await prepare([{id:'d',presidentId:'p',firstName:'Nuovo nome',hlc30Specializations:['Altro']}],{profile:{role}},lookup);
  assert.equal(result[0].hlc30Specializations,undefined);assert.equal(result[0].firstName,'Nuovo nome');
  const created=await prepare([{id:'new',presidentId:'p',hlc30Specializations:['Altro']}],{profile:{role}},async()=>null);assert.equal(created[0].hlc30Specializations,undefined);
 }
 for(const profile of [{role:'Presidente'},{role:'CAS',isSecretary:true}]){
  assert.deepEqual((await prepare([{id:'d',presidentId:'p',hlc30Specializations:['Altro','Altro']}],{profile},lookup))[0].hlc30Specializations,['Altro']);
  assert.deepEqual((await prepare([{id:'d',presidentId:'p',hlc30Specializations:[]}],{profile},lookup))[0].hlc30Specializations,[]);
  for(const value of [['Inventato'],'Oncologia',null])await assert.rejects(prepare([{id:'d',presidentId:'p',hlc30Specializations:value}],{profile},lookup),error=>error.error==='invalid-hlc30');
 }
 await assert.rejects(prepare([{id:'d',presidentId:'other',hlc30Specializations:[]}],{profile:{role:'Presidente'}},lookup),error=>error.error==='not-authorized');
});


test('both doctor write endpoints enforce Hlc-30 field protection and validate before writing',async()=>{
 const vm=require('vm'),{prepareDoctorHlc30Records}=await import('../imports/api/doctorHlc30.js');
 const source=read('server/main.js');
 for(const name of ['hlc.replaceRecords','hlc.applyRecordChanges'])for(const secretary of [false,true]){
  let stored={_id:'d',presidentId:'p',firstName:'Prima',hlc30Specializations:['Oncologia']},writes=0,validated=0;
  const actor={_id:'cas',profile:{role:'CAS',presidentId:'p',isSecretary:secretary}},collection={findOneAsync:async()=>structuredClone(stored),upsertAsync:async(_selector,modifier)=>{writes++;stored={...stored,...modifier.$set};}};
  const start=source.indexOf('async "'+name+'"'),end=source.indexOf('\n  async "',start+1);
  const methods=vm.runInNewContext('({'+source.slice(start,end)+'})',{
   Meteor:{users:{findOneAsync:async()=>actor},Error:class extends Error{}},requireUser:()=>{},check:()=>{},Match:{OneOf:()=>{}},
   getActorPresidentId:async()=> 'p',requirePageEdit:(_actor,page)=>assert.equal(page,'doctors'),validateDoctorAssignments:async()=>validated++,prepareDoctorHlc30Records,
   DoctorsCollection:collection,HospitalsCollection:{},DepartmentsCollection:{},PatientsCollection:{},PresentationsCollection:{},HospitalityOffersCollection:{},
   cleanRecord:record=>({...record,_id:record.id}),replaceRecords:async(_collection,records)=>{writes++;stored={...stored,...records[0]};},
  });
  const run=record=>methods[name].call({userId:'cas'},'doctors',name==='hlc.replaceRecords'?[record]:{upserts:[record],removedIds:[]});
  await run({id:'d',presidentId:'p',firstName:'Dopo',hlc30Specializations:['Altro']});
  assert.equal(validated,1);assert.equal(stored.firstName,'Dopo');assert.deepEqual(Array.from(stored.hlc30Specializations),secretary?['Altro']:['Oncologia']);
  if(secretary){const previous=writes;await assert.rejects(run({id:'d',presidentId:'p',hlc30Specializations:['Inventato']}));assert.equal(writes,previous);}
 }
});

test('an imported shared email can be retained when updating other doctor details',()=>{
 const email='segreteria@example.invalid';
 const view=fixture(undefined,null,undefined,{primary:{email,phone:'000123'},others:[{id:'another',presidentId:'p',firstName:'Anna',lastName:'Bianchi',departmentIds:['dep'],email,phone:'000123'}]});
 view.edit();view.render().find(n=>n.props?.id==='doctor-notes').props.onChange({target:{value:'Nota aggiornata'}});view.save();
 assert.equal(view.records()[0].notes,'Nota aggiornata');assert.equal(view.records()[0].email,email);
 assert.equal(view.records()[1].email,email);
});
test('the existing manual-entry validation still rejects changing an email to another occupied address',()=>{
 const original='original@example.invalid',shared='segreteria@example.invalid';
 const view=fixture(undefined,null,undefined,{primary:{email:original},others:[{id:'another',presidentId:'p',firstName:'Anna',lastName:'Bianchi',departmentIds:['dep'],email:shared}]});
 view.edit();view.render().find(n=>n.props?.id==='doctor-email').props.onChange({target:{value:shared}});view.save();
 assert.equal(view.records()[0].email,original);
 assert.ok(view.render().some(n=>n.props?.role==='alert'&&JSON.stringify(n).includes('associata a un altro medico')));
});

test('doctor HLC-37 flag defaults off for existing records, persists on reopening and can be disabled again', () => {
  const view = fixture();
  const flag = () => view.render().find(node => node.props?.id === 'doctor-hlc37-follow-up');
  const status = () => view.render().find(node => node.type === 'td' && node.props['data-label'] === 'HLC-37').props.children;
  assert.equal(view.render().find(node => node.type === 'th').key, 'hlc37FollowUpActive');
  assert.match(status().props.className, /text-danger/);
  assert.equal(status().props['aria-label'], 'Follow up HLC-37 non attivo');
  view.edit();
  assert.equal(flag().props.checked, false);
  assert.ok(view.render().some(node => node.type === 'label' && node.props.children === 'Follow up attivo (HLC-37)'));
  flag().props.onChange({ target: { checked: true } }); view.save();
  assert.equal(view.records()[0].hlc37FollowUpActive, true);
  assert.match(status().props.className, /text-success/);
  assert.equal(status().props['aria-label'], 'Follow up HLC-37 attivo');
  assert.deepEqual(view.records()[0].departmentIds, ['dep']);
  view.edit(); assert.equal(flag().props.checked, true);
  flag().props.onChange({ target: { checked: false } }); view.save();
  assert.equal(view.records()[0].hlc37FollowUpActive, false);
  assert.match(status().props.className, /text-danger/);
  view.edit(); assert.equal(flag().props.checked, false);
});

test('new doctor starts with HLC-37 off after editing an enabled doctor and saves the selected value', () => {
  const view = fixture(undefined, null, undefined, { primary: { hlc37FollowUpActive: true } });
  const field = id => view.render().find(node => node.props?.id === id);
  view.edit(); assert.equal(field('doctor-hlc37-follow-up').props.checked, true);
  view.create(); assert.equal(field('doctor-hlc37-follow-up').props.checked, false);
  field('doctor-first-name').props.onChange({ target: { value: 'Anna' } });
  field('doctor-last-name').props.onChange({ target: { value: 'Bianchi' } });
  field('doctor-hlc37-follow-up').props.onChange({ target: { checked: true } });
  // La validazione richiede almeno un reparto per il nuovo medico.
  const hospital = view.render().find(node => node.type === 'label' && node.props.className === 'form-check profile-hospital-title');
  hospital.props.children[0].props.onChange();
  view.render().find(node => node.type === 'label' && node.props.children?.some?.(child => child?.props?.children === 'Reparto')).props.children[0].props.onChange();
  view.save();
  assert.equal(view.records().length, 2);
  assert.equal(view.records()[1].hlc37FollowUpActive, true);
  view.create(); assert.equal(field('doctor-hlc37-follow-up').props.checked, false);
});

test('doctor header sorting toggles all three columns, handles tied names and preserves filters with matching mobile choices', () => {
  const view = fixture(undefined, null, undefined, { others: [
    { id: 'a', presidentId: 'p', firstName: 'Álvaro', lastName: 'Bianchi', hlc37FollowUpActive: true },
    { id: 'b', presidentId: 'p', firstName: 'anna', lastName: 'Verdi', hlc37FollowUpActive: false },
    { id: 'c', presidentId: 'p', firstName: 'Zeno', lastName: 'Bianchi', hlc37FollowUpActive: true },
    { id: 'e', presidentId: 'p', firstName: 'Luca', lastName: 'Rossi', hlc37FollowUpActive: true },
    { id: 'foreign', presidentId: 'other', firstName: 'Aa', lastName: 'Aa', hlc37FollowUpActive: true },
  ] });
  const order = () => view.render().filter(node => node.type === 'tr' && node.props.className === 'doctor-clickable-row').map(node => node.key);
  const header = key => view.render().find(node => node.type === 'th' && node.key === key);
  const click = key => header(key).props.children.props.onClick();
  assert.deepEqual(order(), ['a', 'c', 'e', 'd', 'b']);
  assert.equal(header('lastName').props['aria-sort'], 'ascending');
  click('lastName'); assert.deepEqual(order(), ['b', 'e', 'd', 'a', 'c']);
  click('firstName'); assert.deepEqual(order(), ['a', 'b', 'e', 'd', 'c']);
  click('firstName'); assert.deepEqual(order(), ['c', 'd', 'e', 'b', 'a']);
  click('hlc37FollowUpActive'); assert.deepEqual(order(), ['a', 'c', 'e', 'd', 'b']);
  assert.equal(header('hlc37FollowUpActive').props['aria-sort'], 'descending');
  click('hlc37FollowUpActive'); assert.deepEqual(order(), ['d', 'b', 'a', 'c', 'e']);
  const mobile = () => view.render().find(node => node.props?.id === 'doctor-sort');
  assert.equal(mobile().props.value, 'hlc37FollowUpActive:asc');
  mobile().props.onChange({ target: { value: 'firstName:asc' } });
  assert.deepEqual(order(), ['a', 'b', 'e', 'd', 'c']);
  view.render().find(node => node.props?.id === 'doctor-name-filter').props.onChange({ target: { value: 'Rossi' } });
  assert.deepEqual(order(), ['e', 'd']);
  click('hlc37FollowUpActive'); assert.deepEqual(order(), ['e', 'd']);
  click('hlc37FollowUpActive'); assert.deepEqual(order(), ['d', 'e']);
  assert.equal(view.render().find(node => node.props?.id === 'doctor-name-filter').props.value, 'Rossi');
  assert.deepEqual(view.records().map(doctor => doctor.id), ['d', 'a', 'b', 'c', 'e', 'foreign']);
});

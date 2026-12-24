const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const swc = require('@swc/core');
const React = require('react');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { createCasDoctorAssignmentMethod } = require('../server/cas-doctor-assignments.js');
const { createCasPresidentDetailsMethod } = new Function(read('server/cas-president-details.js').replace(/^export /gm, '') + ';return {createCasPresidentDetailsMethod};')();
const { getPagePermission } = new Function(read('imports/constants/pagePermissions.js').replace(/^export /gm, '') + ';return {getPagePermission};')();
const { createMinistryServantPolicy } = new Function(read('server/ministry-servants.js').replace(/^export /gm, '') + ';return {createMinistryServantPolicy};')();
const selected = [{ hospitalId: 'h1', departmentIds: ['d1'] }];

test('confirmed synchronization removes only links from removed departments, retains shared-department doctors and other CAS', async () => {
  const next = [{ hospitalId: 'h1', departmentIds: ['d2'] }], f = serverFixture({ assignments: next });
  f.doctors[0].casIds = ['existing', 'c']; f.doctors[1].casIds = ['c']; f.doctors[4].casIds = ['c']; f.doctors[5].casIds = ['c'];
  await f.run('c', 'p', { previousAssignments: selected, expectedAssignments: next });
  assert.deepEqual(f.doctors[0].casIds, ['existing']); assert.deepEqual(f.doctors[1].casIds, ['c']);
  assert.deepEqual(f.doctors[3].casIds, ['existing', 'c']);
  assert.deepEqual(f.doctors[4].casIds, ['c']); assert.deepEqual(f.doctors[5].casIds, ['c']);
  assert.ok(f.writes.every(write => write.query.presidentId === 'p'));
});

test('removing all departments can clear the former department links without deleting doctors', async () => {
  const f = serverFixture({ assignments: [] }); f.doctors[0].casIds = ['c', 'other'];
  const before = f.doctors.length;
  await f.run('c', 'p', { previousAssignments: selected, expectedAssignments: [] });
  assert.deepEqual(f.doctors[0].casIds, ['other']); assert.equal(f.doctors.length, before);
});

test('a concurrent department edit rejects an outdated confirmation before changing doctors', async () => {
  const f = serverFixture(); await assert.rejects(f.run('c', 'p', { previousAssignments: selected, expectedAssignments: [] }), error => error.error === 'assignments-changed');
  assert.equal(f.writes.length, 0);
});
const hospitals = [
  { _id: 'h1', id: 'h1', presidentId: 'p', name: 'Ospedale Uno', departments: [{ id: 'd1', name: 'Cardiologia' }, { id: 'd2', name: 'Chirurgia' }] },
  { _id: 'h2', id: 'h2', presidentId: 'p', name: 'Ospedale Due', departments: [{ id: 'd3', name: 'Cardiologia' }] },
  { _id: 'h3', id: 'h3', presidentId: 'other', name: 'Altra organizzazione', departments: [{ id: 'd4', name: 'Cardiologia' }] },
];
function matches(record, query) {
  return Object.entries(query).every(([key, value]) => {
    if (key === '$or') return value.some(item => matches(record, item));
    const actual = key.split('.').reduce((result, part) => result?.[part], record);
    if (value === null) return actual == null;
    if (value && typeof value === 'object' && '$in' in value) return (Array.isArray(actual) ? actual : [actual]).some(item => value.$in.includes(item));
    if (value && typeof value === 'object' && '$nin' in value) return !(Array.isArray(actual) ? actual : [actual]).some(item => value.$nin.includes(item));
    return actual === value;
  });
}
function serverFixture({ actor = { _id: 'p', profile: { role: 'Presidente' } }, member = {}, assignments = selected } = {}) {
  const target = { _id: 'c', profile: { role: 'CAS', presidentId: 'p', hospitalAssignments: structuredClone(assignments), ...member } };
  const doctors = [
    { _id: 'one', presidentId: 'p', departmentIds: ['d1'], casIds: ['existing'], name: 'Uno' },
    { _id: 'two', presidentId: 'p', departmentIds: ['d1', 'd2'], casIds: null },
    { _id: 'three', presidentId: 'p', departmentIds: ['d1'] },
    { _id: 'four', presidentId: 'p', departmentIds: ['d2'], casIds: ['existing'] },
    { _id: 'five', presidentId: 'p', departmentIds: ['d3'], casIds: [] },
    { _id: 'six', presidentId: 'other', departmentIds: ['d1', 'd4'], casIds: [] },
  ];
  const writes = [];
  const Meteor = { Error: class extends Error { constructor(code, reason) { super(reason); this.error = code; } }, users: {
    findOneAsync: async query => typeof query === 'string' ? actor : matches(target, query) ? target : null,
  } };
  const method = createCasDoctorAssignmentMethod({ Meteor, check() {}, requireUser(context) { if (!context.userId) throw new Meteor.Error('not-authorized'); },
    getPagePermission, getActorPresidentId: async user => user.profile.role === 'Presidente' ? user._id : user.profile.presidentId || user.profile.associationId,
    HospitalsCollection: { find: query => ({ fetchAsync: async () => hospitals.filter(item => matches(item, query)) }) },
    DoctorsCollection: { find: query => ({ fetchAsync: async () => structuredClone(doctors.filter(item => matches(item, query))) }), updateAsync: async (query, update, options) => {
      writes.push({ query, update, options });
      for (const doctor of doctors.filter(item => matches(item, query))) {
        if (update.$set) Object.assign(doctor, structuredClone(update.$set));
        if (update.$addToSet && !doctor.casIds.includes(update.$addToSet.casIds)) doctor.casIds.push(update.$addToSet.casIds);
        if (update.$pull) doctor.casIds = doctor.casIds.filter(id => id !== update.$pull.casIds);
      }
    } },
  });
  return { doctors, writes, target, Meteor, run: (id = 'c', userId = actor?._id, sync) => method.call({ userId }, id, sync) };
}
test('confirmed assignment adds CAS only to doctors in saved hospital departments, retaining existing links and other data', async () => {
  const f = serverFixture(), before = structuredClone(f.doctors);
  await f.run(); await f.run();
  assert.deepEqual(f.doctors.slice(0, 3).map(item => item.casIds), [['existing', 'c'], ['c'], ['c']]);
  assert.deepEqual(f.doctors.slice(3), before.slice(3));
  for (let index = 0; index < before.length; index++) {
    const { casIds: oldLinks, ...oldFields } = before[index], { casIds: newLinks, ...newFields } = f.doctors[index];
    assert.deepEqual(newFields, oldFields);
  }
  assert.ok(f.writes.every(item => item.options.multi && item.query.presidentId === 'p'));
});
test('whole-hospital selection includes its departments, excluding identically named departments in other hospitals', async () => {
  const f = serverFixture({ assignments: [{ hospitalId: 'h1', departmentIds: [] }] });
  await f.run();
  assert.ok(f.doctors.slice(0, 4).every(item => item.casIds.includes('c')));
  assert.deepEqual(f.doctors[4].casIds, []); assert.deepEqual(f.doctors[5].casIds, []);
});
test('multiple selected hospitals use their own department instances and never another organization', async () => {
  const f = serverFixture({ assignments: [...selected, { hospitalId: 'h2', departmentIds: ['d3'] }, { hospitalId: 'h3', departmentIds: [] }] });
  await f.run();
  assert.deepEqual(f.doctors[4].casIds, ['c']); assert.deepEqual(f.doctors[5].casIds, []);
  assert.deepEqual(f.doctors[3].casIds, ['existing']);
});
test('empty assignments and foreign department IDs cause no doctor writes or broadening to the entire hospital', async () => {
  for (const assignments of [[], [{ hospitalId: 'h1', departmentIds: ['d3'] }], [{ hospitalId: 'h3', departmentIds: [] }]]) {
    const f = serverFixture({ assignments }); await f.run(); assert.equal(f.writes.length, 0);
  }
});
test('legacy saved hospital and department fields remain supported', async () => {
  const f = serverFixture({ member: { hospitalAssignments: undefined, hospitalId: 'h1', departmentId: 'd2' } });
  await f.run(); assert.deepEqual(f.doctors[3].casIds, ['existing', 'c']); assert.deepEqual(f.doctors[0].casIds, ['existing']);
});
test('later doctors stay unassigned until another explicitly requested operation', async () => {
  const f = serverFixture(); await f.run();
  f.doctors.push({ _id: 'later', presidentId: 'p', departmentIds: ['d1'], casIds: [] });
  assert.deepEqual(f.doctors.at(-1).casIds, []);
  await f.run(); assert.deepEqual(f.doctors.at(-1).casIds, ['c']);
});
test('unauthorized roles, disabled accounts, other organizations and non-CAS targets cannot link doctors', async () => {
  const cases = [
    { actor: { _id: 'g', profile: { role: 'GVP', presidentId: 'p' } } },
    { actor: { _id: 'a', profile: { role: 'Admin' } } },
    { actor: { _id: 'c', profile: { role: 'CAS', presidentId: 'p', isSecretary: true } } },
    { actor: { _id: 'p', profile: { role: 'Presidente', disabled: true } } },
    { actor: { _id: 's', profile: { role: 'SM', presidentId: 'p' } } },
    { actor: { _id: 's', profile: { role: 'CAS', presidentId: 'p', pagePermissions: { cas: { view: true, edit: false } } } } },
    { member: { presidentId: 'other' } }, { member: { role: 'GVP' } },
  ];
  for (const options of cases) {
    const f = serverFixture(options); await assert.rejects(f.run(), error => error.error === 'not-authorized'); assert.equal(f.writes.length, 0);
  }
  const f = serverFixture(); await assert.rejects(f.run('c', null), error => error.error === 'not-authorized');
});
test('delegated CAS/SM with CAS editing permission can explicitly link doctors within their organization', async () => {
  for (const role of ['CAS', 'SM']) {
    const actor = { _id: 'delegate', profile: { role, presidentId: 'p', pagePermissions: { cas: { view: true, edit: true } } } };
    const f = serverFixture({ actor }); await f.run(); assert.deepEqual(f.doctors[0].casIds, ['existing', 'c']);
  }
});
test('SM RPC guard grants the new operation only with CAS editing permission', async () => {
  for (const edit of [false, true]) for (const name of ['hlc.assignDoctorsFromCasDepartments', 'hlc.updateCasPresidentDetails']) {
    const f = serverFixture({ actor: { _id: 's', profile: { role: 'SM', presidentId: 'p', pagePermissions: { cas: { view: true, edit } } } } });
    let called = false;
    const policy = createMinistryServantPolicy({ Meteor: f.Meteor, getPagePermission, collections: {} });
    const method = policy.guardMethods({ [name]: () => { called = true; } })[name];
    if (edit) await method.call({ userId: 's' }, 'c');
    else await assert.rejects(method.call({ userId: 's' }, 'c'), error => error.error === 'not-authorized');
    assert.equal(called, edit);
  }
});

function uiFixture({ choice = true, role = 'CAS', assignments = selected, creating = false, president = {}, manager = null, doctors = [] } = {}) {
  let users = [{ id: 'p', role: 'Presidente', username: 'Presidente', ...president },
    ...creating ? [] : [{ id: 'c', role, username: 'Member', presidentId: 'p', hospitalAssignments: structuredClone(assignments) }]];
  const state = [], events = [], confirmations = [];
  let cursor = 0, saveFails = false, linkFails = false;
  const fakeReact = { ...React, useEffect() {}, useRef(initial) {
    const index = cursor++; if (!(index in state)) state[index] = { current: initial }; return state[index];
  }, useState(initial) {
    const index = cursor++; if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
    return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
  } };
  function load(file) {
    if (path.extname(file) === '.json') return JSON.parse(fs.readFileSync(file, 'utf8'));
    const mod = { exports: {} };
    const { code } = swc.transformSync(fs.readFileSync(file, 'utf8'), { jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'commonjs' } });
    new Function('require', 'module', 'exports', code)(name => {
      if (name === 'react') return fakeReact;
      if (name === './ConfirmDialog.js') return { confirmAction: async (message, options) => { events.push('confirm'); confirmations.push({ message, options }); return typeof choice === 'function' ? choice() : choice; } };
      if (name === 'meteor/meteor') return { Meteor: { callAsync: async (method, ...args) => {
        events.push([method, ...args]); if (linkFails && method === 'hlc.assignDoctorsFromCasDepartments') throw new Error('Riprova');
        if (method === 'hlc.updateMyProfile' || method === 'hlc.updateCasPresidentDetails') {
          if (saveFails) throw new Error('Salvataggio fallito');
          const targetId = method === 'hlc.updateMyProfile' ? manager?.id || 'p' : args[0];
          const { password, ...profile } = args[method === 'hlc.updateMyProfile' ? 0 : 1];
          users = users.map(user => user.id === targetId ? { ...user, ...profile } : user);
        }
      } } };
      if (name.startsWith('/') || name.startsWith('.')) {
        let target = name.startsWith('/') ? path.join(root, name.slice(1)) : path.resolve(path.dirname(file), name);
        if (!path.extname(target)) target += '.js'; return load(target);
      }
      return require(name);
    }, mod, mod.exports);
    return mod.exports;
  }
  const { Users } = load(path.join(root, 'client/templates/Users.js'));
  function render() {
    cursor = 0; const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== 'object') return;
      nodes.push(node); visit(node.props?.children);
    }
    visit(Users({ users, manager: manager || users[0], managedRole: role, hospitals, doctors,
      setUsers: async update => {
        events.push('save'); if (saveFails) throw new Error('Salvataggio fallito');
        const next = update(users), added = next.find(item => !users.some(old => old.id === item.id));
        const createdUsers = added ? [{ temporaryId: added.id, id: 'real-cas' }] : [];
        users = next.map(item => added && item.id === added.id ? { ...item, id: 'real-cas' } : item);
        return { createdUsers };
      },
    })); return nodes;
  }
  const field = id => render().find(node => node.props?.id === id);
  const submit = () => render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  const edit = (id = 'c') => render().find(node => node.type === 'tr' && node.key === id).props.onClick();
  const change = (name, value) => field('user-' + name).props.onChange({ target: { name, value } });
  function prepareNew() {
    change('username', 'New Member'); change('password', '1234');
    const hospital = render().find(node => node.type === 'article' && node.key === 'h1');
    hospital.props.children[0].props.children[0].props.onChange();
    const department = render().find(node => node.type === 'label' && node.key === 'd1');
    department.props.children[0].props.onChange();
  }
  return { render, field, submit, edit, change, prepareNew, events, confirmations, get users() { return users; },
    failSave(value) { saveFails = value; }, failLink(value) { linkFails = value; } };
}
test('CAS editor asks before saving and links doctors only after Yes and successful user save', async () => {
  const f = uiFixture(); f.edit(); f.change('firstName', 'Anna'); await f.submit();
  assert.equal(f.confirmations.length, 1);
  assert.equal(f.confirmations[0].options.confirmLabel, 'Sì, aggiorna i medici');
  assert.equal(f.confirmations[0].options.cancelLabel, 'No, salva solo i reparti');
  assert.deepEqual(f.events, ['confirm', ['hlc.updateCasHospitalAssignments', 'c', selected], 'save', ['hlc.assignDoctorsFromCasDepartments', 'c', { previousAssignments: selected, expectedAssignments: selected }]]);
  assert.equal(f.users[1].firstName, 'Anna');
});

test('CAS confirmation names the member and the individual doctors on both sides of the department change', async () => {
  const f = uiFixture({ choice: false, doctors: [
    { id: 'add', presidentId: 'p', firstName: 'Mario', lastName: 'Rossi', departmentIds: ['d2'], casIds: [] },
    { id: 'remove', presidentId: 'p', firstName: 'Anna', lastName: 'Verdi', departmentIds: ['d1'], casIds: ['c'] },
  ] });
  f.edit();
  for (const id of ['d1', 'd2']) f.render().find(node => node.type === 'label' && node.key === id).props.children[0].props.onChange();
  await f.submit(); const dialog = f.confirmations[0];
  assert.equal(dialog.message, '');
  assert.deepEqual(dialog.options.details[0].items, ['Rossi Mario → CAS Member']);
  assert.deepEqual(dialog.options.details[1].items, ['Verdi Anna → CAS Member']);
  assert.ok(!f.events.some(event => Array.isArray(event) && event[0] === 'hlc.assignDoctorsFromCasDepartments'));
});
test('No saves CAS profile and departments without linking doctors', async () => {
  const f = uiFixture({ choice: false }); f.edit(); await f.submit();
  assert.deepEqual(f.events, ['confirm', ['hlc.updateCasHospitalAssignments', 'c', selected], 'save']);
  assert.deepEqual(f.users[1].hospitalAssignments, selected);
});
test('CAS always requests confirmation, including empty departments; GVP and SM do not', async () => {
  for (const options of [{ assignments: [] }, { role: 'GVP' }, { role: 'SM' }]) {
    const f = uiFixture(options); f.edit();
    assert.equal(f.field('user-username').props.readOnly, true);
    assert.equal(f.field('user-username').props.onChange, undefined);
    await f.submit();
    assert.equal(f.confirmations.length, options.role ? 0 : 1); assert.ok(f.events.includes('save'));
    assert.equal(f.events.some(event => Array.isArray(event) && event[0] === 'hlc.assignDoctorsFromCasDepartments'), !options.role);
  }
});
test('whole-hospital selection still requests confirmation without the removed introductory text', async () => {
  const f = uiFixture({ assignments: [{ hospitalId: 'h1', departmentIds: [] }] }); f.edit(); await f.submit();
  assert.equal(f.confirmations.length, 1); assert.equal(f.confirmations[0].message, '');
});
test('new CAS uses the actual server-created ID instead of the temporary client UUID', async () => {
  const f = uiFixture({ creating: true }); f.prepareNew(); await f.submit();
  assert.deepEqual(f.events.at(-1), ['hlc.assignDoctorsFromCasDepartments', 'real-cas', { previousAssignments: [], expectedAssignments: selected }]);
  assert.equal(f.users.filter(user => user.role === 'CAS').length, 1);
});
test('user save failure prevents doctor assignment and keeps edited fields for retry', async () => {
  const f = uiFixture(); f.edit(); f.change('firstName', 'Anna'); f.failSave(true); await f.submit();
  assert.ok(!f.events.some(event => Array.isArray(event) && event[0] === 'hlc.assignDoctorsFromCasDepartments'));
  assert.equal(f.field('user-firstName').props.value, 'Anna');
  assert.ok(f.render().some(node => node.props?.role === 'alert' && node.props.children === 'Salvataggio fallito'));
});
test('linking failure after account creation reports the saved user and retries the same account without duplication', async () => {
  const f = uiFixture({ creating: true }); f.prepareNew(); f.failLink(true); await f.submit();
  assert.ok(f.render().some(node => node.props?.role === 'alert' && /Utente salvato/.test(node.props.children)));
  assert.equal(f.field('user-username').props.readOnly, true);
  assert.equal(f.field('user-password').props.value, '');
  f.failLink(false); await f.submit();
  assert.deepEqual(f.events.at(-1), ['hlc.assignDoctorsFromCasDepartments', 'real-cas', { previousAssignments: selected, expectedAssignments: selected }]);
  assert.equal(f.users.filter(user => user.role === 'CAS').length, 1);
});
test('double submit while awaiting confirmation creates a single save and association operation', async () => {
  let resolve;
  const f = uiFixture({ choice: () => new Promise(done => { resolve = done; }) });
  f.edit(); const pending = f.submit(); await f.submit();
  assert.equal(f.confirmations.length, 1); assert.ok(!f.events.includes('save'));
  assert.equal(f.render().find(node => node.type === 'button' && node.props.type === 'submit').props.disabled, true);
  resolve(true); await pending;
  assert.equal(f.events.filter(event => event === 'save').length, 1);
});

test('President edits their own CAS row through the profile API, retaining role, notifications and organization without Delete', async () => {
  const f = uiFixture({ choice: false, president: { hospitalAssignments: selected, email: 'presidente@example.invalid', emailNotifications: true, casMembership: 'CAS di prova' } });
  const memberBefore = structuredClone(f.users[1]);
  const row = f.render().find(node => node.type === 'tr' && node.key === 'p');
  assert.equal(row.props.role, 'button');
  f.edit('p');
  assert.ok(f.render().some(node => node.props?.id === 'users-form-title' && node.props.children === 'Modifica Presidente'));
  assert.ok(!f.render().some(node => node.type === 'button' && node.props.children === 'Elimina'));
  assert.equal(f.field('user-username').props.readOnly, false);
  assert.equal(f.field('user-is-secretary'), undefined);
  f.change('username', 'Presidente Rinominato'); f.change('firstName', 'Marco'); f.change('phone', '000123');
  await f.submit();
  assert.equal(f.events[0], 'confirm'); assert.equal(f.events.length, 2);
  const [method, payload] = f.events[1];
  assert.equal(method, 'hlc.updateMyProfile');
  assert.equal(payload.username, 'Presidente Rinominato'); assert.equal(payload.firstName, 'Marco');
  assert.equal(payload.emailNotifications, true); assert.equal(payload.phone, '000123');
  assert.deepEqual(payload.hospitalAssignments, selected);
  assert.equal(Object.hasOwn(payload, 'role'), false);
  assert.equal(f.users[0].role, 'Presidente'); assert.equal(f.users[0].casMembership, 'CAS di prova');
  assert.equal(f.users[0].username, 'Presidente Rinominato');
  assert.deepEqual(f.users[1], memberBefore);
  f.edit('p'); assert.equal(f.field('user-firstName').props.value, 'Marco');
  assert.equal(f.field('user-phone').props.value, '000123');
});

test('President association uses their actual account ID after saving; profile failures retain inputs and prevent association', async () => {
  const f = uiFixture({ president: { hospitalAssignments: selected } });
  f.edit('p'); f.change('firstName', 'Marco'); f.failSave(true); await f.submit();
  assert.ok(!f.events.some(event => Array.isArray(event) && event[0] === 'hlc.assignDoctorsFromCasDepartments'));
  assert.equal(f.field('user-firstName').props.value, 'Marco');
  f.failSave(false); await f.submit();
  assert.deepEqual(f.events.at(-1), ['hlc.assignDoctorsFromCasDepartments', 'p', { previousAssignments: selected, expectedAssignments: selected }]);
  assert.ok(!f.events.includes('save'));
});

test('President cannot reuse the temporary password in their own profile', async () => {
  const f = uiFixture(); f.edit('p'); f.change('password', '1234'); await f.submit();
  assert.equal(f.events.length, 0);
  assert.ok(f.render().some(node => node.props?.role === 'alert'));
});

test('confirmed President assignment is available to authorized CAS/SM in the same organization and retains all other links', async () => {
  const f = serverFixture({ actor: { _id: 'p', profile: { role: 'Presidente', hospitalAssignments: selected } } });
  await f.run('p'); await f.run('p');
  assert.deepEqual(f.doctors[0].casIds, ['existing', 'p']);
  assert.deepEqual(f.doctors[3].casIds, ['existing']);
  for (const role of ['CAS', 'SM', 'Presidente']) {
    const delegated = serverFixture({ actor: { _id: 'delegate', profile: { role, presidentId: 'p', pagePermissions: { cas: { view: true, edit: true } } } }, member: { role: 'Presidente' } });
    delegated.target._id = 'p';
    if (role === 'Presidente') {
      await assert.rejects(delegated.run('p'), error => error.error === 'not-authorized');
      assert.equal(delegated.writes.length, 0);
    } else {
      await delegated.run('p'); assert.deepEqual(delegated.doctors[0].casIds, ['existing', 'p']);
    }
  }
});

test('CAS editor displays Modify on the President and on the current CAS, saves the intended profile and never offers their deletion', async () => {
  const manager = { id: 'c', role: 'CAS', presidentId: 'p', pagePermissions: { cas: { view: true, edit: true } } };
  const f = uiFixture({ manager, choice: false, president: { hospitalAssignments: selected, email: 'presidente@example.invalid' } });
  for (const id of ['p', 'c']) {
    const row = f.render().find(node => node.type === 'tr' && node.key === id);
    assert.equal(typeof row.props.onClick, 'function'); assert.ok(JSON.stringify(row).includes('Modifica'));
  }
  f.edit('p');
  assert.ok(f.render().some(node => node.props?.id === 'users-form-title' && node.props.children === 'Modifica Presidente'));
  assert.equal(f.field('user-username').props.readOnly, true);
  assert.equal(f.field('user-password'), undefined);
  assert.ok(!f.render().some(node => node.type === 'button' && node.props.children === 'Elimina'));
  f.change('firstName', 'Presidente aggiornato'); f.change('phone', '00123'); await f.submit();
  assert.equal(f.events.at(-1)[0], 'hlc.updateCasPresidentDetails'); assert.equal(f.events.at(-1)[1], 'p');
  assert.equal(f.users[0].firstName, 'Presidente aggiornato'); assert.equal(f.users[0].role, 'Presidente');
  f.edit('c');
  assert.equal(f.field('user-username').props.readOnly, true);
  assert.ok(!f.render().some(node => node.type === 'button' && node.props.children === 'Elimina'));
  f.change('firstName', 'Il mio nome'); await f.submit();
  assert.equal(f.events.at(-1)[0], 'hlc.updateMyProfile');
  assert.equal(f.users[1].firstName, 'Il mio nome'); assert.equal(f.users[1].role, 'CAS');
  assert.ok(!f.events.includes('save'));
});

test('President edits require CAS write permission and stay unavailable to read-only delegates and other organizations', async () => {
  for (const role of ['CAS', 'SM']) {
    for (const edit of [true, false]) {
      const f = uiFixture({ manager: { id: 'delegate', role, presidentId: 'p', pagePermissions: { cas: { view: true, edit } } }, choice: false });
      const row = f.render().find(node => node.type === 'tr' && node.key === 'p');
      assert.equal(typeof row.props.onClick === 'function', edit);
      if (edit) { f.edit('p'); await f.submit(); assert.equal(f.events.at(-1)[0], 'hlc.updateCasPresidentDetails'); }
    }
  }
  const f = serverFixture({ actor: { _id: 'c', profile: { role: 'CAS', presidentId: 'p', hospitalAssignments: selected, pagePermissions: { cas: { view: true, edit: true } } } } });
  await f.run('c'); assert.deepEqual(f.doctors[0].casIds, ['existing', 'c']);
});

function presidentDetailsFixture({ role = 'CAS', edit = true, organization = 'p', disabled = false, targetRole = 'Presidente', emailNotifications = false } = {}) {
  const actor = { _id: 'manager', profile: { role, presidentId: organization, disabled, pagePermissions: { cas: { view: true, edit } } } };
  const president = { _id: 'p', username: 'Presidente', profile: { role: targetRole, emailNotifications, casMembership: 'CAS di prova', pagePermissions: { patients: { view: true, edit: false } } }, services: { password: 'invariata' } };
  const writes = [];
  const Meteor = { Error: class extends Error { constructor(code, message) { super(message); this.error = code; } }, users: {
    findOneAsync: async id => id === 'manager' ? actor : id === 'p' ? president : null,
    updateAsync: async (selector, modifier) => { writes.push([selector, modifier]); for (const [field, value] of Object.entries(modifier.$set)) president.profile[field.slice(8)] = value; return 1; },
  } };
  const method = createCasPresidentDetailsMethod({ Meteor, check() {}, requireUser() {}, getPagePermission, getActorPresidentId: async user => user.profile.role === 'Presidente' ? user._id : user.profile.presidentId,
    emailPattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, HospitalsCollection: { find: query => ({ fetchAsync: async () => hospitals.filter(hospital => matches(hospital, query)) }) },
  });
  return { president, writes, run: (changes = {}, id = 'p') => method.call({ userId: 'manager' }, id, { firstName: ' Marco ', lastName: ' Rossi ', email: ' MARCO@example.invalid ', phone: ' 00123 ', hospitalAssignments: selected, ...changes }) };
}

test('delegated President save updates only personal data and verified hospital departments, preserving credentials and protected flags', async () => {
  for (const role of ['CAS', 'SM']) {
    const f = presidentDetailsFixture({ role });
    await f.run({ username: 'Ignorato', password: 'Ignorata', role: 'CAS', pagePermissions: {} });
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0][0], { _id: 'p', 'profile.role': 'Presidente', presidentHandover: { $exists: false } });
    assert.equal(f.president.profile.firstName, 'Marco'); assert.equal(f.president.profile.email, 'marco@example.invalid');
    assert.deepEqual(f.president.profile.hospitalAssignments, selected);
    assert.equal(f.president.profile.role, 'Presidente'); assert.equal(f.president.username, 'Presidente');
    assert.deepEqual(f.president.services, { password: 'invariata' });
    assert.deepEqual(f.president.profile.pagePermissions, { patients: { view: true, edit: false } });
    assert.equal(f.president.profile.casMembership, 'CAS di prova');
  }
});

test('delegated President save rejects foreign organizations, absent permission, disabled users and invalid input before writing', async () => {
  for (const options of [{ role: 'GVP' }, { role: 'Admin' }, { edit: false }, { disabled: true }, { organization: 'foreign' }, { targetRole: 'CAS' }]) {
    const f = presidentDetailsFixture(options); await assert.rejects(f.run(), error => error.error === 'not-authorized'); assert.equal(f.writes.length, 0);
  }
  for (const changes of [{ email: 'invalid' }, { hospitalAssignments: [{ hospitalId: 'h3', departmentIds: ['d4'] }] }]) {
    const f = presidentDetailsFixture(); await assert.rejects(f.run(changes)); assert.equal(f.writes.length, 0);
  }
  const notifications = presidentDetailsFixture({ emailNotifications: true });
  await assert.rejects(notifications.run({ email: '' }), error => error.error === 'email-required'); assert.equal(notifications.writes.length, 0);
});

test('real President profile save changes only personal fields and hospital assignments, retaining protected fields', async () => {
  const source = read('server/main.js'), start = source.indexOf('  async "hlc.updateMyProfile"'), end = source.indexOf('  async "hlc.replaceRecords"', start);
  const actor = { _id: 'p', username: 'Presidente', profile: { role: 'Presidente', casMembership: 'CAS di prova', pagePermissions: { doctors: { view: true, edit: true } } } };
  const writes = [];
  const env = {
    requireUser() {}, check() {}, emailPattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    getLoginPasswordError: () => '', Accounts: { setPasswordAsync: async () => assert.fail('Nessuna password da modificare') },
    Meteor: { Error: class extends Error {}, users: { findOneAsync: async () => actor, updateAsync: async (...args) => writes.push(args) } },
    HospitalsCollection: { find: query => ({ fetchAsync: async () => hospitals.filter(hospital => matches(hospital, query)) }) },
  };
  const method = new Function(...Object.keys(env), `return ({${source.slice(start, end)}})['hlc.updateMyProfile'];`)(...Object.values(env));
  await method.call({ userId: 'p' }, { username: 'Presidente', firstName: ' Marco ', lastName: ' Rossi ', email: 'MARCO@example.invalid', emailNotifications: true, phone: ' 000123 ', password: '', hospitalAssignments: selected });
  assert.equal(writes.length, 1); assert.equal(writes[0][0], 'p');
  const fields = writes[0][1].$set;
  assert.equal(fields['profile.firstName'], 'Marco'); assert.equal(fields['profile.email'], 'marco@example.invalid');
  assert.deepEqual(fields['profile.hospitalAssignments'], selected);
  for (const protectedField of ['username', 'profile.role', 'profile.casMembership', 'profile.pagePermissions', 'profile.disabled']) assert.equal(Object.hasOwn(fields, protectedField), false);
});

test('real team deletion keeps all President accounts even for Admin and rejects converting a President to CAS', async () => {
  const source = read('server/main.js'), start = source.indexOf('  async "hlc.syncUsers"'), end = source.indexOf('\n}));', start);
  const president = { _id: 'p', username: 'Presidente', profile: { role: 'Presidente' } };
  const removed = [];
  const { isProtectedPresidentAccount } = new Function(read('imports/constants/userProtection.js').replace(/^export /gm, '') + ';return {isProtectedPresidentAccount};')();
  const env = { requireUser() {}, check() {}, getPagePermission, isProtectedPresidentAccount,
    userView: account => ({ id: account._id, ...account.profile }),
    Meteor: { Error: class extends Error { constructor(code, message) { super(message); this.error = code; } }, users: {
      findOneAsync: async id => id === 'admin' ? { _id: 'admin', profile: { role: 'Admin' } } : president,
      find: () => ({ fetchAsync: async () => [president, { _id: 'p2', profile: { role: 'Presidente' } }, { _id: 'c', profile: { role: 'CAS' } }] }),
      removeAsync: async id => removed.push(id),
    } },
  };
  const method = new Function(...Object.keys(env), `return ({${source.slice(start, end)}})['hlc.syncUsers'];`)(...Object.values(env));
  await method.call({ userId: 'admin' }, []);
  assert.deepEqual(removed, [{ _id: 'c', 'profile.role': 'CAS', presidentHandover: { $exists: false } }]);
  await assert.rejects(method.call({ userId: 'admin' }, [{ id: 'p', username: 'Presidente', role: 'CAS' }]), error => error.error === 'protected-president');
  assert.deepEqual(removed, [{ _id: 'c', 'profile.role': 'CAS', presidentHandover: { $exists: false } }]);
});


test('promoted President manages the same CAS, sees their own President row and can save an existing CAS',async()=>{
 const f=uiFixture({choice:false,president:{id:'new-president',presidentId:'p'}});
 assert.ok(f.render().some(node=>node.type==='tr'&&node.key==='new-president'));
 assert.ok(f.render().some(node=>node.type==='button'&&node.props.children==='Cambia presidente'));
 f.edit('c');f.change('firstName','Membro aggiornato');await f.submit();
 assert.equal(f.users[1].firstName,'Membro aggiornato');assert.equal(f.users[1].presidentId,'p');
 const delegate=uiFixture({manager:{id:'c',role:'CAS',presidentId:'p',pagePermissions:{cas:{view:true,edit:true}}}});
 assert.ok(!delegate.render().some(node=>node.type==='button'&&node.props.children==='Cambia presidente'));
});

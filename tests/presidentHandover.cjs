const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPresidentHandoverMethod } = require('../server/president-handover.js');
const { getCasOrganizationId, findCasPresident } = require('../imports/api/casOrganization.js');
const { getFollowUpPatientSelector } = require('../imports/api/patientFollowUp.js');
const { withPatientNotifications, patientNotifications } = require('../imports/patient-backup/notifications.js');
const { buildAdminCasCounts, groupUserCountsByCas } = require('../imports/utils/adminCasCounts.js');
const command1 = '00000000-0000-4000-8000-000000000001';
const command2 = '00000000-0000-4000-8000-000000000002';
const clone = value => structuredClone(value);
const field = (object, key) => key.split('.').reduce((value, part) => value?.[part], object);
function matches(record, query) {
  return Object.entries(query).every(([key, value]) => {
    if (key === '$or') return value.some(item => matches(record, item));
    const actual = field(record, key);
    if (value && typeof value === 'object') return Object.entries(value).every(([op, expected]) => op === '$in' ? expected.includes(actual) : op === '$ne' ? actual !== expected : false);
    return actual === value;
  });
}
function modify(record, change) {
  for (const [key, value] of Object.entries(change.$set || {})) {
    const parts = key.split('.'), last = parts.pop();
    let target = record; for (const part of parts) target = target[part] ||= {};
    target[last] = clone(value);
  }
  for (const key of Object.keys(change.$unset || {})) {
    const parts = key.split('.'), last = parts.pop();
    let target = record; for (const part of parts) target = target?.[part];
    if (target) delete target[last];
  }
}
function fixture({ failure = '', impersonating = false } = {}) {
  let users = [
    { _id: 'p', username: 'Presidente', profile: { role: 'Presidente', firstName: 'Primo', casMembership: 'CAS di prova', gvpPatientSharedFields: ['firstName'], pagePermissions: { doctors: { view: true, edit: false } } }, services: { password: { bcrypt: 'hash-p' }, resume: { loginTokens: ['token-p'] } } },
    { _id: 'c', username: 'Nuovo Presidente', profile: { role: 'CAS', presidentId: 'p', firstName: 'Secondo', isSecretary: true, hospitalAssignments: [{ hospitalId: 'h', departmentIds: ['d'] }], pagePermissions: { patients: { view: true, edit: false } } }, services: { password: { bcrypt: 'hash-c' }, resume: { loginTokens: ['token-c'] } } },
    { _id: 'next', username: 'Altro CAS', profile: { role: 'CAS', associationId: 'p' } },
    { _id: 'g', profile: { role: 'GVP', casId: 'c' } },
    { _id: 's', profile: { role: 'SM', presidentId: 'p', pagePermissions: { cas: { view: true, edit: true } } } },
    { _id: 'foreign', profile: { role: 'CAS', presidentId: 'other' } },
    { _id: 'admin', profile: { role: 'Admin' } },
  ];
  let changes = [], queue = Promise.resolve(), writes = 0;
  const opened = new Set();
  const collection = name => {
    opened.add(name); assert.ok(['users', 'presidentChanges'].includes(name), 'Il passaggio non deve aprire archivi clinici o altre collezioni');
    const records = () => name === 'users' ? users : changes;
    return {
      findOne: async query => clone(records().find(record => matches(record, query)) || null),
      find: query => ({ toArray: async () => clone(records().filter(record => matches(record, query))) }),
      countDocuments: async query => records().filter(record => matches(record, query)).length,
      updateMany: async (query, update) => { writes++; if (failure === 'normalize') throw new Error('test'); for (const record of records().filter(record => matches(record, query))) modify(record, update); },
      updateOne: async (query, update) => {
        writes++; if ((failure === 'old' && query._id === 'p') || (failure === 'new' && query._id === 'c')) throw new Error('test');
        const record = records().find(item => matches(item, query)); if (!record) return { matchedCount: 0 };
        modify(record, update); return { matchedCount: 1 };
      },
      insertOne: async record => { writes++; if (failure === 'audit') throw new Error('test'); records().push(clone(record)); },
    };
  };
  const method = createPresidentHandoverMethod({
    Meteor: { Error: class extends Error { constructor(code, reason) { super(reason); this.error = code; } } }, check() {}, isImpersonating: () => impersonating,
    getMongo: () => ({ db: { collection }, client: { startSession: () => ({
      async withTransaction(callback) {
        if (failure === 'unsupported') throw { code: 20 };
        if (failure === 'standalone') throw { code: 20, codeName: 'IllegalOperation', message: 'Transaction numbers are only allowed on a replica set member or mongos' };
        const previous = queue; let release; queue = new Promise(done => { release = done; }); await previous;
        const beforeUsers = clone(users), beforeChanges = clone(changes);
        try { await callback(); } catch (error) { users = beforeUsers; changes = beforeChanges; throw error; } finally { release(); }
      }, async endSession() {},
    }) } }),
  });
  return { opened, get users() { return users; }, get changes() { return changes; }, get writes() { return writes; },
    run: (actor = 'p', target = 'c', command = command1) => method.call({ userId: actor, connection: { id: 'test' } }, target, command),
  };
}

test('handover promotes one active CAS and demotes the President atomically, retaining identity, credentials and organization', async () => {
  const f = fixture(), before = clone(f.users), result = await f.run();
  assert.deepEqual(result, { organizationId: 'p', presidentId: 'c' });
  const old = f.users.find(user => user._id === 'p'), next = f.users.find(user => user._id === 'c');
  assert.equal(old.profile.role, 'CAS'); assert.equal(next.profile.role, 'Presidente');
  for (const user of f.users.filter(user => ['p', 'c', 'next', 'g', 's'].includes(user._id))) assert.equal(getCasOrganizationId(user, f.users), 'p');
  assert.equal(next.profile.casMembership, 'CAS di prova'); assert.deepEqual(next.profile.gvpPatientSharedFields, ['firstName']);
  assert.deepEqual(next.profile.hospitalAssignments, before[1].profile.hospitalAssignments);
  assert.deepEqual(next.profile.pagePermissions, {}); assert.equal(next.profile.isSecretary, false);
  for (const id of ['p', 'c']) {
    const user = f.users.find(item => item._id === id), previous = before.find(item => item._id === id);
    assert.equal(user.username, previous.username); assert.deepEqual(user.services.password, previous.services.password);
    assert.deepEqual(user.services.resume.loginTokens, []);
  }
  assert.deepEqual(f.users.find(user => user._id === 'foreign'), before.find(user => user._id === 'foreign'));
  assert.equal(f.changes.length, 1); assert.deepEqual([...f.opened].sort(), ['presidentChanges', 'users']);
});

test('handover rejects non-presidents, impersonation, disabled accounts, foreign candidates and non-CAS roles without writes', async () => {
  for (const actor of [null, 'c', 'next', 'g', 's', 'admin']) {
    const f = fixture(), before = clone(f.users); await assert.rejects(f.run(actor)); assert.deepEqual(f.users, before); assert.equal(f.writes, 0);
  }
  for (const target of ['p', 'g', 's', 'admin', 'foreign', 'missing']) {
    const f = fixture(), before = clone(f.users); await assert.rejects(f.run('p', target)); assert.deepEqual(f.users, before); assert.equal(f.writes, 0);
  }
  for (const id of ['p', 'c']) {
    const f = fixture(); f.users.find(user => user._id === id).profile.disabled = true;
    const before = clone(f.users); await assert.rejects(f.run()); assert.deepEqual(f.users, before); assert.equal(f.writes, 0);
  }
  const f = fixture({ impersonating: true }); await assert.rejects(f.run()); assert.equal(f.opened.size, 0);
});

test('any failure rolls back both roles, organization links, settings, sessions and the audit record', async () => {
  for (const failure of ['normalize', 'old', 'new', 'audit', 'unsupported']) {
    const f = fixture({ failure }), before = clone(f.users);
    await assert.rejects(f.run()); assert.deepEqual(f.users, before, failure); assert.deepEqual(f.changes, [], failure);
  }
});

test('double click and retry cannot perform a second handover; competing candidates produce exactly one President', async () => {
  const f = fixture();
  const results = await Promise.all([f.run(), f.run()]); assert.deepEqual(results[0], results[1]);
  const after = clone(f.users), writes = f.writes; await f.run(); assert.equal(f.writes, writes); assert.deepEqual(f.users, after);
  await assert.rejects(f.run('c', 'next', command1)); await assert.rejects(f.run('p', 'next', command1));
  await assert.rejects(f.run('p', 'next', command2));
  const racing = fixture(); const races = await Promise.allSettled([racing.run(), racing.run('p', 'next', command2)]);
  assert.equal(races.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(racing.users.filter(user => user.profile.role === 'Presidente').length, 1); assert.equal(racing.changes.length, 1);
});

test('standalone MongoDB receives a precise configuration message and does not change accounts or sessions', async () => {
  const f = fixture({ failure: 'standalone' }), before = clone(f.users);
  await assert.rejects(f.run(), error => error.error === 'president-change-unavailable' && /standalone/.test(error.message) && /replica set/.test(error.message));
  assert.deepEqual(f.users, before); assert.deepEqual(f.changes, []); assert.equal(f.writes, 0);
  const other = fixture({ failure: 'unsupported' });
  await assert.rejects(other.run(), error => error.error === 'president-change-unavailable' && !/standalone/.test(error.message));
});

test('a later handover retains the original CAS identifier even if the first President account no longer exists', async () => {
  const f = fixture(); await f.run(); f.users.splice(f.users.findIndex(user => user._id === 'p'), 1);
  await f.run('c', 'next', command2);
  const current = f.users.find(user => user._id === 'next');
  assert.equal(current.profile.role, 'Presidente'); assert.equal(getCasOrganizationId(current), 'p');
  assert.equal(current.profile.casMembership, 'CAS di prova'); assert.deepEqual(current.profile.gvpPatientSharedFields, ['firstName']);
  const Meteor = { users: { findOneAsync: async query => f.users.find(user => typeof query === 'string' ? user._id === query : matches(user, query)) } };
  assert.equal((await findCasPresident(Meteor, 'p'))._id, 'next');
});

test('new President keeps report, directory and archived follow-up scope; notifications use their real account ID', async () => {
  const f = fixture(); await f.run();
  const current = f.users.find(user => user._id === 'c'), old = f.users.find(user => user._id === 'p');
  assert.equal(getFollowUpPatientSelector(current).presidentId, 'p');
  const counts = buildAdminCasCounts([current], [{ _id: 'p', count: 4 }]); assert.equal(counts[0].count, 4);
  assert.equal(groupUserCountsByCas(f.users).find(group => group._id === 'p').count, 5);
  const patient = { _id: 'patient', presidentId: 'p', firstName: 'Test', lastName: 'Fittizio', casIds: [], gvpIds: ['g'], status: 'Ricoverato' };
  const updated = withPatientNotifications(patient, { ...patient, casNotes: [{ id: 'n', text: 'Nota fittizia' }] }, { _id: 'g', username: 'GVP', profile: { role: 'GVP' } }, f.users);
  assert.deepEqual(updated._backupNotifications.map(notice => notice.recipientId), ['c']);
  const scheduled = { ...patient, admissionType: 'scheduled', admissionDate: '2026-12-31' };
  assert.equal(patientNotifications([scheduled], current, {}, new Date(2026, 11, 24)).length, 1);
  assert.equal(patientNotifications([scheduled], old, {}, new Date(2026, 11, 24)).length, 0);
});

test('actual server organization resolver and user editor preserve the CAS after promotion', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../server/main.js'), 'utf8');
  const start = source.indexOf('const getActorPresidentId ='), end = source.indexOf('const cleanRecord =', start);
  const f = fixture(); await f.run();
  const resolve = new Function('Meteor', source.slice(start, end) + ';return getActorPresidentId;')({ users: { findOneAsync: async id => f.users.find(user => user._id === id) } });
  for (const id of ['p', 'c', 'next', 'g', 's']) assert.equal(await resolve(f.users.find(user => user._id === id)), 'p', id);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createStandalonePresidentHandover } = require('../server/president-handover-standalone.js');
const { createPresidentHandoverMethod } = require('../server/president-handover.js');
const clone = value => structuredClone(value);
const field = (item, key) => key.split('.').reduce((value, part) => value?.[part], item);
function matches(item, selector) {
  return Object.entries(selector).every(([key, value]) => {
    if (key === '$or') return value.some(query => matches(item, query));
    if (key === '$and') return value.every(query => matches(item, query));
    const actual = field(item, key);
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).some(key => key.startsWith('$'))) {
      return Object.entries(value).every(([op, expected]) => op === '$exists' ? (actual !== undefined) === expected : op === '$ne' ? actual !== expected : op === '$in' ? expected.includes(actual) : false);
    }
    return JSON.stringify(actual) === JSON.stringify(value);
  });
}
function modify(item, update) {
  for (const [key, value] of Object.entries(update.$set || {})) {
    const parts = key.split('.'), last = parts.pop(); let target = item;
    for (const part of parts) target = target[part] ||= {}; target[last] = clone(value);
  }
  for (const key of Object.keys(update.$unset || {})) {
    const parts = key.split('.'), last = parts.pop(); let target = item;
    for (const part of parts) target = target?.[part]; if (target) delete target[last];
  }
}
function fixture() {
  const data = { users: [
    { _id: 'p', username: 'Presidente', profile: { role: 'Presidente', casMembership: 'CAS Test', gvpPatientSharedFields: ['firstName'] }, services: { password: { bcrypt: 'hash-p' }, resume: { loginTokens: ['p-token'] } } },
    { _id: 'c', username: 'Candidato', profile: { role: 'CAS', presidentId: 'p', isSecretary: true, hospitalAssignments: [{ hospitalId: 'h', departmentIds: ['d'] }] }, services: { password: { bcrypt: 'hash-c' }, resume: { loginTokens: ['c-token'] } } },
    { _id: 'next', profile: { role: 'CAS', associationId: 'p' } },
    { _id: 'g', profile: { role: 'GVP', casId: 'c' } },
    { _id: 'foreign', profile: { role: 'CAS', presidentId: 'elsewhere' } },
  ], presidentChanges: [], presidentHandoverPlans: [], presidentHandoverLocks: [] };
  let writes = 0, hook = async () => {};
  const opened = new Set(), events = [];
  const collection = name => {
    assert.ok(Object.hasOwn(data, name), 'Non aprire archivi o dati clinici: ' + name); opened.add(name);
    const write = async (operation, selector, update, action) => {
      const event = { number: ++writes, name, operation, selector: clone(selector), update: clone(update) };
      events.push(event); await hook({ ...event, when: 'before' });
      const result = action(); await hook({ ...event, when: 'after' }); return result;
    };
    return {
      findOne: async query => clone(data[name].find(item => matches(item, query)) || null),
      find: query => ({ toArray: async () => clone(data[name].filter(item => matches(item, query))) }),
      countDocuments: async query => data[name].filter(item => matches(item, query)).length,
      insertOne: item => write('insertOne', { _id: item._id }, item, () => { if (data[name].some(row => row._id === item._id)) throw Object.assign(Error('duplicate'), { code: 11000 }); data[name].push(clone(item)); return { insertedId: item._id }; }),
      replaceOne: (selector, replacement) => write('replaceOne', selector, replacement, () => { const index = data[name].findIndex(item => matches(item, selector)); if (index < 0) return { matchedCount: 0 }; data[name][index] = clone(replacement); return { matchedCount: 1 }; }),
      updateOne: (selector, update) => write('updateOne', selector, update, () => { const item = data[name].find(item => matches(item, selector)); if (!item) return { matchedCount: 0 }; modify(item, update); return { matchedCount: 1 }; }),
      updateMany: (selector, update) => write('updateMany', selector, update, () => { const items = data[name].filter(item => matches(item, selector)); items.forEach(item => modify(item, update)); return { matchedCount: items.length }; }),
    };
  };
  const Meteor = { Error: class extends Error { constructor(code, message) { super(message); this.error = code; } } };
  const getMongo = () => ({ db: { collection } });
  const service = () => createStandalonePresidentHandover({ Meteor, getMongo });
  return { data, opened, events, Meteor, getMongo, service, get writes() { return writes; }, hook: value => { hook = value; }, run: (actor = 'p', target = 'c', command = randomUUID()) => service().change.call({ userId: actor }, target, command) };
}
function completed(f) {
  const old = f.data.users.find(user => user._id === 'p'), next = f.data.users.find(user => user._id === 'c');
  assert.equal(old.profile.role, 'CAS'); assert.equal(next.profile.role, 'Presidente');
  assert.equal(next.profile.presidentId, 'p'); assert.equal(next.profile.casMembership, 'CAS Test');
  assert.equal(old.presidentHandover, undefined); assert.equal(next.presidentHandover, undefined);
  assert.deepEqual(old.services.resume.loginTokens, []); assert.deepEqual(next.services.resume.loginTokens, []);
  assert.equal(old.services.password.bcrypt, 'hash-p'); assert.equal(next.services.password.bcrypt, 'hash-c');
  assert.equal(f.data.presidentChanges.length, 1); assert.equal(f.data.presidentHandoverLocks[0].state, 'complete');
}

test('standalone handover completes with stable organization, credentials, assignments and no clinical collection access', async () => {
  const f = fixture(); await f.run(); completed(f);
  assert.deepEqual(f.data.users.find(user => user._id === 'c').profile.hospitalAssignments, [{ hospitalId: 'h', departmentIds: ['d'] }]);
  assert.equal(f.data.users.find(user => user._id === 'g').profile.presidentId, 'p');
});

test('standalone handover recovers a crash before and after every persisted write using a fresh service instance', async () => {
  const successful = fixture(); await successful.run(); const count = successful.writes;
  for (const when of ['before', 'after']) for (let number = 1; number <= count; number++) {
    const f = fixture(), command = randomUUID(); let crashed = false;
    f.hook(async event => { if (event.number === number && event.when === when) { crashed = true; throw Error('simulated-process-crash'); } });
    await f.run('p', 'c', command).catch(() => {}); assert.equal(crashed, true);
    f.hook(async () => {});
    await f.service().recoverPending();
    await f.run('p', 'c', command); completed(f);
  }
});

test('standalone handover freezes both accounts before changing either role and retains the freeze after an interrupted role update', async () => {
  const f = fixture(); let stopped = false;
  f.hook(async event => {
    if (event.name === 'users' && event.update?.$set?.['profile.role']) {
      assert.ok(f.data.users.find(user => user._id === 'p').presidentHandover);
      assert.ok(f.data.users.find(user => user._id === 'c').presidentHandover);
      if (event.when === 'after' && event.selector._id === 'p') { stopped = true; throw Error('crash'); }
    }
  });
  await assert.rejects(f.run()); assert.equal(stopped, true);
  assert.ok(f.data.users.find(user => user._id === 'p').presidentHandover);
  assert.ok(f.data.users.find(user => user._id === 'c').presidentHandover);
  f.hook(async () => {}); await f.service().recoverForUser('c'); completed(f);
});

test('standalone handover rejects foreign, disabled and non-CAS candidates and unauthorized actors before any write', async () => {
  for (const actor of [null, 'missing', 'c', 'g', 'foreign']) {
    const f = fixture(); await assert.rejects(f.run(actor)); assert.equal(f.writes, 0);
  }
  for (const target of ['p', 'missing', 'g', 'foreign']) {
    const f = fixture(); await assert.rejects(f.run('p', target)); assert.equal(f.writes, 0);
  }
  const f = fixture(); f.data.users.find(user => user._id === 'c').profile.disabled = true;
  await assert.rejects(f.run()); assert.equal(f.writes, 0);
});

test('standalone preparation aborts safely when a candidate is moved to another CAS before being frozen', async () => {
  const f = fixture();
  f.hook(async event => { if (event.name === 'users' && event.selector._id === 'c' && event.update?.$set?.presidentHandover && event.when === 'before') f.data.users.find(user => user._id === 'c').profile.presidentId = 'elsewhere'; });
  await assert.rejects(f.run(), error => error.error === 'president-conflict');
  assert.equal(f.data.users.find(user => user._id === 'p').profile.role, 'Presidente');
  assert.equal(f.data.users.find(user => user._id === 'c').profile.role, 'CAS');
  assert.ok(f.data.users.every(user => !user.presidentHandover));
  assert.equal(f.data.presidentHandoverLocks[0].state, 'aborted'); assert.equal(f.data.presidentChanges.length, 0);
});

test('standalone retries, simultaneous workers and competing targets do not create multiple presidents', async () => {
  const f = fixture(), command = randomUUID();
  const results = await Promise.allSettled([f.run('p', 'c', command), f.run('p', 'c', command), f.service().recoverPending()]);
  assert.ok(results.some(result => result.status === 'fulfilled')); await f.service().recoverPending(); await f.run('p', 'c', command); completed(f);
  const racing = fixture(); const races = await Promise.allSettled([racing.run(), racing.run('p', 'next')]);
  assert.equal(races.filter(result => result.status === 'fulfilled').length, 1);
  await racing.service().recoverPending(); assert.equal(racing.data.users.filter(user => user.profile.role === 'Presidente').length, 1);
  assert.equal(racing.data.presidentChanges.length, 1);
});

test('a later standalone handover and replay of the first command never restore old roles', async () => {
  const f = fixture(), first = randomUUID(); await f.run('p', 'c', first); await f.run('c', 'next');
  const before = clone(f.data.users); await f.run('p', 'c', first);
  assert.deepEqual(f.data.users, before); assert.equal(f.data.users.find(user => user._id === 'next').profile.role, 'Presidente');
  assert.equal(f.data.users.find(user => user._id === 'next').profile.presidentId, 'p');
});

test('RPC compatibility fallback runs only for the precise standalone error and preserves the authenticated context', async () => {
  for (const standalone of [true, false]) {
    const f = fixture(); let ended = false, calls = 0;
    const method = createPresidentHandoverMethod({ Meteor: f.Meteor, check() {}, getMongo: () => ({ db: f.getMongo().db, client: { startSession: () => ({
      withTransaction: async () => { throw { code: 20, message: standalone ? 'Transaction numbers are only allowed on a replica set member or mongos' : 'Different illegal operation' }; }, endSession: async () => { ended = true; },
    }) } }), standaloneHandover: { change: async function (target, command) { calls++; assert.equal(this.userId, 'p'); return f.run(this.userId, target, command); } } });
    if (standalone) { await method.call({ userId: 'p' }, 'c', randomUUID()); completed(f); assert.equal(calls, 1); }
    else { await assert.rejects(method.call({ userId: 'p' }, 'c', randomUUID())); assert.equal(calls, 0); assert.equal(f.writes, 0); }
    assert.equal(ended, true);
  }
});

test('a late standalone worker cannot reapply its roles after recovery and a subsequent handover', async () => {
  const f = fixture(), command = randomUUID(); let resume, notify, paused = false;
  const ready = new Promise(resolve => { notify = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  f.hook(async event => {
    if (!paused && event.when === 'before' && event.name === 'users' && event.selector._id === 'c' && event.update?.$set?.presidentHandover) {
      paused = true; notify(); await gate;
    }
  });
  const late = f.run('p', 'c', command); await ready;
  await f.service().recoverPending(); await f.run('c', 'next');
  const before = clone(f.data.users); resume(); await late;
  assert.deepEqual(f.data.users, before); assert.equal(f.data.users.find(user => user._id === 'next').profile.role, 'Presidente');
});

test('an aborted plan remains recoverable for a late freeze after the organization starts another change', async () => {
  const f = fixture(); let resume, notify, paused = false;
  const ready = new Promise(resolve => { notify = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  f.hook(async event => {
    if (!paused && event.when === 'before' && event.name === 'users' && event.selector._id === 'c' && event.update?.$set?.presidentHandover) {
      paused = true; notify(); await gate;
    }
  });
  const late = f.run(); await ready;
  f.data.users.find(user => user._id === 'c').profile.disabled = true;
  await f.service().recoverPending();
  f.data.users.find(user => user._id === 'c').profile.disabled = false;
  await f.run('p', 'next'); resume(); await assert.rejects(late);
  await f.service().recoverForUser('c');
  assert.ok(f.data.users.every(user => !user.presidentHandover));
  assert.equal(f.data.users.find(user => user._id === 'next').profile.role, 'Presidente');
  assert.equal(f.data.users.find(user => user._id === 'c').profile.role, 'CAS');
});

test('partial unfreezing never reapplies role changes or overwrites later profile edits during recovery', async () => {
  const f = fixture(); let interrupted = false;
  f.hook(async event => {
    if (!interrupted && event.when === 'before' && event.name === 'users' && event.update?.$unset?.presidentHandover !== undefined) {
      interrupted = true; delete f.data.users.find(user => user._id === 'p').presidentHandover; throw Error('partial-updateMany');
    }
  });
  await assert.rejects(f.run()); assert.equal(interrupted, true);
  f.data.users.find(user => user._id === 'p').profile.firstName = 'Modificato dopo il cambio';
  f.hook(async () => {}); await f.service().recoverPending(); completed(f);
  assert.equal(f.data.users.find(user => user._id === 'p').profile.firstName, 'Modificato dopo il cambio');
});

module.exports = { fixture, completed };

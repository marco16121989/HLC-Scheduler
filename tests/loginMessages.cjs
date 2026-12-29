const test = require('node:test'), assert = require('node:assert/strict');
const { createLoginMessages } = require('../server/login-messages.js');
const { LOGIN_MESSAGE_ROLES, isLoginMessageRecipient, loginMessageSelector, loginMessageDay, shouldShowLoginMessage } = require('../imports/api/loginMessages.js');
const day = loginMessageDay();
function matches(doc, selector) {
  if (typeof selector === 'string') return doc._id === selector;
  return Object.entries(selector).every(([key, condition]) => {
    if (key === '$or') return condition.some(item => matches(doc, item));
    if (key === '$and') return condition.every(item => matches(doc, item));
    const value = key.split('.').reduce((result, part) => result?.[part], doc);
    if (!condition || typeof condition !== 'object' || Array.isArray(condition)) return Array.isArray(value) ? value.includes(condition) : value === condition;
    return Object.entries(condition).every(([operator, expected]) => {
      if (operator === '$ne') return value !== expected;
      if (operator === '$exists') return (value !== undefined) === expected;
      if (operator === '$size') return Array.isArray(value) && value.length === expected;
      if (operator === '$in') return expected.includes(value);
      if (operator === '$lte') return value <= expected;
      if (operator === '$gte') return value >= expected;
      throw new Error('Unsupported ' + operator);
    });
  });
}
function fixture() {
  const users = [
    { _id: 'admin', username: 'Admin', profile: { role: 'Admin' } },
    { _id: 'disabled-admin', profile: { role: 'Admin', disabled: true } },
    { _id: 'president-new', profile: { role: 'Presidente', presidentId: 'p' } },
    { _id: 'c', profile: { role: 'CAS', presidentId: 'p' } },
    { _id: 's', profile: { role: 'CAS', isSecretary: true, presidentId: 'p' } },
    { _id: 'g', profile: { role: 'GVP', casIds: ['c'] } },
    { _id: 'sm', profile: { role: 'SM', presidentId: 'p' } },
    { _id: 'other', profile: { role: 'Presidente' } },
    { _id: 'foreign', profile: { role: 'CAS', presidentId: 'other' } },
    { _id: 'disabled', profile: { role: 'CAS', presidentId: 'p', disabled: true } },
  ];
  let counter = 0;
  const observers = [];
  const makeCollection = initial => {
    const data = initial || [], collection = {
      data, denied: null, deny(value) { this.denied = value; },
      findOneAsync: async selector => data.find(doc => matches(doc, selector)),
      find(selector = {}, options = {}) { return { selector, options, fetchAsync: async () => data.filter(doc => matches(doc, selector)), observeChangesAsync: async handlers => { const observer = { handlers, selector, stopped: false, stop() { this.stopped = true; } }; observers.push(observer); return observer; } }; },
      insertAsync: async doc => { const _id = doc._id || `m${++counter}`; data.push({ ...structuredClone(doc), _id }); return _id; },
      async removeAsync(selector) { for (let i = data.length - 1; i >= 0; i--) if (matches(data[i], selector)) data.splice(i, 1); },
      async upsertAsync(selector, update) { let doc = data.find(item => matches(item, selector)); if (!doc) { doc = { ...selector, ...update.$setOnInsert }; data.push(doc); } Object.assign(doc, update.$set); },
      async updateAsync(selector, update) { const doc = data.find(item => matches(item, selector)); if (!doc) return 0; Object.assign(doc, update.$set); return 1; },
    }; return collection;
  };
  const messages = makeCollection(), reads = makeCollection();
  const Meteor = { Error: class extends Error { constructor(error, reason) { super(reason); this.error = error; this.reason = reason; } }, users: makeCollection(users) };
  const service = createLoginMessages({ Meteor, LoginMessagesCollection: messages, LoginMessageReadsCollection: reads });
  const call = (name, id, ...args) => service.methods[name].call({ userId: id }, ...args);
  const create = (override = {}, id = 'admin') => call('hlc.createLoginMessage', id, { text: 'Test sintetico', title: 'Avviso', startDate: day, endDate: day, roles: LOGIN_MESSAGE_ROLES.map(([id]) => id), ...override });
  return { users, Meteor, messages, reads, service, call, create, observers };
}

test('message audience intersects roles and stable CAS, distinguishes secretary and resolves legacy GVP; selectors agree', () => {
  const f = fixture();
  const scenarios = [
    [{}, ['president-new', 'c', 's', 'g', 'other', 'foreign']],
    [{ roles: ['CAS'], organizationIds: ['p'] }, ['c']],
    [{ roles: ['Segretario'], organizationIds: ['p'] }, ['s']],
    [{ roles: ['GVP'], organizationIds: ['p'] }, ['g']],
    [{ roles: ['Presidente'], organizationIds: ['p'] }, ['president-new']],
    [{ roles: ['SM'] }, ['sm']],
    [{ roles: [], organizationIds: [] }, []],
    [{ audienceMode: 'users', userIds: ['g', 'foreign'], roles: [], organizationIds: ['no'] }, ['g', 'foreign']],
  ];
  for (const [target, expected] of scenarios) {
    const message = { _id: 'm', startDate: day, endDate: day, ...target };
    const actual = f.users.filter(user => isLoginMessageRecipient(message, user, f.users)).map(user => user._id);
    assert.deepEqual(actual, expected);
    for (const user of f.users) assert.equal(matches(message, loginMessageSelector(user, f.users)), actual.includes(user._id), JSON.stringify([user._id, target]));
  }
});

test('only enabled admin creates, deletes and reads reports; direct writes denied; invalid input never writes', async () => {
  const f = fixture();
  for (const id of [null, 'missing', 'c', 's', 'g', 'sm', 'disabled-admin']) {
    await assert.rejects(f.create({}, id), { error: 'not-authorized' });
    await assert.rejects(f.call('hlc.deleteLoginMessage', id, 'm'), { error: 'not-authorized' });
    await assert.rejects(f.call('hlc.getLoginMessageReads', id, 'm'), { error: 'not-authorized' });
  }
  for (const override of [{ roles: [] }, { roles: ['Admin'] }, { organizationIds: ['unknown'] }, { userIds: ['admin'], audienceMode: 'users' }, { audienceMode: 'users', userIds: [] }, { startDate: '2026-02-31' }, { frequency: 'invalid' }, { requireAcknowledgement: 'yes' }, { type: 'html' }, { text: ' ' }, { title: 'x'.repeat(121) }]) await assert.rejects(f.create(override));
  assert.equal(f.messages.data.length, 0);
  for (const collection of [f.messages, f.reads]) for (const operation of ['insert', 'update', 'remove']) assert.equal(collection.denied[operation](), true);
  const id = await f.create({ organizationIds: ['p'], roles: ['GVP'] });
  assert.deepEqual(f.messages.data[0].roles, ['GVP']);
  await f.call('hlc.readLoginMessage', 'g', id);
  await f.call('hlc.deleteLoginMessage', 'admin', id);
  assert.equal(f.messages.data.length, 0); assert.equal(f.reads.data.length, 0);
});

test('read tracking requires active recipient and explicit acknowledgement, is idempotent and isolates reports', async () => {
  const f = fixture(), id = await f.create({ roles: ['GVP'], organizationIds: ['p'], frequency: 'once', requireAcknowledgement: true });
  for (const userId of ['foreign', 'c', 'disabled', 'admin', null]) await assert.rejects(f.call('hlc.readLoginMessage', userId, id, true), { error: 'not-authorized' });
  await assert.rejects(f.call('hlc.readLoginMessage', 'g', id), { error: 'acknowledgement-required' });
  await f.call('hlc.readLoginMessage', 'g', id, true); const firstSeen = f.reads.data[0].seenAt, firstAcknowledged = f.reads.data[0].acknowledgedAt;
  await f.call('hlc.readLoginMessage', 'g', id, true);
  assert.equal(f.reads.data.length, 1); assert.equal(f.reads.data[0].seenAt, firstSeen);
  assert.equal(f.reads.data[0].acknowledgedAt, firstAcknowledged);
  const message = f.messages.data[0], read = f.reads.data[0];
  assert.equal(shouldShowLoginMessage(message, read), false);
  assert.equal(shouldShowLoginMessage(message, { seenAt: new Date() }), true);
  assert.equal(shouldShowLoginMessage({ frequency: 'once' }, { seenAt: new Date() }), false);
  assert.equal(shouldShowLoginMessage({ frequency: 'every-login' }, read), true);
  let rows = await f.call('hlc.getLoginMessageReads', 'admin', id); assert.equal(rows.length, 1); assert.ok(rows[0].acknowledgedAt);
  f.users.find(user => user._id === 'g').profile.presidentId = 'other';
  rows = await f.call('hlc.getLoginMessageReads', 'admin', id); assert.equal(rows[0].currentRecipient, false);
  f.messages.data[0].endDate = '2000-01-01';
  await assert.rejects(f.call('hlc.readLoginMessage', 'g', id, true), { error: 'not-authorized' });
});

test('publication filters on server, redacts audience, publishes only own reads and stops on membership change', async () => {
  const f = fixture(), one = await f.create({ roles: ['GVP'], organizationIds: ['p'] });
  await f.create({ roles: ['CAS'], organizationIds: ['other'] });
  await f.create({ audienceMode: 'users', userIds: ['g'] });
  let stops = 0; const cleanup = [], context = { userId: 'g', onStop: fn => cleanup.push(fn), stop: () => { stops++; cleanup.forEach(fn => fn()); } };
  const [messages, reads] = await f.service.publish.call(context);
  assert.deepEqual((await messages.fetchAsync()).map(message => message._id), [one, 'm3']);
  for (const field of ['roles', 'organizationIds', 'userIds', 'createdBy']) assert.equal(messages.options.fields[field], undefined);
  assert.deepEqual(reads.selector, { userId: 'g' });
  f.observers[0].handlers.changed('g', { profile: { role: 'GVP', presidentId: 'other' } });
  assert.equal(stops, 1); assert.equal(f.observers[0].stopped, true);
});

test('ministry servants may receive messages and confirm them without gaining administrative permissions', async () => {
  const f = fixture(), id = await f.create({ roles: ['SM'] });
  const { createMinistryServantPolicy } = require('../server/ministry-servants.js');
  const policy = createMinistryServantPolicy({ Meteor: f.Meteor, getPagePermission: () => ({ view: false, edit: false }), collections: {} });
  const guarded = policy.guardMethods(f.service.methods);
  await guarded['hlc.readLoginMessage'].call({ userId: 'sm' }, id);
  await assert.rejects(guarded['hlc.createLoginMessage'].call({ userId: 'sm' }, {}), { error: 'not-authorized' });
  const pub = policy.guardPublication('hlc-login-messages', f.service.publish);
  assert.equal((await pub.call({ userId: 'sm', onStop() {}, stop() {}, ready() {} })).length, 2);
});

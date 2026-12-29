const test = require('node:test'), assert = require('node:assert/strict');
const { createLoginMessages } = require('../server/login-messages.js');
const { LOGIN_MESSAGE_ROLES, isLoginMessageRecipient, loginMessageSelector, loginMessageDay, shouldShowLoginMessage } = require('../imports/api/loginMessages.js');
const { prepareLoginMessageFeedback } = require('../imports/api/loginMessages.js');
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

const feedback = { question: 'Ti piace la nuova grafica GVP?', options: ['Sì, mi piace', 'Da migliorare', 'Preferivo la precedente'] };

test('only admin can configure feedback; validates question, option limits and duplicate labels', async () => {
  const f = fixture();
  for (const id of ['c', 'g', 'sm', 'disabled-admin']) await assert.rejects(f.create({ feedback }, id), { error: 'not-authorized' });
  for (const value of [false, {}, { ...feedback, question: ' ' }, { ...feedback, question: 'x'.repeat(251) }, { ...feedback, options: ['one'] }, { ...feedback, options: ['a', ' A '] }, { ...feedback, options: ['a', ''] }, { ...feedback, options: ['a', { id: 'forged', label: 'b' }] }, { ...feedback, options: Array.from({ length: 9 }, (_, i) => String(i)) }, { ...feedback, options: ['a', 'x'.repeat(151)] }]) await assert.rejects(f.create({ feedback: value }), { error: 'invalid-feedback' });
  assert.equal(f.messages.data.length, 0);
  await f.create({ feedback });
  assert.deepEqual(f.messages.data[0].feedback, { question: feedback.question, options: feedback.options.map((label, index) => ({ id: `choice-${index + 1}`, label })) });
  assert.equal(prepareLoginMessageFeedback(null), null);
});

test('feedback allows exactly one current answer per account, validates options and keeps other users isolated', async () => {
  const f = fixture(), id = await f.create({ feedback, roles: ['CAS', 'GVP'], organizationIds: ['p'] });
  await assert.rejects(f.call('hlc.readLoginMessage', 'g', id, false, 'forged'), { error: 'invalid-feedback' });
  await assert.rejects(f.call('hlc.readLoginMessage', 'g', id, false, { option: 'choice-1', userId: 'c' }), { error: 'invalid-feedback' });
  await assert.rejects(f.call('hlc.readLoginMessage', 'foreign', id, false, 'choice-1'), { error: 'not-authorized' });
  assert.equal(f.reads.data.length, 0);
  await f.call('hlc.readLoginMessage', 'g', id, false, 'choice-1');
  await f.call('hlc.readLoginMessage', 'g', id, false, 'choice-2');
  assert.equal(f.reads.data.length, 1); assert.equal(f.reads.data[0].userId, 'g'); assert.equal(f.reads.data[0].feedbackOptionId, 'choice-2');
  await f.call('hlc.readLoginMessage', 'g', id, false);
  assert.equal(f.reads.data[0].feedbackOptionId, 'choice-2');
  await f.call('hlc.readLoginMessage', 'c', id, false, 'choice-1');
  const report = await f.call('hlc.getLoginMessageReads', 'admin', id);
  assert.equal(report.filter(row => row.feedbackOptionId).length, 2);
  assert.equal(report.find(row => row.userId === 'g').feedbackOptionId, 'choice-2');
  assert.equal(report.find(row => row.userId === 'c').feedbackOptionId, 'choice-1');
  for (const user of ['g', 'c', 'sm']) await assert.rejects(f.call('hlc.getLoginMessageReads', user, id), { error: 'not-authorized' });
  const [messageCursor, readsCursor] = await f.service.publish.call({ userId: 'g', onStop() {}, stop() {} });
  assert.equal(messageCursor.options.fields.feedback, 1); assert.equal(readsCursor.options.fields.feedbackOptionId, 1);
  assert.deepEqual((await readsCursor.fetchAsync()).map(read => read.userId), ['g']);
});

test('optional feedback can be skipped, required read acknowledgement remains enforced and failed answers do not mark as read', async () => {
  const f = fixture(), id = await f.create({ feedback, requireAcknowledgement: true, frequency: 'once' });
  await assert.rejects(f.call('hlc.readLoginMessage', 'g', id, false, 'choice-1'), { error: 'acknowledgement-required' });
  const write = f.reads.upsertAsync; f.reads.upsertAsync = async () => { throw new Error('Synthetic write failure'); };
  await assert.rejects(f.call('hlc.readLoginMessage', 'g', id, true, 'choice-1'), /Synthetic write failure/);
  assert.equal(f.reads.data.length, 0); f.reads.upsertAsync = write;
  await f.call('hlc.readLoginMessage', 'g', id, true);
  assert.equal(f.reads.data[0].feedbackOptionId, undefined); assert.ok(f.reads.data[0].acknowledgedAt);
  const plainId = await f.create();
  await assert.rejects(f.call('hlc.readLoginMessage', 'g', plainId, false, 'choice-1'), { error: 'invalid-feedback' });
});

test('feedback dialog renders choices, requires a selection for submit, sends the chosen ID and offers a skip action', () => {
  const fs = require('node:fs'), path = require('node:path'), React = require('react'), swc = require('@swc/core');
  const filename = path.resolve(__dirname, '../client/templates/LoginMessageDialog.js'), localRequire = require('node:module').createRequire(filename), mod = { exports: {} };
  let state = [], cursor = 0, calls = [];
  const react = { ...React, useEffect() {}, useRef: () => ({ current: null }), useState(initial) { const i = cursor++; if (!(i in state)) state[i] = initial; return [state[i], value => state[i] = value]; } };
  const { code } = swc.transformSync(fs.readFileSync(filename, 'utf8'), { jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'commonjs' } });
  new Function('require', 'module', 'exports', code)(name => name === 'react' ? react : name === 'meteor/meteor' ? { Meteor: {} } : localRequire(name), mod, mod.exports);
  const message = { id: 'test', text: 'Test', feedback: prepareLoginMessageFeedback(feedback) };
  const text = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(text).join('') : text(node?.props?.children || '');
  function render(extra = {}) { cursor = 0; const result = []; function visit(node) { if (Array.isArray(node)) return node.forEach(visit); if (!node || typeof node !== 'object') return; result.push(node); visit(node.props?.children); } visit(mod.exports.LoginMessageDialog({ message, onClose: value => calls.push(value), ...extra })); return result; }
  let nodes = render();
  assert.equal(nodes.filter(node => node.type === 'input').length, 3);
  assert.equal(nodes.find(node => node.type === 'button' && text(node) === 'Invia risposta').props.disabled, true);
  nodes.find(node => node.type === 'button' && text(node) === 'Non ora').props.onClick(); assert.equal(calls.pop(), undefined);
  nodes.find(node => node.type === 'input' && node.props.value === 'choice-2').props.onChange(); nodes = render();
  nodes.find(node => node.type === 'button' && text(node) === 'Invia risposta').props.onClick(); assert.equal(calls.pop(), 'choice-2');
  state = []; nodes = render({ message: { ...message, requireAcknowledgement: true } });
  assert.ok(!nodes.some(node => node.props?.className === 'login-message-close'));
  assert.ok(nodes.some(node => node.type === 'button' && text(node) === 'Ho letto, senza rispondere'));
  state = []; nodes = render({ readRecord: { feedbackOptionId: 'choice-1' } });
  assert.equal(nodes.find(node => node.type === 'input' && node.props.value === 'choice-1').props.checked, true);
});

test('dedicated message and feedback pages isolate their archives and submit the appropriate form', async () => {
  const fs = require('node:fs'), path = require('node:path'), React = require('react'), swc = require('@swc/core');
  const filename = path.resolve(__dirname, '../client/templates/AdminLoginMessages.js'), localRequire = require('node:module').createRequire(filename), mod = { exports: {} };
  let state = [], cursor = 0, calls = [];
  const react = { ...React, useMemo: fn => fn(), useState(initial) { const i = cursor++; if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial; return [state[i], value => state[i] = typeof value === 'function' ? value(state[i]) : value]; } };
  const { code } = swc.transformSync(fs.readFileSync(filename, 'utf8'), { jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'commonjs' } });
  new Function('require', 'module', 'exports', code)(name => name === 'react' ? react : name === 'meteor/meteor' ? { Meteor: { callAsync: async (...args) => calls.push(args) } } : name === './ConfirmDialog.js' ? { confirmAction: async () => true } : name === './LoginMessageDialog.js' ? { LoginMessageDialog: () => null } : localRequire(name), mod, mod.exports);
  const messages = [{ id: 'plain', title: 'Comunicazione', text: 'Test', startDate: day, endDate: day }, { id: 'poll', title: 'Sondaggio', text: 'Test', startDate: day, endDate: day, feedback: prepareLoginMessageFeedback(feedback) }];
  function render(mode) { cursor = 0; const result = []; function visit(node) { if (Array.isArray(node)) return node.forEach(visit); if (!node || typeof node !== 'object') return; result.push(node); visit(node.props?.children); } visit(mod.exports.AdminLoginMessages({ mode, messages, users: [{ id: 'g', role: 'GVP', presidentId: 'p' }] })); return result; }
  for (const mode of ['messages', 'feedback']) {
    state = []; calls = [];
    let nodes = render(mode);
    assert.deepEqual(nodes.filter(node => node.type === 'article').map(node => node.key), [mode === 'feedback' ? 'poll' : 'plain']);
    assert.equal(nodes.some(node => node.props?.id === 'admin-feedback-question'), mode === 'feedback');
    const fill = (id, value) => { nodes.find(node => node.props?.id === id).props.onChange({ target: { value } }); nodes = render(mode); };
    if (mode === 'messages') fill('admin-login-message-text', 'Comunicazione dimostrativa');
    else {
      const formFields = nodes.filter(node => ['input', 'textarea', 'select'].includes(node.type));
      assert.deepEqual(formFields.map(node => node.props.id), ['admin-feedback-question', 'admin-feedback-option-0', 'admin-feedback-option-1']);
    }
    if (mode === 'feedback') { fill('admin-feedback-question', feedback.question); fill('admin-feedback-option-0', 'Sì'); fill('admin-feedback-option-1', 'No'); }
    await nodes.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
    assert.equal(calls.length, 1); assert.equal(calls[0][0], 'hlc.createLoginMessage');
    assert.deepEqual(calls[0][1].feedback, mode === 'feedback' ? { question: feedback.question, options: ['Sì', 'No'] } : null);
    if (mode === 'feedback') {
      assert.equal(calls[0][1].frequency, 'once');
      assert.equal(calls[0][1].endDate, '9999-12-31');
      assert.deepEqual(calls[0][1].roles, LOGIN_MESSAGE_ROLES.map(([id]) => id));
      assert.deepEqual(calls[0][1].organizationIds, []);
      assert.equal(calls[0][1].requireAcknowledgement, false);
      assert.ok(calls[0][1].text.trim());
    }
  }
});

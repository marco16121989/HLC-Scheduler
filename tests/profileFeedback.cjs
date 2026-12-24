const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const swc = require('@swc/core');
const React = require('react');
const { getLoginPasswordError } = new Function(fs.readFileSync(path.join(__dirname, '../imports/api/loginPassword.js'), 'utf8').replace(/^export /gm, '') + ';return {getLoginPasswordError};')();
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
function renderComponent(file, name, { props = {}, required = false } = {}) {
  const states = [], effects = [], calls = []; let cursor = 0, effectCursor = 0, callback;
  const Meteor = { user: () => ({ profile: { mustChangePassword: required } }), call: (...args) => { calls.push(args.slice(0, -1)); callback = args.at(-1); }, logout: () => {} };
  const react = { ...React, useRef: () => ({ current: null }), useState(initial) {
    const index = cursor++; if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
    return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
  }, useEffect(fn, deps) {
    const i = effectCursor++, previous = effects[i];
    if (!previous || deps.some((value, index) => value !== previous[index])) { effects[i] = deps; fn(); }
  } };
  function loadComponent(filePath) {
    const exports = {};
    const { code } = swc.transformSync(fs.readFileSync(filePath, 'utf8'), { swcrc: false, jsc: { parser: { syntax: 'ecmascript', jsx: true }, target: 'es2022', transform: { react: { runtime: 'automatic' } } }, module: { type: 'commonjs' } });
    new Function('require', 'exports', code)(module => module === 'react' ? react : module === 'meteor/meteor' ? { Meteor } : module === 'meteor/react-meteor-data' ? { useTracker: fn => fn() } : module.endsWith('.css') ? {} : module.startsWith('.') ? loadComponent(path.resolve(path.dirname(filePath), module)) : require(module), exports);
    return exports;
  }
  const exports = loadComponent(path.join(__dirname, '..', file));
  const all = node => !node || typeof node !== 'object' ? [] : [node, ...[].concat(node.props?.children || []).flat(Infinity).flatMap(all)];
  const render = () => { cursor = 0; effectCursor = 0; return all(exports[name](props)); };
  return { render, props, calls, respond: error => callback(error), field: id => render().find(node => node.props?.id === id), submit: () => render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }) };
}

test('profile: immutable username, visible validation, failed save keeps the complete draft', () => {
  const currentUser = { id: 'u', role: 'GVP', username: 'Existing Username', email: 'old@example.it', firstName: 'Anna' };
  const f = renderComponent('client/templates/Profile.js', 'Profile', { props: { currentUser } });
  assert.equal(f.field('profile-username').props.readOnly, true);
  const change = (name, value) => f.field('profile-' + name).props.onChange({ target: { name: name === 'first-name' ? 'firstName' : name, value } });
  change('first-name', 'Draft'); change('email', 'wrong'); f.submit();
  assert.equal(f.calls.length, 0); assert.ok(f.render().find(node => node.props?.role === 'alert'));
  assert.equal(f.field('profile-email').props['aria-invalid'], true);
  change('email', 'valid@example.it'); f.submit();
  assert.equal(f.calls[0][1].username, 'Existing Username');
  f.respond({ reason: 'Operazione non riuscita.' });
  f.props.currentUser = { ...currentUser }; // unrelated reactive refresh from parent
  assert.equal(f.field('profile-first-name').props.value, 'Draft');
  assert.equal(f.field('profile-email').props.value, 'valid@example.it');
  assert.equal(f.render().find(node => node.props?.role === 'alert').props.children, 'Operazione non riuscita.');
  f.submit(); f.respond();
  assert.equal(f.render().find(node => node.props?.role === 'status').props.children, 'Profilo aggiornato correttamente.');
});

test('initial password UI: blocks application, validates locally, preserves input on failure', () => {
  const blocked = renderComponent('client/templates/InitialPasswordChange.js', 'InitialPasswordBoundary', { required: true, props: { children: 'Application' } });
  assert.equal(blocked.render()[0].type.name, 'InitialPasswordChange');
  const f = renderComponent('client/templates/InitialPasswordChange.js', 'InitialPasswordChange');
  const change = (id, value) => f.field(id).props.onChange({ target: { value } });
  for (const password of ['1234', 'Abc1!', 'abcdef!', 'abcde1']) {
    change('initial-password', password); change('initial-password-confirm', password); f.submit();
    assert.equal(f.calls.length, 0); assert.ok(f.render().find(node => node.props?.role === 'alert'));
  }
  change('initial-password', 'Abcd1!'); change('initial-password-confirm', 'Abcd1!'); f.submit();
  assert.equal(f.calls[0][0], 'hlc.changeInitialPassword');
  f.respond({ reason: 'Riprova.' });
  assert.equal(f.field('initial-password').props.value, 'Abcd1!');
  f.submit(); f.respond(); assert.equal(f.field('initial-password').props.value, '');
  const source = read('client/main.js');
  assert.match(source, /<InitialPasswordBoundary><SoftwareAccessBoundary>/);
});

test('user records preserve the stored username exactly, including legacy capitalization', () => {
  const source = read('client/templates/App.js'), start = source.indexOf('const toClientRecord ='), end = source.indexOf('const callServer', start);
  const convert = new Function(source.slice(start, end) + ';return toClientRecord;')();
  assert.equal(convert({ _id: 'u', username: 'legacy.NAME', profile: { role: 'CAS' } }).username, 'legacy.NAME');
});

function profileMethod(role = 'CAS', { occupiedUsername = '', renameError = null } = {}) {
  const source = read('server/main.js'), start = source.indexOf('  async "hlc.updateMyProfile"'), end = source.indexOf('  async "hlc.replaceRecords"', start);
  const writes = [], passwordWrites = [], usernameWrites = [];
  const actor = { _id: 'u', username: 'Original Name', profile: { role } };
  const env = {
    getLoginPasswordError, requireUser() {}, check() {}, emailPattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    Meteor: { Error: class extends Error { constructor(code, reason) { super(reason); this.error = code; } }, users: {
      findOneAsync: async () => actor,
      updateAsync: async (...args) => writes.push(args),
    } }, HospitalsCollection: { find: () => ({ fetchAsync: async () => [] }) },
    Accounts: {
      setPasswordAsync: async (...args) => passwordWrites.push(args),
      findUserByUsername: async username => occupiedUsername && occupiedUsername.toLowerCase() === username.toLowerCase() ? { _id: 'other' } : null,
      setUsername: async (id, username) => { if (renameError) throw renameError; usernameWrites.push([id, username]); actor.username = username; },
    },
  };
  const method = new Function(...Object.keys(env), `return ({${source.slice(start, end)}})['hlc.updateMyProfile'];`)(...Object.values(env));
  const base = { username: 'Original Name', firstName: 'Anna', lastName: 'Rossi', email: '', emailNotifications: false, phone: '', password: '', hospitalAssignments: [] };
  return { writes, passwordWrites, usernameWrites, actor, run: changes => method.call({ userId: 'u' }, { ...base, ...changes }) };
}

test('profile server: rejects renaming and invalid values before any database write', async () => {
  const f = profileMethod();
  for (const input of [{ username: 'New Name' }, { email: 'bad' }, { emailNotifications: true }, { password: 'a' }, { password: '1234' }, { password: 'abcdef!' }, { password: 'abcdef1' }, { password: 'Ab1!' }]) await assert.rejects(f.run(input), error => ['username-locked', 'invalid-email', 'email-required', 'invalid-password'].includes(error.error));
  assert.equal(f.writes.length, 0); assert.equal(f.passwordWrites.length, 0);
  await f.run({ email: 'ANNA@example.it' });
  assert.equal(f.writes[0][1].$set['profile.email'], 'anna@example.it');
  assert.equal(Object.hasOwn(f.writes[0][1].$set, 'username'), false);
  await f.run({ password: 'Abcd1!' });
  assert.equal(f.passwordWrites.length, 1);
});

test('login password feedback: updates each displayed requirement as the user types', () => {
  const f = renderComponent('client/templates/LoginPasswordFeedback.js', 'LoginPasswordFeedback', { props: { password: 'abcde1' } });
  assert.deepEqual(f.render().filter(node => node.type === 'li').map(node => node.props.className), ['text-success', 'text-success', 'text-danger']);
  f.props.password = 'Abcd1!';
  assert.ok(f.render().filter(node => node.type === 'li').every(node => node.props.className === 'text-success'));
  assert.ok(!JSON.stringify(f.render()).includes('Abcd1!'));
});

test('profile UI: refuses each missing password requirement and keeps the entered values', () => {
  const f = renderComponent('client/templates/Profile.js', 'Profile', { props: { currentUser: { id: 'u', role: 'GVP', username: 'User' } } });
  for (const password of ['Abc1!', 'abcdef!', 'abcde1']) {
    f.field('profile-password').props.onChange({ target: { name: 'password', value: password } });
    f.field('profile-confirm-password').props.onChange({ target: { name: 'confirmPassword', value: password } });
    f.submit();
    assert.equal(f.calls.length, 0);
    assert.equal(f.field('profile-password').props.value, password);
    assert.equal(f.field('profile-password').props['aria-invalid'], true);
  }
});

test('President username is editable in their profile, while CAS, GVP and SM remain readonly', () => {
  for (const role of ['Presidente', 'CAS', 'GVP', 'SM']) {
    const f = renderComponent('client/templates/Profile.js', 'Profile', { props: { currentUser: { id: 'u', role, username: 'Original Name' } } });
    const input = f.field('profile-username');
    assert.equal(input.props.readOnly, role !== 'Presidente');
    if (role !== 'Presidente') { assert.equal(input.props.onChange, undefined); continue; }
    input.props.onChange({ target: { name: 'username', value: ' Nuovo Presidente ' } });
    f.submit(); assert.equal(f.calls[0][1].username, 'Nuovo Presidente');
    f.respond({ error: 'username-exists', reason: 'Nome utente già in uso.' });
    assert.equal(f.field('profile-username').props.value, ' Nuovo Presidente ');
    assert.equal(f.field('profile-username').props['aria-invalid'], true);
  }
});

test('only the President can rename themselves using Accounts, after all profile validation', async () => {
  for (const role of ['CAS', 'GVP', 'SM', 'Admin']) {
    const f = profileMethod(role);
    await assert.rejects(f.run({ username: 'Nuovo nome' }), error => error.error === 'username-locked');
    assert.equal(f.writes.length, 0); assert.equal(f.usernameWrites.length, 0);
  }
  const f = profileMethod('Presidente');
  await assert.rejects(f.run({ username: 'Nuovo nome', email: 'bad' }), error => error.error === 'invalid-email');
  await assert.rejects(f.run({ username: '  ' }), error => error.error === 'username-required');
  assert.equal(f.usernameWrites.length, 0);
  await f.run({ username: ' Nuovo nome ' });
  assert.deepEqual(f.usernameWrites, [['u', 'Nuovo nome']]);
  assert.equal(f.actor.username, 'Nuovo nome');
  assert.equal(f.writes.length, 1);
  assert.equal(Object.hasOwn(f.writes[0][1].$set, 'profile.role'), false);
});

test('a duplicate username, including case variants and a concurrent Accounts conflict, keeps the old President username', async () => {
  for (const options of [{ occupiedUsername: 'OCCUPATO' }, { renameError: { error: 403 } }]) {
    const f = profileMethod('Presidente', options);
    await assert.rejects(f.run({ username: 'occupato' }), error => error.error === 'username-exists');
    assert.equal(f.actor.username, 'Original Name');
    assert.equal(f.writes.length, 0); assert.equal(f.passwordWrites.length, 0);
  }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getLoginPasswordError } = new Function(fs.readFileSync(path.join(__dirname, '../imports/api/loginPassword.js'), 'utf8').replace(/^export /gm, '') + ';return {getLoginPasswordError};')();
const source = fs.readFileSync(path.join(__dirname, '../server/account-policy.js'), 'utf8');
const { createAccountPolicy } = new Function('getLoginPasswordError', source.replace(/^import .*;\r?\n/gm, '').replace('export function', 'function') + ';return {createAccountPolicy};')(getLoginPasswordError);

function fixture({ initial = true, required = false, role = 'CAS', failPassword = false, recoverPresidentHandover } = {}) {
  const user = { _id: 'u', services: { password: { bcrypt: 'existing-hash' } }, profile: { role, mustChangePassword: required } };
  const updates = [], passwords = [], hooks = [], methods = {};
  let observed, onStop, stopped = false;
  const Meteor = {
    Error: class extends Error { constructor(code, reason) { super(reason); this.error = code; } },
    methods: value => Object.assign(methods, value),
    users: {
      findOneAsync: async id => id === 'u' ? structuredClone(user) : null,
      updateAsync: async (selector, modifier) => {
        updates.push({ selector, modifier });
        if (typeof selector === 'object' && selector['services.password.bcrypt'] !== user.services.password.bcrypt) return 0;
        user.profile.mustChangePassword = modifier.$set['profile.mustChangePassword'];
        return 1;
      },
      find: () => ({ observeChangesAsync: async callbacks => {
        observed = callbacks; callbacks.added('u', { profile: structuredClone(user.profile) });
        return { stop: async () => { stopped = true; } };
      } }),
    },
  };
  const Accounts = {
    validateLoginAttempt: hook => hooks.push(hook),
    _checkPasswordAsync: async (account, value) => {
      assert.equal(value, '1234'); assert.equal(account._id, 'u');
      return { userId: 'u', ...(initial ? {} : { error: new Error('Incorrect password') }) };
    },
    setPasswordAsync: async (id, password, options) => {
      if (failPassword) throw new Error('Account service unavailable');
      passwords.push({ id, password, options }); user.services.password.bcrypt = 'new-hash';
    },
  };
  const policy = createAccountPolicy({ Meteor, Accounts, recoverPresidentHandover }); policy.register();
  const context = { userId: 'u', onStop: fn => { onStop = fn; }, stop: () => { onStop?.(); } };
  return { policy, user, updates, passwords, methods, hooks, context, Meteor, Accounts, get observed() { return observed; }, get stopped() { return stopped; } };
}

test('president handover: revoked sessions cannot acquire the new role and a fresh authenticated token remains valid', async () => {
  const f = fixture({ initial: false }); f.user.lastPresidentChangeId = 'completed'; f.user.profile.role = 'Presidente';
  let closed = 0, executions = 0;
  f.Accounts._getLoginToken = id => id === 'fresh' ? 'fresh-token' : 'revoked-token';
  f.Meteor.users.findOneAsync = async selector => typeof selector === 'string' ? structuredClone(f.user) :
    selector._id === 'u' && selector['services.resume.loginTokens.hashedToken'] === 'fresh-token' ? { _id: 'u' } : null;
  const method = f.policy.guardMethods({ role() { executions++; return 'Presidente'; } }).role;
  await assert.rejects(method.call({ userId: 'u', connection: { id: 'old', close() { closed++; } } }), error => error.error === 'session-expired');
  assert.equal(closed, 1); assert.equal(executions, 0);
  assert.equal(await method.call({ userId: 'u', connection: { id: 'fresh' } }), 'Presidente'); assert.equal(executions, 1);
});

test('president handover: an active publication stops on the persisted change ID even when the transient freeze was not observed', async () => {
  const f = fixture({ initial: false }); await f.policy.guardPublication(() => true).call(f.context);
  f.observed.changed('u', { lastPresidentChangeId: 'completed-between-polls' }); assert.equal(f.stopped, true);
});

test('president handover: frozen accounts cannot run methods, publish, log in or change the initial password before recovery', async () => {
  const f = fixture({ initial: false }); f.user.presidentHandover = 'pending';
  const blocked = error => error.error === 'president-change-pending';
  await assert.rejects(f.policy.guardMethods({ test() { throw Error('Must not execute'); } }).test.call(f.context), blocked);
  await assert.rejects(f.policy.guardPublication(() => { throw Error('Must not publish'); }).call(f.context), blocked);
  await assert.rejects(f.hooks[0]({ allowed: true, user: f.user }), blocked);
  await assert.rejects(f.methods['hlc.changeInitialPassword'].call(f.context, {}), blocked);
  assert.equal(f.passwords.length, 0);
});

test('president handover: a pending marker closes an active publication and recovery is attempted before access', async () => {
  let recover;
  const f = fixture({ initial: false, recoverPresidentHandover: id => recover(id) });
  await f.policy.guardPublication(() => true).call(f.context);
  f.observed.changed('u', { presidentHandover: 'pending' }); assert.equal(f.stopped, true);
  f.user.presidentHandover = 'pending'; let calls = 0;
  recover = async id => { assert.equal(id, 'u'); calls++; delete f.user.presidentHandover; };
  await f.policy.assertAllowed('u'); assert.equal(calls, 1);
  await f.policy.assertAllowed('u'); assert.equal(calls, 1);
});

for (const role of ['Admin', 'Presidente', 'CAS', 'GVP']) {
  test(`initial password: ${role} is required to change it on login and session resume`, async () => {
    for (const type of ['password', 'resume']) {
      const f = fixture({ role });
      assert.equal(await f.hooks[0]({ allowed: true, type, user: f.user }), true);
      assert.equal(f.user.profile.mustChangePassword, true);
      await assert.rejects(f.policy.assertAllowed('u'), error => error.error === 'password-change-required');
    }
  });
}

test('initial password: failed or disabled login never changes an account', async () => {
  const f = fixture();
  assert.equal(await f.hooks[0]({ allowed: false, user: f.user }), false);
  await f.hooks[0]({ allowed: true, user: { ...f.user, profile: { disabled: true } } });
  assert.equal(f.updates.length, 0);
});

test('initial password: ordinary passwords continue without a prompt or password write', async () => {
  const f = fixture({ initial: false });
  await f.hooks[0]({ allowed: true, user: f.user });
  await f.policy.assertAllowed('u');
  assert.equal(f.updates.length, 0); assert.equal(f.passwords.length, 0);
});

test('initial password: server blocks operations and publications, including backup operations', async () => {
  const f = fixture({ required: true }); let calls = 0;
  const method = f.policy.guardMethods({ backup() { calls++; } }).backup;
  await assert.rejects(method.call(f.context), error => error.error === 'password-change-required');
  await assert.rejects(f.policy.guardPublication(() => calls++).call(f.context), error => error.error === 'password-change-required');
  assert.equal(calls, 0);
  f.user.profile.mustChangePassword = false;
  await method.call(f.context); await f.policy.guardPublication(() => calls++).call(f.context);
  assert.equal(calls, 2);
  f.observed.changed('u', { profile: { mustChangePassword: true } });
  assert.equal(f.stopped, true);
});

test('initial password: rejects invalid replacements without clearing the obligation', async () => {
  const f = fixture({ required: true }), change = input => f.methods['hlc.changeInitialPassword'].call(f.context, input);
  for (const input of [null, { password: 'a', confirmPassword: 'a' }, { password: '1234', confirmPassword: '1234' }, { password: 'abcdef!', confirmPassword: 'abcdef!' }, { password: 'abcdef1', confirmPassword: 'abcdef1' }, { password: 'Abcd1', confirmPassword: 'Abcd1' }, { password: 'Abcd1!', confirmPassword: 'other' }]) {
    await assert.rejects(change(input));
  }
  assert.equal(f.passwords.length, 0); assert.equal(f.updates.length, 0);
  assert.equal(f.user.profile.mustChangePassword, true);
  await assert.rejects(f.methods['hlc.changeInitialPassword'].call({ userId: null }, { password: 'Abcd1!', confirmPassword: 'Abcd1!' }));
});

test('initial password: successful replacement keeps the session and unlocks only the caller', async () => {
  const f = fixture({ required: true });
  await f.methods['hlc.changeInitialPassword'].call(f.context, { password: 'Abcd1!', confirmPassword: 'Abcd1!', userId: 'someone-else' });
  assert.equal(f.passwords[0].id, 'u'); assert.equal(f.passwords[0].options.logout, false);
  assert.equal(f.user.profile.mustChangePassword, false);
  await f.policy.assertAllowed('u');
  await assert.rejects(f.methods['hlc.changeInitialPassword'].call(f.context, { password: 'Efgh2!', confirmPassword: 'another-password' }));
});

test('initial password: failed replacement leaves the account locked', async () => {
  const f = fixture({ required: true, failPassword: true });
  await assert.rejects(f.methods['hlc.changeInitialPassword'].call(f.context, { password: 'Abcd1!', confirmPassword: 'Abcd1!' }));
  assert.equal(f.user.profile.mustChangePassword, true); assert.equal(f.updates.length, 0);
});

test('initial password: checks existing Argon2 accounts and does not store a password in the profile', async () => {
  const f = fixture(); f.user.services.password = { argon2: 'existing-argon-hash' };
  await f.hooks[0]({ allowed: true, user: f.user });
  assert.equal(f.updates[0].selector['services.password.argon2'], 'existing-argon-hash');
  assert.deepEqual(Object.keys(f.updates[0].modifier.$set), ['profile.mustChangePassword']);
});

test('initial password: repeated concurrent hash changes require a fresh login instead of bypassing the check', async () => {
  const user = { _id: 'u', services: { password: { bcrypt: 'hash' } }, profile: {} };
  let hook, checks = 0;
  const policy = createAccountPolicy({
    Meteor: { Error: class extends Error {}, methods() {}, users: { findOneAsync: async () => user, updateAsync: async () => 0 } },
    Accounts: { validateLoginAttempt: fn => { hook = fn; }, _checkPasswordAsync: async () => { checks++; return { userId: 'u' }; } },
  });
  policy.register(); await assert.rejects(hook({ allowed: true, user })); assert.equal(checks, 3);
});

test('initial password: the direct Admin access-control method also respects the mandatory change', async () => {
  const file = fs.readFileSync(path.join(__dirname, '../server/software-access.js'), 'utf8');
  const createSoftwareAccess = new Function(file.replace('export function', 'function') + ';return createSoftwareAccess;')();
  const methods = {}; let guarded = false;
  const service = createSoftwareAccess({
    Meteor: { users: { deny() {} }, publish() {}, methods: value => Object.assign(methods, value) },
    Accounts: { validateLoginAttempt() {} }, SoftwareAccessCollection: { deny() {} },
    assertUserReady: async userId => { assert.equal(userId, 'admin'); guarded = true; throw Error('Password change required'); },
  });
  service.register(); await assert.rejects(methods['hlc.setSoftwareAccess'].call({ userId: 'admin' }, {})); assert.equal(guarded, true);
});

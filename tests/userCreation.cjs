const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const { getLoginPasswordError } = new Function(fs.readFileSync(path.join(__dirname, '../imports/api/loginPassword.js'), 'utf8').replace(/^export /gm, '') + ';return {getLoginPasswordError};')();

function fixture(existingUsername, existingAccount = null) {
  const source = fs.readFileSync(path.join(__dirname, "../server/main.js"), "utf8");
  const start = source.indexOf('  async "hlc.syncUsers"');
  const end = source.indexOf('\n}));', start);
  assert.ok(start >= 0 && end > start, 'Metodo utenti non trovato nel blocco registrato');
  const created = [], writes = [];
  const env = {
    getLoginPasswordError, requireUser() {}, check() {},
    Meteor: {
      Error: class extends Error { constructor(code, reason) { super(reason); this.error = code; this.reason = reason; } },
      users: { findOneAsync: async (id) => id === "p" ? { _id: "p", profile: { role: "Presidente" } } : existingAccount && id === "client-id" ? existingAccount : null, updateAsync: async (...args) => writes.push(args), find: () => ({ fetchAsync: async () => [] }) },
    },
    Accounts: {
      setPasswordAsync: async () => {},
      findUserByUsername: async (username) => existingUsername?.toLowerCase() === username.toLowerCase() ? { _id: "hidden-account" } : null,
      createUserAsync: async (data) => { created.push(data); return "new-account"; },
    },
    formatUserName: (value) => value.trim(),
    getPagePermission: () => ({ edit: true }),
    isProtectedPresidentAccount: () => false,
    userView: account => ({ id: account._id, ...account.profile }),
    hasUserProfileChanges: () => true,
    buildUserProfileUpdate: (username, profile) => ({ $set: { username, ...profile } }),
  };
  const methods = new Function(...Object.keys(env), `return ({${source.slice(start, end)}});`)(...Object.values(env));
  return { created, writes, run: (username, password = "Abcd1!") => methods["hlc.syncUsers"].call({ userId: "p" }, [{ id: "client-id", username, password, role: "GVP", presidentId: "p", firstName: "Anna", email: "anna@example.it" }]) };
}

test("new GVP reports a globally occupied username without attempting account creation", async () => {
  const view = fixture("Test");
  await assert.rejects(view.run("test"), (error) => error.error === "username-exists" && /già in uso/.test(error.reason));
  assert.equal(view.created.length, 0);
});

test("available username creates a GVP with the supplied profile", async () => {
  const view = fixture("Another account");
  await view.run("New GVP");
  assert.equal(view.created.length, 1);
  assert.equal(view.created[0].profile.role, "GVP");
  assert.equal(view.created[0].profile.firstName, "Anna");
  assert.equal(view.created[0].profile.presidentId, "p");
});


test("existing users cannot be renamed through team synchronization", async () => {
  const view = fixture(null, { _id: "client-id", username: "Original Name", profile: { role: "GVP", presidentId: "p" } });
  await assert.rejects(view.run("New Name"), error => error.error === "username-locked");
  assert.equal(view.writes.length, 0); assert.equal(view.created.length, 0);
});

test('user management rejects invalid personal passwords before creating or modifying an account', async () => {
  for (const existing of [null, { _id: 'client-id', username: 'Original Name', profile: { role: 'GVP', presidentId: 'p' } }]) {
    for (const password of ['Abc1!', 'abcdef!', 'abcde1']) {
      const view = fixture(null, existing);
      await assert.rejects(view.run('Original Name', password), error => error.error === 'invalid-password');
      assert.equal(view.writes.length, 0); assert.equal(view.created.length, 0);
    }
  }
});

test('user management still allows 1234 as a temporary password with mandatory replacement on login', async () => {
  const view = fixture(null);
  await view.run('New User', '1234');
  assert.equal(view.created.length, 1);
});

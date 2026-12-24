const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const { getLoginPasswordError } = new Function(fs.readFileSync(path.join(__dirname, '../imports/api/loginPassword.js'), 'utf8').replace(/^export /gm, '') + ';return {getLoginPasswordError};')();

function fixture(existingUsername, existingAccount = null, actorProfile = { role: "Presidente" }) {
  const source = fs.readFileSync(path.join(__dirname, "../server/main.js"), "utf8");
  const start = source.indexOf('  async "hlc.syncUsers"');
  const end = source.indexOf('\n}));', start);
  assert.ok(start >= 0 && end > start, 'Metodo utenti non trovato nel blocco registrato');
  const created = [], writes = [];
  const env = {
    getLoginPasswordError, requireUser() {}, check() {},
    Meteor: {
      Error: class extends Error { constructor(code, reason) { super(reason); this.error = code; this.reason = reason; } },
      users: { findOneAsync: async (id) => id === "p" ? { _id: "p", profile: actorProfile } : existingAccount && id === "client-id" ? existingAccount : null, updateAsync: async (...args) => { writes.push(args); return 1; }, find: () => ({ fetchAsync: async () => [] }) },
    },
    Accounts: {
      setPasswordAsync: async () => {},
      findUserByUsername: async (username) => existingUsername?.toLowerCase() === username.toLowerCase() ? { _id: "hidden-account" } : null,
      createUserAsync: async (data) => { created.push(data); return "new-account"; },
    },
    formatUserName: (value) => value.trim(),
    getPagePermission: new Function(fs.readFileSync(path.join(__dirname, "../imports/constants/pagePermissions.js"), "utf8").replace(/^export /gm, "") + ";return getPagePermission;")(),
    isProtectedPresidentAccount: () => false,
    userView: account => ({ id: account._id, ...account.profile }),
    hasUserProfileChanges: () => true,
    buildUserProfileUpdate: (username, profile) => ({ $set: { username, ...profile } }),
  };
  const methods = new Function(...Object.keys(env), `return ({${source.slice(start, end)}});`)(...Object.values(env));
  return { created, writes, run: (username, password = "Abcd1!", fields = {}) => methods["hlc.syncUsers"].call({ userId: "p" }, [{ id: "client-id", username, password, role: "GVP", presidentId: "p", firstName: "Anna", email: "anna@example.it", ...fields }]) };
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

test('new ministry servant is administrative and has zero permissions even with forged initial grants', async () => {
  const view = fixture(null);
  await view.run('New servant', '1234', { role:'SM', pagePermissions:{patients:{view:true,edit:true},hospitals:{view:true,edit:true}}, isSecretary:true, hospitalId:'h', hospitalAssignments:[{hospitalId:'h'}], casId:'c', casIds:['c'] });
  assert.equal(view.created.length,1);
  const profile=view.created[0].profile;
  assert.equal(profile.role,'SM'); assert.deepEqual(profile.pagePermissions,{});
  assert.deepEqual(profile.hospitalAssignments,[]); assert.deepEqual(profile.casIds,[]);
  assert.equal(profile.casId,''); assert.equal(profile.isSecretary,false);
});
test('ministry servant creation requires a permitted organization and existing grants survive profile edits', async () => {
  const outside=fixture(null);
  await assert.rejects(outside.run('Outside','1234',{role:'SM',presidentId:'outside'}),error=>error.error==='not-authorized');
  assert.equal(outside.created.length,0);
  const existing={_id:'client-id',username:'Existing',profile:{role:'SM',presidentId:'p',pagePermissions:{hospitals:{view:true,edit:false}}}};
  const view=fixture(null,existing);
  await view.run('Existing','',{role:'SM'});
  assert.equal(view.writes.length,1);
  assert.equal(Object.hasOwn(view.writes[0][1].$set,'pagePermissions'),false);
});
test('servant managers need explicit team edit permissions and cannot manage themselves or other organizations', async () => {
  const denied=fixture(null,null,{role:'SM',presidentId:'p'});
  await assert.rejects(denied.run('Denied','1234',{role:'SM'}),error=>error.error==='not-authorized');
  const granted=fixture(null,null,{role:'SM',presidentId:'p',pagePermissions:{sm:{view:true,edit:true}}});
  await granted.run('Allowed','1234',{role:'SM'});
  assert.equal(granted.created.length,1);
  const outside=fixture(null,null,{role:'SM',presidentId:'p',pagePermissions:{sm:{view:true,edit:true}}});
  await assert.rejects(outside.run('Outside','1234',{role:'SM',presidentId:'elsewhere'}),error=>error.error==='not-authorized');
  assert.equal(outside.created.length,0);
});

test('delegated servant management cannot promote a CAS to secretary or alter protected delegation flags', async () => {
  const account={_id:'client-id',username:'Existing',profile:{role:'CAS',presidentId:'p',isSecretary:false,canInsertCas:false}};
  const view=fixture(null,account,{role:'SM',presidentId:'p',pagePermissions:{cas:{view:true,edit:true}}});
  await view.run('Existing','',{role:'CAS',isSecretary:true,canInsertCas:true});
  assert.equal(view.writes.length,1);
  assert.equal(view.writes[0][1].$set.isSecretary,false);
  assert.equal(view.writes[0][1].$set.canInsertCas,false);
});

test('user creation returns the real account ID for an explicitly confirmed follow-up action',async()=>{const view=fixture(null);const result=await view.run('New CAS','1234',{role:'CAS'});assert.deepEqual(result.createdUsers,[{temporaryId:'client-id',id:'new-account'}]);});


test('promoted President creates CAS accounts within the existing organization instead of their personal account ID',async()=>{const f=fixture(null,null,{role:'Presidente',presidentId:'organization'});await f.run('Nuovo CAS','1234',{role:'CAS',presidentId:'organization'});assert.equal(f.created[0].profile.presidentId,'organization');});

test('a stale Admin form cannot restore the former President role through generic user synchronization', async () => {
  const account = { _id: 'client-id', username: 'Former President', lastPresidentChangeId: 'previous-command', profile: { role: 'CAS', presidentId: 'original-organization' } };
  const view = fixture(null, account, { role: 'Admin' });
  await assert.rejects(view.run('Former President', '', { role: 'Presidente', presidentId: 'original-organization' }), error => error.error === 'president-handover-required');
  assert.equal(view.writes.length, 0); assert.equal(view.created.length, 0);
});

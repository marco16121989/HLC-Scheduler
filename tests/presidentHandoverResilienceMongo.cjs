const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createStandalonePresidentHandover } = require('../server/president-handover-standalone.js');
const Meteor = { Error: class extends Error { constructor(code, message) { super(message); this.error = code; } } };
async function connect() {
  const uri = process.env.HLC_HANDOVER_TEST_AUDIT_URI, directory = path.resolve(process.env.HLC_HANDOVER_TEST_AUDIT_DIR || '');
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:63020\/\?directConnection=true$/);
  assert.ok(directory.startsWith(path.resolve(os.tmpdir()) + path.sep + 'hlc-handover-audit-') && path.basename(directory) === '_mongo-standalone');
  const { MongoClient } = require(process.env.HLC_TEST_MONGODB_DRIVER);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 }); await client.connect();
  const options = await client.db('admin').command({ getCmdLineOpts: 1 });
  assert.equal(fs.realpathSync(options.parsed.storage.dbPath), fs.realpathSync(directory));
  assert.equal((await client.db('admin').command({ hello: 1 })).setName, undefined);
  return client;
}
function safeDatabase(client, name) {
  assert.match(name, /^hlc_handover_audit_[a-f0-9]{32}$/); return client.db(name);
}
async function seed(db) {
  await db.collection('users').insertMany([
    { _id: 'p', username: 'Presidente fittizio', profile: { role: 'Presidente', casMembership: 'CAS Test', gvpPatientSharedFields: ['firstName'] }, services: { password: { bcrypt: 'unchanged-p' }, resume: { loginTokens: ['old-p'] } } },
    { _id: 'c', username: 'Candidato fittizio', profile: { role: 'CAS', presidentId: 'p' }, services: { password: { bcrypt: 'unchanged-c' }, resume: { loginTokens: ['old-c'] } } },
    { _id: 'g', profile: { role: 'GVP', casId: 'c' } },
    { _id: 'foreign', profile: { role: 'Presidente', casMembership: 'Altro CAS' } },
  ]);
  for (const name of ['patients', 'patientBackupArchives', 'doctors', 'hospitals', 'annualReports']) {
    await db.collection(name).insertOne({ _id: 'synthetic-only', presidentId: 'p', value: 'materiale di test', revision: 3 });
  }
}
async function snapshots(db) {
  const result = {};
  for (const name of ['patients', 'patientBackupArchives', 'doctors', 'hospitals', 'annualReports']) result[name] = await db.collection(name).find().toArray();
  return result;
}
function service(db, hook = async () => {}) {
  let writes = 0;
  const wrapped = { collection(name) {
    assert.ok(['users', 'presidentChanges', 'presidentHandoverLocks', 'presidentHandoverPlans'].includes(name));
    const collection = db.collection(name);
    return new Proxy(collection, { get(target, key) {
      if (['updateOne', 'updateMany', 'insertOne', 'replaceOne'].includes(key)) return async (...args) => {
        const event = { number: ++writes, name, key, args };
        await hook({ ...event, when: 'before' }); const reply = await target[key](...args); await hook({ ...event, when: 'after' }); return reply;
      };
      return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
    } });
  } };
  return { api: createStandalonePresidentHandover({ Meteor, getMongo: () => ({ db: wrapped }) }), writes: () => writes };
}
async function verify(db, before) {
  const users = await db.collection('users').find().toArray(), old = users.find(user => user._id === 'p'), next = users.find(user => user._id === 'c');
  assert.equal(old.profile.role, 'CAS'); assert.equal(next.profile.role, 'Presidente'); assert.equal(next.profile.presidentId, 'p');
  assert.equal(next.profile.casMembership, 'CAS Test'); assert.deepEqual(next.profile.gvpPatientSharedFields, ['firstName']);
  assert.equal(old.services.password.bcrypt, 'unchanged-p'); assert.equal(next.services.password.bcrypt, 'unchanged-c');
  assert.ok(users.every(user => !user.presidentHandover));
  assert.equal(await db.collection('presidentChanges').countDocuments(), 1);
  assert.equal((await db.collection('presidentHandoverLocks').findOne({ _id: 'cas:p' })).state, 'complete');
  assert.deepEqual(await snapshots(db), before);
}
if (process.argv.includes('--crash-worker')) {
  (async () => {
    const client = await connect(), db = safeDatabase(client, process.env.HLC_HANDOVER_CRASH_DB);
    const command = process.env.HLC_HANDOVER_CRASH_COMMAND; assert.match(command, /^[a-f0-9-]{36}$/);
    const broken = service(db, async event => {
      if (event.when === 'after' && event.name === 'users' && event.args[1]?.$set?.['profile.role'] === 'Presidente') process.exit(73);
    });
    await broken.api.change.call({ userId: 'p' }, 'c', command); throw Error('Crash point not reached');
  })().catch(error => { console.error(error.message); process.exit(2); });
} else test('real standalone: every write interruption and an actual process death recover without altering clinical data or credentials', {
  skip: !process.env.HLC_HANDOVER_TEST_AUDIT_URI || !process.env.HLC_TEST_MONGODB_DRIVER,
}, async t => {
  const client = await connect(), databases = [];
  t.after(async () => { try { for (const name of databases) await safeDatabase(client, name).dropDatabase(); } finally { await client.close(); } });
  const scenario = async () => {
    const name = 'hlc_handover_audit_' + randomUUID().replaceAll('-', ''); databases.push(name);
    const db = safeDatabase(client, name); await seed(db); return { name, db, before: await snapshots(db) };
  };
  const baseline = await scenario(), successful = service(baseline.db);
  await successful.api.change.call({ userId: 'p' }, 'c', randomUUID()); await verify(baseline.db, baseline.before);
  const writeCount = successful.writes(); let cases = 0;
  for (const when of ['before', 'after']) for (let point = 1; point <= writeCount; point++) {
    const f = await scenario(), command = randomUUID(); let failed = false;
    const broken = service(f.db, async event => { if (event.when === when && event.number === point) { failed = true; throw Error('simulated-network-loss'); } });
    await broken.api.change.call({ userId: 'p' }, 'c', command).catch(() => {}); assert.equal(failed, true);
    const recovered = service(f.db); await recovered.api.recoverPending(); await recovered.api.change.call({ userId: 'p' }, 'c', command);
    await verify(f.db, f.before); cases++;
  }
  const f = await scenario(), command = randomUUID();
  const log = path.join(path.dirname(process.env.HLC_HANDOVER_TEST_AUDIT_DIR), '_crash-worker.log'), fd = fs.openSync(log, 'w');
  let child;
  try { child = spawnSync(process.execPath, [__filename, '--crash-worker'], { stdio: ['ignore', fd, fd], timeout: 15000,
    env: { ...process.env, HLC_HANDOVER_CRASH_DB: f.name, HLC_HANDOVER_CRASH_COMMAND: command } }); }
  finally { fs.closeSync(fd); }
  assert.equal(child.status, 73, child.error?.message || fs.readFileSync(log, 'utf8'));
  assert.equal(await f.db.collection('users').countDocuments({ presidentHandover: { $exists: true } }), 2);
  await service(f.db).api.recoverPending(); await verify(f.db, f.before);
  t.diagnostic('Verified ' + cases + ' native write interruption points plus an actual process death.');
});

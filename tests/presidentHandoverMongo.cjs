const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { createPresidentHandoverMethod } = require('../server/president-handover.js');
const { createStandalonePresidentHandover } = require('../server/president-handover-standalone.js');

test('isolated MongoDB replica set: real handover transactions commit, roll back and serialize competing Presidents', {
  skip: !process.env.HLC_HANDOVER_TEST_URI || !process.env.HLC_TEST_MONGODB_DRIVER,
}, async t => {
  const uri = process.env.HLC_HANDOVER_TEST_URI, directory = path.resolve(process.env.HLC_HANDOVER_TEST_DIR || '');
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:[4-6]\d{4}\/\?directConnection=true$/);
  assert.ok(directory.startsWith(path.resolve(os.tmpdir()) + path.sep + 'hlc-president-handover-') && path.basename(directory) === '_mongo-test');
  const { MongoClient } = require(process.env.HLC_TEST_MONGODB_DRIVER);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
  const databases = [];
  await client.connect();
  t.after(async () => {
    try { for (const name of databases) { assert.match(name, /^hlc_handover_test_[a-f0-9]{32}$/); await client.db(name).dropDatabase(); } }
    finally { await client.close(); }
  });
  const admin = client.db('admin'), options = await admin.command({ getCmdLineOpts: 1 });
  assert.equal(fs.realpathSync(options.parsed.storage.dbPath), fs.realpathSync(directory));
  assert.equal(options.parsed.replication.replSetName || options.parsed.replication.replSet, 'hlc_handover_test');
  try { await admin.command({ replSetGetConfig: 1 }); } catch (error) {
    if (error.code !== 94) throw error;
    const port = new URL(uri).port;
    await admin.command({ replSetInitiate: { _id: 'hlc_handover_test', members: [{ _id: 0, host: '127.0.0.1:' + port }] } });
  }
  let primary = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await admin.command({ hello: 1 })).isWritablePrimary) { primary = true; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(primary, 'Il replica set isolato non è pronto.');
  async function scenario(fail = false) {
    const name = 'hlc_handover_test_' + randomUUID().replaceAll('-', ''), db = client.db(name);
    databases.push(name);
    await db.collection('users').insertMany([
      { _id: 'p', username: 'Presidente', profile: { role: 'Presidente', casMembership: 'CAS Test', gvpPatientSharedFields: ['firstName'] }, services: { password: { bcrypt: 'hash-p' }, resume: { loginTokens: ['p-token'] } } },
      { _id: 'c', username: 'Candidato', profile: { role: 'CAS', presidentId: 'p' }, services: { password: { bcrypt: 'hash-c' }, resume: { loginTokens: ['c-token'] } } },
      { _id: 'other', profile: { role: 'CAS', presidentId: 'p' } },
      { _id: 'foreign', profile: { role: 'Presidente' } },
    ]);
    await db.collection('patients').insertOne({ _id: 'fittizio', presidentId: 'p', firstName: '***', lastName: '***' });
    await db.collection('patientBackupArchives').insertOne({ _id: 'p', ciphertext: Buffer.from('copertura-cifrata-fittizia'), revision: 3 });
    const before = JSON.stringify(await db.collection('users').find().sort({ _id: 1 }).toArray());
    const archive = JSON.stringify(await db.collection('patientBackupArchives').findOne({ _id: 'p' }));
    const opened = new Set();
    const wrapped = { collection(collectionName) {
      opened.add(collectionName); assert.ok(['users', 'presidentChanges'].includes(collectionName));
      const actual = db.collection(collectionName);
      return new Proxy(actual, { get(target, key) {
        if (fail && collectionName === 'users' && key === 'updateOne') return async (query, ...args) => { if (query._id === 'c') throw new Error('test-rollback'); return target.updateOne(query, ...args); };
        const value = target[key]; return typeof value === 'function' ? value.bind(target) : value;
      } });
    } };
    const method = createPresidentHandoverMethod({ Meteor: { Error: class extends Error { constructor(code, message) { super(message); this.error = code; } } }, check() {}, getMongo: () => ({ client, db: wrapped }) });
    return { db, before, archive, run: (target = 'c', command = randomUUID()) => method.call({ userId: 'p' }, target, command) };
  }
  const successful = await scenario(); await successful.run();
  assert.equal((await successful.db.collection('users').findOne({ _id: 'p' })).profile.role, 'CAS');
  const promoted = await successful.db.collection('users').findOne({ _id: 'c' });
  assert.equal(promoted.profile.role, 'Presidente'); assert.equal(promoted.profile.presidentId, 'p');
  assert.equal(promoted.services.password.bcrypt, 'hash-c'); assert.deepEqual(promoted.services.resume.loginTokens, []);
  assert.equal(JSON.stringify(await successful.db.collection('patientBackupArchives').findOne({ _id: 'p' })), successful.archive);
  const failed = await scenario(true); await assert.rejects(failed.run(), /test-rollback/);
  assert.equal(JSON.stringify(await failed.db.collection('users').find().sort({ _id: 1 }).toArray()), failed.before);
  assert.equal(await failed.db.collection('presidentChanges').countDocuments(), 0);
  const racing = await scenario(); const results = await Promise.allSettled([racing.run('c'), racing.run('other')]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(await racing.db.collection('users').countDocuments({ 'profile.role': 'Presidente', 'profile.presidentId': 'p' }), 1);
  assert.equal(await racing.db.collection('presidentChanges').countDocuments(), 1);
});

test('isolated standalone MongoDB: compatibility handover, interruption recovery and competing candidates preserve the archive', {
  skip: !process.env.HLC_HANDOVER_TEST_STANDALONE_URI || !process.env.HLC_TEST_MONGODB_DRIVER,
}, async t => {
  const uri = process.env.HLC_HANDOVER_TEST_STANDALONE_URI;
  const directory = path.resolve(process.env.HLC_HANDOVER_TEST_STANDALONE_DIR || '');
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:[4-6]\d{4}\/\?directConnection=true$/);
  assert.ok(directory.startsWith(path.resolve(os.tmpdir()) + path.sep + 'hlc-president-handover-') && path.basename(directory) === '_mongo-standalone');
  const { MongoClient } = require(process.env.HLC_TEST_MONGODB_DRIVER);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  let database;
  t.after(async () => { try { if (database) await database.dropDatabase(); } finally { await client.close(); } });
  const admin = client.db('admin'), options = await admin.command({ getCmdLineOpts: 1 });
  assert.equal(fs.realpathSync(options.parsed.storage.dbPath), fs.realpathSync(directory));
  assert.equal((await admin.command({ hello: 1 })).setName, undefined);
  const name = 'hlc_handover_test_' + randomUUID().replaceAll('-', '');
  assert.match(name, /^hlc_handover_test_[a-f0-9]{32}$/);
  database = client.db(name);
  await database.collection('users').insertMany([
    { _id: 'p', username: 'Presidente fittizio', profile: { role: 'Presidente', casMembership: 'CAS Test' }, services: { password: { bcrypt: 'hash-p' }, resume: { loginTokens: ['token-p'] } } },
    { _id: 'c', username: 'CAS fittizio', profile: { role: 'CAS', presidentId: 'p' }, services: { password: { bcrypt: 'hash-c' }, resume: { loginTokens: ['token-c'] } } },
  ]);
  await database.collection('patientBackupArchives').insertOne({ _id: 'p', ciphertext: 'materiale-fittizio', revision: 3 });
  const before = JSON.stringify(await database.collection('users').find().sort({ _id: 1 }).toArray());
  const archive = JSON.stringify(await database.collection('patientBackupArchives').findOne({ _id: 'p' }));
  const method = createPresidentHandoverMethod({
    Meteor: { Error: class extends Error { constructor(code, message) { super(message); this.error = code; } } },
    check() {}, getMongo: () => ({ client, db: database }),
  });
  await assert.rejects(method.call({ userId: 'p' }, 'c', randomUUID()), error =>
    error.error === 'president-change-unavailable' && /standalone/.test(error.message) && /replica set/.test(error.message));
  assert.equal(JSON.stringify(await database.collection('users').find().sort({ _id: 1 }).toArray()), before);
  assert.equal(JSON.stringify(await database.collection('patientBackupArchives').findOne({ _id: 'p' })), archive);
  assert.equal(await database.collection('presidentChanges').countDocuments(), 0);

  const Meteor = { Error: class extends Error { constructor(code, message) { super(message); this.error = code; } } };
  const getMongo = () => ({ client, db: database });
  const standaloneHandover = createStandalonePresidentHandover({ Meteor, getMongo });
  const compatible = createPresidentHandoverMethod({ Meteor, check() {}, getMongo, standaloneHandover });
  const command = randomUUID();
  await compatible.call({ userId: 'p' }, 'c', command);
  assert.equal((await database.collection('users').findOne({ _id: 'p' })).profile.role, 'CAS');
  const promoted = await database.collection('users').findOne({ _id: 'c' });
  assert.equal(promoted.profile.role, 'Presidente'); assert.equal(promoted.profile.presidentId, 'p');
  assert.equal(promoted.services.password.bcrypt, 'hash-c'); assert.equal(promoted.presidentHandover, undefined);
  assert.equal(await database.collection('users').countDocuments({ presidentHandover: { $exists: true } }), 0);
  assert.equal(await database.collection('presidentChanges').countDocuments(), 1);
  assert.equal(JSON.stringify(await database.collection('patientBackupArchives').findOne({ _id: 'p' })), archive);

  // Secondo passaggio interrotto dopo la prima modifica di ruolo, con un nuovo
  // servizio che riprende il piano dal DB anziché dalla memoria del processo.
  let interrupted = false;
  const faultDb = { collection(name) {
    const collection = database.collection(name);
    return new Proxy(collection, { get(target, key) {
      if (name === 'users' && key === 'updateOne') return async (query, update, ...args) => {
        const reply = await target.updateOne(query, update, ...args);
        if (!interrupted && update.$set?.['profile.role'] === 'Presidente') { interrupted = true; throw Error('simulated-process-crash'); }
        return reply;
      };
      return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
    } });
  } };
  const broken = createStandalonePresidentHandover({ Meteor, getMongo: () => ({ client, db: faultDb }) });
  await assert.rejects(broken.change.call({ userId: 'c' }, 'p', randomUUID()));
  assert.equal(interrupted, true);
  assert.equal(await database.collection('users').countDocuments({ presidentHandover: { $exists: true } }), 2);
  await createStandalonePresidentHandover({ Meteor, getMongo }).recoverPending();
  assert.equal((await database.collection('users').findOne({ _id: 'p' })).profile.role, 'Presidente');
  assert.equal((await database.collection('users').findOne({ _id: 'c' })).profile.role, 'CAS');
  assert.equal(await database.collection('users').countDocuments({ presidentHandover: { $exists: true } }), 0);
  assert.equal(await database.collection('presidentChanges').countDocuments(), 2);
  assert.equal(JSON.stringify(await database.collection('patientBackupArchives').findOne({ _id: 'p' })), archive);

  await database.collection('users').insertOne({ _id: 'n', profile: { role: 'CAS', presidentId: 'p' } });
  const competing = await Promise.allSettled([
    compatible.call({ userId: 'p' }, 'c', randomUUID()), compatible.call({ userId: 'p' }, 'n', randomUUID()),
  ]);
  assert.equal(competing.filter(reply => reply.status === 'fulfilled').length, 1);
  await standaloneHandover.recoverPending();
  assert.equal(await database.collection('users').countDocuments({ 'profile.role': 'Presidente', 'profile.presidentId': 'p' }), 1);
  assert.equal(await database.collection('users').countDocuments({ presidentHandover: { $exists: true } }), 0);
  assert.equal(await database.collection('presidentChanges').countDocuments(), 3);
  assert.equal(JSON.stringify(await database.collection('patientBackupArchives').findOne({ _id: 'p' })), archive);
});

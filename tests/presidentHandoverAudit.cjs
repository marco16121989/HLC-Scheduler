const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fixture } = require('./presidentHandoverStandalone.cjs');

test('handover stress: 80 deterministic schedules with duplicate requests, competing targets and recovery workers', async () => {
  for (let seed = 1; seed <= 80; seed++) {
    let value = seed;
    const random = () => { value = (Math.imul(value, 1664525) + 1013904223) >>> 0; return value; };
    const f = fixture(), command = randomUUID(), foreign = structuredClone(f.data.users.find(user => user._id === 'foreign'));
    f.hook(async () => { if (random() % 3) await new Promise(resolve => setImmediate(resolve)); });
    await Promise.allSettled([f.run('p', 'c', command), f.run('p', 'c', command), f.run('p', 'next'), f.service().recoverPending(), f.service().recoverPending()]);
    f.hook(async () => {}); await f.service().recoverPending();
    const president = f.data.users.filter(user => user.profile.role === 'Presidente');
    assert.equal(president.length, 1, 'seed ' + seed); assert.ok(['c', 'next'].includes(president[0]._id));
    assert.equal(president[0].profile.presidentId, 'p');
    assert.ok(f.data.users.every(user => !user.presidentHandover), 'seed ' + seed);
    assert.equal(f.data.presidentChanges.length, 1); assert.equal(f.data.presidentHandoverLocks[0].state, 'complete');
    assert.deepEqual(f.data.users.find(user => user._id === 'foreign'), foreign);
    assert.equal(f.data.users.find(user => user._id === 'p').services.password.bcrypt, 'hash-p');
    assert.equal(f.data.users.find(user => user._id === 'c').services.password.bcrypt, 'hash-c');
  }
});

test('a persistent outage during application keeps both accounts frozen until recovery actually succeeds', async () => {
  const f = fixture();
  f.hook(async event => { if (event.when === 'after' && event.name === 'users' && event.update?.$set?.['profile.role']) throw Error('database-offline'); });
  await assert.rejects(f.run());
  for (const id of ['p', 'c']) {
    await assert.rejects(f.service().recoverForUser(id));
    assert.ok(f.data.users.find(user => user._id === id).presidentHandover);
  }
  f.hook(async () => {}); await f.service().recoverPending();
  assert.ok(f.data.users.every(user => !user.presidentHandover));
  assert.equal(f.data.users.filter(user => user.profile.role === 'Presidente').length, 1);
});

test('pending recovery of one CAS does not prevent another CAS from completing its own handover', async () => {
  const f = fixture();
  f.data.users.push({ _id: 'q', profile: { role: 'Presidente', casMembership: 'Altro CAS' } }, { _id: 'qc', profile: { role: 'CAS', presidentId: 'q' } });
  f.hook(async event => { if (event.name === 'users' && event.update?.$set?.presidentHandover && event.when === 'after') throw Error('pause'); });
  await assert.rejects(f.run()); await assert.rejects(f.run('q', 'qc'));
  f.hook(async event => { if (event.selector._id === 'p' && event.when === 'before') throw Error('first-CAS-unavailable'); });
  await assert.rejects(f.service().recoverPending());
  assert.equal(f.data.users.find(user => user._id === 'qc').profile.role, 'Presidente');
  assert.equal(f.data.users.find(user => user._id === 'q').profile.role, 'CAS');
  assert.ok(!f.data.users.find(user => user._id === 'qc').presidentHandover);
  f.hook(async () => {}); await f.service().recoverPending();
  assert.equal(f.data.presidentChanges.length, 2);
});

test('repeated handovers retain the original organization after deletion of the first President account', async () => {
  const f = fixture(), commands = [];
  for (const [from, to] of [['p', 'c'], ['c', 'next'], ['next', 'c'], ['c', 'next']]) {
    const command = randomUUID(); commands.push([from, to, command]); await f.run(from, to, command);
  }
  f.data.users.splice(f.data.users.findIndex(user => user._id === 'p'), 1);
  await f.run('next', 'c');
  const before = structuredClone(f.data.users);
  for (const [from, to, command] of commands) await f.run(from, to, command);
  assert.deepEqual(f.data.users, before); assert.equal(f.data.presidentChanges.length, 5);
  assert.equal(f.data.users.find(user => user._id === 'c').profile.presidentId, 'p');
});

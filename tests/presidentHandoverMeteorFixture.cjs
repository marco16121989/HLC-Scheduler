/* Loaded only in a copied Meteor runtime by the isolated audit. */
Package['core-runtime'].queue('null', function () {
  const fs = Npm.require('fs'), path = Npm.require('path'), assert = Npm.require('assert').strict, crypto = Npm.require('crypto');
  const stage = path.resolve(process.env.HLC_HANDOVER_AUDIT_STAGE || '');
  const temporary = path.resolve(Npm.require('os').tmpdir());
  assert.ok(stage.startsWith(temporary + path.sep + 'hlc-handover-audit-'));
  assert.equal(path.resolve(process.cwd()), path.join(stage, '_meteor-runtime', 'programs', 'server'));
  assert.match(process.env.MONGO_URL || '', /^mongodb:\/\/127\.0\.0\.1:6302[01]\/hlc_handover_meteor_[a-f0-9]{32}\?directConnection=true$/);
  const Meteor = Package.meteor.Meteor, Accounts = Package['accounts-base'].Accounts;
  const { MongoInternals } = Package.mongo, DDP = Package['ddp-client'].DDP;
  global.main = Package.webapp.main;
  const { createAccountPolicy } = Npm.require(path.join(stage, 'server/account-policy.js'));
  const { createStandalonePresidentHandover } = Npm.require(path.join(stage, 'server/president-handover-standalone.js'));
  const { createPresidentHandoverMethod } = Npm.require(path.join(stage, 'server/president-handover.js'));
  const getMongo = () => MongoInternals.defaultRemoteCollectionDriver().mongo;
  const standaloneHandover = createStandalonePresidentHandover({ Meteor, getMongo });
  const policy = createAccountPolicy({ Meteor, Accounts, recoverPresidentHandover: standaloneHandover.recoverForUser });
  policy.register();
  Meteor.methods(policy.guardMethods({
    'hlc.changePresident': createPresidentHandoverMethod({ Meteor, check: Package.check.check, getMongo, standaloneHandover }),
    async 'audit.role'() {
      if (!this.userId) throw new Meteor.Error('not-authorized');
      return (await Meteor.users.findOneAsync(this.userId)).profile.role;
    },
    async 'audit.president'() {
      const user = this.userId && await Meteor.users.findOneAsync(this.userId);
      if (user?.profile?.role !== 'Presidente') throw new Meteor.Error('not-authorized');
      return 'allowed';
    },
  }));
  Meteor.publish('audit-profile', policy.guardPublication(function () {
    if (!this.userId) return this.ready();
    return Meteor.users.find({ _id: this.userId }, { fields: { profile: 1 } });
  }));
  const connections = [], report = { steps: [] };
  const timeout = (promise, ms = 10000) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('audit-timeout')), ms); })]).finally(() => clearTimeout(timer));
  };
  async function connect(username, password) {
    const connection = DDP.connect('http://127.0.0.1:4145', { retry: true }); connections.push(connection);
    await timeout(connection.callAsync('login', { user: { username }, password: { digest: crypto.createHash('sha256').update(password).digest('hex'), algorithm: 'sha-256' } }));
    return connection;
  }
  async function run() {
    const { db } = getMongo();
    const options = await db.admin().command({ getCmdLineOpts: 1 });
    const replica = process.env.HLC_HANDOVER_TEST_REPLICA === '1';
    report.topology = replica ? 'replica-set' : 'standalone';
    assert.equal(fs.realpathSync(options.parsed.storage.dbPath), fs.realpathSync(path.join(stage, replica ? '_mongo-replica' : '_mongo-standalone')));
    assert.equal((await db.admin().command({ hello: 1 })).setName, replica ? 'hlc_handover_audit' : undefined);
    const password = 'Audit-Only-42!';
    const p = await Accounts.createUserAsync({ username: 'audit-president', password, profile: { role: 'Presidente', casMembership: 'CAS fittizio' } });
    const c = await Accounts.createUserAsync({ username: 'audit-candidate', password, profile: { role: 'CAS', presidentId: p } });
    const other = await Accounts.createUserAsync({ username: 'audit-other', password, profile: { role: 'CAS', presidentId: 'foreign' } });
    const credentials = [p, c].map(async id => (await Meteor.users.findOneAsync(id)).services.password);
    const before = await Promise.all(credentials);
    const president = await connect('audit-president', password), candidate = await connect('audit-candidate', password);
    assert.equal(await president.callAsync('audit.president'), 'allowed');
    await assert.rejects(candidate.callAsync('audit.president'));
    await assert.rejects(president.callAsync('hlc.changePresident', other, crypto.randomUUID()));
    report.steps.push('real Meteor login and role/candidate authorization');
    await timeout(president.callAsync('hlc.changePresident', c, crypto.randomUUID()), 15000).catch(() => {});
    assert.equal((await Meteor.users.findOneAsync(p)).profile.role, 'CAS');
    assert.equal((await Meteor.users.findOneAsync(c)).profile.role, 'Presidente');
    report.steps.push('real DDP handover through the application server procedure');
    let staleAccepted = false;
    try { staleAccepted = await timeout(candidate.callAsync('audit.president'), 2500) === 'allowed'; } catch {}
    assert.equal(staleAccepted, false, 'A pre-handover session must not gain President access without a new login');
    report.steps.push('pre-handover session cannot use newly granted President rights');
    const freshOld = await connect('audit-president', password), freshNew = await connect('audit-candidate', password);
    assert.equal(await freshOld.callAsync('audit.role'), 'CAS');
    await assert.rejects(freshOld.callAsync('audit.president'));
    assert.equal(await freshNew.callAsync('audit.president'), 'allowed');
    await timeout(new Promise((resolve, reject) => {
      const handle = freshNew.subscribe('audit-profile', { onReady() { handle.stop(); resolve(); }, onError: reject });
    }));
    report.steps.push('fresh authenticated subscriptions load through the real Meteor publication guard');
    assert.equal((await Meteor.users.findOneAsync(c)).profile.presidentId, p);
    assert.deepEqual(await Promise.all([p, c].map(async id => (await Meteor.users.findOneAsync(id)).services.password)), before);
    report.steps.push('fresh login uses unchanged passwords and correct resulting roles');
    assert.equal(await db.collection('users').countDocuments({ presidentHandover: { $exists: true } }), 0);
    assert.equal(await db.collection('presidentChanges').countDocuments(), 1);
    const p2 = await Accounts.createUserAsync({ username: 'audit-second-president', password, profile: { role: 'Presidente', casMembership: 'Secondo CAS fittizio' } });
    const c2 = await Accounts.createUserAsync({ username: 'audit-first-login', password: '1234', profile: { role: 'CAS', presidentId: p2 } });
    const second = await connect('audit-second-president', password);
    await timeout(second.callAsync('hlc.changePresident', c2, crypto.randomUUID()), 15000).catch(() => {});
    const firstLogin = await connect('audit-first-login', '1234');
    await assert.rejects(firstLogin.callAsync('audit.role'), error => error.error === 'password-change-required');
    await firstLogin.callAsync('hlc.changeInitialPassword', { password: 'New-Audit-42!', confirmPassword: 'New-Audit-42!' });
    assert.equal(await firstLogin.callAsync('audit.role'), 'Presidente');
    assert.equal((await Meteor.users.findOneAsync(c2)).profile.presidentId, p2);
    report.steps.push('a successor who never logged in must change the temporary password before obtaining access');
  }
  Meteor.startup(() => {
    Meteor.defer(async () => {
      try { await run(); report.ok = true; }
      catch (error) { report.ok = false; report.error = error.message; report.stack = error.stack; }
      finally {
        connections.forEach(connection => connection.disconnect());
        fs.writeFileSync(path.join(stage, '_meteor-report.json'), JSON.stringify(report, null, 2));
        console.log('HLC_HANDOVER_METEOR_AUDIT ' + JSON.stringify(report));
        setTimeout(() => process.exit(report.ok ? 0 : 1), 100);
      }
    });
  });
  return {};
});

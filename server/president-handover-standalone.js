import { getCasOrganizationId, casPresidentSelector } from '../imports/api/casOrganization.js';

// Uno standalone non offre transazioni su più documenti. Il piano persistente
// mantiene bloccati entrambi gli account finché i due ruoli sono stati applicati.
// Ogni scrittura è condizionata al comando: un worker in ritardo non può
// riapplicare un vecchio cambio dopo un passaggio successivo.
export function createStandalonePresidentHandover({ Meteor, getMongo }) {
  const pendingStates = ['preparing', 'applying', 'committed', 'aborting'];
  const options = { writeConcern: { w: 'majority', j: true } };
  const unavailable = () => new Meteor.Error('president-change-pending', 'Il passaggio di presidenza è in corso di completamento. Attendi qualche secondo e accedi nuovamente.');
  const candidateChanged = () => new Meteor.Error('president-conflict', 'La situazione degli account è cambiata. Il passaggio è stato annullato: ricarica la pagina.');
  const result = record => ({ organizationId: record.organizationId, presidentId: record.toUserId });
  const collections = () => {
    const { db } = getMongo();
    return { users: db.collection('users'), changes: db.collection('presidentChanges'), locks: db.collection('presidentHandoverLocks'), plans: db.collection('presidentHandoverPlans') };
  };
  const owns = (record, actor, target) => record.fromUserId === actor && record.toUserId === target;
  async function audit(changes, plan) {
    const entry = { _id: plan.commandId, organizationId: plan.organizationId, fromUserId: plan.fromUserId, toUserId: plan.toUserId, createdAt: plan.createdAt, mode: 'standalone' };
    try { await changes.insertOne(entry, options); }
    catch (error) {
      if (error.code !== 11000) throw error;
      const previous = await changes.findOne({ _id: plan.commandId });
      if (!previous || !owns(previous, plan.fromUserId, plan.toUserId) || previous.organizationId !== plan.organizationId) throw candidateChanged();
    }
  }
  async function freeze(users, plan, id, role, previousCommand) {
    const selector = { _id: id, 'profile.role': role, 'profile.disabled': { $ne: true }, presidentHandover: { $exists: false },
      lastPresidentChangeId: previousCommand,
      ...(id === plan.fromUserId ? plan.fromScope : plan.toScope) };
    const updated = await users.updateOne(selector, { $set: { presidentHandover: plan.commandId, lastPresidentChangeId: plan.commandId, 'services.resume.loginTokens': [] } }, options);
    if (updated.matchedCount === 1) return;
    const account = await users.findOne({ _id: id }, { projection: { presidentHandover: 1 } });
    if (account?.presidentHandover !== plan.commandId) throw candidateChanged();
  }
  async function release(users, plan) {
    await users.updateMany({ _id: { $in: [plan.fromUserId, plan.toUserId] }, presidentHandover: plan.commandId }, { $unset: { presidentHandover: '' } }, options);
  }
  async function resume(initial) {
    const { users, changes, locks, plans } = collections();
    for (let attempt = 0; attempt < 12; attempt++) {
      const plan = await plans.findOne({ _id: initial._id });
      if (!plan) throw unavailable();
      const selector = { _id: plan._id, commandId: plan.commandId, state: plan.state };
      if (['complete', 'aborted'].includes(plan.state)) {
        await release(users, plan);
        await locks.updateOne({ _id: plan.lockId, commandId: plan.commandId }, { $set: { state: plan.state } }, options);
        if (plan.state === 'aborted') throw candidateChanged();
        return result(plan);
      }
      if (plan.state === 'waiting') {
        const owner = await locks.findOne({ _id: plan.lockId });
        if (owner?.commandId !== plan.commandId) throw unavailable();
        await plans.updateOne(selector, { $set: { state: 'preparing' } }, options);
        continue;
      }
      if (plan.state === 'preparing') {
        try {
          await freeze(users, plan, plan.fromUserId, 'Presidente', plan.previousFromCommand);
          await freeze(users, plan, plan.toUserId, 'CAS', plan.previousToCommand);
          // Entrambi gli account sono ora esclusi dai metodi, dalle publication
          // e dai login. Da questo punto si completa sempre lo stesso piano.
          await plans.updateOne(selector, { $set: { state: 'applying' } }, options);
        } catch (error) {
          if (error.error !== 'president-conflict') throw error;
          await plans.updateOne(selector, { $set: { state: 'aborting' } }, options);
        }
        continue;
      }
      if (plan.state === 'aborting') {
        await release(users, plan);
        await plans.updateOne(selector, { $set: { state: 'aborted' } }, options);
        continue;
      }
      if (plan.state === 'applying') {
        if (plan.legacyMembers.length) await users.updateMany({ $and: [
          { $or: plan.legacyMembers }, { $or: [{ 'profile.presidentId': { $exists: false } }, { 'profile.presidentId': '' }] },
        ] }, { $set: { 'profile.presidentId': plan.organizationId } }, options);
        // Il nuovo account resta bloccato; creare prima il ruolo evita un
        // intervallo senza presidente per i servizi condivisi del CAS.
        await users.updateOne({ _id: plan.toUserId, presidentHandover: plan.commandId }, plan.newModifier, options);
        await users.updateOne({ _id: plan.fromUserId, presidentHandover: plan.commandId }, plan.oldModifier, options);
        const current = await plans.findOne({ _id: plan._id });
        if (current.commandId !== plan.commandId || current.state !== 'applying') continue;
        const old = await users.findOne({ _id: plan.fromUserId }), next = await users.findOne({ _id: plan.toUserId });
        if (old?.presidentHandover !== plan.commandId || next?.presidentHandover !== plan.commandId ||
          old.profile?.role !== 'CAS' || next.profile?.role !== 'Presidente' || getCasOrganizationId(next) !== plan.organizationId) throw unavailable();
        await audit(changes, plan);
        await plans.updateOne(selector, { $set: { state: 'committed' } }, options);
        continue;
      }
      if (plan.state === 'committed') {
        await release(users, plan);
        await plans.updateOne(selector, { $set: { state: 'complete', completedAt: new Date() } }, options);
        continue;
      }
      throw unavailable();
    }
    throw unavailable();
  }
  async function change(targetUserId, commandId) {
    const { users, changes, locks, plans } = collections();
    const previous = await changes.findOne({ _id: commandId });
    if (previous) {
      if (!owns(previous, this.userId, targetUserId)) throw candidateChanged();
      const plan = await plans.findOne({ _id: commandId });
      if (plan) await resume(plan);
      return result(previous);
    }
    const actor = await users.findOne({ _id: this.userId });
    const organizationId = getCasOrganizationId(actor);
    if (!organizationId) throw new Meteor.Error('not-authorized', 'Presidente non disponibile.');
    const lockId = 'cas:' + organizationId, existing = await locks.findOne({ _id: lockId });
    const sameCommand = await plans.findOne({ _id: commandId });
    if (sameCommand && !owns(sameCommand, this.userId, targetUserId)) throw candidateChanged();
    if (sameCommand && existing?.commandId === commandId) return resume(sameCommand);
    if (existing && pendingStates.includes(existing.state)) {
      if (!owns(existing, this.userId, targetUserId)) throw unavailable();
      const pending = await plans.findOne({ _id: existing.commandId });
      if (!pending) throw unavailable();
      return resume(pending);
    }
    if (actor?.profile?.role !== 'Presidente' || actor.profile.disabled || actor.presidentHandover) throw new Meteor.Error('not-authorized', 'Solo il presidente può effettuare il cambio.');
    const target = await users.findOne({ _id: targetUserId });
    if (!target || target._id === actor._id || target.profile?.role !== 'CAS' || target.profile.disabled || target.presidentHandover || getCasOrganizationId(target) !== organizationId) {
      throw new Meteor.Error('invalid-president-candidate', 'Seleziona un membro CAS attivo della tua squadra.');
    }
    if (await users.countDocuments(casPresidentSelector(organizationId)) !== 1) throw candidateChanged();
    const directory = await users.find({}, { projection: { 'profile.role': 1, 'profile.presidentId': 1, 'profile.associationId': 1, 'profile.casIds': 1, 'profile.casId': 1 } }).toArray();
    const legacyMembers = directory.filter(user => !user.profile?.presidentId && ['Presidente', 'CAS', 'GVP', 'SM'].includes(user.profile?.role) && getCasOrganizationId(user, directory) === organizationId).map(user => ({ _id: user._id,
      ...Object.fromEntries(['role', 'associationId', 'casId', 'casIds'].map(field => ['profile.' + field, user.profile[field] ?? { $exists: false }])) }));
    const shared = { 'profile.presidentId': organizationId, 'profile.associationId': organizationId, 'profile.isSecretary': false,
      'profile.canInsertCas': false, 'profile.canInsertGvp': false, 'profile.pagePermissions': {} };
    const newFields = { ...shared, 'profile.role': 'Presidente', 'profile.casMembership': actor.profile.casMembership || '' };
    const snapshot = (account, fields) => Object.fromEntries(fields.map(field => ['profile.' + field, Object.hasOwn(account.profile, field) ? account.profile[field] : { $exists: false }]));
    const plan = { _id: commandId, lockId, commandId, organizationId, fromUserId: actor._id, toUserId: target._id,
      kind: 'standalone-president-handover', state: 'waiting', createdAt: new Date(), legacyMembers,
      fromScope: snapshot(actor, ['presidentId', 'associationId', 'casMembership', 'gvpPatientSharedFields']),
      toScope: snapshot(target, ['presidentId', 'associationId']),
      previousFromCommand: Object.hasOwn(actor, 'lastPresidentChangeId') ? actor.lastPresidentChangeId : { $exists: false },
      previousToCommand: Object.hasOwn(target, 'lastPresidentChangeId') ? target.lastPresidentChangeId : { $exists: false },
      oldModifier: { $set: { ...shared, 'profile.role': 'CAS' }, $unset: { 'profile.casMembership': '', 'profile.gvpPatientSharedFields': '' } },
      newModifier: { $set: newFields },
    };
    if (Object.hasOwn(actor.profile, 'gvpPatientSharedFields')) newFields['profile.gvpPatientSharedFields'] = actor.profile.gvpPatientSharedFields;
    else plan.newModifier.$unset = { 'profile.gvpPatientSharedFields': '' };
    try { await plans.insertOne(plan, options); }
    catch (error) {
      if (error.code !== 11000) throw error;
      const duplicate = await plans.findOne({ _id: commandId });
      if (!duplicate || !owns(duplicate, this.userId, targetUserId)) throw candidateChanged();
    }
    const lock = { _id: lockId, commandId, fromUserId: actor._id, toUserId: target._id, state: 'preparing' };
    try {
      if (existing) {
        const changed = await locks.replaceOne({ _id: lockId, commandId: existing.commandId, state: { $in: ['complete', 'aborted'] } }, lock, options);
        if (changed.matchedCount !== 1) throw unavailable();
      } else await locks.insertOne(lock, options);
    } catch (error) {
      if (error.code !== 11000) throw error;
      const competing = await locks.findOne({ _id: lockId });
      if (!competing || !owns(competing, this.userId, targetUserId) || competing.commandId !== commandId) throw unavailable();
    }
    try { return await resume(plan); }
    catch (error) { if (error.error) throw error; throw unavailable(); }
  }
  async function recoverForUser(userId) {
    const { users, plans } = collections();
    const user = await users.findOne({ _id: userId }, { projection: { presidentHandover: 1 } });
    if (!user?.presidentHandover) return;
    const plan = await plans.findOne({ _id: user.presidentHandover, kind: 'standalone-president-handover' });
    if (!plan) throw unavailable();
    try { await resume(plan); }
    catch (error) {
      if (error.error !== 'president-conflict' || (await users.findOne({ _id: userId }))?.presidentHandover) throw unavailable();
    }
  }
  async function recoverPending() {
    const { locks, plans } = collections();
    const pending = await locks.find({ state: { $in: pendingStates } }).toArray();
    let failed = false;
    for (const lock of pending) {
      const plan = await plans.findOne({ _id: lock.commandId, kind: 'standalone-president-handover' });
      if (!plan) { failed = true; continue; }
      try { await resume(plan); }
      catch (error) { if (error.error !== 'president-conflict') failed = true; }
    }
    if (failed) throw unavailable();
  }
  return { change, recoverForUser, recoverPending };
}

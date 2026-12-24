import { getCasOrganizationId, casPresidentSelector } from '../imports/api/casOrganization.js';

export function createPresidentHandoverMethod({ Meteor, check, getMongo, isImpersonating = () => false, standaloneHandover }) {
  return async function changePresident(targetUserId, commandId) {
    if (!this.userId || isImpersonating(this.connection?.id)) throw new Meteor.Error('not-authorized', 'Il cambio è riservato al presidente collegato con il proprio account.');
    check(targetUserId, String); check(commandId, String);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(commandId)) throw new Meteor.Error('invalid-command', 'Richiesta di cambio non valida.');
    const { client, db } = getMongo();
    const users = db.collection('users'), changes = db.collection('presidentChanges');
    const session = client.startSession();
    let result;
    try {
      await session.withTransaction(async () => {
        const previous = await changes.findOne({ _id: commandId }, { session });
        if (previous) {
          if (previous.fromUserId !== this.userId || previous.toUserId !== targetUserId) throw new Meteor.Error('not-authorized', 'Richiesta non disponibile.');
          result = { organizationId: previous.organizationId, presidentId: previous.toUserId };
          return;
        }
        const actor = await users.findOne({ _id: this.userId }, { session });
        if (actor?.profile?.role !== 'Presidente' || actor.profile.disabled) throw new Meteor.Error('not-authorized', 'Solo il presidente può effettuare il cambio.');
        const organizationId = getCasOrganizationId(actor);
        const target = await users.findOne({ _id: targetUserId }, { session });
        if (!target || target._id === actor._id || target.profile?.role !== 'CAS' || target.profile.disabled || getCasOrganizationId(target) !== organizationId) {
          throw new Meteor.Error('invalid-president-candidate', 'Seleziona un membro CAS attivo della tua squadra.');
        }
        if (await users.countDocuments(casPresidentSelector(organizationId), { session }) !== 1) throw new Meteor.Error('president-conflict', 'La presidenza del CAS è cambiata. Ricarica la pagina.');
        const directory = await users.find({}, { session, projection: {
          'profile.role': 1, 'profile.presidentId': 1, 'profile.associationId': 1, 'profile.casIds': 1, 'profile.casId': 1,
        } }).toArray();
        const memberIds = directory.filter(user => ['Presidente', 'CAS', 'GVP', 'SM'].includes(user.profile?.role) && getCasOrganizationId(user, directory) === organizationId).map(user => user._id);
        // Normalizza anche i collegamenti GVP precedenti; nessun record clinico o backup viene riscritto.
        await users.updateMany({ _id: { $in: memberIds } }, { $set: { 'profile.presidentId': organizationId } }, { session });
        const shared = { 'profile.presidentId': organizationId, 'profile.associationId': organizationId,
          'profile.isSecretary': false, 'profile.canInsertCas': false, 'profile.canInsertGvp': false,
          'profile.pagePermissions': {}, 'services.resume.loginTokens': [],
          lastPresidentChangeId: commandId,
        };
        const oldResult = await users.updateOne({ _id: actor._id, 'profile.role': 'Presidente' }, {
          $set: { ...shared, 'profile.role': 'CAS' },
          $unset: { 'profile.casMembership': '', 'profile.gvpPatientSharedFields': '' },
        }, { session });
        const nextFields = { ...shared, 'profile.role': 'Presidente', 'profile.casMembership': actor.profile.casMembership || '' };
        const modifier = { $set: nextFields };
        if (Object.hasOwn(actor.profile, 'gvpPatientSharedFields')) nextFields['profile.gvpPatientSharedFields'] = actor.profile.gvpPatientSharedFields;
        else modifier.$unset = { 'profile.gvpPatientSharedFields': '' };
        const newResult = await users.updateOne({ _id: target._id, 'profile.role': 'CAS', 'profile.disabled': { $ne: true } }, modifier, { session });
        if (oldResult.matchedCount !== 1 || newResult.matchedCount !== 1) throw new Meteor.Error('president-conflict', 'La presidenza del CAS è cambiata. Ricarica la pagina.');
        await changes.insertOne({ _id: commandId, organizationId, fromUserId: actor._id, toUserId: target._id, createdAt: new Date() }, { session });
        result = { organizationId, presidentId: target._id };
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary' });
      return result;
    } catch (error) {
      if (error.code === 20 || error.codeName === 'IllegalOperation') {
        const standalone = /Transaction numbers are only allowed on a replica set member or mongos/i.test(error.message || '');
        if (standalone && standaloneHandover) return standaloneHandover.change.call(this, targetUserId, commandId);
        throw new Meteor.Error('president-change-unavailable', standalone
          ? 'Il database collegato è in modalità standalone e non supporta il cambio di presidente protetto da transazione. L’amministratore del server deve configurare un replica set. Nessun account è stato modificato.'
          : 'Il database ha rifiutato la transazione. Il cambio non è stato applicato; contatta l’assistenza per verificare la configurazione.');
      }
      throw error;
    } finally { await session.endSession(); }
  };
}

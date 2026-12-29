import { LOGIN_MESSAGE_ROLES, LOGIN_MESSAGE_TYPES, isLoginMessageRecipient, isLoginMessageActive, loginMessageSelector, loginMessageRole, prepareLoginMessageFeedback } from '../imports/api/loginMessages.js';
import { getCasOrganizationId } from '../imports/api/casOrganization.js';

export function createLoginMessages({ Meteor, LoginMessagesCollection: messages, LoginMessageReadsCollection: reads }) {
  const fail = (code, text) => { throw new Meteor.Error(code, text); };
  const directoryFields = { username: 1, 'profile.role': 1, 'profile.firstName': 1, 'profile.lastName': 1, 'profile.disabled': 1, 'profile.isSecretary': 1, 'profile.presidentId': 1, 'profile.associationId': 1, 'profile.casId': 1, 'profile.casIds': 1, 'profile.casMembership': 1 };
  const directory = () => Meteor.users.find({}, { fields: directoryFields }).fetchAsync();
  const recipientDirectory = user => {
    if (user.profile?.role !== 'GVP' || user.profile.presidentId) return [];
    const linkedIds = [...(Array.isArray(user.profile.casIds) ? user.profile.casIds : []), user.profile.casId, user.profile.associationId].filter(Boolean);
    return linkedIds.length ? Meteor.users.find({ _id: { $in: linkedIds } }, { fields: directoryFields }).fetchAsync() : [];
  };
  const actor = async context => {
    const user = context.userId && await Meteor.users.findOneAsync(context.userId, { fields: directoryFields });
    if (!user || user.profile?.disabled) fail('not-authorized', 'Accedi per continuare.');
    return user;
  };
  const admin = async context => { const user = await actor(context); if (user.profile?.role !== 'Admin') fail('not-authorized', 'Operazione riservata agli amministratori.'); return user; };
  const ids = value => Array.isArray(value) && value.length <= 500 && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 150);
  const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const assertId = id => { if (typeof id !== 'string' || !id || id.length > 150) fail('invalid-message', 'Messaggio non valido.'); };
  const deny = { insert: () => true, update: () => true, remove: () => true };
  messages.deny(deny); reads.deny(deny);
  const methods = {
    async 'hlc.createLoginMessage'(data) {
      const owner = await admin(this);
      if (!data || typeof data !== 'object' || Array.isArray(data)) fail('invalid-message', 'Inserisci un messaggio valido.');
      const { text, title = '', type = 'info', startDate, endDate, audienceMode = 'groups', roles = ['Presidente', 'Segretario', 'CAS', 'GVP'], organizationIds = [], userIds = [], frequency = 'every-login', requireAcknowledgement = false } = data;
      if (typeof text !== 'string' || !text.trim() || text.trim().length > 4000 || typeof title !== 'string' || title.trim().length > 120 || !LOGIN_MESSAGE_TYPES.some(([id]) => id === type)) fail('invalid-message', 'Inserisci titolo e messaggio validi (massimo 120 e 4000 caratteri).');
      if (!validDay(startDate) || !validDay(endDate) || startDate > endDate) fail('invalid-period', 'Il periodo selezionato non è valido.');
      if (!['groups', 'users'].includes(audienceMode) || !ids(roles) || roles.some(role => !LOGIN_MESSAGE_ROLES.some(([id]) => id === role)) || !ids(organizationIds) || !ids(userIds) || !['once', 'every-login'].includes(frequency) || typeof requireAcknowledgement !== 'boolean') fail('invalid-audience', 'Controlla destinatari e modalità di visualizzazione.');
      if (audienceMode === 'groups' && !roles.length || audienceMode === 'users' && !userIds.length) fail('invalid-audience', 'Seleziona almeno un destinatario.');
      let feedback;
      try { feedback = prepareLoginMessageFeedback(data.feedback); }
      catch (error) { fail('invalid-feedback', error.message); }
      const users = await directory();
      const knownOrganizations = new Set(users.filter(user => user.profile?.role === 'Presidente' && !user.profile.disabled).map(user => getCasOrganizationId(user)));
      if (audienceMode === 'groups' && organizationIds.some(id => !knownOrganizations.has(id)) || audienceMode === 'users' && userIds.some(id => !users.some(user => user._id === id && !user.profile?.disabled && LOGIN_MESSAGE_ROLES.some(([role]) => role === loginMessageRole(user))))) fail('invalid-audience', 'Alcuni destinatari non sono più disponibili. Aggiorna la selezione.');
      const message = { text: text.trim(), title: title.trim(), type, startDate, endDate, audienceMode, roles: audienceMode === 'groups' ? [...new Set(roles)] : [], organizationIds: audienceMode === 'groups' ? [...new Set(organizationIds)] : [], userIds: audienceMode === 'users' ? [...new Set(userIds)] : [], frequency, requireAcknowledgement, feedback };
      if (!users.some(user => isLoginMessageRecipient(message, user, users))) fail('empty-audience', 'Nessun utente attivo corrisponde ai destinatari selezionati.');
      return messages.insertAsync({ ...message, createdAt: new Date(), createdBy: owner._id, createdByName: owner.username || 'Admin' });
    },
    async 'hlc.deleteLoginMessage'(id) {
      await admin(this); assertId(id);
      await messages.removeAsync(id); await reads.removeAsync({ messageId: id }); return true;
    },
    async 'hlc.readLoginMessage'(id, acknowledge = false, feedbackOptionId = null) {
      const user = await actor(this); assertId(id);
      if (typeof acknowledge !== 'boolean') fail('invalid-message', 'Conferma non valida.');
      const message = await messages.findOneAsync(id);
      if (!message || !isLoginMessageActive(message) || !isLoginMessageRecipient(message, user, await recipientDirectory(user))) fail('not-authorized', 'Il messaggio non è più disponibile per il tuo account.');
      if (message.requireAcknowledgement && !acknowledge) fail('acknowledgement-required', 'Conferma la lettura premendo «Ho letto».');
      if (feedbackOptionId !== null && (typeof feedbackOptionId !== 'string' || !message.feedback?.options?.some(option => option.id === feedbackOptionId))) fail('invalid-feedback', 'Seleziona una delle opzioni disponibili.');
      const now = new Date(), recordId = JSON.stringify([id, user._id]);
      const feedbackUpdate = feedbackOptionId === null ? {} : { feedbackOptionId, feedbackAt: now };
      try { await reads.upsertAsync({ _id: recordId }, { $setOnInsert: { messageId: id, userId: user._id, seenAt: now }, ...(feedbackOptionId !== null ? { $set: feedbackUpdate } : {}) }); }
      catch (error) { if (error.code !== 11000) throw error; if (feedbackOptionId !== null) await reads.updateAsync({ _id: recordId }, { $set: feedbackUpdate }); }
      if (acknowledge) await reads.updateAsync({ _id: recordId, acknowledgedAt: { $exists: false } }, { $set: { acknowledgedAt: now } });
      return true;
    },
    async 'hlc.getLoginMessageReads'(id) {
      await admin(this); assertId(id); const message = await messages.findOneAsync(id);
      if (!message) fail('not-found', 'Messaggio non disponibile.');
      const users = await directory(), records = await reads.find({ messageId: id }).fetchAsync(), byId = new Map(records.map(record => [record.userId, record]));
      // Include anche letture storiche se il ruolo o il CAS del lettore è cambiato.
      const result = users.filter(user => isLoginMessageRecipient(message, user, users) || byId.has(user._id)).map(user => {
        const read = byId.get(user._id);
        return { userId: user._id, name: [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.username || 'Utente', role: loginMessageRole(user), seenAt: read?.seenAt || null, acknowledgedAt: read?.acknowledgedAt || null, feedbackOptionId: read?.feedbackOptionId || null, feedbackAt: read?.feedbackAt || null, currentRecipient: isLoginMessageRecipient(message, user, users) };
      });
      for (const record of records) if (!users.some(user => user._id === record.userId)) result.push({ userId: record.userId, name: 'Account non più disponibile', role: '', seenAt: record.seenAt, acknowledgedAt: record.acknowledgedAt || null, feedbackOptionId: record.feedbackOptionId || null, feedbackAt: record.feedbackAt || null, currentRecipient: false });
      return result.sort((a, b) => a.name.localeCompare(b.name, 'it-IT'));
    },
  };
  async function publish(audienceKey) {
    if (!this.userId) return this.ready();
    if (audienceKey !== undefined && (typeof audienceKey !== 'string' || audienceKey.length > 20000)) fail('invalid-audience', 'Richiesta non valida.');
    const user = await actor(this);
    if (user.profile?.role === 'Admin') return messages.find({}, { sort: { startDate: -1, createdAt: -1 } });
    const users = await recipientDirectory(user);
    // Interrompe subito la pubblicazione se l'identità di appartenenza cambia.
    let observer, stopped = false;
    this.onStop(() => { stopped = true; void observer?.stop(); });
    const fingerprint = value => JSON.stringify([value?.role, value?.isSecretary, value?.disabled, value?.presidentId, value?.associationId, value?.casId, value?.casIds]);
    const before = fingerprint(user.profile);
    const relevantIds = [user._id, ...users.map(member => member._id)];
    observer = await Meteor.users.find({ _id: { $in: relevantIds } }, { fields: { profile: 1 } }).observeChangesAsync({ changed: (id, fields) => { if (id !== user._id || fingerprint(fields.profile) !== before) this.stop(); }, removed: () => this.stop() });
    if (stopped) { await observer.stop(); return; }
    return [messages.find(loginMessageSelector(user, users), { fields: { text: 1, title: 1, type: 1, startDate: 1, endDate: 1, frequency: 1, requireAcknowledgement: 1, feedback: 1, createdAt: 1 }, sort: { startDate: 1, createdAt: 1 } }), reads.find({ userId: user._id }, { fields: { messageId: 1, seenAt: 1, acknowledgedAt: 1, feedbackOptionId: 1, feedbackAt: 1 } })];
  }
  return { methods, publish };
}

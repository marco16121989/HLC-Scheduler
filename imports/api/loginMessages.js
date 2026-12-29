import { getCasOrganizationId } from './casOrganization.js';

export const LOGIN_MESSAGE_ROLES = [['Presidente', 'Presidenti'], ['Segretario', 'Segretari'], ['CAS', 'CAS (esclusi segretari)'], ['GVP', 'GVP'], ['SM', 'Servitori di ministero']];
export const LOGIN_MESSAGE_TYPES = [['info', 'Informazione'], ['news', 'Novità'], ['important', 'Avviso importante']];
export const legacyLoginMessageRoles = ['Presidente', 'Segretario', 'CAS', 'GVP'];
export const loginMessageDay = (date = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(date);
export const loginMessageRole = user => {
  const profile = user?.profile || user || {};
  return profile.role === 'CAS' && profile.isSecretary ? 'Segretario' : profile.role;
};
export function isLoginMessageRecipient(message, user, users = []) {
  const profile = user?.profile || user || {}, id = user?._id || user?.id;
  if (!id || profile.disabled || !LOGIN_MESSAGE_ROLES.some(([role]) => role === loginMessageRole(user))) return false;
  if (message.audienceMode === 'users') return Array.isArray(message.userIds) && message.userIds.includes(id);
  const roles = message.roles === undefined ? legacyLoginMessageRoles : message.roles;
  if (!Array.isArray(roles) || !roles.includes(loginMessageRole(user))) return false;
  return !message.organizationIds?.length || message.organizationIds.includes(getCasOrganizationId(user, users));
}
export const isLoginMessageActive = (message, day = loginMessageDay()) => message.startDate <= day && message.endDate >= day;
export const shouldShowLoginMessage = (message, read) => message.frequency !== 'once' || !(message.requireAcknowledgement ? read?.acknowledgedAt : read?.seenAt);

export function prepareLoginMessageFeedback(feedback) {
  if (feedback === null || feedback === undefined) return null;
  if (typeof feedback !== 'object' || Array.isArray(feedback) || typeof feedback.question !== 'string' || !feedback.question.trim() || feedback.question.trim().length > 250) throw new Error('Inserisci una domanda per il feedback (massimo 250 caratteri).');
  if (!Array.isArray(feedback.options) || feedback.options.length < 2 || feedback.options.length > 8 || feedback.options.some(option => typeof option !== 'string' || !option.trim() || option.trim().length > 150)) throw new Error('Inserisci da 2 a 8 opzioni, tutte compilate (massimo 150 caratteri ciascuna).');
  const labels = feedback.options.map(option => option.trim());
  if (new Set(labels.map(label => label.toLocaleLowerCase('it-IT'))).size !== labels.length) throw new Error('Le opzioni di risposta devono essere diverse tra loro.');
  return { question: feedback.question.trim(), options: labels.map((label, index) => ({ id: `choice-${index + 1}`, label })) };
}

// Il selettore limita i dati prima della pubblicazione, senza inviare i destinatari al browser.
export function loginMessageSelector(user, users = [], day = loginMessageDay()) {
  const profile = user?.profile || user || {}, id = user?._id || user?.id, role = loginMessageRole(user);
  if (!id || profile.disabled || !LOGIN_MESSAGE_ROLES.some(([value]) => value === role)) return { _id: null };
  const organizationId = getCasOrganizationId(user, users);
  return { startDate: { $lte: day }, endDate: { $gte: day }, $or: [
    { audienceMode: 'users', userIds: id },
    { audienceMode: { $ne: 'users' }, $and: [
      { $or: [{ roles: role }, ...(legacyLoginMessageRoles.includes(role) ? [{ roles: { $exists: false } }] : [])] },
      { $or: [{ organizationIds: { $exists: false } }, { organizationIds: { $size: 0 } }, ...(organizationId ? [{ organizationIds: organizationId }] : [])] },
    ] },
  ] };
}

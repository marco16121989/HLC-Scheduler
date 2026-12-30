import { getPagePermission } from '../constants/pagePermissions.js';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,150}$/.test(value);
export function normalizeNotificationTarget(target) {
  if (!target || !['home', 'notifications', 'patients', 'events'].includes(target.view)) return null;
  if (target.view === 'patients') return validId(target.patientId) && ['details', 'notes', 'cas-notes'].includes(target.section || 'details') ? { view: 'patients', patientId: target.patientId, section: target.section || 'details' } : null;
  if (target.view === 'events') return validId(target.eventId) ? { view: 'events', eventId: target.eventId } : null;
  return { view: target.view };
}
export function notificationTarget(notification = {}) {
  if (notification.eventId && validId(notification.eventId)) return { view: 'events', eventId: notification.eventId };
  if (!['patient-deleted', 'patient-unassignment'].includes(notification.type) && validId(notification.patientId)) return { view: 'patients', patientId: notification.patientId, section: notification.type === 'patient-note' ? 'notes' : notification.type === 'patient-cas-note' ? 'cas-notes' : 'details' };
  return { view: 'notifications' };
}
export function notificationTargetHash(target) {
  const safe = normalizeNotificationTarget(target) || { view: 'home' };
  const params = new URLSearchParams({ hlc: safe.view });
  if (safe.patientId) { params.set('patientId', safe.patientId); params.set('section', safe.section); }
  if (safe.eventId) params.set('eventId', safe.eventId);
  return '#' + params.toString();
}
export function parseNotificationTarget(hash = '') {
  if (typeof hash !== 'string' || hash.length > 1024) return null;
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (!params.has('hlc')) return null;
  if ([...params.keys()].some(key => !['hlc', 'patientId', 'section', 'eventId'].includes(key) || params.getAll(key).length !== 1)) return null;
  return normalizeNotificationTarget({ view: params.get('hlc'), patientId: params.get('patientId'), eventId: params.get('eventId'), section: params.get('section') || undefined });
}
export function emailActionUrl(base, target = { view: 'home' }) {
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Indirizzo pubblico del gestionale non valido.');
  url.search = ''; url.hash = notificationTargetHash(target);
  return url.href;
}
export function canOpenNotificationTarget(user, target) {
  if (!user || user.disabled || !normalizeNotificationTarget(target)) return false;
  if (target.view === 'patients' && (!['Presidente', 'CAS', 'GVP'].includes(user.role) || target.section === 'cas-notes' && user.role === 'GVP')) return false;
  if (target.view === 'events' && !['Presidente', 'CAS', 'GVP', 'SM'].includes(user.role)) return false;
  return ['home', 'notifications'].includes(target.view) || getPagePermission(user, target.view).view;
}

export function patientLinkReady(user, vault) {
  if (!user?.id || vault?.phase !== 'ready' || vault.accountId !== user.id || vault.status?.role !== user.role) return false;
  const organizationId = user.presidentId || (user.role === 'Presidente' ? user.id : user.role === 'CAS' ? user.associationId : '');
  return !organizationId || vault.status?.casId === organizationId;
}

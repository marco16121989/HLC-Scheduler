import { MANAGEABLE_PAGES, getPagePermission } from '../constants/pagePermissions.js';

export const GVP_PRIMARY_PAGES = [['patients', 'Pazienti'], ['calendar', 'Calendario'], ['profile', 'Il mio profilo']];
export function getGvpMorePages(user) {
  if (user?.role !== 'GVP') return [];
  const primary = new Set(GVP_PRIMARY_PAGES.map(([page]) => page));
  const pages = [...MANAGEABLE_PAGES, ['absences', 'Assenze'], ['profile', 'Il mio profilo'], ['manual', 'Guida']];
  return pages.filter(([page]) => !primary.has(page) && getPagePermission(user, page).view)
    .concat([['notifications', 'Notifiche'], ['settings', 'Impostazioni'], ['updates', 'Novità'], ['info', 'Informazioni']]);
}
export function gvpViewAllowed(user, view) {
  if (['home', 'gvp-more', 'settings', 'updates', 'info', 'notifications'].includes(view)) return true;
  return getPagePermission(user, view === 'departments-import' ? 'departments' : view).view;
}

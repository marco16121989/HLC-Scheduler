import { GVP_PRIMARY_PAGES, getGvpMorePages } from '../../imports/api/gvpNavigation.js';
import { getPagePermission } from '../../imports/constants/pagePermissions.js';

export function GvpIcon({ page }) {
  if (page === 'donations') return <svg viewBox="0 0 24 24" fill="#dc3545" aria-hidden="true"><path d="M12 21 3.5 12.5a5.7 5.7 0 0 1 8.5-7.6 5.7 5.7 0 0 1 8.5 7.6Z" /></svg>;
  const paths = {
    patients: 'M4 21v-3a8 8 0 0 1 16 0v3M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
    doctors: 'M6 3v5a5 5 0 0 0 10 0V3M11 13v3a5 5 0 0 0 10 0v-3M19 11h4',
    calendar: 'M3 5h18v16H3zM7 2v6M17 2v6M3 11h18',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    events: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z',
    'useful-files': 'M3 7V4h6l2 3h10v13H3ZM3 10h18',
    cas: 'M3 21v-2a5 5 0 0 1 10 0v2M8 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M16 5a4 4 0 0 1 0 8m1 3a5 5 0 0 1 4 5',
    gvp: 'M4 21v-2a6 6 0 0 1 9-5M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8m7 4v6m-3-3h6',
    sm: 'M3 8h18v12H3ZM8 8V4h8v4M3 12l9 3 9-3M10 14v3h4v-3',
    hospitals: 'M5 21V3h14v18ZM9 21v-5h6v5M9 8h6m-3-3v6',
    departments: 'M9 3h6v5H9ZM2 16h6v5H2Zm14 0h6v5h-6ZM12 8v4M5 16v-4h14v4',
    'doctors-import': 'M5 4h9l5 5v11H5ZM14 4v5h5M12 11v7m-3-3 3 3 3-3',
    presentations: 'M3 4h18v12H3ZM12 16v5m-5 0 5-5 5 5M8 8l7 3-7 3Z',
    reports: 'M4 3v18h17M8 17v-6m5 6V7m5 10V4',
    hospitality: 'm3 11 9-8 9 8M5 10v11h14V10M9 21v-7h6v7',
    'patient-gvp-sharing': 'M7 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0m16-7a3 3 0 1 0-6 0 3 3 0 0 0 6 0m0 14a3 3 0 1 0-6 0 3 3 0 0 0 6 0M7 11l10-5M7 13l10 5',
    permissions: 'm12 2 8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5Zm-4 10 3 3 5-6',
    absences: 'M3 5h18v16H3ZM7 2v6m10-6v6M3 11h18M9 14l6 4m0-4-6 4',
    profile: 'M3 5h18v14H3ZM9 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5m-4 5a4 4 0 0 1 8 0m2-7h4m-4 4h4',
    manual: 'M12 5C9 3 5 3 2 4v15c3-1 7-1 10 1m0-15c3-2 7-2 10-1v15c-3-1-7-1-10 1Zm0 0v15',
    notifications: 'M5 17h14l-2-3V9a5 5 0 0 0-10 0v5Zm5 3a2 2 0 0 0 4 0M12 2v2',
    settings: 'M5 3v9m0 4v5M12 3v3m0 4v11M19 3v12m0 4v2M2 12h6v4H2ZM9 6h6v4H9Zm7 9h6v4h-6Z',
    updates: 'm3 9 15-6v16L3 13Zm0 0H1v4h2m3 1 2 7h4l-3-6M21 7l2-1m-2 9 2 1',
    info: 'M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0M12 11v6m0-10h.01',
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={page === 'more' ? '4' : '1.8'} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[page] || 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h4'} /></svg>;
}
export function GvpNavigation({ user, activeView, onOpen }) {
  const primary = GVP_PRIMARY_PAGES.filter(([page]) => getPagePermission(user, page).view);
  const isPrimary = primary.some(([page]) => page === activeView || (page === 'doctors' && activeView === 'doctors-import'));
  return <nav className="gvp-navigation" aria-label="Navigazione GVP">{[...primary, ['gvp-more', 'Altro']].map(([page, label]) => {
    const active = page === 'gvp-more' ? !isPrimary : activeView === page || (page === 'doctors' && activeView === 'doctors-import');
    return <button key={page} type="button" className={active ? 'is-active' : ''} aria-current={active ? 'page' : undefined} onClick={() => onOpen(page)}><GvpIcon page={page === 'gvp-more' ? 'more' : page} /><span>{label}</span></button>;
  })}</nav>;
}
export function GvpMore({ user, onOpen }) {
  return <div className="app-content gvp-more"><h1>Altro</h1><p className="text-secondary">Le pagine disponibili per il tuo account.</p><div className="gvp-more-grid">{getGvpMorePages(user).map(([page, label]) => <button key={page} type="button" onClick={() => onOpen(page)}><span className="gvp-more-icon"><GvpIcon page={page} /></span><span className="gvp-more-label">{label}</span></button>)}</div></div>;
}

import { MANAGEABLE_PAGES, getPagePermission } from '../../imports/constants/pagePermissions.js';
import { RoleMenuIcon } from './RoleMenuIcon.js';

export function MinistryServantMenu({ user, activeView, onOpen }) {
  const pages = MANAGEABLE_PAGES.filter(([page]) => getPagePermission(user, page).view);
  return <>{pages.length > 0 && <li className="sidebar-section-label">Amministrazione</li>}{pages.map(([page, label]) =>
    <li className="nav-item" key={page}><button className={`nav-link w-100 ${activeView === page ? 'active' : ''}`} type="button" onClick={() => onOpen(page)}>
      {['cas', 'gvp', 'sm'].includes(page) ? <RoleMenuIcon role={page} /> : <svg className="nav-icon admin-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></svg>}<p>{label}</p>
    </button></li>)}</>;
}

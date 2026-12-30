import { parseNotificationTarget, canOpenNotificationTarget, patientLinkReady } from '../../imports/api/notificationLinks.js';
import * as patientVault from '../patient-backup/vault.js';
import { AdminCommunicationsPage } from './AdminCommunicationsPage.js';
import { MinistryServantMenu } from './MinistryServantMenu.js';
import { GvpNavigation, GvpMore, GvpIcon } from './GvpNavigation.js';
import { gvpViewAllowed } from '../../imports/api/gvpNavigation.js';
import './GvpView.css';
import { RoleMenuIcon } from './RoleMenuIcon.js';
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Meteor } from "meteor/meteor";
import { useTracker } from "meteor/react-meteor-data";
import { Users } from "./Users.js";
import { Hospitals } from "./Hospitals.js";
import { Departments } from "./Departments.js";
import { DepartmentExcelImport } from "./DepartmentExcelImport.js";
import { Doctors } from "./Doctors.js";
import { DoctorExcelImport } from "./DoctorExcelImport.js";
import { Patients } from "./Patients.js";
import { PatientReports } from "./PatientReports.js";
import { PresentationReports } from "./PresentationReports.js";
import { Presentations } from "./Presentations.js";
import { Calendar } from "./Calendar.js";
import { SHAREPOINT_URL } from "./SharePoint.js";
import { Profile } from "./Profile.js";
import { SupportRequests } from "./SupportRequests.js";
import { UsefulFiles } from "./UsefulFiles.js";
import { Notifications } from "./Notifications.js";
import { Info } from "./Info.js";
import { Updates } from "./Updates.js";
import { useSoftwareUpdateBadge } from "./useSoftwareUpdateBadge.js";
import { Settings } from "./Settings.js";
import { Absences } from "./Absences.js";
import { Events } from "./Events.js";
import { AdminDashboard } from "./AdminDashboard.js";
import { AdminTools } from "./AdminTools.js";
import { Donations } from "./Donations.js";
import { PageInfo } from "./PageInfo.js";
import { Permissions } from "./Permissions.js";
import { Hospitality } from "./Hospitality.js";
import { AnnualReport } from "./AnnualReport.js";
import { Reports } from "./Reports.js";
import { UserManual } from "./UserManual.js";
import { Backups } from "./Backups.js";
import { MANAGEABLE_PAGES, getPagePermission } from "/imports/constants/pagePermissions";

const ICON_PATHS = {
  messages: ["M3 4h18v13H8l-5 4z", "M7 8h10M7 12h7"],
  feedback: ["M3 3h18v18H3z", "M7 8l1 1 2-2M13 8h4M7 15l1 1 2-2M13 15h4"],
  backup: ["M12 3v12M7 10l5 5 5-5", "M4 16v5h16v-5"],
  manual: ["M3 4h7a3 3 0 0 1 3 3v15a4 4 0 0 0-4-3H3z", "M13 7a3 3 0 0 1 3-3h6v15h-5a4 4 0 0 0-4 3"],
  dashboard: ["M3 13h8V3H3z", "M13 21h8V11h-8z", "M13 3h8v6h-8z", "M3 15h8v6H3z"],
  calendar: ["M3 5h18v16H3z", "M16 3v4M8 3v4M3 10h18"],
  events: ["M3 5h18v16H3z", "M16 3v4M8 3v4M3 10h18", "M8 15h8M12 11v8"],
  absence: ["M3 5h18v16H3z", "M16 3v4M8 3v4M3 10h18", "M8 15h8"],
  profile: ["M20 21a8 8 0 0 0-16 0", "M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"],
  sharepoint: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"],
  users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"],
  hospital: ["M3 21h18M5 21V5h14v16M9 5V3h6v2M9 9h6M12 6v6M8 16h2M14 16h2"],
  departments: ["M3 21h18M5 21V4h14v17", "M8 8h3v3H8zM13 8h3v3h-3zM8 14h3v3H8zM13 14h3v3h-3z"],
  presentation: ["M3 4h18v13H3z", "M8 21l4-4 4 4M7 9l3 3 4-5 3 3"],
  doctor: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v10M7 12h10"],
  patient: ["M4 21v-7a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v7", "M12 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M9 16h6M12 13v6"],
  hospitality: ["M3 11.5 12 4l9 7.5", "M5 10v10h14V10", "M9 20v-6h6v6", "M8 8V5h3"],
  reports: ["M4 20V10M10 20V4M16 20v-7M22 20H2", "M4 7h.01M10 1h.01M16 10h.01"],
  presentationReports: ["M12 3v9l7.8 4.5A9 9 0 1 1 12 3z", "M14 3.3A9 9 0 0 1 21 10h-7z"],
  annualReport: ["M4 3h16v18H4z", "M8 8h8M8 12h8M8 16h5"],
  support: ["M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z", "M8 9h8M8 13h5"],
  files: ["M4 3h10l6 6v12H4z", "M14 3v6h6", "M8 14h8M8 18h6"],
  info: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 10v7M12 7h.01"],
  settings: ["M4 6h16M4 12h16M4 18h16", "M8 3v6M16 9v6M10 15v6"],
  permissions: ["M12 3 4 6v6c0 4.5 3.2 7.5 8 9 4.8-1.5 8-4.5 8-9V6z", "M9 12l2 2 4-4"],
  adminTools: ["M14.7 6.3a4 4 0 0 0-5 5L3 18l3 3 6.7-6.7a4 4 0 0 0 5-5l-3 3-3-3z", "M16 4l4 4"],
  donation: ["M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"],
};

const DATA_RESOURCES_BY_VIEW = {
  'patient-gvp-sharing': ['users', 'hospitals'],
  absences: ["users", "absences"],
  "useful-files": ["files"],
  profile: ["hospitals"],
  support: ["support"],
  calendar: ["users", "hospitals", "doctors", "patients", "presentations", "absences"],
  events: ["users"],
  permissions: ["users"],
  hospitals: ["users", "hospitals", "departments", "doctors"],
  departments: ["hospitals", "departments"],
  "departments-import": ["departments"],
  doctors: ["users", "hospitals", "doctors"],
  "doctors-import": ["hospitals", "doctors"],
  patients: ["users", "hospitals", "doctors", "patients", "absences"],
  "follow-up": ["users", "hospitals", "doctors", "follow-up", "absences"],
  hospitality: ["hospitality"],
  "patient-reports": ["users", "hospitals", "patients"],
  "presentation-reports": ["presentations"],
  reports: ["report-patients", "users"],
  "annual-report": ["users", "presentations", "doctors", "hospitals"],
  presentations: ["presentations"],
  cas: ["users", "hospitals", "doctors"],
  gvp: ["users", "hospitals"],
  sm: ["users"],
};

const MenuIcon = ({ name }) => (
  <svg className="nav-icon admin-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICON_PATHS[name].map((path) => <path d={path} key={path} />)}
  </svg>
);

const PageLoader = () => <div className="page-data-loader" role="status" aria-live="polite">
  <span className="fa-spin page-data-loader-icon" aria-hidden="true">↻</span>
  <span>Caricamento dati…</span>
</div>;

const MinistryServantLanding = ({ hasPermissions }) => (
  <div className="app-content"><div className="container-fluid">
    <section className="card"><div className="card-body">
      <h1 className="h4">Servitore di ministero</h1>
      <p className="text-secondary mb-0">{hasPermissions
        ? "Seleziona una delle sezioni abilitate nel menu."
        : "Non sono ancora stati assegnati permessi al tuo account. Rivolgiti al Presidente per le abilitazioni."}</p>
    </div></section>
  </div></div>
);

const DESKTOP_SIDEBAR_QUERY = "(min-width: 992px) and (orientation: landscape), (min-width: 1200px)";

export const Home = ({
  user,
  users,
  setUsers,
  hospitals,
  setHospitals,
  departments,
  setDepartments,
  doctors,
  setDoctors,
  patients,
  setPatients,
  hospitalityOffers = [],
  setHospitalityOffers,
  presentations,
  events = [],
  setPresentations,
  supportRequests,
  notifications = [],
  usefulFiles = [],
  absences = [],
  accessLogs = [],
  loginMessages = [],
  pushNotifications,
  theme,
  onToggleTheme,
  fontSize,
  onFontSizeChange,
  highContrast,
  onToggleHighContrast,
  boldText,
  onToggleBoldText,
  onLogout,
}) => {
  const [incomingLink, setIncomingLink] = useState(() => parseNotificationTarget(globalThis.location?.hash));
  const [linkNotice, setLinkNotice] = useState(''), [linkRetry, setLinkRetry] = useState(0);
  const vaultVersion = useSyncExternalStore(patientVault.subscribe, patientVault.getVersion);
  const finishIncomingLink = (message = '') => {
    setLinkNotice(message); setIncomingLink(null);
    if (parseNotificationTarget(globalThis.location?.hash)) globalThis.history?.replaceState(globalThis.history.state, '', globalThis.location.pathname + globalThis.location.search);
  };
  useEffect(() => { const changed = () => setIncomingLink(parseNotificationTarget(globalThis.location?.hash)); globalThis.addEventListener('hashchange', changed); return () => globalThis.removeEventListener('hashchange', changed); }, []);
  const [compactViewport, setCompactViewport] = useState(() => globalThis.matchMedia?.('(max-width: 1199px), (hover: none) and (pointer: coarse)').matches || false);
  const compactGvp = user.role === 'GVP' && compactViewport;
  useEffect(() => {
    const query = globalThis.matchMedia?.('(max-width: 1199px), (hover: none) and (pointer: coarse)');
    if (!query) return;
    const update = () => setCompactViewport(query.matches);
    update();
    if (query.addEventListener) { query.addEventListener('change', update); return () => query.removeEventListener('change', update); }
    query.addListener(update); return () => query.removeListener(update);
  }, []);
  const resolveView = (view) =>
    (user.role === "Admin" && view === "permissions") ||
    (user.role === "SM" && view !== "home" && !getPagePermission(user, view).view)
      ? "home" : compactGvp && (!view || view === 'home' || !gvpViewAllowed(user, view)) ? 'patients' : view || "home";
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [activeView, setActiveView] = useState(() => resolveView(globalThis.history?.state?.hlcView));
  const unreadUpdateCount = useSoftwareUpdateBadge(user.id, activeView);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const notificationsMenuRef = useRef(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef(null);
  const userMenuButtonRef = useRef(null);
  const unreadNotifications = notifications.filter((notification) => !notification.readAt);
  const loggedInDisplayName = [user.firstName, user.lastName]
    .map((part) => (part || "").trim()).filter(Boolean).join(" ") || user.username;
  const markNotificationRead = (notificationId) => Meteor.call("hlc.markNotificationAsRead", notificationId);
  const markAllNotificationsRead = () => Meteor.call("hlc.markAllNotificationsAsRead");
  const presidentId =
    user?.role === "Presidente"
      ? (user.presidentId || user.id)
      : ["CAS", "GVP", "SM"].includes(user.role)
        ? user.presidentId || user.associationId
        : "";
  const canViewPage = (pageId) => !(user.role === "Admin" && pageId === "permissions") && getPagePermission(user, pageId).view;
  const canEditPage = (pageId) => getPagePermission(user, pageId).edit;
  const pageResources = user.role === "Admin" || (user.role === "SM" && !canViewPage(activeView)) ? [] : DATA_RESOURCES_BY_VIEW[activeView] || [];
  const pageSubscription = useTracker(() => {
    const data = pageResources.length ? Meteor.subscribe("hlc-data", pageResources) : null;
    const events = user.role !== "Admin" && ["calendar", "events"].includes(activeView)
      ? Meteor.subscribe("hlc-events")
      : null;
    return { ready: (!data || data.ready()) && (!events || events.ready()) };
  }, [user.role, activeView, ['SM', 'GVP'].includes(user.role) ? JSON.stringify(user.pagePermissions || {}) : ""]);
  const adminSubscriptions = useTracker(() => {
    const isAdmin = user.role === "Admin";
    const directory = isAdmin && ["users", "admin-tools", "admin-messages", "admin-feedback"].includes(activeView)
      ? Meteor.subscribe("hlc-admin-directory")
      : null;
    const accessLogs = isAdmin && activeView === "home"
      ? Meteor.subscribe("hlc-access-logs")
      : null;
    const support = isAdmin && activeView === "support"
      ? Meteor.subscribe("hlc-admin-support")
      : null;
    const tools = isAdmin && ["admin-messages", "admin-feedback"].includes(activeView)
      ? Meteor.subscribe("hlc-login-messages")
      : null;
    return {
      directoryReady: !directory || directory.ready(),
      supportReady: !support || support.ready(),
      toolsReady: !tools || tools.ready(),
      accessLogsReady: !accessLogs || accessLogs.ready(),
    };
  }, [user.role, activeView]);
  const pageLoading = (pageResources.length > 0 && !pageSubscription.ready) ||
    (user.role === "Admin" && activeView === "home" && !adminSubscriptions.accessLogsReady) ||
    (user.role === "Admin" && activeView === "users" && !adminSubscriptions.directoryReady) ||
    (user.role === "Admin" && activeView === "admin-tools" && !adminSubscriptions.directoryReady) ||
    (user.role === "Admin" && ["admin-messages", "admin-feedback"].includes(activeView) && (!adminSubscriptions.directoryReady || !adminSubscriptions.toolsReady)) ||
    (user.role === "Admin" && activeView === "support" && !adminSubscriptions.supportReady);
  useEffect(() => {
    if (!incomingLink) return;
    if (!canOpenNotificationTarget(user, incomingLink)) { setActiveView('notifications'); finishIncomingLink('Questo collegamento non è disponibile per il tuo account.'); return; }
    if (incomingLink.view === 'patients' && !patientLinkReady(user, patientVault.getState())) return;
    if (patientVault.getState().saving || [...document.querySelectorAll('.entity-modal-shell:not(.d-none), .login-message-shell')].some(element => element.getClientRects().length > 0)) { setLinkNotice('Completa o chiudi la finestra aperta, poi premi Apri collegamento.'); return; }
    setLinkNotice(''); setSidebarOpen(false); setActiveView(incomingLink.view);
    globalThis.history?.replaceState({ ...globalThis.history.state, hlcApp: true, hlcView: incomingLink.view }, '');
    if (['home', 'notifications'].includes(incomingLink.view)) finishIncomingLink();
  }, [incomingLink, linkRetry, vaultVersion, activeView, user.id, user.role, JSON.stringify(user.pagePermissions || {})]);
  const closeSidebar = () => {
    setSidebarOpen(false);
  };
  const openView = (view) => {
    if (incomingLink) finishIncomingLink();
    if (view === 'gvp-more' && user.role === 'GVP') { setActiveView(view); globalThis.history?.pushState({ ...(globalThis.history.state || {}), hlcApp: true, hlcView: view }, ''); closeSidebar(); return; }
    if (user.role === "SM" && view !== "home" && !canViewPage(view)) return;
    if (!["home", "settings", "info", "updates", "notifications"].includes(view) && !canViewPage(view)) return;
    if (view !== activeView) {
      globalThis.history?.pushState({ ...(globalThis.history.state || {}), hlcApp: true, hlcView: view }, "");
    }
    setActiveView(view);
    closeSidebar();
  };

  useEffect(() => {
    if (user.role !== 'GVP') return;
    if (!gvpViewAllowed(user, activeView) || (compactGvp && activeView === 'home')) setActiveView('patients');
  }, [compactGvp, user.role, activeView, JSON.stringify(user.pagePermissions || {})]);

  useEffect(() => {
    if (!globalThis.history?.state?.hlcApp) {
      globalThis.history?.replaceState({ ...(globalThis.history.state || {}), hlcAppRoot: true }, "");
      globalThis.history?.pushState({ hlcApp: true, hlcView: activeView }, "");
    }
    const handleHistoryNavigation = (event) => {
      if (event.state?.hlcView) {
        setActiveView(resolveView(event.state.hlcView));
        closeSidebar();
        return;
      }
      setActiveView("home");
      closeSidebar();
      globalThis.history?.pushState({ hlcApp: true, hlcView: "home" }, "");
    };
    globalThis.addEventListener("popstate", handleHistoryNavigation);
    return () => globalThis.removeEventListener("popstate", handleHistoryNavigation);
  }, []);

  useEffect(() => {
    if (!notificationsOpen && !userMenuOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!notificationsMenuRef.current?.contains(event.target)) {
        setNotificationsOpen(false);
      }
      if (!userMenuRef.current?.contains(event.target)) {
        setUserMenuOpen(false);
      }
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") {
        setNotificationsOpen(false);
        setUserMenuOpen(false);
        if (userMenuOpen) userMenuButtonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [notificationsOpen, userMenuOpen]);

  useEffect(() => {
    const desktopViewport = globalThis.matchMedia?.(DESKTOP_SIDEBAR_QUERY);
    if (!desktopViewport) return undefined;
    const syncSidebarWithViewport = () => setSidebarOpen(false);
    if (typeof desktopViewport.addEventListener === "function") {
      desktopViewport.addEventListener("change", syncSidebarWithViewport);
      return () => desktopViewport.removeEventListener("change", syncSidebarWithViewport);
    }
    desktopViewport.addListener(syncSidebarWithViewport);
    return () => desktopViewport.removeListener(syncSidebarWithViewport);
  }, []);

  useEffect(() => {
    const viewport = document.querySelector('meta[name="viewport"]');
    try { globalThis.localStorage?.removeItem("hlc-desktop-view"); } catch {}
    document.documentElement.removeAttribute("data-desktop-view");
    viewport?.setAttribute("content", "width=device-width, initial-scale=1.0");
  }, []);

  return (
    <div
      className={`app-wrapper sidebar-expand-lg sidebar-mini sidebar-without-hover ${compactGvp ? 'gvp-simple' : ''} ${
        sidebarOpen ? "sidebar-open" : "sidebar-collapse"
      }`}
    >
      <nav className="app-header navbar navbar-expand bg-body">
        <div className="container-fluid">
          <ul className="navbar-nav">
            {compactGvp && <li><button className="gvp-header-brand" type="button" onClick={() => openView('patients')}>HLC <span>Scheduler 2.0</span></button></li>}
            <li className="nav-item">
              <button
                className="nav-link admin-icon-button"
                type="button"
                onClick={() => setSidebarOpen((current) => !current)}
                aria-label="Apri o chiudi il menu"
                aria-expanded={sidebarOpen}
                title="Menu"
              >
                <span aria-hidden="true">&#9776;</span>
              </button>
            </li>
          </ul>

          <ul className="navbar-nav ms-auto align-items-center">
            {compactGvp && canViewPage('donations') && <li className="nav-item me-2">
              <button className="btn btn-outline-primary btn-sm header-action-button gvp-support-button" type="button" title="Sostieni il progetto" aria-label="Sostieni il progetto" aria-current={activeView === 'donations' ? 'page' : undefined} onClick={() => { setNotificationsOpen(false); setUserMenuOpen(false); openView('donations'); }}><GvpIcon page="donations" /></button>
            </li>}
            {(["CAS", "Presidente", "GVP"].includes(user.role)) && (
              <li className="nav-item me-2 position-relative" ref={notificationsMenuRef}>
                <button className="btn btn-outline-primary btn-sm header-action-button" type="button" onClick={() => { setUserMenuOpen(false); setNotificationsOpen((current) => !current); }} aria-label="Mostra notifiche" aria-expanded={notificationsOpen}>
                  🔔
                  {unreadNotifications.length > 0 && <span className="badge text-bg-danger ms-2">{unreadNotifications.length}</span>}
                </button>
                {notificationsOpen && (
                  <div className="dropdown-menu show p-2 shadow" style={{ position: "absolute", right: 0, top: "calc(100% + 0.35rem)", minWidth: "18rem", zIndex: 1100 }}>
                    {unreadNotifications.length === 0 ? (
                      <div className="small text-secondary">Nessuna nuova notifica.</div>
                    ) : unreadNotifications.slice(0, 5).map((notification) => (
                      <div key={notification.id} className="border rounded p-2 mb-2 small bg-primary-subtle">
                        <div>{notification.message}</div>
                        <div className="text-secondary mt-1">{new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short" }).format(new Date(notification.createdAt))}</div>
                        <button className="btn btn-link btn-sm p-0 mt-1" type="button" onClick={() => markNotificationRead(notification.id)}>Segna come letta</button>
                      </div>
                    ))}
                    <div className="d-grid gap-2 mt-2">
                      <button className="btn btn-outline-secondary btn-sm" type="button" disabled={unreadNotifications.length === 0} onClick={markAllNotificationsRead}>Segna tutte come lette</button>
                      <button className="btn btn-primary btn-sm" type="button" onClick={() => { setNotificationsOpen(false); openView("notifications"); }}>Vai alle notifiche</button>
                    </div>
                  </div>
                )}
              </li>
            )}
            <li className="nav-item position-relative" ref={userMenuRef}>
              <button
                className="btn btn-outline-primary btn-sm header-action-button"
                type="button"
                ref={userMenuButtonRef}
                aria-label="Apri menu utente"
                aria-expanded={userMenuOpen}
                aria-controls="header-user-dropdown"
                title="Account"
                onClick={() => { setNotificationsOpen(false); setUserMenuOpen((current) => !current); }}
              >
                <svg className="header-user-symbol" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="12" cy="8" r="3.5" />
                  <path d="M5 20a7 7 0 0 1 14 0v.5H5z" />
                </svg>
              </button>
              {userMenuOpen && <div className="dropdown-menu show header-user-dropdown" id="header-user-dropdown">
                <div className="header-user-brand"><img src="/images/hlc-scheduler-logo-horizontal-2.0-transparent.png" alt="HLC Scheduler 2.0" width="2172" height="724" /></div>
                <div className="header-user-identity">
                  <span className="header-user-avatar" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><circle cx="12" cy="8" r="3.5" /><path d="M5 21v-1a7 7 0 0 1 14 0v1" /></svg></span>
                  <div className="header-user-details"><div className="header-user-dropdown-heading">Il tuo account</div><strong className="header-current-user-name">{loggedInDisplayName}</strong><span className="header-user-role">{user.role === 'SM' ? 'Servitore di ministero' : user.role}</span></div>
                </div>
                <div className="header-user-dropdown-footer">
                  <button className="header-user-logout" type="button" onClick={() => { setUserMenuOpen(false); onLogout(); }}>
                    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4H4v16h5M9 12h12m-5-5 5 5-5 5" /></svg><span>Esci dal gestionale</span>
                  </button>
                </div>
              </div>}
            </li>
          </ul>
        </div>
      </nav>

      <aside className="app-sidebar bg-body-secondary shadow" data-bs-theme="dark"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse" && globalThis.matchMedia?.(DESKTOP_SIDEBAR_QUERY).matches) {
            setSidebarOpen(true);
          }
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse" && globalThis.matchMedia?.(DESKTOP_SIDEBAR_QUERY).matches) {
            closeSidebar();
          }
        }}
        onClick={(event) => { if (event.target.closest("a, button")) closeSidebar(); }}>
        <div className="sidebar-brand">
          <a href="#" className="brand-link" aria-label="HLC Scheduler home">
            <img
              className="brand-logo"
              src="/images/hlc-scheduler-logo-optimized-2.0-lightgray.jpg"
              alt=""
            />
            <span className="brand-text fw-semibold">HLC Scheduler</span>
          </a>
        </div>
        <div className="sidebar-wrapper">
          <nav className="mt-2">
            <ul className="nav sidebar-menu flex-column" role="menu">{user.role === 'SM' ? <MinistryServantMenu user={user} activeView={activeView} onOpen={openView} /> : <>
              {["Presidente", "CAS", "GVP"].includes(user.role) && canViewPage("donations") && <li className="nav-item menu-order-donation">
                <button className={`nav-link w-100 ${activeView === "donations" ? "active" : ""}`} type="button" onClick={() => openView("donations")}>
                  <MenuIcon name="donation" />
                  <p>Sostieni il progetto</p>
                </button>
              </li>}
              <li className="sidebar-section-label menu-order-tools">Strumenti</li>
              {user.role === "Admin" && <li className="nav-item menu-order-tools">
                <button className={`nav-link w-100 ${activeView === "admin-tools" ? "active" : ""}`} type="button" onClick={() => openView("admin-tools")}>
                  <MenuIcon name="adminTools" />
                  <p>Strumenti Admin</p>
                </button>
              </li>}
              {user.role === "Admin" && [["admin-messages", "Messaggi", "messages"], ["admin-feedback", "Feedback", "feedback"]].map(([view, label, icon]) => <li className="nav-item menu-order-tools" key={view}><button className={"nav-link w-100 " + (activeView === view ? "active" : "")} type="button" onClick={() => openView(view)}><MenuIcon name={icon} /><p>{label}</p></button></li>)}
              {user.role !== "Admin" && canViewPage("calendar") && <li className="nav-item menu-order-tools">
                <button
                  className={`nav-link w-100 ${activeView === "calendar" ? "active" : ""}`}
                  type="button"
                  onClick={() => openView("calendar")}
                >
                  <MenuIcon name="calendar" />
                  <p>Calendario</p>
                </button>
              </li>}
              {user.role !== "Admin" && canViewPage("events") && <li className="nav-item menu-order-tools">
                <button className={`nav-link w-100 ${activeView === "events" ? "active" : ""}`} type="button" onClick={() => openView("events")}>
                  <MenuIcon name="events" />
                  <p>Eventi</p>
                </button>
              </li>}
              {["Presidente", "CAS", "GVP"].includes(user.role) && canViewPage("absences") && <li className="nav-item menu-order-tools">
                <button className={`nav-link w-100 ${activeView === "absences" ? "active" : ""}`} type="button" onClick={() => openView("absences")}>
                  <MenuIcon name="absence" />
                  <p>Periodi di assenza</p>
                </button>
              </li>}
              {user.role !== "Admin" && canViewPage("useful-files") && <li className="nav-item menu-order-tools">
                <button className={`nav-link w-100 ${activeView === "useful-files" ? "active" : ""}`} type="button" onClick={() => openView("useful-files")}>
                  <MenuIcon name="files" />
                  <p>File Utili</p>
                </button>
              </li>}
              <li className="nav-item menu-order-tools">
                <button className={`nav-link w-100 ${activeView === "settings" ? "active" : ""}`} type="button" onClick={() => openView("settings")}>
                  <MenuIcon name="settings" />
                  <p>Impostazioni</p>
                </button>
              </li>
              <li className="nav-item menu-order-info">
                <button className={`nav-link w-100 ${activeView === "updates" ? "active" : ""}`} type="button" onClick={() => openView("updates")} aria-label={unreadUpdateCount ? `Aggiornamenti, ${unreadUpdateCount} nuovi` : "Aggiornamenti"}>
                  <span className="nav-icon software-updates-icon">
                    <MenuIcon name="calendar" />
                    {unreadUpdateCount > 0 && <span className="software-updates-badge" aria-hidden="true">{unreadUpdateCount}</span>}
                  </span>
                  <p>Aggiornamenti</p>
                </button>
              </li>
              <li className="nav-item menu-order-info">
                <button className={`nav-link w-100 ${activeView === "info" ? "active" : ""}`} type="button" onClick={() => openView("info")}>
                  <MenuIcon name="info" />
                  <p>Info</p>
                </button>
              </li>
              {(user.role === "Admin" || user.role === "GVP") && canViewPage("profile") && <li className="nav-item menu-order-tools">
                <button
                  className={`nav-link w-100 ${activeView === "profile" ? "active" : ""}`}
                  type="button"
                  onClick={() => openView("profile")}
                >
                  <MenuIcon name="profile" />
                  <p>Profilo</p>
                </button>
              </li>}
              {user.role !== "Admin" && user.role !== "GVP" && <li className="sidebar-section-label menu-order-links">Collegamenti</li>}
              {user.role !== "Admin" && user.role !== "GVP" && <li className="nav-item menu-order-links">
                <a
                  className="nav-link w-100"
                  href={SHAREPOINT_URL}
                  target="_blank"
                  rel="noreferrer"
                  onClick={closeSidebar}
                >
                  <MenuIcon name="sharepoint" />
                  <p>Share Point</p>
                </a>
              </li>}
              <li className="sidebar-section-label menu-order-support">Assistenza</li>
              {canViewPage("manual") && <li className="nav-item menu-order-support-item">
                <button className={`nav-link w-100 ${activeView === "manual" ? "active" : ""}`} type="button" onClick={() => openView("manual")}>
                  <MenuIcon name="manual" />
                  <p>Manuale d'uso</p>
                </button>
              </li>}
              {user.role !== "GVP" && canViewPage("support") && <li className="nav-item menu-order-support-item">
                <button className={`nav-link w-100 ${activeView === "support" ? "active" : ""}`} type="button" onClick={() => openView("support")}>
                  <MenuIcon name="support" />
                  <p>Segnalazioni</p>
                </button>
              </li>}
              {user.role === "Admin" && (
                <>
              <li className="sidebar-section-label menu-order-admin">Amministrazione</li>
              <li className="nav-item menu-order-admin">
                <button className={`nav-link w-100 ${activeView === "home" ? "active" : ""}`} type="button" onClick={() => openView("home")}>
                  <MenuIcon name="dashboard" />
                  <p>Dashboard</p>
                </button>
              </li>
              <li className="nav-item menu-order-admin">
                <button
                  className={`nav-link w-100 ${activeView === "users" ? "active" : ""}`}
                  type="button"
                  onClick={() => openView("users")}
                >
                  <MenuIcon name="users" />
                  <p>Utenti</p>
                </button>
              </li>
              </>
              )}
              {user.role !== "Admin" && (user.role === "Presidente" || canViewPage("cas") || canViewPage("gvp")) && <li className="sidebar-section-label menu-order-team">Squadra</li>}
              {(user.role === "Presidente" || user.role === "CAS") && canViewPage("cas") && (
                <li className="nav-item menu-order-team">
                  <button
                    className={`nav-link w-100 ${activeView === "cas" ? "active" : ""}`}
                    type="button"
                    onClick={() => openView("cas")}
                  >
                    <RoleMenuIcon role="cas" />
                    <p>CAS</p>
                  </button>
                </li>
              )}
              {user.role === "GVP" && canViewPage("gvp") && (
                <li className="nav-item menu-order-team">
                  <button
                    className={`nav-link w-100 ${activeView === "gvp" ? "active" : ""}`}
                    type="button"
                    onClick={() => openView("gvp")}
                  >
                    <RoleMenuIcon role="gvp" />
                    <p>GVP</p>
                  </button>
                </li>
              )}
              {(user.role === "Presidente" || user.role === "CAS") && canViewPage("gvp") && (
                <li className="nav-item menu-order-team">
                  <button
                    className={`nav-link w-100 ${activeView === "gvp" ? "active" : ""}`}
                    type="button"
                    onClick={() => openView("gvp")}
                  >
                    <RoleMenuIcon role="gvp" />
                    <p>GVP</p>
                  </button>
                </li>
              )}
              {user.role !== "Admin" && canViewPage("sm") && <li className="nav-item menu-order-team"><button className={`nav-link w-100 ${activeView === 'sm' ? 'active' : ''}`} type="button" onClick={() => openView('sm')}><RoleMenuIcon role="sm" /><p>Servitori di ministero</p></button></li>}
              {(user.role === "Presidente" || user.role === "CAS") && <li className="nav-item menu-order-team">
                <button
                  className={`nav-link w-100 ${activeView === "profile" ? "active" : ""}`}
                  type="button"
                  onClick={() => openView("profile")}
                >
                  <MenuIcon name="profile" />
                  <p>Profilo</p>
                </button>
              </li>}
              {canViewPage("permissions") && <li className="nav-item menu-order-team">
                <button className={`nav-link w-100 ${activeView === "permissions" ? "active" : ""}`} type="button" onClick={() => openView("permissions")}>
                  <MenuIcon name="permissions" />
                  <p>Permessi</p>
                </button>
              </li>}
              {(user.role === "Presidente" || user.role === "CAS") && (
                <>
                  <li className="sidebar-section-label menu-order-health">Gestione sanitaria</li>
                  <li className="nav-item menu-order-health">
                    <button
                      className={`nav-link w-100 ${!canViewPage("hospitals") ? "d-none" : ""} ${activeView === "hospitals" ? "active" : ""}`}
                      type="button"
                      onClick={() => openView("hospitals")}
                    >
                      <MenuIcon name="hospital" />
                      <p>Ospedali</p>
                    </button>
                  </li>
                  <li className="nav-item menu-order-health">
                    <button
                      className={`nav-link w-100 ${!canViewPage("departments") ? "d-none" : ""} ${["departments", "departments-import"].includes(activeView) ? "active" : ""}`}
                      type="button"
                      onClick={() => openView("departments")}
                    >
                      <MenuIcon name="departments" />
                      <p>Reparti</p>
                    </button>
                  </li>
                  <li className="nav-item menu-order-health">
                    <button
                      className={`nav-link w-100 ${!canViewPage("presentations") ? "d-none" : ""} ${activeView === "presentations" ? "active" : ""}`}
                      type="button"
                      onClick={() => openView("presentations")}
                    >
                      <MenuIcon name="presentation" />
                      <p>Presentazioni</p>
                    </button>
                  </li>
                  <li className="sidebar-section-label menu-order-reports">Report</li>
                  {canViewPage("reports") && <li className="nav-item menu-order-reports">
                    <button className={`nav-link w-100 ${activeView === "reports" ? "active" : ""}`} type="button" onClick={() => openView("reports")}>
                      <MenuIcon name="reports" /><p>Report</p>
                    </button>
                  </li>}
                  <li className="nav-item menu-order-reports">
                    <button className={`nav-link w-100 ${!canViewPage("presentation-reports") ? "d-none" : ""} ${activeView === "presentation-reports" ? "active" : ""}`} type="button" onClick={() => openView("presentation-reports")}>
                      <MenuIcon name="presentationReports" />
                      <p>Report presentazioni</p>
                    </button>
                  </li>
                  <li className="nav-item menu-order-health">
                    <button
                      className={`nav-link w-100 ${!canViewPage("doctors") ? "d-none" : ""} ${["doctors", "doctors-import"].includes(activeView) ? "active" : ""}`}
                      type="button"
                      onClick={() => openView("doctors")}
                    >
                      <MenuIcon name="doctor" />
                      <p>Medici</p>
                    </button>
                  </li>
                  <li className="nav-item menu-order-health">
                    <button
                      className={`nav-link w-100 ${!canViewPage("patients") ? "d-none" : ""} ${activeView === "patients" ? "active" : ""}`}
                      type="button"
                      onClick={() => openView("patients")}
                    >
                      <MenuIcon name="patient" />
                      <p>Pazienti</p>
                    </button>
                  </li>
                  <li className="nav-item menu-order-reports">
                    <button className={`nav-link w-100 ${!canViewPage("patient-reports") ? "d-none" : ""} ${activeView === "patient-reports" ? "active" : ""}`} type="button" onClick={() => openView("patient-reports")}>
                      <MenuIcon name="reports" />
                      <p>Report pazienti</p>
                    </button>
                  </li>
                </>
              )}
              {canViewPage("follow-up") && <li className="nav-item menu-order-health">
                <button className={`nav-link w-100 ${activeView === "follow-up" ? "active" : ""}`} type="button" onClick={() => openView("follow-up")}>
                  <MenuIcon name="patient" />
                  <p>Follow up</p>
                </button>
              </li>}
              {(user.role === "Presidente" || (user.role === "CAS" && user.isSecretary)) && <li className="nav-item menu-order-reports">
                <button className={`nav-link w-100 ${activeView === "annual-report" ? "active" : ""}`} type="button" onClick={() => openView("annual-report")}>
                  <MenuIcon name="annualReport" />
                  <p>Rapporto annuale</p>
                </button>
              </li>}
              {canViewPage("backups") && <li className="nav-item menu-order-reports">
                <button className={`nav-link w-100 ${activeView === "backups" ? "active" : ""}`} type="button" onClick={() => openView("backups")}>
                  <MenuIcon name="backup" /><p>Backup</p>
                </button>
              </li>}
              {user.role === "GVP" && (
                <>
                {canViewPage("reports") && <li className="nav-item menu-order-reports">
                  <button className={`nav-link w-100 ${activeView === "reports" ? "active" : ""}`} type="button" onClick={() => openView("reports")}>
                    <MenuIcon name="reports" /><p>Report</p>
                  </button>
                </li>}
                <li className="sidebar-section-label menu-order-health">Gestione sanitaria</li>
                <li className="nav-item menu-order-health">
                  <button
                    className={`nav-link w-100 ${!canViewPage("hospitals") ? "d-none" : ""} ${activeView === "hospitals" ? "active" : ""}`}
                    type="button"
                    onClick={() => openView("hospitals")}
                  >
                    <MenuIcon name="hospital" />
                    <p>Ospedali</p>
                  </button>
                </li>
                <li className="nav-item menu-order-health">
                  <button
                    className={`nav-link w-100 ${!canViewPage("doctors") ? "d-none" : ""} ${["doctors", "doctors-import"].includes(activeView) ? "active" : ""}`}
                    type="button"
                    onClick={() => openView("doctors")}
                  >
                    <MenuIcon name="doctor" />
                    <p>Medici</p>
                  </button>
                </li>
                <li className="nav-item menu-order-health">
                  <button
                    className={`nav-link w-100 ${!canViewPage("patients") ? "d-none" : ""} ${activeView === "patients" ? "active" : ""}`}
                    type="button"
                    onClick={() => openView("patients")}
                  >
                    <MenuIcon name="patient" />
                    <p>Pazienti</p>
                  </button>
                </li>
                </>
              )}
              {["Presidente", "CAS", "GVP"].includes(user.role) && canViewPage("hospitality") && <li className="nav-item menu-order-health">
                <button className={`nav-link w-100 ${activeView === "hospitality" ? "active" : ""}`} type="button" onClick={() => openView("hospitality")}>
                  <MenuIcon name="hospitality" />
                  <p>Ospitalità</p>
                </button>
              </li>}
            </>}</ul>
          </nav>
        </div>
      </aside>
      <button
        className="sidebar-overlay"
        type="button"
        aria-label="Chiudi il menu"
        aria-hidden={!sidebarOpen}
        tabIndex={sidebarOpen ? 0 : -1}
        onClick={() => setSidebarOpen(false)}
      />

      <main className="app-main" aria-label="Contenuto principale">
        {linkNotice && <div className="alert alert-info m-3" role="status">{linkNotice}{incomingLink && <button className="btn btn-outline-primary btn-sm ms-2" type="button" onClick={() => setLinkRetry(value => value + 1)}>Apri collegamento</button>}</div>}
        {user.role === 'GVP' && activeView === 'gvp-more' ? <GvpMore user={user} onOpen={openView} /> : user.role === 'SM' && !canViewPage(activeView) ? (
          <MinistryServantLanding hasPermissions={MANAGEABLE_PAGES.some(([page]) => canViewPage(page))} />
        ) : pageLoading ? <PageLoader /> : activeView === "home" && user.role === "Admin" ? (
          <AdminDashboard accessLogs={accessLogs} users={users} />
        ) : activeView === "admin-tools" && user.role === "Admin" ? (
          <AdminTools users={users} loading={!adminSubscriptions.directoryReady} />
        ) : ["admin-messages", "admin-feedback"].includes(activeView) && user.role === "Admin" ? (
          <AdminCommunicationsPage key={activeView} mode={activeView === "admin-feedback" ? "feedback" : "messages"} messages={loginMessages} users={users} />
        ) : activeView === "support" && canViewPage("support") ? (
          <SupportRequests requests={supportRequests} currentUser={user} loading={user.role === "Admin" && !adminSubscriptions.supportReady} />
        ) : activeView === "donations" && canViewPage("donations") && ["Presidente", "CAS", "GVP"].includes(user.role) ? (
          <Donations />
        ) : activeView === "absences" && canViewPage("absences") && ["Presidente", "CAS", "GVP"].includes(user.role) ? (
          <Absences absences={absences} users={users} currentUser={user} />
        ) : activeView === "settings" ? (
          <Settings currentUser={user} theme={theme} onToggleTheme={onToggleTheme} fontSize={fontSize} onFontSizeChange={onFontSizeChange} highContrast={highContrast} onToggleHighContrast={onToggleHighContrast} boldText={boldText} onToggleBoldText={onToggleBoldText} pushNotifications={pushNotifications} />
        ) : activeView === "manual" && canViewPage("manual") ? (
          <UserManual currentUser={user} onOpenView={openView} />
        ) : activeView === "updates" ? (
          <Updates currentUser={user} />
        ) : activeView === "info" ? (
          <Info />
        ) : activeView === "notifications" ? (
          <Notifications notifications={notifications} />
        ) : activeView === "useful-files" && presidentId && canViewPage("useful-files") ? (
          <UsefulFiles files={usefulFiles} currentUser={user} />
        ) : activeView === "profile" && canViewPage("profile") ? (
          <Profile currentUser={user} hospitals={hospitals} />
        ) : activeView === "calendar" && canViewPage("calendar") ? (
          <Calendar
            presentations={presentations}
            patients={patients}
            doctors={doctors}
            users={users}
            invitedEvents={events}
            absences={absences}
            currentUser={user}
            presidentId={presidentId}
          />
        ) : activeView === "events" && presidentId && canViewPage("events") ? (
          <Events events={events} users={users} currentUser={user} presidentId={presidentId} openTarget={!pageLoading && incomingLink?.view === "events" ? incomingLink : null} onTargetHandled={finishIncomingLink} />
        ) : activeView === "users" && user.role === "Admin" ? (
          <Users
            users={users}
            setUsers={setUsers}
            hospitals={hospitals}
            manager={user}
          />
        ) : activeView === "permissions" && presidentId && canViewPage("permissions") ? (
          <Permissions users={users} presidentId={presidentId} canEdit={canEditPage("permissions")} canManagePresident={["CAS", "Presidente"].includes(user.role)} />
        ) : activeView === "hospitals" && presidentId && canViewPage("hospitals") ? (
          <Hospitals
            hospitals={hospitals}
            setHospitals={setHospitals}
            departmentTemplates={departments}
            doctors={doctors}
            users={users}
            presidentId={presidentId}
            readOnly={!canEditPage("hospitals")}
          />
        ) : activeView === "departments" && presidentId && canViewPage("departments") ? (
          <Departments
            onImportExcel={() => openView("departments-import")}
            departments={departments}
            setDepartments={setDepartments}
            hospitals={hospitals}
            presidentId={presidentId}
            readOnly={!canEditPage("departments")}
          />
        ) : activeView === "departments-import" && presidentId && canViewPage("departments") ? (
          <DepartmentExcelImport key={presidentId} departments={departments} presidentId={presidentId} canImport={canEditPage("departments")} onBack={() => openView("departments")} />
        ) : activeView === "doctors-import" && presidentId && canViewPage("doctors-import") ? (
          <DoctorExcelImport key={`${user.id}:${presidentId}`} userId={user.id} hospitals={hospitals} doctors={doctors} presidentId={presidentId} canImport={canEditPage("doctors-import")} onBack={() => openView("doctors")} />
        ) : activeView === "doctors" && presidentId && canViewPage("doctors") ? (
          <Doctors
            users={users}
            doctors={doctors}
            setDoctors={setDoctors}
            hospitals={hospitals}
            presidentId={presidentId}
            currentUser={user}
            onImportExcel={() => openView("doctors-import")}
            canImportExcel={canViewPage("doctors-import")}
            readOnly={!canEditPage("doctors")}
          />
        ) : ["patients", "follow-up", "patient-gvp-sharing"].includes(activeView) && presidentId && canViewPage(activeView) ? (
          <Patients
            key={activeView}
            openTarget={incomingLink?.view === "patients" && patientLinkReady(user, patientVault.getState()) ? incomingLink : null}
            onTargetHandled={finishIncomingLink}
            simplifiedGvp={compactGvp}
            onNavigate={openView}
            openSharingOnLoad={activeView === 'patient-gvp-sharing'}
            followUpOnly={activeView === "follow-up"}
            patients={patients}
            setPatients={setPatients}
            doctors={doctors}
            hospitals={hospitals}
            users={users}
            currentUser={user}
            presidentId={presidentId}
            absences={absences}
            notifications={notifications}
          />
        ) : activeView === "hospitality" && presidentId && canViewPage("hospitality") ? (
          <Hospitality offers={hospitalityOffers} setOffers={setHospitalityOffers} presidentId={presidentId} readOnly={!canEditPage("hospitality")} />
        ) : activeView === "backups" && presidentId && canViewPage("backups") ? (
          <Backups key={`${presidentId}:${user.id}`} currentUser={user} presidentId={presidentId} />
        ) : activeView === "reports" && presidentId && canViewPage("reports") ? (
          <Reports users={users} currentUser={user} presidentId={presidentId} />
        ) : activeView === "patient-reports" && presidentId && canViewPage("patient-reports") ? (
          <PatientReports patients={patients} hospitals={hospitals} users={users} currentUser={user} presidentId={presidentId} />
        ) : activeView === "presentation-reports" && presidentId && canViewPage("presentation-reports") ? (
          <PresentationReports presentations={presentations} presidentId={presidentId} />
        ) : activeView === "annual-report" && presidentId && (user.role === "Presidente" || (user.role === "CAS" && user.isSecretary)) ? (
          <AnnualReport doctors={doctors} hospitals={hospitals} presentations={presentations} users={users} currentUser={user} presidentId={presidentId} />
        ) : activeView === "presentations" && presidentId && canViewPage("presentations") ? (
          <Presentations
            readOnly={!canEditPage("presentations")}
            presentations={presentations}
            setPresentations={setPresentations}
            currentUser={user}
            presidentId={presidentId}
          />
        ) : activeView === "cas" && canViewPage("cas") && (["Presidente", "CAS", "GVP", "SM"].includes(user.role)) ? (
          <Users
            users={users}
            setUsers={setUsers}
            hospitals={hospitals}
            manager={user}
            managedRole="CAS"
            doctors={doctors}
          />
        ) : activeView === "gvp" && canViewPage("gvp") && ["Presidente", "CAS", "GVP", "SM"].includes(user.role) ? (
          <Users
            users={users}
            setUsers={setUsers}
            hospitals={hospitals}
            manager={user}
            managedRole="GVP"
          />
        ) : activeView === 'sm' && user.role !== 'Admin' && canViewPage('sm') ? (
          <Users users={users} setUsers={setUsers} manager={user} managedRole="SM" />
        ) : user.role === 'SM' ? (
          <MinistryServantLanding hasPermissions={MANAGEABLE_PAGES.some(([page]) => canViewPage(page))} />
        ) : (
          <div className="app-content home-welcome">
            <div className="home-welcome-inner">
              <img
                className="home-welcome-logo"
                src="/images/hlc-scheduler-logo-optimized-2.0-lightgray.jpg"
                alt="HLC Scheduler"
                width="900"
                height="900"
                decoding="sync"
                loading="eager"
                fetchPriority="high"
              />
              <h1>HLC Scheduler</h1>
              <p>Benvenuto, {user.firstName || user.username}</p>
              <p className="text-secondary">Accedi rapidamente alle attività, alle scadenze e alle informazioni principali.</p>
            </div>
          </div>
        )}
        {!pageLoading && (!compactGvp || activeView !== 'patients') && (user.role !== "SM" || canViewPage(activeView)) && <PageInfo key={`page-info-${activeView}`} activeView={activeView} />}
      </main>
      {compactGvp && <GvpNavigation user={user} activeView={activeView} onOpen={openView} />}

      <footer className="app-footer">
        <strong>HLC Scheduler</strong>
        <span className="float-end d-none d-sm-inline">Pannello amministrativo</span>
      </footer>
    </div>
  );
};

import { browserPreferences, matchesMedia } from '../browserPreferences.js';
import { browserSession } from '../browserSession.js';
import { updateAppBadge } from '../serviceWorker.js';
import { loadWorkspace } from '../workspaceLoader.js';
import { AppErrorBoundary } from './AppErrorBoundary.js';
import { Meteor } from "meteor/meteor";
import { Accounts } from "meteor/accounts-base";
import { useTracker } from "meteor/react-meteor-data";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Login } from "./Login.js";
import {
  AccessLogsCollection,
  LoginMessagesCollection,
  AbsencesCollection,
  DepartmentsCollection,
  DoctorsCollection,
  EventsCollection,
  HospitalsCollection,
  HospitalityOffersCollection,
  NotificationsCollection,
  PatientNotificationsCollection,
  PatientsCollection,
  PresentationsCollection,
  SupportRequestsCollection,
  UsefulFilesCollection,
} from "/imports/api/links";
import { usePushNotifications } from "./usePushNotifications.js";
import { ConfirmDialogHost } from "./ConfirmDialog.js";

const Workspace = lazy(() => loadWorkspace());
const workspaceLoading = <main className="hlc-startup-page"><section className="hlc-startup-card" role="status" aria-live="polite"><h1>Apertura del gestionale</h1><p>Caricamento dell’area di lavoro. Attendi qualche istante.</p></section></main>;

const toClientRecord = ({ _id, profile, ...record }) => ({
  id: _id,
  ...record,
  ...(profile || {}),
});

const callServer = (method, ...args) => {
  Meteor.call(method, ...args, (error) => {
    if (error) {
      globalThis.alert(error.reason || "Impossibile salvare i dati.");
    }
  });
};

export const App = () => {
  const startupComplete = true;
  const [impersonation, setImpersonation] = useState(() => {
    try { return JSON.parse(browserSession.getItem("hlc-impersonation") || "null"); } catch { return null; }
  });
  const [impersonationBannerOpen, setImpersonationBannerOpen] = useState(false);
  const [loginMessagesToShow, setLoginMessagesToShow] = useState([]);
  const [loginMessageIndex, setLoginMessageIndex] = useState(0);
  const loginMessagesShownUserRef = useRef("");
  const [theme, setTheme] = useState(() => {
    const savedTheme = browserPreferences.getItem("hlc-theme");
    if (savedTheme === "light" || savedTheme === "dark") return savedTheme;
    return matchesMedia("(prefers-color-scheme: dark)") ? "dark" : "light";
  });
  const [fontSize, setFontSize] = useState(() => {
    const savedFontSize = browserPreferences.getItem("hlc-font-size");
    return ["xsmall", "small", "normal", "large", "xlarge"].includes(savedFontSize)
      ? savedFontSize
      : "normal";
  });
  const [highContrast, setHighContrast] = useState(
    () => browserPreferences.getItem("hlc-high-contrast") === "true",
  );
  const [boldText, setBoldText] = useState(
    () => browserPreferences.getItem("hlc-bold-text") === "true",
  );

  useEffect(() => {
    const syncImpersonation = () => {
      try { setImpersonation(JSON.parse(browserSession.getItem("hlc-impersonation") || "null")); } catch { setImpersonation(null); }
    };
    globalThis.addEventListener("hlc-impersonation-changed", syncImpersonation);
    return () => globalThis.removeEventListener("hlc-impersonation-changed", syncImpersonation);
  }, []);

  useEffect(() => {
    const getOpenModalShells = () => [...document.querySelectorAll(".entity-modal-shell:not(.d-none), .login-message-shell, dialog.patient-phone-delete-dialog[open]")];
    let openModalCount = getOpenModalShells().length;
    let closingFromHistory = false;
    let ignoringHistoryEvent = false;

    if (typeof MutationObserver !== 'function') return undefined;
    const observer = new MutationObserver(() => {
      const nextOpenModalCount = getOpenModalShells().length;
      if (nextOpenModalCount > openModalCount) {
        for (let index = openModalCount; index < nextOpenModalCount; index += 1) {
          globalThis.history?.pushState({ ...(globalThis.history.state || {}), hlcOverlay: true }, "");
        }
      } else if (nextOpenModalCount < openModalCount) {
        if (closingFromHistory) {
          closingFromHistory = false;
        } else if (globalThis.history?.state?.hlcOverlay) {
          ignoringHistoryEvent = true;
          globalThis.history.back();
        }
      }
      openModalCount = nextOpenModalCount;
    });

    const handleModalHistory = () => {
      if (ignoringHistoryEvent) {
        ignoringHistoryEvent = false;
        return;
      }
      const openShells = getOpenModalShells();
      const topShell = openShells.at(-1);
      if (!topShell) return;
      const closeButton = topShell.querySelector(".btn-close, .login-message-close, [aria-label^='Chiudi'], [aria-label^='Annulla']");
      if (closeButton) {
        closingFromHistory = true;
        closeButton.click();
      }
    };

    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "open"] });
    globalThis.addEventListener("popstate", handleModalHistory);
    return () => {
      observer.disconnect();
      globalThis.removeEventListener("popstate", handleModalHistory);
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = "it";
    browserPreferences.removeItem("hlc-language");
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-bs-theme", theme);
    document.body.setAttribute("data-bs-theme", theme);
    document.documentElement.lang = "it";
    browserPreferences.removeItem("hlc-language");
    browserPreferences.setItem("hlc-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute("data-app-font-size", fontSize);
    browserPreferences.setItem("hlc-font-size", fontSize);
  }, [fontSize]);

  useEffect(() => {
    document.documentElement.setAttribute("data-high-contrast", String(highContrast));
    browserPreferences.setItem("hlc-high-contrast", String(highContrast));
  }, [highContrast]);

  useEffect(() => {
    document.documentElement.setAttribute("data-bold-text", String(boldText));
    browserPreferences.setItem("hlc-bold-text", String(boldText));
  }, [boldText]);


  const toggleTheme = () => {
    setTheme((current) => current === "dark" ? "light" : "dark");
  };

  const { ready, user, users, hospitals, hospitalityOffers, departments, doctors, patients, presentations, events, supportRequests, notifications, usefulFiles, absences, accessLogs, loginMessages } = useTracker(() => {
    const account = Meteor.user();
    const isAdmin = account?.profile?.role === "Admin";
    const notificationSubscription = isAdmin ? null : Meteor.subscribe("hlc-notifications");
    const loginMessagesSubscription = isAdmin ? null : Meteor.subscribe("hlc-login-messages");

    return {
      ready: (!notificationSubscription || notificationSubscription.ready()) && (!loginMessagesSubscription || loginMessagesSubscription.ready()),
      user: account ? toClientRecord(account) : null,
      users: Meteor.users.find({}, { sort: { username: 1 } }).fetch().map(toClientRecord),
      hospitals: HospitalsCollection.find().fetch().map(toClientRecord),
      hospitalityOffers: HospitalityOffersCollection.find({}, { sort: { hostName: 1 } }).fetch().map(toClientRecord),
      departments: DepartmentsCollection.find({}, { sort: { name: 1 } }).fetch().map(toClientRecord),
      doctors: DoctorsCollection.find().fetch().map(toClientRecord),
      patients: PatientsCollection.find().fetch().map(toClientRecord),
      presentations: PresentationsCollection.find().fetch().map(toClientRecord),
      events: EventsCollection.find({}, { sort: { startsAt: 1 } }).fetch().map(toClientRecord),
      supportRequests: SupportRequestsCollection.find({}, { sort: { createdAt: -1 } }).fetch().map(toClientRecord),
      notifications: [...NotificationsCollection.find().fetch(),...PatientNotificationsCollection.find().fetch()].sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).map((item) => ({
        ...item,
        id: item._id,
      })),
      usefulFiles: UsefulFilesCollection.find({}, { sort: { createdAt: -1 } }).fetch().map(toClientRecord),
      absences: AbsencesCollection.find({}, { sort: { startDate: 1 } }).fetch().map(toClientRecord),
      accessLogs: AccessLogsCollection.find({}, { sort: { createdAt: -1 } }).fetch().map(toClientRecord),
      loginMessages: LoginMessagesCollection.find({}, { sort: { startDate: 1, createdAt: 1 } }).fetch().map(toClientRecord),
    };
  }, []);

  useEffect(() => {
    if (!impersonation || user?.role !== "Admin") return;
    browserSession.removeItem("hlc-impersonation");
    setImpersonation(null);
  }, [impersonation, user?.role]);

  useEffect(() => {
    if (!impersonation || !user?.id || user.role === "Admin") return;
    if (!impersonation.sessionToken) {
      browserSession.removeItem("hlc-impersonation");
      setImpersonation(null);
      return;
    }
    Meteor.call("hlc.getImpersonationStatus", impersonation.sessionToken, (error, isActive) => {
      if (!error && isActive) return;
      browserSession.removeItem("hlc-impersonation");
      setImpersonation(null);
      setImpersonationBannerOpen(false);
    });
  }, [impersonation?.sessionToken, user?.id, user?.role]);

  useEffect(() => {
    if (!user?.id || user.role === "Admin") return;
    const trackingKey = `hlc-access-session:${user.id}`;
    if (browserSession.getItem(trackingKey)) return;
    browserSession.setItem(trackingKey, "tracked");
    Meteor.call("hlc.trackAccess");
  }, [user?.id]);

  useEffect(() => {
    if (!ready) return;
    if (!user?.id) {
      loginMessagesShownUserRef.current = "";
      return;
    }
    if (loginMessagesShownUserRef.current === user.id) return;
    loginMessagesShownUserRef.current = user.id;
    if (!["Presidente", "CAS", "GVP"].includes(user.role)) return;
    const today = new Date().toISOString().slice(0, 10);
    const activeMessages = loginMessages.filter((message) => message.startDate <= today && message.endDate >= today);
    setLoginMessagesToShow(activeMessages);
    setLoginMessageIndex(0);
  }, [ready, user?.id, user?.role, loginMessages]);

  useEffect(() => {
    if (loginMessagesToShow.length === 0) return;
    const availableIds = new Set(loginMessages.map((message) => message.id));
    setLoginMessagesToShow((current) => current.filter((message) => availableIds.has(message.id)));
  }, [loginMessages]);

  useEffect(() => {
    if (loginMessageIndex < loginMessagesToShow.length) return;
    setLoginMessageIndex(Math.max(0, loginMessagesToShow.length - 1));
  }, [loginMessageIndex, loginMessagesToShow.length]);

  const pushNotifications = usePushNotifications(user?.id);

  const logout = async () => {
    try {
      await pushNotifications.detach();
    } finally {
      Meteor.logout();
    }
  };

  useEffect(() => {
    const unreadCount = user?.id
      ? notifications.filter((notification) => !notification.readAt).length
      : 0;
    void updateAppBadge(unreadCount);
  }, [notifications, user?.id]);


  const makeSetter = (kind, current) => (update, options = {}) => {
    const next = typeof update === "function" ? update(current) : update;
    const currentById = new Map(current.map((record) => [record.id, record]));
    const nextIds = new Set(next.map((record) => record.id));
    const upserts = next.filter((record) =>
      !currentById.has(record.id) || JSON.stringify(currentById.get(record.id)) !== JSON.stringify(record),
    );
    const removedIds = current.filter((record) => !nextIds.has(record.id)).map((record) => record.id);
    if (kind === "patients") {
      return Meteor.callAsync("hlc.applyPatientChanges", { upserts, removedIds }).catch(error => {
        if (options.onError?.(error) === true) return false;
        globalThis.alert(error.reason || error.message || "Impossibile salvare i dati.");
        return false;
      });
    } else {
      callServer("hlc.applyRecordChanges", kind, { upserts, removedIds });
    }
  };
  const setUsers = (update) => {
    const next = typeof update === "function" ? update(users) : update;
    return Meteor.callAsync("hlc.syncUsers", next);
  };
  const setPresentations = (update) => {
    const next = typeof update === "function" ? update(presentations) : update;
    const organizationId = user?.role === "Presidente"
      ? (user.presidentId || user.id)
      : user?.presidentId || user?.associationId || "";
    const writableRecords = user?.role === "Admin"
      ? next
      : next.filter((record) => record.presidentId === organizationId);
    const currentById = new Map(presentations.map((record) => [record.id, record]));
    const nextIds = new Set(writableRecords.map((record) => record.id));
    const upserts = writableRecords.filter((record) =>
      !currentById.has(record.id) || JSON.stringify(currentById.get(record.id)) !== JSON.stringify(record),
    );
    const removedIds = presentations.filter((record) => !nextIds.has(record.id)).map((record) => record.id);
    callServer("hlc.applyRecordChanges", "presentations", { upserts, removedIds });
  };

  const stopImpersonation = () => {
    Meteor.call("hlc.stopImpersonation", impersonation?.sessionToken, (error, result) => {
      if (error) {
        globalThis.alert(error.reason || "Impossibile tornare all’account Admin.");
        return;
      }
      Accounts.callLoginMethod({
        methodArguments: [{ hlcImpersonationToken: result?.restoreToken }],
        userCallback: (loginError) => {
          if (loginError) {
            globalThis.alert(loginError.reason || "Impossibile tornare all’account Admin.");
            return;
          }
          browserSession.removeItem("hlc-impersonation");
          setImpersonation(null);
          setImpersonationBannerOpen(false);
        },
      });
    });
  };

  const currentLoginMessage = loginMessagesToShow[loginMessageIndex];
  const closeCurrentLoginMessage = () => {
    if (loginMessageIndex < loginMessagesToShow.length - 1) {
      setLoginMessageIndex((current) => current + 1);
      return;
    }
    setLoginMessagesToShow([]);
    setLoginMessageIndex(0);
  };

  if (user?.disabled) {
    Meteor.logout();
    return null;
  }

  return <>{!startupComplete && startupLoader}<ConfirmDialogHost />{currentLoginMessage && <><div className="login-message-backdrop" /><div className="login-message-shell" role="dialog" aria-modal="true" aria-labelledby="login-message-title"><section className="login-message-card"><button className="login-message-close" type="button" aria-label={loginMessageIndex < loginMessagesToShow.length - 1 ? "Mostra il messaggio successivo" : "Chiudi il messaggio"} onClick={closeCurrentLoginMessage}><span aria-hidden="true">×</span></button><header className="login-message-header"><img className="login-message-logo" src="/images/hlc-scheduler-logo-optimized-2.0-lightgray.jpg" alt="HLC Scheduler" /><div><span className="login-message-eyebrow">Comunicazione amministratore</span><h2 id="login-message-title">Messaggio importante</h2></div></header><div className="login-message-divider" /><p className="login-message-text">{currentLoginMessage.text}</p><footer className="login-message-footer"><span>HLC Scheduler</span><span>{loginMessagesToShow.length > 1 ? `Messaggio ${loginMessageIndex + 1} di ${loginMessagesToShow.length}` : "Comunicazione di servizio"}</span></footer></section></div></>}{impersonation && <><button className={`impersonation-trigger ${impersonationBannerOpen ? "is-hidden" : ""}`} type="button" aria-label="Apri modalità assistenza" aria-expanded={impersonationBannerOpen} onClick={() => setImpersonationBannerOpen(true)}><span aria-hidden="true">A</span></button><div className={`impersonation-banner ${impersonationBannerOpen ? "is-open" : ""}`} role="status"><span><strong>Modalità assistenza</strong> — Stai operando come {impersonation.targetUsername}</span><div className="impersonation-banner-actions"><button className="btn btn-outline-light btn-sm" type="button" onClick={() => setImpersonationBannerOpen(false)}>Chiudi</button><button className="btn btn-light btn-sm" type="button" onClick={stopImpersonation}>Torna ad Admin</button></div></div></>}{user ? (
    <AppErrorBoundary key={user.id} onExit={() => Meteor.logout()}><Suspense fallback={workspaceLoading}><Workspace
      user={user}
      users={users}
      setUsers={setUsers}
      hospitals={hospitals}
      setHospitals={makeSetter("hospitals", hospitals)}
      hospitalityOffers={hospitalityOffers}
      setHospitalityOffers={makeSetter("hospitality", hospitalityOffers)}
      departments={departments}
      setDepartments={makeSetter("departments", departments)}
      doctors={doctors}
      setDoctors={makeSetter("doctors", doctors)}
      patients={patients}
      setPatients={makeSetter("patients", patients)}
      presentations={presentations}
      setPresentations={setPresentations}
      events={events}
      supportRequests={supportRequests}
      notifications={notifications}
      usefulFiles={usefulFiles}
      absences={absences}
      accessLogs={accessLogs}
      loginMessages={loginMessages}
      pushNotifications={pushNotifications}
      theme={theme}
      onToggleTheme={toggleTheme}
      fontSize={fontSize}
      onFontSizeChange={setFontSize}
      highContrast={highContrast}
      onToggleHighContrast={() => setHighContrast((current) => !current)}
      boldText={boldText}
      onToggleBoldText={() => setBoldText((current) => !current)}
      onLogout={logout}
    /></Suspense></AppErrorBoundary>
  ) : (
    <Login theme={theme} onToggleTheme={toggleTheme} />
  )}</>;
};

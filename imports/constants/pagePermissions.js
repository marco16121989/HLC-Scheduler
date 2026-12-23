export const MANAGEABLE_PAGES = [
  ["patients", "Pazienti"],
  ["events", "Eventi"], ["useful-files", "File utili"],
  ["cas", "CAS"], ["gvp", "GVP"],
  ["sm", "Servitori di ministero"],
  ["hospitals", "Ospedali"], ["departments", "Reparti"], ["doctors", "Medici"],
  ["doctors-import", "Importazione Medici Exel"],
  ["presentations", "Presentazioni"],
  ["reports", "Report"],
  ["hospitality", "Ospitalità"],
  ["patient-gvp-sharing", "Condivisione info pazienti con GVP"],
  ["permissions", "Permessi"],
];

export const roleLabel = role => role === 'SM' ? 'Servitore di ministero' : role;
export const ministryServantPageAllowed = pageId => MANAGEABLE_PAGES.some(([id]) => id === pageId) &&
  !['patients', 'reports', 'patient-gvp-sharing'].includes(pageId);

export const getPagePermission = (user, pageId) => {
  if (user?.role === 'SM') {
    const page = pageId === 'departments-import' ? 'departments' : pageId;
    if (!ministryServantPageAllowed(page)) return { view: false, edit: false };
    const configured = user.pagePermissions?.[page];
    const view = Boolean(configured?.view);
    return { view, edit: view && Boolean(configured?.edit) };
  }
  if (pageId === "backups") {
    const view = ["Presidente", "CAS"].includes(user?.role);
    return { view, edit: user?.role === "Presidente" && getPagePermission(user, "patients").edit };
  }
  if (pageId === "departments-import") return getPagePermission(user, "departments");
  if (pageId === "manual") return { view: ["Presidente", "CAS", "GVP"].includes(user?.role), edit: false };
  if (pageId === "follow-up") return { view: ["Presidente", "CAS"].includes(user?.role), edit: false };
  if (user?.role === "Admin") return { view: true, edit: true };
  if (pageId === "reports") {
    const eligible = ["Presidente", "CAS", "GVP"].includes(user?.role);
    const configured = user?.pagePermissions?.reports;
    return { view: eligible && (configured ? Boolean(configured.view) : true), edit: false };
  }
  if (user?.role === "Presidente" && pageId === "permissions") return { view: true, edit: true };
  if (["calendar", "profile", "absences", "donations"].includes(pageId)) return { view: true, edit: true };
  if (pageId === "annual-report") {
    const view = user?.role === "Presidente" || (user?.role === "CAS" && Boolean(user?.isSecretary));
    return { view, edit: view };
  }
  if (pageId === "support") {
    const view = user?.role === "CAS";
    return { view, edit: view };
  }
  if (pageId === "patients") {
    if (user?.role === "Presidente") {
      const configured = user?.pagePermissions?.patients;
      return configured
        ? { view: Boolean(configured.view), edit: Boolean(configured.view && configured.edit) }
        : { view: true, edit: true };
    }
    const view = ["CAS", "GVP"].includes(user?.role);
    return { view, edit: user?.role === "CAS" };
  }
  if (pageId === "presentations") {
    const view = ["Presidente", "CAS"].includes(user?.role);
    const configured = user?.pagePermissions?.presentations;
    return configured
      ? { view: view && Boolean(configured.view), edit: view && Boolean(configured.view && configured.edit) }
      : { view, edit: view };
  }
  if (["patient-reports", "presentation-reports"].includes(pageId)) {
    const view = user?.role === "CAS";
    return { view, edit: pageId === "presentations" && view };
  }
  const configured = user?.pagePermissions?.[pageId];
  if (user?.role === "GVP" && ["events", "useful-files"].includes(pageId)) {
    return configured
      ? { view: Boolean(configured.view), edit: Boolean(configured.view && configured.edit) }
      : { view: true, edit: false };
  }
  if (configured) return { view: Boolean(configured.view), edit: Boolean(configured.view && configured.edit) };
  if (pageId === "doctors-import") {
    const view = user?.role === "Presidente" || (user?.role === "CAS" && Boolean(user?.isSecretary));
    return { view, edit: view };
  }
  const defaults = {
    Presidente: new Set(MANAGEABLE_PAGES.map(([pageId]) => pageId)),
    CAS: new Set(["calendar", "events", "absences", "useful-files", "profile", "support", "donations", "cas", "gvp", "hospitals", "departments", "doctors", "patients", "presentations", "patient-reports", "presentation-reports"]),
    GVP: new Set(["calendar", "events", "absences", "useful-files", "profile", "donations", "hospitals", "doctors", "patients"]),
  };
  const view = Boolean(defaults[user?.role]?.has(pageId));
  const readOnlyDefaults = (user?.role === "GVP" && ["hospitals", "doctors", "patients"].includes(pageId)) ||
    (user?.role === "CAS" && ["cas", "gvp"].includes(pageId));
  return { view, edit: view && !readOnlyDefaults };
};

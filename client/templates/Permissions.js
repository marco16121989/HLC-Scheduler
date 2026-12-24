import { useEffect, useRef, useState } from "react";
import { Meteor } from "meteor/meteor";
import { MANAGEABLE_PAGES, getPagePermission, ministryServantPageAllowed } from "/imports/constants/pagePermissions";
import { CasRoleBadge, formatCasUserLabel } from "./CasRoleBadge.js";
import { confirmAction } from "./ConfirmDialog.js";

const PERMISSION_DESCRIPTIONS = {
  sm: {view:"Consente di consultare i servitori di ministero dell’organizzazione.",edit:"Consente di creare e gestire i servitori di ministero. Le abilitazioni si assegnano separatamente da Permessi."},
  reports: {
    view: "Consente di consultare il totale dei pazienti e i grafici relativi a dimessi, deceduti e trasferiti, con filtro per anno di accesso.",
    edit: "I report sono calcolati dai dati registrati e sono disponibili in sola lettura.",
  },
  presentations: {
    view: "Consente di consultare le presentazioni del CAS, aprirne i dettagli e il PDF HLC-33-I.",
    edit: "Consente anche di creare, modificare ed eliminare le presentazioni.",
  },
  patients: {
    view: "Il Presidente può sempre consultare i pazienti della propria organizzazione.",
    edit: "Consente di inserire, modificare ed eliminare i pazienti. Disattivando questo permesso il Presidente può solo consultarli.",
  },
  events: {
    view: "Consente di vedere gli eventi disponibili, aprirne i dettagli e, quando invitati, accettare o rifiutare l’invito.",
    edit: "Consente anche di creare eventi e gestire quelli creati, compresi invitati e informazioni dell’evento.",
  },
  "useful-files": {
    view: "Consente di consultare, aprire e scaricare i file utili dell’organizzazione.",
    edit: "Consente anche di caricare nuovi file e di eliminare quelli caricati personalmente.",
  },
  cas: {
    view: "Consente di consultare l’elenco dei CAS e le relative informazioni e associazioni.",
    edit: "Consente anche di inserire e modificare gli account CAS autorizzati.",
  },
  gvp: {
    view: "Consente di consultare l’elenco dei GVP, i contatti e le associazioni con CAS, ospedali e reparti.",
    edit: "Consente anche di inserire e modificare gli account GVP e le loro associazioni.",
  },
  hospitals: {
    view: "Consente di consultare gli ospedali, i loro dati e l’elenco dei reparti collegati.",
    edit: "Consente anche di inserire, modificare ed eliminare ospedali e di gestirne i reparti.",
  },
  departments: {
    view: "Consente di consultare l’elenco generale dei modelli di reparto.",
    edit: "Consente anche di inserire, rinominare ed eliminare i modelli di reparto non utilizzati.",
  },
  doctors: {
    view: "Consente di consultare l’elenco e la scheda dei medici in sola lettura. Le Note operative restano leggibili e ogni utente può aggiungere note ed eliminare le proprie.",
    edit: "Consente anche di inserire, modificare ed eliminare le anagrafiche dei medici, i contatti e le associazioni con ospedali e reparti.",
  },
  "doctors-import": {
    view: "Mostra il pulsante Importa da Excel nella sezione Medici e consente di aprire la pagina e controllare l’anteprima del file.",
    edit: "Consente di salvare i medici importati da Excel, indipendentemente dal permesso di modifica della sezione Medici.",
  },
  hospitality: {
    view: "Consente di consultare chi offre ospitalità, i contatti, il luogo e le condizioni di disponibilità.",
    edit: "Consente anche di inserire, modificare, disattivare ed eliminare le disponibilità di ospitalità.",
  },
  "patient-gvp-sharing": {
    view: "Mostra nella pagina Pazienti il pulsante per consultare quali informazioni vengono condivise con i GVP, senza poter cambiare i flag.",
    edit: "Consente anche di selezionare le informazioni da condividere e salvare lo schema valido per tutti i pazienti e i GVP assegnati.",
  },
  permissions: {
    view: "Consente di consultare i permessi assegnati agli utenti e ai gruppi, senza poterli cambiare.",
    edit: "Consente anche di modificare e salvare i permessi dei singoli utenti o di tutti i CAS e GVP.",
  },
};

const SearchableUserSelect = ({ presidentUsers = [], casUsers, gvpUsers, smUsers = [], value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef(null);
  const allUsers = [...presidentUsers, ...casUsers, ...gvpUsers, ...smUsers];
  const selectedUser = allUsers.find((user) => user.id === value);
  const selectedLabel = value === "role:CAS"
    ? "Tutti i CAS"
    : value === "role:GVP"
      ? "Tutti i GVP"
      : value === "role:SM" ? "Tutti i servitori di ministero" : selectedUser ? formatCasUserLabel(selectedUser) : "Seleziona un utente o un gruppo";
  const normalizedSearch = search.trim().toLocaleLowerCase("it");
  const filterUsers = (items) => items.filter((user) =>
    !normalizedSearch || (user.username || "").toLocaleLowerCase("it").includes(normalizedSearch));
  const filteredCasUsers = filterUsers(casUsers);
  const filteredGvpUsers = filterUsers(gvpUsers);
  const filteredSmUsers = filterUsers(smUsers);
  const filteredPresidentUsers = filterUsers(presidentUsers);
  const selectValue = (nextValue) => {
    onChange(nextValue);
    setSearch("");
    setOpen(false);
  };

  useEffect(() => {
    const closeOnOutsideClick = (event) => {
      if (!containerRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, []);

  return <div className="dropdown mb-4" ref={containerRef}>
    <button className="form-select text-start" type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((current) => !current)}>{selectedLabel}</button>
    {open && <div className="dropdown-menu show w-100 p-2 shadow" role="listbox">
      <input className="form-control mb-2" type="search" placeholder="Cerca utente per nome" value={search} onChange={(event) => setSearch(event.target.value)} autoFocus />
      <div className="overflow-auto" style={{ maxHeight: "18rem" }}>
        {!normalizedSearch && <>
          <h6 className="dropdown-header">Applica a tutti</h6>
          <button className="dropdown-item" type="button" onClick={() => selectValue("role:SM")}>Tutti i servitori di ministero</button>
          <button className={`dropdown-item ${value === "role:CAS" ? "active" : ""}`} type="button" onClick={() => selectValue("role:CAS")}>Tutti i CAS</button>
          <button className={`dropdown-item ${value === "role:GVP" ? "active" : ""}`} type="button" onClick={() => selectValue("role:GVP")}>Tutti i GVP</button>
        </>}
        {filteredPresidentUsers.length > 0 && <><h6 className="dropdown-header">Presidenti</h6>{filteredPresidentUsers.map((user) => <button className={`dropdown-item ${value === user.id ? "active" : ""}`} type="button" role="option" aria-selected={value === user.id} key={user.id} onClick={() => selectValue(user.id)}><CasRoleBadge user={user} />{user.username}</button>)}</>}
        {filteredCasUsers.length > 0 && <><h6 className="dropdown-header">CAS</h6>{filteredCasUsers.map((user) => <button className={`dropdown-item ${value === user.id ? "active" : ""}`} type="button" role="option" aria-selected={value === user.id} key={user.id} onClick={() => selectValue(user.id)}><CasRoleBadge user={user} />{user.username}</button>)}</>}
        {filteredSmUsers.length > 0 && <><h6 className="dropdown-header">Servitori di ministero</h6>{filteredSmUsers.map(user => <button className="dropdown-item" type="button" role="option" aria-selected={value === user.id} key={user.id} onClick={() => selectValue(user.id)}>{user.username}</button>)}</>}
        {filteredGvpUsers.length > 0 && <><h6 className="dropdown-header">GVP</h6>{filteredGvpUsers.map((user) => <button className={`dropdown-item ${value === user.id ? "active" : ""}`} type="button" role="option" aria-selected={value === user.id} key={user.id} onClick={() => selectValue(user.id)}>{user.username}</button>)}</>}
        {filteredPresidentUsers.length === 0 && filteredCasUsers.length === 0 && filteredGvpUsers.length === 0 && filteredSmUsers.length === 0 && <div className="text-secondary small px-3 py-2">Nessun utente trovato.</div>}
      </div>
    </div>}
  </div>;
};

export const Permissions = ({ users, presidentId, canEdit = false, isAdmin = false, canManagePresident = false }) => {
  const managedUsers = users.filter((user) =>
    (isAdmin && user.role === "Presidente") ||
    (user.role === "Presidente" && (user.presidentId || user.id) === presidentId) ||
    (["CAS", "GVP", "SM"].includes(user.role) && (user.presidentId === presidentId || user.associationId === presidentId)),
  );
  const sortByUsername = (first, second) => (first.username || "").localeCompare(second.username || "", "it", { sensitivity: "base" });
  const presidentUsers = managedUsers.filter((user) => user.role === "Presidente").sort(sortByUsername);
  const casUsers = managedUsers.filter((user) => user.role === "CAS").sort(sortByUsername);
  const smUsers = managedUsers.filter(user => user.role === "SM").sort(sortByUsername);
  const gvpUsers = managedUsers.filter((user) => user.role === "GVP").sort(sortByUsername);
  const [userId, setUserId] = useState("");
  const [permissions, setPermissions] = useState({});
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState("idle");
  const savingRef = useRef(false);
  const [infoPageId, setInfoPageId] = useState("");
  const selectedRole = userId.startsWith("role:") ? userId.slice(5) : "";
  const selectedUser = selectedRole ? { role: selectedRole } : managedUsers.find((user) => user.id === userId);
  const selectedUserIsPresident = selectedUser?.role === "Presidente";
  const selectedPermissionsSnapshot = JSON.stringify(selectedUser?.pagePermissions || {});
  const canEditSelectedUser = canEdit && (!selectedUserIsPresident || isAdmin || canManagePresident);
  const permissionInfo = MANAGEABLE_PAGES.find(([pageId]) => pageId === infoPageId);
  useEffect(() => {
    if (!selectedUser) { setPermissions({}); return; }
    setPermissions(Object.fromEntries(MANAGEABLE_PAGES.map(([pageId]) => [pageId, getPagePermission(selectedUser, pageId)])));
  }, [userId, selectedUser?.role, selectedPermissionsSnapshot]);
  useEffect(() => { setMessage(""); setSaveStatus("idle"); }, [userId]);
  const toggle = (pageId, field) => setPermissions((current) => {
    const next = { ...current[pageId], [field]: !current[pageId]?.[field] };
    if (field === "view" && !next.view) next.edit = false;
    if (field === "edit" && next.edit) next.view = true;
    return { ...current, [pageId]: next };
  });
  const save = async () => {
    if (savingRef.current || !canEditSelectedUser) return;
    savingRef.current = true;
    setSaving(true);
    if (selectedRole) {
      const confirmed = await confirmAction(`Vuoi applicare questi permessi a tutti i ${selectedRole === "SM" ? "servitori di ministero" : selectedRole} dell’organizzazione? Questa operazione sovrascrive anche i permessi personalizzati dei singoli utenti.`, {
        title: "Applica permessi al gruppo", confirmLabel: `Applica a tutti i ${selectedRole === "SM" ? "servitori di ministero" : selectedRole}`, tone: "warning",
      });
      if (!confirmed) {
        savingRef.current = false;
        setSaving(false);
        return;
      }
    }
    setSaveStatus("saving");
    setMessage("Salvataggio dei permessi in corso…");
    const finish = (error) => {
      savingRef.current = false;
      setSaving(false);
      setSaveStatus(error ? "error" : "success");
      setMessage(error ? error.reason || "Impossibile salvare i permessi. Riprova." : selectedRole ? `Permessi applicati a tutti i ${selectedRole === "SM" ? "servitori di ministero" : selectedRole}.` : "Permessi salvati correttamente.");
    };
    try {
      Meteor.call(selectedRole ? "hlc.updateRolePagePermissions" : "hlc.updatePagePermissions", selectedRole || userId, permissions, finish);
    } catch (error) {
      finish(error);
    }
  };
  return <>{permissionInfo && <><button className="entity-modal-backdrop" type="button" aria-label="Chiudi informazioni permesso" onClick={() => setInfoPageId("")} /><div className="entity-modal-shell" role="dialog" aria-modal="true" aria-labelledby="permission-info-title"><section className="card entity-modal-card"><div className="card-header d-flex align-items-center"><h2 className="card-title" id="permission-info-title">Permessi — {permissionInfo[1]}</h2><button className="btn-close ms-auto" type="button" aria-label="Chiudi" onClick={() => setInfoPageId("")} /></div><div className="card-body d-grid gap-3"><section className="border rounded p-3"><h3 className="h6 text-primary">Visualizza</h3><p className="mb-0">{PERMISSION_DESCRIPTIONS[permissionInfo[0]]?.view}</p></section><section className="border rounded p-3"><h3 className="h6 text-primary">Modifica</h3><p className="mb-0">{PERMISSION_DESCRIPTIONS[permissionInfo[0]]?.edit}</p></section></div><div className="card-footer d-flex justify-content-end"><button className="btn btn-outline-secondary" type="button" onClick={() => setInfoPageId("")}>Chiudi</button></div></section></div></>}<div className="app-content-header"><div className="container-fluid"><h1 className="mb-1">Permessi</h1><p className="text-secondary mb-0">Definisci quali sezioni ogni utente può visualizzare e modificare.</p></div></div><div className="app-content"><div className="container-fluid"><section className="card"><div className="card-body">{!canEdit && <div className="alert alert-info py-2">Puoi consultare i permessi, ma non modificarli.</div>}<label className="form-label">Utente o gruppo</label><SearchableUserSelect presidentUsers={presidentUsers} casUsers={casUsers} gvpUsers={gvpUsers} smUsers={smUsers} value={userId} onChange={(nextUserId) => { if (!savingRef.current) setUserId(nextUserId); }} />{selectedUser && <>{selectedUserIsPresident && canManagePresident && <div className="alert alert-info py-2">Il CAS può modificare i permessi del Presidente.</div>}{selectedRole && canEdit && <div className="alert alert-warning py-2">Le modifiche verranno applicate a tutti gli utenti {selectedRole === "SM" ? "Servitori di ministero" : selectedRole} dell’organizzazione, sovrascrivendo anche i permessi personalizzati dei singoli utenti.</div>}<div className="table-responsive"><table className="table align-middle"><thead><tr><th>Sezione</th><th className="text-center">Visualizza</th><th className="text-center">Modifica</th></tr></thead><tbody>{MANAGEABLE_PAGES.filter(([pageId]) => (selectedUser?.role !== "SM" || ministryServantPageAllowed(pageId)) && (pageId !== "patients" || selectedUserIsPresident) && (pageId !== "presentations" || selectedUser?.role !== "GVP")).map(([pageId, label]) => <tr key={pageId}><td><div className="d-flex align-items-center gap-2"><span>{label}</span><button className="btn btn-outline-secondary btn-sm rounded-circle d-inline-flex align-items-center justify-content-center p-0" style={{ width: "1.6rem", height: "1.6rem", flexShrink: 0 }} type="button" aria-label={`Informazioni sui permessi di ${label}`} title="Cosa permettono questi permessi" onClick={() => setInfoPageId(pageId)}><span aria-hidden="true">i</span></button></div></td><td className="text-center"><input className="form-check-input" type="checkbox" checked={Boolean(permissions[pageId]?.view)} disabled={saving || !canEditSelectedUser || (selectedUserIsPresident && pageId === "permissions")} onChange={() => toggle(pageId, "view")} /></td><td className="text-center"><input className="form-check-input" type="checkbox" checked={Boolean(permissions[pageId]?.edit)} disabled={saving || !canEditSelectedUser || pageId === "reports" || (selectedUserIsPresident && pageId === "permissions")} onChange={() => toggle(pageId, "edit")} /></td></tr>)}</tbody></table></div>{message && <div className={`alert mt-3 mb-0 py-2 ${saveStatus === "error" ? "alert-danger" : saveStatus === "success" ? "alert-success" : "alert-info"}`} role={saveStatus === "error" ? "alert" : "status"} aria-live="polite">{message}</div>}{canEditSelectedUser && <div className="d-flex justify-content-end mt-3"><button className="btn btn-primary" type="button" disabled={saving} aria-busy={saving} onClick={save}>{saving ? <><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />Salvataggio…</> : selectedRole ? `Applica a tutti i ${selectedRole === "SM" ? "servitori di ministero" : selectedRole}` : "Salva permessi"}</button></div>}</>}</div></section></div></div></>;
};

import { useEffect, useRef, useState } from "react";
import { Meteor } from "meteor/meteor";
import { useDoctorImportDraft } from "../useDoctorImportDraft.js";
import { confirmAction } from "./ConfirmDialog.js";
import { parseDoctorImportRows, getDoctorImportIssues, getDoctorImportRoleConflicts, buildDoctorImportRecords, normalizeImportValue, rankDoctorImportOptions, importProfessionalRoles, isDoctorImportCellMissing, orderDoctorImportRows } from "/imports/api/doctorExcelImport.js";

export const DoctorExcelImport = ({ onBack, hospitals, doctors, presidentId, userId = Meteor.userId(), canImport = false }) => {
  const savedDraft = useDoctorImportDraft(userId, presidentId);
  const { draft, changeDraft } = savedDraft;
  const rows = draft?.rows || [];
  const order = draft?.order === "alphabetical" ? "alphabetical" : "file";
  const visibleRows = orderDoctorImportRows(rows, order);
  const sheetNames = draft?.workbook.SheetNames || [];
  const sheetName = draft?.sheetName || "";
  const editing = draft?.editing || null;
  const setEditing = update => changeDraft(current => current ? { ...current, editing: typeof update === "function" ? update(current.editing) : update } : current);
  const setRows = update => changeDraft(current => {
    if (!current) return current;
    const nextRows = typeof update === "function" ? update(current.rows) : update;
    return { ...current, rows: nextRows, sheetRows: { ...current.sheetRows, [current.sheetName]: nextRows } };
  });
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importProblems, setImportProblems] = useState(null);
  const readerRef = useRef(null);
  const fileOperationRef = useRef(false);
  const fileInputRef = useRef(null);
  useEffect(() => { if (!draft && fileInputRef.current) fileInputRef.current.value = ""; }, [draft]);
  const fileVersion = useRef(0);
  useEffect(() => () => { fileVersion.current += 1; }, []);
  const visibleHospitals = hospitals.filter((hospital) => hospital.presidentId === presidentId);
  const roleConflicts = getDoctorImportRoleConflicts(rows);
  const getRowIssues = (row) => [
    ...getDoctorImportIssues(row, visibleHospitals, doctors, presidentId),
    ...(roleConflicts.has(row.rowNumber) ? [roleConflicts.get(row.rowNumber)] : []),
  ];
  const unresolvedRows = visibleRows.map(({ row }) => ({ rowNumber: row.rowNumber, name: `${row.lastName} ${row.firstName}`.trim(), issues: getRowIssues(row) })).filter((row) => row.issues.length > 0);
  const unresolvedCount = unresolvedRows.length;

  const parseSheet = (name, workbook, reader) => {
    try {
      const sheet = workbook.Sheets[name];
      const matrix = reader.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false, blankrows: true });
      const firstRow = sheet["!ref"] ? reader.utils.decode_range(sheet["!ref"]).s.r + 1 : 1;
      return { rows: parseDoctorImportRows(matrix, visibleHospitals, firstRow), error: "" };
    } catch (err) { return { rows: [], error: err.message || "Impossibile leggere il foglio." }; }
  };
  const selectSheet = async (name) => {
    const version = ++fileVersion.current;
    setLoading(true);
    try {
      const reader = readerRef.current || await import("xlsx");
      if (version !== fileVersion.current) return;
      readerRef.current = reader;
      const selected = Object.hasOwn(draft.sheetRows, name)
        ? { rows: draft.sheetRows[name], error: draft.sheetErrors?.[name] || "" }
        : parseSheet(name, draft.workbook, reader);
      changeDraft(current => ({ ...current, sheetName: name, rows: selected.rows, editing: null,
        sheetRows: { ...current.sheetRows, [name]: selected.rows }, sheetErrors: { ...current.sheetErrors, [name]: selected.error } }));
      setError(""); setSuccess(""); setImportProblems(null);
    } catch (err) { setError(err.message || "Impossibile aprire il foglio."); }
    finally { if (version === fileVersion.current) setLoading(false); }
  };

  const loadFile = async (event) => {
    const file = event.target.files?.[0];
    // Consente di riselezionare lo stesso file anche dopo aver annullato il modal.
    event.target.value = "";
    if (!file || fileOperationRef.current || saving || !savedDraft.ready) return;
    if (!/\.(xlsx|xls)$/i.test(file.name)) { setError("Seleziona un file .xlsx o .xls."); return; }
    fileOperationRef.current = true;
    const version = ++fileVersion.current;
    setLoading(true);
    try {
      if (draft) {
        const confirmed = await confirmAction(`Il caricamento di «${file.name}» eliminerà la bozza «${draft.fileName}» e le relative correzioni. Vuoi continuare?`, {
          title: "Sostituisci la bozza esistente",
          confirmLabel: "Elimina bozza e carica",
          tone: "warning",
        });
        if (!confirmed || version !== fileVersion.current) return;
      }
      setError(""); setSuccess("");
      const reader = await import("xlsx");
      if (version !== fileVersion.current) return;
      const workbook = reader.read(await file.arrayBuffer(), { type: "array" });
      if (version !== fileVersion.current) return;
      if (!workbook.SheetNames.length) throw new Error("Il file non contiene fogli.");
      const name = workbook.SheetNames[0], selected = parseSheet(name, workbook, reader);
      readerRef.current = reader;
      changeDraft({ version: 1, fileName: file.name, order, workbook, sheetName: name, rows: selected.rows,
        sheetRows: { [name]: selected.rows }, sheetErrors: { [name]: selected.error }, editing: null });
      setImportProblems(null);
    } catch (err) {
      if (version === fileVersion.current) setError(`File non letto: ${err.message || "formato non valido"}`);
    } finally {
      fileOperationRef.current = false;
      if (version === fileVersion.current) setLoading(false);
    }
  };
  const discardDraft = async () => {
    if (!draft || saving || loading || fileOperationRef.current) return;
    if (!await confirmAction("Vuoi eliminare la bozza dell’importazione Excel? I medici già presenti nel gestionale resteranno invariati.", {title:"Elimina bozza",confirmLabel:"Elimina bozza",tone:"danger"})) return;
    changeDraft(null); setImportProblems(null); setError(""); setSuccess("");
  };

  const updateAssociation = (index, field, value) => {
    setError("");
    setRows((current) => current.map((row, rowIndex) => {
      if (rowIndex !== index) return row;
      if (field === "hospitalId") {
        const departments = visibleHospitals.find((hospital) => hospital.id === value)?.departments || [];
        const matches = departments.filter((department) => normalizeImportValue(department.name) === normalizeImportValue(row.departmentName));
        return { ...row, hospitalId: value, departmentId: matches.length === 1 ? matches[0].id : "" };
      }
      return { ...row, [field]: value };
    }));
  };

  const removeRow = (rowNumber) => {
    if (saving || loading || editing) return;
    setRows((current) => current.filter((row) => row.rowNumber !== rowNumber));
    setImportProblems(null);
    setError("");
    setSuccess("");
  };

  const importDoctors = async () => {
    if (!canImport || saving || loading || editing) return;
    setError("");
    setSuccess("");
    if (unresolvedCount > 0) {
      setImportProblems(unresolvedRows);
      return;
    }
    let records;
    try {
      records = buildDoctorImportRecords({ rows, hospitals: visibleHospitals, doctors, presidentId, createId: () => crypto.randomUUID() });
    } catch (err) {
      setImportProblems([{ issues: [err.message || "Controlla i dati del file."] }]);
      return;
    }
    setSaving(true);
    try {
      await Meteor.callAsync("hlc.importDoctors", records);
      setSuccess(`${records.length} ${records.length === 1 ? "medico importato" : "medici importati"}.`);
      changeDraft(current => {
        if (!current) return current;
        const sheetRows = { ...current.sheetRows, [current.sheetName]: [] };
        const completed = current.workbook.SheetNames.every(name => Object.hasOwn(sheetRows, name) && !sheetRows[name].length && !current.sheetErrors?.[name]);
        return completed ? null : { ...current, rows: [], editing: null, sheetRows };
      });
    } catch (err) {
      setError(err.reason || err.message || "Importazione non riuscita.");
    } finally {
      setSaving(false);
    }
  };
  const editingRow = editing ? rows[editing.index] : null;
  const editingHospital = visibleHospitals.find((item) => item.id === editingRow?.hospitalId);
  const editingOptions = !editing ? [] : editing.field === "hospitalId"
    ? rankDoctorImportOptions(visibleHospitals, editingRow.hospitalName)
    : editing.field === "departmentId"
      ? rankDoctorImportOptions(editingHospital?.departments || [], editingRow.departmentName)
      : importProfessionalRoles.map((role) => ({ id: role, name: role }));
  return <>
    <div className="app-content-header">
      <div className="container-fluid">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-3">
          <div>
            <h1 className="mb-1">Importa medici da Excel</h1>
          </div>
          <button className="btn btn-outline-primary" type="button" onClick={onBack}>Torna ai medici</button>
        </div>
      </div>
    </div>
    <div className="app-content">
      <div className="container-fluid">
        {!savedDraft.ready && <p className="text-secondary" role="status">Recupero della bozza…</p>}
        {savedDraft.status === "error" && <div className="alert alert-warning" role="alert"><strong>Bozza non salvata.</strong> {savedDraft.error} Mantieni aperta questa pagina: le modifiche attuali non sono al sicuro dopo un ricaricamento.</div>}
        <figure className="mb-4">
          <a href="/images/doctor-excel-example.svg" target="_blank" rel="noopener noreferrer" aria-label="Apri l’immagine di esempio a dimensione intera">
            <img className="img-fluid w-100" src="/images/doctor-excel-example.svg" width="2040" height="736" alt="Esempio Excel con le colonne Cognome, Nome, Ospedale, Reparto, Professione, Telefono, Email, Note. Ospedale: nome presente nel gestionale. Reparto: nome del reparto dell’ospedale indicato. Professione: Medico, Chirurgo oppure Anestesista. Mario Rossi compare su due righe per Cardiologia e Medicina interna dell’Ospedale San Carlo; Anna Bianchi per Chirurgia dell’Ospedale Maggiore." />
          </a>
        </figure>
        <section className="card" aria-label="Caricamento file Excel">
          <div className="card-body">
            <label className="form-label" htmlFor="doctor-excel-file">Seleziona un file Excel</label>
            <input className="form-control" id="doctor-excel-file" ref={fileInputRef} type="file" accept=".xlsx,.xls" onChange={loadFile} disabled={!savedDraft.ready || loading || saving} />
            {sheetNames.length > 1 && <div className="mt-3"><label className="form-label" htmlFor="doctor-excel-sheet">Foglio</label><select className="form-select" id="doctor-excel-sheet" value={sheetName} onChange={(event) => selectSheet(event.target.value)} disabled={loading || saving}>{sheetNames.map((name) => <option key={name} value={name}>{name}</option>)}</select></div>}
            {loading && <p className="text-secondary mt-3 mb-0" role="status">Lettura del file…</p>}
            {draft?.sheetErrors?.[sheetName] && <div className="alert alert-danger mt-3 mb-0" role="alert">{draft.sheetErrors[sheetName]}</div>}
            {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
            {roleConflicts.size > 0 && <div className="alert alert-danger mt-3 mb-0" role="alert">
              {[...new Set(roleConflicts.values())].map((message) => <div key={message}>{message}</div>)}
            </div>}
            {success && <div className="alert alert-success mt-3 mb-0" role="status">{success}</div>}
          </div>
        </section>
        {rows.length > 0 && <section className="card" aria-labelledby="doctor-import-preview-title">
          <div className="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
            <h2 className="card-title mb-0" id="doctor-import-preview-title">Anteprima</h2>
            <div className="d-flex flex-wrap align-items-center gap-2">
              <label className="small mb-0" htmlFor="doctor-import-order">Ordine righe</label>
              <select id="doctor-import-order" className="form-select form-select-sm w-auto" value={order} disabled={loading || saving || Boolean(editing)} onChange={(event) => changeDraft(current => ({ ...current, order: event.target.value }))}>
                <option value="file">Ordine del file Excel</option>
                <option value="alphabetical">Alfabetico (cognome e nome)</option>
              </select>
            </div>
            <span className="text-secondary small">{rows.length} righe · {unresolvedCount} da sistemare</span>
          </div>
          <div className="card-body">
            <p className="text-secondary small">I numeri di riga corrispondono sempre al file Excel originale, anche scegliendo l’ordine alfabetico.</p>
            <p className="text-secondary small doctor-import-legend"><span><i className="doctor-import-legend-valid" aria-hidden="true" /> Bordo verde: dato valido</span><span><i className="doctor-import-legend-invalid" aria-hidden="true" /> Bordo rosso: dato mancante o incongruente</span><span>I campi facoltativi vuoti non bloccano l’importazione.</span></p>
            <div className="table-responsive doctor-import-table-wrap">
              <table className="table align-middle doctor-import-table">
                <thead><tr>
                  <th scope="col">Riga</th>
                  {rows[0].sourceColumns.map((column) => <th scope="col" key={column.index} title={column.field ? undefined : "Colonna visualizzata, non importata"}>{column.label}</th>)}
                  <th scope="col">Stato</th>
                  <th scope="col">Azioni</th>
                </tr></thead>
                <tbody>{visibleRows.map(({ row, index }) => {
                  const hospital = visibleHospitals.find((item) => item.id === row.hospitalId);
                  const department = hospital?.departments?.find((item) => item.id === row.departmentId);
                  const issues = getRowIssues(row);
                  const missingCount = row.sourceColumns.filter((column) => isDoctorImportCellMissing(row, column)).length;
                  const invalidFields = new Set();
                  if (!hospital) invalidFields.add("hospitalName");
                  if (!department) invalidFields.add("departmentName");
                  if (!importProfessionalRoles.includes(row.professionalRole) || roleConflicts.has(row.rowNumber)) invalidFields.add("professionalRole");
                  if (row.firstName && row.lastName && doctors.some((doctor) => doctor.presidentId === presidentId && normalizeImportValue(doctor.lastName) === normalizeImportValue(row.lastName) && normalizeImportValue(doctor.firstName) === normalizeImportValue(row.firstName))) {
                    invalidFields.add("firstName");
                    invalidFields.add("lastName");
                  }
                  const selectedValue = (label, field, value, text) => <span className="d-flex align-items-center justify-content-between gap-2 w-100">
                    <span>{text}</span>
                    <button type="button" className="btn btn-sm doctor-import-edit-button flex-shrink-0" aria-label={`Modifica ${label.toLowerCase()} per la riga ${row.rowNumber}`} title={`Modifica ${label.toLowerCase()}`} disabled={saving || loading} onClick={() => setEditing({ index, field, label, value })}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m16 3 5 5M3 21l5-1L21 7a2.1 2.1 0 0 0-5-5L3 15z" /></svg>
                    </button>
                  </span>;
                  const renderCell = (column) => {
                    if (column.field === "hospitalName") return hospital ? selectedValue("Ospedale", "hospitalId", hospital.id, hospital.name) : <>
                      {row.hospitalName && <div className="small text-secondary mb-1">{row.hospitalName}</div>}
                      <select className="form-select form-select-sm" aria-label={`Ospedale per la riga ${row.rowNumber}`} value={hospital?.id || ""} disabled={saving || loading} onChange={(event) => updateAssociation(index, "hospitalId", event.target.value)}>
                        <option value="">Associa ospedale</option>
                        {rankDoctorImportOptions(visibleHospitals, row.hospitalName).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                      </select>
                    </>;
                    if (column.field === "departmentName") return department ? selectedValue("Reparto", "departmentId", department.id, department.name) : <>
                      {row.departmentName && <div className="small text-secondary mb-1">{row.departmentName}</div>}
                      <select className="form-select form-select-sm" aria-label={`Reparto per la riga ${row.rowNumber}`} value={department?.id || ""} disabled={saving || loading || !hospital} onChange={(event) => updateAssociation(index, "departmentId", event.target.value)}>
                        <option value="">Associa reparto</option>
                        {rankDoctorImportOptions(hospital?.departments || [], row.departmentName).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                      </select>
                    </>;
                    if (column.field === "professionalRole") return importProfessionalRoles.includes(row.professionalRole) ? selectedValue("Professione", "professionalRole", row.professionalRole, row.professionalRole) : <>
                      {row.professionalRole && <div className="small text-secondary mb-1">{row.professionalRole}</div>}
                      <select className="form-select form-select-sm" aria-label={`Professione per la riga ${row.rowNumber}`} value={importProfessionalRoles.includes(row.professionalRole) ? row.professionalRole : ""} disabled={saving || loading} onChange={(event) => updateAssociation(index, "professionalRole", event.target.value)}>
                        <option value="" disabled>Seleziona professione</option>
                        {importProfessionalRoles.map((role) => <option key={role} value={role}>{role}</option>)}
                      </select>
                    </>;
                    return row.sourceCells[column.index]?.trim() ? row.sourceCells[column.index] : null;
                  };
                  return <tr key={row.rowNumber}>
                    <th scope="row">{row.rowNumber}</th>
                    {row.sourceColumns.map((column) => {
                      const missing = isDoctorImportCellMissing(row, column);
                      const invalid = missing || invalidFields.has(column.field);
                      return <td key={column.index} className={invalid ? "doctor-import-cell-invalid" : "doctor-import-cell-valid"} title={missing ? "Dato mancante" : invalid ? "Dato non riconosciuto o incongruente" : "Dato valido"} style={{ whiteSpace: "pre-wrap" }}>
                        {missing ? <><div className="small text-secondary mb-1">Dato mancante</div>{renderCell(column)}</> : renderCell(column)}
                      </td>;
                    })}
                    <td className="doctor-import-status">
                      {issues.length ? <div className="d-flex flex-column align-items-start gap-1">
                        {issues.map((issue) => <span key={issue} className="badge text-bg-danger text-wrap text-start">{issue}</span>)}
                      </div> : <span className="badge text-bg-success">Pronto</span>}
                      {missingCount > 0 && <div className="small text-secondary mt-1">{missingCount} {missingCount === 1 ? "dato mancante" : "dati mancanti"}</div>}
                    </td>
                    <td>
                      <button className="btn btn-outline-danger btn-sm" type="button" aria-label={`Elimina riga Excel ${row.rowNumber}`} disabled={saving || loading || Boolean(editing)} onClick={() => removeRow(row.rowNumber)}>Elimina riga</button>
                    </td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
            <div className="d-flex flex-wrap align-items-center justify-content-end gap-3 mt-3">
              {unresolvedCount > 0 && <span className="text-secondary small">Controlla le righe segnalate per continuare.</span>}
              <button className="btn btn-outline-danger" type="button" disabled={saving || loading || Boolean(editing)} onClick={discardDraft}>Elimina bozza</button>
              <button className="btn btn-primary" type="button" disabled={!canImport || saving || loading || Boolean(editing)} onClick={importDoctors}>{saving ? "Importazione…" : "Importa medici"}</button>
            </div>
          </div>
        </section>}
        {draft && rows.length === 0 && <div className="d-flex justify-content-end mt-3">
          <button className="btn btn-outline-danger" type="button" disabled={saving || loading} onClick={discardDraft}>Elimina bozza</button>
        </div>}
      </div>
    </div>
    {importProblems && <dialog className="doctor-import-edit-dialog" aria-labelledby="doctor-import-problems-title" aria-describedby="doctor-import-problems-description" ref={(node) => { if (node && !node.open) node.showModal(); }} onCancel={() => setImportProblems(null)}>
      <div className="d-flex align-items-center justify-content-between gap-3 mb-3">
        <h2 className="h5 mb-0" id="doctor-import-problems-title">File non pronto per l’importazione</h2>
        <button type="button" className="btn-close" aria-label="Chiudi elenco problemi" onClick={() => setImportProblems(null)} />
      </div>
      <p id="doctor-import-problems-description">Nessun medico importato. Correggi le voci seguenti nell’anteprima o nel file Excel, poi riprova.</p>
      <div className="d-flex flex-column gap-3">
        {importProblems.map((row, index) => <div key={row.rowNumber ?? index}>
          {row.rowNumber != null && <div className="fw-semibold mb-1">Riga Excel {row.rowNumber}{row.name ? ` · ${row.name}` : ""}</div>}
          <div className="d-flex flex-column align-items-start gap-1">
            {row.issues.map((issue) => <span key={issue} className="badge text-bg-danger text-wrap text-start">{issue}</span>)}
          </div>
        </div>)}
      </div>
      <div className="d-flex justify-content-end mt-4">
        <button type="button" className="btn btn-primary" onClick={() => setImportProblems(null)}>Torna all’anteprima</button>
      </div>
    </dialog>}
    {editing && editingRow && <dialog className="doctor-import-edit-dialog" aria-labelledby="doctor-import-edit-title" ref={(node) => { if (node && !node.open) node.showModal(); }} onCancel={() => setEditing(null)}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!editingOptions.some((option) => option.id === editing.value)) return;
        updateAssociation(editing.index, editing.field, editing.value);
        setEditing(null);
      }}>
        <div className="d-flex align-items-center justify-content-between gap-3 mb-3">
          <h2 className="h5 mb-0" id="doctor-import-edit-title">Modifica {editing.label.toLowerCase()}</h2>
          <button type="button" className="btn-close" aria-label="Chiudi" onClick={() => setEditing(null)} />
        </div>
        <p className="text-secondary">{editingRow.lastName} {editingRow.firstName} · Riga Excel {editingRow.rowNumber}</p>
        {editing.field === "departmentId" && <p className="small">Ospedale: {editingHospital?.name}</p>}
        <label className="form-label" htmlFor="doctor-import-edit-value">{editing.label}</label>
        <select id="doctor-import-edit-value" className="form-select" value={editing.value} onChange={(event) => setEditing({ ...editing, value: event.target.value })} required>
          <option value="" disabled>Seleziona {editing.label.toLowerCase()}</option>
          {editingOptions.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
        <div className="d-flex justify-content-end gap-2 mt-4">
          <button type="button" className="btn btn-outline-secondary" onClick={() => setEditing(null)}>Annulla</button>
          <button type="submit" className="btn btn-primary" disabled={!editingOptions.some((option) => option.id === editing.value)}>Conferma</button>
        </div>
      </form>
    </dialog>}
  </>;
};

import { useEffect, useState, useSyncExternalStore } from "react";
import { getPagePermission } from "/imports/constants/pagePermissions";
import { subscribe, getVersion, getState, downloadCurrentBackup, inspectBackupFile, importPreparedBackup, cancelBackupImport } from "../patient-backup/vault.js";
import "./Backups.css";
import { BackupPasswordSettings } from "./BackupPasswordSettings.js";
import { BackupRecoveryCode } from "./BackupRecoveryCode.js";
import { BackupClosedPatients } from "./BackupClosedPatients.js";

const BACKUP_ICONS = {
  download: ["M12 3v12", "m7 10 5 5 5-5", "M4 16v5h16v-5"],
  upload: ["M12 15V3", "m7 8 5-5 5 5", "M4 16v5h16v-5"],
  shield: ["m12 3 8 3v6c0 5-5 8-8 9-3-1-8-4-8-9V6z", "m8.5 12 2.5 2.5 4.5-5"],
  clock: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0", "M12 7v5l3 2"],
  check: ["m5 12 4 4L19 6"],
  file: ["M14 3H5v18h14V8z", "M14 3v5h5", "M8 13h8M8 17h5"],
};
const BackupIcon = ({ name, className = "" }) => <svg className={`backups-icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
  {BACKUP_ICONS[name].map(path => <path key={path} d={path} />)}
</svg>;

const formatDate = value => new Intl.DateTimeFormat("it-IT", {
  dateStyle: "long", timeStyle: "short", timeZone: "Europe/Rome",
}).format(new Date(value));

export const Backups = ({ currentUser, presidentId }) => {
  useSyncExternalStore(subscribe, getVersion);
  const current = getState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [lastDownload, setLastDownload] = useState(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadResult, setUploadResult] = useState(null);
  const storageKey = `hlc-last-patient-backup:${presidentId}:${currentUser.id}`;
  useEffect(() => {
    setError(""); setSuccess(false); setLastDownload(null);
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (saved && Number.isFinite(Date.parse(saved.createdAt))) setLastDownload(saved);
    } catch { /* Il download resta disponibile anche senza preferenze locali. */ }
  }, [storageKey]);
  useEffect(() => () => cancelBackupImport(), []);
  if (!getPagePermission(currentUser, "backups").view) return null;

  const ready = current.phase === "ready" && current.status?.casId === presidentId;
  const canImport = getPagePermission(currentUser, "backups").edit;
  const inspectFile = async file => {
    setPreview(null); setConfirmed(false); setUploadError(""); setUploadResult(null); setUploadBusy(true);
    try { setPreview(await inspectBackupFile(file)); }
    catch (e) { setUploadError(e.reason || e.message || "Impossibile verificare il file."); }
    finally { setUploadBusy(false); }
  };
  const upload = async () => {
    if (!preview || !confirmed) return;
    setUploadError(""); setUploadBusy(true);
    try {
      setUploadResult(await importPreparedBackup(preview.ticket)); setPreview(null); setConfirmed(false);
    } catch (e) { setUploadError(e.reason || e.message || "Caricamento non completato."); }
    finally { setUploadBusy(false); }
  };
  const download = async () => {
    setError(""); setSuccess(false); setBusy(true);
    try {
      const metadata = await downloadCurrentBackup();
      setLastDownload(metadata); setSuccess(true);
      try { localStorage.setItem(storageKey, JSON.stringify(metadata)); } catch { /* Nessun dato paziente viene salvato qui. */ }
    } catch (e) {
      setError(e.reason || e.message || "Impossibile scaricare il backup. Riprova.");
    } finally { setBusy(false); }
  };
  return (
    <section className="backups-page" aria-labelledby="backups-title">
      <header className="backups-heading">
        <div>
          <span className="backups-eyebrow">Archivio pazienti</span>
          <h1 id="backups-title">Backup</h1>
          <p>{canImport ? "Scarica una copia aggiornata o recupera le schede da un file." : "Scarica una copia aggiornata dell’archivio pazienti del tuo CAS."}</p>
        </div>
        <span className="backups-security-badge"><BackupIcon name="shield" />Copie cifrate</span>
      </header>

      <div className="backups-history">
        <span className="backups-history-icon"><BackupIcon name="clock" /></span>
        <div className="backups-history-copy">
          <span className="backups-small-label">Ultimo download avviato su questo dispositivo</span>
          <strong>{lastDownload ? formatDate(lastDownload.createdAt) : "Non hai ancora scaricato una copia"}</strong>
        </div>
        {lastDownload && Number.isInteger(lastDownload.patientCount) && <span className="backups-count"><BackupIcon name="file" />{lastDownload.patientCount} pazienti nella copia</span>}
      </div>

      <div className="backups-actions">
        <article className="backups-action-card" aria-labelledby="backup-download-title">
          <div className="backups-card-heading">
            <span className="backups-action-icon"><BackupIcon name="download" /></span>
            <div><span className="backups-small-label">Esporta una copia</span><h2 id="backup-download-title">Scarica un backup</h2></div>
          </div>
          <p className="backups-description">Conserva le schede ancora nel backup cifrato. I casi trasferiti nel database restano disponibili nel gestionale e nei report.</p>
          <ul className="backups-features">
            <li><BackupIcon name="check" />Ultima versione disponibile</li>
            <li><BackupIcon name="check" />Schede e note presenti nel backup</li>
            <li><BackupIcon name="check" />File JSON cifrato</li>
          </ul>
          {error && <div className="alert alert-danger backups-alert" role="alert">{error}</div>}
          {success && <div className="alert alert-success backups-alert" role="status">Download avviato. Verifica che il file sia nella cartella dei download.</div>}
          {!ready && <p className="backups-muted" role="status">Attendi il caricamento dell’archivio pazienti.</p>}
          {current.pending && <p className="text-warning" role="status">Completa le modifiche in attesa di sincronizzazione.</p>}
          <div className="backups-card-footer">
            <button type="button" className="backups-primary-button" disabled={busy || uploadBusy || !ready || current.pending} onClick={download} aria-busy={busy}>
              <BackupIcon name="download" />{busy ? "Preparazione del backup…" : "Scarica backup aggiornato"}
            </button>
            <p className="backups-help">Conserva il codice di recupero del CAS separatamente dal file.</p>
          </div>
        </article>

        {canImport && <article className="backups-action-card" aria-labelledby="backup-upload-title">
          <div className="backups-card-heading">
            <span className="backups-action-icon backups-action-icon-upload"><BackupIcon name="upload" /></span>
            <div><span className="backups-small-label">Recupera da un file</span><h2 id="backup-upload-title">Carica un backup</h2></div>
          </div>
          <p className="backups-description">Scegli una copia del tuo CAS. Potrai verificare il riepilogo prima di confermare il caricamento.</p>
          {!canImport && <p className="backups-muted">Per caricare un file serve anche il permesso di modificare i pazienti.</p>}
          <label htmlFor="backup-import-file" className={`backups-file-picker ${busy || uploadBusy || !ready || !canImport || current.pending ? "backups-file-picker-disabled" : ""}`}>
            <BackupIcon name="file" />
            <strong>{preview ? "Seleziona un altro backup" : "Seleziona il file di backup"}</strong>
            <span>JSON cifrato · massimo 50 MB</span>
            <span className="backups-file-picker-button">Scegli file<BackupIcon name="upload" /></span>
            <input id="backup-import-file" className="backups-file-input" type="file" accept=".json,application/json" aria-label="File di backup" aria-describedby="backup-import-info" disabled={busy || uploadBusy || !ready || !canImport || current.pending} onChange={event => {
              const file = event.target.files?.[0]; event.target.value = ""; if (file) inspectFile(file);
            }} />
          </label>
          {uploadBusy && <p className="backups-muted" role="status">Verifica o caricamento del backup in corso…</p>}
          {uploadError && <div className="alert alert-danger backups-alert" role="alert">{uploadError}</div>}
          {uploadResult && <div className="alert alert-success backups-alert" role="status">Caricamento completato: {uploadResult.added} pazienti aggiunti.{uploadResult.skipped > 0 && ` ${uploadResult.skipped} schede già presenti sono state ignorate.`} I dati già presenti sono rimasti invariati.</div>}
          <p className="backups-help" id="backup-import-info">Vengono aggiunte solo le schede mancanti. Quelle già presenti o eliminate in precedenza restano invariate.</p>
        </article>}
      </div>

      {currentUser.role === "Presidente" && <BackupPasswordSettings ready={ready && !busy && !uploadBusy} passwordConfigured={!!current.status?.passwordAccess} />}
      {currentUser.role === "Presidente" && <BackupRecoveryCode key={`${currentUser.id}:${presidentId}`} ready={ready && !busy && !uploadBusy} passwordConfigured={!!current.status?.passwordAccess} />}
      {currentUser.role === "Presidente" && <BackupClosedPatients key={`closed:${currentUser.id}:${presidentId}`} ready={ready && !busy && !uploadBusy && !current.pending} enabled={current.status?.closedPatientStorage && current.status?.migrated} count={current.closedCandidateCount} />}

      {canImport && preview && <section className="backups-preview" aria-label="Anteprima del backup">
        <div className="backups-preview-heading">
          <span className="backups-history-icon"><BackupIcon name="file" /></span>
          <div><span className="backups-small-label">Anteprima del caricamento</span><h2>{preview.fileName}</h2>
            {preview.createdAt && <p className="backups-help">Backup del {formatDate(preview.createdAt)}</p>}
          </div>
        </div>
        <dl className="backups-preview-stats">
          <div><dt>Pazienti nel file</dt><dd>{preview.patientCount}</dd></div>
          <div className="backups-preview-highlight"><dt>Da aggiungere</dt><dd>{preview.newCount}</dd></div>
          <div><dt>Già in archivio, ignorati</dt><dd>{preview.existingCount}</dd></div>
          {preview.deletedCount > 0 && <div><dt>Eliminati nel backup, ignorati</dt><dd>{preview.deletedCount}</dd></div>}
        </dl>
        {preview.closedCount>0 && <p className="backups-help">{preview.closedCount} casi conclusi saranno conservati nel database, sostituendo definitivamente nome, cognome e cognome da nubile con asterischi. Gli altri dati resteranno conservati.</p>}
        <div className="backups-preview-footer">
          {preview.newCount > 0 ? <label className="backups-confirm" htmlFor="backup-import-confirm">
            <input id="backup-import-confirm" type="checkbox" checked={confirmed} disabled={uploadBusy} onChange={event => setConfirmed(event.target.checked)} />
            <span>Confermo di voler aggiungere <strong>{preview.newCount} pazienti</strong> all’archivio del mio CAS.</span>
          </label> : <p className="backups-muted">Nessun paziente da aggiungere. L’archivio non verrà modificato.</p>}
          <div className="backups-preview-buttons">
            <button type="button" className="backups-secondary-button" disabled={uploadBusy} onClick={() => {cancelBackupImport(); setPreview(null); setConfirmed(false); setUploadError("");}}>Annulla</button>
            {preview.newCount > 0 && <button type="button" className="backups-primary-button" disabled={!confirmed || busy || uploadBusy || !ready || !canImport || current.pending} onClick={upload}><BackupIcon name="upload" />Conferma caricamento</button>}
          </div>
        </div>
      </section>}

      <p className="backups-preservation-note"><BackupIcon name="shield" /><span>Gli originali nel database vengono conservati. Il caricamento non sovrascrive i pazienti già in archivio.</span></p>
    </section>
  );
};

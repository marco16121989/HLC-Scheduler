import { PasswordInput } from './PasswordInput.js';
import { useState } from "react";
import { changeBackupPassword } from "../patient-backup/vault.js";
import { PasswordFeedback } from "../patient-backup/PasswordFeedback.js";
import { getBackupPasswordValidation, BACKUP_PASSWORD_MIN_LENGTH } from "../../imports/patient-backup/passwordPolicy.js";

export const BackupPasswordSettings = ({ ready, passwordConfigured }) => {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const useCode = !passwordConfigured || recovery;
  const validation = getBackupPasswordValidation(next);
  const submit = async event => {
    event.preventDefault(); setError(""); setSuccess(false);
    if (next !== confirmation) { setError("Le nuove password non coincidono."); return; }
    if (!validation.valid) { setError(validation.message); return; }
    setBusy(true);
    try {
      await changeBackupPassword(current, next, { useRecoveryCode: useCode });
      setCurrent(""); setNext(""); setConfirmation(""); setRecovery(false); setSuccess(true);
    } catch (e) {
      setCurrent(""); setError(e.reason || e.message || "Impossibile modificare la password del backup.");
    } finally { setBusy(false); }
  };
  return <section className="backups-password" aria-labelledby="backup-password-title">
    <header>
      <span className="backups-small-label">Riservato al Presidente</span>
      <h2 id="backup-password-title">{passwordConfigured ? "Cambia password del backup" : "Imposta la password del backup"}</h2>
      <p className="backups-description">{passwordConfigured ? "Scegli una nuova password per aprire il backup sui dispositivi non ancora autorizzati." : "Il tuo archivio usa ancora il codice di recupero. Puoi proteggerne l’apertura con una password scelta da te."}</p>
    </header>
    {error && <div className="alert alert-danger backups-alert" role="alert">{error}</div>}
    {success && <div className="alert alert-success backups-alert" role="status">Password del backup salvata. Scarica una nuova copia aggiornata e conserva il codice di recupero.</div>}
    <form onSubmit={submit}>
      <div className="backups-password-fields">
        <label htmlFor="backup-password-current">{useCode ? "Codice di recupero attuale" : "Password attuale"}
          <PasswordInput id="backup-password-current" className="form-control" type="password" autoComplete={useCode ? "off" : "current-password"} required maxLength={256} disabled={busy || !ready} value={current} onChange={event => setCurrent(event.target.value)} />
        </label>
        <label htmlFor="backup-password-new">Nuova password
          <PasswordInput id="backup-password-new" className="form-control" type="password" autoComplete="new-password" required minLength={BACKUP_PASSWORD_MIN_LENGTH} maxLength={256} aria-describedby="backup-change-feedback" aria-invalid={!!next && !validation.valid} disabled={busy || !ready} value={next} onChange={event => setNext(event.target.value)} />
        </label>
        <label htmlFor="backup-password-confirm">Conferma nuova password
          <PasswordInput id="backup-password-confirm" className="form-control" type="password" autoComplete="new-password" required minLength={BACKUP_PASSWORD_MIN_LENGTH} maxLength={256} aria-describedby="backup-change-feedback" aria-invalid={!!confirmation && next !== confirmation} disabled={busy || !ready} value={confirmation} onChange={event => setConfirmation(event.target.value)} />
        </label>
      </div>
      <PasswordFeedback password={next} confirmation={confirmation} id="backup-change-feedback" />
      {passwordConfigured && <label className="backups-confirm backups-password-recovery">
        <input type="checkbox" checked={recovery} disabled={busy} onChange={event => { setRecovery(event.target.checked); setCurrent(""); setError(""); }} />
        <span>Ho dimenticato la password: uso il codice di recupero del CAS.</span>
      </label>}
      <div className="backups-password-footer">
        <p className="backups-help">Il cambio non modifica i pazienti e non scollega i dispositivi già autorizzati. Le copie già scaricate restano invariate.</p>
        <button type="submit" className="backups-primary-button" disabled={busy || !ready || !current || !validation.valid || next !== confirmation}>{busy ? "Salvataggio…" : "Salva password del backup"}</button>
      </div>
    </form>
  </section>;
};

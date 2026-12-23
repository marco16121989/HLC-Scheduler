import { PasswordInput } from './PasswordInput.js';
import { useEffect, useRef, useState } from "react";
import { revealBackupRecoveryCode } from "../patient-backup/vault.js";

export const BackupRecoveryCode = ({ ready, passwordConfigured }) => {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const hide = () => { request.current++; setCode(""); setPassword(""); setBusy(false); setError(""); };
  useEffect(() => {
    hide();
    return () => { request.current++; };
  }, [ready, passwordConfigured]);
  useEffect(() => {
    const onVisibility = () => { if (document.hidden) hide(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  useEffect(() => {
    if (!code) return;
    const timer = setTimeout(hide, 60000);
    return () => clearTimeout(timer);
  }, [code]);
  const reveal = async event => {
    event.preventDefault();
    const currentRequest = ++request.current;
    setBusy(true); setError(""); setCode("");
    try {
      const value = await revealBackupRecoveryCode(password);
      if (request.current === currentRequest) setCode(value);
    } catch (e) {
      if (request.current === currentRequest) setError(e.reason || e.message || "Impossibile visualizzare il codice di recupero.");
    } finally {
      if (request.current === currentRequest) { setPassword(""); setBusy(false); }
    }
  };
  return <section className="backups-password backups-recovery" aria-labelledby="backup-recovery-title">
    <header>
      <span className="backups-small-label">Riservato al Presidente</span>
      <h2 id="backup-recovery-title">Codice di recupero del CAS</h2>
      <p className="backups-description">Visualizza e conserva il codice per recuperare l’accesso all’archivio se dimentichi la password.</p>
    </header>
    {!passwordConfigured ? <p className="backups-muted">Per visualizzarlo qui, imposta prima la password del backup usando il codice che hai conservato.</p> : code && ready ? <div>
      <label htmlFor="backup-recovery-code">Codice di recupero</label>
      <textarea id="backup-recovery-code" className="form-control backups-recovery-code" readOnly value={code} spellCheck={false} autoComplete="off" />
      <div className="backups-password-footer">
        <p className="backups-help">Conservalo separatamente dal backup. Il codice si nasconde dopo un minuto o quando cambi scheda.</p>
        <button type="button" className="backups-secondary-button" onClick={hide}>Nascondi codice</button>
      </div>
    </div> : <form onSubmit={reveal}>
      <div className="backups-recovery-fields">
        <label htmlFor="backup-recovery-password">Password del backup
          <PasswordInput id="backup-recovery-password" className="form-control" type="password" autoComplete="off" maxLength={256} required value={password} disabled={busy || !ready} onChange={event => setPassword(event.target.value)} />
        </label>
        <button type="submit" className="backups-secondary-button" disabled={busy || !ready || !password}>{busy ? "Verifica…" : "Mostra codice di recupero"}</button>
      </div>
      {error && <div className="alert alert-danger backups-alert" role="alert">{error}</div>}
      <p className="backups-help">Conferma la password del backup. La verifica avviene sul tuo dispositivo.</p>
    </form>}
  </section>;
};

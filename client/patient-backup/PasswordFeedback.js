import { getBackupPasswordValidation } from "../../imports/patient-backup/passwordPolicy.js";
import "./PasswordFeedback.css";

export const PasswordFeedback = ({ password, confirmation, id }) => {
  const validation = getBackupPasswordValidation(password);
  const touched = password.length > 0;
  const matches = !!confirmation && password === confirmation;
  const count = validation.checks.filter(check => check.valid).length + (matches ? 1 : 0);
  const total = validation.checks.length + 1;
  const title = !touched ? "Da compilare" : !validation.valid ? "Da migliorare" :
    !confirmation ? "Completa la conferma" : !matches ? "Conferma da correggere" : "Requisiti soddisfatti";
  return <div id={id} className="backup-password-feedback" data-complete={validation.valid && matches ? "true" : "false"}>
    <div className="backup-password-feedback-heading" role="status" aria-live="polite" aria-atomic="true">
      <span>Controllo password</span><strong>{title}</strong>
    </div>
    <div className="backup-password-feedback-bars" role="progressbar" aria-label="Requisiti della password soddisfatti" aria-valuemin={0} aria-valuemax={total} aria-valuenow={count}>
      {Array.from({ length: total }, (_, index) => <span key={index} className={index < count ? "is-complete" : ""} />)}
    </div>
    <ul className="backup-password-feedback-checks">
      {validation.checks.map(check => <li key={check.id} className={check.valid ? "is-valid" : touched ? "is-pending" : ""}>
        <span aria-hidden="true">{check.valid ? "✓" : "○"}</span><span>{check.label}{check.id === "length" && touched ? ` (${validation.length})` : ""}</span>
      </li>)}
      <li className={matches ? "is-valid" : confirmation ? "is-mismatch" : ""}>
        <span aria-hidden="true">{matches ? "✓" : "○"}</span><span>{!confirmation ? "Conferma da compilare" : matches ? "Le password coincidono" : "Le password non coincidono"}</span>
      </li>
    </ul>
    <p>Il controllo avviene solo sul tuo dispositivo.</p>
  </div>;
};

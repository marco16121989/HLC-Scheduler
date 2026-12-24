import { useEffect, useRef, useState } from "react";

let openConfirmation = null;

export const confirmAction = (message, options = {}) => new Promise((resolve) => {
  if (!openConfirmation) { resolve(false); return; }
  openConfirmation({ message, details: options.details || [], title: options.title || "Conferma eliminazione", confirmLabel: options.confirmLabel || "Elimina", cancelLabel: options.cancelLabel || "Annulla", tone: options.tone || "danger", resolve });
});

export const ConfirmDialogHost = () => {
  const [dialog, setDialog] = useState(null);
  const confirmButtonRef = useRef(null);
  useEffect(() => { openConfirmation = setDialog; return () => { openConfirmation = null; }; }, []);
  useEffect(() => {
    if (!dialog) return undefined;
    confirmButtonRef.current?.focus();
    const closeOnEscape = (event) => { if (event.key === "Escape") { dialog.resolve(false); setDialog(null); } };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [dialog]);
  if (!dialog) return null;
  const close = (confirmed) => { dialog.resolve(confirmed); setDialog(null); };
  return <div className="confirm-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(false); }}><section className={`confirm-dialog${dialog.details.length ? " confirm-dialog-detailed" : ""}`} role="alertdialog" aria-modal="true" aria-labelledby="confirm-dialog-title" aria-describedby={dialog.message ? "confirm-dialog-message" : undefined}><button className="confirm-dialog-close" type="button" aria-label="Chiudi" onClick={() => close(false)}>×</button><div className={`confirm-dialog-icon confirm-dialog-icon-${dialog.tone}`} aria-hidden="true"><span>!</span></div><h2 id="confirm-dialog-title">{dialog.title}</h2>{dialog.message && <p id="confirm-dialog-message">{dialog.message}</p>}{dialog.details.length > 0 && <div className="confirm-dialog-details">{dialog.details.map((group, index) => <section key={index}><h3>{group.title} ({group.items.length})</h3>{group.items.length ? <ul>{group.items.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</ul> : <p>Nessun collegamento.</p>}</section>)}</div>}<div className="confirm-dialog-actions"><button className="btn btn-outline-secondary" type="button" onClick={() => close(false)}>{dialog.cancelLabel}</button><button ref={confirmButtonRef} className={`btn btn-${dialog.tone}`} type="button" onClick={() => close(true)}>{dialog.confirmLabel}</button></div></section></div>;
};

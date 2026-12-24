import { useEffect, useRef, useState } from 'react';
import { Meteor } from 'meteor/meteor';
import { getCasOrganizationId } from '../../imports/api/casOrganization.js';
import { confirmAction } from './ConfirmDialog.js';

export function ChangePresidentDialog({ president, users, onClose }) {
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false), command = useRef(null), selectRef = useRef(null), dialogRef = useRef(null);
  const organizationId = getCasOrganizationId(president);
  const candidates = users.filter(user => user.role === 'CAS' && !user.disabled && user.id !== president.id && getCasOrganizationId(user) === organizationId)
    .sort((a, b) => a.username.localeCompare(b.username, 'it-IT'));
  const selected = candidates.find(user => user.id === selectedId);
  useEffect(() => {
    const focus = document.activeElement, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; selectRef.current?.focus();
    const escape = event => {
      if (document.querySelector('.confirm-dialog-backdrop')) return;
      if (event.key === 'Escape' && !submitting.current) onClose();
      if (event.key !== 'Tab') return;
      const controls = [...dialogRef.current.querySelectorAll('button, select')].filter(element => !element.disabled && element.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', escape);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown', escape); focus?.focus(); };
  }, []);
  const submit = async event => {
    event.preventDefault(); if (!selected || submitting.current || president.role !== 'Presidente') return;
    submitting.current = true; setBusy(true); setError('');
    try {
      const confirmed = await confirmAction(`Vuoi nominare ${selected.username} nuovo presidente? Il tuo account diventerà CAS. Gli archivi e le associazioni resteranno nello stesso CAS. Entrambi dovrete effettuare nuovamente l'accesso con le vostre credenziali.`, {
        title: 'Conferma cambio presidente', confirmLabel: 'Conferma cambio', cancelLabel: 'Annulla', tone: 'warning',
      });
      if (!confirmed) return;
      if (!command.current || command.current.target !== selected.id) command.current = { target: selected.id, id: crypto.randomUUID() };
      await Meteor.callAsync('hlc.changePresident', selected.id, command.current.id);
      Meteor.logout();
    } catch (methodError) { setError(methodError.reason || methodError.message || 'Impossibile cambiare il presidente. Riprova.'); }
    finally { submitting.current = false; setBusy(false); }
  };
  const close = () => { if (!submitting.current) onClose(); };
  return <>
    <button className="entity-modal-backdrop" type="button" aria-label="Chiudi cambio presidente" onClick={close} />
    <div className="entity-modal-shell" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <section className="card entity-modal-card" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="change-president-title">
        <div className="card-header d-flex align-items-center gap-3"><h2 className="card-title mb-0" id="change-president-title">Cambia presidente</h2><button className="btn-close ms-auto" type="button" aria-label="Chiudi" disabled={busy} onClick={close} /></div>
        <form onSubmit={submit}>
          <div className="card-body">
            <p>Presidente attuale: <strong>{president.username}</strong></p>
            <p className="text-secondary">Scegli un membro CAS attivo della tua squadra. Dopo la conferma diventerà presidente e tu passerai al ruolo CAS.</p>
            {error && <div className="alert alert-danger" role="alert">{error}</div>}
            <label className="form-label" htmlFor="new-president">Nuovo presidente</label>
            <select className="form-select" id="new-president" ref={selectRef} value={selectedId} disabled={busy} required onChange={event => { setSelectedId(event.target.value); setError(''); }}>
              <option value="">Seleziona un membro CAS</option>
              {candidates.map(user => <option key={user.id} value={user.id}>{user.username}</option>)}
            </select>
            {!candidates.length && <p className="text-secondary mt-2 mb-0">Nessun membro CAS attivo disponibile.</p>}
            <div className="alert alert-info mt-3 mb-0">Il cambio conserva dati, backup e associazioni del CAS. Le password dei due account restano le stesse; sarà richiesto un nuovo accesso.</div>
          </div>
          <div className="card-footer d-flex justify-content-end gap-2"><button className="btn btn-outline-secondary" type="button" disabled={busy} onClick={close}>Annulla</button><button className="btn btn-primary" type="submit" disabled={busy || !selected}>{busy ? 'Passaggio in corso…' : 'Cambia presidente'}</button></div>
        </form>
      </section>
    </div>
  </>;
}

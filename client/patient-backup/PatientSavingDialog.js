import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import * as vault from './vault.js';
import './PatientSavingDialog.css';

export function PatientSavingDialog() {
  useSyncExternalStore(vault.subscribe,vault.getVersion);
  const { saving }=vault.getState();
  const dialogRef=useRef(null);
  useEffect(()=>{
    if(!saving)return undefined;
    const dialog=dialogRef.current,previousFocus=document.activeElement;
    const previousOverflow=document.body.style.overflow;
    document.body.style.overflow='hidden';
    if(!dialog.open)dialog.showModal();
    return ()=>{
      if(dialog.open)dialog.close();
      document.body.style.overflow=previousOverflow;
      if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});
    };
  },[saving]);
  return createPortal(
    <dialog ref={dialogRef} className="patient-saving-dialog" aria-modal="true"
      aria-labelledby="patient-saving-title" aria-describedby="patient-saving-description"
      onCancel={event=>event.preventDefault()} tabIndex={-1}>
      <div className="patient-saving-emblem" aria-hidden="true"><span /></div>
      <span className="patient-saving-eyebrow">HLC Scheduler</span>
      <h2 id="patient-saving-title">Salvataggio in corso</h2>
      <p id="patient-saving-description">Stiamo salvando e sincronizzando<br />le modifiche del paziente.</p>
      <div className="patient-saving-status" role="status" aria-live="polite">
        <span aria-hidden="true" />Attendi qualche istante
      </div>
      <p className="patient-saving-hint">Attendi la conferma prima di chiudere la pagina.</p>
    </dialog>,document.body,
  );
}

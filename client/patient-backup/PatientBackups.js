import { PasswordInput } from '../templates/PasswordInput.js';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Meteor } from 'meteor/meteor';
import { useTracker } from 'meteor/react-meteor-data';
import * as vault from './vault.js';
import './styles.css';
import { PasswordFeedback } from './PasswordFeedback.js';
import { getBackupPasswordValidation, BACKUP_PASSWORD_MIN_LENGTH } from '../../imports/patient-backup/passwordPolicy.js';

export function PatientBackups() {
  useSyncExternalStore(vault.subscribe,vault.getVersion);
  const account=useTracker(()=>Meteor.user(),[]),current=vault.getState();
  const [acknowledged,setAcknowledged]=useState(false),[panel,setPanel]=useState(false),[code,setCode]=useState('');
  const [newCode,setNewCode]=useState(''),[codeSaved,setCodeSaved]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [history,setHistory]=useState(null),dialog=useRef(null);
  const [password,setPassword]=useState(''),[confirmation,setConfirmation]=useState('');
  const passwordValidation=getBackupPasswordValidation(password);
  const isGvp=account?.profile?.role==='GVP';
  const sharedArchive=current.status?.archiveMode==='cas';
  const ready=current.phase==='ready',loading=['loading','idle'].includes(current.phase);
  const visible=!current.patientMergeActive && !!account && account.profile?.role!=='Admin' && (!acknowledged || panel || !ready);
  const identity=account?[account._id,account.profile?.role,account.profile?.presidentId,account.profile?.associationId].join(':'):'';
  useEffect(()=>{
    setAcknowledged(false);setPanel(false);setCode('');setNewCode('');setCodeSaved(false);setError('');
    setPassword('');setConfirmation('');
    vault.begin(account?.profile?.role === 'SM' ? null : account);
    return () => { void vault.begin(null); };
  },[identity]);
  useEffect(()=>{
    const timer=setInterval(()=>vault.refresh(),3000),focus=()=>vault.refresh();
    window.addEventListener('focus',focus);return()=>{clearInterval(timer);window.removeEventListener('focus',focus);};
  },[]);
  useEffect(()=>{
    if(!visible)return;
    const previous=document.activeElement,overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';dialog.current?.focus();
    const focus=event=>{if(!dialog.current?.contains(event.target))dialog.current?.focus();};
    const trap=event=>{
      if(event.key!=='Tab')return;
      const buttons=[...(dialog.current?.querySelectorAll('button:not(:disabled),input:not(:disabled):not([hidden]),textarea,[tabindex="0"]') || [])];
      const first=buttons[0],last=buttons.at(-1);
      if(!first){event.preventDefault();return;}
      if(event.shiftKey && (document.activeElement===first || document.activeElement===dialog.current)){event.preventDefault();last.focus();}
      else if(!event.shiftKey && (document.activeElement===last || document.activeElement===dialog.current)){event.preventDefault();first.focus();}
    };
    document.addEventListener('focusin',focus);document.addEventListener('keydown',trap);
    return()=>{document.body.style.overflow=overflow;document.removeEventListener('focusin',focus);document.removeEventListener('keydown',trap);if(previous?.isConnected)previous.focus();};
  },[visible]);
  if(!account || ['Admin','SM'].includes(account.profile?.role))return null;
  const run=async fn=>{setError('');setBusy(true);try{await fn();}catch(e){setError(e.reason || e.message);}finally{setBusy(false);}};
  return <>
    {visible && <div className="patient-backup-overlay"><section ref={dialog} tabIndex={-1} className="patient-backup-dialog" role="dialog" aria-modal="true" aria-labelledby="patient-backup-title" aria-busy={loading || busy}>
      <header><span className="patient-backup-eyebrow">Archivio condiviso del CAS</span><h2 id="patient-backup-title">{loading?'Caricamento backup pazienti':ready?'Backup pazienti caricato':'Backup pazienti'}</h2></header>
      {(error || current.message) && <p role={error?'alert':'status'}>{error || current.message}</p>}
      {loading && <><div className="patient-backup-progress" role="progressbar" aria-label="Caricamento del backup"><span /></div><p>Recupero della copia cifrata del dispositivo e degli aggiornamenti condivisi. Attendi prima di lavorare sui pazienti.</p></>}
      {current.phase==='initialize' && <>
        <p>Scegli una password dedicata al backup, diversa dalla password di accesso al gestionale. Comunicala solo agli operatori CAS autorizzati e conserva il codice di recupero separatamente.</p>
        <label className="form-label" htmlFor="backup-first-password">Password del backup</label>
        <PasswordInput id="backup-first-password" type="password" autoComplete="new-password" className="form-control" minLength={BACKUP_PASSWORD_MIN_LENGTH} maxLength={256} aria-describedby="backup-first-feedback" aria-invalid={!!password && !passwordValidation.valid} disabled={busy} value={password} onChange={event=>setPassword(event.target.value)} />
        <label className="form-label mt-3" htmlFor="backup-first-password-confirm">Conferma password</label>
        <PasswordInput id="backup-first-password-confirm" type="password" autoComplete="new-password" className="form-control" minLength={BACKUP_PASSWORD_MIN_LENGTH} maxLength={256} aria-describedby="backup-first-feedback" aria-invalid={!!confirmation && password!==confirmation} disabled={busy} value={confirmation} onChange={event=>setConfirmation(event.target.value)} />
        <PasswordFeedback password={password} confirmation={confirmation} id="backup-first-feedback" />
        {!newCode?<button className="btn btn-outline-primary" disabled={busy || !passwordValidation.valid || password!==confirmation} onClick={()=>setNewCode(vault.createCode())}>Genera codice di recupero</button>:<>
          <label className="form-label">Codice di recupero del CAS<textarea readOnly className="form-control" value={newCode}/></label>
          <p>Conservalo fuori dal gestionale. L’amministratore del software non può recuperarlo.</p>
          <button className="btn btn-outline-primary" onClick={()=>{vault.downloadFile('HLC-codice-recupero-CAS.txt',newCode,'text/plain');setCodeSaved(true);}}>Scarica codice di recupero</button>
          <button className="btn btn-primary" disabled={busy || !codeSaved || !passwordValidation.valid || password!==confirmation} onClick={()=>run(async()=>{if(await vault.initialize(newCode,password)){setNewCode('');setPassword('');setConfirmation('');}})}>Ho conservato il codice, prepara il backup</button>
        </>}
      </>}
      {current.phase==='unlock' && <form onSubmit={event=>{event.preventDefault();run(async()=>{if(await vault.unlock(code))setCode('');});}}>
        <p>{isGvp && !sharedArchive?'Questo server usa ancora i codici personali GVP. Completa l’aggiornamento del gestionale per usare la password del CAS.':'Questo dispositivo non ha ancora la chiave per aprire il backup. '+(current.status?.passwordAccess?'Inserisci la password del backup ricevuta dal tuo CAS oppure il codice di recupero.':'Inserisci il codice di recupero ricevuto dal tuo CAS.')}</p>
        {isGvp && sharedArchive && <p>Carichi il backup completo del CAS, ma nel gestionale vedrai solo i pazienti assegnati a te e le informazioni condivise con il GVP.</p>}
        <label className="form-label" htmlFor="patient-backup-code">{isGvp && !sharedArchive?'Codice personale GVP precedente':current.status?.passwordAccess?'Password del backup o codice di recupero':'Codice di recupero del CAS'}</label>
        <PasswordInput id="patient-backup-code" type="password" className="form-control" autoComplete="off" value={code} onChange={event=>setCode(event.target.value)} required/>
        <button className="btn btn-primary" disabled={busy}>Carica backup</button>
      </form>}
      {current.phase==='migration' && <>
        <p>Sono presenti {current.status?.legacyCount || 0} pazienti nel database. Il dispositivo creerà una copia cifrata e ne verificherà la lettura. I pazienti originali rimarranno nel database.</p>
        <button className="btn btn-primary" disabled={busy} onClick={()=>run(vault.migrate)}>Crea e verifica il backup dei pazienti</button>
      </>}
      {current.phase==='waiting' && <><p>{current.status?.databaseRecoveryRequired?'Il recupero degli originali viene eseguito dal dispositivo del Presidente, utilizzando il backup cifrato.':'Attendi che il Presidente completi il backup del CAS.'}</p><button className="btn btn-primary" onClick={()=>run(()=>vault.begin(account))}>Riprova</button></>}
      {current.phase==='error' && <button className="btn btn-primary" onClick={()=>run(()=>vault.begin(account))}>Riprova il caricamento</button>}
      {current.phase==='conflict' && <><p>Un altro utente ha modificato gli stessi dati. La tua modifica è conservata sul dispositivo e non è stata sovrascritta.</p>
        <button className="btn btn-outline-primary" onClick={()=>run(vault.exportBackup)}>Scarica copia locale cifrata</button>
        <button className="btn btn-primary" onClick={()=>run(vault.useRemoteCopy)}>Usa la copia condivisa</button></>}
      {ready && <>
        <p>La copia cifrata è conservata su questo dispositivo. Le modifiche vengono sincronizzate con gli utenti autorizzati del tuo CAS quando il collegamento è disponibile.</p>
        {panel && <>
          <button className="btn btn-outline-primary" disabled={busy} onClick={()=>run(vault.exportBackup)}>Scarica backup cifrato</button>
          {account.profile.role==='Presidente' && <label className="btn btn-outline-secondary">Recupera da un backup<input type="file" accept=".json,application/json" hidden disabled={busy} onChange={event=>{const file=event.target.files?.[0];if(file)run(()=>vault.restoreBackup(file));event.target.value='';}}/></label>}
          {account.profile.role==='Presidente' && <details onToggle={event=>{if(event.currentTarget.open)run(async()=>setHistory(await vault.listHistory()));}}><summary>Revisioni precedenti del backup</summary><p>Scarica una revisione cifrata e usa «Recupera da un backup» per recuperare i pazienti.</p>{history?.length===0?<p>Nessuna revisione precedente.</p>:history?.map(revision=><button key={revision} disabled={busy} className="btn btn-outline-secondary btn-sm" onClick={()=>run(()=>vault.downloadHistory(revision))}>Revisione {revision}</button>)}</details>}
        </>}
        <button className="btn btn-primary" onClick={()=>{setAcknowledged(true);setPanel(false);}}>Continua nel gestionale</button>
      </>}
      {!loading && !ready && <footer><button className="btn btn-link" disabled={busy} onClick={()=>Meteor.logout()}>Esci</button></footer>}
    </section></div>}
  </>;
}

import { useState } from 'react';
import { archiveClosedPatients } from '../patient-backup/vault.js';

export const BackupClosedPatients = ({ ready, enabled, count }) => {
  const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState(null);
  const archive=async()=>{
    if(!confirmed)return;
    setBusy(true);setError('');setResult(null);
    try {setResult(await archiveClosedPatients());setConfirmed(false);}
    catch(e){setError((e.reason || e.message || 'Archiviazione non completata.')+' Alcuni casi potrebbero essere già archiviati. Dopo la sincronizzazione puoi riprovare senza duplicarli.');}
    finally{setBusy(false);}
  };
  return <section className="backups-password" aria-labelledby="closed-patients-title">
    <span className="backups-small-label">Riservato al Presidente</span>
    <h2 id="closed-patients-title">Archivia i casi conclusi</h2>
    <p className="backups-description">Trasferisci nel database i casi già presenti nel backup per i quali è previsto il mascheramento. Le statistiche e i report restano disponibili. Follow-up attivi e trasferimenti interni rimangono nel backup.</p>
    {ready && enabled && <p><strong>{count} {count===1?'caso da archiviare':'casi da archiviare'}</strong></p>}
    <p className="backups-help">Nome, cognome e cognome da nubile saranno sostituiti definitivamente da asterischi, anche nelle relative voci dello storico modifiche. Gli altri dati resteranno conservati. La scheda completa verrà rimossa dal backup e dalle revisioni sul server; i file già scaricati restano invariati.</p>
    {error && <div className="alert alert-danger backups-alert" role="alert">{error}</div>}
    {result && <div className="alert alert-success backups-alert" role="status">{result.archived} casi archiviati nel database.</div>}
    <div className="backups-password-footer">
      <label className="backups-confirm">
        <input type="checkbox" checked={confirmed} disabled={busy || !ready || !enabled || !count} onChange={event=>setConfirmed(event.target.checked)} />
        <span>Confermo la sostituzione definitiva dei tre campi con asterischi.</span>
      </label>
      <button type="button" className="backups-primary-button" disabled={busy || !ready || !enabled || !count || !confirmed} onClick={archive}>{busy?'Archiviazione in corso…':'Archivia i casi conclusi'}</button>
    </div>
  </section>;
};

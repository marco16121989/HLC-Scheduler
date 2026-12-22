import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mergePatientDraft } from '../../imports/patient-backup/patientMerge.js';
import './PatientMergeDialog.css';

export function PatientMergeDialog({ base, draft, initialRemote = null, onReload, onApply, onClose, fieldLabel, formatValue }) {
  const dialog=useRef(null);
  const [remote,setRemote]=useState(initialRemote),[choices,setChoices]=useState({}),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{
    const element=dialog.current,previous=document.activeElement,overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';element.showModal();
    return ()=>{element.close();document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[]);
  const preview=remote?mergePatientDraft(base,draft,remote,choices):null;
  const reload=async()=>{
    setBusy(true);setError('');
    try {
      const latest=await onReload(draft.id);
      const merged=mergePatientDraft(base,draft,latest);
      if(!merged.conflicts.length){onApply(merged.patient,latest);return;}
      setRemote(latest);setChoices({});
    }catch(failure){setError(failure.reason || failure.message || 'Impossibile ricaricare il paziente. Le tue modifiche sono conservate.');}
    finally{setBusy(false);}
  };
  const value=(path,item)=>path==='details.phoneContacts' && Array.isArray(item)
    ? (item.map(contact=>[contact.name,contact.phone].filter(Boolean).join(' — ')).join('\n') || 'Nessun contatto')
    : formatValue(path,typeof item==='object'?JSON.stringify(item):item);
  return createPortal(<dialog ref={dialog} className="patient-merge-dialog" aria-modal="true" aria-labelledby="patient-merge-title" aria-describedby="patient-merge-description" aria-busy={busy} onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <header><span className="patient-merge-eyebrow">Archivio condiviso del CAS</span><h2 id="patient-merge-title">Il paziente è stato aggiornato</h2></header>
    <div className="patient-merge-body">
      <p id="patient-merge-description">{preview?'Alcuni dati sono stati modificati da entrambi. Scegli quali valori conservare; gli aggiornamenti compatibili verranno uniti.':'Un altro operatore ha salvato una versione più recente. Ricarica il paziente per unire gli aggiornamenti alle tue modifiche.'}</p>
      <div className="patient-merge-preserved"><strong>Le tue modifiche restano nella scheda.</strong><span>I campi compatibili vengono mantenuti. Se un campo è stato modificato da entrambi, potrai scegliere quale valore conservare prima di salvare.</span></div>
      {busy && <p role="status" className="mt-3">Caricamento della versione più recente…</p>}
      {error && <div className="alert alert-danger mt-3" role="alert">{error}</div>}
      {preview && <section className="patient-merge-conflicts"><h3>Scegli i dati da conservare</h3><p>Qui trovi solo i dati in conflitto. Le assegnazioni sono mostrate insieme alle loro informazioni collegate.</p>
        {preview.conflicts.map(conflict=><fieldset key={conflict.id}><legend>{conflict.label || fieldLabel(conflict.id)}</legend>
          {['local','remote'].map(source=><label key={source} className={choices[conflict.id]===source?'selected':''}>
            <span className="patient-merge-option"><input type="radio" name={'patient-merge-'+conflict.id} checked={choices[conflict.id]===source} onChange={()=>setChoices(current=>({...current,[conflict.id]:source}))}/><strong>{source==='local'?'La tua modifica':'Ultima versione condivisa'}</strong></span>
            <dl>{conflict.paths.map(path=><div key={path}><dt>{fieldLabel(path)}</dt><dd>{value(path,conflict[source][path])}</dd></div>)}</dl>
          </label>)}
        </fieldset>)}
      </section>}
    </div>
    <footer><span>Nessuna modifica viene salvata automaticamente.</span><div><button type="button" className="btn btn-outline-secondary" disabled={busy} onClick={onClose}>Torna alla scheda</button>
      {preview?<button type="button" className="btn btn-primary" disabled={busy || preview.unresolved.length>0} onClick={()=>onApply(preview.patient,remote)}>Applica alla scheda</button>:<button type="button" className="btn btn-primary" disabled={busy} onClick={reload}>Ricarica paziente</button>}
    </div></footer>
  </dialog>,document.body);
}

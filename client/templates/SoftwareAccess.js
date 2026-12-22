import { useState } from 'react';
import { useTracker } from 'meteor/react-meteor-data';
import { Meteor } from 'meteor/meteor';
import { SoftwareAccessCollection } from '../../imports/api/links.js';
import { confirmAction } from './ConfirmDialog.js';
import './SoftwareAccess.css';

const defaultMessage='Il gestionale è temporaneamente sospeso per un aggiornamento. Riprova tra poco.';

export function useSoftwareAccess() {
  return useTracker(()=>{
    const subscription=Meteor.subscribe('hlc-software-access');
    const settings=SoftwareAccessCollection.findOne('global');
    return {ready:subscription.ready(),blocked:settings?.blocked===true,message:settings?.message || defaultMessage,
      revision:settings?.revision || 0,updatedAt:settings?.updatedAt};
  },[]);
}

export function SoftwareAccessBoundary({children}) {
  const access=useSoftwareAccess(),account=useTracker(()=>Meteor.user(),[]);
  if(!account || account.profile?.role==='Admin' || (access.ready && !access.blocked))return children;
  return <main className="software-access-page">
    <section className="software-access-notice" role="status" aria-live="polite">
      <img src="/images/hlc-scheduler-logo-optimized-2.0-lightgray.jpg" alt="HLC Scheduler 2.0" />
      <span className="software-access-eyebrow">{access.ready?'Accesso temporaneamente sospeso':'Connessione al gestionale'}</span>
      <h1>{access.ready?'Torniamo tra poco':'Verifica dell’accesso'}</h1>
      <p>{access.ready?access.message:'Stiamo verificando la disponibilità del software. Attendi qualche istante.'}</p>
      <div className="software-access-notice-footer">
        <small>{access.ready?'Questa pagina si aggiornerà automaticamente alla riapertura.':'È necessaria una connessione attiva.'}</small>
        <button className="btn btn-outline-secondary" type="button" onClick={()=>Meteor.logout()}>Esci</button>
      </div>
    </section>
  </main>;
}

export function AdminSoftwareAccessCard() {
  const access=useSoftwareAccess();
  const [message,setMessage]=useState(null),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const saveSettings=blocked=>{
    setSaving(true);setError('');
    Meteor.call('hlc.setSoftwareAccess',{blocked,message:message ?? access.message,expectedRevision:access.revision},methodError=>{
      setSaving(false);
      if(methodError)setError(methodError.reason || 'Impossibile aggiornare l’accesso al software.');
      else setMessage(null);
    });
  };
  const changeAccess=async()=>{
    if(!access.ready || saving)return;
    const blocked=!access.blocked;
    if(blocked && !await confirmAction('Il blocco sospende l’accesso di Presidente, CAS e GVP, compresi gli utenti già collegati. Le operazioni già avviate potrebbero terminare. Il tuo accesso Admin rimarrà disponibile.',
      {title:'Bloccare l’accesso al software?',confirmLabel:'Blocca accesso',tone:'danger'}))return;
    saveSettings(blocked);
  };
  return <section className="admin-dashboard-card software-access-card" aria-labelledby="software-access-title">
    <header className="software-access-card-heading">
      <div><span className="admin-eyebrow">Disponibilità del gestionale</span><h2 id="software-access-title">Accesso al software</h2></div>
      <span className={`badge ${!access.ready?'text-bg-secondary':access.blocked?'text-bg-danger':'text-bg-success'}`} role="status">
        {!access.ready?'Verifica…':access.blocked?'Accesso bloccato':'Accesso consentito'}
      </span>
    </header>
    <p>Gestisci l’accesso di tutti i Presidenti, CAS e GVP. L’Admin può sempre entrare per riattivare il software.</p>
    <label className="form-label" htmlFor="software-access-message">Messaggio per gli utenti durante il blocco</label>
    <textarea id="software-access-message" className="form-control" rows={3} maxLength={500} disabled={!access.ready || saving}
      value={message ?? access.message} onChange={event=>setMessage(event.target.value)} />
    <div className="software-access-card-footer">
      <small className="text-secondary">{access.blocked?'Gli utenti già collegati vedono la pagina di sospensione.':'Puoi usare il blocco durante gli aggiornamenti o la manutenzione.'}</small>
      <div className="d-flex gap-2 flex-wrap">
      {access.blocked && message!==null && message!==access.message && <button className="btn btn-outline-primary" type="button" disabled={!access.ready || saving} onClick={()=>saveSettings(true)}>Salva messaggio</button>}
      <button className={`btn ${access.blocked?'btn-success':'btn-danger'}`} type="button" disabled={!access.ready || saving} aria-busy={saving} onClick={changeAccess}>
        {saving?'Aggiornamento…':access.blocked?'Sblocca accesso':'Blocca accesso'}
      </button>
      </div>
    </div>
    {error && <p className="alert alert-danger mt-3 mb-0" role="alert">{error}</p>}
  </section>;
}

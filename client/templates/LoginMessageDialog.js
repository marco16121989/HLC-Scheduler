import { useEffect, useRef, useState } from 'react';
import { Meteor } from 'meteor/meteor';
import { LOGIN_MESSAGE_TYPES, isLoginMessageActive, shouldShowLoginMessage } from '../../imports/api/loginMessages.js';

export function LoginMessageDialog({ message, readRecord, onClose, saving = false, error = '', preview = false, position = '' }) {
  const action = useRef(null), firstChoice = useRef(null);
  const [selected, setSelected] = useState(readRecord?.feedbackOptionId || '');
  useEffect(() => { setSelected(readRecord?.feedbackOptionId || ''); }, [message.id, readRecord?.feedbackOptionId]);
  useEffect(() => { const before = document.activeElement; (message.feedback ? firstChoice.current : action.current)?.focus(); return () => { if (before?.isConnected) before.focus(); }; }, [message.id]);
  const needsConfirmation = message.requireAcknowledgement && !preview;
  const hasFeedback = Boolean(message.feedback?.options?.length);
  const changedAnswer = hasFeedback && selected && selected !== readRecord?.feedbackOptionId;
  const typeLabel = LOGIN_MESSAGE_TYPES.find(([id]) => id === message.type)?.[1] || 'Informazione';
  return <><div className="login-message-backdrop" /><div className="login-message-shell" role="dialog" aria-modal="true" aria-labelledby="login-message-title" aria-describedby="login-message-body"><section className={`login-message-card login-message-${message.type || 'info'}`}>
    {!needsConfirmation && <button className="login-message-close" type="button" disabled={saving} aria-label={preview ? 'Chiudi anteprima' : 'Chiudi il messaggio'} onClick={() => onClose()}><span aria-hidden="true">×</span></button>}
    <header className="login-message-header"><img className="login-message-logo" src="/images/hlc-scheduler-logo-horizontal-2.0-transparent.png" alt="HLC Scheduler 2.0" /><div><span className="login-message-eyebrow">{preview ? 'Anteprima · ' : ''}{typeLabel}</span><h2 id="login-message-title">{message.title || 'Messaggio importante'}</h2></div></header>
    <div className="login-message-divider" /><p className="login-message-text" id="login-message-body">{message.text}</p>
    {hasFeedback && <fieldset className="login-message-feedback" disabled={saving}><legend>{message.feedback.question}</legend><p className="small text-secondary">Scegli una risposta. Il feedback è facoltativo e associato al tuo account; è visibile solo all’amministratore.</p><div className="login-message-feedback-options">{message.feedback.options.map((option, index) => <label key={option.id} className={selected === option.id ? 'is-selected' : ''}><input ref={index === 0 ? firstChoice : undefined} className="form-check-input" type="radio" name={`feedback-${message.id || 'preview'}`} value={option.id} checked={selected === option.id} onChange={() => setSelected(option.id)} /><span>{option.label}</span></label>)}</div>{readRecord?.feedbackOptionId && <p className="small text-secondary mt-2 mb-0">Hai già risposto. Puoi cambiare scelta e aggiornare il feedback.</p>}</fieldset>}
    {hasFeedback && needsConfirmation && <p className="small text-secondary mt-2 mb-0">Inviando la risposta confermi anche di aver letto il messaggio.</p>}
    {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
    <footer className="login-message-footer"><span>{preview ? 'Anteprima: nessuna risposta viene salvata.' : position || 'Comunicazione amministratore'}</span><div className="login-message-dialog-actions">{hasFeedback && !preview && (!selected || changedAnswer) && <button className="btn btn-outline-secondary" type="button" disabled={saving} onClick={() => onClose()}>{needsConfirmation ? 'Ho letto, senza rispondere' : readRecord?.feedbackOptionId ? 'Continua senza modifiche' : 'Non ora'}</button>}<button ref={action} className="btn btn-primary" type="button" disabled={saving || hasFeedback && !preview && !selected} onClick={() => onClose(preview ? null : changedAnswer ? selected : null)}>{saving ? 'Registrazione…' : preview ? 'Chiudi anteprima' : hasFeedback && (!readRecord?.feedbackOptionId || changedAnswer) ? readRecord?.feedbackOptionId ? 'Aggiorna risposta' : 'Invia risposta' : needsConfirmation ? 'Ho letto' : 'Continua'}</button></div></footer>
  </section></div></>;
}

export function LoginMessageGate({ user, ready, messages = [], reads = [] }) {
  const shown = useRef({ userId: '', ids: new Set() });
  const [queue, setQueue] = useState([]), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const [dayTick, setDayTick] = useState(0);
  const sessionUser = useRef(user?.id); sessionUser.current = user?.id;
  useEffect(() => { const timer = setInterval(() => setDayTick(value => value + 1), 60000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    if (shown.current.userId !== (user?.id || '')) { shown.current = { userId: user?.id || '', ids: new Set() }; setQueue([]); setSaving(false); setError(''); }
    if (!user?.id || !['Presidente', 'CAS', 'GVP', 'SM'].includes(user.role)) { setQueue([]); return; }
    if (!ready) return;
    const readById = new Map(reads.map(read => [read.messageId, read]));
    const available = messages.filter(message => isLoginMessageActive(message) && shouldShowLoginMessage(message, readById.get(message.id)));
    const additions = available.filter(message => !shown.current.ids.has(message.id));
    additions.forEach(message => shown.current.ids.add(message.id));
    setQueue(current => [...current.filter(id => available.some(message => message.id === id)), ...additions.map(message => message.id)]);
  }, [ready, user?.id, user?.role, messages, reads, dayTick]);
  const current = messages.find(message => message.id === queue[0]);
  const close = async (feedbackOptionId = null) => {
    if (!current || saving) return;
    const userId = user.id, id = current.id;
    setSaving(true); setError('');
    try { await Meteor.callAsync('hlc.readLoginMessage', id, Boolean(current.requireAcknowledgement), feedbackOptionId); if (sessionUser.current === userId) setQueue(value => value.filter(item => item !== id)); }
    catch (failure) { if (sessionUser.current === userId) setError(failure.reason || 'Impossibile registrare la lettura. Riprova.'); }
    finally { if (sessionUser.current === userId) setSaving(false); }
  };
  if (!ready || !user?.id || !['Presidente', 'CAS', 'GVP', 'SM'].includes(user.role) || shown.current.userId !== user.id || !current) return null;
  return <LoginMessageDialog key={current.id} message={current} readRecord={reads.find(read => read.messageId === current.id)} onClose={close} saving={saving} error={error} position={queue.length > 1 ? `${queue.length} messaggi da leggere` : ''} />;
}

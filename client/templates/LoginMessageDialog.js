import { useEffect, useRef, useState } from 'react';
import { Meteor } from 'meteor/meteor';
import { LOGIN_MESSAGE_TYPES, isLoginMessageActive, shouldShowLoginMessage } from '../../imports/api/loginMessages.js';

export function LoginMessageDialog({ message, onClose, saving = false, error = '', preview = false, position = '' }) {
  const action = useRef(null);
  useEffect(() => { const before = document.activeElement; action.current?.focus(); return () => { if (before?.isConnected) before.focus(); }; }, [message.id]);
  const needsConfirmation = message.requireAcknowledgement && !preview;
  const typeLabel = LOGIN_MESSAGE_TYPES.find(([id]) => id === message.type)?.[1] || 'Informazione';
  return <><div className="login-message-backdrop" /><div className="login-message-shell" role="dialog" aria-modal="true" aria-labelledby="login-message-title" aria-describedby="login-message-body"><section className={`login-message-card login-message-${message.type || 'info'}`}>
    {!needsConfirmation && <button className="login-message-close" type="button" disabled={saving} aria-label={preview ? 'Chiudi anteprima' : 'Chiudi il messaggio'} onClick={onClose}><span aria-hidden="true">×</span></button>}
    <header className="login-message-header"><img className="login-message-logo" src="/images/hlc-scheduler-logo-horizontal-2.0-transparent.png" alt="HLC Scheduler 2.0" /><div><span className="login-message-eyebrow">{preview ? 'Anteprima · ' : ''}{typeLabel}</span><h2 id="login-message-title">{message.title || 'Messaggio importante'}</h2></div></header>
    <div className="login-message-divider" /><p className="login-message-text" id="login-message-body">{message.text}</p>
    {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
    <footer className="login-message-footer"><span>{preview ? 'Il messaggio non è ancora pubblicato.' : position || 'Comunicazione amministratore'}</span><button ref={action} className="btn btn-primary" type="button" disabled={saving} onClick={onClose}>{saving ? 'Registrazione…' : preview ? 'Chiudi anteprima' : needsConfirmation ? 'Ho letto' : 'Continua'}</button></footer>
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
  const close = async () => {
    if (!current || saving) return;
    const userId = user.id, id = current.id;
    setSaving(true); setError('');
    try { await Meteor.callAsync('hlc.readLoginMessage', id, Boolean(current.requireAcknowledgement)); if (sessionUser.current === userId) setQueue(value => value.filter(item => item !== id)); }
    catch (failure) { if (sessionUser.current === userId) setError(failure.reason || 'Impossibile registrare la lettura. Riprova.'); }
    finally { if (sessionUser.current === userId) setSaving(false); }
  };
  if (!ready || !user?.id || !['Presidente', 'CAS', 'GVP', 'SM'].includes(user.role) || shown.current.userId !== user.id || !current) return null;
  return <LoginMessageDialog message={current} onClose={close} saving={saving} error={error} position={queue.length > 1 ? `${queue.length} messaggi da leggere` : ''} />;
}

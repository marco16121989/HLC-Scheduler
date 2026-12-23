import { PasswordInput } from './PasswordInput.js';
import { useState } from 'react';
import { Meteor } from 'meteor/meteor';
import { useTracker } from 'meteor/react-meteor-data';
import { getLoginPasswordError } from '../../imports/api/loginPassword.js';
import { LoginPasswordFeedback } from './LoginPasswordFeedback.js';
import './InitialPasswordChange.css';

export function InitialPasswordBoundary({ children }) {
  const required = useTracker(() => Boolean(Meteor.user()?.profile?.mustChangePassword), []);
  return required ? <InitialPasswordChange /> : children;
}

export function InitialPasswordChange() {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = event => {
    event.preventDefault();
    if (saving) return;
    setError('');
    const passwordError = getLoginPasswordError(password);
    if (passwordError) return setError(passwordError);
    if (password !== confirmation) return setError('Le password non coincidono.');
    setSaving(true);
    Meteor.call('hlc.changeInitialPassword', { password, confirmPassword: confirmation }, methodError => {
      setSaving(false);
      if (methodError) return setError(methodError.reason || 'Impossibile cambiare la password. Riprova.');
      setPassword('');
      setConfirmation('');
    });
  };

  return <main className="initial-password-screen">
    <section className="card initial-password-card" aria-labelledby="initial-password-title">
      <div className="card-body p-4 p-md-5">
        <span className="badge text-bg-primary mb-3">Sicurezza dell’account</span>
        <h1 className="h3 mb-3" id="initial-password-title">Scegli la tua nuova password</h1>
        <p className="text-secondary">Stai usando la password iniziale. Per continuare a utilizzare il gestionale devi sostituirla con una password personale.</p>
        <form onSubmit={submit} noValidate>
          <label className="form-label" htmlFor="initial-password">Nuova password</label>
          <PasswordInput className="form-control" id="initial-password" type="password" autoComplete="new-password" autoFocus value={password} disabled={saving} onChange={event => { setPassword(event.target.value); setError(''); }} aria-describedby="initial-password-help" />
          <LoginPasswordFeedback password={password} id="initial-password-help" />
          <label className="form-label mt-3" htmlFor="initial-password-confirm">Conferma nuova password</label>
          <PasswordInput className="form-control" id="initial-password-confirm" type="password" autoComplete="new-password" value={confirmation} disabled={saving} onChange={event => { setConfirmation(event.target.value); setError(''); }} />
          <p className="text-secondary small mt-2">La password del backup rimane invariata.</p>
          {error && <div className="alert alert-danger" role="alert">{error}</div>}
          <button className="btn btn-primary w-100 mt-2" type="submit" disabled={saving}>{saving ? 'Salvataggio…' : 'Cambia password e continua'}</button>
          <button className="btn btn-link w-100 mt-2" type="button" disabled={saving} onClick={() => Meteor.logout(logoutError => { if (logoutError) setError('Impossibile uscire. Riprova.'); })}>Esci</button>
        </form>
      </div>
    </section>
  </main>;
}

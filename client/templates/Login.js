import { PasswordInput } from './PasswordInput.js';
import { Meteor } from "meteor/meteor";
import { useState } from "react";
import { useTracker } from 'meteor/react-meteor-data';
import { useSoftwareAccess } from "./SoftwareAccess.js";

export const Login = ({ theme, onToggleTheme }) => {
  const softwareAccess=useSoftwareAccess();
  const connected = useTracker(() => Meteor.status().connected, []);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = (event) => {
    event.preventDefault();
    if (!connected) { setError('Connessione al server non disponibile. Attendi il collegamento e riprova.'); return; }
    if (submitting) return;
    setSubmitting(true);
    Meteor.loginWithPassword(username.trim().toLowerCase(), password, (loginError) => {
      setSubmitting(false);
      setError(loginError ? loginError.error==='software-blocked'?loginError.reason:"Nome utente o password non validi." : "");
    });
  };

  return (
    <div className="page login-page">
      <button className="btn btn-outline-secondary theme-toggle-login" type="button" onClick={onToggleTheme} aria-label={theme === "dark" ? "Attiva tema giorno" : "Attiva tema notte"}>
        <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
        <span className="ms-2">{theme === "dark" ? "Tema giorno" : "Tema notte"}</span>
      </button>
      <main className="main login-main">
        <section className="card login-card">
          <img className="login-logo" src="/images/hlc-scheduler-logo-horizontal-2.0-transparent.png" alt="HLC Scheduler 2.0" width="2172" height="724" decoding="async" fetchPriority="high" />
          {softwareAccess.ready && softwareAccess.blocked && <div className="alert alert-warning" role="status"><strong className="d-block">Accesso temporaneamente sospeso</strong>{softwareAccess.message}<small className="d-block mt-2">Accesso riservato all’Admin fino alla riapertura.</small></div>}
          <form className="login-form" onSubmit={handleSubmit}>
            {!connected && <div className="alert alert-warning py-2 mb-0" role="status">Connessione al server in corso. Il gestionale riprova automaticamente; potrai accedere appena il collegamento sarà disponibile.</div>}
            {error && <div className="alert alert-danger py-2 mb-0" role="alert">{error}</div>}
            <label className="field-label">
              Nome utente
              <input
                type="text"
                value={username}
                onChange={(event) => { setUsername(event.target.value); setError(""); }}
                placeholder="Inserisci il nome utente"
                className="login-input"
                autoComplete="username"
                required
              />
            </label>
            <label className="field-label">
              Password
              <PasswordInput
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Inserisci la password"
                className="login-input"
                autoComplete="current-password"
                required
              />
            </label>
            <div className="login-actions">
              <button type="submit" className="button" disabled={submitting || !connected}>
                {submitting ? "Accesso..." : "Accedi"}
              </button>
            </div>
          </form>
        </section>
      </main>
    </div>
  );
};

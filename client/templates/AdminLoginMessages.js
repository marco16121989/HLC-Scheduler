import { useMemo, useState } from 'react';
import { Meteor } from 'meteor/meteor';
import { confirmAction } from './ConfirmDialog.js';
import { LoginMessageDialog } from './LoginMessageDialog.js';
import { LOGIN_MESSAGE_ROLES, LOGIN_MESSAGE_TYPES, loginMessageDay, isLoginMessageRecipient, isLoginMessageActive } from '../../imports/api/loginMessages.js';
import { getCasOrganizationId } from '../../imports/api/casOrganization.js';

const formatDate = value => value ? new Intl.DateTimeFormat('it-IT').format(new Date(`${value}T00:00:00`)) : '-';
const formatTime = value => value ? new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '—';
const accountName = user => [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || 'Utente';
const toggle = (values, id) => values.includes(id) ? values.filter(value => value !== id) : [...values, id];

function RecipientPicker({ label, options, selected, onChange }) {
  const [query, setQuery] = useState('');
  const found = options.filter(option => option.label.toLocaleLowerCase('it-IT').includes(query.trim().toLocaleLowerCase('it-IT')));
  return <fieldset className="login-message-picker"><legend>{label} <small>({selected.length} selezionati)</small></legend><input className="form-control mb-2" type="search" aria-label={`Cerca ${label.toLocaleLowerCase('it-IT')}`} placeholder="Cerca…" value={query} onChange={event => setQuery(event.target.value)} /><div className="login-message-picker-options">{found.map(option => <label key={option.id}><input className="form-check-input" type="checkbox" checked={selected.includes(option.id)} onChange={() => onChange(toggle(selected, option.id))} /><span>{option.label}</span></label>)}{!found.length && <p className="text-secondary mb-0">Nessun risultato.</p>}</div></fieldset>;
}

export const AdminLoginMessages = ({ messages = [], users = [] }) => {
  const [text, setText] = useState(''), [title, setTitle] = useState(''), [type, setType] = useState('info');
  const [startDate, setStartDate] = useState(loginMessageDay), [endDate, setEndDate] = useState(loginMessageDay);
  const [audienceMode, setAudienceMode] = useState('groups'), [roles, setRoles] = useState(() => LOGIN_MESSAGE_ROLES.map(([id]) => id));
  const [organizationMode, setOrganizationMode] = useState('all'), [organizationIds, setOrganizationIds] = useState([]), [userIds, setUserIds] = useState([]);
  const [frequency, setFrequency] = useState('every-login'), [requireAcknowledgement, setRequireAcknowledgement] = useState(false);
  const [saving, setSaving] = useState(false), [error, setError] = useState(''), [success, setSuccess] = useState(''), [preview, setPreview] = useState(null);
  const [report, setReport] = useState(null), [loadingReport, setLoadingReport] = useState('');
  const organizations = useMemo(() => users.filter(user => user.role === 'Presidente' && !user.disabled).map(user => ({ id: getCasOrganizationId(user), label: `${user.casMembership || 'CAS'} · ${accountName(user)}` })).sort((a, b) => a.label.localeCompare(b.label, 'it-IT')), [users]);
  const organizationById = new Map(organizations.map(item => [item.id, item.label]));
  const options = users.filter(user => !user.disabled && ['Presidente', 'CAS', 'GVP', 'SM'].includes(user.role)).map(user => ({ id: user.id, label: `${accountName(user)} · ${user.role === 'CAS' && user.isSecretary ? 'Segretario' : user.role === 'SM' ? 'Servitore di ministero' : user.role} · ${organizationById.get(getCasOrganizationId(user, users)) || 'CAS non specificato'}${user.username && user.username !== accountName(user) ? ` · ${user.username}` : ''}` })).sort((a, b) => a.label.localeCompare(b.label, 'it-IT'));
  const draft = { title, type, text, startDate, endDate, audienceMode, roles, organizationIds: organizationMode === 'all' ? [] : organizationIds, userIds, frequency, requireAcknowledgement };
  const recipientCount = audienceMode === 'groups' && organizationMode === 'selected' && !organizationIds.length ? 0 : users.filter(user => isLoginMessageRecipient(draft, user, users)).length;
  const validate = () => {
    if (!text.trim()) return 'Inserisci il messaggio.';
    if (!startDate || !endDate || startDate > endDate) return 'Seleziona un periodo valido.';
    if (audienceMode === 'groups' && !roles.length) return 'Seleziona almeno un ruolo.';
    if (audienceMode === 'groups' && organizationMode === 'selected' && !organizationIds.length) return 'Seleziona almeno un CAS oppure scegli Tutti i CAS.';
    if (audienceMode === 'users' && !userIds.length) return 'Seleziona almeno un utente.';
    if (!recipientCount) return 'Nessun utente attivo corrisponde alla selezione.';
    return '';
  };
  const createMessage = async event => {
    event.preventDefault(); if (saving) return;
    const invalid = validate(); setError(invalid); setSuccess(''); if (invalid) return;
    if (!await confirmAction(`Il messaggio sarà disponibile per ${recipientCount} utenti attualmente corrispondenti ai destinatari selezionati, dal ${formatDate(startDate)} al ${formatDate(endDate)}.`, { title: 'Pubblica comunicazione', confirmLabel: 'Pubblica messaggio', tone: 'primary' })) return;
    setSaving(true);
    try { await Meteor.callAsync('hlc.createLoginMessage', draft); setText(''); setTitle(''); setSuccess('Messaggio pubblicato.'); }
    catch (failure) { setError(failure.reason || 'Impossibile salvare il messaggio.'); }
    finally { setSaving(false); }
  };
  const deleteMessage = async message => {
    if (!await confirmAction('Eliminare questo messaggio e il relativo registro letture? Non verrà più mostrato agli utenti.')) return;
    try { await Meteor.callAsync('hlc.deleteLoginMessage', message.id); }
    catch (failure) { setError(failure.reason || 'Impossibile eliminare il messaggio.'); }
  };
  const loadReads = async message => {
    if (loadingReport) return;
    setLoadingReport(message.id); setError('');
    try { const rows = await Meteor.callAsync('hlc.getLoginMessageReads', message.id); setReport({ message, rows }); }
    catch (failure) { setError(failure.reason || 'Impossibile caricare le letture.'); }
    finally { setLoadingReport(''); }
  };
  const audienceLabel = message => message.audienceMode === 'users'
    ? `Utenti: ${(message.userIds || []).map(id => accountName(users.find(user => user.id === id) || { username: 'Account non disponibile' })).join(', ')}`
    : `${(message.roles || ['Presidente', 'Segretario', 'CAS', 'GVP']).map(role => LOGIN_MESSAGE_ROLES.find(([id]) => id === role)?.[1] || role).join(', ')} · ${message.organizationIds?.length ? message.organizationIds.map(id => organizationById.get(id) || 'CAS non disponibile').join('; ') : 'Tutti i CAS'}`;
  return <section className="admin-dashboard-card admin-login-messages">
    <div className="admin-card-heading"><div><span className="admin-eyebrow">Comunicazioni</span><h2>Messaggi mostrati al login</h2><p>Scegli destinatari, periodo e modalità di lettura.</p></div></div>
    {error && <div className="alert alert-danger py-2" role="alert">{error}</div>}{success && <div className="alert alert-success py-2" role="status">{success}</div>}
    <form className="admin-login-message-form" onSubmit={createMessage}>
      <fieldset disabled={saving} className="border-0 p-0 m-0">
        <div className="login-message-form-grid"><div><label className="form-label" htmlFor="admin-login-message-title">Titolo</label><input id="admin-login-message-title" className="form-control" maxLength={120} value={title} onChange={event => setTitle(event.target.value)} placeholder="Titolo della comunicazione" /></div><div><label className="form-label" htmlFor="admin-login-message-type">Tipologia</label><select className="form-select" id="admin-login-message-type" value={type} onChange={event => setType(event.target.value)}>{LOGIN_MESSAGE_TYPES.map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></div></div>
        <label className="form-label mt-3" htmlFor="admin-login-message-text">Messaggio</label><textarea className="form-control" id="admin-login-message-text" rows={4} maxLength={4000} value={text} onChange={event => setText(event.target.value)} placeholder="Scrivi il messaggio da mostrare agli utenti…" required />
        <section className="login-message-form-section"><h3>Destinatari</h3><div className="login-message-radio-row">{[['groups', 'Per ruolo e CAS'], ['users', 'Singoli utenti']].map(([value, label]) => <label key={value}><input className="form-check-input" type="radio" name="message-audience" checked={audienceMode === value} onChange={() => setAudienceMode(value)} />{label}</label>)}</div>
          {audienceMode === 'groups' ? <><div className="login-message-role-options">{LOGIN_MESSAGE_ROLES.map(([value, label]) => <label key={value}><input className="form-check-input" type="checkbox" checked={roles.includes(value)} onChange={() => setRoles(toggle(roles, value))} />{label}</label>)}</div><div className="login-message-radio-row mt-3">{[['all', 'Tutti i CAS'], ['selected', 'Solo i CAS selezionati']].map(([value, label]) => <label key={value}><input className="form-check-input" type="radio" name="message-organizations" checked={organizationMode === value} onChange={() => setOrganizationMode(value)} />{label}</label>)}</div>{organizationMode === 'selected' && <RecipientPicker label="CAS" options={organizations} selected={organizationIds} onChange={setOrganizationIds} />}<p className="small text-secondary mt-2 mb-0">Il messaggio raggiunge solo i ruoli scelti all’interno dei CAS indicati. Con Tutti i CAS sono inclusi anche gli account senza appartenenza configurata.</p></> : <><RecipientPicker label="Utenti" options={options} selected={userIds} onChange={setUserIds} /><p className="small text-secondary mt-2 mb-0">Ricevono il messaggio esclusivamente gli account selezionati, indipendentemente da ruolo e CAS.</p></>}
          <div className="login-message-recipient-count" role="status">{recipientCount} utenti attualmente destinatari</div>
        </section>
        <section className="login-message-form-section"><h3>Visualizzazione</h3><div className="login-message-form-grid"><div><label className="form-label" htmlFor="admin-login-message-start">Data di inizio</label><input className="form-control" id="admin-login-message-start" type="date" value={startDate} onChange={event => setStartDate(event.target.value)} required /></div><div><label className="form-label" htmlFor="admin-login-message-end">Data di fine</label><input className="form-control" id="admin-login-message-end" type="date" min={startDate || undefined} value={endDate} onChange={event => setEndDate(event.target.value)} required /></div><div><label className="form-label" htmlFor="admin-login-message-frequency">Frequenza</label><select className="form-select" id="admin-login-message-frequency" value={frequency} onChange={event => setFrequency(event.target.value)}><option value="every-login">A ogni accesso</option><option value="once">Una sola volta per utente</option></select></div></div><label className="login-message-check mt-3"><input className="form-check-input" type="checkbox" checked={requireAcknowledgement} onChange={event => setRequireAcknowledgement(event.target.checked)} /><span>Richiedi conferma di lettura con il pulsante “Ho letto”</span></label><p className="small text-secondary mb-0 mt-2">Le letture sono registrate per account e valgono su tutti i dispositivi. Con “A ogni accesso” il messaggio continua a comparire fino alla data di fine.</p></section>
        <div className="login-message-form-actions"><button className="btn btn-outline-primary" type="button" disabled={!text.trim()} onClick={() => setPreview({ ...draft, id: 'preview' })}>Anteprima</button><button className="btn btn-primary" type="submit" disabled={saving}>{saving ? 'Pubblicazione…' : 'Pubblica messaggio'}</button></div>
      </fieldset>
    </form>
    <div className="admin-login-message-list">{messages.map(message => <article key={message.id}><div className="login-message-saved-content"><div className="d-flex flex-wrap align-items-center gap-2 mb-2"><strong>{message.title || 'Messaggio importante'}</strong><span className={`badge ${isLoginMessageActive(message) ? 'text-bg-success' : message.endDate < loginMessageDay() ? 'text-bg-secondary' : 'text-bg-info'}`}>{isLoginMessageActive(message) ? 'Attivo' : message.endDate < loginMessageDay() ? 'Terminato' : 'Programmato'}</span><span className="badge text-bg-light border">{LOGIN_MESSAGE_TYPES.find(([id]) => id === message.type)?.[1] || 'Informazione'}</span></div><div className="small text-secondary mb-2">{formatDate(message.startDate)} – {formatDate(message.endDate)} · {message.frequency === 'once' ? 'Una sola volta' : 'A ogni accesso'}{message.requireAcknowledgement ? ' · Conferma richiesta' : ''}</div><p>{message.text}</p><div className="small text-secondary mt-2">{audienceLabel(message)}</div></div><div className="login-message-saved-actions"><button className="btn btn-outline-secondary btn-sm" type="button" onClick={() => setPreview(message)}>Anteprima</button><button className="btn btn-outline-primary btn-sm" type="button" disabled={Boolean(loadingReport)} onClick={() => loadReads(message)}>{loadingReport === message.id ? 'Caricamento…' : 'Letture'}</button><button className="btn btn-outline-danger btn-sm" type="button" onClick={() => deleteMessage(message)}>Elimina</button></div></article>)}{!messages.length && <p className="text-secondary mb-0">Nessun messaggio programmato.</p>}</div>
    {preview && <LoginMessageDialog message={preview} preview onClose={() => setPreview(null)} />}
    {report && <><button className="entity-modal-backdrop" type="button" aria-label="Chiudi registro letture" onClick={() => setReport(null)} /><div className="entity-modal-shell" role="dialog" aria-modal="true" aria-labelledby="login-message-report-title"><section className="card entity-modal-card login-message-read-report"><header className="card-header d-flex align-items-center"><h2 id="login-message-report-title" className="card-title">Letture · {report.message.title || 'Messaggio importante'}</h2><button className="btn-close ms-auto" type="button" aria-label="Chiudi registro letture" onClick={() => setReport(null)} /></header><div className="card-body"><p><strong>{report.rows.filter(row => row.seenAt).length}</strong> letture registrate · <strong>{report.rows.filter(row => row.acknowledgedAt).length}</strong> conferme esplicite</p><p className="small text-secondary">“Letto” indica che l’utente ha chiuso il messaggio; “Confermato” indica che ha premuto “Ho letto”. Il registro comprende anche eventuali destinatari precedenti.</p><div className="table-responsive"><table className="table align-middle"><thead><tr><th>Utente</th><th>Ruolo</th><th>Lettura</th><th>Conferma</th></tr></thead><tbody>{report.rows.map(row => <tr key={row.userId}><td>{row.name}{!row.currentRecipient && <small className="d-block text-secondary">Destinatario precedente</small>}</td><td>{row.role === 'SM' ? 'Servitore di ministero' : row.role}</td><td>{formatTime(row.seenAt)}</td><td>{formatTime(row.acknowledgedAt)}</td></tr>)}</tbody></table>{!report.rows.length && <p className="text-secondary">Nessun destinatario disponibile.</p>}</div></div><footer className="card-footer text-end"><button className="btn btn-primary" type="button" onClick={() => setReport(null)}>Chiudi</button></footer></section></div></>}
  </section>;
};

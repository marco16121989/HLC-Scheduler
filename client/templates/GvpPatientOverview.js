import { useState } from 'react';
import { getGvpOverviewPatients } from '../../imports/api/gvpPatientOverview.js';

export function GvpPatientOverview({ patients: sourcePatients, currentUser, presidentId, formatName, renderLocation, onOpen, onNotes }) {
  const patients = getGvpOverviewPatients(sourcePatients, currentUser, presidentId);
  const [search, setSearch] = useState(''), [filter, setFilter] = useState('Ricoverato'), [limit, setLimit] = useState(20);
  const isActive = patient => !['Dimesso', 'Deceduto', 'Trasferito'].includes(patient.status);
  const filtered = patients.filter(patient => (filter === 'scheduled' ? patient.admissionType === 'scheduled' && isActive(patient) && patient.status !== 'Ricoverato' : patient.status === filter) && formatName(patient).toLocaleLowerCase('it-IT').includes(search.trim().toLocaleLowerCase('it-IT')))
    .sort((a, b) => formatName(a).localeCompare(formatName(b), 'it-IT'));
  return <div className="gvp-overview">
    <div className="gvp-overview-columns"><section className="gvp-patients"><h1 className="gvp-patients-title">I miei pazienti</h1>
      <label className="visually-hidden" htmlFor="gvp-patient-search">Cerca tra i miei pazienti</label><input id="gvp-patient-search" className="form-control" type="search" value={search} placeholder="Cerca un paziente…" onChange={event => { setSearch(event.target.value); setLimit(20); }} />
      <div className="gvp-filters" aria-label="Filtra i pazienti">{[['scheduled', 'Programmato'], ['Ricoverato', 'Ricoverato']].map(([value, label]) => <button type="button" key={value} aria-pressed={filter === value} className={filter === value ? 'is-active' : ''} onClick={() => { setFilter(value); setLimit(20); }}>{label}</button>)}</div>
      <p className="gvp-result-count" role="status">{filtered.length} {filtered.length === 1 ? 'paziente' : 'pazienti'}</p>
      <div className="gvp-patient-cards">{filtered.slice(0, limit).map(patient => <article className="gvp-patient-card" key={patient.id}><div className="gvp-patient-card-heading"><h3>{formatName(patient)}</h3><span className="gvp-status">{patient.status || (patient.admissionType === 'scheduled' ? 'Programmato' : 'Senza stato')}</span></div>
        {renderLocation(patient)}
        <div className="gvp-card-actions"><button className="btn btn-primary" type="button" onClick={() => onOpen(patient)}>Apri scheda</button><button className="btn btn-outline-secondary" type="button" onClick={() => onNotes(patient)}>Note / Aggiungi nota</button></div>
      </article>)}</div>
      {filtered.length === 0 && <div className="gvp-empty">{patients.length ? 'Nessun paziente corrisponde ai filtri selezionati.' : 'Non hai pazienti assegnati al momento.'}</div>}
      {filtered.length > limit && <button className="btn btn-outline-primary mt-3" type="button" onClick={() => setLimit(value => value + 20)}>Mostra altri pazienti</button>}
    </section></div>
  </div>;
}

// Only fields owned by the patient form participate. Shared notes, audit entries,
// identity, permissions and archive metadata always come from the remote copy.
const fields = ['firstName','lastName','admissionType','status','followUpEnabled','transferNotes',
  'admissionDate','dischargeDate','pathology','doctorId','recommendedDoctorIds','casId','casIds','gvpId','gvpIds','notes','departmentHistory'];
const arrays = new Set(['recommendedDoctorIds','casIds','gvpIds','departmentHistory','details.phoneContacts']);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
const stable = value => JSON.stringify(plain(value) ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,JSON.parse(stable(value[key]))])) : value ?? null);
const equal = (a,b) => stable(a) === stable(b);
const read = (patient,path) => path.startsWith('details.') ? patient.details?.[path.slice(8)] : patient[path];
const write = (patient,path,value) => {
  const target=path.startsWith('details.') ? (patient.details ||= {}) : patient;
  const key=path.startsWith('details.') ? path.slice(8) : path;
  if(value === undefined)delete target[key];else target[key]=structuredClone(value);
};
function normalized(patient,path) {
  let value=read(patient,path);
  if(path==='casIds' || path==='gvpIds')return [...new Set([...(Array.isArray(value)?value:[]),patient[path==='casIds'?'casId':'gvpId']].filter(Boolean))];
  if(arrays.has(path))return Array.isArray(value)?value:[];
  if(path==='followUpEnabled')return Boolean(value);
  if(path==='admissionType')return value || 'emergency';
  if(path==='details.isMinorOrNewborn')return value || 'No';
  if(path==='details.sex')value=value==='Maschile'?'Maschio':value==='Femminile'?'Femmina':value;
  return value ?? '';
}
const linked = [
  {id:'clinical-status',label:'Stato, dimissione e follow up',paths:['status','followUpEnabled','transferNotes','dischargeDate']},
  {id:'assignment',label:'Reparto e assegnazioni',paths:['details.departmentId','details.hospitalName','details.hospitalDepartment','departmentHistory','doctorId','recommendedDoctorIds','casId','casIds']},
  {id:'gvp-assignment',label:'GVP assegnati',paths:['gvpId','gvpIds']},
];
export function mergePatientDraft(base,draft,remote,choices={}) {
  if(!base || !draft || !remote || (base.id || base._id)!==(remote.id || remote._id) ||
    (draft.id || draft._id)!==(remote.id || remote._id) || base.presidentId!==remote.presidentId)
    throw new Error('Impossibile confrontare schede di pazienti o CAS diversi.');
  if(remote.deleted || remote.__storedInDatabase || ['Dimesso','Deceduto','Trasferito'].includes(remote.status))
    throw new Error('Il paziente è stato concluso o archiviato. Le tue modifiche restano nella scheda e non saranno applicate al caso concluso.');
  const paths=[...fields,...new Set([...Object.keys(base.details || {}),...Object.keys(draft.details || {}),...Object.keys(remote.details || {})].map(key=>'details.'+key))];
  const result=structuredClone(remote),conflicts=[];
  const changed=(a,b,path)=>!equal(normalized(a,path),normalized(b,path));
  const groups=[...linked,...paths.filter(path=>!linked.some(group=>group.paths.includes(path))).map(path=>({id:path,paths:[path]}))];
  for(const group of groups) {
    const active=group.paths.filter(path=>paths.includes(path));
    const localChanged=active.some(path=>changed(base,draft,path));
    const remoteChanged=active.some(path=>changed(base,remote,path));
    if(!localChanged)continue;
    const collision=remoteChanged && active.some(path=>changed(draft,remote,path));
    if(collision)conflicts.push({...group,paths:active,local:Object.fromEntries(active.map(path=>[path,read(draft,path)])),remote:Object.fromEntries(active.map(path=>[path,read(remote,path)]))});
    if(!collision || choices[group.id]==='local')for(const path of active)write(result,path,read(draft,path));
  }
  return {patient:result,conflicts,unresolved:conflicts.filter(conflict=>!['local','remote'].includes(choices[conflict.id]))};
}

export function isPatientVersionConflict(error) {
  return error?.error==='backup-conflict' || error?.code==='patient-stale' ||
    /Il paziente è stato aggiornato\. Ricarica la scheda prima di salvare\./.test(error?.reason || error?.message || '');
}

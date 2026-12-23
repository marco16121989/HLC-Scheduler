import { SPECIALIZATION_COLUMNS } from './annualReport.js';

export const canManageDoctorHlc30 = user => {
  const profile=user?.profile || user;
  return profile?.role==='Presidente' || (profile?.role==='CAS' && profile.isSecretary===true);
};

// Used by both the full-list and incremental write endpoints. A client that
// cannot manage this field must omit it from $set, including during concurrent
// updates. Both endpoints update existing documents without unsetting absent fields.
export async function prepareDoctorHlc30Records(records,actor,findExisting) {
  const allowed=new Set(SPECIALIZATION_COLUMNS.flat());
  const prepared=[];
  for(const record of records) {
    const next={...record},existing=await findExisting(record.id || record._id);
    if(existing && existing.presidentId!==record.presidentId)
      throw Object.assign(new Error('Medico di un altro CAS.'),{error:'not-authorized'});
    if(canManageDoctorHlc30(actor) && Object.hasOwn(record,'hlc30Specializations')) {
      const values=record.hlc30Specializations;
      if(!Array.isArray(values) || values.length>64 || values.some(value=>typeof value!=='string' || !allowed.has(value)))
        throw Object.assign(new Error('Seleziona i reparti disponibili nel modulo Hlc-30.'),{error:'invalid-hlc30'});
      next.hlc30Specializations=[...new Set(values)];
    }else delete next.hlc30Specializations;
    prepared.push(next);
  }
  return prepared;
}

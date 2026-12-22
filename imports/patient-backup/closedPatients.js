import { CLOSED_PATIENT_HIDDEN_FIELDS, shouldMaskPatientIdentity } from '../api/patientPrivacy.js';

export const CLOSED_PATIENT_MASK = '********';
export function prepareClosedPatient(patient) {
  if(!patient || patient.deleted || !shouldMaskPatientIdentity(patient))throw new Error('Il paziente non soddisfa le regole di archiviazione.');
  const result=structuredClone(patient);
  delete result.__backupVersion;delete result.__storedInDatabase;delete result.__patientArchive;
  for(const field of CLOSED_PATIENT_HIDDEN_FIELDS) {
    const parts=field.split('.');let cursor=result;
    for(const part of parts.slice(0,-1))cursor=cursor[part] ||= {};
    cursor[parts.at(-1)]=CLOSED_PATIENT_MASK;
  }
  result.changeHistory=(result.changeHistory || []).map(entry=>CLOSED_PATIENT_HIDDEN_FIELDS.includes(entry.field)
    ?{...entry,oldValue:CLOSED_PATIENT_MASK,newValue:CLOSED_PATIENT_MASK}:entry);
  return result;
}

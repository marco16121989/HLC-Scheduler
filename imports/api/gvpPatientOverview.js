import { getPatientsForView } from './patientFollowUp.js';
import { CLOSED_PATIENT_HIDDEN_FIELDS, shouldMaskPatientIdentity } from './patientPrivacy.js';

export function getGvpOverviewPatients(patients, user, presidentId) {
  if (user?.role !== 'GVP' || !user.id || !presidentId) return [];
  return getPatientsForView(patients, user, presidentId, false).filter(patient =>
    [...(Array.isArray(patient.gvpIds) ? patient.gvpIds : []), patient.gvpId, ...(Array.isArray(patient.casIds) ? patient.casIds : []), patient.casId].includes(user.id),
  ).map(patient => {
    if (!shouldMaskPatientIdentity(patient)) return patient;
    const masked = { ...patient, details: { ...(patient.details || {}) } };
    for (const field of CLOSED_PATIENT_HIDDEN_FIELDS) {
      const parts = field.split('.'), last = parts.pop(); let target = masked;
      for (const part of parts) target = target[part] ||= {};
      target[last] = '********';
    }
    return masked;
  });
}

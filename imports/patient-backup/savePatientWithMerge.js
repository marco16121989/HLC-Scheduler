import { isPatientVersionConflict, mergePatientDraft } from './patientMerge.js';

// Every retry is compared with the ORIGINAL draft and base, so an update read
// during a previous attempt is never mistaken for a new local edit.
export async function savePatientWithMerge({base,draft,save,reload,onConflict,validate=()=>{},checkSession=()=>{},maxAttempts=4}) {
  const original=structuredClone(draft),initial=structuredClone(base);
  let candidate=structuredClone(original),latest=null;
  for(let attempt=0;attempt<maxAttempts;attempt++) {
    checkSession();
    try {validate(candidate);}
    catch(error) {
      if(latest){error.mergedPatient=candidate;error.mergeBase=latest;}
      throw error;
    }
    try {
      await save(candidate);checkSession();
      return candidate;
    }catch(error) {
      checkSession();
      if(!isPatientVersionConflict(error))throw error;
      latest=await reload(original.id || original._id);checkSession();
      const merged=mergePatientDraft(initial,original,latest);
      if(merged.conflicts.length) {
        onConflict({base:initial,draft:original,remote:latest});
        return false;
      }
      candidate=merged.patient;
    }
  }
  throw new Error('Il paziente continua a ricevere aggiornamenti. Le tue modifiche sono conservate nella scheda: premi nuovamente Salva tra qualche istante.');
}

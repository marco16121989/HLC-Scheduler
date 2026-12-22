import { getPagePermission } from '../constants/pagePermissions.js';
import { isFollowUpPatient, canViewPatientFollowUp, withFollowUpActivationDate } from '../api/patientFollowUp.js';
import { preparePatientPhoneContacts, removesPatientPhoneNumber } from '../api/patientPhoneContacts.js';
import { shouldMaskPatientIdentity, CLOSED_PATIENT_HIDDEN_FIELDS } from '../api/patientPrivacy.js';
const closed = patient => ['Dimesso','Deceduto','Trasferito'].includes(patient?.status);
export const patientMethods = new Set(['getPatientDetails','applyPatientChanges','updatePatientPhoneNumbers','stopPatientFollowUp',
  'updateTransferredPatientNotes','addPatientNote','updatePatientNote','deletePatientNote','addPatientCasNote','updatePatientCasNote','deletePatientCasNote']);
const text = value => String(value || '').trim().slice(0,4000);
export function maskedPatient(patient) {
  if(!patient) return patient;
  const result=structuredClone(patient);
  if(shouldMaskPatientIdentity(result)) {
    result.firstName=result.lastName='********';
    if(result.details?.maidenName) result.details.maidenName='********';
    result.changeHistory=(result.changeHistory || []).map(entry=>CLOSED_PATIENT_HIDDEN_FIELDS.includes(entry.field)?{...entry,oldValue:'********',newValue:'********'}:entry);
  }
  return result;
}
function writable(actor, patient, casId) {
  if(!['Presidente','CAS'].includes(actor.profile.role) || !getPagePermission({...actor.profile},'patients').edit || patient.presidentId!==casId) throw new Error('Non puoi modificare questo paziente.');
  if(isFollowUpPatient(patient) && !canViewPatientFollowUp(actor,patient)) throw new Error('Follow up non disponibile.');
}
function audit(before, after, actor) {
  const flatten=(value,prefix='',out={})=>{
    if(value && typeof value==='object' && !Array.isArray(value) && !(value instanceof Date)) {
      Object.entries(value).forEach(([key,item])=>{if(!['id','_id','presidentId','changeHistory','__backupVersion','_backupNotifications','createdAt','updatedAt'].includes(key))flatten(item,prefix?prefix+'.'+key:key,out);});
    } else if(prefix) out[prefix]=value==null?'':typeof value==='object'?JSON.stringify(value):String(value);
    return out;
  };
  const a=flatten(before || {}),b=flatten(after);
  return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(key=>a[key]!==b[key]).map(field=>({
    id:crypto.randomUUID(),field,oldValue:a[field] || '',newValue:b[field] || '',changedAt:new Date(),changedById:actor._id,
    changedByName:actor.username || actor.profile.role,changedByRole:actor.profile.role
  }));
}
export function applyPatientOperation({method,args,patients,actor,casId,members,commandId,commandCreatedAt}) {
  const changes=[], removed=[];
  const get=id=>{const patient=patients.get(id);return patient?.deleted?undefined:patient;};
  const checked=id=>{const p=get(id);if(!p)throw new Error('Paziente non disponibile.');return structuredClone(p);};
  if(method==='getPatientDetails') {
    const patient=checked(args[0]);
    if(isFollowUpPatient(patient) && !canViewPatientFollowUp(actor,patient))throw new Error('Paziente non disponibile.');
    return {result:maskedPatient(patient),changes,removed};
  }
  if(method==='applyPatientChanges') {
    const input=args[0];
    if(!Array.isArray(input?.upserts) || !Array.isArray(input.removedIds)) throw new Error('Modifiche non valide.');
    for(const id of input.removedIds) {
      const current=checked(id);writable(actor,current,casId);
      if(closed(current) && actor.profile.role!=='Presidente')throw new Error('Solo il Presidente può eliminare un paziente concluso.');
      removed.push(current);
    }
    for(const incoming of input.upserts) {
      const id=incoming.id || incoming._id || crypto.randomUUID(), before=get(id);
      const next={...before,...structuredClone(incoming),_id:id,id,presidentId:casId};
      writable(actor,next,casId);
      if(incoming.presidentId && incoming.presidentId!==casId)throw new Error('Paziente di un altro CAS.');
      if(before && incoming.__backupVersion!==before.__backupVersion)throw new Error('Il paziente è stato aggiornato. Ricarica la scheda prima di salvare.');
      if(closed(before))throw new Error('Un paziente concluso non può essere modificato.');
      for(const field of ['casIds','gvpIds']) {
        const ids=[...new Set([...(next[field] || []),next[field==='casIds'?'casId':'gvpId']].filter(Boolean))];
        if(ids.some(id=>!members.some(member=>member._id===id && !member.profile.disabled &&
          (field==='casIds'?['Presidente','CAS'].includes(member.profile.role):member.profile.role==='GVP'))))throw new Error('Assegnazione esterna al CAS o non valida.');
      }
      const updated=withFollowUpActivationDate(next,before);
      updated.changeHistory=[...(before?.changeHistory || []),...audit(before,updated,actor)];
      changes.push(updated);
    }
    return {result:true,changes,removed};
  }
  const patient=checked(args[0]), role=actor.profile.role;
  if(role==='GVP') {
    if(!['addPatientNote','updatePatientNote','deletePatientNote'].includes(method) ||
      ![...(patient.gvpIds || []),patient.gvpId].includes(actor._id) || isFollowUpPatient(patient)) throw new Error('Operazione non autorizzata per il GVP.');
  } else writable(actor,patient,casId);
  let result=true;
  if(method==='updatePatientPhoneNumbers') {
    if(closed(patient))throw new Error('Paziente concluso.');
    if(args[3]!==undefined && args[3]!==patient.__backupVersion)throw new Error('Il paziente è stato aggiornato. Ricarica la scheda prima di salvare.');
    const input=args[1] || {},updates={};
    for(const key of ['patientPhone','elderName','elderPhone']) if(input[key]!==undefined)updates[key]=String(input[key]).trim();
    if(input.phoneContacts!==undefined) {
      const prepared=preparePatientPhoneContacts(input.phoneContacts);if(!prepared.valid)throw new Error('Completa nome e numero dei contatti.');updates.phoneContacts=prepared.contacts;
    }
    if(removesPatientPhoneNumber(patient.details,updates) && args[2]!==true)throw new Error('La cancellazione dei numeri richiede conferma.');
    patient.details={...patient.details,...updates};result=updates;
  } else if(method==='stopPatientFollowUp') {
    if(!canViewPatientFollowUp(actor,patient))throw new Error('Follow up non disponibile.');
    patient.followUpEnabled=false;patient.followUpStoppedAt=new Date();
  } else if(method==='updateTransferredPatientNotes') {
    if(patient.status!=='Trasferito' || !text(args[1]))throw new Error('Note del trasferimento non valide.');
    patient.transferNotes=text(args[1]);result=patient.transferNotes;
  } else {
    const casNote=method.includes('CasNote'), field=casNote?'casNotes':'gvpNotes';
    if(casNote && role==='GVP')throw new Error('Le note CAS sono riservate al CAS.');
    if(!Array.isArray(patient[field]))patient[field]=patient[field]?[{id:'legacy-'+patient._id,text:patient[field],author:'Archivio precedente'}]:[];
    if(method.startsWith('add')) {
      if(!text(args[1]))throw new Error('Inserisci una nota.');
      const note={id:commandId?`${actor._id}:${commandId}`:crypto.randomUUID(),text:text(args[1]),authorId:actor._id,author:actor.username || role,authorRole:role,createdAt:commandCreatedAt?new Date(commandCreatedAt):new Date()};
      patient[field].push(note);result=note;
    } else {
      const note=patient[field].find(n=>n.id===args[1] && n.authorId===actor._id);
      if(!note)throw new Error('Puoi modificare o eliminare soltanto le tue note.');
      if(method.startsWith('delete'))patient[field]=patient[field].filter(n=>n!==note);
      else {if(!text(args[2]))throw new Error('Inserisci una nota.');note.text=text(args[2]);note.updatedAt=new Date();result={text:note.text,updatedAt:note.updatedAt};}
    }
  }
  patient.updatedAt=new Date();patient.changeHistory=[...(patient.changeHistory || []),...audit(get(patient._id),patient,actor)];
  changes.push(patient);return {result,changes,removed};
}

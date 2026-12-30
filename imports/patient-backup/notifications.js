import { isFollowUpPatient } from '../api/patientFollowUp.js';
const ids=(patient,kind)=>[...new Set([...(patient?.[kind+'Ids'] || []),patient?.[kind+'Id']].filter(Boolean))];
export function withPatientNotifications(before,after,actor,members) {
  const notices=[...(before?._backupNotifications || [])],patient=after.deleted?before:after;
  const presidents=members.filter(member=>member.profile?.role==='Presidente' && (member.profile.presidentId || member._id)===patient.presidentId).map(member=>member._id);
  const coordinators=[...new Set([...presidents,...ids(patient,'cas')])];
  const gvp=ids(patient,'gvp'),name=`${patient.lastName || ''} ${patient.firstName || ''}`.trim();
  const add=(recipients,type,message,noteText)=>{
    for(const recipientId of new Set(recipients)) {
      if(recipientId===actor._id || !members.some(u=>u._id===recipientId && !u.profile.disabled))continue;
      notices.push({_id:'pb-'+crypto.randomUUID(),recipientId,type,patientId:patient._id,patientName:name,senderName:actor.username,
        noteText,message,createdAt:new Date(),readAt:null});
    }
  };
  if(after.deleted)add([...coordinators,...gvp],'patient-deleted',`${actor.username} ha eliminato il paziente ${name}.`);
  else {
    add(gvp.filter(id=>!ids(before,'gvp').includes(id)),'patient-assignment',`Ti è stato assegnato il paziente ${name}.`);
    if(actor.profile.role==='Presidente')add(ids(patient,'cas').filter(id=>!ids(before,'cas').includes(id)),'patient-assignment',`Ti è stato assegnato il paziente ${name}.`);
    add(ids(before,'gvp').filter(id=>!gvp.includes(id)),'patient-unassignment',`Non sei più assegnato al paziente ${name}.`);
    if(after.status==='Dimesso' && before?.status!=='Dimesso')add(gvp,'patient-discharged',`Il paziente ${name} è stato dimesso.`);
    if(after.status==='Deceduto' && before?.status!=='Deceduto')add(presidents,'patient-deceased',`Il paziente ${name} è stato indicato come deceduto.`);
    for(const field of ['gvpNotes','casNotes'])for(const note of Array.isArray(after[field])?after[field]:[]) {
      if((Array.isArray(before?.[field])?before[field]:[]).some(n=>n.id===note.id))continue;
      const recipients=field==='casNotes' || actor.profile.role==='GVP'?coordinators:isFollowUpPatient(after)?[]:gvp;
      add(recipients,field==='casNotes'?'patient-cas-note':'patient-note',`${actor.username} ha aggiunto una nota${field==='casNotes'?' CAS':''} per ${name}.`,note.text);
    }
  }
  return {...after,_backupNotifications:notices.slice(-500)};
}
export function patientNotifications(patients,user,reads={},now=new Date()) {
  const notices=[];
  const start=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  for(const patient of patients) {
    notices.push(...(patient._backupNotifications || []).filter(n=>n.recipientId===user._id));
    if(patient.deleted || patient.admissionType!=='scheduled' || ['Dimesso','Deceduto','Trasferito'].includes(patient.status))continue;
    const isPresident=user.profile?.role==='Presidente' && (user.profile.presidentId || user._id)===patient.presidentId;
    if(!isPresident && ![...ids(patient,'cas'),...ids(patient,'gvp')].includes(user._id))continue;
    const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(patient.admissionDate || '');if(!match)continue;
    const admission=new Date(+match[1],+match[2]-1,+match[3]),days=Math.round((admission-start)/86400000);
    if(![7,2].includes(days))continue;
    notices.push({_id:`pb-reminder-${patient._id}-${patient.admissionDate}-${days}`,recipientId:user._id,type:'scheduled-admission-reminder',patientId:patient._id,
      message:`Il ricovero programmato di ${patient.lastName || ''} ${patient.firstName || ''} è previsto tra ${days} giorni.`,senderName:'Sistema',createdAt:start,readAt:null});
  }
  return notices.map(n=>({...n,readAt:reads[n._id] || null}));
}

// Al server passano soltanto riferimenti tecnici: mai nomi, messaggi o testo delle note.
export function newPatientEmailNotices(before, after) {
  const previous = new Set((before?._backupNotifications || []).map(notice => notice._id));
  return (after?._backupNotifications || []).filter(notice => !previous.has(notice._id))
    .map(notice => ({ patientId: after._id, recipientId: notice.recipientId, type: notice.type, notificationId: notice._id }));
}

export function patientEmailReminderPlan(patient, members, now = new Date()) {
  const plan = { patientId: patient._id, version: patient.__backupVersion || 0, reminders: [] };
  if (patient.deleted || patient.admissionType !== 'scheduled' || ['Dimesso', 'Deceduto', 'Trasferito'].includes(patient.status) || !/^\d{4}-\d{2}-\d{2}$/.test(patient.admissionDate || '')) return plan;
  const date = new Date(patient.admissionDate + 'T08:00:00Z');
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== patient.admissionDate) return plan;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(now);
  const assigned = new Set([...ids(patient, 'cas'), ...ids(patient, 'gvp')]);
  const recipients = members.filter(member => !member.profile?.disabled && (assigned.has(member._id) || member.profile?.role === 'Presidente' && (member.profile.presidentId || member._id) === patient.presidentId));
  for (const daysBefore of [7, 2]) {
    const due = new Date(+date - daysBefore * 86400000);
    if (due.toISOString().slice(0, 10) < today) continue;
    for (const member of recipients) plan.reminders.push({ recipientId: member._id, daysBefore, dueAt: due.toISOString(), scheduleKey: patient.admissionDate });
  }
  return plan;
}

import { createHash } from 'node:crypto';
import { isFollowUpPatient } from '../imports/api/patientFollowUp.js';
import { getPagePermission } from '../imports/constants/pagePermissions.js';
import { notificationTarget } from '../imports/api/notificationLinks.js';

const problem = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => { throw problem('invalid-notification', 'Riferimenti della notifica non validi.'); };
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 150;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const kinds = ['patient-note', 'patient-cas-note', 'patient-assignment', 'patient-unassignment', 'patient-discharged', 'patient-deceased', 'patient-deleted'];
const messages = {
  'patient-note': 'È stata aggiunta una nuova nota GVP.', 'patient-cas-note': 'È stata aggiunta una nuova nota CAS.',
  'patient-assignment': 'Ti è stato assegnato un paziente.', 'patient-unassignment': 'È stata rimossa una tua assegnazione a un paziente.',
  'patient-discharged': 'Un paziente a te assegnato è stato dimesso.', 'patient-deceased': 'È stato registrato il decesso di un paziente.',
  'patient-deleted': 'È stata eliminata una scheda paziente che ti coinvolgeva.', 'event-invitation': 'Hai ricevuto un invito a un evento.',
};
export function createPatientNotificationEmails({ collection, getRecipient, organizationOf, sendEmail, systemNotificationExists = async () => true, log = console.error, now = () => new Date() }) {
  collection.deny({ insert: () => true, update: () => true, remove: () => true });
  function prepare(changes, members, writer, previous = { records: {} }) {
    const notices = changes.emailNotices || [];
    if (!Array.isArray(notices) || notices.length > 50000 || !Array.isArray(changes.records) || changes.archives && !Array.isArray(changes.archives)) invalid();
    return notices.map(notice => {
      if (!notice || Object.keys(notice).some(key => !['patientId', 'recipientId', 'type', 'notificationId'].includes(key)) || !id(notice.patientId) || !id(notice.recipientId) || notice.notificationId !== undefined && !id(notice.notificationId) || !kinds.includes(notice.type)) invalid();
      const record = [...changes.records, ...(changes.archives || [])].find(item => item.id === notice.patientId);
      const recipient = members.find(user => user._id === notice.recipientId);
      if (!record || !Number.isSafeInteger(record.expectedVersion) || record.expectedVersion < 0 || !recipient) invalid();
      if (recipient.profile?.disabled) return null;
      if (recipient.profile.role === 'GVP') {
        const assignedArchive = record.patient && !isFollowUpPatient(record.patient) && [...(record.patient.gvpIds || []), record.patient.gvpId].includes(recipient._id);
        const old = previous.records?.[record.id];
        const removedAssignment = ['patient-unassignment', 'patient-deleted'].includes(notice.type) && (old?.views?.[recipient._id] || old?.revoked?.includes(recipient._id));
        if (['patient-cas-note', 'patient-deceased'].includes(notice.type) || !(record.views?.[recipient._id] || assignedArchive || removedAssignment)) invalid();
      } else if (!['Presidente', 'CAS'].includes(recipient.profile.role)) invalid();
      if (notice.type === 'patient-deceased' && recipient.profile.role !== 'Presidente') invalid();
      return { patientId: record.id, version: record.expectedVersion + 1, recipientId: recipient._id, type: notice.type, ...(notice.notificationId ? { notificationId: notice.notificationId } : {}) };
    }).filter(Boolean);
  }
  async function put(job, key) {
    const _id = digest(key);
    try { await collection.upsertAsync({ _id }, { $setOnInsert: { status: 'queued', attempts: 0, availableAt: now(), ...job, createdAt: now() } }); }
    catch (error) { if (error.code !== 11000) throw error; }
    return _id;
  }
  async function enqueue(cas, notices) {
    for (const notice of notices) await put({ ...notice, cas, source: 'patient' }, [cas, notice.patientId, notice.notificationId || notice.version, notice.recipientId, notice.type]);
  }
  async function enqueueSystem(notification) {
    const recipient = await getRecipient(notification.recipientId);
    if (!recipient) return;
    await put({ source: 'server', notificationId: notification._id, ...(notification.eventId ? { eventId: notification.eventId } : {}), ...(notification.patientId ? { patientId: notification.patientId } : {}), cas: await organizationOf(recipient) || '', recipientId: recipient._id, type: notification.type }, ['server', notification._id, recipient._id]);
  }
  function prepareReminders(plans, members, records) {
    if (!Array.isArray(plans) || plans.length > 100) invalid();
    return plans.map(plan => {
      if (!plan || Object.keys(plan).some(key => !['patientId', 'version', 'reminders'].includes(key)) || !id(plan.patientId) || !Number.isSafeInteger(plan.version) || !Array.isArray(plan.reminders) || plan.reminders.length > members.length * 2) invalid();
      const record = records[plan.patientId];
      if (!record || record.version !== plan.version) throw problem('backup-conflict', 'Il paziente è cambiato: aggiorna i promemoria dopo la sincronizzazione.');
      const reminders = plan.reminders.map(item => {
        if (!item || Object.keys(item).some(key => !['recipientId', 'daysBefore', 'dueAt', 'scheduleKey'].includes(key)) || ![2, 7].includes(item.daysBefore) || !id(item.recipientId) || !/^\d{4}-\d{2}-\d{2}$/.test(item.scheduleKey || '') || typeof item.dueAt !== 'string') invalid();
        const expected = new Date(item.scheduleKey + 'T08:00:00Z');
        if (!Number.isFinite(+expected) || expected.toISOString().slice(0, 10) !== item.scheduleKey || new Date(+expected - item.daysBefore * 86400000).toISOString() !== item.dueAt) invalid();
        const recipient = members.find(user => user._id === item.recipientId);
        if (!recipient || !['Presidente', 'CAS', 'GVP'].includes(recipient.profile?.role) || record.archived || recipient.profile.role === 'GVP' && !record.views?.[recipient._id]) invalid();
        return recipient.profile.disabled ? null : item;
      }).filter(Boolean);
      return { patientId: plan.patientId, version: plan.version, reminders };
    });
  }
  async function schedule(cas, plans) {
    for (const plan of plans) {
      const planId = digest([cas, plan.patientId, 'reminder-plan']);
      const jobs = plan.reminders.map(reminder => ({ ...reminder, cas, patientId: plan.patientId, source: 'reminder', type: 'scheduled-admission-reminder', planId }));
      const keys = jobs.map(job => [cas, plan.patientId, job.scheduleKey, job.daysBefore, job.recipientId]);
      let accepted = false;
      for (let attempt = 0; attempt < 4; attempt++) {
        const old = await collection.findOneAsync(planId);
        if (old && old.version > plan.version) break;
        try {
          await collection.upsertAsync({ _id: planId, version: old ? old.version : { $exists: false } }, { $set: { status: 'plan', cas, patientId: plan.patientId, version: plan.version, allowedIds: keys.map(digest), updatedAt: now() } });
          accepted = true; break;
        } catch (error) { if (error.code !== 11000) throw error; }
      }
      if (!accepted) continue;
      for (let i = 0; i < jobs.length; i++) await put({ ...jobs[i], availableAt: new Date(jobs[i].dueAt) }, keys[i]);
    }
  }
  let running = false;
  async function drain() {
    if (running) return;
    running = true;
    try {
      await collection.updateAsync({ status: 'sending', leaseUntil: { $lte: now() } }, { $set: { status: 'queued', availableAt: now() } }, { multi: true });
      const jobs = await collection.find({ status: 'queued', availableAt: { $lte: now() } }, { sort: { availableAt: 1 }, limit: 30 }).fetchAsync();
      for (const job of jobs) {
        const attempts = (job.attempts || 0) + 1;
        if (!await collection.updateAsync({ _id: job._id, status: 'queued', availableAt: { $lte: now() } }, { $set: { status: 'sending', leaseUntil: new Date(+now() + 120000) }, $inc: { attempts: 1 } })) continue;
        try {
          const recipient = await getRecipient(job.recipientId), role = recipient?.profile?.role;
          const validRole = job.source === 'server' ? ['Presidente', 'CAS', 'GVP', 'Admin'].includes(role) || role === 'SM' && job.type === 'event-invitation' && getPagePermission(recipient.profile, 'events').view : ['Presidente', 'CAS', 'GVP'].includes(role);
          const plan = job.source === 'reminder' ? await collection.findOneAsync(job.planId) : null;
          if (!recipient || recipient.profile?.disabled || !validRole || job.type === 'patient-cas-note' && role === 'GVP' || job.type === 'patient-deceased' && role !== 'Presidente' || (await organizationOf(recipient) || '') !== job.cas ||
            job.source === 'server' && !await systemNotificationExists(job) || job.source === 'reminder' && (!plan?.allowedIds?.includes(job._id) || job.dueAt.slice(0,10) < new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(now()))) {
            await collection.updateAsync(job._id, { $set: { status: 'skipped', finishedAt: now() } }); continue;
          }
          const body = job.source === 'reminder' ? `Un ricovero programmato è previsto tra ${job.daysBefore} giorni.` : messages[job.type] || 'Hai una nuova notifica.';
          const sent = await sendEmail({ recipientId: job.recipientId, message: body + ' Accedi al gestionale per consultare i dettagli.', target: notificationTarget(job) });
          await collection.updateAsync(job._id, { $set: { status: sent === false ? 'skipped' : 'sent', finishedAt: now() } });
        } catch (error) {
          await collection.updateAsync(job._id, { $set: { status: attempts >= 5 ? 'failed' : 'queued', availableAt: new Date(+now() + Math.min(60, 2 ** attempts) * 60000), errorCode: String(error.code || error.error || error.name || 'email-error').slice(0, 60) } });
          log('Email di notifica non inviata; stato registrato nella coda.', String(error.code || error.error || error.name || 'email-error'));
        }
      }
    } finally { running = false; }
  }
  return { prepare, enqueue, enqueueSystem, prepareReminders, schedule, drain };
}

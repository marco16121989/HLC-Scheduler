import { emailActionUrl, notificationTarget } from '../imports/api/notificationLinks.js';
import { createPatientNotificationEmails } from './patient-notification-emails.js';
import { createLoginMessages } from './login-messages.js';
import { createMinistryServantPolicy } from './ministry-servants.js';
import { createCasDoctorAssignmentMethod } from './cas-doctor-assignments.js';
import { createCasPresidentDetailsMethod } from './cas-president-details.js';
import { createPresidentHandoverMethod } from './president-handover.js';
import { createStandalonePresidentHandover } from './president-handover-standalone.js';
import { findCasPresident } from '../imports/api/casOrganization.js';
import { createAccountPolicy } from './account-policy.js';
import { getLoginPasswordError } from '../imports/api/loginPassword.js';
import { Meteor } from "meteor/meteor";
import { prepareDoctorHlc30Records } from '../imports/api/doctorHlc30.js';
import { MongoInternals } from 'meteor/mongo';
import { registerPatientBackups, patientDeviceMethods } from './patient-backups.js';
import { createSoftwareAccess } from './software-access.js';
import { WebApp } from "meteor/webapp";
import { Accounts } from "meteor/accounts-base";
import { Random } from "meteor/random";
import { check, Match } from "meteor/check";
import webpush from "web-push";
import nodemailer from "nodemailer";
import { buildEmailHtml } from "./emailTemplate.js";
import { SOFTWARE_UPDATES } from "./softwareUpdates.js";
import { canViewPatientFollowUp, getFollowUpPatientSelector, isFollowUpPatient, NON_FOLLOW_UP_PATIENT_SELECTOR, withFollowUpActivationDate } from "../imports/api/patientFollowUp.js";
import {
  AccessLogsCollection,
  LoginMessagesCollection,
  LoginMessageReadsCollection,
  SoftwareAccessCollection,
  AbsencesCollection,
  AnnualReportsCollection,
  DepartmentsCollection,
  DoctorsCollection,
  EventsCollection,
  EmailSettingsCollection,
  PatientNotificationEmailQueueCollection,
  HospitalsCollection,
  HospitalityOffersCollection,
  NotificationsCollection,
  SoftwareUpdatesCollection,
  SoftwareUpdateReadsCollection,
  PatientsCollection,
  PresentationsCollection,
  PushSettingsCollection,
  PushSubscriptionsCollection,
  SupportRequestsCollection,
  UsefulFilesCollection,
} from "/imports/api/links";
import { formatUserName } from "/imports/utils/formatUserName";
import { DEFAULT_DEPARTMENT_NAMES } from "/imports/constants/departments";
import { isProtectedPresidentAccount } from "/imports/constants/userProtection";
import { MANAGEABLE_PAGES, getPagePermission } from "/imports/constants/pagePermissions";
import { normalizeImportValue, importProfessionalRoles } from "../imports/api/doctorExcelImport.js";
import { normalizeGvpPatientSharedFields } from "/imports/constants/gvpPatientSharing";
import { getGvpUsersSelector } from "../imports/api/userDirectory.js";
import { preparePatientPhoneContacts, removesPatientPhoneNumber } from "../imports/api/patientPhoneContacts.js";
import { legacyGvpOrganizationSelector } from "../imports/api/patientAssignmentUsers.js";
import { buildUserProfileUpdate, hasUserProfileChanges } from "../imports/api/userProfileUpdates.js";
import { gvpPatientProjection, pickGvpPatientFields } from "../imports/api/gvpPatientVisibility.js";
import { CLOSED_PATIENT_HIDDEN_FIELDS, shouldMaskPatientIdentity } from "../imports/api/patientPrivacy.js";
import { recoverInternalTransferPatients } from "../imports/api/patientTransferRecovery.js";
import { buildAdminCasCounts, groupUserCountsByCas } from "../imports/utils/adminCasCounts.js";
import { buildDatabaseStorageSummary } from "../imports/utils/databaseStorage.js";
import { PATIENT_REPORT_FIELDS } from "../imports/api/activityReports.js";

const ministryServants=createMinistryServantPolicy({Meteor,getPagePermission,collections:{HospitalsCollection,DepartmentsCollection,DoctorsCollection,PresentationsCollection,HospitalityOffersCollection,UsefulFilesCollection,NotificationsCollection}});
const standalonePresidentHandover=createStandalonePresidentHandover({Meteor,getMongo:()=>MongoInternals.defaultRemoteCollectionDriver().mongo});
const accountPolicy=createAccountPolicy({Meteor,Accounts,recoverPresidentHandover:standalonePresidentHandover.recoverForUser});
const softwareAccess=createSoftwareAccess({Meteor,Accounts,SoftwareAccessCollection,assertUserReady:accountPolicy.assertAllowed});
softwareAccess.register();
const registerHlcMethods=methods=>Meteor.methods(accountPolicy.guardMethods(softwareAccess.guardMethods(ministryServants.guardMethods(methods))));
const publishHlc=(name,publish)=>Meteor.publish(name,accountPolicy.guardPublication(softwareAccess.guardPublication(ministryServants.guardPublication(name,publish))));

const usefulFileExtensions = new Set([
  "pdf", "jpg", "jpeg", "png", "gif", "webp", "doc", "docx", "odt", "rtf", "txt",
  "xls", "xlsx", "ods", "csv", "ppt", "pptx", "odp", "zip",
]);
const supportRequestStatuses = new Set(["Inviata", "In lavorazione", "Risolta", "Chiusa"]);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const impersonationSessions = new Map();
const impersonationLoginTickets = new Map();
const impersonationConnectionTokens = new Map();
const usefulFileDownloadTokens = new Map();
const clearExpiredImpersonationSessions = () => {
  const now = Date.now();
  for (const [token, session] of impersonationSessions) {
    if (session.expiresAt < now) impersonationSessions.delete(token);
  }
};

WebApp.connectHandlers.use("/useful-files/download", (request, response) => {
  void (async () => {
    if(await softwareAccess.isBlocked()) {
      response.writeHead(503,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Retry-After':'60'});
      response.end('Accesso al gestionale temporaneamente sospeso.');return;
    }
    const token = new URL(request.url, "http://localhost").searchParams.get("token");
    const download = token ? usefulFileDownloadTokens.get(token) : null;
    if (!download || download.expiresAt < Date.now()) {
      if (token) usefulFileDownloadTokens.delete(token);
      response.writeHead(404);
      response.end();
      return;
    }
    usefulFileDownloadTokens.delete(token);
    const downloadingUser = download.userId && await Meteor.users.findOneAsync(download.userId);
    if (!downloadingUser || (downloadingUser.profile?.role === 'SM' && (downloadingUser.profile.disabled || downloadingUser.profile.presidentId !== download.presidentId || !getPagePermission(downloadingUser.profile, 'useful-files').view))) {
      response.writeHead(403); response.end(); return;
    }
    const file = await UsefulFilesCollection.findOneAsync(download.fileId, { fields: { dataUrl: 1, name: 1, type: 1 } });
    const encodedData = file?.dataUrl?.split(",", 2)[1];
    if (!encodedData) {
      response.writeHead(404);
      response.end();
      return;
    }
    const name = String(file.name || "download");
    const fallbackName = name.replace(/[^a-zA-Z0-9._-]/g, "_") || "download";
    response.writeHead(200, {
      "Content-Type": file.type || "application/octet-stream",
      "Content-Length": Buffer.byteLength(encodedData, "base64"),
      "Content-Disposition": `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
    });
    response.end(Buffer.from(encodedData, "base64"));
  })().catch(() => {
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});

Meteor.onConnection((connection) => {
  connection.onClose(() => {
    impersonationConnectionTokens.delete(connection.id);
    for (const [token, ticket] of impersonationLoginTickets) {
      if (ticket.connectionId === connection.id) impersonationLoginTickets.delete(token);
    }
  });
});

Accounts.registerLoginHandler("hlc-impersonation", async function impersonationLogin(options) {
  const token = options?.hlcImpersonationToken;
  if (!token) return undefined;
  check(token, String);
  const ticket = impersonationLoginTickets.get(token);
  impersonationLoginTickets.delete(token);
  if (!ticket || ticket.connectionId !== this.connection.id || ticket.expiresAt < Date.now()) {
    throw new Meteor.Error("invalid-token", "Token assistenza non valido o scaduto.");
  }
  if (ticket.mode === "start") {
    impersonationSessions.set(ticket.sessionToken, {
      adminId: ticket.adminId,
      targetId: ticket.userId,
      startedAt: new Date(),
      expiresAt: Date.now() + 12 * 60 * 60 * 1000,
    });
    impersonationConnectionTokens.set(this.connection.id, ticket.sessionToken);
  } else {
    impersonationSessions.delete(ticket.sessionToken);
    impersonationConnectionTokens.delete(this.connection.id);
  }
  return { userId: ticket.userId };
});

export const normalizePushSubscription = (subscription) => {
  check(subscription, Object);
  check(subscription.endpoint, String);
  check(subscription.keys, Object);
  check(subscription.keys.p256dh, String);
  check(subscription.keys.auth, String);

  const expirationTime = subscription.expirationTime;
  if (expirationTime !== undefined && expirationTime !== null) {
    check(expirationTime, Number);
  }

  return {
    endpoint: subscription.endpoint,
    expirationTime: expirationTime ?? null,
    keys: {
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
    },
  };
};
const usefulFileMimeTypes = new Set([
  "application/pdf", "image/jpeg", "image/png", "image/gif", "image/webp",
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.text", "application/rtf", "text/rtf", "text/plain",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.oasis.opendocument.spreadsheet", "text/csv", "application/csv",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.presentation", "application/zip", "application/x-zip-compressed",
  "application/octet-stream",
]);

const publicUserFields = {
  username: 1,
  profile: 1,
};

let vapidPublicKey = "";

const initializeWebPush = async () => {
  const environmentKeys = process.env.HLC_VAPID_PUBLIC_KEY && process.env.HLC_VAPID_PRIVATE_KEY
    ? { publicKey: process.env.HLC_VAPID_PUBLIC_KEY, privateKey: process.env.HLC_VAPID_PRIVATE_KEY }
    : null;
  let keys = environmentKeys || await PushSettingsCollection.findOneAsync("vapid");
  if (!keys) {
    keys = { _id: "vapid", ...webpush.generateVAPIDKeys(), createdAt: new Date() };
    await PushSettingsCollection.insertAsync(keys);
  }
  vapidPublicKey = keys.publicKey;
  webpush.setVapidDetails(process.env.HLC_VAPID_SUBJECT || "mailto:assistenza@hlcscheduler.local", keys.publicKey, keys.privateKey);
};

const sendDevicePush = async (notification) => {
  if (!vapidPublicKey) return;
  const subscriptions = await PushSubscriptionsCollection.find({ userId: notification.recipientId }).fetchAsync();
  const badgeCount = await NotificationsCollection.find({
    recipientId: notification.recipientId,
    readAt: null,
  }).countAsync();
  const payload = JSON.stringify({
    title: "HLC Scheduler",
    body: notification.message,
    url: "/",
    notificationId: notification._id,
    badgeCount,
  });
  for (const item of subscriptions) {
    try {
      await webpush.sendNotification(item.subscription, payload);
    } catch (error) {
      if ([404, 410].includes(error?.statusCode)) {
        await PushSubscriptionsCollection.removeAsync(item._id);
      } else {
        console.error("Invio notifica push non riuscito.", error?.message || error);
      }
    }
  }
};

export const canReceiveEmailNotification = (profile) => Boolean(
  !profile?.disabled && profile?.emailNotifications && emailPattern.test(String(profile?.email || "").trim()),
);

async function sendNotificationEmail(notification) {
  const recipient = await Meteor.users.findOneAsync(notification.recipientId, {
    fields: { "profile.email": 1, "profile.emailNotifications": 1, "profile.disabled": 1 },
  });
  if (!canReceiveEmailNotification(recipient?.profile)) return false;
  await sendConfiguredEmail({
    to: recipient.profile.email.trim().toLowerCase(),
    subject: "Nuova notifica da HLC Scheduler",
    target: notification.target || notificationTarget(notification),
    text: `${notification.message}\n\nAccedi a HLC Scheduler per visualizzare i dettagli.`,
  });
  return true;
}

const insertNotification = async (notification) => {
  const id = await NotificationsCollection.insertAsync({...notification,emailDeliveryPending:true});
  sendDevicePush({ ...notification, _id: id }).catch((error) => {
    console.error("Preparazione della notifica push non riuscita.", error?.message || error);
  });
  try {await queueSystemNotificationEmail({...notification,_id:id});void patientNotificationEmails.drain().catch(()=>console.error('Coda email notifiche non disponibile.'));}
  catch(error){console.error('Accodamento email da riprovare.',error.code || error.name);}
  return id;
};

const requireUser = (context) => {
  if (!context.userId) {
    throw new Meteor.Error("not-authorized", "Devi effettuare l'accesso.");
  }
};
const requireAdmin = async (context) => {
  requireUser(context);
  const admin = await Meteor.users.findOneAsync(context.userId, { fields: { profile: 1 } });
  if (admin?.profile?.role !== "Admin") {
    throw new Meteor.Error("not-authorized", "Operazione riservata agli amministratori.");
  }
  return admin;
};

const publicEmailSettings = (settings) => settings ? {
  host: settings.host || "",
  port: settings.port || 587,
  secure: Boolean(settings.secure),
  username: settings.username || "",
  fromName: settings.fromName || "HLC Scheduler",
  fromEmail: settings.fromEmail || "",
  replyTo: settings.replyTo || "",
  hasPassword: Boolean(settings.password),
  updatedAt: settings.updatedAt || null,
} : null;

export const validateEmailSettings = (settings) => {
  const host = settings.host.trim();
  const username = settings.username.trim();
  const fromName = settings.fromName.trim();
  const fromEmail = settings.fromEmail.trim().toLowerCase();
  const replyTo = settings.replyTo.trim().toLowerCase();
  if (!host || host.length > 255) throw new Meteor.Error("invalid-email-settings", "Inserisci un server SMTP valido.");
  if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) throw new Meteor.Error("invalid-email-settings", "La porta SMTP non è valida.");
  if (!username || username.length > 320) throw new Meteor.Error("invalid-email-settings", "Inserisci il nome utente SMTP.");
  if (!fromName || fromName.length > 120) throw new Meteor.Error("invalid-email-settings", "Inserisci il nome del mittente.");
  if (!emailPattern.test(fromEmail) || (replyTo && !emailPattern.test(replyTo))) throw new Meteor.Error("invalid-email-settings", "Inserisci indirizzi email validi.");
  return { host, port: settings.port, secure: settings.secure, username, fromName, fromEmail, replyTo };
};

const createEmailTransport = (settings) => nodemailer.createTransport({
  host: settings.host,
  port: settings.port,
  secure: settings.secure,
  auth: { user: settings.username, pass: settings.password },
  connectionTimeout: 15_000,
  greetingTimeout: 15_000,
  socketTimeout: 20_000,
});

export const sendConfiguredEmail = async ({ to, subject, text, html, target }) => {
  const actionUrl=emailActionUrl(Meteor.absoluteUrl(),target);
  const settings = await EmailSettingsCollection.findOneAsync("smtp");
  if (!settings?.password) throw new Meteor.Error("email-not-configured", "La configurazione email non è completa.");
  return createEmailTransport(settings).sendMail({
    from: { name: settings.fromName, address: settings.fromEmail },
    to,
    ...(settings.replyTo ? { replyTo: settings.replyTo } : {}),
    subject,
    text: (text || "") + "\n\nApri in HlcScheduler: " + actionUrl,
    html: buildEmailHtml({ subject, text, html, actionUrl }),
    attachments: [{
      filename: "hlc-scheduler-logo.jpg",
      content: Buffer.from(await Assets.getBinaryAsync("images/hlc-scheduler-logo.jpg")),
      contentType: "image/jpeg",
      contentDisposition: "inline",
      cid: "hlc-scheduler-logo",
    }],
  });
};
const requirePageEdit = (actor, pageId) => {
  const permission = getPagePermission({ ...(actor?.profile || {}), role: actor?.profile?.role }, pageId);
  if (!permission.edit) throw new Meteor.Error("not-authorized", "Non hai il permesso di modificare questa sezione.");
};

const getGvpPatientSharedFields = async (presidentId) => {
  const president = await findCasPresident(Meteor, presidentId);
  return normalizeGvpPatientSharedFields(president?.profile?.gvpPatientSharedFields);
};

const CLOSED_PATIENT_STATUSES = ["Dimesso", "Deceduto", "Trasferito"];
const requireFollowUpPatientAccess = (actor, patient) => {
  if (isFollowUpPatient(patient) && !canViewPatientFollowUp(actor, patient)) {
    throw new Meteor.Error("not-authorized", "Paziente non disponibile per il tuo profilo.");
  }
};
const getClosedPatientHiddenFields = async () => CLOSED_PATIENT_HIDDEN_FIELDS;

const setNestedValue = (target, path, value) => {
  const parts = path.split(".");
  let cursor = target;
  parts.forEach((part, index) => {
    if (index === parts.length - 1) cursor[part] = value;
    else cursor = cursor[part] ||= {};
  });
};

const maskClosedPatientFields = (patient, hiddenFields) => {
  if (!shouldMaskPatientIdentity(patient)) return patient;
  const masked = { ...patient, details: { ...(patient.details || {}) } };
  hiddenFields.forEach((path) => setNestedValue(masked, path, "********"));
  if (Array.isArray(patient.changeHistory)) {
    masked.changeHistory = patient.changeHistory.map((entry) => hiddenFields.includes(entry.field)
      ? { ...entry, oldValue: "********", newValue: "********" }
      : entry);
  }
  return masked;
};

const restoreProtectedPatientFields = (record, existing, hiddenFields) => {
  if (!CLOSED_PATIENT_STATUSES.includes(record?.status) || !existing) return record;
  const restored = { ...record, details: { ...(record.details || {}) } };
  hiddenFields.forEach((path) => {
    const originalValue = path.split(".").reduce((current, part) => current?.[part], existing);
    if (originalValue !== undefined) setNestedValue(restored, path, originalValue);
  });
  return restored;
};

const PATIENT_AUDIT_EXCLUDED_FIELDS = new Set([
  "_id", "id", "presidentId", "changeHistory", "createdAt", "updatedAt",
]);

const flattenPatientAuditFields = (value, prefix = "", output = {}) => {
  if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)) {
    Object.entries(value).forEach(([key, nestedValue]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      if (!PATIENT_AUDIT_EXCLUDED_FIELDS.has(path)) flattenPatientAuditFields(nestedValue, path, output);
    });
  } else if (prefix) {
    output[prefix] = value;
  }
  return output;
};

const formatPatientAuditValue = (value) => {
  if (value === undefined || value === null || value === "") return "";
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value) || typeof value === "object") return JSON.stringify(value);
  return String(value);
};

const buildPatientChangeHistory = ({ existing, updated, actor }) => {
  const before = flattenPatientAuditFields(existing);
  const after = flattenPatientAuditFields(updated);
  const changedAt = new Date();
  const changedByName = actor?.username
    || `${actor?.profile?.firstName || ""} ${actor?.profile?.lastName || ""}`.trim()
    || actor?.profile?.role
    || "Utente";
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((field) => formatPatientAuditValue(before[field]) !== formatPatientAuditValue(after[field]))
    .map((field) => ({
      id: Random.id(),
      field,
      oldValue: formatPatientAuditValue(before[field]),
      newValue: formatPatientAuditValue(after[field]),
      changedAt,
      changedById: actor?._id || "",
      changedByName,
      changedByRole: actor?.profile?.role || "",
    }));
};

const standardPatientProjection = (hiddenFields = []) => {
  const projection = Object.fromEntries([
    "presidentId", "casId", "casIds", "gvpId", "gvpIds", "firstName", "lastName",
    "admissionDate", "dischargeDate", "admissionType", "status", "followUpEnabled", "followUpActivatedAt", "transferNotes", "departmentHistory", "pathology",
    "doctorId", "details.sex", "details.maidenName", "details.departmentId", "details.hospitalFloor", "details.hospitalLot", "details.hospitalRoom",
    "details.hospitalBed", "details.anesthesiologistDate", "details.anesthesiologistTime",
    "details.anesthesiologistName", "details.visitingHoursFrom", "details.visitingHoursTo",
    "details.visitingHoursSecondFrom", "details.visitingHoursSecondTo",
  ].map((field) => [field, 1]));
  hiddenFields.forEach((field) => delete projection[field]);
  projection.status = 1;
  return projection;
};

export const buildPatientNoteNotification = ({ recipientId, patientId, patientName, noteAuthor, noteText }) => ({
  recipientId,
  type: "patient-note",
  patientId,
  patientName,
  noteAuthor,
  noteText,
  message: `${noteAuthor} ha aggiunto una nota per ${patientName}.`,
  createdAt: new Date(),
  readAt: null,
});

export const getAssignedGvpIds = (patient) => [...new Set([
  ...(Array.isArray(patient?.gvpIds) ? patient.gvpIds : []),
  patient?.gvpId,
].filter(Boolean))];

export const getAssignedCasIds = (patient) => [...new Set([
  ...(Array.isArray(patient?.casIds) ? patient.casIds : []),
  patient?.casId,
].filter(Boolean))];

export const getPatientCoordinatorIds = (patient) => [...new Set([
  ...getAssignedCasIds(patient),
  patient?.presidentId,
].filter(Boolean))];

export const isNewCasAssignment = (previousCasId, currentCasId) =>
  Boolean(currentCasId) && currentCasId !== previousCasId;

export const getPatientDeletionRecipientIds = (patient, actorId) => [...new Set([
  ...getPatientCoordinatorIds(patient),
  ...getAssignedGvpIds(patient),
].filter((recipientId) => recipientId && recipientId !== actorId))];

const getActorPresidentId = async (actor) => {
  const role = actor?.profile?.role;
  if (role === "Presidente") return actor.profile.presidentId || actor._id;
  if (actor?.profile?.presidentId) return actor.profile.presidentId;
  if (role === "CAS" && actor.profile?.associationId) return actor.profile.associationId;
  if (role !== "GVP") return "";
  const linkedCasId = actor.profile?.casIds?.[0] || actor.profile?.casId || actor.profile?.associationId || "";
  const linkedCas = linkedCasId ? await Meteor.users.findOneAsync(linkedCasId) : null;
  return linkedCas?.profile?.presidentId || linkedCas?.profile?.associationId ||
    (linkedCas?.profile?.role === "Presidente" ? linkedCas._id : "");
};

const cleanRecord = (record) => {
  const { _id, password, passwordHash, ...fields } = record;
  return { _id: record.id || _id, ...fields };
};

const replaceRecords = async (collection, records, scope = {}) => {
  check(records, [Object]);
  const scopedRecords = scope.presidentId
    ? records.filter((record) => record.presidentId === scope.presidentId)
    : records;
  const incomingIds = scopedRecords.map((record) => record.id || record._id);
  const removeSelector = scope.presidentId
    ? { presidentId: scope.presidentId, _id: { $nin: incomingIds } }
    : { _id: { $nin: incomingIds } };

  await collection.removeAsync(removeSelector);
  for (const record of scopedRecords) {
    const cleaned = cleanRecord(record);
    const { _id, ...fields } = cleaned;
    await collection.upsertAsync(
      { _id, ...(scope.presidentId ? { presidentId: scope.presidentId } : {}) },
      { $set: fields },
    );
  }
};

const validateDoctorAssignments = async (records) => {
  for (const record of records) {
    if (record.casIds === undefined) continue;
    check(record.casIds, [String]);
    const casIds = [...new Set(record.casIds)];
    if (!casIds.length) continue;
    const users = await Meteor.users.find({ _id: { $in: casIds } }, { fields: publicUserFields }).fetchAsync();
    if (users.length !== casIds.length || (await Promise.all(users.map(async (user) =>
      ["Presidente", "CAS"].includes(user.profile?.role) && await getActorPresidentId(user) === record.presidentId,
    ))).some((valid) => !valid)) {
      throw new Meteor.Error("not-authorized", "Assegnazione a un CAS non valido o esterno all'organizzazione.");
    }
  }
};

const validatePatientAssignments = async (records, presidentId) => {
  if (!presidentId) return;
  const casIds = [...new Set(records.flatMap((record) => getAssignedCasIds(record)))];
  const gvpIds = [...new Set(records.flatMap((record) => getAssignedGvpIds(record)))];
  const assignedIds = [...new Set([...casIds, ...gvpIds])];
  if (assignedIds.length > 0) {
    const assignedUsers = await Meteor.users.find(
      { _id: { $in: assignedIds } },
      { fields: publicUserFields },
    ).fetchAsync();
    const usersById = new Map(assignedUsers.map((user) => [user._id, user]));
    const belongsToOrganization = async (id, expectedRole) => {
      const user = usersById.get(id);
      const hasExpectedRole = expectedRole === "CAS"
        ? ["Presidente", "CAS"].includes(user?.profile?.role)
        : user?.profile?.role === expectedRole;
      return hasExpectedRole &&
        await getActorPresidentId(user) === presidentId;
    };
    const casChecks = await Promise.all(casIds.map((id) => belongsToOrganization(id, "CAS")));
    const gvpChecks = await Promise.all(gvpIds.map((id) => belongsToOrganization(id, "GVP")));
    const invalidCas = casChecks.some((isValid) => !isValid);
    const invalidGvp = gvpChecks.some((isValid) => !isValid);
    if (invalidCas || invalidGvp) {
      throw new Meteor.Error("not-authorized", "Assegnazione a un utente esterno all’organizzazione.");
    }
  }

  const doctorIds = [...new Set(records.flatMap((record) => [
    record.doctorId,
    ...(Array.isArray(record.recommendedDoctorIds) ? record.recommendedDoctorIds : []),
  ]).filter(Boolean))];
  if (doctorIds.length > 0) {
    const allowedDoctorCount = await DoctorsCollection.find({
      _id: { $in: doctorIds },
      presidentId,
    }).countAsync();
    if (allowedDoctorCount !== doctorIds.length) {
      throw new Meteor.Error("not-authorized", "Medico esterno all’organizzazione.");
    }
  }
};

const userView = (user) => ({
  id: user._id,
  username: user.username,
  ...(user.profile || {}),
});

const ensureDefaultDepartments = async (presidentId) => {
  if (!presidentId || await DepartmentsCollection.find({ presidentId }).countAsync() > 0) return;
  for (const name of DEFAULT_DEPARTMENT_NAMES) {
    await DepartmentsCollection.insertAsync({ name, presidentId });
  }
};

// I promemoria paziente vengono calcolati sul dispositivo, dopo la decifratura del backup.

Accounts.validateLoginAttempt((attempt) => {
  if (attempt.allowed && attempt.user?.profile?.disabled) {
    throw new Meteor.Error("account-disabled", "Il gestionale è stato disattivato per questo account.");
  }
  return attempt.allowed;
});

accountPolicy.register();

publishHlc("hlc-data", async function publishHlcData(resources = []) {
  if (!this.userId) {
    return this.ready();
  }
  check(resources, [String]);
  const requested = new Set(resources);
  const wants = (resource) => requested.has(resource);
  if (requested.size === 0) return this.ready();

  const actor = await Meteor.users.findOneAsync(this.userId);
  const role = actor?.profile?.role;
  // L'Admin non ha viste operative dei dati sanitari. La vecchia dashboard
  // caricava qui l'intero archivio al login, pur senza usarlo.
  if (role === "Admin") return this.ready();
  const linkedCasId = role === "GVP"
    ? actor.profile?.casIds?.[0] || actor.profile?.casId || actor.profile?.associationId || ""
    : "";
  const linkedCas = linkedCasId ? await Meteor.users.findOneAsync(linkedCasId) : null;
  const presidentId =
    role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : role === "CAS" || role === "GVP"
        ? actor.profile.presidentId ||
          (role === "GVP"
            ? linkedCas?.profile?.presidentId || linkedCas?.profile?.associationId ||
              (linkedCas?.profile?.role === "Presidente" ? linkedCas._id : "")
            : actor.profile.associationId)
        : null;
  const dataSelector = presidentId ? { presidentId } : role === "Admin" ? {} : { _id: null };
  if (wants("departments")) await ensureDefaultDepartments(presidentId);
  const organizationCasIds = wants("users") && presidentId && ["Presidente", "CAS"].includes(role)
    ? (await Meteor.users.find({ "profile.role": "CAS", $or: [{ "profile.presidentId": presidentId }, { "profile.associationId": presidentId }] }, { fields: { _id: 1 } }).fetchAsync()).map(user => user._id)
    : [];
  const userSelector =
    role === "Admin"
      ? {}
      : role === "GVP" && !getPagePermission({ ...actor.profile, role }, "gvp").view
        ? { _id: actor._id }
      : presidentId
        ? {
            $or: [
              { _id: actor._id },
              { _id: presidentId },
              { "profile.presidentId": presidentId },
              { "profile.associationId": presidentId },
              ...(["Presidente", "CAS"].includes(role) ? [legacyGvpOrganizationSelector(presidentId, organizationCasIds)] : []),
            ],
          }
        : { _id: actor._id };

  if (role === "GVP") {
    const cursors = [];
    if (wants("users")) {
      const canViewPermissions = ['permissions', 'sm'].some(page => getPagePermission({ ...actor.profile, role }, page).view);
      const gvpUsersSelector = getGvpUsersSelector(actor._id, presidentId, canViewPermissions, getPagePermission({ ...actor.profile, role }, 'gvp').view);
      cursors.push(Meteor.users.find(gvpUsersSelector, { fields: publicUserFields }));
    }
    if (wants("hospitals")) cursors.push(HospitalsCollection.find({ presidentId }));
    if (wants('departments') && getPagePermission({ ...actor.profile, role }, 'departments').view) cursors.push(DepartmentsCollection.find({ presidentId }));
    if (wants("hospitality")) cursors.push(HospitalityOffersCollection.find(getPagePermission({ ...actor.profile, role }, "hospitality").view ? { presidentId } : { _id: null }, { sort: { hostName: 1 } }));
    if (wants("doctors")) cursors.push(DoctorsCollection.find({ presidentId }, { fields: { presidentId: 1, firstName: 1, lastName: 1, phone: 1, email: 1, doctorType: 1, professionalRole: 1, hlc37FollowUpActive: 1, notes: 1, doctorNotes: 1, officeInstructions: 1, departmentIds: 1, casIds: 1 } }));
    if (wants("files") && getPagePermission({ ...actor.profile, role }, "useful-files").view) cursors.push(UsefulFilesCollection.find({ presidentId }, { fields: { dataUrl: 0 }, sort: { createdAt: -1 } }));
    if (wants("absences")) {
      const organizationUserIds = (await Meteor.users.find({ $or: [{ _id: presidentId }, { "profile.presidentId": presidentId }, { "profile.associationId": presidentId }] }, { fields: { _id: 1 } }).fetchAsync()).map((user) => user._id);
      cursors.push(AbsencesCollection.find({ userId: { $in: organizationUserIds } }, { sort: { startDate: 1 } }));
    }
    return cursors;
  }

  const cursors = [];
  if (wants("users")) cursors.push(Meteor.users.find(userSelector, { fields: publicUserFields }));
  if (wants("hospitals")) cursors.push(HospitalsCollection.find(dataSelector));
  if (wants("hospitality")) cursors.push(HospitalityOffersCollection.find(getPagePermission({ ...(actor.profile || {}), role }, "hospitality").view ? dataSelector : { _id: null }, { sort: { hostName: 1 } }));
  if (wants("departments")) cursors.push(DepartmentsCollection.find(dataSelector));
  if (wants("doctors")) cursors.push(DoctorsCollection.find(dataSelector));
  if (wants("presentations")) cursors.push(PresentationsCollection.find(dataSelector));
  if (wants("support")) cursors.push(SupportRequestsCollection.find({ createdBy: actor._id }, { sort: { createdAt: -1 } }));
  if (wants("files") && getPagePermission({ ...(actor.profile || {}), role }, "useful-files").view) cursors.push(UsefulFilesCollection.find(dataSelector, { fields: { dataUrl: 0 }, sort: { createdAt: -1 } }));
  if (wants("absences")) {
    const absenceUserIds = ["Presidente", "CAS"].includes(role)
      ? (await Meteor.users.find(userSelector, { fields: { _id: 1 } }).fetchAsync()).map((user) => user._id)
      : [actor._id];
    cursors.push(AbsencesCollection.find({ userId: { $in: absenceUserIds } }, { sort: { startDate: 1 } }));
  }
  return cursors;
});

publishHlc("hlc-events", async function publishHlcEvents() {
  if (!this.userId) return this.ready();
  const actor = await Meteor.users.findOneAsync(this.userId);
  if (!actor || actor.profile?.role === "Admin") return this.ready();
  const presidentId = await getActorPresidentId(actor);
  if (!presidentId) return this.ready();
  return EventsCollection.find({
    presidentId,
    $or: [{ createdBy: actor._id }, { "invitees.userId": actor._id }],
  }, { sort: { startsAt: 1 } });
});

// I dati amministrativi vengono richiesti soltanto aprendo la relativa voce
// di menu, non durante l'avvio della sessione Admin.
publishHlc("hlc-admin-directory", async function publishHlcAdminDirectory() {
  if (!this.userId) return this.ready();
  const actor = await Meteor.users.findOneAsync(this.userId, { fields: { profile: 1 } });
  if (actor?.profile?.role !== "Admin") return this.ready();
  return [
    Meteor.users.find({}, { fields: publicUserFields }),
    HospitalsCollection.find({}),
  ];
});

publishHlc("hlc-admin-support", async function publishHlcAdminSupport() {
  if (!this.userId) return this.ready();
  const actor = await Meteor.users.findOneAsync(this.userId, { fields: { profile: 1 } });
  if (actor?.profile?.role !== "Admin") return this.ready();
  return SupportRequestsCollection.find({}, { sort: { createdAt: -1 } });
});

// La dashboard Admin riceve gli accessi effettivi degli ultimi dodici mesi
// e i soli dati identificativi dei CAS, inclusi quelli senza accessi.
publishHlc("hlc-access-logs", async function publishHlcAccessLogs() {
  if (!this.userId) return this.ready();
  const actor = await Meteor.users.findOneAsync(this.userId, { fields: { profile: 1 } });
  if (actor?.profile?.role !== "Admin") return this.ready();
  const romeMonth = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const year = Number(romeMonth.find((part) => part.type === "year").value);
  const month = Number(romeMonth.find((part) => part.type === "month").value);
  const chartStart = new Date(Date.UTC(year, month - 12, 1) - 2 * 60 * 60 * 1000);
  return [
    AccessLogsCollection.find({ createdAt: { $gte: chartStart }, action: { $exists: false } }, { sort: { createdAt: -1 } }),
    Meteor.users.find({ "profile.role": "Presidente" }, { fields: { username: 1, "profile.role": 1, "profile.presidentId": 1, "profile.casMembership": 1 } }),
  ];
});

publishHlc("hlc-software-updates", async function publishHlcSoftwareUpdates() {
  if (!this.userId) return this.ready();
  const actor = await Meteor.users.findOneAsync(this.userId, { fields: { "profile.role": 1 } });
  if (!actor) return this.ready();
  const isAdmin = actor.profile?.role === "Admin";
  return SoftwareUpdatesCollection.find({ deleted: { $ne: true }, ...(!isAdmin ? { approved: true } : {}) }, {
    fields: { version: 1, date: 1, summary: 1, changes: 1, releaseNumber: 1, approved: 1 },
    sort: { releaseNumber: -1, date: -1, version: -1 },
  });
});

publishHlc("hlc-software-update-reads", function publishHlcSoftwareUpdateReads() {
  if (!this.userId) return this.ready();
  return SoftwareUpdateReadsCollection.find({ _id: this.userId }, { fields: { seenIds: 1 } });
});

publishHlc("hlc-notifications", function publishHlcNotifications() {
  if (!this.userId) {
    return this.ready();
  }

  return NotificationsCollection.find({ recipientId: this.userId }, { sort: { createdAt: -1 } });
});

const buildPatientCasNoteNotification = ({ recipientId, patientId, patientName, noteAuthor, noteText }) => ({
  recipientId,
  type: "patient-cas-note",
  patientId,
  patientName,
  noteAuthor,
  noteText,
  message: `${noteAuthor} ha aggiunto una nota CAS per ${patientName}.`,
  createdAt: new Date(),
  readAt: null,
});

const loginMessageService = createLoginMessages({ Meteor, LoginMessagesCollection, LoginMessageReadsCollection });
registerHlcMethods(loginMessageService.methods);
publishHlc("hlc-login-messages", loginMessageService.publish);

publishHlc("hlc-annual-reports", async function publishHlcAnnualReports(presidentId) {
  if (!this.userId) return this.ready();
  check(presidentId, String);
  const actor = await Meteor.users.findOneAsync(this.userId, { fields: { profile: 1 } });
  const role = actor?.profile?.role;
  const allowedPresidentId = role === "Presidente"
    ? (actor.profile.presidentId || actor._id)
    : role === "CAS" && actor.profile?.isSecretary
      ? actor.profile?.presidentId || actor.profile?.associationId
      : "";
  if (!allowedPresidentId || presidentId !== allowedPresidentId) return this.ready();
  return AnnualReportsCollection.find({ presidentId }, { sort: { year: -1 } });
});

const getAdminCountsByCas = async (kind) => {
  if (kind === "users") {
    const accounts = await Meteor.users.find({}, { fields: {
      "profile.role": 1, "profile.casMembership": 1, "profile.presidentId": 1,
      "profile.associationId": 1, "profile.casId": 1, "profile.casIds": 1,
    } }).fetchAsync();
    return buildAdminCasCounts(accounts.filter((account) => account.profile?.role === "Presidente"), groupUserCountsByCas(accounts));
  }
  const collection = kind === "patients" ? PatientsCollection : DoctorsCollection;
  const [groups, presidents] = await Promise.all([
    collection.rawCollection().aggregate([
      { $group: { _id: "$presidentId", count: { $sum: 1 } } },
    ]).toArray(),
    Meteor.users.find({ "profile.role": "Presidente" }, { fields: { "profile.casMembership": 1, "profile.presidentId": 1 } }).fetchAsync(),
  ]);
  return buildAdminCasCounts(presidents, groups);
};

registerHlcMethods(patientDeviceMethods({
  async "hlc.markSoftwareUpdatesSeen"(updateIds) {
    requireUser(this);
    check(updateIds, [String]);
    const visibleUpdates = await SoftwareUpdatesCollection.find(
      { _id: { $in: [...new Set(updateIds)] }, deleted: { $ne: true }, approved: true },
      { fields: { _id: 1 } },
    ).fetchAsync();
    if (!visibleUpdates.length) return;
    await SoftwareUpdateReadsCollection.upsertAsync(this.userId, {
      $addToSet: { seenIds: { $each: visibleUpdates.map((update) => update._id) } },
    });
  },

  async "hlc.approveSoftwareUpdate"(updateId) {
    await requireAdmin(this);
    check(updateId, String);
    const approved = await SoftwareUpdatesCollection.updateAsync(
      { _id: updateId, deleted: { $ne: true }, approved: { $ne: true } },
      { $set: { approved: true, approvedAt: new Date(), approvedBy: this.userId } },
    );
    if (!approved && !await SoftwareUpdatesCollection.findOneAsync({ _id: updateId, deleted: { $ne: true }, approved: true })) {
      throw new Meteor.Error("software-update-not-found", "Aggiornamento non disponibile.");
    }
  },

  async "hlc.editSoftwareUpdate"(updateId, data) {
    await requireAdmin(this);
    check(updateId, String);
    check(data, { summary: String, changes: [String] });
    const summary = data.summary.trim();
    const changes = data.changes.map((change) => change.trim()).filter(Boolean);
    if (!summary || summary.length > 200 || !changes.length || changes.length > 50 || changes.some((change) => change.length > 5000)) {
      throw new Meteor.Error("invalid-software-update", "Inserisci un titolo (massimo 200 caratteri) e da 1 a 50 punti di riepilogo (massimo 5000 caratteri ciascuno).");
    }
    const updated = await SoftwareUpdatesCollection.updateAsync(
      { _id: updateId, deleted: { $ne: true } },
      { $set: { summary, changes } },
    );
    if (!updated) throw new Meteor.Error("software-update-not-found", "Aggiornamento non disponibile.");
  },

  async "hlc.deleteSoftwareUpdate"(updateId) {
    await requireAdmin(this);
    check(updateId, String);
    await SoftwareUpdatesCollection.updateAsync(updateId, { $set: { deleted: true } });
  },

  async "hlc.getAdminDatabaseStorage"() {
    await requireAdmin(this);
    try {
      const database = await PatientsCollection.rawDatabase();
      const stats = await database.command({ dbStats: 1, scale: 1, maxTimeMS: 5000 });
      return buildDatabaseStorageSummary(stats, process.env.HLC_DATABASE_CAPACITY_GB || 10);
    } catch (error) {
      if (error.code === 13 || error.codeName === "Unauthorized") {
        throw new Meteor.Error("database-stats-forbidden", "L’utente MongoDB del gestionale non ha il permesso di leggere le statistiche dello spazio (dbStats).");
      }
      throw new Meteor.Error("database-stats-unavailable", "Statistiche dello spazio non disponibili. Verifica la connessione e i permessi del database.");
    }
  },

  async "hlc.getAdminCountsByCas"(kind) {
    await requireAdmin(this);
    check(kind, Match.OneOf("patients", "users", "doctors"));
    return getAdminCountsByCas(kind);
  },

  async "hlc.getAdminDoctorCountsByCas"() {
    await requireAdmin(this);
    return getAdminCountsByCas("doctors");
  },

  async "hlc.getAdminDashboardTotals"() {
    await requireAdmin(this);
    const [patients, users, doctors, cas] = await Promise.all([
      PatientsCollection.find({}).countAsync(),
      Meteor.users.find({}).countAsync(),
      DoctorsCollection.find({}).countAsync(),
      Meteor.users.find({ "profile.role": "Presidente" }).countAsync(),
    ]);
    return { patients, users, doctors, cas };
  },

  async "hlc.getEmailSettings"() {
    await requireAdmin(this);
    return publicEmailSettings(await EmailSettingsCollection.findOneAsync("smtp"));
  },

  async "hlc.saveEmailSettings"(settings) {
    await requireAdmin(this);
    check(settings, {
      host: String,
      port: Number,
      secure: Boolean,
      username: String,
      password: String,
      fromName: String,
      fromEmail: String,
      replyTo: String,
    });
    const normalized = validateEmailSettings(settings);
    const existing = await EmailSettingsCollection.findOneAsync("smtp");
    const password = settings.password.trim();
    if (!password && !existing?.password) throw new Meteor.Error("invalid-email-settings", "Inserisci la password SMTP.");
    if (password.length > 1024) throw new Meteor.Error("invalid-email-settings", "La password SMTP è troppo lunga.");
    await EmailSettingsCollection.upsertAsync("smtp", {
      $set: { ...normalized, ...(password ? { password } : {}), updatedAt: new Date(), updatedBy: this.userId },
      $setOnInsert: { createdAt: new Date() },
    });
    return publicEmailSettings(await EmailSettingsCollection.findOneAsync("smtp"));
  },

  async "hlc.sendEmailSettingsTest"(recipient) {
    await requireAdmin(this);
    check(recipient, String);
    const normalizedRecipient = recipient.trim().toLowerCase();
    if (!emailPattern.test(normalizedRecipient)) throw new Meteor.Error("invalid-recipient", "Inserisci un destinatario valido.");
    try {
      await sendConfiguredEmail({
        to: normalizedRecipient,
        subject: "Test email HLC Scheduler",
        text: "Questa email conferma che la configurazione SMTP di HLC Scheduler funziona correttamente.",
      });
    } catch (error) {
      console.error("Test SMTP non riuscito.", error?.message || error);
      throw new Meteor.Error("email-test-failed", "Il server SMTP ha rifiutato l’invio. Controlla host, porta, sicurezza e credenziali.");
    }
    return true;
  },

  async "hlc.saveAnnualReport"(report) {
    requireUser(this);
    check(report, {
      year: String,
      casName: String,
      casMemberCount: Number,
      gvpMemberCount: Number,
      presentationCount: Number,
      specializationTotals: Object,
      significantIssues: String,
      reportDate: String,
      casMember: String,
    });
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : role === "CAS" && actor.profile?.isSecretary
        ? actor.profile.presidentId || actor.profile.associationId
        : null;
    if (!presidentId) throw new Meteor.Error("not-authorized", "Solo il Presidente o il Segretario CAS può salvare il rapporto annuale.");
    if (!/^\d{4}$/.test(report.year) || !report.reportDate || !report.casMember.trim()) {
      throw new Meteor.Error("invalid-report", "Completa anno, data e membro CAS.");
    }
    const saved = {
      ...report,
      casName: report.casName.trim(),
      significantIssues: report.significantIssues.trim(),
      casMember: report.casMember.trim(),
      presidentId,
      updatedAt: new Date(),
      updatedBy: this.userId,
      updatedByName: actor.username,
    };
    const existing = await AnnualReportsCollection.findOneAsync({ presidentId, year: report.year });
    if (existing) {
      if (existing.sentAt) throw new Meteor.Error("report-locked", "Il rapporto è stato inviato alla filiale e non può più essere modificato.");
      await AnnualReportsCollection.updateAsync(existing._id, { $set: saved });
      return existing._id;
    }
    return AnnualReportsCollection.insertAsync({ ...saved, createdAt: new Date(), createdBy: this.userId });
  },
  async "hlc.markAnnualReportAsSent"(reportId) {
    requireUser(this);
    check(reportId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : role === "CAS" && actor.profile?.isSecretary
        ? actor.profile.presidentId || actor.profile.associationId
        : null;
    if (!presidentId) throw new Meteor.Error("not-authorized", "Solo il Presidente o il Segretario CAS può inviare il rapporto annuale.");
    const report = await AnnualReportsCollection.findOneAsync({ _id: reportId, presidentId });
    if (!report) throw new Meteor.Error("not-found", "Rapporto annuale non trovato.");
    if (report.sentAt) throw new Meteor.Error("report-locked", "Il rapporto risulta già inviato alla filiale.");
    await AnnualReportsCollection.updateAsync(reportId, { $set: { sentAt: new Date(), sentBy: this.userId, sentByName: actor.username } });
    return true;
  },
  async "hlc.deleteAnnualReport"(reportId) {
    requireUser(this);
    check(reportId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : role === "CAS" && actor.profile?.isSecretary
        ? actor.profile.presidentId || actor.profile.associationId
        : null;
    if (!presidentId) throw new Meteor.Error("not-authorized", "Solo il Presidente o il Segretario CAS può eliminare il rapporto annuale.");
    const removedCount = await AnnualReportsCollection.removeAsync({ _id: reportId, presidentId });
    if (!removedCount) throw new Meteor.Error("not-found", "Rapporto annuale non trovato.");
    return true;
  },
  async "hlc.updatePagePermissions"(targetUserId, permissions) {
    requireUser(this);
    check(targetUserId, String);
    check(permissions, Object);
    const president = await Meteor.users.findOneAsync(this.userId, { fields: publicUserFields });
    const actorRole = president?.profile?.role;
    const isAdmin = actorRole === "Admin";
    const actorPresidentId = actorRole === "Presidente" ? (president.profile.presidentId || president._id) : await getActorPresidentId(president);
    if (actorRole !== "Presidente" && !getPagePermission({ ...president?.profile, role: actorRole }, "permissions").edit) throw new Meteor.Error("not-authorized", "Non hai il permesso di modificare questa sezione.");
    const target = await Meteor.users.findOneAsync(targetUserId, { fields: publicUserFields });
    const belongsToPresident = target && (isAdmin
      ? target.profile?.role === "Presidente"
      : (target.profile?.role === "Presidente" && ["CAS", "Presidente"].includes(actorRole) && (target.profile.presidentId || target._id) === actorPresidentId) ||
        (["CAS", "GVP", "SM"].includes(target.profile?.role) && (target.profile?.presidentId === actorPresidentId || target.profile?.associationId === actorPresidentId)));
    if (!belongsToPresident) throw new Meteor.Error("not-authorized", "Utente non disponibile.");
    const allowedPageIds = new Set(MANAGEABLE_PAGES.map(([pageId]) => pageId));
    const normalized = {};
    for (const [pageId, permission] of Object.entries(permissions)) {
      if (!allowedPageIds.has(pageId) || !permission || typeof permission !== "object") continue;
      normalized[pageId] = { view: Boolean(permission.view), edit: Boolean(permission.view && permission.edit) };
    }
    if (target.profile?.role === 'SM') for (const pageId of Object.keys(normalized)) normalized[pageId] = getPagePermission({role:'SM',pagePermissions:normalized},pageId);
    if (target.profile?.role === "Presidente") {
      normalized.permissions = { view: true, edit: true };
    }
    await Meteor.users.updateAsync(targetUserId, { $set: { "profile.pagePermissions": normalized } });
    return true;
  },

  async "hlc.updateRolePagePermissions"(targetRole, permissions) {
    requireUser(this);
    check(targetRole, Match.OneOf("CAS", "GVP", "SM"));
    check(permissions, Object);
    const president = await Meteor.users.findOneAsync(this.userId, { fields: publicUserFields });
    const actorRole = president?.profile?.role;
    const actorPresidentId = actorRole === "Presidente" ? (president.profile.presidentId || president._id) : await getActorPresidentId(president);
    if (actorRole !== "Presidente" && !getPagePermission({ ...president?.profile, role: actorRole }, "permissions").edit) throw new Meteor.Error("not-authorized", "Non hai il permesso di modificare questa sezione.");
    const allowedPageIds = new Set(MANAGEABLE_PAGES.map(([pageId]) => pageId));
    const normalized = {};
    for (const [pageId, permission] of Object.entries(permissions)) {
      if (!allowedPageIds.has(pageId) || !permission || typeof permission !== "object") continue;
      normalized[pageId] = { view: Boolean(permission.view), edit: Boolean(permission.view && permission.edit) };
    }
    if (targetRole === 'SM') for (const pageId of Object.keys(normalized)) normalized[pageId] = getPagePermission({role:'SM',pagePermissions:normalized},pageId);
    await Meteor.users.updateAsync({
      "profile.role": targetRole,
      $or: [
        { "profile.presidentId": actorPresidentId },
        { "profile.associationId": actorPresidentId },
      ],
    }, { $set: { "profile.pagePermissions": normalized } }, { multi: true });
    return true;
  },
  async "hlc.startImpersonation"(targetUserId) {
    requireUser(this);
    clearExpiredImpersonationSessions();
    check(targetUserId, String);
    const admin = await Meteor.users.findOneAsync(this.userId, { fields: publicUserFields });
    if (admin?.profile?.role !== "Admin") {
      throw new Meteor.Error("not-authorized", "Operazione riservata agli amministratori.");
    }
    const target = await Meteor.users.findOneAsync(targetUserId, { fields: publicUserFields });
    if (!target || target.profile?.role === "Admin" || target.profile?.disabled) {
      throw new Meteor.Error("invalid-user", "Utente non disponibile per la modalità assistenza.");
    }
    const impersonationToken = Random.secret();
    const sessionToken = Random.secret();
    impersonationLoginTickets.set(impersonationToken, {
      mode: "start",
      connectionId: this.connection.id,
      adminId: admin._id,
      userId: target._id,
      sessionToken,
      expiresAt: Date.now() + 60_000,
    });
    await AccessLogsCollection.insertAsync({
      userId: admin._id,
      username: admin.username || "Admin",
      role: "Admin",
      action: "impersonation-start",
      targetUserId: target._id,
      targetUsername: target.username || target.profile?.role,
      createdAt: new Date(),
    });
    return { impersonationToken, sessionToken, targetUsername: target.username || target.profile?.role };
  },

  "hlc.getImpersonationStatus"(sessionToken) {
    requireUser(this);
    check(sessionToken, String);
    const session = impersonationSessions.get(sessionToken);
    if (!session || session.targetId !== this.userId || session.expiresAt < Date.now()) {
      impersonationSessions.delete(sessionToken);
      return false;
    }
    impersonationConnectionTokens.set(this.connection.id, sessionToken);
    return true;
  },

  async "hlc.stopImpersonation"(sessionToken) {
    requireUser(this);
    check(sessionToken, String);
    const session = impersonationSessions.get(sessionToken);
    if (!session || session.targetId !== this.userId || session.expiresAt < Date.now()) {
      impersonationSessions.delete(sessionToken);
      throw new Meteor.Error("not-authorized", "Modalità assistenza non attiva.");
    }
    const admin = await Meteor.users.findOneAsync(session.adminId, { fields: publicUserFields });
    if (admin?.profile?.role !== "Admin") {
      impersonationSessions.delete(sessionToken);
      throw new Meteor.Error("not-authorized", "Account amministratore non disponibile.");
    }
    await AccessLogsCollection.insertAsync({
      userId: admin._id,
      username: admin.username || "Admin",
      role: "Admin",
      action: "impersonation-stop",
      targetUserId: session.targetId,
      createdAt: new Date(),
    });
    const restoreToken = Random.secret();
    impersonationLoginTickets.set(restoreToken, {
      mode: "restore",
      connectionId: this.connection.id,
      adminId: admin._id,
      userId: admin._id,
      sessionToken,
      expiresAt: Date.now() + 60_000,
    });
    return { restoreToken };
  },

  "hlc.getPushPublicKey"() {
    requireUser(this);
    if (!vapidPublicKey) throw new Meteor.Error("push-unavailable", "Le notifiche del dispositivo non sono ancora disponibili.");
    return vapidPublicKey;
  },

  async "hlc.savePushSubscription"(subscription) {
    requireUser(this);
    const normalizedSubscription = normalizePushSubscription(subscription);
    await PushSubscriptionsCollection.upsertAsync(
      { "subscription.endpoint": normalizedSubscription.endpoint },
      { $set: { userId: this.userId, subscription: normalizedSubscription, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
    );
  },

  async "hlc.removePushSubscription"(endpoint) {
    requireUser(this);
    check(endpoint, String);
    await PushSubscriptionsCollection.removeAsync({ userId: this.userId, "subscription.endpoint": endpoint });
  },

  async "hlc.updateEmailNotificationPreference"(enabled) {
    requireUser(this);
    check(enabled, Boolean);
    const actor = await Meteor.users.findOneAsync(this.userId, { fields: { "profile.email": 1 } });
    const email = String(actor?.profile?.email || "").trim();
    if (enabled && !emailPattern.test(email)) {
      throw new Meteor.Error("email-required", "Aggiungi un indirizzo email valido nel tuo profilo prima di attivare questa opzione.");
    }
    await Meteor.users.updateAsync(this.userId, { $set: { "profile.emailNotifications": enabled } });
    return enabled;
  },

  async "hlc.trackAccess"() {
    requireUser(this);
    const assistanceSession = impersonationSessions.get(impersonationConnectionTokens.get(this.connection.id));
    if (assistanceSession?.targetId === this.userId) return null;
    const actor = await Meteor.users.findOneAsync(this.userId, { fields: publicUserFields });
    const duplicateWindow = new Date(Date.now() - 30 * 60 * 1000);
    const recentAccess = await AccessLogsCollection.findOneAsync({
      userId: this.userId,
      createdAt: { $gte: duplicateWindow },
    });
    if (recentAccess) return recentAccess._id;

    const role = actor?.profile?.role || "Utente";
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : actor?.profile?.presidentId || actor?.profile?.associationId || "";

    return AccessLogsCollection.insertAsync({
      userId: this.userId,
      username: formatUserName(actor?.username || "Utente"),
      role,
      presidentId,
      createdAt: new Date(),
    });
  },

  async "hlc.saveAbsence"(record) {
    requireUser(this);
    check(record, { id: String, startDate: String, endDate: String, note: String });
    const actor = await Meteor.users.findOneAsync(this.userId);
    if (!["Presidente", "CAS", "GVP"].includes(actor?.profile?.role)) {
      throw new Meteor.Error("not-authorized", "Operazione non autorizzata.");
    }
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if (!datePattern.test(record.startDate) || !datePattern.test(record.endDate) || record.endDate < record.startDate) {
      throw new Meteor.Error("invalid-period", "Il periodo di assenza non è valido.");
    }
    const existing = await AbsencesCollection.findOneAsync(record.id);
    if (existing && existing.userId !== this.userId) {
      throw new Meteor.Error("not-authorized", "Non puoi modificare questo periodo.");
    }
    await AbsencesCollection.upsertAsync(record.id, { $set: {
      userId: this.userId,
      username: actor.username,
      startDate: record.startDate,
      endDate: record.endDate,
      note: record.note.trim().slice(0, 500),
      updatedAt: new Date(),
      ...(!existing ? { createdAt: new Date() } : {}),
    } });
  },

  async "hlc.deleteAbsence"(absenceId) {
    requireUser(this);
    check(absenceId, String);
    await AbsencesCollection.removeAsync({ _id: absenceId, userId: this.userId });
  },
  async "hlc.uploadUsefulFile"(file) {
    requireUser(this);
    check(file, { name: String, displayName: String, type: String, size: Number, dataUrl: String });
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    if (!["Presidente", "CAS", "GVP", "SM"].includes(role)) {
      throw new Meteor.Error("not-authorized", "Non puoi caricare file utili.");
    }
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : await getActorPresidentId(actor);
    const name = file.name.trim();
    const displayName = file.displayName.trim().slice(0, 120);
    const maxSize = 6 * 1024 * 1024;
    const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
    if (!presidentId || !displayName || !usefulFileExtensions.has(extension) || !usefulFileMimeTypes.has(file.type)) {
      throw new Meteor.Error("invalid-file", "Formato file non supportato.");
    }
    if (file.size <= 0 || file.size > maxSize) {
      throw new Meteor.Error("file-too-large", "Il file non può superare 6 MB.");
    }
    if (!/^data:[a-z0-9.+/-]+;base64,/i.test(file.dataUrl)) {
      throw new Meteor.Error("invalid-file", "Contenuto file non valido.");
    }
    const encodedData = file.dataUrl.slice(file.dataUrl.indexOf(",") + 1);
    const decodedSize = Math.floor((encodedData.length * 3) / 4);
    const hasExpectedSignature = extension === "pdf"
      ? encodedData.startsWith("JVBERi0")
      : ["jpg", "jpeg"].includes(extension)
        ? encodedData.startsWith("/9j/")
        : extension === "png"
          ? encodedData.startsWith("iVBOR")
          : extension === "gif"
            ? encodedData.startsWith("R0lGOD")
            : true;
    if (!hasExpectedSignature || decodedSize <= 0 || decodedSize > maxSize + 2) {
      throw new Meteor.Error("invalid-file", "Contenuto file non valido o troppo grande.");
    }
    await UsefulFilesCollection.insertAsync({
      name,
      displayName,
      type: file.type,
      size: file.size,
      dataUrl: file.dataUrl,
      presidentId,
      createdBy: actor._id,
      createdByUsername: actor.username,
      createdAt: new Date(),
    });
  },

  async "hlc.deleteUsefulFile"(fileId) {
    requireUser(this);
    check(fileId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : ["CAS", "GVP", "SM"].includes(role) ? await getActorPresidentId(actor) : "";
    const file = await UsefulFilesCollection.findOneAsync(fileId);
    const canDelete = file && file.presidentId === presidentId &&
      (role === "Presidente" || (["CAS", "GVP", "SM"].includes(role) && file.createdBy === actor._id));
    if (!canDelete) throw new Meteor.Error("not-authorized", "Non puoi eliminare questo file.");
    await UsefulFilesCollection.removeAsync(fileId);
  },

  async "hlc.getUsefulFileData"(fileId) {
    requireUser(this);
    check(fileId, String);
    const actor = await Meteor.users.findOneAsync(this.userId, { fields: { profile: 1 } });
    const role = actor?.profile?.role;
    if (!getPagePermission({ ...(actor?.profile || {}), role }, "useful-files").view) {
      throw new Meteor.Error("not-authorized", "File non disponibile.");
    }
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : ["CAS", "GVP", "SM"].includes(role) ? await getActorPresidentId(actor) : "";
    if (!presidentId) throw new Meteor.Error("not-authorized", "File non disponibile.");
    const file = await UsefulFilesCollection.findOneAsync({ _id: fileId, presidentId }, { fields: { dataUrl: 1, name: 1, type: 1 } });
    if (!file?.dataUrl) throw new Meteor.Error("not-found", "File non trovato.");
    return { dataUrl: file.dataUrl, name: file.name, type: file.type };
  },

  async "hlc.createUsefulFileDownload"(fileId) {
    requireUser(this);
    check(fileId, String);
    const actor = await Meteor.users.findOneAsync(this.userId, { fields: { profile: 1 } });
    const role = actor?.profile?.role;
    if (!getPagePermission({ ...(actor?.profile || {}), role }, "useful-files").view) {
      throw new Meteor.Error("not-authorized", "File non disponibile.");
    }
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : ["CAS", "GVP", "SM"].includes(role) ? await getActorPresidentId(actor) : "";
    if (!presidentId) throw new Meteor.Error("not-authorized", "File non disponibile.");
    const file = await UsefulFilesCollection.findOneAsync({ _id: fileId, presidentId }, { fields: { _id: 1 } });
    if (!file) throw new Meteor.Error("not-found", "File non trovato.");
    const now = Date.now();
    for (const [token, download] of usefulFileDownloadTokens) {
      if (download.expiresAt < now) usefulFileDownloadTokens.delete(token);
    }
    const token = Random.secret();
    usefulFileDownloadTokens.set(token, { userId: this.userId, presidentId, fileId: file._id, expiresAt: now + 2 * 60 * 1000 });
    return `/useful-files/download?token=${encodeURIComponent(token)}`;
  },

  async "hlc.addDoctorOperationalNote"(doctorId, text) {
    requireUser(this);
    check(doctorId, String);
    check(text, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    if (!getPagePermission({ ...(actor?.profile || {}), role }, "doctors").view) {
      throw new Meteor.Error("not-authorized", "Non hai il permesso di visualizzare i medici.");
    }
    const presidentId = role === "Presidente" ? (actor.profile.presidentId || actor._id) : await getActorPresidentId(actor);
    const doctor = await DoctorsCollection.findOneAsync({ _id: doctorId, presidentId });
    if (!doctor) throw new Meteor.Error("not-found", "Medico non disponibile.");
    const normalizedText = text.trim().slice(0, 4000);
    if (!normalizedText) throw new Meteor.Error("invalid-note", "Inserisci una nota.");
    const note = {
      id: Random.id(),
      text: normalizedText,
      authorId: actor._id,
      author: actor.username || role || "Utente",
      authorRole: role || "",
      createdAt: new Date(),
    };
    await DoctorsCollection.updateAsync(doctorId, { $push: { doctorNotes: note } });
    return note;
  },

  async "hlc.deleteDoctorOperationalNote"(doctorId, noteId) {
    requireUser(this);
    check(doctorId, String);
    check(noteId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    if (!getPagePermission({ ...(actor?.profile || {}), role }, "doctors").view) {
      throw new Meteor.Error("not-authorized", "Non hai il permesso di visualizzare i medici.");
    }
    const presidentId = role === "Presidente" ? (actor.profile.presidentId || actor._id) : await getActorPresidentId(actor);
    const doctor = await DoctorsCollection.findOneAsync({
      _id: doctorId,
      presidentId,
      doctorNotes: { $elemMatch: { id: noteId, authorId: actor._id } },
    });
    if (!doctor) throw new Meteor.Error("not-authorized", "Puoi eliminare soltanto le note inserite da te.");
    await DoctorsCollection.updateAsync(doctorId, {
      $pull: { doctorNotes: { id: noteId, authorId: actor._id } },
    });
  },

  async "hlc.updatePatientPhoneNumbers"(patientId, changes, deletionConfirmed = false) {
    requireUser(this);
    check(patientId, String);
    check(deletionConfirmed, Boolean);
    check(changes, {
      patientPhone: Match.Optional(String),
      elderName: Match.Optional(String),
      elderPhone: Match.Optional(String),
      phoneContacts: Match.Optional([{ id: String, name: String, phone: String }]),
    });
    const actor = await Meteor.users.findOneAsync(this.userId);
    requirePageEdit(actor, "patients");
    if (!["Presidente", "CAS"].includes(actor?.profile?.role)) {
      throw new Meteor.Error("not-authorized", "Non puoi modificare i numeri del paziente.");
    }
    const presidentId = await getActorPresidentId(actor);
    const selector = { _id: patientId, presidentId, status: { $nin: CLOSED_PATIENT_STATUSES } };
    const patient = await PatientsCollection.findOneAsync(selector);
    if (!patient || (isFollowUpPatient(patient) && !canViewPatientFollowUp(actor, patient))) {
      throw new Meteor.Error("not-authorized", "Paziente non disponibile o non modificabile.");
    }
    const updates = {};
    if (changes.patientPhone !== undefined) updates.patientPhone = changes.patientPhone.trim();
    if (changes.elderName !== undefined) updates.elderName = changes.elderName.trim();
    if (changes.elderPhone !== undefined) updates.elderPhone = changes.elderPhone.trim();
    if (changes.phoneContacts !== undefined) {
      const prepared = preparePatientPhoneContacts(changes.phoneContacts);
      if (!prepared.valid) throw new Meteor.Error("invalid-contact", "Completa nome e numero di telefono.");
      updates.phoneContacts = prepared.contacts;
    }
    if (!Object.keys(updates).length) return updates;
    if (removesPatientPhoneNumber(patient.details, updates) && !deletionConfirmed) {
      throw new Meteor.Error("phone-deletion-confirmation-required", "La cancellazione richiede conferma. Ricarica la pagina e riprova.");
    }
    const history = buildPatientChangeHistory({
      existing: { details: patient.details || {} },
      updated: { details: { ...(patient.details || {}), ...updates } },
      actor,
    });
    const updated = await PatientsCollection.updateAsync(selector, {
      $set: { ...Object.fromEntries(Object.entries(updates).map(([key, value]) => [`details.${key}`, value])), updatedAt: new Date() },
      ...(history.length ? { $push: { changeHistory: { $each: history } } } : {}),
    });
    if (!updated) throw new Meteor.Error("not-authorized", "Il paziente non è più modificabile.");
    return updates;
  },

  async "hlc.getPatientDetails"(patientId) {
    requireUser(this);
    check(patientId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    const presidentId = await getActorPresidentId(actor);
    const patient = await PatientsCollection.findOneAsync({
      _id: patientId,
      presidentId,
      ...(role === "GVP" ? { $or: [{ gvpIds: actor._id }, { gvpId: actor._id }] } : {}),
    });
    if (!patient || !["Presidente", "CAS", "GVP"].includes(role)
      || (isFollowUpPatient(patient) && !canViewPatientFollowUp(actor, patient))) {
      throw new Meteor.Error("not-authorized", "Paziente non disponibile per il tuo profilo.");
    }
    if (role === "GVP") {
      const sharedFields = await getGvpPatientSharedFields(presidentId);
      const hiddenFields = await getClosedPatientHiddenFields(presidentId);
      return maskClosedPatientFields(pickGvpPatientFields(patient, sharedFields), hiddenFields);
    }
    return maskClosedPatientFields(patient, await getClosedPatientHiddenFields(presidentId));
  },

  async "hlc.stopPatientFollowUp"(patientId) {
    requireUser(this);
    check(patientId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const selector = { _id: patientId, ...getFollowUpPatientSelector(actor) };
    const patient = await PatientsCollection.findOneAsync(selector);
    if (!patient || !canViewPatientFollowUp(actor, patient)) {
      throw new Meteor.Error("not-authorized", "Follow up non disponibile per il tuo profilo.");
    }
    const now = new Date();
    const historyEntries = buildPatientChangeHistory({
      existing: { followUpEnabled: true, followUpStoppedAt: patient.followUpStoppedAt },
      updated: { followUpEnabled: false, followUpStoppedAt: now },
      actor,
    });
    const updated = await PatientsCollection.updateAsync(selector, {
      $set: { followUpEnabled: false, followUpStoppedAt: now, updatedAt: now },
      $push: { changeHistory: { $each: historyEntries } },
    });
    if (!updated) throw new Meteor.Error("follow-up-inactive", "Il follow up è già stato interrotto.");
    return true;
  },

  async "hlc.updateTransferredPatientNotes"(patientId, transferNotes) {
    requireUser(this);
    check(patientId, String);
    check(transferNotes, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    if (!["Presidente", "CAS"].includes(role) || !getPagePermission({ ...(actor?.profile || {}), role }, "patients").edit) {
      throw new Meteor.Error("not-authorized", "Non hai il permesso di modificare le note del trasferimento.");
    }
    const presidentId = await getActorPresidentId(actor);
    const normalizedNotes = transferNotes.trim();
    if (!normalizedNotes || normalizedNotes.length > 4000) {
      throw new Meteor.Error("invalid-transfer-notes", "Le note del trasferimento devono contenere da 1 a 4000 caratteri.");
    }
    const patient = await PatientsCollection.findOneAsync({ _id: patientId, presidentId, status: "Trasferito" });
    if (!patient) throw new Meteor.Error("patient-not-found", "Paziente trasferito non trovato.");
    const historyEntries = buildPatientChangeHistory({
      existing: { transferNotes: patient.transferNotes },
      updated: { transferNotes: normalizedNotes },
      actor,
    });
    await PatientsCollection.updateAsync(patientId, {
      $set: { transferNotes: normalizedNotes, updatedAt: new Date() },
      ...(historyEntries.length > 0 ? { $push: { changeHistory: { $each: historyEntries } } } : {}),
    });
    return normalizedNotes;
  },

  async "hlc.getGvpPatientSharingSettings"() {
    requireUser(this);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    const canAccessSettings = role === "GVP" || getPagePermission({ ...(actor?.profile || {}), role }, "patient-gvp-sharing").view;
    if (!["Presidente", "CAS", "GVP"].includes(role) || !canAccessSettings) {
      throw new Meteor.Error("not-authorized", "Configurazione non disponibile per il tuo profilo.");
    }
    const presidentId = role === "Presidente" ? (actor.profile.presidentId || actor._id) : await getActorPresidentId(actor);
    return getGvpPatientSharedFields(presidentId);
  },

  async "hlc.updateGvpPatientSharingSettings"(fields) {
    requireUser(this);
    check(fields, [String]);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    if (!["Presidente", "CAS", "GVP"].includes(role) || !getPagePermission({ ...(actor?.profile || {}), role }, "patient-gvp-sharing").edit) {
      throw new Meteor.Error("not-authorized", "Non hai il permesso di modificare questa configurazione.");
    }
    const presidentId = role === "Presidente" ? (actor.profile.presidentId || actor._id) : await getActorPresidentId(actor);
    const normalized = normalizeGvpPatientSharedFields(fields);
    if (normalized.length !== new Set(fields).size) {
      throw new Meteor.Error("invalid-fields", "La selezione contiene campi non validi.");
    }
    const president = await findCasPresident(Meteor, presidentId);
    if (!president) throw new Meteor.Error("not-authorized", "Presidente non disponibile.");
    await Meteor.users.updateAsync(president._id, {
      $set: { "profile.gvpPatientSharedFields": normalized },
    });
    return normalized;
  },

  async "hlc.createEvent"(data) {
    requireUser(this);
    check(data, {
      title: String,
      description: String,
      startsAt: String,
      endsAt: String,
      location: String,
      inviteeIds: [String],
    });
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    if (!["Presidente", "CAS", "SM"].includes(role)) {
      throw new Meteor.Error("not-authorized", "Solo Presidente e CAS possono creare eventi.");
    }
    const presidentId = await getActorPresidentId(actor);
    const title = data.title.trim().slice(0, 160);
    const description = data.description.trim().slice(0, 4000);
    const location = data.location.trim().slice(0, 300);
    const startsAt = new Date(data.startsAt);
    const endsAt = new Date(data.endsAt);
    if (!title || Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
      throw new Meteor.Error("invalid-event", "Inserisci titolo, inizio e fine validi.");
    }
    if (endsAt <= startsAt) {
      throw new Meteor.Error("invalid-event-period", "La fine dell’evento deve essere successiva all’inizio.");
    }
    const requestedIds = [...new Set(data.inviteeIds)].filter((id) => id !== this.userId);
    const inviteeUsers = await Meteor.users.find({
      _id: { $in: requestedIds },
      $or: [
        { _id: presidentId, "profile.role": "Presidente" },
        { "profile.role": { $in: ["Presidente", "CAS", "GVP", "SM"] }, "profile.presidentId": presidentId },
        { "profile.role": { $in: ["CAS", "GVP", "SM"] }, "profile.associationId": presidentId },
      ],
    }, { fields: publicUserFields }).fetchAsync();
    if (inviteeUsers.length === 0) {
      throw new Meteor.Error("invitees-required", "Seleziona almeno un CAS o un GVP da invitare.");
    }
    const createdAt = new Date();
    const eventId = await EventsCollection.insertAsync({
      title,
      description,
      startsAt: data.startsAt,
      endsAt: data.endsAt,
      location,
      presidentId,
      createdBy: actor._id,
      creatorName: actor.username || role,
      invitees: inviteeUsers.map((user) => ({
        userId: user._id,
        username: user.username || user.profile?.role,
        role: user.profile?.role,
        status: "pending",
        respondedAt: null,
      })),
      createdAt,
      updatedAt: createdAt,
    });
    for (const invitee of inviteeUsers) {
      await insertNotification({
        recipientId: invitee._id,
        type: "event-invitation",
        eventId,
        senderName: actor.username || role,
        message: `${actor.username || role} ti ha invitato all'evento “${title}”.`,
        createdAt: new Date(),
        readAt: null,
      });
    }
    return eventId;
  },

  async "hlc.respondToEvent"(eventId, response) {
    requireUser(this);
    check(eventId, String);
    check(response, Match.OneOf("accepted", "declined"));
    const actor = await Meteor.users.findOneAsync(this.userId);
    if (!["Presidente", "CAS", "GVP"].includes(actor?.profile?.role)
      || !getPagePermission(actor.profile, "events").view) {
      throw new Meteor.Error("not-authorized", "Non hai il permesso di rispondere agli eventi.");
    }
    const presidentId = await getActorPresidentId(actor);
    const event = await EventsCollection.findOneAsync({
      _id: eventId,
      presidentId,
      "invitees.userId": this.userId,
    });
    if (!event) throw new Meteor.Error("not-authorized", "Invito non disponibile.");
    await EventsCollection.updateAsync(
      { _id: eventId, "invitees.userId": this.userId },
      { $set: {
        "invitees.$.status": response,
        "invitees.$.respondedAt": new Date(),
        updatedAt: new Date(),
      } },
    );
    await NotificationsCollection.updateAsync(
      { recipientId: this.userId, eventId, type: "event-invitation", readAt: null },
      { $set: { readAt: new Date() } },
      { multi: true },
    );
  },

  async "hlc.deleteEvent"(eventId) {
    requireUser(this);
    check(eventId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const presidentId = await getActorPresidentId(actor);
    const event = await EventsCollection.findOneAsync({
      _id: eventId,
      presidentId,
      createdBy: this.userId,
    });
    if (!event) throw new Meteor.Error("not-authorized", "Puoi eliminare soltanto gli eventi che hai creato.");
    await EventsCollection.removeAsync(eventId);
    await NotificationsCollection.removeAsync({ eventId, type: "event-invitation" });
  },

  async "hlc.addPatientNote"(patientId, noteText) {
    requireUser(this);
    check(patientId, String);
    check(noteText, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const actorRole = actor.profile?.role;
    if (!["Presidente", "CAS", "GVP"].includes(actorRole)) {
      throw new Meteor.Error("not-authorized", "Operazione non autorizzata.");
    }
    const presidentId = actorRole === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : actor.profile?.presidentId ||
        (actorRole === "CAS" ? actor.profile?.associationId : "") || "";
    const patientSelector = {
      _id: patientId,
      presidentId,
      ...(actorRole === "GVP"
        ? { $or: [{ gvpIds: actor._id }, { gvpId: actor._id }] }
        : {}),
    };
    const patient = await PatientsCollection.findOneAsync(patientSelector);
    requireFollowUpPatientAccess(actor, patient);
    if (!patient) {
      throw new Meteor.Error("not-authorized", "Paziente non disponibile per il tuo profilo.");
    }
    const normalizedText = noteText.trim().slice(0, 4000);
    if (!normalizedText) {
      throw new Meteor.Error("note-required", "Inserisci una nota.");
    }
    const existingNotes = Array.isArray(patient.gvpNotes)
      ? patient.gvpNotes
      : typeof patient.gvpNotes === "string" && patient.gvpNotes.trim()
        ? [{ id: `legacy-${patientId}`, text: patient.gvpNotes, author: "GVP", authorRole: "GVP", createdAt: null }]
        : [];
    const note = {
      id: `${this.userId}-${Date.now()}`,
      text: normalizedText,
      authorId: this.userId,
      author: actor.username || actorRole,
      authorRole: actorRole,
      createdAt: new Date(),
    };
    await PatientsCollection.updateAsync(patientId, {
      $set: { gvpNotes: [...existingNotes, note] },
    });

    if (actorRole === "GVP") {
      for (const recipientId of getPatientCoordinatorIds(patient)) {
        const recipient = await Meteor.users.findOneAsync(recipientId, { fields: publicUserFields });
        if (!["Presidente", "CAS"].includes(recipient?.profile?.role)) continue;
        await insertNotification(
          buildPatientNoteNotification({
            recipientId: recipient._id,
            patientId: patient._id,
            patientName: `${patient.lastName} ${patient.firstName}`.trim(),
            noteAuthor: actor.username || actorRole,
            noteText: normalizedText,
          }),
        );
      }
    }

    if (["CAS", "Presidente"].includes(actorRole) && !isFollowUpPatient(patient)) {
      const assignedGvpIds = getAssignedGvpIds(patient);
      for (const gvpId of assignedGvpIds) {
        const recipient = await Meteor.users.findOneAsync(gvpId, { fields: publicUserFields });
        if (recipient?.profile?.role !== "GVP") continue;
        await insertNotification(
          buildPatientNoteNotification({
            recipientId: recipient._id,
            patientId: patient._id,
            patientName: `${patient.lastName} ${patient.firstName}`.trim(),
            noteAuthor: actor.username || actorRole,
            noteText: normalizedText,
          }),
        );
      }
    }
  },

  async "hlc.updatePatientNote"(patientId, noteId, noteText) {
    requireUser(this);
    check(patientId, String);
    check(noteId, String);
    check(noteText, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const actorRole = actor?.profile?.role;
    if (!["Presidente", "CAS", "GVP"].includes(actorRole)) {
      throw new Meteor.Error("not-authorized", "Operazione non autorizzata.");
    }
    const presidentId = actorRole === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : actor.profile?.presidentId ||
        (actorRole === "CAS" ? actor.profile?.associationId : "") || "";
    const selector = {
      _id: patientId,
      presidentId,
      ...(actorRole === "GVP"
        ? { $or: [{ gvpIds: actor._id }, { gvpId: actor._id }] }
        : {}),
      gvpNotes: { $elemMatch: { id: noteId, authorId: this.userId } },
    };
    const patient = await PatientsCollection.findOneAsync(selector);
    requireFollowUpPatientAccess(actor, patient);
    if (!patient) throw new Meteor.Error("not-authorized", "Puoi modificare soltanto le tue note.");
    const text = noteText.trim().slice(0, 4000);
    if (!text) throw new Meteor.Error("note-required", "Inserisci una nota.");
    const updatedAt = new Date();
    const updated = await PatientsCollection.updateAsync(selector, {
      $set: { "gvpNotes.$[note].text": text, "gvpNotes.$[note].updatedAt": updatedAt },
    }, { arrayFilters: [{ "note.id": noteId, "note.authorId": this.userId }] });
    if (!updated) throw new Meteor.Error("note-not-found", "Nota non più disponibile. Ricarica le note.");
    return { text, updatedAt };
  },

  async "hlc.deletePatientNote"(patientId, noteId) {
    requireUser(this);
    check(patientId, String);
    check(noteId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const actorRole = actor.profile?.role;
    if (!["Presidente", "CAS", "GVP"].includes(actorRole)) {
      throw new Meteor.Error("not-authorized", "Operazione non autorizzata.");
    }
    const presidentId = actorRole === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : actor.profile?.presidentId ||
        (actorRole === "CAS" ? actor.profile?.associationId : "") || "";
    const patient = await PatientsCollection.findOneAsync({
      _id: patientId,
      presidentId,
      ...(actorRole === "GVP"
        ? { $or: [{ gvpIds: actor._id }, { gvpId: actor._id }] }
        : {}),
      gvpNotes: { $elemMatch: { id: noteId, authorId: this.userId } },
    });
    requireFollowUpPatientAccess(actor, patient);
    if (!patient) {
      throw new Meteor.Error("not-authorized", "Puoi eliminare soltanto le tue note.");
    }
    await PatientsCollection.updateAsync(patientId, {
      $pull: { gvpNotes: { id: noteId, authorId: this.userId } },
    });
  },

  async "hlc.addPatientCasNote"(patientId, noteText) {
    requireUser(this);
    check(patientId, String);
    check(noteText, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    requirePageEdit(actor, "events");
    requirePageEdit(actor, "events");
    requirePageEdit(actor, "useful-files");
    requirePageEdit(actor, "useful-files");
    const actorRole = actor?.profile?.role;
    if (!["Presidente", "CAS"].includes(actorRole)) {
      throw new Meteor.Error("not-authorized", "Le note CAS sono riservate a CAS e Presidente.");
    }
    const presidentId = actorRole === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : actor.profile?.presidentId || actor.profile?.associationId || "";
    const patient = await PatientsCollection.findOneAsync({ _id: patientId, presidentId });
    requireFollowUpPatientAccess(actor, patient);
    if (!patient) throw new Meteor.Error("not-authorized", "Paziente non disponibile per il tuo profilo.");
    const normalizedText = noteText.trim().slice(0, 4000);
    if (!normalizedText) throw new Meteor.Error("note-required", "Inserisci una nota CAS.");
    const note = {
      id: `${this.userId}-${Date.now()}`,
      text: normalizedText,
      authorId: this.userId,
      author: actor.username || actorRole,
      authorRole: actorRole,
      createdAt: new Date(),
    };
    await PatientsCollection.updateAsync(patientId, { $push: { casNotes: note } });
    for (const recipientId of getPatientCoordinatorIds(patient)) {
      if (recipientId === this.userId) continue;
      const recipient = await Meteor.users.findOneAsync(recipientId, { fields: publicUserFields });
      if (!["Presidente", "CAS"].includes(recipient?.profile?.role)) continue;
      await insertNotification(buildPatientCasNoteNotification({
        recipientId: recipient._id,
        patientId: patient._id,
        patientName: `${patient.lastName} ${patient.firstName}`.trim(),
        noteAuthor: actor.username || actorRole,
        noteText: normalizedText,
      }));
    }
  },

  async "hlc.updatePatientCasNote"(patientId, noteId, noteText) {
    requireUser(this);
    check(patientId, String);
    check(noteId, String);
    check(noteText, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const actorRole = actor?.profile?.role;
    if (!["Presidente", "CAS"].includes(actorRole)) {
      throw new Meteor.Error("not-authorized", "Le note CAS sono riservate a CAS e Presidente.");
    }
    const presidentId = actorRole === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : actor.profile?.presidentId || actor.profile?.associationId || "";
    const selector = {
      _id: patientId,
      presidentId,
      casNotes: { $elemMatch: { id: noteId, authorId: this.userId } },
    };
    const patient = await PatientsCollection.findOneAsync(selector);
    requireFollowUpPatientAccess(actor, patient);
    if (!patient) throw new Meteor.Error("not-authorized", "Puoi modificare soltanto le tue note CAS.");
    const text = noteText.trim().slice(0, 4000);
    if (!text) throw new Meteor.Error("note-required", "Inserisci una nota CAS.");
    const updatedAt = new Date();
    const updated = await PatientsCollection.updateAsync(selector, {
      $set: { "casNotes.$[note].text": text, "casNotes.$[note].updatedAt": updatedAt },
    }, { arrayFilters: [{ "note.id": noteId, "note.authorId": this.userId }] });
    if (!updated) throw new Meteor.Error("note-not-found", "Nota non più disponibile. Ricarica le note.");
    return { text, updatedAt };
  },

  async "hlc.deletePatientCasNote"(patientId, noteId) {
    requireUser(this);
    check(patientId, String);
    check(noteId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const actorRole = actor?.profile?.role;
    if (!["Presidente", "CAS"].includes(actorRole)) {
      throw new Meteor.Error("not-authorized", "Le note CAS sono riservate a CAS e Presidente.");
    }
    const presidentId = actorRole === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : actor.profile?.presidentId || actor.profile?.associationId || "";
    const patient = await PatientsCollection.findOneAsync({
      _id: patientId,
      presidentId,
      casNotes: { $elemMatch: { id: noteId, authorId: this.userId } },
    });
    requireFollowUpPatientAccess(actor, patient);
    if (!patient) throw new Meteor.Error("not-authorized", "Puoi eliminare soltanto le tue note CAS.");
    await PatientsCollection.updateAsync(patientId, { $pull: { casNotes: { id: noteId, authorId: this.userId } } });
  },

  async "hlc.markNotificationAsRead"(notificationId) {
    requireUser(this);
    check(notificationId, String);

    const notification = await NotificationsCollection.findOneAsync({
      _id: notificationId,
      recipientId: this.userId,
    });

    if (!notification) {
      throw new Meteor.Error("not-authorized", "Notifica non disponibile.");
    }

    await NotificationsCollection.updateAsync(notificationId, {
      $set: { readAt: new Date() },
    });
  },

  async "hlc.markNotificationAsUnread"(notificationId) {
    requireUser(this);
    check(notificationId, String);
    const notification = await NotificationsCollection.findOneAsync({
      _id: notificationId,
      recipientId: this.userId,
    });
    if (!notification) {
      throw new Meteor.Error("not-authorized", "Notifica non disponibile.");
    }
    await NotificationsCollection.updateAsync(notificationId, {
      $set: { readAt: null },
    });
  },

  async "hlc.markAllNotificationsAsRead"() {
    requireUser(this);
    await NotificationsCollection.updateAsync(
      { recipientId: this.userId, readAt: null },
      { $set: { readAt: new Date() } },
      { multi: true },
    );
  },

  async "hlc.setPresidentActive"(presidentId, active) {
    requireUser(this);
    check(presidentId, String);
    check(active, Boolean);
    const actor = await Meteor.users.findOneAsync(this.userId);
    if (actor.profile?.role !== "Admin") {
      throw new Meteor.Error("not-authorized", "Operazione riservata agli amministratori.");
    }
    const president = await Meteor.users.findOneAsync(presidentId);
    if (president?.profile?.role !== "Presidente") {
      throw new Meteor.Error("invalid-president", "Presidente non valido.");
    }
    const organizationId = president.profile.presidentId || president._id;
    await Meteor.users.updateAsync(
      { $or: [
        { _id: presidentId },
        { "profile.presidentId": organizationId },
        { "profile.associationId": organizationId },
      ] },
      { $set: { "profile.disabled": !active } },
      { multi: true },
    );
  },

  async "hlc.setManagedUserActive"(userId, active) {
    requireUser(this);
    check(userId, String);
    check(active, Boolean);
    const actor = await Meteor.users.findOneAsync(this.userId);
    if (actor.profile?.role !== "Admin") {
      throw new Meteor.Error("not-authorized", "Operazione riservata agli amministratori.");
    }
    const target = await Meteor.users.findOneAsync(userId);
    if (!["CAS", "GVP", "SM"].includes(target?.profile?.role)) {
      throw new Meteor.Error("invalid-user", "Utente non valido.");
    }
    await Meteor.users.updateAsync(userId, { $set: { "profile.disabled": !active } });
    return true;
  },

  async "hlc.createSupportRequest"(data) {
    requireUser(this);
    check(data, { type: String, subject: String, priority: String, phone: String, message: String });
    const type = ["Segnalazione", "Richiesta"].includes(data.type) ? data.type : "Richiesta";
    const priority = ["Bassa", "Normale", "Alta", "Urgente"].includes(data.priority) ? data.priority : "Normale";
    const subject = data.subject.trim();
    const message = data.message.trim();
    if (!subject || !message) throw new Meteor.Error("invalid-request", "Oggetto e descrizione sono obbligatori.");
    const actor = await Meteor.users.findOneAsync(this.userId);
    if (actor.profile?.role === "GVP") {
      throw new Meteor.Error("not-authorized", "Operazione non disponibile per i GVP.");
    }
    await SupportRequestsCollection.insertAsync({
      type, subject, priority, phone: data.phone.trim(), message, status: "Inviata",
      createdBy: this.userId, createdByUsername: actor.username, createdAt: new Date(),
    });
  },

  async "hlc.updateSupportRequestStatus"(requestId, status) {
    requireUser(this);
    check(requestId, String);
    check(status, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    if (actor.profile?.role !== "Admin") throw new Meteor.Error("not-authorized", "Operazione riservata agli amministratori.");
    const validStatus = supportRequestStatuses.has(status) ? status : "Inviata";
    await SupportRequestsCollection.updateAsync(requestId, { $set: { status: validStatus } });
  },

  async "hlc.updateMyProfile"(data) {
    requireUser(this);
    check(data, {
      username: String,
      firstName: String,
      lastName: String,
      email: String,
      emailNotifications: Boolean,
      phone: String,
      password: String,
      hospitalAssignments: [Object],
    });
    const actor = await Meteor.users.findOneAsync(this.userId);
    const username = actor.profile?.role === "Presidente" ? data.username.trim() : data.username;
    if (username !== actor.username && actor.profile?.role !== "Presidente") {
      throw new Meteor.Error("username-locked", "Il nome utente non è modificabile.");
    }
    if (!username.trim()) throw new Meteor.Error("username-required", "Il nome utente è obbligatorio.");
    const email = data.email.trim().toLowerCase();
    if (email && !emailPattern.test(email)) {
      throw new Meteor.Error("invalid-email", "Inserisci un indirizzo email valido.");
    }
    if (data.emailNotifications && !email) {
      throw new Meteor.Error("email-required", "Inserisci un indirizzo email per attivare le notifiche via email.");
    }
    const actorPresidentId = actor.profile?.role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : actor.profile?.presidentId || actor.profile?.associationId || "";
    const allowedHospitalSelector = actor.profile?.role === "Admin"
      ? {}
      : { presidentId: actorPresidentId };
    const allowedHospitals = await HospitalsCollection.find(allowedHospitalSelector).fetchAsync();
    const requestedHospitalAssignments = actor.profile?.role === "GVP"
      ? actor.profile?.hospitalAssignments || []
      : data.hospitalAssignments;
    const hospitalAssignments = requestedHospitalAssignments.map((assignment) => {
      check(assignment.hospitalId, String);
      check(assignment.departmentIds, [String]);
      const hospital = allowedHospitals.find((item) => item._id === assignment.hospitalId);
      if (!hospital) {
        throw new Meteor.Error("invalid-hospital", "Ospedale non disponibile per il tuo profilo.");
      }
      const validDepartmentIds = assignment.departmentIds.filter((departmentId) =>
        hospital.departments?.some((department) => department.id === departmentId),
      );
      return { hospitalId: assignment.hospitalId, departmentIds: validDepartmentIds };
    });
    if (data.password) {
      const passwordError = getLoginPasswordError(data.password);
      if (passwordError) throw new Meteor.Error("invalid-password", passwordError);
    }
    if (username !== actor.username) {
      const existing = await Accounts.findUserByUsername(username, { fields: { _id: 1 } });
      if (existing && existing._id !== actor._id) {
        throw new Meteor.Error("username-exists", "Nome utente già in uso. Scegli un nome utente diverso.");
      }
      try {
        await Accounts.setUsername(actor._id, username);
      } catch (error) {
        if (error.error === 403 || error.code === 11000) {
          throw new Meteor.Error("username-exists", "Nome utente già in uso. Scegli un nome utente diverso.");
        }
        throw error;
      }
    }
    const firstAssignment = hospitalAssignments[0];
    await Meteor.users.updateAsync(this.userId, {
      $set: {
        "profile.firstName": data.firstName.trim(),
        "profile.lastName": data.lastName.trim(),
        "profile.email": email,
        "profile.emailNotifications": data.emailNotifications,
        "profile.phone": data.phone.trim(),
        "profile.hospitalAssignments": hospitalAssignments,
        "profile.hospitalId": firstAssignment?.hospitalId || "",
        "profile.departmentId": firstAssignment?.departmentIds[0] || "",
      },
    });
    if (data.password) {
      await Accounts.setPasswordAsync(this.userId, data.password, { logout: false });
    }
  },

  async "hlc.replaceRecords"(kind, records) {
    requireUser(this);
    check(kind, Match.OneOf("hospitals", "departments", "doctors", "patients", "presentations"));
    const actor = await Meteor.users.findOneAsync(this.userId);
    requirePageEdit(actor, ({ hospitals: "hospitals", departments: "departments", doctors: "doctors", patients: "patients", presentations: "presentations" })[kind]);
    const role = actor?.profile?.role;
    const presidentId =
      role === "Presidente"
        ? (actor.profile.presidentId || actor._id)
        : ["CAS", "SM"].includes(role)
          ? actor.profile.presidentId || actor.profile.associationId
          : null;

    if (role !== "Admin" && !presidentId) {
      throw new Meteor.Error("not-authorized", "Operazione non autorizzata.");
    }
    if (
      presidentId &&
      records.some((record) => record.presidentId !== presidentId)
    ) {
      throw new Meteor.Error("not-authorized", "Dati fuori dalla tua organizzazione.");
    }
    if (kind === "doctors") {
      await validateDoctorAssignments(records);
      try {records=await prepareDoctorHlc30Records(records,actor,id=>DoctorsCollection.findOneAsync(id));}
      catch(error){throw new Meteor.Error(error.error || 'invalid-hlc30',error.message);}
    }
    if (kind === "patients" && !this.hlcPatientAssignmentsAlreadyValidated) {
      // I client che inviano l'intero elenco non possono sovrascrivere o eliminare
      // pazienti in follow up che non sono autorizzati a vedere.
      const protectedPatients = (await PatientsCollection.find({
        ...(presidentId ? { presidentId } : {}), status: "Dimesso", followUpEnabled: true,
      }).fetchAsync()).filter((patient) => !canViewPatientFollowUp(actor, patient));
      const protectedIds = new Set(protectedPatients.map((patient) => patient._id));
      records = [
        ...records.filter((record) => !protectedIds.has(record.id || record._id)),
        ...protectedPatients,
      ];
      await validatePatientAssignments(records, presidentId);
    }

    const collections = {
      hospitals: HospitalsCollection,
      departments: DepartmentsCollection,
      doctors: DoctorsCollection,
      patients: PatientsCollection,
      presentations: PresentationsCollection,
    };
    const previousPatientAssignments = new Map();
    const previousPatientCasAssignments = new Map();
    const previousPatientStatuses = new Map();
    let deletedPatients = [];
    if (kind === "patients") {
      const recordIds = records.map((record) => record.id || record._id).filter(Boolean);
      const deletedPatientSelector = {
        ...(presidentId ? { presidentId } : {}),
        _id: { $nin: recordIds },
      };
      deletedPatients = await PatientsCollection.find(deletedPatientSelector, {
        fields: { firstName: 1, lastName: 1, presidentId: 1, casId: 1, casIds: 1, gvpId: 1, gvpIds: 1 },
      }).fetchAsync();
      const previousPatients = await PatientsCollection.find(
        { _id: { $in: recordIds }, ...(presidentId ? { presidentId } : {}) },
        { fields: { casId: 1, casIds: 1, gvpId: 1, gvpIds: 1, status: 1, followUpEnabled: 1, followUpActivatedAt: 1, changeHistory: 1 } },
      ).fetchAsync();
      const previousPatientsById = new Map(previousPatients.map((patient) => [patient._id, patient]));
      if (!this.hlcPatientAssignmentsAlreadyValidated) {
        records = records.map((record) => withFollowUpActivationDate(record, previousPatientsById.get(record.id || record._id)));
      }
      for (const record of records) {
        const recordId = record.id || record._id;
        if (!recordId) continue;
        const previous = previousPatientsById.get(recordId);
        const previousIds = getAssignedGvpIds(previous);
        previousPatientAssignments.set(recordId, new Set(previousIds.filter(Boolean)));
        previousPatientCasAssignments.set(recordId, new Set(getAssignedCasIds(previous)));
        previousPatientStatuses.set(recordId, previous?.status || "");
      }
    }
    await replaceRecords(collections[kind], records, { presidentId });

    if (kind === "patients") {
      for (const deletedPatient of deletedPatients) {
        const patientName = `${deletedPatient.lastName || ""} ${deletedPatient.firstName || ""}`.trim();
        for (const recipientId of getPatientDeletionRecipientIds(deletedPatient, this.userId)) {
          const recipient = await Meteor.users.findOneAsync(recipientId, { fields: publicUserFields });
          if (!["Presidente", "CAS", "GVP"].includes(recipient?.profile?.role)) continue;
          await insertNotification({
            recipientId,
            type: "patient-deleted",
            patientId: deletedPatient._id,
            patientName,
            senderName: actor.username || role,
            message: `${actor.username || role} ha eliminato il paziente ${patientName || "selezionato"}.`,
            createdAt: new Date(),
            readAt: null,
          });
        }
      }

      for (const record of records) {
        const recordId = record.id || record._id;
        const previousIds = previousPatientAssignments.get(recordId) || new Set();
        const currentIds = getAssignedGvpIds(record);
        const newlyAssignedIds = [...new Set(currentIds.filter(Boolean))]
          .filter((gvpId) => !previousIds.has(gvpId));
        const removedGvpIds = [...previousIds]
          .filter((gvpId) => !currentIds.includes(gvpId));

        const previousCasIds = previousPatientCasAssignments.get(recordId) || new Set();
        const newlyAssignedCasIds = getAssignedCasIds(record).filter((assignedCasId) => !previousCasIds.has(assignedCasId));
        for (const assignedCasId of role === "Presidente" ? newlyAssignedCasIds : []) {
          const recipient = await Meteor.users.findOneAsync(assignedCasId, { fields: publicUserFields });
          if (recipient?.profile?.role === "CAS") {
            const patientName = `${record.lastName || ""} ${record.firstName || ""}`.trim();
            await insertNotification({
              recipientId: recipient._id,
              type: "patient-assignment",
              patientId: recordId,
              patientName,
              senderName: actor.username || role,
              message: `Ti è stato assegnato il paziente ${patientName || "selezionato"}.`,
              createdAt: new Date(),
              readAt: null,
            });
          }
        }

        for (const gvpId of newlyAssignedIds) {
          const recipient = await Meteor.users.findOneAsync(gvpId, { fields: publicUserFields });
          if (recipient?.profile?.role !== "GVP") continue;
          await insertNotification({
            recipientId: gvpId,
            type: "patient-assignment",
            patientId: recordId,
            patientName: `${record.lastName || ""} ${record.firstName || ""}`.trim(),
            senderName: actor.username || role,
            message: `Ti è stato assegnato il paziente ${`${record.lastName || ""} ${record.firstName || ""}`.trim() || "selezionato"}.`,
            createdAt: new Date(),
            readAt: null,
          });
        }

        for (const gvpId of removedGvpIds) {
          const recipient = await Meteor.users.findOneAsync(gvpId, { fields: publicUserFields });
          if (recipient?.profile?.role !== "GVP") continue;
          const patientName = `${record.lastName || ""} ${record.firstName || ""}`.trim();
          await insertNotification({
            recipientId: gvpId,
            type: "patient-unassignment",
            patientId: recordId,
            patientName,
            senderName: actor.username || role,
            message: `Non sei più assegnato al paziente ${patientName || "selezionato"}.`,
            createdAt: new Date(),
            readAt: null,
          });
        }

        if (record.status === "Dimesso" && previousPatientStatuses.get(recordId) !== "Dimesso") {
          const patientName = `${record.lastName || ""} ${record.firstName || ""}`.trim();
          for (const gvpId of new Set(currentIds.filter(Boolean))) {
            const recipient = await Meteor.users.findOneAsync(gvpId, { fields: publicUserFields });
            if (recipient?.profile?.role !== "GVP") continue;
            await insertNotification({
              recipientId: gvpId,
              type: "patient-discharged",
              patientId: recordId,
              patientName,
              senderName: actor.username || role,
              message: `Il paziente ${patientName || "selezionato"} è stato dimesso.`,
              createdAt: new Date(),
              readAt: null,
            });
          }
        }

        if (record.status === "Deceduto" && previousPatientStatuses.get(recordId) !== "Deceduto") {
          const patientPresidentId = record.presidentId || presidentId;
          const recipient = patientPresidentId
            ? await Meteor.users.findOneAsync(patientPresidentId, { fields: publicUserFields })
            : null;
          if (recipient?.profile?.role === "Presidente") {
            const patientName = `${record.lastName || ""} ${record.firstName || ""}`.trim();
            await insertNotification({
              recipientId: recipient._id,
              type: "patient-deceased",
              patientId: recordId,
              patientName,
              senderName: actor.username || role,
              message: `Il paziente ${patientName || "selezionato"} è stato indicato come deceduto.`,
              createdAt: new Date(),
              readAt: null,
            });
          }
        }
      }
    }
  },

  async "hlc.importDepartments"(names) {
    requireUser(this);
    check(names, [String]);
    const actor = await Meteor.users.findOneAsync(this.userId);
    requirePageEdit(actor, "departments");
    const presidentId = await getActorPresidentId(actor);
    if (!presidentId) throw new Meteor.Error("not-authorized", "Organizzazione non disponibile.");
    if (!names.length || names.some((name) => !name.trim())) {
      throw new Meteor.Error("invalid-record", "Inserisci almeno un reparto e completa tutti i nomi.");
    }
    const existing = await DepartmentsCollection.find({ presidentId }).fetchAsync();
    const knownNames = new Set(existing.map((department) => normalizeImportValue(department.name)));
    const prepared = [];
    for (const name of names) {
      const key = normalizeImportValue(name);
      if (knownNames.has(key)) continue;
      knownNames.add(key);
      prepared.push({ _id: Random.id(), name: name.trim(), presidentId });
    }
    for (const record of prepared) await DepartmentsCollection.insertAsync(record);
    return { imported: prepared.length, skipped: names.length - prepared.length };
  },

  async "hlc.importDoctors"(records) {
    requireUser(this);
    check(records, [Object]);
    const actor = await Meteor.users.findOneAsync(this.userId);
    requirePageEdit(actor, "doctors-import");
    const presidentId = await getActorPresidentId(actor);
    if (!presidentId) throw new Meteor.Error("not-authorized", "Organizzazione non disponibile.");
    const hospitals = await HospitalsCollection.find({ presidentId }).fetchAsync();
    const validDepartmentIds = new Set(hospitals.flatMap((hospital) => (hospital.departments || []).map((department) => department.id)));
    const existing = await DoctorsCollection.find({ presidentId }).fetchAsync();
    const nameKey = (record) => JSON.stringify([normalizeImportValue(record.firstName), normalizeImportValue(record.lastName)]);
    const names = new Set(existing.map(nameKey));
    const prepared = records.map((record) => {
      check(record, { id: String, firstName: String, lastName: String, phone: String, email: String, departmentIds: [String], presidentId: String, doctorType: String, professionalRole: String, notes: String, officeInstructions: String });
      if (record.presidentId !== presidentId) throw new Meteor.Error("not-authorized", "Dati fuori dalla tua organizzazione.");
      if (!record.firstName.trim() || !record.lastName.trim() || !record.departmentIds.length || record.departmentIds.some((id) => !validDepartmentIds.has(id)) || !importProfessionalRoles.includes(record.professionalRole)) {
        throw new Meteor.Error("invalid-record", "Dati del medico o reparti non validi.");
      }
      const name = nameKey(record);
      if (names.has(name)) throw new Meteor.Error("duplicate-doctor", "Medico già presente.");
      names.add(name);
      return cleanRecord({ ...record, id: Random.id() });
    });
    for (const record of prepared) await DoctorsCollection.insertAsync(record);
    return prepared.length;
  },

  async "hlc.applyRecordChanges"(kind, changes) {
    requireUser(this);
    check(kind, Match.OneOf("hospitals", "departments", "doctors", "presentations", "hospitality"));
    check(changes, { upserts: [Object], removedIds: [String] });
    const actor = await Meteor.users.findOneAsync(this.userId);
    requirePageEdit(actor, ({ hospitals: "hospitals", departments: "departments", doctors: "doctors", presentations: "presentations", hospitality: "hospitality" })[kind]);
    const role = actor?.profile?.role;
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : ["CAS", "GVP", "SM"].includes(role)
        ? await getActorPresidentId(actor)
        : "";
    if (role !== "Admin" && !presidentId) {
      throw new Meteor.Error("not-authorized", "Operazione non autorizzata.");
    }
    if (presidentId && changes.upserts.some((record) => record.presidentId !== presidentId)) {
      throw new Meteor.Error("not-authorized", "Dati fuori dalla tua organizzazione.");
    }
    const collections = {
      hospitals: HospitalsCollection,
      departments: DepartmentsCollection,
      doctors: DoctorsCollection,
      presentations: PresentationsCollection,
      hospitality: HospitalityOffersCollection,
    };
    const collection = collections[kind];
    if (kind === "doctors") {
      await validateDoctorAssignments(changes.upserts);
      try {changes={...changes,upserts:await prepareDoctorHlc30Records(changes.upserts,actor,id=>DoctorsCollection.findOneAsync(id))};}
      catch(error){throw new Meteor.Error(error.error || 'invalid-hlc30',error.message);}
    }
    for (const record of changes.upserts) {
      const cleaned = cleanRecord(record);
      const { _id, ...fields } = cleaned;
      if (!_id) throw new Meteor.Error("invalid-record", "Identificativo record mancante.");
      await collection.upsertAsync(
        { _id, ...(presidentId ? { presidentId } : {}) },
        { $set: fields },
      );
    }
    if (changes.removedIds.length > 0) {
      await collection.removeAsync({
        _id: { $in: [...new Set(changes.removedIds)] },
        ...(presidentId ? { presidentId } : {}),
      });
    }
  },

  async "hlc.applyPatientChanges"(changes) {
    requireUser(this);
    check(changes, { upserts: [Object], removedIds: [String] });
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    if (role === "Admin") {
      if (changes.upserts.length > 0) throw new Meteor.Error("patient-locked", "L'Admin può soltanto eliminare i pazienti conclusi.");
      const recordsToDelete = await PatientsCollection.find({ _id: { $in: [...new Set(changes.removedIds)] } }).fetchAsync();
      if (recordsToDelete.length !== new Set(changes.removedIds).size || recordsToDelete.some((record) => !CLOSED_PATIENT_STATUSES.includes(record.status))) {
        throw new Meteor.Error("patient-locked", "L'Admin può eliminare soltanto pazienti dimessi, deceduti o trasferiti.");
      }
      if (changes.removedIds.length > 0) await PatientsCollection.removeAsync({ _id: { $in: [...new Set(changes.removedIds)] } });
      return true;
    }
    const presidentId = role === "Presidente"
      ? (actor.profile.presidentId || actor._id)
      : role === "CAS"
        ? actor.profile?.presidentId || actor.profile?.associationId || ""
        : "";
    if (!presidentId) throw new Meteor.Error("not-authorized", "Operazione non autorizzata.");
    const closedPatientHiddenFields = await getClosedPatientHiddenFields(presidentId);
    const currentRecords = await PatientsCollection.find({ presidentId }).fetchAsync();
    const recordsById = new Map(currentRecords.map((record) => [record._id, { ...record, id: record._id }]));
    const changedRecords = [];
    const assistanceSession = impersonationSessions.get(impersonationConnectionTokens.get(this.connection?.id));
    const canDeleteClosedPatients = role === "Presidente" || assistanceSession?.targetId === this.userId;
    for (const removedId of changes.removedIds) {
      requireFollowUpPatientAccess(actor, recordsById.get(removedId));
      if (CLOSED_PATIENT_STATUSES.includes(recordsById.get(removedId)?.status) && !canDeleteClosedPatients) {
        throw new Meteor.Error("patient-locked", "Un paziente concluso non può essere modificato o eliminato.");
      }
      recordsById.delete(removedId);
    }
    for (const record of changes.upserts) {
      if (record.presidentId !== presidentId) {
        throw new Meteor.Error("not-authorized", "Dati fuori dalla tua organizzazione.");
      }
      const recordId = record.id || record._id;
      const recordExists = recordsById.has(recordId);
      const existing = recordsById.get(recordId) || {};
      requireFollowUpPatientAccess(actor, existing);
      check(record.followUpEnabled, Match.Optional(Boolean));
      if (CLOSED_PATIENT_STATUSES.includes(existing.status)) {
        throw new Meteor.Error("patient-locked", "Un paziente concluso non può essere modificato o eliminato.");
      }
      const mergedRecord = withFollowUpActivationDate(restoreProtectedPatientFields({
        ...existing,
        ...record,
        id: recordId,
        details: record.details === undefined ? existing.details : record.details,
        departmentHistory: record.departmentHistory === undefined ? existing.departmentHistory : record.departmentHistory,
        notes: record.notes === undefined ? existing.notes : record.notes,
      }, existing, closedPatientHiddenFields), existing);
      const existingHistory = Array.isArray(existing.changeHistory) ? existing.changeHistory : [];
      mergedRecord.changeHistory = recordExists
        ? [...existingHistory, ...buildPatientChangeHistory({ existing, updated: mergedRecord, actor })]
        : [{
            id: Random.id(),
            field: "__created",
            oldValue: "",
            newValue: "Paziente creato",
            changedAt: new Date(),
            changedById: actor._id,
            changedByName: actor.username || `${actor.profile?.firstName || ""} ${actor.profile?.lastName || ""}`.trim() || role,
            changedByRole: role,
          }];
      recordsById.set(recordId, mergedRecord);
      changedRecords.push(mergedRecord);
    }
    await validatePatientAssignments(changedRecords, presidentId);
    this.hlcPatientAssignmentsAlreadyValidated = true;
    try {
      return await Meteor.server.method_handlers["hlc.replaceRecords"].apply(this, ["patients", [...recordsById.values()]]);
    } finally {
      delete this.hlcPatientAssignmentsAlreadyValidated;
    }
  },

  async "hlc.updateCasHospitalAssignments"(casUserId, requestedAssignments) {
    requireUser(this);
    check(casUserId, String);
    check(requestedAssignments, [Object]);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const actorRole = actor?.profile?.role;
    const presidentId = await getActorPresidentId(actor);
    const canManageCas = actorRole === "Presidente" ||
      (["CAS", "SM"].includes(actorRole) && getPagePermission({ ...actor.profile, role: actorRole }, "cas").edit && casUserId !== actor._id);
    if (!canManageCas || !presidentId) {
      throw new Meteor.Error("not-authorized", "Non puoi modificare i reparti di questo CAS.");
    }
    const casUser = await Meteor.users.findOneAsync({
      _id: casUserId,
      "profile.role": "CAS",
      $or: [
        { "profile.presidentId": presidentId },
        { "profile.associationId": presidentId },
      ],
    });
    if (!casUser) throw new Meteor.Error("not-authorized", "CAS non disponibile.");

    const allowedHospitals = await HospitalsCollection.find({ presidentId }).fetchAsync();
    const hospitalAssignments = requestedAssignments.flatMap((assignment) => {
      check(assignment.hospitalId, String);
      check(assignment.departmentIds, [String]);
      const hospital = allowedHospitals.find((item) => item._id === assignment.hospitalId);
      if (!hospital) return [];
      const validDepartmentIds = [...new Set(assignment.departmentIds)].filter((departmentId) =>
        (hospital.departments || []).some((department) => department.id === departmentId),
      );
      return [{ hospitalId: hospital._id, departmentIds: validDepartmentIds }];
    });
    const firstAssignment = hospitalAssignments[0];
    await Meteor.users.updateAsync(casUserId, { $set: {
      "profile.hospitalAssignments": hospitalAssignments,
      "profile.hospitalId": firstAssignment?.hospitalId || "",
      "profile.departmentId": firstAssignment?.departmentIds[0] || "",
    } });
  },

  async "hlc.syncUsers"(records) {
    requireUser(this);
    check(records, [Object]);

    const actor = await Meteor.users.findOneAsync(this.userId);
    const actorRole = actor?.profile?.role;
    const actorLinkedCasId = actorRole === "GVP"
      ? actor.profile?.casIds?.[0] || actor.profile?.casId || actor.profile?.associationId || ""
      : "";
    const actorLinkedCas = actorLinkedCasId
      ? await Meteor.users.findOneAsync(actorLinkedCasId)
      : null;
    const actorPresidentId =
      actorRole === "Presidente"
        ? (actor.profile.presidentId || actor._id)
        : ["CAS", "SM"].includes(actorRole)
          ? actor.profile.presidentId || actor.profile.associationId
          : actorRole === "GVP"
            ? actor.profile.presidentId || actorLinkedCas?.profile?.presidentId || actorLinkedCas?.profile?.associationId ||
              (actorLinkedCas?.profile?.role === "Presidente" ? actorLinkedCas._id : "")
          : "";
    const casCanCreateCas = actorRole === "CAS" && getPagePermission({ ...actor.profile, role: actorRole }, "cas").edit;
    const casCanCreateGvp = actorRole === "CAS" && getPagePermission({ ...actor.profile, role: actorRole }, "gvp").edit;
    const gvpCanCreateGvp = actorRole === "GVP" && getPagePermission({ ...actor.profile, role: actorRole }, "gvp").edit;
    const canManage = (record) => {
      if (actorRole === "Admin") return true;
      if (record.role === 'SM' && record.id !== actor._id) return record.presidentId === actorPresidentId && (actorRole === 'Presidente' || getPagePermission({...actor.profile,role:actorRole},'sm').edit);
      if (actorRole === 'SM') return record.id !== actor._id && record.presidentId === actorPresidentId && Boolean(getPagePermission({...actor.profile,role:actorRole},({CAS:'cas',GVP:'gvp',SM:'sm'})[record.role]).edit);
      if (actorRole === "Presidente") {
        return ["CAS", "GVP"].includes(record.role) && record.presidentId === actorPresidentId;
      }

      if (actorRole === "CAS") {
        return (
          (casCanCreateGvp &&
            record.role === "GVP" &&
            record.presidentId === actorPresidentId) ||
          (casCanCreateCas &&
            record.role === "CAS" &&
            record.id !== actor._id &&
            record.presidentId === actorPresidentId)
        );
      }

      if (actorRole === "GVP") {
        return gvpCanCreateGvp && record.role === "GVP" &&
          record.presidentId === actorPresidentId;
      }

      return false;
    };

    if (!["Admin", "Presidente", "CAS", "GVP", "SM"].includes(actorRole)) {
      throw new Meteor.Error("not-authorized", "Non puoi gestire gli utenti.");
    }

    const retainedIds = [];
    const createdUsers = [];
    for (const record of records) {
      check(record.username, String);
      if (!["Admin", "Presidente", "CAS", "GVP", "SM"].includes(record.role)) throw new Meteor.Error("invalid-role", "Ruolo non valido.");
      let account = record.id
        ? await Meteor.users.findOneAsync(record.id)
        : null;
      if (account?.presidentHandover) throw new Meteor.Error('president-change-pending', 'Il passaggio di presidenza è in corso. Riprova tra qualche secondo.');
      if (account && account.profile?.role !== 'Presidente' && record.role === 'Presidente') throw new Meteor.Error('president-handover-required', 'Il ruolo è cambiato. Ricarica la pagina: il nuovo presidente si sceglie soltanto con Cambia presidente.');
      const username = account ? record.username : formatUserName(record.username);
      if (isProtectedPresidentAccount(account) && record.role !== "Presidente") {
        throw new Meteor.Error("protected-president", "L'account del Presidente non può cambiare ruolo o essere eliminato.");
      }
      const isDelegatedCasRecord = ["CAS", "SM"].includes(actorRole) &&
        (account ? account.profile?.role === "CAS" : record.role === "CAS");
      const isDelegatedGvpRecord = ["Presidente", "CAS", "GVP", "SM"].includes(actorRole) &&
        (account ? account.profile?.role === "GVP" : record.role === "GVP");
      const requestedGvpCasIds = Array.isArray(record.casIds)
        ? record.casIds
        : record.casId || record.associationId ? [record.casId || record.associationId] : [];
      const delegatedGvpCasIds = [];
      if (isDelegatedGvpRecord) {
        for (const casId of [...new Set(requestedGvpCasIds.filter(Boolean))]) {
          const delegatedCas = await Meteor.users.findOneAsync(casId);
          const delegatedCasPresidentId = delegatedCas?.profile?.role === "Presidente"
            ? (delegatedCas.profile.presidentId || delegatedCas._id)
            : delegatedCas?.profile?.presidentId || delegatedCas?.profile?.associationId || "";
          if (["Presidente", "CAS"].includes(delegatedCas?.profile?.role) && delegatedCasPresidentId === actorPresidentId) {
            delegatedGvpCasIds.push(casId);
          }
        }
      }
      const delegatedGvpCasId = delegatedGvpCasIds[0] || "";

      // La pubblicazione include anche il gestore e altri utenti di contesto.
      // Non devono essere riscritti durante la sincronizzazione della squadra.
      if (account && !canManage(userView(account))) {
        retainedIds.push(account._id);
        continue;
      }

      // 1234 rimane disponibile per l'assegnazione della password temporanea:
      // il titolare dovrà sceglierne una personale al primo accesso.
      if (record.password && record.password !== '1234') {
        const passwordError = getLoginPasswordError(record.password);
        if (passwordError) throw new Meteor.Error('invalid-password', passwordError);
      }

      const profile = {
        role: isDelegatedCasRecord ? "CAS" : isDelegatedGvpRecord ? "GVP" : record.role,
        presidentId: account?.profile?.role === "Presidente" ? account.profile.presidentId || account._id : isDelegatedCasRecord || isDelegatedGvpRecord ? actorPresidentId : record.presidentId || "",
        casId: isDelegatedCasRecord ? "" : isDelegatedGvpRecord ? delegatedGvpCasId : record.casId || "",
        casIds: isDelegatedCasRecord ? [] : isDelegatedGvpRecord
          ? delegatedGvpCasIds
          : record.casIds ?? account?.profile?.casIds ?? [],
        associationId: isDelegatedCasRecord
          ? actorPresidentId
          : isDelegatedGvpRecord
            ? delegatedGvpCasId
          : record.associationId || "",
        hospitalId: record.hospitalId || "",
        departmentId: record.departmentId || "",
        firstName: record.firstName ?? account?.profile?.firstName ?? "",
        lastName: record.lastName ?? account?.profile?.lastName ?? "",
        email: record.email ?? account?.profile?.email ?? "",
        phone: record.phone ?? account?.profile?.phone ?? "",
        hospitalAssignments:
          record.hospitalAssignments ?? account?.profile?.hospitalAssignments ?? [],
        disabled: record.disabled ?? account?.profile?.disabled ?? false,
        canInsertCas: ["CAS", "SM"].includes(actorRole)
          ? account?.profile?.canInsertCas ?? false
          : record.canInsertCas ?? account?.profile?.canInsertCas ?? false,
        canInsertGvp: actorRole === "GVP" || isDelegatedCasRecord
          ? account?.profile?.canInsertGvp ?? false
          : record.canInsertGvp ?? account?.profile?.canInsertGvp ?? false,
        isSecretary: ["CAS", "SM"].includes(actorRole)
          ? account?.profile?.isSecretary ?? false
          : record.isSecretary ?? account?.profile?.isSecretary ?? false,
        casMembership: actorRole === "Admin" && record.role === "Presidente"
          ? String(record.casMembership || "").trim()
          : account?.profile?.casMembership ?? "",
      };

      if (record.role === 'SM') {
        Object.assign(profile,{hospitalAssignments:[],hospitalId:'',departmentId:'',casId:'',casIds:[],associationId:'',isSecretary:false,canInsertCas:false,canInsertGvp:false});
        if (!account || account.profile?.role !== 'SM') profile.pagePermissions = {};
      }
      if (!account) {
        const canCreateCas = casCanCreateCas && record.role === "CAS" && record.presidentId === actorPresidentId;
        if (!canManage(record) && !canCreateCas) {
          throw new Meteor.Error("not-authorized", "Utente fuori dalla tua squadra.");
        }
        if (!record.password) {
          throw new Meteor.Error("password-required", "Password obbligatoria.");
        }
        if (await Accounts.findUserByUsername(username, { fields: { _id: 1 } })) {
          throw new Meteor.Error("username-exists", "Nome utente già in uso. Scegli un nome utente diverso.");
        }
        const newId = await Accounts.createUserAsync({
          username,
          password: record.password,
          profile,
        });
        retainedIds.push(newId);
        createdUsers.push({ temporaryId: record.id || '', id: newId });
        continue;
      }

      if (username !== account.username) throw new Meteor.Error("username-locked", "Il nome utente non è modificabile.");
      const changed =
        hasUserProfileChanges(account, username, profile) ||
        Boolean(record.password);
      if (changed) {
        if (!canManage(record)) {
          throw new Meteor.Error("not-authorized", "Utente fuori dalla tua squadra.");
        }
        const updated = await Meteor.users.updateAsync({ _id: account._id, 'profile.role': account.profile.role, presidentHandover: { $exists: false } }, buildUserProfileUpdate(username, profile));
        if (updated !== 1) throw new Meteor.Error('user-conflict', 'L’utente è stato aggiornato. Ricarica la pagina prima di salvare.');
        if (record.password) {
          await Accounts.setPasswordAsync(account._id, record.password, {
            logout: false,
          });
        }
      }
      retainedIds.push(account._id);
    }

    const removedUsers = await Meteor.users
      .find({ _id: { $nin: retainedIds } })
      .fetchAsync();
    for (const removedUser of removedUsers) {
      if (!isProtectedPresidentAccount(removedUser) && removedUser.profile?.role !== "Admin" && canManage(userView(removedUser))) {
        await Meteor.users.removeAsync({ _id: removedUser._id, 'profile.role': removedUser.profile.role, presidentHandover: { $exists: false } });
      }
    }
    return { createdUsers };
  },
}));

registerHlcMethods({
  'hlc.changePresident': createPresidentHandoverMethod({ Meteor, check,
    getMongo: () => MongoInternals.defaultRemoteCollectionDriver().mongo,
    standaloneHandover: standalonePresidentHandover,
    isImpersonating: connectionId => impersonationConnectionTokens.has(connectionId),
  }),
  'hlc.updateCasPresidentDetails': createCasPresidentDetailsMethod({
    Meteor, check, requireUser, getPagePermission, getActorPresidentId, HospitalsCollection, emailPattern,
  }),
  'hlc.assignDoctorsFromCasDepartments': createCasDoctorAssignmentMethod({
    Meteor, check, requireUser, getPagePermission, getActorPresidentId, HospitalsCollection, DoctorsCollection,
  }),
});

const patientNotificationEmails=createPatientNotificationEmails({collection:PatientNotificationEmailQueueCollection,
  getRecipient:id=>Meteor.users.findOneAsync(id,{fields:{profile:1}}),organizationOf:getActorPresidentId,sendEmail:sendNotificationEmail,
  systemNotificationExists:async job=>Boolean(await NotificationsCollection.findOneAsync({_id:job.notificationId,recipientId:job.recipientId}))});
async function queueSystemNotificationEmail(notification){await patientNotificationEmails.enqueueSystem(notification);await NotificationsCollection.updateAsync(notification._id,{$set:{emailDeliveryPending:false}});}
async function drainNotificationEmails(){
  const pending=await NotificationsCollection.find({emailDeliveryPending:true},{limit:50}).fetchAsync();
  for(const notification of pending)await queueSystemNotificationEmail(notification);
  await patientNotificationEmails.drain();
}
Meteor.startup(()=>{void drainNotificationEmails().catch(()=>console.error('Coda email notifiche non disponibile.'));Meteor.setInterval(()=>{void drainNotificationEmails().catch(()=>console.error('Coda email notifiche non disponibile.'));},60000);});
registerPatientBackups({PatientsCollection,NotificationsCollection,getActorPresidentId,notificationEmails:patientNotificationEmails,
  getMongoDb:()=>MongoInternals.defaultRemoteCollectionDriver().mongo.db,
  guardMethods:methods=>accountPolicy.guardMethods(softwareAccess.guardMethods(ministryServants.guardMethods(methods))),
  isImpersonating:connectionId=>impersonationConnectionTokens.has(connectionId)});

const ensurePerformanceIndexes = async () => {
  await Promise.all([
    PatientNotificationEmailQueueCollection.rawCollection().createIndex({status:1,availableAt:1}),
    NotificationsCollection.rawCollection().createIndex({emailDeliveryPending:1}),
    PatientsCollection.rawCollection().createIndex({ presidentId: 1, status: 1, lastName: 1 }),
    PatientsCollection.rawCollection().createIndex({ presidentId: 1, casId: 1, status: 1 }),
    PatientsCollection.rawCollection().createIndex({ presidentId: 1, casIds: 1, status: 1 }),
    PatientsCollection.rawCollection().createIndex({ presidentId: 1, gvpIds: 1, status: 1 }),
    PatientsCollection.rawCollection().createIndex({ presidentId: 1, admissionDate: 1 }),
    HospitalsCollection.rawCollection().createIndex({ presidentId: 1 }),
    DepartmentsCollection.rawCollection().createIndex({ presidentId: 1, name: 1 }),
    DoctorsCollection.rawCollection().createIndex({ presidentId: 1, lastName: 1, firstName: 1 }),
    HospitalityOffersCollection.rawCollection().createIndex({ presidentId: 1, hostName: 1 }),
    PresentationsCollection.rawCollection().createIndex({ presidentId: 1, presentationDate: -1 }),
    AnnualReportsCollection.rawCollection().createIndex({ presidentId: 1, year: -1 }, { unique: true }),
    EventsCollection.rawCollection().createIndex({ presidentId: 1, createdBy: 1, startsAt: 1 }),
    EventsCollection.rawCollection().createIndex({ presidentId: 1, "invitees.userId": 1, startsAt: 1 }),
    NotificationsCollection.rawCollection().createIndex({ recipientId: 1, readAt: 1, createdAt: -1 }),
    NotificationsCollection.rawCollection().createIndex({ recipientId: 1, createdAt: -1 }),
    SupportRequestsCollection.rawCollection().createIndex({ createdBy: 1, createdAt: -1 }),
    UsefulFilesCollection.rawCollection().createIndex({ presidentId: 1, createdAt: -1 }),
    AbsencesCollection.rawCollection().createIndex({ userId: 1, startDate: 1, endDate: 1 }),
    LoginMessagesCollection.rawCollection().createIndex({ startDate: 1, endDate: 1 }),
    LoginMessagesCollection.rawCollection().createIndex({ startDate: 1, createdAt: 1 }),
    Meteor.users.rawCollection().createIndex({ "profile.presidentId": 1, "profile.role": 1 }),
    Meteor.users.rawCollection().createIndex({ "profile.associationId": 1, "profile.role": 1 }),
  ]);
};

const runServerMaintenance = async () => {
  // La manutenzione server non modifica l'archivio pazienti.
  await ensurePerformanceIndexes();
  await initializeWebPush();
  const adminUsername = formatUserName(
    process.env.HLC_ADMIN_USERNAME || "marco.mattiazzo",
  );
  const existingAdmin = await Accounts.findUserByUsername(adminUsername);

  if (!existingAdmin) {
    if (Meteor.isProduction && !process.env.HLC_ADMIN_PASSWORD) {
      throw new Error(
        "In produzione devi configurare la variabile HLC_ADMIN_PASSWORD.",
      );
    }
    const password = process.env.HLC_ADMIN_PASSWORD || "1234";
    await Accounts.createUserAsync({
      username: adminUsername,
      password,
      profile: {
        role: "Admin",
        presidentId: "",
        casId: "",
        associationId: "",
        hospitalId: "",
        departmentId: "",
      },
    });

    if (!process.env.HLC_ADMIN_PASSWORD) {
      console.warn(
        "HLC_ADMIN_PASSWORD non configurata: viene usata la password di sviluppo predefinita.",
      );
    }
  }

  // Keep this function referenced during development for easy server-side inspection.
  void userView;
};

Meteor.startup(async () => {
  const recoverPresidentChanges = () => standalonePresidentHandover.recoverPending().catch(() => {
    console.error('Un passaggio di presidenza attende il completamento. Verrà ritentato automaticamente.');
  });
  await recoverPresidentChanges();
  Meteor.setInterval(recoverPresidentChanges, 15000);
  for (const update of SOFTWARE_UPDATES) {
    await SoftwareUpdatesCollection.upsertAsync(update.version, { $setOnInsert: { ...update, approved: false } });
  }
  runServerMaintenance().catch((error) => {
    console.error("Manutenzione iniziale non riuscita.", error);
  });
});

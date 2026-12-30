import { Mongo } from 'meteor/mongo';
import { Meteor } from 'meteor/meteor';

export const LinksCollection = new Mongo.Collection('links');

export const HospitalsCollection = new Mongo.Collection("hospitals");
export const DepartmentsCollection = new Mongo.Collection("departments");
export const DoctorsCollection = new Mongo.Collection("doctors");
// Sul dispositivo i pazienti esistono soltanto in memoria: la persistenza è cifrata in IndexedDB.
// La collezione server resta disponibile esclusivamente per migrare i dati preesistenti.
export const PatientsCollection = new Mongo.Collection(Meteor.isClient ? null : "patients");
export const PatientReportDataCollection = new Mongo.Collection(Meteor.isClient ? null : "patientReportData");
export const HospitalityOffersCollection = new Mongo.Collection("hospitalityOffers");
export const PresentationsCollection = new Mongo.Collection("presentations");
export const AnnualReportsCollection = new Mongo.Collection("annualReports");
export const EventsCollection = new Mongo.Collection("events");
export const SupportRequestsCollection = new Mongo.Collection("supportRequests");
export const NotificationsCollection = new Mongo.Collection("notifications");
export const PatientNotificationsCollection = new Mongo.Collection(null);
export const SoftwareUpdatesCollection = new Mongo.Collection("softwareUpdates");
export const SoftwareUpdateReadsCollection = new Mongo.Collection("softwareUpdateReads");
export const UsefulFilesCollection = new Mongo.Collection("usefulFiles");
export const AbsencesCollection = new Mongo.Collection("absences");
export const AccessLogsCollection = new Mongo.Collection("accessLogs");
export const LoginMessagesCollection = new Mongo.Collection("loginMessages");
export const LoginMessageReadsCollection = new Mongo.Collection("loginMessageReads");
export const SoftwareAccessCollection = new Mongo.Collection("softwareAccess");
export const PushSubscriptionsCollection = new Mongo.Collection("pushSubscriptions");
export const PushSettingsCollection = new Mongo.Collection("pushSettings");
export const EmailSettingsCollection = new Mongo.Collection("emailSettings");
export const PatientNotificationEmailQueueCollection = new Mongo.Collection("patientNotificationEmailQueue");

const {describe,it}=require('node:test');
const path=require('node:path'),{pathToFileURL}=require('node:url');
global.describe=describe;global.it=it;
require('./runPatientBackups.cjs');
require('./userCreation.cjs');
require('./patientNotes.cjs');
require('./softwareAccess.cjs');
require('./casProfileFields.cjs');
require('./doctorAssignments.cjs');
require('./presidentHandover.cjs');
require('./presidentHandoverStandalone.cjs');
require('./presidentHandoverAudit.cjs');
require('./presidentHandoverDialog.cjs');
require('./gvpSimplified.cjs');
require('./loginMessages.cjs');
require('./patientNotificationEmails.cjs');
require('./notificationLinks.cjs');
(async()=>{
  for(const name of ['patientPrivacy','patientFollowUp','activityReports','patientPhoneContacts','gvpPatientPhones','patientTransferRecovery',
    'patientStatusConfirmation','patientAssignmentUsers','gvpPatientCalendar','userProfilePermissions','calendarPatientDates','annualReport'])
    await import(pathToFileURL(path.join(__dirname,name+'.test.js')));
})().catch(error=>{console.error(error);process.exitCode=1;});

require('./browserStartup.cjs');

require('./accountPolicy.cjs');
require('./profileFeedback.cjs');

require('./loginPassword.cjs');

require('./passwordVisibility.cjs');

require('./crossDeviceStartup.cjs');

require('./ministryServants.cjs');

require('./doctorExcelImport.cjs');
require('./doctorImportDraft.cjs');

require('./casDoctorAssignments.cjs');

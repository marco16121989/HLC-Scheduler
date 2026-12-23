require('./patientBackups.cjs');
require('./patientBackupClient.cjs');
require('./patientBackupServer.cjs');
require('./patientBackupBuild.cjs');
require('./patientBackupPasswords.cjs');
require('./passwordFeedback.cjs');
require('./patientBackupFlows.cjs');
require('./patientBackupDevice.cjs');
if(process.env.HLC_TEST_MONGOD && process.env.HLC_TEST_MONGODB_DRIVER)require('./patientBackupMongo.cjs');

require('./patientMerge.cjs');

require('./backupPagePermissions.cjs');

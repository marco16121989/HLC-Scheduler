import { Home } from './Home.js';
import { PatientBackups } from '../patient-backup/PatientBackups.js';
import { PatientSavingDialog } from '../patient-backup/PatientSavingDialog.js';

export default function Workspace(props) {
  return <><Home {...props} /><PatientBackups /><PatientSavingDialog /></>;
}

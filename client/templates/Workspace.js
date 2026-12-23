import { Home } from './Home.js';
import { PatientBackups } from '../patient-backup/PatientBackups.js';
import { PatientSavingDialog } from '../patient-backup/PatientSavingDialog.js';

export default function Workspace(props) {
  if (props.user?.role === 'SM') return <Home {...props} />;
  return <><Home {...props} /><PatientBackups /><PatientSavingDialog /></>;
}

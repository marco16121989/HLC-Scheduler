import { casAssignments, casDoctorChanges, departmentIdsForCas } from '../imports/api/casDepartmentDoctors.js';
// L'associazione viene invocata esplicitamente dopo la conferma nel salvataggio del CAS.
export function createCasDoctorAssignmentMethod({ Meteor, check, requireUser, getPagePermission, getActorPresidentId, HospitalsCollection, DoctorsCollection }) {
  return async function assignDoctorsFromCasDepartments(casUserId, synchronization) {
    requireUser(this);
    check(casUserId, String);
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    const presidentId = actor && await getActorPresidentId(actor);
    const canManage = role === 'Presidente' ||
      (['CAS', 'SM'].includes(role) && getPagePermission(actor.profile, 'cas').edit);
    if (!canManage || !presidentId || actor.profile.disabled) {
      throw new Meteor.Error('not-authorized', 'Non puoi associare i medici a questo membro CAS.');
    }
    const member = casUserId === actor._id ? actor : await Meteor.users.findOneAsync({
      _id: casUserId, 'profile.role': { $in: ['Presidente', 'CAS'] },
      $or: [{ 'profile.presidentId': presidentId }, { 'profile.associationId': presidentId }, { _id: presidentId, 'profile.role': 'Presidente' }],
    });
    if (!member || !['Presidente', 'CAS'].includes(member.profile?.role)) throw new Meteor.Error('not-authorized', 'CAS non disponibile.');
    const profile = member.profile;
    const assignments = Array.isArray(profile.hospitalAssignments) ? profile.hospitalAssignments
      : profile.hospitalId ? [{ hospitalId: profile.hospitalId, departmentIds: profile.departmentId ? [profile.departmentId] : [] }] : [];
    const hospitals = await HospitalsCollection.find({ presidentId }, { fields: { departments: 1 } }).fetchAsync();
    if (synchronization !== undefined) {
      check(synchronization, { previousAssignments: [Object], expectedAssignments: [Object] });
      for (const row of [...synchronization.previousAssignments, ...synchronization.expectedAssignments]) { check(row.hospitalId, String); check(row.departmentIds, [String]); }
      if (member.presidentHandover) throw new Meteor.Error('president-change-pending', 'Il passaggio di presidenza è in corso. Riprova tra qualche secondo.');
      if (JSON.stringify(casAssignments(assignments)) !== JSON.stringify(casAssignments(synchronization.expectedAssignments))) throw new Meteor.Error('assignments-changed', 'I reparti sono cambiati. Riapri la scheda e conferma nuovamente l’aggiornamento dei medici.');
      const doctors = await DoctorsCollection.find({ presidentId }, { fields: { departmentIds: 1, casIds: 1 } }).fetchAsync();
      const changes = casDoctorChanges({ casId: casUserId, previous: synchronization.previousAssignments, next: assignments, hospitals, doctors });
      const nextDepartments = departmentIdsForCas(assignments, hospitals);
      if (changes.add.length) {
        const selector = { presidentId, _id: { $in: changes.add }, departmentIds: { $in: nextDepartments } };
        await DoctorsCollection.updateAsync({ ...selector, casIds: null }, { $set: { casIds: [] } }, { multi: true });
        await DoctorsCollection.updateAsync(selector, { $addToSet: { casIds: casUserId } }, { multi: true });
      }
      if (changes.remove.length) await DoctorsCollection.updateAsync({ presidentId, _id: { $in: changes.remove }, departmentIds: { $nin: nextDepartments } }, { $pull: { casIds: casUserId } }, { multi: true });
      return true;
    }
    const selectedDepartments = new Set();
    for (const assignment of assignments) {
      check(assignment.hospitalId, String);
      check(assignment.departmentIds, [String]);
      const hospital = hospitals.find(item => item._id === assignment.hospitalId);
      if (!hospital) continue;
      const departments = hospital.departments || [];
      // Nell'anagrafica CAS un ospedale senza reparti specifici indica l'intera struttura.
      for (const department of departments) {
        if (!assignment.departmentIds.length || assignment.departmentIds.includes(department.id)) selectedDepartments.add(department.id);
      }
    }
    if (!selectedDepartments.size) return true;
    const selector = { presidentId, departmentIds: { $in: [...selectedDepartments] } };
    // I vecchi record senza casIds (o con null) non hanno assegnazioni da sostituire.
    // Ogni update resta circoscritto all'organizzazione e ai reparti appena verificati.
    await DoctorsCollection.updateAsync({ ...selector, casIds: null }, { $set: { casIds: [] } }, { multi: true });
    await DoctorsCollection.updateAsync(selector, { $addToSet: { casIds: casUserId } }, { multi: true });
    return true;
  };
}

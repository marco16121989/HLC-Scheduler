// L'associazione viene invocata esplicitamente dopo la conferma nel salvataggio del CAS.
export function createCasDoctorAssignmentMethod({ Meteor, check, requireUser, getPagePermission, getActorPresidentId, HospitalsCollection, DoctorsCollection }) {
  return async function assignDoctorsFromCasDepartments(casUserId) {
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

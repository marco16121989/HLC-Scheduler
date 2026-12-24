export function createCasPresidentDetailsMethod({ Meteor, check, requireUser, getPagePermission, getActorPresidentId, HospitalsCollection, emailPattern }) {
  return async function updateCasPresidentDetails(presidentId, data) {
    requireUser(this);
    check(presidentId, String);
    check(data, { firstName: String, lastName: String, email: String, phone: String, hospitalAssignments: [Object] });
    const actor = await Meteor.users.findOneAsync(this.userId);
    const role = actor?.profile?.role;
    const allowed = role === 'Presidente' || (['CAS', 'SM'].includes(role) && getPagePermission(actor.profile, 'cas').edit);
    if (!allowed || actor.profile.disabled) {
      throw new Meteor.Error('not-authorized', 'Non puoi modificare questo presidente.');
    }
    const president = await Meteor.users.findOneAsync(presidentId);
    if (president?.presidentHandover) throw new Meteor.Error('president-change-pending', 'Il passaggio di presidenza è in corso. Riprova tra qualche secondo.');
    const organizationId = await getActorPresidentId(actor);
    if (president?.profile?.role !== 'Presidente' || !organizationId || await getActorPresidentId(president) !== organizationId) throw new Meteor.Error('not-authorized', 'Presidente non disponibile.');
    const email = data.email.trim().toLowerCase();
    if (email && !emailPattern.test(email)) throw new Meteor.Error('invalid-email', 'Inserisci un indirizzo email valido.');
    if (!email && president.profile.emailNotifications) throw new Meteor.Error('email-required', 'Le notifiche email sono attive: inserisci un indirizzo email.');
    const hospitals = await HospitalsCollection.find({ presidentId: organizationId }).fetchAsync();
    const hospitalAssignments = data.hospitalAssignments.map(assignment => {
      check(assignment.hospitalId, String);
      check(assignment.departmentIds, [String]);
      const hospital = hospitals.find(item => item._id === assignment.hospitalId);
      if (!hospital) throw new Meteor.Error('invalid-hospital', 'Ospedale non disponibile per questo CAS.');
      return { hospitalId: hospital._id, departmentIds: [...new Set(assignment.departmentIds)].filter(id => hospital.departments?.some(department => department.id === id)) };
    });
    const first = hospitalAssignments[0];
    // La delega riguarda anagrafica e reparti; ruolo, credenziali e permessi restano del presidente.
    const updated = await Meteor.users.updateAsync({ _id: presidentId, 'profile.role': 'Presidente', presidentHandover: { $exists: false } }, { $set: {
      'profile.firstName': data.firstName.trim(), 'profile.lastName': data.lastName.trim(),
      'profile.email': email, 'profile.phone': data.phone.trim(),
      'profile.hospitalAssignments': hospitalAssignments,
      'profile.hospitalId': first?.hospitalId || '', 'profile.departmentId': first?.departmentIds[0] || '',
    } });
    if (updated !== 1) throw new Meteor.Error('president-change-pending', 'Il presidente è stato aggiornato. Ricarica la pagina prima di salvare.');
    return true;
  };
}

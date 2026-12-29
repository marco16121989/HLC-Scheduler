// Il ruolo amministrativo riceve esclusivamente dati delle sezioni autorizzate.
export function createMinistryServantPolicy({ Meteor, getPagePermission, collections }) {
  const denied = () => new Meteor.Error('not-authorized', 'Non hai il permesso di accedere a questa sezione.');
  const pageForKind = { hospitals: 'hospitals', departments: 'departments', doctors: 'doctors', presentations: 'presentations', hospitality: 'hospitality' };
  const operations = {
    'hlc.importDepartments': ['departments', 'edit'], 'hlc.importDoctors': ['doctors-import', 'edit'],
    'hlc.uploadUsefulFile': ['useful-files', 'edit'], 'hlc.deleteUsefulFile': ['useful-files', 'edit'],
    'hlc.getUsefulFileData': ['useful-files', 'view'], 'hlc.createUsefulFileDownload': ['useful-files', 'view'],
    'hlc.addDoctorOperationalNote': ['doctors', 'edit'], 'hlc.deleteDoctorOperationalNote': ['doctors', 'edit'],
    'hlc.createEvent': ['events', 'edit'], 'hlc.deleteEvent': ['events', 'edit'], 'hlc.respondToEvent': ['events', 'view'],
    'hlc.updatePagePermissions': ['permissions', 'edit'], 'hlc.updateRolePagePermissions': ['permissions', 'edit'],
    'hlc.markNotificationAsRead': ['events', 'view'], 'hlc.markNotificationAsUnread': ['events', 'view'],
    'hlc.markAllNotificationsAsRead': ['events', 'view'],
  };
  const accountMethods = new Set(['hlc.readLoginMessage', 'hlc.trackAccess', 'hlc.savePushSubscription', 'hlc.removePushSubscription', 'hlc.getImpersonationStatus', 'hlc.stopImpersonation']);
  const can = (user, page, action = 'view') => Boolean(getPagePermission({ ...user.profile, role: 'SM' }, page)[action]);
  async function getActor(userId) { return userId && Meteor.users.findOneAsync(userId, { fields: { profile: 1 } }); }

  function guardMethods(methods) {
    return Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, async function (...args) {
      const actor = await getActor(this.userId);
      if (actor?.profile?.role === 'SM') {
        if (actor.profile.disabled || !actor.profile.presidentId) throw denied();
        let allowed = accountMethods.has(name);
        if (['hlc.applyRecordChanges', 'hlc.replaceRecords'].includes(name)) allowed = can(actor, pageForKind[args[0]], 'edit');
        else if (name === 'hlc.syncUsers') allowed = ['cas', 'gvp', 'sm'].some(page => can(actor, page, 'edit'));
        else if (['hlc.updateCasHospitalAssignments', 'hlc.updateCasPresidentDetails', 'hlc.assignDoctorsFromCasDepartments'].includes(name)) allowed = can(actor, 'cas', 'edit');
        else if (operations[name]) allowed = can(actor, ...operations[name]);
        if (!allowed) throw denied();
      }
      return method.apply(this, args);
    }]));
  }

  function administrativeData(actor, resources = []) {
    if (!Array.isArray(resources) || resources.some(value => typeof value !== 'string')) throw denied();
    const presidentId = actor.profile.presidentId;
    if (!presidentId) return [];
    const requested = new Set(resources), cursors = [];
    const any = (...pages) => pages.some(page => can(actor, page));
    if (requested.has('users') && any('cas', 'gvp', 'sm', 'permissions', 'events', 'doctors', 'hospitals', 'doctors-import')) {
      const roles = ['CAS'];
      if (any('gvp', 'permissions', 'events')) roles.push('GVP');
      if (any('sm', 'permissions', 'events')) roles.push('SM');
      const fields = { username: 1, 'profile.role': 1, 'profile.firstName': 1, 'profile.lastName': 1, 'profile.presidentId': 1,
        'profile.associationId': 1, 'profile.casId': 1, 'profile.casIds': 1, 'profile.email': 1, 'profile.phone': 1,
        'profile.disabled': 1, 'profile.isSecretary': 1, 'profile.hospitalAssignments': 1, 'profile.hospitalId': 1, 'profile.departmentId': 1 };
      if (can(actor, 'permissions')) fields['profile.pagePermissions'] = 1;
      cursors.push(Meteor.users.find({ $or: [{ _id: actor._id }, { "profile.role": "Presidente", $or: [{ _id: presidentId }, { "profile.presidentId": presidentId }] }, {
        'profile.role': { $in: roles }, $or: [{ 'profile.presidentId': presidentId }, { 'profile.associationId': presidentId }],
      }] }, { fields }));
    }
    if (requested.has('hospitals') && any('hospitals', 'departments', 'doctors', 'doctors-import', 'cas', 'gvp')) cursors.push(collections.HospitalsCollection.find({ presidentId }));
    if (requested.has('departments') && any('departments', 'hospitals', 'doctors', 'doctors-import')) cursors.push(collections.DepartmentsCollection.find({ presidentId }));
    if (requested.has('doctors') && any('doctors', 'hospitals', 'doctors-import', 'cas')) cursors.push(collections.DoctorsCollection.find({ presidentId }));
    if (requested.has('presentations') && can(actor, 'presentations')) cursors.push(collections.PresentationsCollection.find({ presidentId }));
    if (requested.has('hospitality') && can(actor, 'hospitality')) cursors.push(collections.HospitalityOffersCollection.find({ presidentId }));
    if (requested.has('files') && can(actor, 'useful-files')) cursors.push(collections.UsefulFilesCollection.find({ presidentId }, { fields: { dataUrl: 0 } }));
    return cursors;
  }

  function guardPublication(name, publish) {
    return async function (...args) {
      const actor = await getActor(this.userId);
      if (!actor) return publish.apply(this, args);
      const fingerprint = profile => JSON.stringify([profile?.role, profile?.disabled, profile?.presidentId, profile?.associationId, profile?.pagePermissions]);
      const before = fingerprint(actor.profile);
      let observer, stopped = false;
      this.onStop(() => { stopped = true; void observer?.stop(); });
      const changed = fields => {
        if ((actor.profile.role === 'SM' || fields.profile?.role === 'SM') && fingerprint(fields.profile) !== before) this.stop();
      };
      observer = await Meteor.users.find({ _id: actor._id }, { fields: { profile: 1 } }).observeChangesAsync({ added: (_id, fields) => changed(fields), changed: (_id, fields) => changed(fields) });
      if (stopped) { await observer.stop(); return; }
      if (actor.profile?.role !== 'SM') return publish.apply(this, args);
      if (actor.profile.disabled || !actor.profile.presidentId) throw denied();
      if (name === 'hlc-login-messages') return publish.apply(this, args);
      if (name === 'hlc-data') return administrativeData(actor, args[0]);
      if (name === 'hlc-events' && can(actor, 'events')) return publish.apply(this, args);
      if (name === 'hlc-notifications' && can(actor, 'events')) return collections.NotificationsCollection.find({ recipientId: actor._id, type: 'event-invitation' });
      return this.ready();
    };
  }
  return { guardMethods, guardPublication };
}

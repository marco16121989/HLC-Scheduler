// L'identità del CAS resta stabile quando cambia la persona che lo presiede.
// Per gli archivi precedenti coincide con l'identificativo del primo presidente.
export function getCasOrganizationId(user, users = []) {
  const profile = user?.profile || user || {};
  if (profile.presidentId) return profile.presidentId;
  if (profile.role === 'Presidente') return user?._id || user?.id || '';
  if (['CAS', 'SM'].includes(profile.role)) return profile.associationId || '';
  if (profile.role === 'GVP') {
    const linkedIds = [...(Array.isArray(profile.casIds) ? profile.casIds : []), profile.casId, profile.associationId].filter(Boolean);
    for (const id of linkedIds) {
      const member = users.find(candidate => (candidate._id || candidate.id) === id);
      if (['Presidente', 'CAS'].includes((member?.profile || member)?.role)) return getCasOrganizationId(member);
    }
  }
  return '';
}

export const casPresidentSelector = organizationId => ({
  'profile.role': 'Presidente',
  $or: [{ _id: organizationId }, { 'profile.presidentId': organizationId }],
});

export async function findCasPresident(Meteor, organizationId) {
  if (!organizationId) return null;
  const options = { fields: { username: 1, profile: 1 } };
  const original = await Meteor.users.findOneAsync(organizationId, options);
  if (original?.profile?.role === 'Presidente' && getCasOrganizationId(original) === organizationId) return original;
  return Meteor.users.findOneAsync(casPresidentSelector(organizationId), options);
}

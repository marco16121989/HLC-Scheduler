export const getGvpUsersSelector = (actorId, presidentId, canViewPermissions, canViewGvp = false) => ({
  $or: [
    { _id: actorId },
    // Il Presidente può coprire reparti, esattamente come gli altri CAS.
    { _id: presidentId },
    ...(canViewGvp ? [{ 'profile.role': 'GVP', 'profile.presidentId': presidentId }, { 'profile.role': 'GVP', 'profile.associationId': presidentId }] : []),
    ...(canViewPermissions
      ? [{ "profile.presidentId": presidentId }, { "profile.associationId": presidentId }]
      : [
          { "profile.role": { $in: ["Presidente", "CAS"] }, "profile.presidentId": presidentId },
          { "profile.role": { $in: ["Presidente", "CAS"] }, "profile.associationId": presidentId },
        ]),
  ],
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { getGvpMorePages, gvpViewAllowed } = require('../imports/api/gvpNavigation.js');
const { getGvpOverviewPatients } = require('../imports/api/gvpPatientOverview.js');
const user = { id: 'g', role: 'GVP', presidentId: 'p' };

test('GVP Altro includes all allowed secondary pages and hides revoked pages and clinical backup administration', () => {
  const configured = { ...user, pagePermissions: { events: { view: false }, hospitals: { view: false }, departments: { view: true }, cas: { view: true }, sm: { view: true }, permissions: { view: true }, 'patient-gvp-sharing': { view: true } } };
  const ids = getGvpMorePages(configured).map(([id]) => id);
  for (const id of ['doctors', 'departments', 'cas', 'sm', 'permissions', 'patient-gvp-sharing', 'settings', 'manual']) assert.ok(ids.includes(id), id);
  for (const id of ['patients', 'donations', 'calendar', 'profile', 'events', 'hospitals', 'backups']) assert.ok(!ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length); assert.equal(gvpViewAllowed(configured, 'events'), false);
  assert.equal(gvpViewAllowed(configured, 'gvp-more'), true); assert.deepEqual(getGvpMorePages({ role: 'CAS' }), []);
});

test('simplified GVP patient overview cannot expose unassigned, foreign or follow-up patients and masks closed identities', () => {
  const patients = [
    { id: 'assigned', presidentId: 'p', gvpIds: ['g'], firstName: 'Test', lastName: 'Fittizio', status: 'Ricoverato' },
    { id: 'unassigned', presidentId: 'p', gvpIds: ['other'], firstName: 'Never visible' },
    { id: 'foreign', presidentId: 'q', gvpIds: ['g'], firstName: 'Never visible' },
    { id: 'closed', presidentId: 'p', gvpId: 'g', firstName: 'Originale', lastName: 'Riservato', status: 'Dimesso', details: { maidenName: 'Riservato', safe: 'preserved' } },
    { id: 'followup', presidentId: 'p', gvpIds: ['g'], status: 'Dimesso', followUpEnabled: true, firstName: 'Never visible' },
  ];
  const before = structuredClone(patients), result = getGvpOverviewPatients(patients, user, 'p');
  assert.deepEqual(result.map(patient => patient.id), ['assigned', 'closed']);
  assert.equal(result[1].firstName, '********'); assert.equal(result[1].lastName, '********'); assert.equal(result[1].details.maidenName, '********');
  assert.equal(result[1].details.safe, 'preserved'); assert.deepEqual(patients, before);
  assert.deepEqual(getGvpOverviewPatients(patients, { role: 'GVP' }, 'p'), []);
  assert.deepEqual(getGvpOverviewPatients(patients, { ...user, role: 'CAS' }, 'p'), []);
});

test('GVP simplified view reuses existing protected details and note handlers and only activates at mobile/tablet breakpoint', () => {
  const home = fs.readFileSync(path.join(__dirname, '../client/templates/Home.js'), 'utf8');
  const patients = fs.readFileSync(path.join(__dirname, '../client/templates/Patients.js'), 'utf8');
  assert.match(home, /user.role === 'GVP' && compactViewport/);
  assert.match(home, /max-width: 1199px/);
  assert.match(patients, /onOpen=\{handleEdit\} onNotes=\{openNotes\}/);
  assert.match(patients, /simplifiedGvp && isGvp/);
  assert.match(home, /gvpViewAllowed\(user, activeView\)/);
});

const { getGvpUsersSelector } = require('../imports/api/userDirectory.js');
test('GVP directory permission remains scoped and does not include ministry servants without permission', () => {
 const base = getGvpUsersSelector('g','p',false);
 const extended = getGvpUsersSelector('g','p',false,true);
 assert.equal(base.$or.some(item => item['profile.role'] === 'GVP'), false);
 const gvp = extended.$or.filter(item => item['profile.role'] === 'GVP');
 assert.equal(gvp.length, 2);
 assert.ok(gvp.every(item => item['profile.presidentId'] === 'p' || item['profile.associationId'] === 'p'));
 assert.ok(!extended.$or.some(item => !item._id && !item['profile.role']));
});

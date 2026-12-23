// Fixture isolata: nessuna connessione DDP, autenticazione reale o database remoto.
const fixture = window.__startupFixture;
export const useTracker = fn => fn();
const collections = new Map();
class Collection {
  constructor(name) { this.name = name; this.rows = []; collections.set(name || Symbol(), this); }
  find() { return { fetch: () => [...this.rows], count: () => this.rows.length }; }
  findOne(id) { return this.rows.find(row => !id || row._id === id || row.id === id); }
  insert(value) { this.rows.push(value); return value._id; }
  remove() { this.rows = []; }
  update() { return 0; }
  upsert() { return 0; }
}
export const Mongo = { Collection };
const user = fixture.role ? { _id: 'fixture-user', username: 'Utente di prova', profile: { role: fixture.role, firstName: 'Utente', lastName: 'di prova', presidentId: 'fixture-president', pagePermissions: fixture.case === 'sm-granted' ? {hospitals:{view:true,edit:false},sm:{view:true,edit:true},permissions:{view:true,edit:true},events:{view:true,edit:true}} : {}, mustChangePassword: fixture.case === 'initial-password' } } : null;
const users = new Collection('users'); if (user) users.rows.push(user);
function result(method) {
  if (method === 'hlc.patientBackupStatus') return { casId: 'fixture-president', role: fixture.role, initialized: false, migrated: false };
  return null;
}
export const Meteor = {
  isClient: true, isServer: false, isProduction: false, users,
  Error: class extends Error { constructor(code, reason) { super(reason); this.error = code; this.reason = reason; } },
  user: () => user, userId: () => user?._id,
  status: () => ({ connected: fixture.case !== 'offline', status: fixture.case === 'offline' ? 'waiting' : 'connected' }),
  subscribe: () => ({ ready: () => true, stop() {} }),
  startup(fn) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn); else queueMicrotask(fn); },
  call(method, ...args) { fixture.calls.push(method); const callback = args.at(-1); if (typeof callback === 'function') queueMicrotask(() => callback(null, result(method))); },
  callAsync: async method => { fixture.calls.push(method); return result(method); },
  logout(callback) { fixture.logout = true; callback?.(); },
  loginWithPassword() { throw Error('Il login reale è disabilitato nella fixture.'); },
};
export const Accounts = { callLoginMethod() { throw Error('Autenticazione reale disabilitata.'); } };
export const EJSON = { stringify: JSON.stringify, parse: JSON.parse };

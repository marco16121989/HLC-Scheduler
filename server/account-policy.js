import { getLoginPasswordError } from '../imports/api/loginPassword.js';

// La password iniziale va cambiata prima di accedere ai dati applicativi.
export function createAccountPolicy({ Meteor, Accounts, recoverPresidentHandover = async () => {} }) {
  const denied = () => new Meteor.Error('password-change-required', 'Prima di continuare devi cambiare la password iniziale.');

  async function assertSession(user, connection) {
    if (!user?.lastPresidentChangeId || !connection?.id) return;
    const token = typeof Accounts._getLoginToken === 'function' && Accounts._getLoginToken(connection.id);
    const valid = token && await Meteor.users.findOneAsync({ _id: user._id, 'services.resume.loginTokens.hashedToken': token }, { fields: { _id: 1 } });
    if (!valid) {
      connection.close?.();
      throw new Meteor.Error('session-expired', 'La presidenza è cambiata. Accedi nuovamente con le tue credenziali.');
    }
  }

  async function assertAllowed(userId, connection) {
    if (!userId) return;
    let user = await Meteor.users.findOneAsync(userId, { fields: { profile: 1, presidentHandover: 1, lastPresidentChangeId: 1 } });
    if (user?.presidentHandover) {
      await recoverPresidentHandover(userId);
      user = await Meteor.users.findOneAsync(userId, { fields: { profile: 1, presidentHandover: 1, lastPresidentChangeId: 1 } });
      if (user?.presidentHandover) throw new Meteor.Error('president-change-pending', 'Il passaggio di presidenza è in corso. Attendi qualche secondo e accedi nuovamente.');
    }
    await assertSession(user, connection);
    if (user?.profile?.mustChangePassword) throw denied();
    return user;
  }

  function guardMethods(methods) {
    return Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, async function (...args) {
      await assertAllowed(this.userId, this.connection);
      return method.apply(this, args);
    }]));
  }

  function guardPublication(publish) {
    return async function (...args) {
      const user = await assertAllowed(this.userId, this.connection);
      if (this.userId) {
        let observer, stopped = false;
        this.onStop(() => { stopped = true; void observer?.stop(); });
        const check = (fields, added = false) => {
          if (fields.profile?.mustChangePassword || fields.presidentHandover ||
            ((added || Object.hasOwn(fields, 'lastPresidentChangeId')) && fields.lastPresidentChangeId !== user?.lastPresidentChangeId)) this.stop();
        };
        observer = await Meteor.users.find({ _id: this.userId }, { fields: { profile: 1, presidentHandover: 1, lastPresidentChangeId: 1 } }).observeChangesAsync({
          added: (_id, fields) => check(fields, true), changed: (_id, fields) => check(fields),
        });
        if (stopped) { await observer.stop(); return; }
      }
      return publish.apply(this, args);
    };
  }

  function register() {
    Accounts.validateLoginAttempt(async attempt => {
      if (!attempt.allowed || !attempt.user || attempt.user.profile?.disabled) return attempt.allowed;
      await assertAllowedForHandover(attempt.user._id);
      for (let retry = 0; retry < 3; retry++) {
        const user = await Meteor.users.findOneAsync(attempt.user._id, { fields: { 'services.password': 1, profile: 1 } });
        const hashType = user?.services?.password?.argon2 ? 'argon2' : 'bcrypt';
        const hash = user?.services?.password?.[hashType];
        if (!hash) return true;
        // Usiamo la verifica standard di Meteor anche al ripristino di una sessione.
        const result = await Accounts._checkPasswordAsync(user, '1234');
        const mustChangePassword = !result.error;
        if (Boolean(user.profile?.mustChangePassword) === mustChangePassword) return true;
        // Non applicare un risultato obsoleto se un'altra sessione cambia password.
        const updated = await Meteor.users.updateAsync({ _id: user._id, [`services.password.${hashType}`]: hash }, {
          $set: { 'profile.mustChangePassword': mustChangePassword },
        });
        if (updated === 1) return true;
      }
      throw new Meteor.Error('password-check-retry', 'La password è stata modificata durante l’accesso. Accedi nuovamente.');
    });

    Meteor.methods({
      async 'hlc.changeInitialPassword'(input) {
        if (this.userId) await assertAllowedForHandover(this.userId);
        const user = this.userId && await Meteor.users.findOneAsync(this.userId);
        await assertSession(user, this.connection);
        if (!user || user.profile?.disabled) throw new Meteor.Error('not-authorized', 'Accedi per continuare.');
        if (!user.profile?.mustChangePassword) throw new Meteor.Error('password-change-unavailable', 'La password iniziale è già stata cambiata.');
        if (!input || typeof input.password !== 'string' || typeof input.confirmPassword !== 'string') {
          throw new Meteor.Error('invalid-password', 'Inserisci e conferma la nuova password.');
        }
        const passwordError = getLoginPasswordError(input.password);
        if (passwordError) throw new Meteor.Error('invalid-password', passwordError);
        if (input.password !== input.confirmPassword) throw new Meteor.Error('password-mismatch', 'Le password non coincidono.');
        await Accounts.setPasswordAsync(this.userId, input.password, { logout: false });
        await Meteor.users.updateAsync(this.userId, { $set: { 'profile.mustChangePassword': false } });
        return true;
      },
    });
  }

  async function assertAllowedForHandover(userId) {
    const user = await Meteor.users.findOneAsync(userId, { fields: { presidentHandover: 1 } });
    if (!user?.presidentHandover) return;
    await recoverPresidentHandover(userId);
    if ((await Meteor.users.findOneAsync(userId, { fields: { presidentHandover: 1 } }))?.presidentHandover) throw new Meteor.Error('president-change-pending', 'Il passaggio di presidenza è in corso. Attendi qualche secondo e accedi nuovamente.');
  }

  return { register, assertAllowed, guardMethods, guardPublication };
}

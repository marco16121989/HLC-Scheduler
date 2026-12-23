export const LOGIN_PASSWORD_MESSAGE = 'La password deve contenere almeno 6 caratteri, un numero e un carattere speciale.';

export function getLoginPasswordRequirements(password = '') {
  return [
    { id: 'length', label: 'Almeno 6 caratteri', valid: Array.from(password).length >= 6 },
    { id: 'number', label: 'Almeno un numero', valid: /[0-9]/.test(password) },
    { id: 'special', label: 'Almeno un carattere speciale', valid: /[^\p{L}\p{N}\s]/u.test(password) },
  ];
}

export function getLoginPasswordError(password) {
  return getLoginPasswordRequirements(password).every(requirement => requirement.valid) ? '' : LOGIN_PASSWORD_MESSAGE;
}

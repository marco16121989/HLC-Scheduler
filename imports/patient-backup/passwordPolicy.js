export const BACKUP_PASSWORD_MIN_LENGTH = 12;
export const BACKUP_PASSWORD_MAX_LENGTH = 256;

export function getBackupPasswordValidation(value) {
  const password = typeof value === "string" ? value : "";
  const length = Array.from(password).length;
  const digits = (password.match(/[0-9]/g) || []).length;
  const hasSpecial = /[^\p{L}\p{N}\s]/u.test(password);
  const checks = [
    { id: "length", label: "Almeno 12 caratteri", valid: length >= BACKUP_PASSWORD_MIN_LENGTH && password.length <= BACKUP_PASSWORD_MAX_LENGTH },
    { id: "digits", label: "Almeno 2 numeri", valid: digits >= 2 },
    { id: "special", label: "Almeno 1 carattere speciale, ad esempio ! @ #", valid: hasSpecial },
  ];
  return {
    length, digits, valid: checks.every(check => check.valid), checks,
    message: password.length > BACKUP_PASSWORD_MAX_LENGTH ? "Non superare 256 caratteri." :
      !checks[0].valid ? "Usa almeno 12 caratteri." :
      !checks[1].valid ? "Inserisci almeno 2 numeri." :
      !checks[2].valid ? "Inserisci almeno un carattere speciale, ad esempio ! @ #." : "",
  };
}

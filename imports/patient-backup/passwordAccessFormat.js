export const PASSWORD_KDF_ITERATIONS = 600000;
export function normalizePasswordAccess(value) {
  const encrypted = value?.box;
  if (!value || Object.keys(value).sort().join(",") !== "box,iterations,kdf,salt,version" ||
      !Number.isSafeInteger(value.version) || value.version < 1 ||
      value.kdf !== "PBKDF2-SHA256" || value.iterations !== PASSWORD_KDF_ITERATIONS ||
      typeof value.salt !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(value.salt) ||
      !encrypted || Object.keys(encrypted).sort().join(",") !== "data,iv" ||
      typeof encrypted.iv !== "string" || !/^[A-Za-z0-9+/]{16}$/.test(encrypted.iv) ||
      typeof encrypted.data !== "string" || encrypted.data.length < 24 || encrypted.data.length > 4096 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted.data)) {
    throw new Error("Protezione della password del backup non valida.");
  }
  return {version:value.version,kdf:value.kdf,iterations:value.iterations,salt:value.salt,box:{iv:encrypted.iv,data:encrypted.data}};
}

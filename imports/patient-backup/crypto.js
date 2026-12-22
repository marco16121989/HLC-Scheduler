import { PASSWORD_KDF_ITERATIONS, normalizePasswordAccess } from './passwordAccessFormat.js';
import { getBackupPasswordValidation } from './passwordPolicy.js';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
function bytes(text) { return Uint8Array.from(atob(text), ch => ch.charCodeAt(0)); }
function createCode() { return 'HLC1-' + base64(crypto.getRandomValues(new Uint8Array(32))); }
async function keyFromCode(code) {
  if (typeof code !== 'string' || !/^HLC1-[A-Za-z0-9+/]{43}=$/.test(code.trim())) throw new Error('Codice di recupero non valido.');
  return crypto.subtle.importKey('raw', bytes(code.trim().slice(5)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function encrypt(key, value, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:encoder.encode(context)}, key, encoder.encode(JSON.stringify(value)));
  return {iv:base64(iv), data:base64(new Uint8Array(ciphertext))};
}
async function decrypt(key, box, context) {
  const plain = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes(box.iv), additionalData:encoder.encode(context)}, key, bytes(box.data));
  return JSON.parse(decoder.decode(plain));
}
function validateNewBackupPassword(password) {
  const result=getBackupPasswordValidation(password);
  if(!result.valid)throw new Error(result.message);
}
async function passwordKey(password,salt,iterations) {
  if(typeof password!=='string' || !password.length || password.length>256)throw new Error('Inserisci la password del backup.');
  const material=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:bytes(salt),iterations},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
async function createPasswordAccess(code,password,casId,version=1) {
  validateNewBackupPassword(password);await keyFromCode(code);
  const salt=base64(crypto.getRandomValues(new Uint8Array(16)));
  const wrappingKey=await passwordKey(password,salt,PASSWORD_KDF_ITERATIONS);
  const box=await encrypt(wrappingKey,{kind:'cas-backup-access',casId,code:code.trim()},`hlc-backup-password:1:${casId}:${version}`);
  return normalizePasswordAccess({version,kdf:'PBKDF2-SHA256',iterations:PASSWORD_KDF_ITERATIONS,salt,box});
}
async function openPasswordAccess(password,value,casId) {
  const access=normalizePasswordAccess(value);
  try {
    const wrappingKey=await passwordKey(password,access.salt,access.iterations);
    const opened=await decrypt(wrappingKey,access.box,`hlc-backup-password:1:${casId}:${access.version}`);
    if(opened?.kind!=='cas-backup-access' || opened.casId!==casId)throw new Error('Invalid archive');
    await keyFromCode(opened.code);return opened.code;
  }catch{throw new Error('Password del backup non corretta o protezione del file non valida.');}
}
export {createCode, keyFromCode, encrypt, decrypt,validateNewBackupPassword,createPasswordAccess,openPasswordAccess};

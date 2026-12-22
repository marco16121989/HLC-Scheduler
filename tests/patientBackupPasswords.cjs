const test=require('node:test');
const assert=require('node:assert/strict');
const {createCode,keyFromCode,createPasswordAccess,openPasswordAccess,validateNewBackupPassword}=require('../imports/patient-backup/crypto.js');
const {normalizePasswordAccess}=require('../imports/patient-backup/passwordAccessFormat.js');

test('password access uses browser crypto and preserves the original non-exportable archive key',async()=>{
  const code=createCode(),password='Una frase di recupero per il CAS 27!';
  const access=await createPasswordAccess(code,password,'cas1');
  assert.equal(access.iterations,600000);assert.equal(access.version,1);
  assert.equal(await openPasswordAccess(password,access,'cas1'),code);
  assert.equal((await keyFromCode(await openPasswordAccess(password,access,'cas1'))).extractable,false);
  await assert.rejects(openPasswordAccess('Una password sbagliata',access,'cas1'));
  await assert.rejects(openPasswordAccess(password,access,'cas2'));
  await assert.rejects(openPasswordAccess(password,{...access,version:2},'cas1'));
  assert.throws(()=>normalizePasswordAccess({...access,iterations:999999999}));
  assert.throws(()=>normalizePasswordAccess({...access,password}));
  assert.throws(()=>validateNewBackupPassword('1234'));
  assert.throws(()=>validateNewBackupPassword('            '));
  assert.throws(()=>validateNewBackupPassword('x'.repeat(257)));
  assert.ok(!JSON.stringify(access).includes(password));assert.ok(!JSON.stringify(access).includes(code));
});

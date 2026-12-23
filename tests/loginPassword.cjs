const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../imports/api/loginPassword.js'), 'utf8');
const { getLoginPasswordError, getLoginPasswordRequirements } = new Function(source.replace(/^export /gm, '') + ';return {getLoginPasswordError,getLoginPasswordRequirements};')();

test('login password: accepts the exact six-character minimum, one number and one special character', () => {
  for (const password of ['Abcd1!', '12345!', 'abcd1@', 'àbcd1#']) assert.equal(getLoginPasswordError(password), '');
});

test('login password: missing length, number or symbol is rejected; whitespace and accented letters are not symbols', () => {
  for (const password of ['', '1234', 'Abc1!', 'abcdef!', 'abcde1', 'abcd1 ', 'abcd1\n', 'àbcd12']) assert.ok(getLoginPasswordError(password));
});

test('login password: feedback identifies the missing requirement without including the password', () => {
  const requirements = getLoginPasswordRequirements('Abcd1x');
  assert.deepEqual(requirements.map(item => item.valid), [true, true, false]);
  assert.ok(!JSON.stringify(requirements).includes('Abcd1x'));
});

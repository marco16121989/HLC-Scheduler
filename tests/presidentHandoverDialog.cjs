const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const swc = require('@swc/core');
const React = require('react');
const organization = require('../imports/api/casOrganization.js');

function fixture(choice = true) {
  const states = [], calls = [], confirmations = [];
  let cursor = 0, fail = false, logouts = 0;
  const react = { ...React, useEffect() {}, useState(initial) {
    const index = cursor++; if (!(index in states)) states[index] = initial;
    return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
  }, useRef(initial) { const index = cursor++; if (!(index in states)) states[index] = { current: initial }; return states[index]; } };
  const exports = {};
  const { code } = swc.transformSync(fs.readFileSync(path.join(__dirname, '../client/templates/ChangePresidentDialog.js'), 'utf8'), { jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'commonjs' } });
  new Function('require', 'exports', code)(name => {
    if (name === 'react') return react;
    if (name.endsWith('casOrganization.js')) return organization;
    if (name === 'meteor/meteor') return { Meteor: { callAsync: async (...args) => { calls.push(args); if (fail) throw { reason: 'Errore di prova' }; }, logout() { logouts++; } } };
    if (name === './ConfirmDialog.js') return { confirmAction: async (...args) => { confirmations.push(args); return typeof choice === 'function' ? choice() : choice; } };
    return require(name);
  }, exports);
  const president = { id: 'new-president', presidentId: 'original-organization', role: 'Presidente', username: 'Presidente attuale' };
  const props = { president, users: [president,
    { id: 'c', role: 'CAS', presidentId: 'original-organization', username: 'Candidato' },
    { id: 'disabled', role: 'CAS', presidentId: 'original-organization', username: 'Disabilitato', disabled: true },
    { id: 'g', role: 'GVP', presidentId: 'original-organization', username: 'GVP' },
    { id: 'foreign', role: 'CAS', presidentId: 'other', username: 'Altro CAS' },
  ], onClose() {} };
  const render = () => {
    cursor = 0; const nodes = [];
    function visit(node) { if (Array.isArray(node)) return node.forEach(visit); if (!node || typeof node !== 'object') return; nodes.push(node); visit(node.props?.children); }
    visit(exports.ChangePresidentDialog(props)); return nodes;
  };
  return { render, calls, confirmations, props, select: id => render().find(node => node.props?.id === 'new-president').props.onChange({ target: { value: id } }),
    submit: () => render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }), fail: value => { fail = value; }, get logouts() { return logouts; } };
}

test('handover dialog lists only active CAS of the same stable organization and requires explicit confirmation', async () => {
  const f = fixture(false);
  assert.deepEqual(f.render().filter(node => node.type === 'option').map(node => node.props.value), ['', 'c']);
  assert.equal(f.render().find(node => node.props.type === 'submit').props.disabled, true);
  f.select('c'); await f.submit();
  assert.equal(f.calls.length, 0); assert.equal(f.logouts, 0);
  assert.match(f.confirmations[0][0], /Candidato/); assert.match(f.confirmations[0][0], /diventerà CAS/);
});

test('handover dialog preserves selection and retry ID after failure, submits once and logs out only on success', async () => {
  const f = fixture(); f.select('c'); f.fail(true); await f.submit();
  assert.equal(f.logouts, 0); assert.equal(f.render().find(node => node.props?.id === 'new-president').props.value, 'c');
  assert.ok(f.render().some(node => node.props?.role === 'alert' && node.props.children === 'Errore di prova'));
  f.fail(false); await f.submit(); assert.deepEqual(f.calls[0], f.calls[1]);
  assert.equal(f.calls[0][0], 'hlc.changePresident'); assert.equal(f.calls[0][1], 'c'); assert.equal(f.logouts, 1);
});

test('double submit awaits the same handover confirmation and does not issue duplicate requests', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  f.select('c'); const first = f.submit(); await f.submit();
  assert.equal(f.confirmations.length, 1); assert.equal(f.calls.length, 0);
  resolve(true); await first; assert.equal(f.calls.length, 1);
});

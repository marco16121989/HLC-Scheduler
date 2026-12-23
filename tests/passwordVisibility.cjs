const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const swc = require('@swc/core');
const React = require('react');
const root = path.join(__dirname, '..');

function fixture(initialProps = {}) {
  let visible = false, previousDependencies;
  const pending = [], props = { id: 'password-test', name: 'password', value: 'sample-password', ...initialProps };
  const exports = {};
  const source = fs.readFileSync(path.join(root, 'client/templates/PasswordInput.js'), 'utf8');
  const { code } = swc.transformSync(source, { swcrc: false, jsc: { parser: { syntax: 'ecmascript', jsx: true }, target: 'es2022', transform: { react: { runtime: 'automatic' } } }, module: { type: 'commonjs' } });
  new Function('require', 'exports', code)(name => name === 'react' ? {
    ...React,
    useState: () => [visible, update => { visible = typeof update === 'function' ? update(visible) : update; }],
    useEffect: (fn, dependencies) => {
      if (!previousDependencies || dependencies.some((value, index) => previousDependencies[index] !== value)) pending.push(fn);
      previousDependencies = dependencies;
    },
  } : require(name), exports);
  function render() {
    let tree = exports.PasswordInput(props);
    if (pending.length) { pending.splice(0).forEach(fn => fn()); tree = exports.PasswordInput(props); }
    const children = tree.props.children;
    return { input: children.find(node => node.type === 'input'), button: children.find(node => node.type === 'button') };
  }
  return { props, render };
}

test('password visibility: toggle keeps the exact value and input attributes without submitting or modifying the field', () => {
  let changes = 0, prevented = 0, stopped = 0;
  const onChange = () => { changes++; };
  const f = fixture({ onChange, required: true, minLength: 6, maxLength: 256, autoComplete: 'new-password', 'aria-describedby': 'requirements' });
  let { input, button } = f.render();
  assert.equal(input.props.type, 'password'); assert.equal(button.props.type, 'button');
  assert.equal(button.props['aria-label'], 'Mostra password'); assert.equal(button.props['aria-controls'], 'password-test');
  button.props.onMouseDown({ preventDefault() { prevented++; } });
  button.props.onClick({ preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  ({ input, button } = f.render());
  assert.equal(input.props.type, 'text'); assert.equal(input.props.value, 'sample-password');
  for (const key of ['id', 'name', 'onChange', 'required', 'minLength', 'maxLength', 'autoComplete', 'aria-describedby']) assert.equal(input.props[key], f.props[key]);
  assert.equal(button.props['aria-label'], 'Nascondi password'); assert.equal(button.props['aria-pressed'], true);
  button.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(f.render().input.props.type, 'password');
  assert.equal(changes, 0); assert.equal(prevented, 2); assert.equal(stopped, 1);
});

test('password visibility: each field is independent and becomes hidden again when cleared or disabled', () => {
  const a = fixture(), b = fixture();
  const toggle = f => f.render().button.props.onClick({ preventDefault() {}, stopPropagation() {} });
  toggle(a); assert.equal(a.render().input.props.type, 'text'); assert.equal(b.render().input.props.type, 'password');
  a.props.value = ''; assert.equal(a.render().input.props.type, 'password');
  a.props.value = 'new-value'; assert.equal(a.render().input.props.type, 'password');
  toggle(a); a.props.disabled = true;
  assert.equal(a.render().input.props.type, 'password'); assert.equal(a.render().button.props.disabled, true);
  a.props.disabled = false; assert.equal(a.render().input.props.type, 'password');
});

test('password visibility: every password entry point uses the shared control', () => {
  const expected = new Map([
    ['client/templates/Login.js', 1], ['client/templates/InitialPasswordChange.js', 2],
    ['client/templates/Profile.js', 2], ['client/templates/Users.js', 1],
    ['client/templates/AdminEmailSettings.js', 1], ['client/templates/BackupPasswordSettings.js', 3],
    ['client/templates/BackupRecoveryCode.js', 1], ['client/patient-backup/PatientBackups.js', 3],
  ]);
  function check(file) {
    const source = fs.readFileSync(file, 'utf8');
    const ast = swc.parseSync(source, { syntax: 'ecmascript', jsx: true });
    let fields = 0;
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'JSXOpeningElement' && node.attributes.some(attribute => attribute.type === 'JSXAttribute' && attribute.name?.value === 'type' && attribute.value?.value === 'password')) {
        assert.equal(node.name.value, 'PasswordInput', path.relative(root, file)); fields++;
      }
      for (const value of Object.values(node)) if (value && typeof value === 'object') Array.isArray(value) ? value.forEach(visit) : visit(value);
    }
    visit(ast);
    const relative = path.relative(root, file).replaceAll('\\', '/');
    if (expected.has(relative)) assert.equal(fields, expected.get(relative), relative);
  }
  function scan(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) scan(file);
      else if (file.endsWith('.js')) check(file);
    }
  }
  scan(path.join(root, 'client'));
});

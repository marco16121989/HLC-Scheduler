const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { rspack } = require('@rspack/core');

const project = path.resolve(__dirname, '..');
async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hlc-backup-build-test-'));
  t.after(async () => {
    assert.ok(root.startsWith(path.resolve(os.tmpdir()) + path.sep + 'hlc-backup-build-test-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}
function compile(entry, output, server = false) {
  const compiler = rspack({
    context: project, mode: 'development', devtool: false, cache: false,
    target: server ? 'node' : 'web', entry,
    output: { path: output, filename: 'app.js' },
    resolve: {
      alias: { '/imports': path.join(project, 'imports') },
      extensions: ['.js', '.jsx', '.mjs', '.cjs', '.json'],
      modules: [path.join(project, 'node_modules'), 'node_modules'],
    },
    externals: server ? [({ request }, callback) =>
      request && !request.startsWith('.') && !path.isAbsolute(request) && !request.startsWith('/imports')
        ? callback(null, 'commonjs ' + request) : callback()] : [/^meteor\//],
    module: { rules: [
      {
        test: /\.(?:[mc]?js|jsx)$/i, exclude: /node_modules|\.meteor[\\/]local/,
        loader: 'builtin:swc-loader',
        // Meteor 3.5 transpiles async functions and emits imports for SWC helpers.
        options: { jsc: {
          parser: { syntax: 'ecmascript', jsx: true }, target: 'es2015', externalHelpers: true,
          transform: { react: { runtime: 'automatic', development: true, refresh: !server } },
        } },
      },
      { test: /\.css$/, type: 'css' },
      { test: /\.svg$/, use: ['@svgr/webpack'] },
      { test: /\.(png|jpe?g|woff2?|ttf|eot|pdf|ico)$/, type: 'asset/resource' },
    ] },
    experiments: { css: true },
  });
  return new Promise((resolve, reject) => compiler.run((error, stats) => {
    compiler.close(closeError => {
      if (error || closeError) reject(error || closeError);
      else resolve(stats.toJson({ all: false, errors: true, warnings: true }));
    });
  }));
}
test('regression: SWC external helper imports reproduce the .cjs parser error', async t => {
  const root = await temporary(t), entry = path.join(root, 'legacy.cjs');
  await fs.writeFile(entry, 'async function example(value) { return await Promise.resolve(value); } module.exports = {example};');
  const result = await compile(entry, path.join(root, 'out'));
  assert.ok(result.errors.length > 0);
  assert.match(result.errors.map(e => e.message).join('\n'), /import.*export.*outside of module code/s);
});
test('client compiles with Meteor ES2015 target, external SWC helpers and React refresh', async t => {
  const root = await temporary(t);
  const result = await compile('./client/main.js', path.join(root, 'client'));
  assert.deepEqual(result.errors, []);
});
test('server compiles with external SWC helpers after converting the backup store to ESM', async t => {
  const root = await temporary(t);
  const result = await compile('./server/main.js', path.join(root, 'server'), true);
  assert.deepEqual(result.errors, []);
});

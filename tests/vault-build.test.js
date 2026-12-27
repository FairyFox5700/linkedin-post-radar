const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeVault } = require('./helpers/vault-fixture.js');

const ROOT = path.resolve(__dirname, '..');
const BUILD = path.join(ROOT, 'scripts', 'build.mjs');
const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'hub-vault-build-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const run = args => spawnSync(process.execPath, [BUILD, ...args], { cwd: ROOT, encoding: 'utf8' });
const embedded = html => { const match = /globalThis\.ENCRYPTED_PRIVATE_LIBRARY = (\{[^;]*\});/.exec(html); return match ? JSON.parse(match[1]) : null; };

test('the real encrypted vault is embedded verbatim as an inline constant in index.html', () => {
  const built = run([]);
  assert.equal(built.status, 0, built.stderr);
  const summary = JSON.parse(built.stdout.trim().split('\n').pop());
  assert.equal(summary.vaultRecords, 244);
  assert.equal(summary.privateSeedPosts, 0);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const vault = JSON.parse(fs.readFileSync(path.join(ROOT, 'private-library.enc.json'), 'utf8'));
  assert.deepEqual(embedded(html), vault);
});

test('the build stays dependency-free and no-network with the vault embedded', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|new\s+WebSocket/);
  assert.doesNotMatch(html, /<script[^>]+\bsrc=/i);
  assert.match(html, /LinkedInVault/);
});

test('build --vault/--out produces a synthetic-vault site without touching index.html and never embeds plaintext or the key', () => {
  const fixture = makeVault();
  const vaultPath = path.join(scratch, 'synthetic.enc.json');
  const outPath = path.join(scratch, 'site', 'index.html');
  fs.writeFileSync(vaultPath, JSON.stringify(fixture.vault));
  const before = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const built = run(['--vault', vaultPath, '--out', outPath]);
  assert.equal(built.status, 0, built.stderr);
  const html = fs.readFileSync(outPath, 'utf8');
  assert.deepEqual(embedded(html), fixture.vault);
  assert.equal(html.includes(fixture.keyB64), false);
  assert.equal(html.includes(fixture.posts[0].title), false);
  assert.equal(html.includes(fixture.posts[0].url), false);
  assert.equal(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), before);
  const check = run(['--check', '--vault', vaultPath, '--out', outPath]);
  assert.equal(check.status, 0, check.stderr);
});

test('the build refuses a missing, malformed or wrong-count vault', () => {
  const fixture = makeVault();
  const cases = {
    missing: path.join(scratch, 'nope.json'),
    notJson: (() => { const file = path.join(scratch, 'bad.json'); fs.writeFileSync(file, '{oops'); return file; })(),
    badVersion: (() => { const file = path.join(scratch, 'v9.json'); fs.writeFileSync(file, JSON.stringify({ ...fixture.vault, version: 9 })); return file; })(),
    wrongCount: (() => { const file = path.join(scratch, 'c.json'); fs.writeFileSync(file, JSON.stringify({ ...fixture.vault, recordCount: 10 })); return file; })()
  };
  for (const [name, file] of Object.entries(cases)) {
    const result = run(['--vault', file, '--out', path.join(scratch, `out-${name}.html`)]);
    assert.notEqual(result.status, 0, name);
    assert.equal(fs.existsSync(path.join(scratch, `out-${name}.html`)), false, `${name}: no output written`);
  }
});

test('build --check fails when index.html no longer matches the vault', () => {
  const fixture = makeVault();
  const vaultPath = path.join(scratch, 'check.enc.json');
  fs.writeFileSync(vaultPath, JSON.stringify(fixture.vault));
  const outPath = path.join(scratch, 'check-index.html');
  fs.writeFileSync(outPath, 'stale');
  assert.notEqual(run(['--check', '--vault', vaultPath, '--out', outPath]).status, 0);
});

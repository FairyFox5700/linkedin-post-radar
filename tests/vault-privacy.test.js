const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PRIVATE_SOURCE = process.env.HUB_PRIVATE_SOURCE || path.join(os.homedir(), 'Personal-LinkedIn-Hub-Private-Library.json');
const skip = fs.existsSync(PRIVATE_SOURCE) ? false : 'the private source file is not present on this machine';

// Generic placeholder used by the app itself for an unknown author; it is not an identifier.
const PLACEHOLDER_HANDLES = new Set(['unknown']);

function repoFiles() {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT }).toString().split('\n').filter(Boolean);
  return listed.filter(file => fs.existsSync(path.join(ROOT, file)) && !/\.(png|jpe?g|gif|webp|ico|zip)$/i.test(file));
}

// Never print private values: failures report only file names and counts.
test('no raw activity ID, URL, handle or long title from the private source file appears in any tracked file or the built index', { skip }, () => {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8'), sandbox);
  const publicText = JSON.stringify(sandbox.window.POSTS).toLowerCase();
  const records = JSON.parse(fs.readFileSync(PRIVATE_SOURCE, 'utf8'));
  assert.ok(Array.isArray(records) && records.length > 0);
  const needles = new Set();
  for (const record of records) {
    const url = String(record.url || '');
    const id = (/(\d{19})/.exec(url) || [])[1];
    if (id) needles.add(id);
    if (url.length > 12) needles.add(url);
    const handle = String(record.handle || '').toLowerCase();
    if (handle.length >= 6 && !PLACEHOLDER_HANDLES.has(handle)) needles.add(handle);
    const title = String(record.title || '').trim();
    if (title.length >= 25) needles.add(title.toLowerCase());
  }
  // Public Radar content is allowed to overlap with the user's saved library.
  const checked = [...needles].filter(needle => !publicText.includes(needle.toLowerCase()));
  assert.ok(checked.length > 200, 'the scan must cover the real private identifiers');
  const files = repoFiles();
  assert.ok(files.includes('index.html') && files.includes('private-library.enc.json'));
  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8').toLowerCase();
    let count = 0;
    for (const needle of checked) if (text.includes(needle.toLowerCase())) count += 1;
    if (count) hits.push(`${file}: ${count}`);
  }
  assert.deepEqual(hits, [], `private identifiers leaked into ${hits.length} file(s)`);
  console.log(`privacy scan: ${checked.length} private identifiers x ${files.length} files, 0 hits`);
});

test('the encrypted vault is tracked ciphertext only and no key material or key path is committed', () => {
  const files = repoFiles();
  assert.ok(files.includes('private-library.enc.json'));
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT }).toString();
  assert.doesNotMatch(tracked, /key\.json|\.key$/i);
  const pathNeedle = ['Private', 'Vault', 'Key'].join('-');
  const keyField = /["']?(?:key|k)["']?\s*[:=]\s*["'][A-Za-z0-9_-]{43}["']/;
  const offenders = [];
  for (const file of files) {
    if (file === 'private-library.enc.json') continue;
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    if (text.includes(pathNeedle) || keyField.test(text)) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
  const vault = JSON.parse(fs.readFileSync(path.join(ROOT, 'private-library.enc.json'), 'utf8'));
  assert.deepEqual(Object.keys(vault).sort(), ['aad', 'alg', 'ciphertext', 'nonce', 'plaintextSha256', 'recordCount', 'version']);
});

test('the unlock code never persists or logs key material', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const flow = app.slice(app.indexOf('async function unlockFromKeyText'), app.indexOf('function openRemoveLibrarySheet'));
  assert.ok(flow.length > 300, 'unlock flow located');
  const source = `${fs.readFileSync(path.join(ROOT, 'src/vault.js'), 'utf8')}\n${flow}`;
  assert.doesNotMatch(source, /(localStorage|sessionStorage)\s*\.\s*setItem/);
  assert.doesNotMatch(source, /console\./);
  assert.doesNotMatch(source, /showToast|innerHTML|textContent|createObjectURL|exportState/);
  assert.doesNotMatch(source, /extractable\s*:\s*true|exportKey/);
});

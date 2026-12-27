const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const nodeCrypto = require('node:crypto');
const { makeVault, b64u } = require('./helpers/vault-fixture.js');
const { syntheticPosts } = require('./helpers/synthetic-posts.js');
const vaultLib = require('../src/vault.js');

const ROOT = path.resolve(__dirname, '..');
const clone = value => JSON.parse(JSON.stringify(value));

test('the committed encrypted vault passes strict structural validation (ciphertext only)', () => {
  const vault = JSON.parse(fs.readFileSync(path.join(ROOT, 'private-library.enc.json'), 'utf8'));
  const checked = vaultLib.validateVault(vault);
  assert.equal(checked.ok, true, checked.errors && checked.errors.join('; '));
  assert.equal(vault.recordCount, 244);
  assert.deepEqual(Object.keys(vault).sort(), ['aad', 'alg', 'ciphertext', 'nonce', 'plaintextSha256', 'recordCount', 'version']);
});

test('validateVault rejects every malformed metadata variant', () => {
  const { vault } = makeVault();
  assert.equal(vaultLib.validateVault(vault).ok, true);
  const bad = {
    'wrong version': v => { v.version = 2; },
    'wrong alg': v => { v.alg = 'A128GCM'; },
    'wrong aad': v => { v.aad = 'other'; },
    'wrong record count': v => { v.recordCount = 243; },
    'string record count': v => { v.recordCount = '244'; },
    'short nonce': v => { v.nonce = b64u(Buffer.alloc(11)); },
    'long nonce': v => { v.nonce = b64u(Buffer.alloc(13)); },
    'nonce not base64url': v => { v.nonce = 'AAAA+/AAAAAAAAAA'; },
    'ciphertext not base64url': v => { v.ciphertext = 'abc+def/ghi='; },
    'ciphertext shorter than a tag': v => { v.ciphertext = b64u(Buffer.alloc(15)); },
    'ciphertext too large': v => { v.ciphertext = b64u(Buffer.alloc(vaultLib.MAX_CIPHERTEXT_BYTES + 1)); },
    'bad plaintext hash': v => { v.plaintextSha256 = 'xyz'; },
    'uppercase plaintext hash': v => { v.plaintextSha256 = v.plaintextSha256.toUpperCase(); },
    'unknown field': v => { v.extra = 1; },
    'missing ciphertext': v => { delete v.ciphertext; }
  };
  for (const [name, mutate] of Object.entries(bad)) {
    const copy = clone(vault); mutate(copy);
    assert.equal(vaultLib.validateVault(copy).ok, false, name);
  }
  for (const value of [null, [], 'text', 7]) assert.equal(vaultLib.validateVault(value).ok, false);
});

test('parseKeyFile accepts the documented key file and rejects malformed ones without echoing key material', () => {
  const { keyFile, keyB64 } = makeVault();
  const ok = vaultLib.parseKeyFile(JSON.stringify(keyFile));
  assert.equal(ok.ok, true);
  assert.equal(ok.keyBytes.length, 32);
  const variants = {
    'not json': '{nope',
    'array': '[]',
    'wrong version': { ...keyFile, version: 2 },
    'wrong alg': { ...keyFile, alg: 'A128GCM' },
    'short key': { ...keyFile, key: keyB64.slice(0, 42) },
    'long key': { ...keyFile, key: keyB64 + 'A' },
    'padded key': { ...keyFile, key: keyB64 + '=' },
    'standard base64 key': { ...keyFile, key: Buffer.alloc(32, 251).toString('base64') },
    'non-canonical trailing bits': { ...keyFile, key: keyB64.slice(0, 42) + 'B' },
    'numeric key': { ...keyFile, key: 12345 },
    'missing key': { version: 1, alg: 'A256GCM' },
    'wrong aad': { ...keyFile, aad: 'other' },
    'bad vaultSha256': { ...keyFile, vaultSha256: 'nothex' },
    'oversized': ' '.repeat(vaultLib.MAX_KEY_FILE_BYTES + 1) + JSON.stringify(keyFile)
  };
  for (const [name, value] of Object.entries(variants)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const parsed = vaultLib.parseKeyFile(text);
    assert.equal(parsed.ok, false, name);
    assert.ok(!JSON.stringify(parsed).includes(keyB64), `${name}: error output must never contain the key`);
  }
  assert.equal(vaultLib.parseKeyFile(JSON.stringify({ ...keyFile, aad: vaultLib.VAULT_AAD, vaultSha256: 'a'.repeat(64) })).ok, true);
});

test('unlockVault decrypts a synthetic AES-GCM vault with the exact AAD and verifies the plaintext hash', async () => {
  const fixture = makeVault();
  const result = await vaultLib.unlockVault(fixture.vault, fixture.keyText);
  assert.equal(result.ok, true, result.errors && result.errors.join('; '));
  assert.equal(result.records.length, 244);
  assert.deepEqual(result.records, fixture.posts);
  assert.ok(!('key' in result) && !JSON.stringify(result).includes(fixture.keyB64));
});

test('unlockVault fails closed for a wrong key, tampering, wrong AAD, bad hash and bad plaintext', async () => {
  const fixture = makeVault();
  const other = makeVault();
  const wrong = await vaultLib.unlockVault(fixture.vault, other.keyText);
  assert.equal(wrong.ok, false); assert.equal(wrong.code, 'DECRYPT_FAILED');
  assert.ok(!JSON.stringify(wrong).includes(other.keyB64));

  const flipped = clone(fixture.vault);
  const bytes = Buffer.from(flipped.ciphertext, 'base64url'); bytes[5] ^= 1; flipped.ciphertext = b64u(bytes);
  assert.equal((await vaultLib.unlockVault(flipped, fixture.keyText)).code, 'DECRYPT_FAILED');

  const aadMismatch = makeVault(undefined, { encryptAad: 'different-aad' });
  assert.equal((await vaultLib.unlockVault(aadMismatch.vault, aadMismatch.keyText)).code, 'DECRYPT_FAILED');

  const badHash = makeVault(undefined, { plaintextSha256: nodeCrypto.createHash('sha256').update('x').digest('hex') });
  assert.equal((await vaultLib.unlockVault(badHash.vault, badHash.keyText)).code, 'INTEGRITY_FAILED');

  const notArray = makeVault(syntheticPosts(244), { plaintext: JSON.stringify({ posts: [] }) });
  assert.equal((await vaultLib.unlockVault(notArray.vault, notArray.keyText)).code, 'PLAINTEXT_INVALID');

  const wrongCount = makeVault(syntheticPosts(243), { recordCount: 244 });
  assert.equal((await vaultLib.unlockVault(wrongCount.vault, wrongCount.keyText)).code, 'PLAINTEXT_INVALID');

  const notJson = makeVault(syntheticPosts(244), { plaintext: 'not json' });
  assert.equal((await vaultLib.unlockVault(notJson.vault, notJson.keyText)).code, 'PLAINTEXT_INVALID');

  const malformedKey = await vaultLib.unlockVault(fixture.vault, '{"version":1}');
  assert.equal(malformedKey.code, 'KEY_INVALID');
  const malformedVault = await vaultLib.unlockVault({ ...fixture.vault, version: 9 }, fixture.keyText);
  assert.equal(malformedVault.code, 'VAULT_INVALID');
});

test('wipe zeroes key bytes and unlock output never contains the key', async () => {
  const fixture = makeVault();
  const parsed = vaultLib.parseKeyFile(fixture.keyText);
  assert.ok(parsed.keyBytes instanceof Uint8Array && parsed.keyBytes.some(byte => byte !== 0));
  vaultLib.wipe(parsed.keyBytes);
  assert.ok(parsed.keyBytes.every(byte => byte === 0));
  const out = await vaultLib.unlockVault(fixture.vault, fixture.keyText);
  assert.ok(!JSON.stringify(out).includes(fixture.keyB64));
});

test('scripts/vault-selftest.js reports only a status object', () => {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const fixture = makeVault();
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'hub-selftest-'));
  try {
    fs.writeFileSync(path.join(dir, 'vault.json'), JSON.stringify(fixture.vault));
    fs.writeFileSync(path.join(dir, 'key.json'), fixture.keyText);
    const good = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'vault-selftest.js'), path.join(dir, 'key.json'), path.join(dir, 'vault.json')], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(good.stdout), { ok: true, code: 'OK', records: 244 });
    assert.equal(good.stdout.includes(fixture.keyB64) || good.stderr.includes(fixture.keyB64), false);
    fs.writeFileSync(path.join(dir, 'other.json'), makeVault().keyText);
    const bad = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'vault-selftest.js'), path.join(dir, 'other.json'), path.join(dir, 'vault.json')], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stdout).code, 'DECRYPT_FAILED');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

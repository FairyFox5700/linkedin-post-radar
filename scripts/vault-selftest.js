#!/usr/bin/env node
'use strict';
// Offline check that a local key file unlocks the committed encrypted vault. It prints ONLY a status object:
// never the key, the plaintext, or any record. Usage: node scripts/vault-selftest.js <key-file.json> [vault.enc.json]
const fs = require('node:fs');
const path = require('node:path');
const { unlockVault } = require('../src/vault.js');

(async () => {
  const [keyPath, vaultPath = path.join(__dirname, '..', 'private-library.enc.json')] = process.argv.slice(2);
  if (!keyPath) { console.log(JSON.stringify({ ok: false, code: 'USAGE' })); process.exit(2); }
  let result;
  try { result = await unlockVault(JSON.parse(fs.readFileSync(vaultPath, 'utf8')), fs.readFileSync(keyPath, 'utf8')); } catch { result = { ok: false, code: 'READ_FAILED' }; }
  console.log(JSON.stringify({ ok: result.ok, code: result.ok ? 'OK' : result.code, records: result.ok ? result.records.length : 0 }));
  process.exit(result.ok ? 0 : 1);
})();

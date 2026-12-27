(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LinkedInVault = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Client-side vault unlock: AES-256-GCM decryption with Web Crypto. This is NOT server authentication: the
  // encrypted library is public ciphertext and anyone holding the key file can decrypt it. Key material is only ever
  // held in local variables for the duration of one unlock and is never stored, logged or returned.
  const VAULT_VERSION = 1;
  const VAULT_ALG = 'A256GCM';
  const VAULT_AAD = 'linkedin-hub-private-library-v1';
  const EXPECTED_RECORD_COUNT = 244;
  const KEY_BYTES = 32;
  const NONCE_BYTES = 12;
  const TAG_BYTES = 16;
  const MAX_CIPHERTEXT_BYTES = 1048576;
  const MAX_KEY_FILE_BYTES = 4096;
  const VAULT_FIELDS = Object.freeze(['version', 'alg', 'aad', 'recordCount', 'nonce', 'ciphertext', 'plaintextSha256']);
  const KEY_FIELD_NAMES = Object.freeze(['key', 'k', 'keyBase64Url']);
  const B64URL = /^[A-Za-z0-9_-]+$/;
  const HEX64 = /^[0-9a-f]{64}$/;

  const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const fail = (code, errors) => ({ ok: false, code, errors: Array.isArray(errors) ? errors : [errors] });

  function b64urlDecode(text, expectedBytes) {
    if (typeof text !== 'string' || !text || !B64URL.test(text) || text.length % 4 === 1) return null;
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
    let binary;
    try { binary = atob(padded); } catch { return null; }
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    // Canonical encoding only: re-encoding must reproduce the input (rejects stray trailing bits).
    if (b64urlEncode(bytes) !== text) return null;
    if (expectedBytes !== undefined && bytes.length !== expectedBytes) return null;
    return bytes;
  }

  function b64urlEncode(bytes) {
    let binary = '';
    for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  const wipe = bytes => { if (bytes && typeof bytes.fill === 'function') bytes.fill(0); };
  const toHex = buffer => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');

  function validateVault(vault) {
    const errors = [];
    if (!isPlain(vault)) return { ok: false, errors: ['The encrypted library is not an object.'] };
    for (const field of Object.keys(vault)) if (!VAULT_FIELDS.includes(field)) errors.push(`Unexpected vault field: ${field.slice(0, 40)}.`);
    for (const field of VAULT_FIELDS) if (!(field in vault)) errors.push(`Missing vault field: ${field}.`);
    if (errors.length) return { ok: false, errors };
    if (vault.version !== VAULT_VERSION) errors.push('Unsupported vault version.');
    if (vault.alg !== VAULT_ALG) errors.push('Unsupported vault algorithm.');
    if (vault.aad !== VAULT_AAD) errors.push('Unexpected vault context (AAD).');
    if (vault.recordCount !== EXPECTED_RECORD_COUNT) errors.push(`The vault must declare ${EXPECTED_RECORD_COUNT} records.`);
    if (!b64urlDecode(vault.nonce, NONCE_BYTES)) errors.push(`The vault nonce must be ${NONCE_BYTES} base64url bytes.`);
    if (typeof vault.ciphertext !== 'string' || vault.ciphertext.length > Math.ceil(MAX_CIPHERTEXT_BYTES * 4 / 3) + 4) errors.push('The vault ciphertext is too large.');
    else {
      const body = b64urlDecode(vault.ciphertext);
      if (!body) errors.push('The vault ciphertext is not canonical base64url.');
      else if (body.length < TAG_BYTES + 2 || body.length > MAX_CIPHERTEXT_BYTES) errors.push('The vault ciphertext length is out of bounds.');
    }
    if (typeof vault.plaintextSha256 !== 'string' || !HEX64.test(vault.plaintextSha256)) errors.push('The vault plaintext hash must be 64 lowercase hex characters.');
    return errors.length ? { ok: false, errors } : { ok: true, errors: [], value: vault };
  }

  // The key file is local-only JSON: { "version": 1, "alg": "A256GCM", "key": "<32 bytes, base64url>" }. Optional
  // "aad" must match the vault context and optional "vaultSha256" must be well-formed hex. Error text never echoes
  // any part of the file.
  function parseKeyFile(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_KEY_FILE_BYTES) return fail('KEY_INVALID', 'The key file is missing or too large.');
    let parsed;
    try { parsed = JSON.parse(text); } catch { return fail('KEY_INVALID', 'The key file is not valid JSON.'); }
    if (!isPlain(parsed)) return fail('KEY_INVALID', 'The key file must be a JSON object.');
    if (parsed.version !== VAULT_VERSION) { parsed = null; return fail('KEY_INVALID', 'The key file version is not supported.'); }
    if (parsed.alg !== VAULT_ALG) { parsed = null; return fail('KEY_INVALID', 'The key file algorithm is not supported.'); }
    const present = KEY_FIELD_NAMES.filter(name => name in parsed);
    if (present.length !== 1) { parsed = null; return fail('KEY_INVALID', 'The key file must contain exactly one key field.'); }
    if ('aad' in parsed && parsed.aad !== VAULT_AAD) { parsed = null; return fail('KEY_INVALID', 'The key file belongs to a different vault context.'); }
    if ('vaultSha256' in parsed && (typeof parsed.vaultSha256 !== 'string' || !HEX64.test(parsed.vaultSha256))) { parsed = null; return fail('KEY_INVALID', 'The key file vault hash is malformed.'); }
    const keyBytes = b64urlDecode(parsed[present[0]], KEY_BYTES);
    parsed = null;
    if (!keyBytes) return fail('KEY_INVALID', `The key must be exactly ${KEY_BYTES} bytes in base64url.`);
    return { ok: true, keyBytes };
  }

  async function sha256Hex(bytes, subtle) { return toHex(await subtle.digest('SHA-256', bytes)); }

  async function unlockVault(vault, keyText, cryptoImpl) {
    const subtle = (cryptoImpl || globalThis.crypto || {}).subtle;
    const checked = validateVault(vault);
    if (!checked.ok) return fail('VAULT_INVALID', checked.errors);
    const parsedKey = parseKeyFile(keyText);
    if (!parsedKey.ok) return parsedKey;
    const keyBytes = parsedKey.keyBytes;
    try {
      if (!subtle) return fail('CRYPTO_UNAVAILABLE', 'Web Crypto is not available in this browser context.');
      const cryptoKey = await subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
      wipe(keyBytes);
      let plain;
      try {
        plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: b64urlDecode(vault.nonce), additionalData: new TextEncoder().encode(vault.aad), tagLength: TAG_BYTES * 8 }, cryptoKey, b64urlDecode(vault.ciphertext)));
      } catch {
        return fail('DECRYPT_FAILED', 'This key file does not unlock this library (wrong or damaged key, or altered library).');
      }
      if (await sha256Hex(plain, subtle) !== vault.plaintextSha256) return fail('INTEGRITY_FAILED', 'The decrypted library failed its integrity check.');
      let records;
      try { records = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)); } catch { return fail('PLAINTEXT_INVALID', 'The decrypted library is not valid JSON.'); }
      if (!Array.isArray(records) || records.length !== vault.recordCount) return fail('PLAINTEXT_INVALID', `The decrypted library must be an array of ${vault.recordCount} records.`);
      return { ok: true, records, errors: [] };
    } catch {
      return fail('UNLOCK_FAILED', 'The library could not be unlocked.');
    } finally {
      wipe(keyBytes);
    }
  }

  return { VAULT_AAD, EXPECTED_RECORD_COUNT, MAX_CIPHERTEXT_BYTES, MAX_KEY_FILE_BYTES, KEY_BYTES, NONCE_BYTES, validateVault, parseKeyFile, unlockVault, b64urlDecode, wipe };
});

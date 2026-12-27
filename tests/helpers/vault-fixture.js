'use strict';
// SYNTHETIC encrypted-vault fixtures. Keys are generated per call at runtime and never written to the repository.
const nodeCrypto = require('node:crypto');
const { syntheticPosts } = require('./synthetic-posts.js');

const AAD = 'linkedin-hub-private-library-v1';
const b64u = buffer => Buffer.from(buffer).toString('base64url');

function makeVault(posts = syntheticPosts(244), options = {}) {
  const key = options.key || nodeCrypto.randomBytes(32);
  const nonce = options.nonce || nodeCrypto.randomBytes(12);
  const plaintext = Buffer.from(options.plaintext !== undefined ? options.plaintext : JSON.stringify(posts), 'utf8');
  const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(options.encryptAad || AAD, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  const vault = {
    version: 1,
    alg: 'A256GCM',
    aad: options.aad || AAD,
    recordCount: options.recordCount === undefined ? posts.length : options.recordCount,
    nonce: b64u(nonce),
    ciphertext: b64u(body),
    plaintextSha256: options.plaintextSha256 || nodeCrypto.createHash('sha256').update(plaintext).digest('hex')
  };
  const keyFile = { version: 1, alg: 'A256GCM', key: b64u(key) };
  return { vault, keyFile, keyText: JSON.stringify(keyFile), posts, keyB64: b64u(key) };
}

module.exports = { makeVault, AAD, b64u };

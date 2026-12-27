import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const check = process.argv.includes('--check');
const option = name => { const index = process.argv.indexOf(name); return index === -1 ? null : process.argv[index + 1]; };
const vaultPath = path.resolve(root, option('--vault') || 'private-library.enc.json');
const output = path.resolve(root, option('--out') || 'index.html');
const VAULT = createRequire(import.meta.url)('../src/vault.js');

// Public Radar data (data.js) is the single source of truth for the Radar module.
const sandbox = { window: {} };
vm.runInNewContext(read('data.js'), sandbox);
const radarPosts = sandbox.window.POSTS;
const radarTopics = sandbox.window.TOPICS;
if (!Array.isArray(radarPosts) || radarPosts.length !== 11) throw new Error(`Expected 11 public Radar posts, received ${radarPosts && radarPosts.length}.`);
if (!Array.isArray(radarTopics) || radarTopics.length !== 10) throw new Error(`Expected 10 topic opportunities, received ${radarTopics && radarTopics.length}.`);

// Privacy gate: the build must never ship a private library.
const hubSource = read('src/hub.js');
if (fs.existsSync(path.join(root, 'posts.json'))) throw new Error('posts.json must not exist in the public repository.');

// Encrypted private library: ciphertext only. The vault is strictly validated, then re-serialised from its known
// fields so nothing else can ride along. Keys and plaintext are never available to the build.
if (!fs.existsSync(vaultPath)) throw new Error('Encrypted vault file is missing.');
let vaultSource;
try { vaultSource = JSON.parse(fs.readFileSync(vaultPath, 'utf8')); } catch { throw new Error('Encrypted vault file is not valid JSON.'); }
const vaultCheck = VAULT.validateVault(vaultSource);
if (!vaultCheck.ok) throw new Error(`Encrypted vault is invalid: ${vaultCheck.errors.join(' ')}`);
const vaultLiteral = JSON.stringify(Object.fromEntries(['version', 'alg', 'aad', 'recordCount', 'nonce', 'ciphertext', 'plaintextSha256'].map(field => [field, vaultSource[field]])));

let html = read('src/template.html');
const replacements = {
  '/*__STYLES__*/': read('src/styles.css'),
  '/*__DATA__*/': read('data.js').replaceAll('</', '<\\/'),
  '/*__CORE__*/': read('src/core.js'),
  '/*__HUB__*/': hubSource,
  '/*__VAULT_DATA__*/': `globalThis.ENCRYPTED_PRIVATE_LIBRARY = ${vaultLiteral};`,
  '/*__VAULT__*/': read('src/vault.js'),
  '/*__APP__*/': read('src/app.js')
};
for (const [marker, value] of Object.entries(replacements)) {
  if (!html.includes(marker)) throw new Error(`Build marker missing: ${marker}`);
  html = html.replace(marker, () => value);
}
if (/\/\*__[A-Z]+__\*\//.test(html)) throw new Error('Unresolved build marker.');
if (!html.includes('<meta name="referrer" content="no-referrer">')) throw new Error('Referrer policy meta tag missing.');
for (const route of ['radar', 'home', 'discover', 'engage', 'create', 'knowledge']) {
  if (!html.includes(`data-route="${route}"`) || !html.includes(`id="view-${route}"`)) throw new Error(`Missing route ${route}.`);
}
if (/<script[^>]+\bsrc=/i.test(html) || /<link[^>]+href=(?!["']?data:)/i.test(html)) throw new Error('External runtime dependency detected.');
if (/\bfetch\s*\(|XMLHttpRequest|sendBeacon|new\s+WebSocket/.test(html)) throw new Error('Network API detected in build output.');
if (/const RAW_POSTS/.test(html)) throw new Error('Private seed array detected in build output.');

if (check) {
  const current = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
  if (current !== html) {
    console.error('index.html is stale: run `npm run build`.');
    process.exit(1);
  }
} else {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, html, 'utf8');
}
console.log(JSON.stringify({ output, radarPosts: radarPosts.length, radarTopics: radarTopics.length, privateSeedPosts: 0, vaultRecords: vaultSource.recordCount, vaultCiphertextBytes: Buffer.from(vaultSource.ciphertext, 'base64url').length, bytes: Buffer.byteLength(html), check }));

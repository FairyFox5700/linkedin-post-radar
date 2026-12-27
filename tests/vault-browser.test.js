const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { launch, findChrome } = require('./helpers/cdp.js');
const { makeVault } = require('./helpers/vault-fixture.js');
const { syntheticPeoplePosts } = require('./helpers/synthetic-posts.js');

const ROOT = path.resolve(__dirname, '..');
const STATE_KEY = 'iryna-linkedin-intelligence-engine-v2';
const HAS_CHROME = Boolean(findChrome());
const skip = HAS_CHROME ? false : 'no local Chromium available for browser QA';

const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'hub-vault-browser-'));
const downloads = path.join(scratch, 'downloads');
fs.mkdirSync(downloads);
const fixture = makeVault(syntheticPeoplePosts());
const other = makeVault();
const siteDir = path.join(scratch, 'site');
const SITE_URL = pathToFileURL(path.join(siteDir, 'index.html')).href;
let browser;

const writeKey = (name, content) => { const file = path.join(scratch, name); fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content)); return file; };
const KEY_FILES = {};

const OVERFLOW_PROBE = `(() => {
  const vw = document.documentElement.clientWidth; const offenders = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('dialog:not([open])')) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed' && el.classList.contains('toast')) continue;
    const r = el.getBoundingClientRect(); if (r.width === 0 && r.height === 0) continue;
    if (r.right > vw + 0.5 || r.left < -0.5) {
      let clipped = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { clipped = true; break; } }
      if (!clipped) offenders.push(el.tagName.toLowerCase() + '.' + String(el.className).slice(0, 40));
    }
  }
  return { vw, sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, offenders: offenders.slice(0, 8) };
})()`;

const storageSnapshot = () => browser.eval(`JSON.stringify({ local: Object.fromEntries(Object.entries(localStorage)), session: Object.fromEntries(Object.entries(sessionStorage)) })`);
const readState = () => browser.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(STATE_KEY)}) || 'null')`);
const privateCount = async () => ((await readState()) || { customPosts: [] }).customPosts.filter(item => item.origin === 'private-import').length;
const click = selector => browser.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
async function assertNoOverflow(label) {
  const probe = await browser.eval(OVERFLOW_PROBE);
  assert.ok(probe.sw <= probe.vw && probe.bw <= probe.vw, `${label}: scrollWidth ${probe.sw}/${probe.bw} > ${probe.vw}`);
  assert.deepEqual(probe.offenders, [], `${label}: elements overflow`);
}
async function unlockWith(file) {
  await browser.setFile('#vaultKeyFile', file);
  await browser.sleep(500);
}
async function fresh(width = 390) {
  await browser.viewport(width, 844);
  await browser.goto(SITE_URL);
  await browser.eval('localStorage.clear(); sessionStorage.clear()');
  await browser.goto(SITE_URL);
}
const goto = async (route, tab) => {
  await browser.eval(`location.hash = '#/${route}'`); await browser.sleep(120);
  if (tab) { await browser.eval(`document.querySelector('[data-action="tab"][data-group="knowledge"][data-tab="${tab}"]').click()`); await browser.sleep(80); }
};

test.before(async () => {
  if (!HAS_CHROME) return;
  fs.mkdirSync(siteDir);
  const vaultPath = path.join(scratch, 'synthetic.enc.json');
  fs.writeFileSync(vaultPath, JSON.stringify(fixture.vault));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--vault', vaultPath, '--out', path.join(siteDir, 'index.html')], { cwd: ROOT, stdio: 'pipe' });
  KEY_FILES.good = writeKey('good-key.json', fixture.keyFile);
  KEY_FILES.wrong = writeKey('wrong-key.json', other.keyFile);
  KEY_FILES.notJson = writeKey('not-json.json', '{oops');
  KEY_FILES.badAlg = writeKey('bad-alg.json', { ...fixture.keyFile, alg: 'A128GCM' });
  KEY_FILES.short = writeKey('short.json', { ...fixture.keyFile, key: fixture.keyB64.slice(0, 40) });
  browser = await launch({ downloadDir: downloads });
});
test.after(async () => {
  if (browser) await browser.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});

test('absent library: Home, Knowledge > Library and Data offer the prominent unlock button with an accurate explanation; Radar stays usable', { skip }, async () => {
  await fresh();
  for (const [route, tab] of [['home'], ['knowledge', 'library'], ['knowledge', 'data']]) {
    await goto(route, tab);
    const info = await browser.eval(`(() => { const view = document.querySelector('.view.active'); const button = view.querySelector('[data-action="unlock-vault"]'); return { label: button && button.textContent.trim(), text: view.textContent }; })()`);
    assert.equal(info.label, 'Unlock my 244-post vault', `${route}/${tab}`);
    for (const phrase of [/encrypted library is hosted/i, /key file stays on your device/i, /decrypts? locally in this browser/i, /no login, backend or network/i, /localStorage/i, /not (?:server )?authentication/i]) assert.match(info.text, phrase, `${route}/${tab}: ${phrase}`);
  }
  assert.equal(await browser.eval(`document.querySelector('#vaultKeyFile').accept`), 'application/json,.json');
  assert.equal(await browser.eval(`document.querySelector('#importFile') !== null`), true, 'raw posts.json import fallback is kept');
  await goto('radar');
  assert.equal(await browser.eval(`document.querySelectorAll('[data-action="send-radar-post"]').length`), 11);
});

test('wrong and malformed keys change nothing: no state, no quarantine record, no download, file input reset', { skip }, async () => {
  await fresh();
  await goto('home');
  const before = await storageSnapshot();
  const downloadsBefore = fs.readdirSync(downloads).length;
  for (const name of ['wrong', 'notJson', 'badAlg', 'short']) {
    await unlockWith(KEY_FILES[name]);
    assert.equal(await browser.eval(`document.querySelector('#sheet').open`), true, `${name}: failure explained in a sheet`);
    const sheet = await browser.eval(`document.querySelector('#sheetBody').textContent`);
    assert.match(sheet, /Nothing was changed/, name);
    assert.equal(await browser.eval(`!!document.querySelector('[data-action="confirm-library-import"]')`), false, `${name}: no import button`);
    assert.equal(await browser.eval(`document.querySelector('#vaultKeyFile').value`), '', `${name}: file input reset`);
    assert.equal(await storageSnapshot(), before, `${name}: storage unchanged`);
    assert.equal(fs.readdirSync(downloads).length, downloadsBefore, `${name}: no download`);
    for (const secret of [fixture.keyB64, other.keyB64]) assert.equal((await browser.eval('document.documentElement.outerHTML')).includes(secret), false, `${name}: key not in DOM`);
    await click('[data-action="close-sheet"]');
  }
  assert.equal(await browser.eval(`Object.keys(localStorage).filter(k => k.includes('quarantine')).length`), 0);
  assert.equal(await privateCount(), 0);
});

test('correct key: preview shows truthful counts, then the 244 synthetic posts import after a pre-import backup; the key is nowhere', { skip }, async () => {
  await fresh();
  await goto('home');
  await unlockWith(KEY_FILES.good);
  assert.equal(await browser.eval(`document.querySelector('#vaultKeyFile').value`), '', 'file input reset immediately');
  const preview = await browser.eval(`document.querySelector('#sheetBody').textContent`);
  assert.match(preview, /244 valid posts/);
  assert.match(preview, /Decrypted locally in this browser/);
  assert.equal(await privateCount(), 0, 'nothing is imported before confirmation');
  await click('[data-action="confirm-library-import"]');
  await browser.sleep(500);
  assert.equal(await privateCount(), 244);
  assert.ok(fs.readdirSync(downloads).some(name => /pre-import-backup/.test(name)), 'pre-import backup downloaded');
  assert.equal(await browser.eval(`document.querySelector('[data-library-count]') && document.querySelector('[data-library-count]').textContent`), '244');
  await goto('home');
  assert.equal(await browser.eval(`!!document.querySelector('.view.active [data-action="unlock-vault"]')`), false, 'unlock card disappears once the library exists');

  // Key is absent from storage, DOM, export and every downloaded file.
  const snapshot = await storageSnapshot();
  assert.equal(snapshot.includes(fixture.keyB64), false, 'key in storage');
  assert.equal((await browser.eval('document.documentElement.outerHTML')).includes(fixture.keyB64), false, 'key in DOM');
  await goto('knowledge', 'data');
  await click('[data-action="export"]');
  await browser.sleep(500);
  const files = fs.readdirSync(downloads);
  assert.ok(files.length >= 2);
  for (const name of files) assert.equal(fs.readFileSync(path.join(downloads, name), 'utf8').includes(fixture.keyB64), false, `key in ${name}`);
  await browser.reload();
  assert.equal(await privateCount(), 244, 'library persists after reload');
  assert.equal((await storageSnapshot()).includes(fixture.keyB64), false);
  assert.equal(await browser.eval(`document.querySelector('#vaultKeyFile').value`), '');
});

test('successful unlock populates People with all 157 unique handles, accurate counts, handle labels and post-URL links only; monitoring stays at the four Radar authors', { skip }, async () => {
  await fresh();
  await goto('home');
  await unlockWith(KEY_FILES.good);
  await click('[data-action="confirm-library-import"]');
  await browser.sleep(500);
  await goto('knowledge', 'people');
  const info = await browser.eval(`(() => {
    const rows = [...document.querySelectorAll('[data-saved-author]')];
    return {
      rows: rows.length,
      handles: new Set(rows.map(row => row.dataset.savedAuthor)).size,
      total: rows.reduce((sum, row) => sum + Number(row.dataset.postCount), 0),
      labels: rows.every(row => row.querySelector('.handle-label') && row.querySelector('.handle-label').textContent.trim() === 'LinkedIn handle'),
      handleText: rows.every(row => row.querySelector('h3').textContent.trim() === '@' + row.dataset.savedAuthor),
      links: rows.flatMap(row => [...row.querySelectorAll('a')].map(a => a.href)),
      linkCounts: rows.every(row => row.querySelectorAll('a[data-post-link]').length === Number(row.dataset.postCount)),
      notMonitored: rows.every(row => !/\bMonitored\b/.test(row.querySelector('.meta').textContent) || /not monitored/i.test(row.querySelector('.meta').textContent)),
      monitoredCards: document.querySelectorAll('.monitored-author').length,
      monitoredNames: [...document.querySelectorAll('.monitored-author h3')].map(node => node.textContent.trim()),
      heading: document.querySelector('[data-saved-authors-count]').textContent.trim()
    };
  })()`);
  assert.equal(info.rows, 157);
  assert.equal(info.handles, 157);
  assert.equal(info.total, 244);
  assert.equal(info.labels, true, 'every author without a verified name is labelled LinkedIn handle');
  assert.equal(info.handleText, true, 'the handle is shown as-is, not turned into a name');
  assert.equal(info.linkCounts, true);
  assert.equal(info.links.length, 244);
  assert.ok(info.links.every(href => /^https:\/\/www\.linkedin\.com\/posts\//.test(href)));
  assert.equal(info.notMonitored, true);
  assert.equal(info.monitoredCards, 4);
  assert.deepEqual(info.monitoredNames, ['Satya Nadella', 'Jensen Huang', 'Amanda K. Silver', 'Mark Russinovich']);
  assert.match(info.heading, /157 authors/);
  assert.equal(await browser.eval(`document.querySelectorAll('[data-saved-author] [data-monitor-schedule]').length`), 0, 'no monitoring schedule is attached to saved authors');
  // Search narrows the list without changing the data.
  await browser.eval(`(() => { const box = document.querySelector('#peopleSearch'); box.value = 'synthetic-author-15'; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await browser.sleep(100);
  const filtered = await browser.eval(`[...document.querySelectorAll('[data-saved-author]')].map(row => row.dataset.savedAuthor)`);
  assert.ok(filtered.length >= 1 && filtered.every(handle => handle.includes('synthetic-author-15')));
  await browser.viewport(320, 640);
  await goto('knowledge', 'people');
  await assertNoOverflow('320 people');
});

test('a plaintext that fails the raw-post validator is rejected all-or-nothing and writes no quarantine record', { skip }, async () => {
  const bad = makeVault(require('./helpers/synthetic-posts.js').syntheticPosts(244).map((post, index) => (index === 3 ? { ...post, url: 'http://example.com/x' } : post)));
  const vaultPath = path.join(scratch, 'bad-plain.enc.json');
  fs.writeFileSync(vaultPath, JSON.stringify(bad.vault));
  const out = path.join(scratch, 'bad-site', 'index.html');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--vault', vaultPath, '--out', out], { cwd: ROOT, stdio: 'pipe' });
  await browser.goto(pathToFileURL(out).href);
  await browser.eval('localStorage.clear(); sessionStorage.clear()');
  await browser.goto(pathToFileURL(out).href);
  const before = await storageSnapshot();
  await unlockWith(writeKey('bad-plain-key.json', bad.keyFile));
  assert.match(await browser.eval(`document.querySelector('#sheetBody').textContent`), /Nothing was changed/);
  assert.equal(await storageSnapshot(), before);
  assert.equal(await browser.eval(`!!document.querySelector('[data-action="confirm-library-import"]')`), false);
});

test('no network requests are made during any unlock flow', { skip }, async () => {
  const external = browser.requests.filter(url => !/^(file:|data:|about:|blob:|chrome:)/.test(url) && !/127\.0\.0\.1/.test(url));
  assert.deepEqual(external, []);
  assert.deepEqual(browser.errors, []);
});

test('320px: unlock card and failure sheet cause no horizontal overflow', { skip }, async () => {
  await fresh(320);
  for (const [route, tab] of [['home'], ['knowledge', 'library'], ['knowledge', 'data']]) {
    await goto(route, tab);
    await assertNoOverflow(`320 ${route}/${tab || ''}`);
  }
  await goto('home');
  await unlockWith(KEY_FILES.wrong);
  await assertNoOverflow('320 failure sheet');
  await click('[data-action="close-sheet"]');
  await unlockWith(KEY_FILES.good);
  await assertNoOverflow('320 preview sheet');
  await click('[data-action="close-sheet"]');
  assert.equal(await privateCount(), 0, 'cancelling the preview imports nothing');
});

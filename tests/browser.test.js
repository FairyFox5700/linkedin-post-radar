const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, findChrome } = require('./helpers/cdp.js');
const { syntheticPosts } = require('./helpers/synthetic-posts.js');

const ROOT = path.resolve(__dirname, '..');
const INDEX_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const STATE_KEY = 'iryna-linkedin-intelligence-engine-v2';
const ROUTES = ['radar', 'home', 'discover', 'engage', 'create', 'knowledge'];
const KNOWLEDGE_TABS = ['profile', 'evidence', 'people', 'library', 'data'];
const VIEWPORTS = [[1280, 800], [390, 844], [320, 640]];
const HAS_CHROME = Boolean(findChrome());
const skip = HAS_CHROME ? false : 'no local Chromium available for browser QA';

const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'hub-browser-test-'));
const downloads = path.join(scratch, 'downloads');
fs.mkdirSync(downloads);
let browser;

const OVERFLOW_PROBE = `(() => {
  const vw = document.documentElement.clientWidth;
  const offenders = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('dialog:not([open])')) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed' && el.classList.contains('toast')) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > vw + 0.5 || r.left < -0.5) {
      let clipped = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === 'auto' || o === 'scroll' || o === 'hidden') { clipped = true; break; }
      }
      if (!clipped) offenders.push(el.tagName.toLowerCase() + '.' + String(el.className).slice(0, 40) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
    }
  }
  return { vw, scrollWidth: document.documentElement.scrollWidth, bodyScroll: document.body.scrollWidth, offenders: offenders.slice(0, 8) };
})()`;

async function visit(route, tab) {
  await browser.eval(`location.hash = '#/${route}'`);
  await browser.sleep(120);
  if (tab) {
    await browser.eval(`document.querySelector('[data-action="tab"][data-group="knowledge"][data-tab="${tab}"]').click()`);
    await browser.sleep(80);
  }
}

async function assertNoOverflow(label) {
  const probe = await browser.eval(OVERFLOW_PROBE);
  assert.ok(probe.scrollWidth <= probe.vw, `${label}: documentElement.scrollWidth ${probe.scrollWidth} > ${probe.vw}`);
  assert.ok(probe.bodyScroll <= probe.vw, `${label}: body.scrollWidth ${probe.bodyScroll} > ${probe.vw}`);
  assert.deepEqual(probe.offenders, [], `${label}: elements extend past the viewport`);
}

const readState = () => browser.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(STATE_KEY)}) || 'null')`);

test.before(async () => {
  if (!HAS_CHROME) return;
  require('node:child_process').execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, stdio: 'pipe' });
  browser = await launch({ downloadDir: downloads });
  await browser.viewport(390, 844);
  await browser.goto(INDEX_URL);
  await browser.eval('localStorage.clear()');
  await browser.goto(INDEX_URL);
});

test.after(async () => {
  if (browser) await browser.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});

test('fresh browser: Radar shows 11 posts and 10 topics, each with Send to Intelligence, and zero private posts', { skip }, async () => {
  await visit('radar');
  const counts = await browser.eval(`({
    posts: document.querySelectorAll('#view-radar [data-radar-post]').length,
    topics: document.querySelectorAll('#view-radar [data-radar-topic]').length,
    postButtons: document.querySelectorAll('#view-radar [data-radar-post] [data-action="send-radar-post"]').length,
    topicButtons: document.querySelectorAll('#view-radar [data-radar-topic] [data-action="send-radar-topic"]').length,
    sendLabel: [...document.querySelectorAll('[data-action^="send-radar"]')].every(b => /Send to Intelligence/.test(b.textContent)),
    monitored: (document.querySelector('#view-radar').textContent.match(/daily 09:00 Europe\\/Dublin; review before adding/g) || []).length
  })`);
  assert.deepEqual([counts.posts, counts.topics, counts.postButtons, counts.topicButtons, counts.sendLabel], [11, 10, 11, 10, true]);
  assert.ok(counts.monitored >= 4, 'four monitored authors must be listed on Radar');
  const state = await readState();
  assert.ok(!state || (state.customPosts || []).length === 0, 'a fresh browser holds no private or custom posts');
  await visit('knowledge', 'library');
  assert.equal(await browser.eval(`document.querySelector('[data-library-count]').textContent.trim()`), '0');
});

test('no network requests leave the page and the privacy note is visible', { skip }, async () => {
  await visit('home');
  assert.equal(await browser.eval(`!!document.querySelector('#privacy-note') && document.querySelector('#privacy-note').getBoundingClientRect().height > 0`), true);
  const external = browser.requests.filter(url => !/^(file:|data:|about:|blob:)/.test(url));
  assert.deepEqual(external, []);
});

test('Send to Intelligence dedupes posts and topics in the real UI', { skip }, async () => {
  await visit('radar');
  const clickFirstPost = () => browser.eval(`document.querySelector('#view-radar [data-action="send-radar-post"]').click()`);
  await clickFirstPost();
  await browser.sleep(80);
  let state = await readState();
  assert.equal(state.customPosts.length, 1);
  assert.equal(state.ideas.length, 1);
  await clickFirstPost();
  await browser.sleep(80);
  state = await readState();
  assert.equal(state.customPosts.length, 1);
  assert.equal(state.ideas.length, 1);
  await browser.eval(`document.querySelector('#view-radar [data-action="send-radar-topic"]').click()`);
  await browser.sleep(80);
  await browser.eval(`document.querySelector('#view-radar [data-action="send-radar-topic"]').click()`);
  await browser.sleep(80);
  state = await readState();
  assert.equal(state.ideas.length, 2);
  assert.equal(state.ideas.filter(idea => idea.sourceKind === 'radar-topic').length, 1);
  assert.equal(state.evidence.length, 0);
  assert.equal(state.drafts.length, 0);
  assert.equal(state.customPosts[0].origin, 'radar');
});

test('every module and Knowledge tab fits without horizontal overflow at desktop, 390px and 320px', { skip }, async () => {
  for (const [width, height] of VIEWPORTS) {
    await browser.viewport(width, height);
    await browser.goto(INDEX_URL);
    for (const route of ROUTES) {
      await visit(route);
      assert.equal(await browser.eval(`document.querySelector('#view-${route}').classList.contains('active')`), true, `${route} view active`);
      await assertNoOverflow(`${width}px ${route}`);
    }
    for (const tab of KNOWLEDGE_TABS) {
      await visit('knowledge', tab);
      await assertNoOverflow(`${width}px knowledge/${tab}`);
    }
  }
});

test('bottom navigation stays fully visible, unclipped and tappable at 320px', { skip }, async () => {
  await browser.viewport(320, 640);
  await browser.goto(INDEX_URL);
  const nav = await browser.eval(`[...document.querySelectorAll('.bottom-nav button')].map(b => {
    const r = b.getBoundingClientRect();
    return { route: b.dataset.route, left: r.left, right: r.right, width: r.width, height: r.height, clipped: b.scrollWidth > b.clientWidth + 1, bottom: r.bottom };
  })`);
  assert.deepEqual(nav.map(item => item.route), ROUTES);
  for (const item of nav) {
    assert.ok(item.left >= 0 && item.right <= 320.5, `${item.route} inside viewport`);
    assert.ok(item.width >= 44 && item.height >= 44, `${item.route} touch target ${item.width}x${item.height}`);
    assert.equal(item.clipped, false, `${item.route} label is clipped`);
    assert.ok(item.bottom <= 640.5, `${item.route} within viewport height`);
  }
});

test('importing a 244-record synthetic posts.json array stores the library locally after a pre-import backup', { skip }, async () => {
  await browser.viewport(390, 844);
  await browser.goto(INDEX_URL);
  const file = path.join(scratch, 'posts.json');
  fs.writeFileSync(file, JSON.stringify(syntheticPosts(244)));
  await visit('knowledge', 'data');
  await browser.setFile('#importFile', file);
  await browser.sleep(300);
  assert.equal(await browser.eval(`document.querySelector('#sheet').open`), true, 'preview sheet opens');
  assert.match(await browser.eval(`document.querySelector('#sheetBody').textContent`), /244/);
  await browser.eval(`document.querySelector('[data-action="confirm-library-import"]').click()`);
  await browser.sleep(600);
  const state = await readState();
  assert.equal(state.customPosts.filter(item => item.origin === 'private-import').length, 244);
  assert.equal(state.meta.libraryImport.count, 244);
  const backups = fs.readdirSync(downloads).filter(name => /pre-import-backup/.test(name));
  assert.ok(backups.length >= 1, `a pre-import backup must be downloaded, saw ${fs.readdirSync(downloads)}`);
  await visit('knowledge', 'library');
  assert.equal(await browser.eval(`document.querySelector('[data-library-count]').textContent.trim()`), '244');
  await browser.reload();
  assert.equal((await readState()).customPosts.filter(item => item.origin === 'private-import').length, 244, 'library persists across reloads');
});

test('with the 244 synthetic records loaded every module still fits at 320px', { skip }, async () => {
  for (const width of [320, 390, 1280]) {
    await browser.viewport(width, 800);
    await browser.goto(INDEX_URL);
    for (const route of ROUTES) { await visit(route); await assertNoOverflow(`loaded ${width}px ${route}`); }
    for (const tab of KNOWLEDGE_TABS) { await visit('knowledge', tab); await assertNoOverflow(`loaded ${width}px knowledge/${tab}`); }
    await browser.eval(`location.hash = '#/discover'`);
    await browser.sleep(100);
    for (const tab of ['ideas', 'trends', 'library']) {
      await browser.eval(`document.querySelector('[data-action="tab"][data-group="discover"][data-tab="${tab}"]').click()`);
      await browser.sleep(100);
      await assertNoOverflow(`loaded ${width}px discover/${tab}`);
    }
  }
  const external = browser.requests.filter(url => !/^(file:|data:|about:|blob:)/.test(url));
  assert.deepEqual(external, []);
});

test('malformed and duplicate payloads are rejected, quarantined and leave the library untouched', { skip }, async () => {
  await browser.viewport(390, 844);
  await browser.goto(INDEX_URL);
  const before = await readState();
  const dup = syntheticPosts(30);
  dup[20] = { ...dup[3] };
  const bad = syntheticPosts(30);
  bad[4].url = 'javascript:alert(1)';
  for (const [name, payload] of [['dup.json', dup], ['bad.json', bad], ['object.json', { not: 'an array' }]]) {
    const file = path.join(scratch, name);
    fs.writeFileSync(file, JSON.stringify(payload));
    await visit('knowledge', 'data');
    await browser.setFile('#importFile', file);
    await browser.sleep(300);
    assert.equal(await browser.eval(`!!document.querySelector('[data-action="confirm-library-import"]')`), false, `${name}: no confirm button for rejected payload`);
    await browser.eval(`document.querySelector('#sheet').open && document.querySelector('#sheetClose').click()`);
  }
  const after = await readState();
  assert.equal(after.customPosts.length, before.customPosts.length);
  const quarantineKeys = await browser.eval(`Object.keys(localStorage).filter(k => k.startsWith(${JSON.stringify(STATE_KEY + '-quarantine-')}))`);
  assert.ok(quarantineKeys.length >= 3, `expected 3 quarantine entries, saw ${quarantineKeys.length}`);
});

test.after(() => { /* scratch cleanup happens in the first after hook */ });

test('a Radar topic idea becomes an evidence-gated draft that cannot be marked used without confirmed evidence', { skip }, async () => {
  await browser.viewport(390, 844);
  await browser.goto(INDEX_URL);
  await browser.eval('localStorage.clear()');
  await browser.goto(INDEX_URL);
  await visit('radar');
  await browser.eval(`document.querySelector('#view-radar [data-action="send-radar-topic"]').click()`);
  await browser.sleep(100);
  await visit('create');
  await browser.eval(`document.querySelector('[data-action="tab"][data-group="create"][data-tab="ideas"]').click()`);
  await browser.sleep(100);
  assert.equal(await browser.eval(`document.querySelectorAll('[data-idea-card]').length`), 1);
  await browser.eval(`document.querySelector('[data-action="open-studio"]').click()`);
  await browser.sleep(100);
  await browser.eval(`document.querySelector('[data-action="generate-draft"]').click()`);
  await browser.sleep(150);
  const state = await readState();
  assert.equal(state.drafts.length, 1, 'draft saved (state validated)');
  assert.equal(state.drafts[0].sourceKind, 'radar-topic');
  assert.equal(state.drafts[0].sourcePostId, '');
  assert.deepEqual(state.drafts[0].evidenceIds, []);
  assert.match(state.drafts[0].text, /\[Add one concrete example or observation from your own work\.\]/);
  assert.equal(state.evidence.length, 0, 'no evidence is invented');
  await browser.eval(`document.querySelector('[data-action="edit-draft"]').click()`);
  await browser.sleep(100);
  assert.equal(await browser.eval(`document.querySelector('[data-action="mark-used"]').disabled`), true);
  await assertNoOverflow('390px draft sheet');
});

test('Phase 1 style backup restores against the imported library through the real UI', { skip }, async () => {
  await browser.viewport(390, 844);
  await browser.goto(INDEX_URL);
  await browser.eval('localStorage.clear()');
  await browser.goto(INDEX_URL);
  const posts = syntheticPosts(12);
  fs.writeFileSync(path.join(scratch, 'lib.json'), JSON.stringify(posts));
  await visit('knowledge', 'data');
  await browser.setFile('#importFile', path.join(scratch, 'lib.json'));
  await browser.sleep(250);
  await browser.eval(`document.querySelector('[data-action="confirm-library-import"]').click()`);
  await browser.sleep(400);
  const id = `li:activity:${posts[3].url.match(/\d{19}/)[0]}`;
  const backup = { version: 2, exportedAt: new Date().toISOString(), state: { ...(await readState()), customPosts: [], triage: { [id]: { status: 'Shortlist', note: 'restored-note', myReaction: '', myComment: '', updatedAt: new Date().toISOString() } } } };
  fs.writeFileSync(path.join(scratch, 'phase1-backup.json'), JSON.stringify(backup));
  await visit('knowledge', 'data');
  await browser.setFile('#importFile', path.join(scratch, 'phase1-backup.json'));
  await browser.sleep(250);
  await browser.eval(`document.querySelector('[data-action="confirm-backup-import"]').click()`);
  await browser.sleep(400);
  const state = await readState();
  assert.equal(state.triage[id].note, 'restored-note');
  assert.equal(state.customPosts.filter(item => item.origin === 'private-import').length, 12);
});

test('the overflow probe really detects a deliberately wide element, and the app threw no page errors', { skip }, async () => {
  await browser.viewport(320, 640);
  await browser.goto(INDEX_URL);
  await browser.eval(`(() => { const d = document.createElement('div'); d.id = 'probe-wide'; d.style.cssText = 'width:600px;height:10px'; document.querySelector('#view-radar').appendChild(d); })()`);
  const probe = await browser.eval(OVERFLOW_PROBE);
  assert.ok(probe.scrollWidth > probe.vw || probe.offenders.length > 0, 'probe must flag the injected 600px element');
  assert.deepEqual(browser.errors, []);
});

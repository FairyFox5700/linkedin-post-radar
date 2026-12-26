const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const ACTIVITY_URL = /https?:\/\/(?:www\.)?linkedin\.com\/posts\/[^\s"'<>)\\]*?\d{19}[^\s"'<>)\\]*/g;

function repoFiles() {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT }).toString().split('\n').filter(Boolean);
  return listed.filter(file => fs.existsSync(path.join(ROOT, file)));
}

test('no posts.json (or similar private library export) is present in the repository tree', () => {
  const offenders = repoFiles().filter(file => /(^|\/)posts\.json$/i.test(file) || /whatsapp|chat\.txt|_chat/i.test(file));
  assert.deepEqual(offenders, []);
});

test('the only LinkedIn post URLs in tracked files are the 11 public Radar posts (and their inlined copy)', () => {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8'), sandbox);
  const allowed = new Set(sandbox.window.POSTS.map(post => post.postUrl));
  assert.equal(allowed.size, 11);
  const stray = [];
  for (const file of repoFiles()) {
    if (/\.(png|jpe?g|gif|webp|ico|zip)$/i.test(file)) continue;
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const url of text.match(ACTIVITY_URL) || []) {
      if (!allowed.has(url) && !/synthetic-author|example/.test(url)) stray.push(`${file}: ${url.slice(0, 80)}`);
    }
  }
  assert.deepEqual(stray, []);
});

test('index.html inlines exactly the 11 public Radar post URLs and nothing else', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const urls = new Set(html.match(ACTIVITY_URL) || []);
  assert.equal(urls.size, 11);
});

test('test fixtures are synthetic: only generated handles and URLs exist under tests/', () => {
  const dir = path.join(ROOT, 'tests');
  const helper = fs.readFileSync(path.join(dir, 'helpers', 'synthetic-posts.js'), 'utf8');
  assert.match(helper, /synthetic-author/);
  const fixtures = require('./helpers/synthetic-posts.js').syntheticPosts(244);
  assert.ok(fixtures.every(post => /^synthetic-author-\d+$/.test(post.handle) && post.url.includes('synthetic-author-')));
  assert.equal(fs.existsSync(path.join(dir, 'fixtures', 'posts.json')), false);
});

test('the privacy note and import flow never send the library anywhere: no outbound APIs in source', () => {
  for (const file of ['src/app.js', 'src/hub.js', 'src/core.js']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(text, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|new\s+WebSocket|EventSource/, file);
  }
});

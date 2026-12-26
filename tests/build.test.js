const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const MODULES = ['radar', 'home', 'discover', 'engage', 'create', 'knowledge'];
const KNOWLEDGE_TABS = ['profile', 'evidence', 'people', 'library', 'data'];

function build() {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, stdio: 'pipe' }).toString();
  return { out, html: fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8') };
}

test('build produces a single-file Hub at the repository root with every module route', () => {
  const { out, html } = build();
  const summary = JSON.parse(out.trim().split('\n').pop());
  assert.equal(summary.radarPosts, 11);
  assert.equal(summary.radarTopics, 10);
  assert.equal(summary.privateSeedPosts, 0);
  assert.equal(path.basename(summary.output), 'index.html');
  for (const route of MODULES) {
    assert.match(html, new RegExp(`data-route="${route}"`), `nav ${route}`);
    assert.match(html, new RegExp(`id="view-${route}"`), `view ${route}`);
  }
  assert.match(html, /width=device-width/);
  assert.match(html, /<title>[^<]*Intelligence Hub/);
});

test('Knowledge exposes Profile, Evidence, People, Library and Data/Backup so all seven concepts are reachable', () => {
  const { html } = build();
  const app = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  for (const tab of KNOWLEDGE_TABS) assert.ok(app.includes(`'${tab}'`), `knowledge tab ${tab}`);
  assert.match(app, /\['profile', 'evidence', 'people', 'library', 'data'\]/);
  assert.match(html, /LinkedInHub/);
});

test('bottom navigation lists Radar first and stays six compact items', () => {
  const { html } = build();
  const nav = html.match(/<nav class="bottom-nav"[\s\S]*?<\/nav>/)[0];
  const routes = [...nav.matchAll(/data-route="([a-z]+)"/g)].map(match => match[1]);
  assert.deepEqual(routes, MODULES);
});

test('built page embeds the public Radar data and carries no private WhatsApp-derived seed array', () => {
  const { html } = build();
  assert.match(html, /window\.POSTS\s*=/);
  assert.match(html, /window\.TOPICS\s*=/);
  assert.doesNotMatch(html, /const RAW_POSTS\s*=/);
  assert.doesNotMatch(html, /posts\.json['"]\s*\)/);
  assert.match(html, /PRIVATE_SEED_POSTS/);
});

test('built page has no external resources, network calls or remote fonts', () => {
  const { html } = build();
  assert.doesNotMatch(html, /<script[^>]+\bsrc=/i);
  assert.doesNotMatch(html, /<link[^>]+href=(?!["']?data:)/i);
  assert.doesNotMatch(html, /<(?:img|iframe|audio|video|source|embed|object)[^>]+\bsrc=["']?https?:/i);
  assert.doesNotMatch(html, /@import|url\(\s*["']?https?:/i);
  assert.doesNotMatch(html, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|new\s+WebSocket|EventSource|importScripts|serviceWorker/);
  assert.doesNotMatch(html, /google-analytics|googletagmanager|gtag\(|plausible|fonts\.googleapis|fonts\.gstatic|cdn\./i);
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'none'/);
  assert.doesNotMatch(csp, /https?:/);
});

test('no automatic LinkedIn action wording and no scraping implementation', () => {
  const { html } = build();
  assert.doesNotMatch(html, /publish automatically|auto-publish|auto-comment|auto-connect|auto-like/i);
  assert.match(html, /No automatic/i);
});

test('visible privacy note says the private library stays in this browser and is not in GitHub', () => {
  const { html } = build();
  assert.match(html, /id="privacy-note"/);
  assert.match(html, /stays in (?:the|this) current browser/i);
  assert.match(html, /not in GitHub/i);
});

test('monitoring copy shows the review-first schedule without claiming the browser runs the monitor', () => {
  const { html } = build();
  assert.match(html, /daily 09:00 Europe\/Dublin; review before adding/);
  assert.match(html, /does not fetch, scrape or check LinkedIn/i);
});

test('storage is clearly labelled as browser localStorage for this phase', () => {
  const { html } = build();
  assert.match(html, /localStorage/);
  assert.match(html, /Phase 1/);
});

test('build --check passes when index.html is current and the build is deterministic', () => {
  const first = build().html;
  const second = build().html;
  assert.equal(first, second);
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--check'], { cwd: ROOT, stdio: 'pipe' }).toString();
  assert.equal(JSON.parse(out.trim().split('\n').pop()).check, true);
});

test('README documents the public Radar and the local posts.json import workflow', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /GitHub Pages/i);
  assert.match(readme, /Radar/);
  assert.match(readme, /posts\.json/);
  assert.match(readme, /source ZIP/i);
  assert.match(readme, /npm run build/);
});

test('page sends no referrer when following LinkedIn links', () => {
  const { html } = build();
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'template.html'), 'utf8'), /<meta name="referrer" content="no-referrer">/);
});

test('Home shows the same monitoring disclaimer as Radar and People (shared source constant)', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const home = app.slice(app.indexOf('function renderHome()'), app.indexOf('function deriveRelationshipOpportunities'));
  assert.match(home, /HUB\.MONITOR_NOTE/);
});

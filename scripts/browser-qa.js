'use strict';
// Browser QA report: loads index.html headlessly at desktop, 390px and 320px, once empty and once with a
// 244-record SYNTHETIC library, and prints scrollWidth vs viewport for every module and Knowledge tab.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch } = require('../tests/helpers/cdp.js');
const { syntheticPosts } = require('../tests/helpers/synthetic-posts.js');

const ROUTES = ['radar', 'home', 'discover', 'engage', 'create', 'knowledge'];
const TABS = ['profile', 'evidence', 'people', 'library', 'data'];
const PROBE = `(() => { const vw = document.documentElement.clientWidth; let bad = 0; for (const el of document.querySelectorAll('body *')) { const s = getComputedStyle(el); if (s.display === 'none' || el.closest('dialog:not([open])') || el.classList.contains('toast')) continue; const r = el.getBoundingClientRect(); if ((r.right > vw + 0.5 || r.left < -0.5) && r.width) bad += 1; } return { vw, sw: document.documentElement.scrollWidth, bad }; })()`;

(async () => {
  const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'hub-qa-'));
  const browser = await launch({ downloadDir: scratch });
  if (!browser) { console.log('No local Chromium available: browser QA skipped.'); return; }
  const url = pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href;
  const library = path.join(scratch, 'posts.json');
  fs.writeFileSync(library, JSON.stringify(syntheticPosts(244)));
  let failures = 0;
  for (const phase of ['empty', 'library-244']) {
    for (const [width, height] of [[1280, 800], [390, 844], [320, 640]]) {
      await browser.viewport(width, height);
      await browser.goto(url);
      if (phase === 'library-244') {
        await browser.eval(`location.hash = '#/knowledge'`); await browser.sleep(100);
        await browser.eval(`document.querySelector('[data-group="knowledge"][data-tab="data"]').click()`);
        const has = await browser.eval(`document.querySelectorAll('[data-library-count]').length`);
        await browser.setFile('#importFile', library); await browser.sleep(250);
        const confirm = await browser.eval(`!!document.querySelector('[data-action="confirm-library-import"]')`);
        if (confirm) { await browser.eval(`document.querySelector('[data-action="confirm-library-import"]').click()`); await browser.sleep(500); }
      }
      const rows = [];
      for (const route of ROUTES) {
        await browser.eval(`location.hash = '#/${route}'`); await browser.sleep(120);
        const targets = route === 'knowledge' ? TABS : [null];
        for (const tab of targets) {
          if (tab) { await browser.eval(`document.querySelector('[data-group="knowledge"][data-tab="${tab}"]').click()`); await browser.sleep(80); }
          const probe = await browser.eval(PROBE);
          const ok = probe.sw <= probe.vw && probe.bad === 0;
          if (!ok) failures += 1;
          rows.push(`${route}${tab ? '/' + tab : ''}:${probe.sw}/${probe.vw}${ok ? '' : ' FAIL(' + probe.bad + ')'}`);
        }
      }
      const nav = await browser.eval(`[...document.querySelectorAll('.bottom-nav button')].map(b => { const r = b.getBoundingClientRect(); return b.scrollWidth <= b.clientWidth + 1 && r.left >= 0 && r.right <= innerWidth + 0.5 ? Math.round(r.width) : -1; })`);
      if (nav.some(value => value < 44 && width < 600) ) failures += 1;
      const stored = await browser.eval(`(JSON.parse(localStorage.getItem('iryna-linkedin-intelligence-engine-v2') || 'null') || { customPosts: [] }).customPosts.length`);
      console.log(`[${phase}] ${width}px stored=${stored} nav=${nav.join(',')} ${rows.join(' ')}`);
    }
  }
  const external = browser.requests.filter(item => !/^(file:|data:|about:|blob:)/.test(item));
  console.log(`external requests: ${external.length}; page errors: ${browser.errors.length}; failures: ${failures}`);
  await browser.close();
  fs.rmSync(scratch, { recursive: true, force: true });
  if (failures || external.length || browser.errors.length) process.exit(1);
})();

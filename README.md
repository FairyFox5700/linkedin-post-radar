# LinkedIn Intelligence Hub

A personal, mobile-first LinkedIn intelligence hub that runs entirely in your browser.

- **Public Radar** (this repository): 11 sourced public posts from four monitored authors and 10 original topic opportunities.
- **Private Knowledge** (your device only): rank, search, trends, duplicates, comments for review, evidence bank, evidence-gated drafts, version history, people and backups for your own saved-post library.

Live site: published from the repository root with **GitHub Pages** (the generated `index.html` is the whole app: no external scripts, fonts, analytics or network calls, so it keeps working offline once loaded).

## Using it

1. **Open the site.** It lands on **Radar**. Everything in Radar works immediately, with no setup.
2. **Use the public Radar.** Filter posts, copy hooks, track workflow status, and press **Send to Intelligence** on any post or topic:
   - a post becomes one local source plus one idea (pressing it again does nothing, so there are no duplicates);
   - a topic becomes one local idea with a stable ID (`idea:radar-topic:<topic-id>`). It never invents personal experience: its evidence slots stay empty until *you* add confirmed evidence.
   Find them under **Create > Ideas**.
3. **Import your private library (optional).** Extract the source ZIP you were given, then open **Knowledge > Data/Backup > Import posts.json or backup** and choose the `posts.json` array from it. The app validates every record, shows a preview, downloads a pre-import backup, and then stores the library in this browser. It never leaves your device.
   - Malformed rows, non-LinkedIn or non-HTTPS URLs, a missing activity ID (it must be the 19 digits inside the `/posts/` path, not only in a query string), or **duplicate activity IDs** reject the whole file. Only a short, bounded error record plus a hash of the rejected file is kept locally (Data/Backup lists it); the rejected file itself is never stored and nothing changes.
   - The preview reports valid, imported and skipped-existing counts: posts that already exist as Radar sources are skipped and stay Radar sources, so the private count can be lower than the file count.
   - Re-importing replaces the previous import (idempotent). Drafts, evidence and notes are kept. If the new file would orphan triage notes, metric readings, captured discussions, ideas or drafts, the import is refused and the app lists what is affected. You can then explicitly choose *replace and remove dependent items*, which needs a separate confirmation checkbox. **Remove imported library** works the same way. Personal evidence, profile and opportunities are never removed.
   - Backups include the Radar workflow statuses. On restore the statuses are validated (allowed values, known Radar IDs) and reconciled with the Intelligence queue (a queued item is never *New*; *Queued* is never shown for an item that is not queued).
   - Phase 1 backups restore against the imported library (import `posts.json` first, then the backup).
4. **Work the modules:** Radar, Home (daily briefing), Discover (ideas, saved-library trends, library search), Engage (recommendations, manual engagement numbers, review-only comment suggestions), Create (ideas, drafts, used), Knowledge (**Profile**, **Evidence**, **People**, **Library**, **Data/Backup**).

## Privacy

- **No private post is in this repository.** The build ships `PRIVATE_SEED_POSTS = []`; `posts.json` is git-ignored and a test fails if it, or any non-Radar LinkedIn post URL, is ever tracked.
- Your imported library, evidence, drafts and notes stay in the current browser's **localStorage** (a Phase 1 integration: state is validated before every save). Clearing site data deletes it, so use **Export complete backup**. Backups contain your private library: keep them private.
- No scraping, no automatic publishing, commenting, messaging, connecting or liking. Comments and drafts are suggestions you review and post yourself.
- Draft text that makes a personal-experience or metric claim is blocked unless it matches confirmed, verified evidence.

## Monitored authors

Satya Nadella, Jensen Huang, Amanda K. Silver and Mark Russinovich are listed in Radar and Knowledge > People as monitored: *daily 09:00 Europe/Dublin; review before adding*. That is a status label only: they are monitored by an external scheduled Hermes job that runs outside this page. **This page does not fetch, scrape or check LinkedIn** (the same disclaimer is shown on Radar, Home and People). New posts are added to `data.js` after you review them.

## Data caveat

Radar counts are visible interactions at collection time, not an engagement rate. Reach, saves, reposts, profile views and conversions are unavailable. Missing counts are shown as *Unknown* and are never treated as zero; ranking keeps "missing" distinct from "entered zero". Trends are labelled as observed in your saved library only, not the wider market.

## Develop

Dependency-free; Node 22+ only (the browser test uses the built-in WebSocket).

```bash
npm test          # unit, build, privacy and headless-browser tests (browser tests skip without a local Chromium)
npm run build     # regenerates index.html from data.js + src/
npm run verify    # tests + `build --check` (fails if index.html is stale)
```

Edit `src/` or `data.js`, run `npm run build`, and commit the regenerated `index.html`. Serve locally with `python3 -m http.server` and open `http://127.0.0.1:8000/`.

## Layout

- `data.js`: public Radar posts and topic opportunities (the only post data in the repo).
- `src/core.js`: deterministic normalisation, ranking, trends, duplicates, grounding lint, drafts, validation.
- `src/hub.js`: Radar to Intelligence, monitored authors, private library import/validation/quarantine, backup merge.
- `src/app.js`, `src/template.html`, `src/styles.css`: the six-module UI.
- `scripts/build.mjs`: inlines everything into one `index.html` and enforces the privacy and no-network gates.
- `tests/`: Node tests with **synthetic** fixtures only (`tests/helpers/synthetic-posts.js`), plus a CDP-driven browser test.
- `schemas/`: state and provider contracts.

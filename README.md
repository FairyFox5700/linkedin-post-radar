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
3. **Unlock your encrypted private library (optional).** When no private library is loaded, **Home**, **Knowledge > Library** and **Knowledge > Data/Backup** show **Unlock my 244-post vault**. Press it and choose your local key file (a JSON file: `{ "version": 1, "alg": "A256GCM", "key": "<32 bytes, base64url>" }`). The encrypted library is hosted with the site; the key file stays on your device. The browser decrypts locally with Web Crypto (AES-256-GCM, exact AAD `linkedin-hub-private-library-v1`), checks the SHA-256 of the plaintext against the value in the vault, and then runs the same all-or-nothing validation, preview, pre-import backup and orphan handling as the `posts.json` import below. A wrong, malformed or mismatched key changes nothing and stores nothing. Valid/imported/skipped-existing counts are shown before you confirm. There is no login, backend or network request.
   - The key is read once into memory, used to import a non-extractable `CryptoKey`, zeroed, and never written to localStorage, sessionStorage, the page, backups, downloads or the rejected-import records. The file input is cleared immediately.
4. **Or import your private library from `posts.json` (fallback).** Extract the source ZIP you were given, then open **Knowledge > Data/Backup > Import posts.json or backup** and choose the `posts.json` array from it. The app validates every record, shows a preview, downloads a pre-import backup, and then stores the library in this browser. It never leaves your device.
   - Malformed rows, non-LinkedIn or non-HTTPS URLs, a missing activity ID (it must be the 19 digits inside the `/posts/` path, not only in a query string), or **duplicate activity IDs** reject the whole file. Only a short, bounded error record plus a hash of the rejected file is kept locally (Data/Backup lists it); the rejected file itself is never stored and nothing changes.
   - The preview reports valid, imported and skipped-existing counts: posts that already exist as Radar sources are skipped and stay Radar sources, so the private count can be lower than the file count.
   - Re-importing replaces the previous import (idempotent). Drafts, evidence and notes are kept. If the new file would orphan triage notes, metric readings, captured discussions, ideas or drafts, the import is refused and the app lists what is affected. You can then explicitly choose *replace and remove dependent items*, which needs a separate confirmation checkbox. **Remove imported library** works the same way. Personal evidence, profile and opportunities are never removed.
   - Backups include the Radar workflow statuses. On restore the statuses are validated (allowed values, known Radar IDs) and reconciled with the Intelligence queue (a queued item is never *New*; *Queued* is never shown for an item that is not queued).
   - Phase 1 backups restore against the imported library (import `posts.json` first, then the backup).
   - **People is filled automatically:** after an import, Knowledge > People lists every distinct handle in your library (for example 157 for the 244-post library) with its saved-post count, top topics and links to its saved LinkedIn post URLs. The source file has no author-name field, so each entry is labelled **LinkedIn handle**: names are never guessed from handles and no profile URL is invented. A record whose handle is the placeholder `unknown` is kept as its own group labelled *No handle recorded*. Saved authors are **not monitored**; only the four Radar authors above carry the monitoring status label.
5. **Work the modules:** Radar, Home (daily briefing), Discover (ideas, saved-library trends, library search), Engage (recommendations, manual engagement numbers, review-only comment suggestions), Create (ideas, drafts, used), Knowledge (**Profile**, **Evidence**, **People**, **Library**, **Data/Backup**).

## Encrypted vault: what it is and is not

This is a **client-side vault unlock**, not authentication.

- The repository and the public site contain **ciphertext only** (`private-library.enc.json`, inlined into `index.html` by the build). No plaintext post, URL, handle or title is committed, and the key file is never in the repository, the build output or the page.
- **Anyone who has the key file can decrypt the library**, and anyone can download the ciphertext (it is public). There are no users, sessions or server-side checks: do not treat it as multi-user access control. Keep the key file private; if it leaks, the library is exposed and must be re-encrypted with a new key (the old ciphertext stays in git history).
- After you unlock and confirm, the decrypted records are stored **unencrypted in this browser's localStorage** (and in any backup you export). Disk encryption, a locked device and a private browser profile are what protect them there.
- **"Signing out" means removing the library:** use *Knowledge > Data/Backup > Remove imported library from this browser*, or clear this site's data. Unlocking again needs the key file again.
- AES-GCM authenticates the ciphertext and its context (AAD), so a modified vault fails to decrypt instead of importing altered posts. Ciphertext length reveals roughly how large the library is.
- Rebuild or rotate: encrypt a new array with a fresh 32-byte key into `private-library.enc.json` (fields `version`, `alg`, `aad`, `recordCount`, `nonce`, `ciphertext`, `plaintextSha256`), then run `npm run build`. The build validates the vault strictly (version 1, `A256GCM`, 12-byte nonce, 244 records, bounded ciphertext) and refuses anything else.
- To confirm a key file works without opening the app: `node scripts/vault-selftest.js <key-file>` prints only `{ok, code, records}`.

## Privacy

- **No plaintext private post is in this repository.** The build ships `PRIVATE_SEED_POSTS = []` plus the encrypted vault (ciphertext); `posts.json` is git-ignored and a test fails if it, or any non-Radar LinkedIn post URL, is ever tracked. A privacy test also scans every tracked file and the built `index.html` for every activity ID, URL, handle and long title of the private source (when it is present on the machine) and requires zero hits.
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
npm run qa        # headless 244-record browser QA at desktop, 390px and 320px
```

Edit `src/` or `data.js`, run `npm run build`, and commit the regenerated `index.html`. Serve locally with `python3 -m http.server` and open `http://127.0.0.1:8000/`.

## Layout

- `data.js`: public Radar posts and topic opportunities (the only post data in the repo).
- `src/core.js`: deterministic normalisation, ranking, trends, duplicates, grounding lint, drafts, validation.
- `src/hub.js`: Radar to Intelligence, monitored authors, private library import/validation/quarantine, backup merge.
- `src/vault.js`: strict vault/key validation and Web Crypto AES-GCM unlock (works in Node and the browser).
- `private-library.enc.json`: the encrypted library (ciphertext only); `build --vault <file> --out <file>` builds a variant (used by tests with a synthetic vault).
- `src/app.js`, `src/template.html`, `src/styles.css`: the six-module UI.
- `scripts/build.mjs`: inlines everything into one `index.html` and enforces the privacy and no-network gates.
- `tests/`: Node tests with **synthetic** fixtures only (`tests/helpers/synthetic-posts.js`), plus a CDP-driven browser test.
- `schemas/`: state and provider contracts.

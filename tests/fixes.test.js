const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { syntheticPosts, activityId } = require('./helpers/synthetic-posts.js');

const ROOT = path.resolve(__dirname, '..');
const core = require('../src/core.js');
const hub = require('../src/hub.js');

const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8'), sandbox);
const RADAR_POSTS = sandbox.window.POSTS;
const RADAR_TOPICS = sandbox.window.TOPICS;
const NOW = new Date('2026-12-26T10:00:00Z');
const RADAR_IDS = { posts: RADAR_POSTS.map(post => post.id), topics: RADAR_TOPICS.map(topic => topic.id) };
const freshState = () => core.createEmptyState([], NOW);

const verified = (description, metrics = []) => ({ id: `ev-${core.hashText(description)}`, kind: 'experience', description, userConfirmed: true, verificationStatus: 'verified', verifiedMetrics: metrics, topics: [] });
const iso = NOW.toISOString();

// ---------- 1. multi-sentence verified evidence ----------
test('two-sentence verified evidence supports each exact sentence and the whole description', () => {
  const evidence = [verified('I migrated the billing service to Azure Functions. I reduced deploy time by 40%.', ['40%'])];
  for (const draft of [
    'I migrated the billing service to Azure Functions. I reduced deploy time by 40%.',
    'I migrated the billing service to Azure Functions.',
    'Context first.\n\nI reduced deploy time by 40%.\n\nThen a lesson.',
    'i migrated the billing service to azure functions'
  ]) {
    const result = core.groundingLint(draft, evidence);
    assert.equal(result.pass, true, `${draft} -> ${JSON.stringify(result.violations)}`);
  }
  const lines = [verified('I built the retrieval harness.\nI measured recall on a held-out set.')];
  assert.equal(core.groundingLint('I measured recall on a held-out set.', lines).pass, true, 'newline separated evidence sentences');
});

test('multi-sentence evidence still rejects object substitution, substrings and merged claims', () => {
  const evidence = [verified('I migrated the billing service to Azure Functions. I reduced deploy time by 40%.', ['40%'])];
  for (const draft of [
    'I migrated the billing service to Kubernetes. I reduced deploy time by 40%.',
    'I migrated the payment service to Azure Functions.',
    'I migrated the billing service.',
    'I migrated the billing service to Azure Functions and I reduced deploy time by 40%.',
    'I migrated the billing service to Azure Functions. I also migrated the invoicing service to AWS Lambda.'
  ]) {
    assert.ok(core.groundingLint(draft, evidence).violations.some(item => item.code === 'UNSUPPORTED_EXPERIENCE'), draft);
  }
});

test('a generated draft from verified two-sentence evidence passes grounding and is reviewable', () => {
  const evidence = [verified('I migrated the billing service to Azure Functions. I reduced deploy time by 40%.', ['40%'])];
  const idea = { centralArgument: 'Production agents need explicit boundaries.', angle: 'Production reality check', topic: 'Agents & MCP', supportingPostIds: [] };
  const draft = core.generateDraft(idea, evidence);
  assert.equal(draft.lint.pass, true, JSON.stringify(draft.lint.violations));
  assert.equal(draft.status, 'REVIEW');
});

// ---------- 6. activity ID must be in the /posts/ path ----------
test('activity ID is read only from the LinkedIn /posts/ path, never from a query string or other path', () => {
  const id = activityId(3);
  assert.equal(core.extractActivityId(`https://www.linkedin.com/posts/a_b-activity-${id}-xy`), id);
  for (const url of [
    `https://www.linkedin.com/posts/no-id-here?activity=${id}`,
    `https://www.linkedin.com/posts/no-id-here?x=1#${id}`,
    `https://www.linkedin.com/feed/update/?id=${id}`,
    `https://www.linkedin.com/feed/update/urn:li:activity:${id}`,
    `https://www.linkedin.com/in/someone?activity=${id}`,
    'not a url'
  ]) assert.equal(core.extractActivityId(url), null, url);
});

test('import, source validation and state validation reject an activity ID that is only in the query string', () => {
  const id = activityId(5);
  const raw = syntheticPosts(3);
  raw[1].url = `https://www.linkedin.com/posts/someone_slug-only?activity=${id}`;
  const result = hub.validateRawPosts(raw);
  assert.equal(result.ok, false);
  assert.deepEqual(result.rejected.map(item => [item.rowIndex, item.code]), [[1, 'NO_ACTIVITY_ID']]);
  const state = freshState();
  state.customPosts.push({ date: '01/12/2026', time: '09:00', handle: 'h', url: `https://www.linkedin.com/posts/slug-only?activity=${id}`, title: 't', topic: 'Other tech', origin: 'manual' });
  assert.equal(core.validateStateV2(state).ok, false);
  assert.equal(hub.validateHubState(state).ok, false);
});

// ---------- 9. quarantine stores bounded metadata only ----------
test('quarantine keeps bounded metadata, errors and a payload hash but never the rejected payload', () => {
  const raw = syntheticPosts(300);
  for (const row of raw) row.title = `SECRET-TITLE-${row.title}`;
  raw.forEach(row => { row.url = 'javascript:alert(1)'; });
  const result = hub.importPrivateLibrary(freshState(), raw, { now: NOW });
  assert.equal(result.ok, false);
  const entry = result.quarantine;
  assert.equal(entry.payload, undefined);
  assert.match(entry.payloadHash, /^[0-9a-f]{8}:\d+$/);
  assert.ok(entry.rows.length <= 50);
  assert.equal(entry.rejectedCount, 300);
  const serialized = JSON.stringify(entry);
  assert.doesNotMatch(serialized, /SECRET-TITLE|synthetic-author|javascript:|fixture-/i);
  assert.ok(serialized.length < 8000, `quarantine entry is bounded (${serialized.length})`);
  const other = hub.makeQuarantineEntry('{"private": "blob ' + 'x'.repeat(50000) + '"}', { reason: 'Invalid JSON '.repeat(100), code: 'INVALID_JSON', payloadKind: 'text' }, NOW);
  assert.equal(other.payload, undefined);
  assert.ok(JSON.stringify(other).length < 2000);
  assert.ok(other.reason.length <= 300);
  assert.notEqual(other.payloadHash, hub.makeQuarantineEntry('different', { reason: 'r', code: 'c', payloadKind: 'text' }, NOW).payloadHash);
});

// ---------- 5. state shape validation ----------
test('state validation rejects malformed meta, settings, corpusVersion, createdAt and lastExportAt', () => {
  const mutate = fn => { const state = freshState(); fn(state); return core.validateStateV2(state); };
  assert.equal(core.validateStateV2(freshState()).ok, true);
  const bad = {
    'meta string': s => { s.meta = 'x'; },
    'meta array': s => { s.meta = []; },
    'lastExportAt number': s => { s.meta.lastExportAt = 12345; },
    'lastExportAt garbage': s => { s.meta.lastExportAt = 'not-a-date'; },
    'lastExportAt object': s => { s.meta.lastExportAt = {}; },
    'editsSinceExport negative': s => { s.meta.editsSinceExport = -1; },
    'editsSinceExport string': s => { s.meta.editsSinceExport = '3'; },
    'briefingCompleted array': s => { s.meta.briefingCompleted = []; },
    'libraryImport string': s => { s.meta.libraryImport = 'x'; },
    'libraryImport bad date': s => { s.meta.libraryImport = { importedAt: 'garbage', count: 1, skippedExisting: 0 }; },
    'libraryImport bad count': s => { s.meta.libraryImport = { importedAt: iso, count: -4, skippedExisting: 0 }; },
    'settings null': s => { s.settings = null; },
    'settings string': s => { s.settings = 'x'; },
    'externalServicesEnabled string': s => { s.settings.externalServicesEnabled = 'yes'; },
    'externalServicesEnabled true': s => { s.settings.externalServicesEnabled = true; },
    'unknown provider': s => { s.settings.activeProvider = 'evil-provider'; },
    'corpusVersion number': s => { s.corpusVersion = 42; },
    'createdAt garbage': s => { s.createdAt = 'garbage'; },
    'createdAt object': s => { s.createdAt = { a: 1 }; },
    'updatedAt garbage': s => { s.updatedAt = 'garbage'; }
  };
  for (const [name, fn] of Object.entries(bad)) assert.equal(mutate(fn).ok, false, name);
  assert.equal(mutate(s => { s.meta.lastExportAt = iso; }).ok, true);
  assert.equal(mutate(s => { s.meta.libraryImport = { importedAt: iso, count: 3, skippedExisting: 1, total: 4 }; }).ok, true);
});

test('coerceStateShape fills missing fields for legacy states, never throws and does not mask malformed values', () => {
  const legacy = { version: 2, profile: core.defaultProfile(), triage: {}, engagementSnapshots: [], evidence: [], comments: [], drafts: [], opportunities: [], feedback: [] };
  const filled = core.coerceStateShape(legacy, NOW);
  assert.equal(core.validateStateV2(filled).ok, true, JSON.stringify(core.validateStateV2(filled).errors));
  assert.equal(filled.meta.lastExportAt, null);
  assert.equal(typeof filled.corpusVersion, 'string');
  assert.equal(filled.settings.externalServicesEnabled, false);
  assert.equal(legacy.meta, undefined, 'input is not mutated');
  for (const hostile of [null, undefined, 5, 'x', [], { version: 2, meta: 'x', settings: 7, createdAt: 9, corpusVersion: [], profile: 'p' }]) {
    assert.doesNotThrow(() => core.coerceStateShape(hostile, NOW));
  }
  assert.equal(core.validateStateV2(core.coerceStateShape({ ...legacy, meta: 'x' }, NOW)).ok, false);
  assert.equal(core.validateStateV2(core.coerceStateShape({ ...legacy, meta: { lastExportAt: 9 } }, NOW)).ok, false);
});

test('readBackup rejects malformed backups without throwing', () => {
  const state = freshState();
  const good = hub.buildBackup(state, {}, NOW);
  assert.equal(hub.readBackup(JSON.parse(JSON.stringify(good)), state, RADAR_IDS, NOW).ok, true);
  const hostile = [
    null, 7, 'x', [], {}, { version: 2 }, { version: 2, state: null }, { version: 2, state: [] }, { version: 2, state: 'x' },
    { version: 2, state: { ...state, meta: 'x' } },
    { version: 2, state: { ...state, meta: { lastExportAt: 99 } } },
    { version: 2, state: { ...state, settings: [] } },
    { version: 2, state: { ...state, corpusVersion: {} } },
    { version: 2, state: { ...state, createdAt: 'nope' } },
    { version: 2, state: { ...state, profile: null } },
    { version: 2, state: { ...state, triage: 5 } },
    { version: 2, state: { ...state, evidence: [null, 4] } }
  ];
  for (const parsed of hostile) {
    let result;
    assert.doesNotThrow(() => { result = hub.readBackup(parsed, state, RADAR_IDS, NOW); }, JSON.stringify(parsed));
    assert.equal(result.ok, false, JSON.stringify(parsed));
    assert.ok(result.errors.length >= 1);
  }
});

// ---------- 4. radar statuses in backups ----------
function stateWithQueuedRadar() {
  let state = freshState();
  state = hub.sendRadarPost(state, RADAR_POSTS[0], { now: NOW }).state;
  state = hub.sendRadarTopic(state, RADAR_TOPICS[0], { now: NOW }).state;
  return state;
}

test('exported backups include the radar status map', () => {
  const radar = { [RADAR_POSTS[0].id]: { status: 'Queued', updatedAt: iso }, [RADAR_TOPICS[1].id]: { status: 'Used', updatedAt: iso } };
  const backup = hub.buildBackup(stateWithQueuedRadar(), radar, NOW);
  assert.equal(backup.version, 2);
  assert.equal(backup.app, 'linkedin-intelligence-hub');
  assert.deepEqual(backup.radarStatus, radar);
  assert.notEqual(backup.radarStatus, radar, 'the map is copied, not shared');
  assert.ok(backup.state && backup.exportedAt);
});

test('restoring a backup validates radar status values and stable radar IDs', () => {
  const state = stateWithQueuedRadar();
  const make = radarStatus => ({ ...hub.buildBackup(state, {}, NOW), radarStatus });
  const read = radarStatus => hub.readBackup(JSON.parse(JSON.stringify(make(radarStatus))), freshState(), RADAR_IDS, NOW);
  const ok = read({ [RADAR_POSTS[0].id]: { status: 'Queued', updatedAt: iso }, [RADAR_TOPICS[0].id]: { status: 'Drafted' } });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.radar[RADAR_POSTS[0].id].status, 'Queued');
  for (const [name, map] of Object.entries({
    'unknown status': { [RADAR_POSTS[0].id]: { status: 'Bogus' } },
    'unknown id': { 'post-does-not-exist': { status: 'Used' } },
    'prototype key': JSON.parse('{"__proto__": {"status": "Used"}}'),
    'array map': [],
    'string map': 'x',
    'entry not object': { [RADAR_POSTS[0].id]: 'Queued' },
    'bad updatedAt': { [RADAR_POSTS[0].id]: { status: 'Queued', updatedAt: 'garbage' } },
    'null map': null
  })) assert.equal(read(map).ok, false, name);
});

test('after restore the radar status and the intelligence queue cannot silently disagree', () => {
  const state = stateWithQueuedRadar();
  const stale = {
    [RADAR_POSTS[0].id]: { status: 'New' },
    [RADAR_TOPICS[0].id]: { status: 'Skip' },
    [RADAR_POSTS[1].id]: { status: 'Queued' },
    [RADAR_TOPICS[2].id]: { status: 'Used' }
  };
  const backup = { ...hub.buildBackup(state, {}, NOW), radarStatus: stale };
  const result = hub.readBackup(JSON.parse(JSON.stringify(backup)), freshState(), RADAR_IDS, NOW);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.radar[RADAR_POSTS[0].id].status, 'Queued', 'queued in Intelligence but New => Queued');
  assert.equal(result.radar[RADAR_TOPICS[0].id].status, 'Skip', 'an explicit user decision is kept');
  assert.equal(result.radar[RADAR_POSTS[1].id].status, 'New', 'Queued without a queue entry => New');
  assert.equal(result.radar[RADAR_TOPICS[2].id].status, 'Used', 'manual statuses unrelated to the queue are kept');
  assert.deepEqual(result.reconciled.map(item => [item.id, item.from, item.to]).sort(), [[RADAR_POSTS[0].id, 'New', 'Queued'], [RADAR_POSTS[1].id, 'Queued', 'New']].sort());
  // An old backup without a radar map keeps the current statuses, reconciled against the restored queue.
  const legacy = { version: 2, exportedAt: iso, state: JSON.parse(JSON.stringify(state)) };
  const restored = hub.readBackup(legacy, freshState(), RADAR_IDS, NOW, { [RADAR_POSTS[3].id]: { status: 'Queued' }, [RADAR_POSTS[4].id]: { status: 'Used' } });
  assert.equal(restored.ok, true);
  assert.equal(restored.radar[RADAR_POSTS[0].id].status, 'Queued');
  assert.equal(restored.radar[RADAR_POSTS[3].id].status, 'New');
  assert.equal(restored.radar[RADAR_POSTS[4].id].status, 'Used');
});

// ---------- 2. explicit replace / remove with orphan reporting ----------
function loadedWithDependents() {
  const raw = syntheticPosts(20);
  let state = hub.importPrivateLibrary(freshState(), raw, { now: NOW }).state;
  const records = hub.libraryRecords(state);
  const at = index => records.find(record => record.activityId === activityId(index)).id;
  state.triage[at(3)] = { status: 'Shortlist', note: 'n', myReaction: '', myComment: '', updatedAt: iso };
  state.triage[at(12)] = { status: 'Shortlist', note: 'keep', myReaction: '', myComment: '', updatedAt: iso };
  state.engagementSnapshots.push({ id: 'm1', postId: at(4), reactions: 1, comments: 1, reposts: 1, capturedAt: iso, source: 'manual' });
  state.comments.push({ id: 'c1', postId: at(5), text: 'x', tag: 'Other', suggestions: [] });
  state.evidence.push(
    { id: 'ev-draft', kind: 'experience', description: 'Personal evidence used by a draft.', topics: [], verifiedMetrics: [], userConfirmed: true, verificationStatus: 'verified' },
    { id: 'ev-free', kind: 'lesson learned', description: 'Unrelated personal evidence.', topics: [], verifiedMetrics: [], userConfirmed: true, verificationStatus: 'verified' }
  );
  const orphanIdea = core.generateIdea(records.find(r => r.id === at(6)), 'Lessons learned', []);
  const keptIdea = core.generateIdea(records.find(r => r.id === at(12)), 'Lessons learned', []);
  keptIdea.supportingPostIds = [at(12), at(3)];
  state.ideas.push(orphanIdea, keptIdea);
  state.drafts.push(
    { id: 'd-orphan', sourcePostId: at(6), angle: 'a', text: 't', status: 'Drafted', evidenceIds: ['ev-draft'], revisions: [] },
    { id: 'd-kept', sourcePostId: at(12), angle: 'a', text: 't', status: 'Drafted', evidenceIds: ['ev-draft'], revisions: [] }
  );
  state.opportunities.push({ id: 'o1', type: 'Mentor', title: 'Person', status: 'Open' });
  assert.equal(hub.validateHubState(state).ok, true, JSON.stringify(hub.validateHubState(state).errors));
  return { raw, state, at };
}

test('replacing a library that would orphan local artifacts fails closed with an actionable report', () => {
  const { raw, state } = loadedWithDependents();
  const before = JSON.stringify(state);
  const smaller = raw.slice(8);
  const result = hub.importPrivateLibrary(state, smaller, { now: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ORPHANED_REFERENCES');
  assert.equal(result.state, undefined);
  assert.equal(result.quarantine, null, 'a valid file is not quarantined');
  assert.deepEqual(result.orphans.counts, { triage: 1, engagementSnapshots: 1, comments: 1, ideas: 1, drafts: 1, ideaReferencesPruned: 1 });
  assert.equal(result.orphans.postCount, 8);
  assert.ok(result.errors.some(message => /reference/i.test(message) && /replace|remove/i.test(message)));
  assert.doesNotMatch(JSON.stringify(result.orphans), /Fixture/, 'the report carries counts, not private titles');
  assert.equal(JSON.stringify(state), before);
});

test('explicit orphan removal replaces the library, removes only dependent artifacts and keeps personal evidence', () => {
  const { raw, state, at } = loadedWithDependents();
  const result = hub.importPrivateLibrary(state, raw.slice(8), { now: NOW, removeOrphans: true });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.removed.counts.drafts, 1);
  const next = result.state;
  assert.equal(hub.validateHubState(next).ok, true);
  assert.equal(hub.libraryRecords(next).length, 12);
  assert.deepEqual(Object.keys(next.triage), [at(12)]);
  assert.equal(next.engagementSnapshots.length, 0);
  assert.equal(next.comments.length, 0);
  assert.deepEqual(next.ideas.map(idea => idea.sourcePostId), [at(12)]);
  assert.deepEqual(next.ideas[0].supportingPostIds, [at(12)]);
  assert.deepEqual(next.drafts.map(draft => draft.id), ['d-kept']);
  assert.deepEqual(next.evidence.map(item => item.id), ['ev-draft', 'ev-free'], 'personal evidence is never removed');
  assert.equal(next.opportunities.length, 1);
  assert.equal(state.drafts.length, 2, 'input state untouched');
});

test('removal with nothing dependent works by default; with dependents it is blocked until explicitly confirmed', () => {
  const clean = hub.importPrivateLibrary(freshState(), syntheticPosts(10), { now: NOW }).state;
  const simple = hub.removeImportedLibrary(clean);
  assert.equal(simple.ok, true);
  assert.equal(hub.libraryRecords(simple.state).length, 0);
  assert.equal(simple.state.meta.libraryImport, undefined);

  const { state, at } = loadedWithDependents();
  const radarState = hub.sendRadarPost(state, RADAR_POSTS[0], { now: NOW }).state;
  const plan = hub.planLibraryRemoval(radarState);
  assert.equal(plan.counts.drafts, 2);
  const blocked = hub.removeImportedLibrary(radarState);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'ORPHANED_REFERENCES');
  assert.equal(blocked.state, undefined);
  const forced = hub.removeImportedLibrary(radarState, { removeDependents: true });
  assert.equal(forced.ok, true, JSON.stringify(forced.errors));
  const next = forced.state;
  assert.equal(hub.libraryRecords(next).length, 0);
  assert.equal(next.customPosts.filter(item => item.origin === 'radar').length, 1, 'Radar sources stay');
  assert.equal(next.ideas.filter(idea => idea.sourceKind === 'radar-post').length, 1, 'Radar ideas stay');
  assert.equal(next.drafts.length, 0);
  assert.equal(next.evidence.length, 2);
  assert.equal(next.opportunities.length, 1);
  assert.equal(next.triage[at(3)], undefined);
  assert.equal(hub.validateHubState(next).ok, true);
});

// ---------- 10. imported vs skipped-existing counts ----------
test('import reports valid records, imported records and skipped-existing records separately', () => {
  const radarState = hub.sendRadarPost(freshState(), RADAR_POSTS[0], { now: NOW }).state;
  const radarActivity = core.extractActivityId(RADAR_POSTS[0].postUrl);
  const raw = syntheticPosts(244).slice(0, 243);
  raw.push({ date: '01/12/2026', time: '09:00', handle: 'someone', url: `https://www.linkedin.com/posts/someone_overlap-activity-${radarActivity}-abcd`, title: 'Overlap', topic: 'Other tech' });
  const result = hub.importPrivateLibrary(radarState, raw, { now: NOW });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.total, 244);
  assert.equal(result.imported, 243);
  assert.equal(result.skippedExisting, 1);
  assert.equal(hub.libraryRecords(result.state).length, 243);
  assert.deepEqual(
    { total: result.state.meta.libraryImport.total, count: result.state.meta.libraryImport.count, skippedExisting: result.state.meta.libraryImport.skippedExisting },
    { total: 244, count: 243, skippedExisting: 1 }
  );
  assert.equal(hub.validateHubState(result.state).ok, true);
});

// ---------- 8. failed saves never leave mutated state ----------
test('applyMutation returns a new state on success and leaves the original untouched when validation fails', () => {
  const state = freshState();
  const before = JSON.stringify(state);
  const good = hub.applyMutation(state, next => { next.opportunities.push({ id: 'o1', type: 'Mentor', title: 'T', status: 'Open' }); }, { now: NOW });
  assert.equal(good.ok, true);
  assert.equal(good.state.opportunities.length, 1);
  assert.equal(good.state.meta.editsSinceExport, 1);
  assert.equal(good.state.updatedAt, iso);
  assert.equal(JSON.stringify(state), before);
  const bad = hub.applyMutation(state, next => { next.opportunities.push({ id: 5 }); }, { now: NOW });
  assert.equal(bad.ok, false);
  assert.equal(bad.state, undefined);
  assert.equal(JSON.stringify(state), before, 'failed mutation does not touch the caller state');
  const aborted = hub.applyMutation(state, () => false, { now: NOW });
  assert.equal(aborted.ok, false);
  const threw = hub.applyMutation(state, () => { throw new Error('boom'); }, { now: NOW });
  assert.equal(threw.ok, false);
  assert.equal(JSON.stringify(state), before);
});

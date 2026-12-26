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

function freshState() {
  return core.createEmptyState([], NOW);
}

test('ships exactly 0 private seed posts and the public Radar keeps 11 posts and 10 topics', () => {
  assert.equal(hub.PRIVATE_SEED_POSTS.length, 0);
  assert.equal(Object.isFrozen(hub.PRIVATE_SEED_POSTS), true);
  assert.equal(RADAR_POSTS.length, 11);
  assert.equal(RADAR_TOPICS.length, 10);
  assert.equal(new Set(RADAR_POSTS.map(post => post.id)).size, 11);
  assert.equal(new Set(RADAR_TOPICS.map(topic => topic.id)).size, 10);
});

test('four Radar authors are shown as monitored with the review-first schedule and no in-app monitoring claim', () => {
  const authors = hub.monitoredAuthors(RADAR_POSTS);
  assert.deepEqual(authors.map(item => item.name).sort(), ['Amanda K. Silver', 'Jensen Huang', 'Mark Russinovich', 'Satya Nadella']);
  for (const author of authors) {
    assert.equal(author.status, 'monitored');
    assert.equal(author.schedule, 'daily 09:00 Europe/Dublin; review before adding');
    assert.equal(author.runsInBrowser, false);
    assert.ok(author.postCount >= 1);
    assert.match(author.profileUrl, /^https:\/\/www\.linkedin\.com\/in\//);
  }
  assert.match(hub.MONITOR_NOTE, /does not fetch|never fetch/i);
  assert.doesNotMatch(hub.MONITOR_NOTE, /this app (?:runs|checks|monitors)/i);
});

test('Send to Intelligence turns a Radar post into one local source and one idea and dedupes repeat sends', () => {
  const state = freshState();
  const post = RADAR_POSTS[0];
  const first = hub.sendRadarPost(state, post, { now: NOW });
  assert.equal(first.added, true);
  assert.equal(first.state.customPosts.length, 1);
  assert.equal(first.state.ideas.length, 1);
  assert.equal(first.state.customPosts[0].origin, 'radar');
  assert.equal(first.state.customPosts[0].radarId, post.id);
  assert.equal(first.state.ideas[0].sourcePostId, first.postId);
  assert.equal(core.validateStateV2(first.state, new Set([first.postId])).ok, true);
  assert.equal(state.customPosts.length, 0, 'input state must not be mutated');

  const second = hub.sendRadarPost(first.state, post, { now: new Date('2026-12-27T10:00:00Z') });
  assert.equal(second.added, false);
  assert.equal(second.state.customPosts.length, 1);
  assert.equal(second.state.ideas.length, 1);
  assert.equal(second.ideaId, first.ideaId);
  assert.equal(second.postId, first.postId);
});

test('Send to Intelligence never converts missing Radar engagement into zero or invents evidence', () => {
  let state = freshState();
  for (const post of RADAR_POSTS) state = hub.sendRadarPost(state, post, { now: NOW }).state;
  assert.equal(state.customPosts.length, 11);
  assert.equal(state.ideas.length, 11);
  assert.equal(state.engagementSnapshots.length, 0);
  assert.equal(state.evidence.length, 0);
  assert.equal(state.drafts.length, 0);
  const ids = new Set(state.customPosts.map(item => core.normalizePost(item, 0).id));
  assert.equal(ids.size, 11);
  assert.equal(core.validateStateV2(state, ids).ok, true);
});

test('sending a topic creates a stable local idea without personal experience or drafts and dedupes', () => {
  const state = freshState();
  const topic = RADAR_TOPICS[0];
  const first = hub.sendRadarTopic(state, topic, { now: NOW });
  const again = hub.sendRadarTopic(first.state, topic, { now: new Date('2027-01-05T00:00:00Z') });
  const independent = hub.sendRadarTopic(freshState(), topic, { now: new Date('2030-01-01T00:00:00Z') });
  assert.equal(first.added, true);
  assert.equal(again.added, false);
  assert.equal(first.ideaId, independent.ideaId, 'idea id must be stable across states and clocks');
  assert.match(first.ideaId, /^idea:radar-topic:/);
  assert.equal(again.state.ideas.length, 1);
  const idea = first.state.ideas[0];
  assert.equal(idea.sourceKind, 'radar-topic');
  assert.equal(idea.sourcePostId, '');
  assert.equal(idea.topicId, topic.id);
  assert.equal(idea.personalExperienceClaimed, false);
  assert.ok(idea.evidenceNeeded.length >= 1);
  assert.equal(first.state.evidence.length, 0);
  assert.equal(first.state.drafts.length, 0);
  assert.equal(first.state.customPosts.length, 0);
  assert.equal(core.validateStateV2(first.state, new Set()).ok, true);
  assert.equal(hub.sendRadarTopic(first.state, topic, { now: NOW }).state.ideas.length, 1);
  for (const other of RADAR_TOPICS) assert.match(hub.sendRadarTopic(freshState(), other, { now: NOW }).ideaId, /^idea:radar-topic:topic-/);
});

test('the radar-topic validator exemption is narrow: a plain idea with an empty source post is still rejected', () => {
  const state = freshState();
  state.ideas.push({ id: 'idea:x', sourcePostId: '', angle: 'a', headline: 'h', centralArgument: 'c', supportingPostIds: [], evidenceNeeded: [] });
  assert.equal(core.validateStateV2(state, new Set()).ok, false);
});

test('private array import accepts 244 valid records and stores them as private-import sources', () => {
  const raw = syntheticPosts(244);
  const result = hub.importPrivateLibrary(freshState(), raw, { now: NOW });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.imported, 244);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.quarantine, null);
  assert.equal(result.state.customPosts.filter(item => item.origin === 'private-import').length, 244);
  assert.equal(result.state.meta.libraryImport.count, 244);
  assert.equal(hub.libraryRecords(result.state).length, 244);
  const check = hub.validateHubState(result.state);
  assert.equal(check.ok, true, JSON.stringify(check.errors));
  assert.equal(core.normalizePosts(result.state.customPosts).quarantine.length, 0);
});

test('re-importing the same library is idempotent because it replaces the previous private import', () => {
  const raw = syntheticPosts(244);
  const once = hub.importPrivateLibrary(freshState(), raw, { now: NOW });
  const twice = hub.importPrivateLibrary(once.state, raw, { now: NOW });
  assert.equal(twice.ok, true);
  assert.equal(twice.state.customPosts.length, 244);
});

test('import rejects malformed payloads atomically and quarantines them without touching state', () => {
  const state = freshState();
  const before = JSON.stringify(state);
  const base = syntheticPosts(5);
  const cases = {
    'not an array': { posts: base },
    'null item': [...base, null],
    'missing url': [...base, { ...syntheticPosts(6)[5], url: undefined }],
    'javascript url': [...base, { ...syntheticPosts(6)[5], url: 'javascript:alert(1)//7400000000000000000' }],
    'non-linkedin host': [...base, { ...syntheticPosts(6)[5], url: `https://example.com/posts/x-activity-${activityId(5)}` }],
    'http url': [...base, { ...syntheticPosts(6)[5], url: `http://www.linkedin.com/posts/x-activity-${activityId(5)}` }],
    'no activity id': [...base, { ...syntheticPosts(6)[5], url: 'https://www.linkedin.com/posts/no-activity-id-here' }],
    'bad date': [...base, { ...syntheticPosts(6)[5], date: '2026-31-31' }],
    'non-string title': [...base, { ...syntheticPosts(6)[5], title: 42 }],
    'non-string topic': [...base, { ...syntheticPosts(6)[5], topic: null }],
    'non-string handle': [...base, { ...syntheticPosts(6)[5], handle: {} }]
  };
  for (const [name, payload] of Object.entries(cases)) {
    const result = hub.importPrivateLibrary(state, payload, { now: NOW });
    assert.equal(result.ok, false, name);
    assert.equal(result.state, undefined, `${name}: no next state may be returned`);
    assert.ok(result.errors.length >= 1, name);
    assert.ok(result.quarantine && result.quarantine.reason, `${name}: payload must be quarantined`);
    assert.equal(JSON.stringify(state), before, `${name}: state must be untouched`);
  }
});

test('import rejects duplicate activity IDs inside the payload and reports the offending rows', () => {
  const raw = syntheticPosts(244);
  raw[200] = { ...raw[10], title: 'A different title for the same activity' };
  const result = hub.importPrivateLibrary(freshState(), raw, { now: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.imported, 0);
  assert.deepEqual(result.rejected.map(item => [item.rowIndex, item.code]), [[200, 'DUPLICATE_ACTIVITY_ID']]);
  assert.equal(result.quarantine.rejectedCount, 1);
});

test('validateRawPosts reports every malformed row and accepts unknown topics as Other tech', () => {
  const raw = syntheticPosts(4);
  raw[1].title = 7;
  raw[2].topic = 'Some brand new topic';
  const result = hub.validateRawPosts(raw);
  assert.equal(result.ok, false);
  assert.equal(result.accepted.length, 3);
  assert.deepEqual(result.rejected.map(item => item.rowIndex), [1]);
  assert.equal(hub.validateRawPosts([raw[2]]).accepted[0].record.source.topic, 'Other tech');
  assert.equal(hub.validateRawPosts([]).ok, false, 'an empty array is not a library');
});

test('import skips posts already present from Radar and leaves the Radar source in place', () => {
  const radarState = hub.sendRadarPost(freshState(), RADAR_POSTS[0], { now: NOW }).state;
  const radarActivity = core.extractActivityId ? core.extractActivityId(RADAR_POSTS[0].postUrl) : RADAR_POSTS[0].postUrl.match(/\d{19}/)[0];
  const raw = syntheticPosts(10);
  raw.push({ date: '01/12/2026', time: '09:00', handle: 'someone', url: `https://www.linkedin.com/posts/someone_overlap-activity-${radarActivity}-abcd`, title: 'Overlap with radar', topic: 'Other tech' });
  const result = hub.importPrivateLibrary(radarState, raw, { now: NOW });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.imported, 10);
  assert.equal(result.skippedExisting, 1);
  assert.equal(result.state.customPosts.length, 11);
  assert.equal(result.state.customPosts.filter(item => item.origin === 'radar').length, 1);
});

test('import refuses a replacement that would orphan existing drafts, evidence links or triage', () => {
  const loaded = hub.importPrivateLibrary(freshState(), syntheticPosts(20), { now: NOW }).state;
  const target = hub.libraryRecords(loaded)[3];
  loaded.triage[target.id] = { status: 'Shortlist', note: '', myReaction: '', myComment: '', updatedAt: NOW.toISOString() };
  const smaller = syntheticPosts(2);
  const result = hub.importPrivateLibrary(loaded, smaller, { now: NOW });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(message => /unknown post|reference/i.test(message)));
  assert.equal(hub.libraryRecords(loaded).length, 20);
});

test('hub state validation rejects duplicate activity IDs across custom sources', () => {
  const state = hub.importPrivateLibrary(freshState(), syntheticPosts(5), { now: NOW }).state;
  state.customPosts.push({ ...state.customPosts[0], title: 'duplicate id' });
  const check = hub.validateHubState(state);
  assert.equal(check.ok, false);
  assert.ok(check.errors.some(message => /duplicate/i.test(message)));
});

test('a Phase 1 style backup restores against an already imported library', () => {
  const library = hub.importPrivateLibrary(freshState(), syntheticPosts(30), { now: NOW }).state;
  const record = hub.libraryRecords(library)[7];
  const phase1 = core.createEmptyState([], NOW);
  phase1.triage[record.id] = { status: 'Shortlist', note: 'kept', myReaction: '', myComment: '', updatedAt: NOW.toISOString() };
  assert.equal(hub.validateHubState(phase1).ok, false, 'orphan references fail without the library');
  const merged = hub.mergeLibraryIntoBackup(phase1, library);
  assert.equal(hub.validateHubState(merged).ok, true);
  assert.equal(merged.triage[record.id].note, 'kept');
  assert.equal(hub.libraryRecords(merged).length, 30);
});

test('radar topics map onto the library topic taxonomy and unknown topics fall back to Other tech', () => {
  for (const post of RADAR_POSTS) {
    const source = hub.radarPostToSource(post);
    assert.ok(Object.prototype.hasOwnProperty.call(core.DEFAULT_TOPIC_WEIGHTS, source.topic), `${post.id} -> ${source.topic}`);
    assert.match(source.date, /^\d{2}\/\d{2}\/\d{4}$/);
    assert.equal(source.url, post.postUrl);
    assert.equal(source.origin, 'radar');
  }
  assert.equal(hub.mapRadarTopic('Completely unknown'), 'Other tech');
});

test('library trends over imported records stay labelled as saved-library only', () => {
  const state = hub.importPrivateLibrary(freshState(), syntheticPosts(244), { now: NOW }).state;
  const trends = core.computeSavedLibraryTrends(hub.libraryRecords(state));
  assert.ok(trends.length > 0);
  assert.ok(trends.every(item => /saved library/i.test(item.scope) && item.label === 'OBSERVED_DERIVED'));
});

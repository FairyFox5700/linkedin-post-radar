const test = require('node:test');
const assert = require('node:assert/strict');
const { syntheticPosts } = require('./helpers/synthetic-posts.js');

const posts = syntheticPosts(244);
const core = require('../src/core.js');

const fixedNow = new Date('2026-10-01T00:00:00Z');

test('normalizes all 244 posts into unique stable records', () => {
  const normalized = core.normalizePosts(posts);
  assert.equal(normalized.records.length, 244);
  assert.equal(normalized.quarantine.length, 0);
  assert.equal(new Set(normalized.records.map(x => x.id)).size, 244);
  assert.ok(normalized.records.every(x => /^li:activity:\d{19}$/.test(x.id)));
  assert.ok(normalized.records.every(x => x.collectedAt.endsWith('Z')));
  assert.ok(normalized.records.every(x => !/\d{15,}/.test(x.titleClean)));
  assert.ok(normalized.records.every(x => ['OBSERVED', 'OBSERVED_DERIVED'].includes(x.publicationLabel)));
});

test('normalization is deterministic and preserves source provenance', () => {
  const first = core.normalizePosts(posts).records;
  const second = core.normalizePosts(posts).records;
  assert.deepEqual(first, second);
  assert.equal(first[0].provenance.source, 'posts.json');
  assert.equal(first[0].provenance.rowIndex, 0);
  assert.equal(first[0].source.titleRaw, posts[0].title);
});

test('migrates v1 state losslessly without mutating the input', () => {
  const post = posts[0];
  const v1 = {
    [post.url]: {
      likes: '120', comments: '14', reposts: '6', status: 'Drafted',
      draft: 'A reviewable draft', angle: '.NET / Azure translation',
      central: 'A bounded central argument', example: 'A real example', note: 'Keep this'
    }
  };
  const snapshot = structuredClone(v1);
  const corpus = core.normalizePosts(posts).records;
  const v2 = core.migrateV1State(v1, corpus, new Date('2026-10-01T12:00:00Z'));
  assert.deepEqual(v1, snapshot);
  assert.equal(v2.version, 2);
  assert.equal(v2.engagementSnapshots.length, 1);
  assert.equal(v2.engagementSnapshots[0].reactions, 120);
  assert.equal(v2.triage[corpus[0].id].status, 'Drafted');
  assert.equal(v2.drafts.length, 1);
  assert.equal(v2.drafts[0].revisions.length, 1);
  assert.equal(v2.evidence.length, 1);
  assert.equal(v2.evidence[0].verificationStatus, 'unverified');
  assert.equal(v2.legacy.v1Preserved, true);
});

test('migration is idempotent for v2 state', () => {
  const corpus = core.normalizePosts(posts).records;
  const v2 = core.createEmptyState(corpus, fixedNow);
  assert.equal(core.migrateAnyState(v2, corpus, fixedNow), v2);
});

test('ranking distinguishes missing engagement from an entered zero', () => {
  const record = core.normalizePosts(posts).records[0];
  const missing = core.scorePost(record, {}, { asOf: fixedNow, topicWeights: core.DEFAULT_TOPIC_WEIGHTS });
  const measuredZero = core.scorePost(record, { reactions: 0, comments: 0, reposts: 0 }, { asOf: fixedNow, topicWeights: core.DEFAULT_TOPIC_WEIGHTS });
  assert.equal(missing.components.engagement.value, null);
  assert.equal(measuredZero.components.engagement.value, 0);
  assert.ok(missing.confidence < measuredZero.confidence);
  assert.equal(missing.band, 'topic-only');
  assert.equal(measuredZero.band, 'measured');
  const contributionSum = Object.values(measuredZero.components)
    .filter(x => x.value !== null)
    .reduce((sum, x) => sum + x.contribution, 0);
  assert.ok(Math.abs(contributionSum - measuredZero.score) < 0.02);
});

test('ranking is deterministic with an injected clock and engagement is monotonic', () => {
  const record = core.normalizePosts(posts).records[0];
  const config = { asOf: fixedNow, topicWeights: core.DEFAULT_TOPIC_WEIGHTS };
  const low = core.scorePost(record, { reactions: 10, comments: 1, reposts: 0 }, config);
  const high = core.scorePost(record, { reactions: 10, comments: 10, reposts: 2 }, config);
  assert.deepEqual(low, core.scorePost(record, { reactions: 10, comments: 1, reposts: 0 }, config));
  assert.ok(high.score >= low.score);
});

test('missing engagement never boosts a score above the same post with measured activity', () => {
  const record = core.normalizePosts(posts).records[0];
  const config = { asOf: new Date('2026-12-16T00:00:00Z'), topicWeights: core.DEFAULT_TOPIC_WEIGHTS, novelty: 100, evidenceFit: 0 };
  const missing = core.scorePost(record, {}, config);
  const measured = core.scorePost(record, { reactions: 3, comments: 0, reposts: 0 }, config);
  assert.ok(measured.score > missing.score, `${measured.score} should be greater than ${missing.score}`);
});

test('duplicate baseline groups reordered or repeated title slugs without merging short titles', () => {
  const corpus = core.normalizePosts(posts).records;
  const result = core.detectDuplicateClusters(corpus);
  assert.equal(result.clusters.length, 242);
  const short = corpus.filter(x => x.titleTokens.length <= 2);
  assert.ok(short.every(x => result.membership[x.id].method !== 'near'));
  assert.ok(result.clusters.some(c => c.members.length > 1));
});

test('grounding lint blocks unsupported personal experience and unsupported metrics', () => {
  const draft = 'I built the system and reduced latency by 40%.';
  const result = core.groundingLint(draft, []);
  assert.equal(result.pass, false);
  assert.ok(result.violations.some(x => x.code === 'UNSUPPORTED_EXPERIENCE'));
  assert.ok(result.violations.some(x => x.code === 'UNSUPPORTED_METRIC'));
  assert.match(result.safeText, /\[Add one concrete example/);
});

test('grounding lint accepts a supported user claim with matching metric evidence', () => {
  const evidence = [{
    id: 'ev-1', kind: 'experience', description: 'I built the system and reduced latency by 40%.',
    userConfirmed: true, verificationStatus: 'verified', verifiedMetrics: ['40%']
  }];
  const result = core.groundingLint('I built the system and reduced latency by 40%.', evidence);
  assert.equal(result.pass, true);
  assert.equal(result.violations.length, 0);
});

test('grounding lint blocks unresolved evidence placeholders', () => {
  const result = core.groundingLint('A useful claim.\n\n[Add one concrete example or observation from your own work.]', []);
  assert.equal(result.pass, false);
  assert.ok(result.violations.some(x => x.code === 'UNRESOLVED_PLACEHOLDER'));
});

test('grounding lint blocks empty drafts and varied unsupported experience wording', () => {
  assert.ok(core.groundingLint('   ', []).violations.some(x => x.code === 'EMPTY_DRAFT'));
  for (const draft of [
    'At work I deployed it to production.',
    'In my last project the team cut latency.',
    'I wrote a service for this workflow.',
    'My team rolled out the change.'
  ]) {
    assert.ok(core.groundingLint(draft, []).violations.some(x => x.code === 'UNSUPPORTED_EXPERIENCE'), draft);
  }
});

test('grounding metrics require exact verifiedMetrics and experience must match evidence', () => {
  const unrelated = [{
    id: 'ev-x', kind: 'experience', description: 'I built an agent prototype.',
    userConfirmed: true, verificationStatus: 'verified', verifiedMetrics: ['140']
  }];
  const result = core.groundingLint('I reduced costs by 4%.', unrelated);
  assert.ok(result.violations.some(x => x.code === 'UNSUPPORTED_EXPERIENCE'));
  assert.ok(result.violations.some(x => x.code === 'UNSUPPORTED_METRIC'));
});

test('grounding rejects object substitution and additional experience verbs', () => {
  const evidence = [{
    id: 'ev-migrate', kind: 'experience', description: 'I migrated the billing service to Azure Functions.',
    userConfirmed: true, verificationStatus: 'verified', verifiedMetrics: []
  }];
  for (const draft of [
    'I migrated the payment service to Kubernetes.',
    'I migrated the billing service to AWS Lambda.',
    'I helped build it.',
    'I have scaled systems.',
    'I worked on the rollout.',
    'I managed the migration.',
    'I drove the delivery.',
    'I architected a fleet of agents.',
    'I replaced our RAG stack.',
    'I tested and debugged the workflow.',
    'I optimised the retrieval path.',
    'Having built this at Contoso, I recommend it.',
    'I migrated the billing service to Azure Functions and also the payment service to Kubernetes.'
  ]) {
    assert.ok(core.groundingLint(draft, evidence).violations.some(x => x.code === 'UNSUPPORTED_EXPERIENCE'), draft);
  }
  assert.equal(core.groundingLint(evidence[0].description, evidence).pass, true);
});

test('safe URL policy allows HTTPS and rejects active or non-web schemes', () => {
  assert.equal(core.safeHttpsUrl('https://www.linkedin.com/posts/example-7400000000000000001'), 'https://www.linkedin.com/posts/example-7400000000000000001');
  assert.equal(core.safeHttpsUrl('javascript:alert(1)//7400000000000000001'), '');
  assert.equal(core.safeHttpsUrl('data:text/html,hi'), '');
  assert.equal(core.safeHttpsUrl('http://example.com'), '');
  assert.equal(core.safeHttpsUrl('https://example.com', true), '');
});

test('state validator rejects malformed collections, unsafe URLs and invalid metrics', () => {
  const corpus = core.normalizePosts(posts).records;
  const valid = core.createEmptyState(corpus, fixedNow);
  assert.equal(core.validateStateV2(valid, new Set(corpus.map(item => item.id))).ok, true);
  const malformed = structuredClone(valid);
  malformed.profile.technicalExpertise = 'not-an-array';
  malformed.engagementSnapshots.push({ id: 'm', postId: corpus[0].id, reactions: '<img>', comments: -1, reposts: 0, capturedAt: fixedNow.toISOString(), source: 'manual' });
  malformed.customPosts.push({ date: '01/10/2026', time: '12:00', handle: 'x', url: 'javascript:alert(1)//7400000000000000001', title: 'x', topic: 'Other tech' });
  const checked = core.validateStateV2(malformed, new Set(corpus.map(item => item.id)));
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.length >= 3);
});

test('state validator rejects null collection items, invalid references and duplicate ids', () => {
  const corpus = core.normalizePosts(posts).records;
  const ids = new Set(corpus.map(item => item.id));
  const cases = [
    state => { state.opportunities.push(null); },
    state => { state.ideas.push(null); },
    state => { state.feedback.push(null); },
    state => { state.profile.topicWeights['Agents & MCP'] = 'high'; },
    state => { state.drafts.push({ id: 'd', sourcePostId: 'missing', angle: 'x', text: 'x', status: 'Drafted', evidenceIds: [], revisions: [null] }); },
    state => { state.ideas.push({ id: 'i', sourcePostId: 'missing', angle: 'x', headline: 'x', centralArgument: 'x', supportingPostIds: [], evidenceNeeded: [] }); },
    state => { state.feedback.push({ id: 'f', action: 7, topic: 'Agents & MCP' }); },
    state => { state.opportunities.push({ id: 'o', type: 'Community', title: 'x', status: 'Open', url: '' }, { id: 'o', type: 'Community', title: 'y', status: 'Open', url: '' }); }
  ];
  for (const mutate of cases) {
    const value = core.createEmptyState(corpus, fixedNow);
    mutate(value);
    assert.equal(core.validateStateV2(value, ids).ok, false);
  }
});

test('idea generator supports all requested angles and never copies source attribution into a draft', () => {
  const record = core.normalizePosts(posts).records[0];
  assert.deepEqual(core.IDEA_ANGLES, [
    'Production reality check', '.NET and Azure engineering translation',
    'FDE and customer perspective', 'Myth versus mechanism',
    'Contrarian industry insight', 'Lessons learned',
    'Architecture breakdown', 'Future predictions'
  ]);
  for (const angle of core.IDEA_ANGLES) {
    const idea = core.generateIdea(record, angle, []);
    assert.equal(idea.angle, angle);
    assert.ok(idea.headline.length > 10);
    assert.ok(idea.centralArgument.length > 20);
    assert.ok(Array.isArray(idea.supportingPostIds));
    assert.ok(idea.evidenceNeeded.length > 0);
    const draft = core.generateDraft(idea, []);
    assert.ok(!draft.text.includes(record.source.handle));
    assert.ok(!draft.text.includes(record.source.url));
    assert.match(draft.text, /\[Add one concrete example/);
    assert.equal(draft.status, 'BLOCKED_NEEDS_EVIDENCE');
  }
});

test('briefing explains each recommendation and labels trends as observed or hypothesis', () => {
  const corpus = core.normalizePosts(posts).records;
  const state = core.createEmptyState(corpus, fixedNow);
  const briefing = core.buildDailyBriefing(corpus, state, { asOf: fixedNow });
  assert.ok(briefing.items.length >= 3);
  assert.ok(briefing.items.every(x => x.why && x.nextAction));
  assert.ok(briefing.items.every(x => ['OBSERVED', 'OBSERVED_DERIVED', 'HYPOTHESIS'].includes(x.label)));
  const trends = core.computeSavedLibraryTrends(corpus);
  assert.ok(trends.length > 0);
  assert.ok(trends.every(x => x.label === 'OBSERVED_DERIVED'));
  assert.ok(trends.every(x => /saved library/i.test(x.scope)));
});

test('feedback profile changes are proposed rather than silently applied', () => {
  const profile = core.defaultProfile();
  const events = [
    { action: 'approve', topic: 'System design' },
    { action: 'approve', topic: 'System design' },
    { action: 'reject', topic: 'Other tech' }
  ];
  const proposal = core.proposeProfileUpdate(profile, events);
  assert.notDeepEqual(proposal.candidate, profile);
  assert.deepEqual(proposal.current, profile);
  assert.equal(proposal.applied, false);
  assert.ok(proposal.reasons.length > 0);
  const consumed = events.map(event => ({ ...event, profileAppliedAt: fixedNow.toISOString() }));
  assert.equal(core.proposeProfileUpdate(proposal.candidate, consumed).reasons.length, 0);
});

test('provider contract rejects malformed structured output', () => {
  const provider = new core.TemplateProvider();
  const valid = provider.run({ task: 'draft_post', idea: { angle: 'Production reality check', centralArgument: 'Bound agent actions before production.', topic: 'Agents & MCP' }, evidence: [] });
  assert.equal(core.validateProviderResult(valid).ok, true);
  assert.equal(core.validateProviderResult({ text: 'unstructured only' }).ok, false);
});

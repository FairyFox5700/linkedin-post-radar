(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LinkedInCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_TOPIC_WEIGHTS = Object.freeze({
    'Agents & MCP': 100,
    '.NET, Azure & cloud': 100,
    'RAG & search': 95,
    'System design': 90,
    'Data & ML': 75,
    'Career & interviews': 60,
    'Learning resources': 50,
    'Startups & founders': 45,
    'Other tech': 35
  });

  const IDEA_ANGLES = Object.freeze([
    'Production reality check',
    '.NET and Azure engineering translation',
    'FDE and customer perspective',
    'Myth versus mechanism',
    'Contrarian industry insight',
    'Lessons learned',
    'Architecture breakdown',
    'Future predictions'
  ]);

  const POST_STATUSES = Object.freeze(['New', 'Shortlist', 'Drafted', 'Used', 'Skip']);
  const SOURCE_ORIGINS = Object.freeze(['radar', 'private-import', 'manual']);
  // Ideas and drafts that start from a public Radar topic have no source post; this is the only allowed empty reference.
  const TOPIC_SOURCE_KIND = 'radar-topic';
  const hasNoPostByDesign = item => item.sourceKind === TOPIC_SOURCE_KIND && item.sourcePostId === '';

  function round(value, places = 2) {
    const factor = 10 ** places;
    return Math.round((value + Number.EPSILON) * factor) / factor;
  }

  function hashText(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function parseCollectedAt(date, time) {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(date || ''));
    const timeMatch = /^(\d{2}):(\d{2})$/.exec(String(time || '00:00'));
    if (!match || !timeMatch) return null;
    const [, dd, mm, yyyy] = match;
    const [, hh, min] = timeMatch;
    const value = new Date(Date.UTC(+yyyy, +mm - 1, +dd, +hh, +min));
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  // The 19-digit activity ID must be part of the `/posts/` path. An ID that only appears in a query string,
  // fragment or a different path (e.g. /in/ or /feed/) is not accepted as a post identity.
  function extractActivityId(url) {
    try {
      const parsed = new URL(String(url || '').trim());
      if (!/^\/posts\//i.test(parsed.pathname)) return null;
      const matches = parsed.pathname.match(/\d{19}/g);
      return matches ? matches[matches.length - 1] : null;
    } catch {
      return null;
    }
  }

  const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
  const isIsoDate = value => typeof value === 'string' && value.length <= 40 && ISO_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
  const isCount = value => Number.isInteger(value) && value >= 0 && value <= 1e9;
  const PROVIDERS = Object.freeze(['local-template']);

  function canonicalizeUrl(url) {
    try {
      const parsed = new URL(String(url));
      parsed.hash = '';
      parsed.search = '';
      parsed.hostname = parsed.hostname.toLowerCase();
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
      return parsed.toString().replace(/\/$/, '');
    } catch {
      return String(url || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
    }
  }

  function safeHttpsUrl(value, linkedinOnly = false) {
    try {
      const parsed = new URL(String(value || '').trim());
      if (parsed.protocol !== 'https:') return '';
      if (linkedinOnly && !/(^|\.)linkedin\.com$/i.test(parsed.hostname)) return '';
      return parsed.toString();
    } catch {
      return '';
    }
  }

  function cleanTitle(title) {
    return String(title || '')
      .replace(/\s+(?:share|activity|ugcpost)\s+\d{15,22}.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function titleTokens(title) {
    return (String(title || '').toLowerCase().match(/[a-z0-9]+/g) || []);
  }

  function derivePublishedAt(activityId) {
    try {
      const millis = Number(BigInt(activityId) >> 22n);
      const value = new Date(millis);
      if (Number.isNaN(value.getTime()) || value.getUTCFullYear() < 2010 || value.getUTCFullYear() > 2100) return null;
      return value.toISOString();
    } catch {
      return null;
    }
  }

  function normalizePost(raw, rowIndex) {
    const activityId = extractActivityId(raw && raw.url);
    if (!activityId) return { error: 'NO_ACTIVITY_ID', rowIndex, raw };
    const collectedAt = parseCollectedAt(raw.date, raw.time);
    if (!collectedAt) return { error: 'INVALID_COLLECTION_DATE', rowIndex, raw };
    const derivedPublishedAt = derivePublishedAt(activityId);
    const clean = cleanTitle(raw.title);
    const tokens = titleTokens(clean);
    const flags = [];
    if (clean !== String(raw.title || '').trim()) flags.push('JUNK_SUFFIX_STRIPPED');
    if (tokens.length <= 2) flags.push('SHORT_TITLE');
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_TOPIC_WEIGHTS, raw.topic)) flags.push('UNKNOWN_TOPIC');
    return {
      id: `li:activity:${activityId}`,
      activityId,
      source: {
        handle: String(raw.handle || 'unknown'),
        url: canonicalizeUrl(raw.url),
        titleRaw: String(raw.title || ''),
        topic: Object.prototype.hasOwnProperty.call(DEFAULT_TOPIC_WEIGHTS, raw.topic) ? raw.topic : 'Other tech'
      },
      titleClean: clean || 'Open LinkedIn post',
      titleTokens: tokens,
      collectedAt,
      publishedAt: derivedPublishedAt || collectedAt,
      publicationLabel: derivedPublishedAt ? 'OBSERVED_DERIVED' : 'OBSERVED',
      flags,
      provenance: {
        source: 'posts.json',
        rowIndex,
        contentHash: hashText(JSON.stringify(raw))
      }
    };
  }

  function normalizePosts(rawPosts) {
    const records = [];
    const quarantine = [];
    (rawPosts || []).forEach((raw, index) => {
      const value = normalizePost(raw, index);
      if (value.error) quarantine.push(value);
      else records.push(value);
    });
    return { records, quarantine };
  }

  function defaultProfile() {
    return {
      version: 1,
      technicalExpertise: ['C#', '.NET', 'Azure', 'Agentic systems', 'Software architecture'],
      interests: ['AI engineering', 'AI evaluation and observability', 'Microsoft Foundry', 'Enterprise AI architecture', 'Developer productivity'],
      professionalPositioning: 'Practical .NET/Azure engineer moving toward Forward Deployed Engineering and production agent systems.',
      writingStyle: ['Practical', 'Direct', 'Technically grounded', 'Skeptical of hype'],
      contentPillars: ['Production agent engineering', '.NET and Azure architecture', 'FDE customer delivery', 'Evaluation and observability'],
      objectives: ['Build professional authority', 'Develop valuable industry relationships', 'Find FDE and speaking opportunities'],
      topicWeights: { ...DEFAULT_TOPIC_WEIGHTS },
      updatedAt: null
    };
  }

  function createEmptyState(corpus, now = new Date()) {
    return {
      version: 2,
      corpusVersion: hashText((corpus || []).map(x => x.id).join('|')),
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      profile: defaultProfile(),
      triage: {},
      engagementSnapshots: [],
      evidence: [],
      comments: [],
      drafts: [],
      opportunities: [],
      feedback: [],
      customPosts: [],
      ideas: [],
      settings: { activeProvider: 'local-template', externalServicesEnabled: false },
      meta: { lastExportAt: null, editsSinceExport: 0, briefingCompleted: {} },
      legacy: { v1Preserved: false }
    };
  }

  // Fill MISSING (undefined) fields of an older or partial state with safe defaults. Present-but-malformed values are
  // left untouched on purpose so validateStateV2 rejects them instead of silently masking corruption.
  function coerceStateShape(value, now = new Date()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const stamp = new Date(now).toISOString();
    const next = { ...value };
    const fill = (key, make) => { if (next[key] === undefined) next[key] = make(); };
    fill('corpusVersion', () => hashText(''));
    fill('createdAt', () => stamp);
    fill('updatedAt', () => (isIsoDate(next.createdAt) ? next.createdAt : stamp));
    fill('profile', defaultProfile);
    fill('triage', () => ({}));
    for (const key of ['engagementSnapshots', 'evidence', 'comments', 'drafts', 'opportunities', 'feedback', 'customPosts', 'ideas']) fill(key, () => []);
    fill('settings', () => ({ activeProvider: 'local-template', externalServicesEnabled: false }));
    fill('meta', () => ({ lastExportAt: null, editsSinceExport: 0, briefingCompleted: {} }));
    fill('legacy', () => ({ v1Preserved: false }));
    if (next.settings && typeof next.settings === 'object' && !Array.isArray(next.settings)) {
      next.settings = { ...next.settings };
      if (next.settings.activeProvider === undefined) next.settings.activeProvider = 'local-template';
      if (next.settings.externalServicesEnabled === undefined) next.settings.externalServicesEnabled = false;
    }
    if (next.meta && typeof next.meta === 'object' && !Array.isArray(next.meta)) {
      next.meta = { ...next.meta };
      if (next.meta.lastExportAt === undefined) next.meta.lastExportAt = null;
      if (next.meta.editsSinceExport === undefined) next.meta.editsSinceExport = 0;
      if (next.meta.briefingCompleted === undefined) next.meta.briefingCompleted = {};
    }
    return next;
  }

  function validateStateV2(candidate, knownPostIds = null) {
    const errors = [];
    const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    const hasStrings = (item, fields) => fields.every(field => typeof item[field] === 'string');
    const checkUniqueIds = (items, field) => {
      if (!Array.isArray(items)) return;
      const ids = items.filter(isObject).map(item => item.id).filter(id => typeof id === 'string');
      if (new Set(ids).size !== ids.length) errors.push(`${field} contains duplicate ids.`);
    };
    if (!isObject(candidate)) return { ok: false, errors: ['State must be an object.'], value: null };
    if (candidate.version !== 2) errors.push('State version must be 2.');
    if (typeof candidate.corpusVersion !== 'string' || candidate.corpusVersion.length > 100) errors.push('corpusVersion must be a string.');
    if (!isIsoDate(candidate.createdAt)) errors.push('createdAt must be an ISO date-time string.');
    if (!isIsoDate(candidate.updatedAt)) errors.push('updatedAt must be an ISO date-time string.');
    if (!isObject(candidate.settings)) errors.push('settings must be an object.');
    else {
      if (!PROVIDERS.includes(candidate.settings.activeProvider)) errors.push('settings.activeProvider is not a known provider.');
      if (candidate.settings.externalServicesEnabled !== false) errors.push('settings.externalServicesEnabled must be false: this app has no external services.');
    }
    if (!isObject(candidate.meta)) errors.push('meta must be an object.');
    else {
      const meta = candidate.meta;
      if (meta.lastExportAt !== null && !isIsoDate(meta.lastExportAt)) errors.push('meta.lastExportAt must be null or an ISO date-time string.');
      if (!isCount(meta.editsSinceExport)) errors.push('meta.editsSinceExport must be a non-negative integer.');
      if (!isObject(meta.briefingCompleted)) errors.push('meta.briefingCompleted must be an object.');
      if (meta.libraryImport !== undefined) {
        const info = meta.libraryImport;
        if (!isObject(info) || !isIsoDate(info.importedAt) || !isCount(info.count) || !isCount(info.skippedExisting) || (info.total !== undefined && !isCount(info.total))
          || (info.source !== undefined && typeof info.source !== 'string') || (info.storage !== undefined && typeof info.storage !== 'string')) errors.push('meta.libraryImport has invalid fields.');
      }
    }
    if (candidate.legacy !== undefined && !isObject(candidate.legacy)) errors.push('legacy must be an object.');
    const arrayFields = ['engagementSnapshots', 'evidence', 'comments', 'drafts', 'opportunities', 'feedback', 'customPosts', 'ideas'];
    for (const field of arrayFields) if (!Array.isArray(candidate[field])) errors.push(`${field} must be an array.`);
    if (!isObject(candidate.triage)) errors.push('triage must be an object.');
    else Object.entries(candidate.triage).forEach(([postId, item]) => {
      if (!isObject(item) || !POST_STATUSES.includes(item.status) || !hasStrings(item, ['note', 'myReaction', 'myComment'])) errors.push(`triage.${postId} has invalid fields.`);
      if (knownPostIds instanceof Set && !knownPostIds.has(postId)) errors.push(`triage.${postId} references an unknown post.`);
    });
    const profileArrays = ['technicalExpertise', 'interests', 'writingStyle', 'contentPillars', 'objectives'];
    if (!isObject(candidate.profile)) errors.push('profile must be an object.');
    else {
      for (const field of profileArrays) if (!Array.isArray(candidate.profile[field]) || candidate.profile[field].some(value => typeof value !== 'string')) errors.push(`profile.${field} must be an array of strings.`);
      if (typeof candidate.profile.professionalPositioning !== 'string') errors.push('profile.professionalPositioning must be a string.');
      if (!isObject(candidate.profile.topicWeights)) errors.push('profile.topicWeights must be an object.');
      else Object.entries(candidate.profile.topicWeights).forEach(([topic, value]) => {
        if (!Number.isFinite(value) || value < 0 || value > 100) errors.push(`profile.topicWeights.${topic} must be a number from 0 to 100.`);
      });
    }
    if (Array.isArray(candidate.engagementSnapshots)) candidate.engagementSnapshots.forEach((item, index) => {
      if (!isObject(item) || !hasStrings(item, ['id', 'postId', 'capturedAt', 'source'])) { errors.push(`engagementSnapshots[${index}] has invalid required fields.`); return; }
      for (const field of ['reactions', 'comments', 'reposts']) if (!Number.isFinite(item[field]) || item[field] < 0) errors.push(`engagementSnapshots[${index}].${field} must be a non-negative number.`);
      if (knownPostIds instanceof Set && !knownPostIds.has(item.postId)) errors.push(`engagementSnapshots[${index}] references an unknown post.`);
    });
    if (Array.isArray(candidate.evidence)) candidate.evidence.forEach((item, index) => {
      if (!isObject(item) || !hasStrings(item, ['id', 'kind', 'description']) || !item.description.trim()) { errors.push(`evidence[${index}] has invalid required fields.`); return; }
      if (!Array.isArray(item.topics) || item.topics.some(value => typeof value !== 'string')) errors.push(`evidence[${index}].topics must be an array of strings.`);
      if (!Array.isArray(item.verifiedMetrics) || item.verifiedMetrics.some(value => typeof value !== 'string')) errors.push(`evidence[${index}].verifiedMetrics must be an array of strings.`);
      if (typeof item.userConfirmed !== 'boolean' || !['unverified', 'verified'].includes(item.verificationStatus)) errors.push(`evidence[${index}] has invalid verification fields.`);
    });
    const evidenceIds = new Set((candidate.evidence || []).filter(isObject).map(item => item.id));
    if (Array.isArray(candidate.drafts)) candidate.drafts.forEach((item, index) => {
      if (!isObject(item) || !hasStrings(item, ['id', 'sourcePostId', 'angle', 'text', 'status'])) { errors.push(`drafts[${index}] has invalid required fields.`); return; }
      if (!Array.isArray(item.evidenceIds) || item.evidenceIds.some(id => typeof id !== 'string' || !evidenceIds.has(id))) errors.push(`drafts[${index}].evidenceIds contains an invalid reference.`);
      if (!Array.isArray(item.revisions) || item.revisions.some(revision => !isObject(revision) || !hasStrings(revision, ['id', 'text', 'createdAt', 'origin']))) errors.push(`drafts[${index}].revisions contains an invalid item.`);
      if (knownPostIds instanceof Set && !hasNoPostByDesign(item) && !knownPostIds.has(item.sourcePostId)) errors.push(`drafts[${index}] references an unknown post.`);
    });
    if (Array.isArray(candidate.customPosts)) candidate.customPosts.forEach((item, index) => {
      if (!isObject(item) || !hasStrings(item, ['date', 'time', 'handle', 'url', 'title', 'topic']) || !safeHttpsUrl(item.url, true) || !extractActivityId(item.url)) { errors.push(`customPosts[${index}] needs valid fields and an HTTPS LinkedIn post URL with an activity ID.`); return; }
      if (item.origin !== undefined && !SOURCE_ORIGINS.includes(item.origin)) errors.push(`customPosts[${index}].origin is not a known source origin.`);
      if (item.origin === 'radar' && typeof item.radarId !== 'string') errors.push(`customPosts[${index}] from Radar needs a radarId.`);
    });
    if (Array.isArray(candidate.opportunities)) candidate.opportunities.forEach((item, index) => {
      if (!isObject(item) || !hasStrings(item, ['id', 'type', 'title', 'status'])) { errors.push(`opportunities[${index}] has invalid required fields.`); return; }
      if (item.url && !safeHttpsUrl(item.url)) errors.push(`opportunities[${index}].url must use HTTPS.`);
    });
    if (Array.isArray(candidate.comments)) candidate.comments.forEach((item, index) => {
      if (!isObject(item) || !hasStrings(item, ['id', 'postId', 'text', 'tag'])) { errors.push(`comments[${index}] has invalid required fields.`); return; }
      if (!Array.isArray(item.suggestions) || item.suggestions.some(suggestion => !isObject(suggestion) || !hasStrings(suggestion, ['type', 'text']))) errors.push(`comments[${index}].suggestions contains an invalid item.`);
      if (knownPostIds instanceof Set && !knownPostIds.has(item.postId)) errors.push(`comments[${index}] references an unknown post.`);
    });
    if (Array.isArray(candidate.feedback)) candidate.feedback.forEach((item, index) => {
      if (!isObject(item) || !hasStrings(item, ['id', 'action'])) { errors.push(`feedback[${index}] has invalid required fields.`); return; }
      if (item.topic !== undefined && typeof item.topic !== 'string') errors.push(`feedback[${index}].topic must be a string.`);
    });
    if (Array.isArray(candidate.ideas)) candidate.ideas.forEach((item, index) => {
      if (!isObject(item) || !hasStrings(item, ['id', 'sourcePostId', 'angle', 'headline', 'centralArgument'])) { errors.push(`ideas[${index}] has invalid required fields.`); return; }
      if (!Array.isArray(item.supportingPostIds) || item.supportingPostIds.some(id => typeof id !== 'string')) errors.push(`ideas[${index}].supportingPostIds must be an array of strings.`);
      if (!Array.isArray(item.evidenceNeeded) || item.evidenceNeeded.some(value => typeof value !== 'string')) errors.push(`ideas[${index}].evidenceNeeded must be an array of strings.`);
      if (knownPostIds instanceof Set && !hasNoPostByDesign(item) && !knownPostIds.has(item.sourcePostId)) errors.push(`ideas[${index}] references an unknown post.`);
      if (knownPostIds instanceof Set && Array.isArray(item.supportingPostIds) && item.supportingPostIds.some(id => !knownPostIds.has(id))) errors.push(`ideas[${index}] contains an unknown supporting post.`);
    });
    for (const field of ['engagementSnapshots', 'evidence', 'comments', 'drafts', 'opportunities', 'feedback', 'ideas']) checkUniqueIds(candidate[field], field);
    return { ok: errors.length === 0, errors, value: errors.length ? null : candidate };
  }

  function makeId(prefix, seed) {
    return `${prefix}:${hashText(String(seed))}`;
  }

  function migrateV1State(v1State, corpus, now = new Date()) {
    const migrated = createEmptyState(corpus, now);
    const byUrl = new Map((corpus || []).map(record => [canonicalizeUrl(record.source.url), record]));
    for (const [url, value] of Object.entries(v1State || {})) {
      const record = byUrl.get(canonicalizeUrl(url));
      if (!record || !value || typeof value !== 'object') continue;
      const hasEngagement = ['likes', 'comments', 'reposts'].some(key => value[key] !== '' && value[key] !== null && value[key] !== undefined);
      if (hasEngagement) {
        migrated.engagementSnapshots.push({
          id: makeId('metric', `${record.id}:${new Date(now).toISOString()}`),
          postId: record.id,
          reactions: Number(value.likes) || 0,
          comments: Number(value.comments) || 0,
          reposts: Number(value.reposts) || 0,
          capturedAt: new Date(now).toISOString(),
          capturedAtEstimated: true,
          source: 'manual-v1-migration'
        });
      }
      migrated.triage[record.id] = {
        status: POST_STATUSES.includes(value.status) ? value.status : 'New',
        note: String(value.note || ''),
        myReaction: '',
        myComment: '',
        updatedAt: new Date(now).toISOString()
      };
      let evidenceId = null;
      if (String(value.example || '').trim()) {
        evidenceId = makeId('evidence', `${record.id}:${value.example}`);
        migrated.evidence.push({
          id: evidenceId,
          kind: 'experience',
          description: String(value.example).trim(),
          context: 'Imported from the original Idea Studio example field.',
          contribution: '',
          technicalDetails: '',
          verifiedMetrics: [],
          sourceReference: '',
          topics: [record.source.topic],
          confidence: 'unknown',
          verificationStatus: 'unverified',
          userConfirmed: false,
          createdAt: new Date(now).toISOString()
        });
      }
      if (String(value.draft || value.central || '').trim()) {
        const draftId = makeId('draft', record.id);
        const text = String(value.draft || '');
        migrated.drafts.push({
          id: draftId,
          sourcePostId: record.id,
          angle: String(value.angle || 'Production reality check'),
          centralArgument: String(value.central || ''),
          evidenceIds: evidenceId ? [evidenceId] : [],
          text,
          status: text ? String(value.status || 'Drafted') : 'Idea',
          createdAt: new Date(now).toISOString(),
          updatedAt: new Date(now).toISOString(),
          revisions: text ? [{ id: `${draftId}:r1`, text, createdAt: new Date(now).toISOString(), origin: 'v1-migration' }] : []
        });
      }
    }
    migrated.legacy = { v1Preserved: true, sourceKey: 'iryna-linkedin-idea-studio-v1', importedAt: new Date(now).toISOString() };
    return migrated;
  }

  function migrateAnyState(state, corpus, now = new Date()) {
    if (state && state.version === 2) return state;
    return migrateV1State(state && state.state ? state.state : state || {}, corpus, now);
  }

  function latestEngagementFor(postId, snapshots) {
    return (snapshots || [])
      .filter(x => x.postId === postId)
      .sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)))[0] || null;
  }

  function engagementValue(engagement) {
    if (!engagement || !['reactions', 'comments', 'reposts'].some(key => Object.prototype.hasOwnProperty.call(engagement, key))) return null;
    const raw = Math.max(0, Number(engagement.reactions) || 0) + 4 * Math.max(0, Number(engagement.comments) || 0) + 6 * Math.max(0, Number(engagement.reposts) || 0);
    return Math.min(100, 25 * Math.log10(1 + raw));
  }

  function freshnessValue(record, asOf) {
    const published = new Date(record.publishedAt);
    const now = new Date(asOf);
    const days = Math.max(0, (now - published) / 86400000);
    return 100 * (0.5 ** (days / 90));
  }

  function scorePost(record, engagement, options = {}) {
    const weights = { relevance: 0.35, engagement: 0.35, freshness: 0.10, novelty: 0.15, evidence: 0.05 };
    const topicWeights = options.topicWeights || DEFAULT_TOPIC_WEIGHTS;
    const values = {
      relevance: Number(topicWeights[record.source.topic] ?? 35),
      engagement: engagementValue(engagement),
      freshness: freshnessValue(record, options.asOf || new Date()),
      novelty: Number.isFinite(options.novelty) ? options.novelty : null,
      evidence: Number.isFinite(options.evidenceFit) ? options.evidenceFit : null
    };
    const presentWeight = Object.keys(weights).reduce((sum, key) => sum + (values[key] === null ? 0 : weights[key]), 0);
    const components = {};
    let score = 0;
    for (const [key, weight] of Object.entries(weights)) {
      const value = values[key];
      const contribution = value === null ? 0 : (weight * value);
      score += contribution;
      components[key] = {
        value: value === null ? null : round(value),
        weight,
        contribution: round(contribution),
        label: key === 'relevance' ? 'HYPOTHESIS' : 'OBSERVED_DERIVED',
        reason: value === null ? `${key} data is missing` : `${key} contributes ${round(contribution)} points`
      };
    }
    const confidence = round(presentWeight);
    return {
      postId: record.id,
      score: round(score),
      confidence,
      band: values.engagement !== null ? 'measured' : confidence < 0.6 ? 'topic-only' : 'partial',
      components,
      missing: Object.keys(values).filter(key => values[key] === null),
      configVersion: 'phase1-v2'
    };
  }

  function tokenSet(tokens) {
    return new Set(tokens || []);
  }

  function jaccardTokens(aTokens, bTokens) {
    const a = tokenSet(aTokens);
    const b = tokenSet(bTokens);
    if (!a.size || !b.size) return 0;
    let intersection = 0;
    for (const token of a) if (b.has(token)) intersection += 1;
    return intersection / (a.size + b.size - intersection);
  }

  function detectDuplicateClusters(records) {
    const parent = records.map((_, index) => index);
    const rank = records.map(() => 0);
    const edgeMethod = new Map();
    function find(i) {
      if (parent[i] !== i) parent[i] = find(parent[i]);
      return parent[i];
    }
    function union(a, b, method, similarity) {
      let ra = find(a); let rb = find(b);
      if (ra === rb) return;
      if (rank[ra] < rank[rb]) [ra, rb] = [rb, ra];
      parent[rb] = ra;
      if (rank[ra] === rank[rb]) rank[ra] += 1;
      edgeMethod.set(`${Math.min(a, b)}:${Math.max(a, b)}`, { method, similarity });
    }
    for (let i = 0; i < records.length; i += 1) {
      for (let j = i + 1; j < records.length; j += 1) {
        const a = records[i].titleTokens;
        const b = records[j].titleTokens;
        if (a.length <= 2 || b.length <= 2) continue;
        const aKey = [...new Set(a)].sort().join('|');
        const bKey = [...new Set(b)].sort().join('|');
        const similarity = jaccardTokens(a, b);
        if (aKey === bKey) union(i, j, 'token_set_exact', 1);
        else if (similarity >= 0.8) union(i, j, 'near', similarity);
      }
    }
    const groups = new Map();
    records.forEach((record, index) => {
      const rootIndex = find(index);
      if (!groups.has(rootIndex)) groups.set(rootIndex, []);
      groups.get(rootIndex).push(index);
    });
    const clusters = [];
    const membership = {};
    for (const indices of groups.values()) {
      const members = indices.map(index => records[index].id);
      let method = 'singleton';
      let similarity = 1;
      if (indices.length > 1) {
        method = 'token_set_exact';
        for (let i = 0; i < indices.length; i += 1) {
          for (let j = i + 1; j < indices.length; j += 1) {
            const edge = edgeMethod.get(`${Math.min(indices[i], indices[j])}:${Math.max(indices[i], indices[j])}`);
            if (edge && edge.method === 'near') method = 'near';
            if (edge) similarity = Math.min(similarity, edge.similarity);
          }
        }
      }
      const id = makeId('cluster', members.join('|'));
      clusters.push({ id, members, method, similarity: round(similarity), label: indices.length > 1 ? 'title-similar' : 'unique' });
      for (const member of members) membership[member] = { clusterId: id, method, similarity: round(similarity) };
    }
    return { clusters, membership };
  }

  function numbersIn(text) {
    return String(text || '').match(/\b\d+(?:\.\d+)?(?:%|x)(?!\w)|\b\d+(?:\.\d+)?(?![\w.%])/gi) || [];
  }

  function metricKey(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, '');
  }

  function claimTokens(text) {
    const stop = new Set(['i', 'we', 'my', 'our', 'the', 'a', 'an', 'and', 'or', 'to', 'in', 'at', 'for', 'of', 'it', 'this', 'that', 'team', 'project', 'work']);
    return titleTokens(text).filter(token => !stop.has(token));
  }

  // One sentence per segment. The same splitter is used for draft text and for evidence descriptions so that a
  // sentence copied from evidence is always split identically.
  function splitSentences(text) {
    return String(text || '').split(/(?<=[.!?])\s+|\n+/).map(segment => segment.trim()).filter(Boolean);
  }

  // A personal-experience claim is supported only when it equals (after case/punctuation normalisation) one whole
  // sentence of a confirmed, verified experience evidence item. Substrings, merged claims and object substitutions fail.
  function experienceClaimSupported(claim, confirmedEvidence) {
    const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();
    const normalizedClaim = normalize(claim);
    if (!normalizedClaim) return false;
    return confirmedEvidence.some(item => item.kind === 'experience'
      && splitSentences(item.description).some(sentence => normalize(sentence) === normalizedClaim));
  }

  function groundingLint(text, evidence) {
    const value = String(text || '');
    const confirmed = (evidence || []).filter(item => item && item.userConfirmed && item.verificationStatus === 'verified');
    const violations = [];
    if (!value.trim()) violations.push({ code: 'EMPTY_DRAFT', message: 'A draft needs meaningful text before it can be used.' });
    if (/\[Add one concrete example or observation from your own work\.\]/i.test(value)) {
      violations.push({ code: 'UNRESOLVED_PLACEHOLDER', message: 'The draft still needs confirmed evidence or a concrete example.' });
    }
    const experiencePattern = /(?:\b(?:i|we|my|our|my team|our team|the team)\b[^.!?\n]{0,120}\b(?:built|shipped|led|reduced|migrated|saw|found|measured|implemented|designed|delivered|improved|deployed|wrote|created|launched|fixed|operated|owned|cut|saved|rolled\s+out|helped|scaled|worked\s+on|managed|drove|architected|replaced|tested|debugged|optimised|optimized)\b|\b(?:at work|in my last (?:project|company|role)|on my team)\b|\bhaving\s+(?:built|shipped|led|deployed|designed|managed|scaled)\b)/i;
    const claimSegments = splitSentences(value);
    for (const claim of claimSegments.filter(segment => experiencePattern.test(segment))) {
      if (!experienceClaimSupported(claim, confirmed)) {
        violations.push({ code: 'UNSUPPORTED_EXPERIENCE', message: 'A personal-experience claim needs matching confirmed evidence.' });
      }
    }
    const verifiedMetrics = new Set(confirmed.flatMap(item => item.verifiedMetrics || []).map(metricKey));
    for (const number of numbersIn(value)) {
      if (!verifiedMetrics.has(metricKey(number))) violations.push({ code: 'UNSUPPORTED_METRIC', message: `The metric ${number} needs an exact verified metric.` });
    }
    const placeholder = '[Add one concrete example or observation from your own work.]';
    return {
      pass: violations.length === 0,
      violations,
      safeText: violations.length ? placeholder : value,
      placeholder
    };
  }

  function subjectForTopic(topic) {
    return ({
      'Agents & MCP': 'Production agents need explicit boundaries, not only better prompts.',
      '.NET, Azure & cloud': 'Shipping AI on .NET and Azure requires explicit architecture decisions.',
      'RAG & search': 'Production RAG should be tested as a retrieval system, not judged by one good answer.',
      'System design': 'System design is a set of trade-offs, not a diagram to memorize.',
      'Data & ML': 'AI systems need evaluation and data controls before they scale.',
      'Career & interviews': 'Technical interviews increasingly test system judgment, not only tool knowledge.',
      'Learning resources': 'A tutorial becomes useful when it ends in a tested, working artifact.',
      'Startups & founders': 'An AI product idea is useful only when it solves a measurable workflow.'
    })[topic] || 'A technical idea becomes useful when its constraints and failure modes are explicit.';
  }

  function angleArgument(angle, topic) {
    const subject = subjectForTopic(topic);
    const map = {
      'Production reality check': `${subject} The useful test is whether the team can observe, evaluate and recover the system.`,
      '.NET and Azure engineering translation': `${subject} Translate the concept into identity, state, telemetry, evaluation and deployment choices.`,
      'FDE and customer perspective': `${subject} Start from a measurable customer workflow, constraints and approval boundaries.`,
      'Myth versus mechanism': `${subject} Separate the claim from the mechanism that makes it reliable.`,
      'Contrarian industry insight': `${subject} Challenge the default assumption and state a practical decision rule.`,
      'Lessons learned': `${subject} Turn the idea into a reusable lesson, with evidence and limits.`,
      'Architecture breakdown': `${subject} Explain the request path, controls, failure signals and recovery path.`,
      'Future predictions': `${subject} Present the future direction as a hypothesis and identify what evidence would change it.`
    };
    return map[angle] || map['Production reality check'];
  }

  function generateIdea(record, angle, relatedRecords) {
    const validAngle = IDEA_ANGLES.includes(angle) ? angle : IDEA_ANGLES[0];
    const centralArgument = angleArgument(validAngle, record.source.topic);
    const related = (relatedRecords || []).filter(item => item.id !== record.id).slice(0, 3).map(item => item.id);
    return {
      id: makeId('idea', `${record.id}:${validAngle}`),
      sourcePostId: record.id,
      angle: validAngle,
      headline: centralArgument.split('. ')[0].replace(/\.$/, ''),
      centralArgument,
      whyItMatters: 'It connects a saved industry discussion to production engineering, customer value and professional positioning.',
      supportingPostIds: [record.id, ...related],
      audience: ['Software engineers', 'Architects', 'AI builders', 'Technical leaders'],
      suggestedFormat: validAngle === 'Architecture breakdown' ? 'Technical architecture explainer' : 'Short technical insight',
      originalityAssessment: { label: 'HYPOTHESIS', status: 'needs comparison with prior drafts', score: null },
      evidenceNeeded: ['One confirmed personal observation or cited technical source', 'Any metric used in the draft'],
      nextAction: 'Add or select evidence, then generate a reviewable draft.',
      label: 'HYPOTHESIS'
    };
  }

  function hashtags(topic) {
    return ({
      'Agents & MCP': '#AgenticEngineering #MCP #SoftwareDelivery',
      '.NET, Azure & cloud': '#DotNet #AzureArchitecture #CloudEngineering',
      'RAG & search': '#RAG #AzureAISearch #AIEvaluation',
      'System design': '#SystemDesign #SoftwareArchitecture #DistributedSystems',
      'Data & ML': '#MLEngineering #ModelEvaluation #DataEngineering',
      'Career & interviews': '#EngineeringCareers #FDE #TechnicalInterviews'
    })[topic] || '#SoftwareEngineering #AgenticEngineering';
  }

  function generateDraft(idea, evidence) {
    const selected = (evidence || []).filter(item => item && item.userConfirmed && item.verificationStatus === 'verified');
    const evidenceText = selected[0] ? selected[0].description : '[Add one concrete example or observation from your own work.]';
    const topic = idea.topic || 'Agents & MCP';
    const text = `${idea.centralArgument}\n\nBefore treating this as production-ready, I would check:\n\n→ What decision or workflow does it improve?\n→ Which actions require deterministic controls or approval?\n→ How will the team observe failures and regressions?\n→ What evidence proves that the change helped?\n\n${evidenceText}\n\nThe goal is not more automation. It is a system the team can explain, test and recover.\n\n${hashtags(topic)}`;
    const lint = groundingLint(text, selected);
    return {
      text,
      statements: [
        { text: idea.centralArgument, label: 'HYPOTHESIS', supportIds: idea.supportingPostIds || [], kind: 'argument' },
        { text: evidenceText, label: selected.length ? 'USER_CLAIM' : 'UNSUPPORTED', supportIds: selected.map(item => item.id), kind: 'experience' }
      ],
      status: selected.length && lint.pass ? 'REVIEW' : 'BLOCKED_NEEDS_EVIDENCE',
      lint
    };
  }

  function computeSavedLibraryTrends(corpus) {
    const byTopic = new Map();
    for (const record of corpus || []) {
      const month = record.collectedAt.slice(0, 7);
      if (!byTopic.has(record.source.topic)) byTopic.set(record.source.topic, new Map());
      const months = byTopic.get(record.source.topic);
      months.set(month, (months.get(month) || 0) + 1);
    }
    return [...byTopic.entries()].map(([topic, months]) => {
      const series = [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, count]) => ({ month, count }));
      const last = series.at(-1)?.count || 0;
      const previous = series.at(-2)?.count || 0;
      return {
        topic,
        total: series.reduce((sum, item) => sum + item.count, 0),
        series,
        delta: last - previous,
        direction: last > previous ? 'rising' : last < previous ? 'falling' : 'steady',
        label: 'OBSERVED_DERIVED',
        scope: 'Observed in your saved library, not the wider LinkedIn market.'
      };
    }).sort((a, b) => b.total - a.total || a.topic.localeCompare(b.topic));
  }

  function buildDailyBriefing(corpus, state, options = {}) {
    const asOf = options.asOf || new Date();
    const snapshots = state.engagementSnapshots || [];
    const scored = corpus.map(record => ({
      record,
      result: scorePost(record, latestEngagementFor(record.id, snapshots) || {}, {
        asOf,
        topicWeights: state.profile?.topicWeights || DEFAULT_TOPIC_WEIGHTS
      })
    })).sort((a, b) => b.result.score - a.result.score);
    const unmeasured = scored.find(item => !latestEngagementFor(item.record.id, snapshots));
    const measured = scored.find(item => latestEngagementFor(item.record.id, snapshots));
    const items = [];
    if (measured) items.push({
      type: 'contribute',
      title: 'Develop the strongest measured discussion',
      postId: measured.record.id,
      why: `It has an explainable opportunity score of ${Math.round(measured.result.score)} with manual engagement data.`,
      nextAction: 'Review the source, connect it to evidence, and create an original angle.',
      label: 'OBSERVED_DERIVED'
    });
    if (unmeasured) items.push({
      type: 'measure',
      title: 'Add engagement to a high-fit saved post',
      postId: unmeasured.record.id,
      why: `It matches ${unmeasured.record.source.topic}, but its ranking is provisional without reactions, comments and reposts.`,
      nextAction: 'Open the source and record the visible engagement numbers.',
      label: 'OBSERVED_DERIVED'
    });
    const blockedDraft = (state.drafts || []).find(draft => /\[Add one concrete example/i.test(draft.text || '') || !(draft.evidenceIds || []).length);
    if (blockedDraft) items.push({
      type: 'evidence',
      title: 'Ground a draft before using it',
      draftId: blockedDraft.id,
      why: 'The draft has no confirmed personal evidence or still contains an evidence placeholder.',
      nextAction: 'Add a verified evidence item or keep the placeholder visible.',
      label: 'OBSERVED'
    });
    if (!state.profile || !String(state.profile.professionalPositioning || '').trim()) items.push({
      type: 'profile', title: 'Define professional positioning',
      why: 'Recommendations need an explicit direction rather than silently inferring one interaction.',
      nextAction: 'Complete the editable profile in Knowledge.', label: 'OBSERVED'
    });
    const duplicateSummary = detectDuplicateClusters(corpus).clusters.filter(cluster => cluster.members.length > 1);
    if (duplicateSummary.length) items.push({
      type: 'dedupe', title: 'Review repeated or closely related saved ideas',
      why: `${duplicateSummary.length} title-similar groups were computed from the saved library; similarity is a review signal, not proof that the posts are identical.`,
      nextAction: 'Open the duplicate groups and keep, merge or separate them.', label: 'OBSERVED_DERIVED'
    });
    const trends = computeSavedLibraryTrends(corpus);
    if (trends[0]) items.push({
      type: 'trend', title: `${trends[0].topic} dominates the saved library`,
      why: `${trends[0].total} saved posts are tagged ${trends[0].topic}; this is an observed library pattern, not a market-wide claim.`,
      nextAction: 'Review the trend, duplicates and gaps before choosing a content angle.', label: 'OBSERVED_DERIVED'
    });
    return {
      date: new Date(asOf).toISOString().slice(0, 10),
      items: items.slice(0, 5),
      generatedBy: 'deterministic-phase1'
    };
  }

  function proposeProfileUpdate(profile, events) {
    const current = structuredClone(profile);
    const candidate = structuredClone(profile);
    const counts = new Map();
    for (const event of events || []) {
      if (!event.topic || event.profileAppliedAt) continue;
      const delta = event.action === 'approve' ? 2 : event.action === 'reject' ? -1 : 0;
      counts.set(event.topic, (counts.get(event.topic) || 0) + delta);
    }
    const reasons = [];
    for (const [topic, delta] of counts) {
      if (!delta) continue;
      const oldValue = Number(candidate.topicWeights[topic] ?? 50);
      const nextValue = Math.max(0, Math.min(100, oldValue + delta));
      candidate.topicWeights[topic] = nextValue;
      reasons.push(`${topic}: proposed ${oldValue} → ${nextValue} based on ${Math.abs(delta)} feedback points.`);
    }
    return { current, candidate, reasons, applied: false, label: 'HYPOTHESIS' };
  }

  function validateProviderResult(result) {
    if (!result || typeof result !== 'object') return { ok: false, errors: ['Result must be an object.'] };
    if (!Array.isArray(result.statements)) return { ok: false, errors: ['Result must include structured statements.'] };
    const allowed = new Set(['OBSERVED', 'OBSERVED_DERIVED', 'HYPOTHESIS', 'USER_CLAIM', 'UNSUPPORTED']);
    const invalid = result.statements.find(statement => !statement || typeof statement.text !== 'string' || !allowed.has(statement.label) || !Array.isArray(statement.supportIds));
    return invalid ? { ok: false, errors: ['Every statement needs text, label and supportIds.'] } : { ok: true, errors: [] };
  }

  class TemplateProvider {
    constructor() {
      this.providerId = 'local-template';
      this.version = 'phase1-v1';
    }

    run(request) {
      if (!request || request.task !== 'draft_post' || !request.idea) {
        return { statements: [], rawText: '', providerId: this.providerId, version: this.version, errors: ['Unsupported task.'] };
      }
      const evidence = request.evidence || [];
      const result = generateDraft({
        centralArgument: request.idea.centralArgument,
        angle: request.idea.angle,
        topic: request.idea.topic,
        supportingPostIds: request.idea.supportingPostIds || []
      }, evidence);
      return {
        statements: result.statements,
        rawText: result.text,
        status: result.status,
        providerId: this.providerId,
        version: this.version,
        usage: { externalCalls: 0 }
      };
    }
  }

  return {
    DEFAULT_TOPIC_WEIGHTS,
    IDEA_ANGLES,
    POST_STATUSES,
    SOURCE_ORIGINS,
    extractActivityId,
    makeId,
    hashText,
    canonicalizeUrl,
    safeHttpsUrl,
    cleanTitle,
    titleTokens,
    normalizePost,
    normalizePosts,
    defaultProfile,
    createEmptyState,
    coerceStateShape,
    isIsoDate,
    splitSentences,
    validateStateV2,
    migrateV1State,
    migrateAnyState,
    latestEngagementFor,
    scorePost,
    jaccardTokens,
    detectDuplicateClusters,
    groundingLint,
    generateIdea,
    generateDraft,
    computeSavedLibraryTrends,
    buildDailyBriefing,
    proposeProfileUpdate,
    validateProviderResult,
    TemplateProvider
  };
});

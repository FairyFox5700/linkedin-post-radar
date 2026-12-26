(function (root, factory) {
  const core = typeof module !== 'undefined' && module.exports ? require('./core.js') : root.LinkedInCore;
  const api = factory(core);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LinkedInHub = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (CORE) {
  'use strict';

  // The public repository ships NO private library. The user's own posts.json is imported locally in the browser.
  const PRIVATE_SEED_POSTS = Object.freeze([]);
  const MAX_IMPORT_RECORDS = 5000;
  const MAX_FIELD_LENGTH = 2000;
  const REQUIRED_STRING_FIELDS = Object.freeze(['date', 'time', 'handle', 'url', 'title', 'topic']);

  const MONITOR_SCHEDULE = 'daily 09:00 Europe/Dublin; review before adding';
  const MONITORED_AUTHOR_NAMES = Object.freeze(['Satya Nadella', 'Jensen Huang', 'Amanda K. Silver', 'Mark Russinovich']);
  const MONITOR_NOTE = 'Monitoring status is informational. The schedule is set up outside this page; this app does not fetch, scrape or check LinkedIn. New posts are reviewed by you before they are added to the Radar data.';

  const RADAR_TOPIC_MAP = Object.freeze({
    'Agent architecture': 'Agents & MCP',
    'Production agents': 'Agents & MCP',
    'AI-native engineering': 'Agents & MCP',
    'Microsoft AI platform': '.NET, Azure & cloud',
    'AI infrastructure': '.NET, Azure & cloud',
    'Application modernization': '.NET, Azure & cloud',
    'AI ecosystem': 'Data & ML',
    'Physical AI': 'Data & ML',
    'AI economics': 'Other tech',
    'AI safety & governance': 'Other tech',
    'Career & Leadership Growth': 'Career & interviews',
    'AI Engineering & Architecture': 'Agents & MCP',
    'Building & Entrepreneurship': 'Startups & founders'
  });

  function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function mapRadarTopic(label) {
    return Object.prototype.hasOwnProperty.call(RADAR_TOPIC_MAP, label) ? RADAR_TOPIC_MAP[label] : 'Other tech';
  }

  function suggestedAngle(topic, index = 0) {
    const angles = CORE.IDEA_ANGLES;
    const preferred = topic === 'System design' ? 'Architecture breakdown' : topic === 'Career & interviews' ? 'FDE and customer perspective' : topic === 'Other tech' ? 'Myth versus mechanism' : 'Production reality check';
    return index ? angles[(angles.indexOf(preferred) + index) % angles.length] : preferred;
  }

  // ---------- Radar monitoring (informational only) ----------
  function monitoredAuthors(radarPosts) {
    return MONITORED_AUTHOR_NAMES.map(name => {
      const posts = (radarPosts || []).filter(post => post.profile === name);
      const first = posts[0] || {};
      return {
        name,
        role: first.role || '',
        profileUrl: first.profileUrl || '',
        postCount: posts.length,
        latestPostDate: posts.map(post => post.date).sort().pop() || null,
        status: 'monitored',
        schedule: MONITOR_SCHEDULE,
        runsInBrowser: false
      };
    });
  }

  // ---------- Radar -> Intelligence ----------
  function slugFromUrl(url, pattern) {
    const match = pattern.exec(String(url || ''));
    return match ? match[1] : '';
  }

  function radarPostToSource(post) {
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(post.date || ''));
    const handle = slugFromUrl(post.profileUrl, /linkedin\.com\/in\/([^/?#]+)/i) || slugFromUrl(post.postUrl, /linkedin\.com\/posts\/([^_/?#]+)_/i) || 'unknown';
    return {
      date: dateMatch ? `${dateMatch[3]}/${dateMatch[2]}/${dateMatch[1]}` : '',
      time: '00:00',
      handle,
      url: String(post.postUrl || ''),
      title: String(post.title || ''),
      topic: mapRadarTopic(post.topic),
      origin: 'radar',
      radarId: String(post.id || '')
    };
  }

  function activityIdOf(item) {
    return CORE.extractActivityId(item && item.url);
  }

  function sendRadarPost(state, post, options = {}) {
    const now = new Date(options.now || Date.now()).toISOString();
    const source = radarPostToSource(post);
    const record = CORE.normalizePost(source, 0);
    if (record.error) return { ok: false, added: false, state, error: record.error };
    const next = structuredClone(state);
    next.customPosts = next.customPosts || [];
    next.ideas = next.ideas || [];
    next.triage = next.triage || {};
    const known = next.customPosts.some(item => activityIdOf(item) === record.activityId);
    if (!known) next.customPosts.push(source);
    const idea = CORE.generateIdea(record, suggestedAngle(record.source.topic), []);
    const existing = next.ideas.find(item => item.id === idea.id);
    if (existing) return { ok: true, added: false, state: next, postId: record.id, ideaId: existing.id };
    Object.assign(idea, {
      createdAt: now,
      sourceKind: 'radar-post',
      radarId: source.radarId,
      personalExperienceClaimed: false,
      radarContext: {
        author: String(post.profile || ''),
        whyItWorked: String(post.whyItWorked || ''),
        reuseAngle: String(post.reuseAngle || ''),
        visibleReactions: Number.isFinite(post.reactions) ? post.reactions : null,
        visibleComments: Number.isFinite(post.comments) ? post.comments : null,
        note: 'Public Radar counts are a visible-interaction proxy; missing counts stay unknown, never zero.'
      }
    });
    next.ideas.push(idea);
    const current = next.triage[record.id] || { status: 'New', note: '', myReaction: '', myComment: '', updatedAt: null };
    next.triage[record.id] = { ...current, status: current.status === 'New' ? 'Shortlist' : current.status, updatedAt: now };
    return { ok: true, added: true, state: next, postId: record.id, ideaId: idea.id };
  }

  function topicIdeaId(topic) {
    return `idea:radar-topic:${topic.id}`;
  }

  function sendRadarTopic(state, topic, options = {}) {
    const now = new Date(options.now || Date.now()).toISOString();
    const id = topicIdeaId(topic);
    const next = structuredClone(state);
    next.ideas = next.ideas || [];
    if (next.ideas.some(item => item.id === id)) return { ok: true, added: false, state: next, ideaId: id };
    const library = mapRadarTopic(topic.pillar);
    next.ideas.push({
      id,
      sourceKind: 'radar-topic',
      sourcePostId: '',
      topicId: topic.id,
      topic: library,
      radarPillar: String(topic.pillar || ''),
      angle: library === 'Career & interviews' ? 'Lessons learned' : suggestedAngle(library),
      headline: String(topic.title || ''),
      centralArgument: String(topic.angle || ''),
      suggestedHook: String(topic.hook || ''),
      hookNote: 'Radar template hook. It may be phrased in the first person; keep it only if your own confirmed evidence supports it.',
      whyItMatters: 'A public Radar topic opportunity matched to your content pillars. It is a prompt, not a record of your experience.',
      supportingPostIds: [],
      audience: ['Software engineers', 'Architects', 'AI builders', 'Technical leaders'],
      suggestedFormat: String(topic.format || 'Short technical insight'),
      originalityAssessment: { label: 'HYPOTHESIS', status: 'needs comparison with prior drafts', score: null },
      evidenceNeeded: ['A confirmed personal example from your own work (add it in Knowledge > Evidence)', 'Any metric used in the draft'],
      personalExperienceClaimed: false,
      nextAction: 'Add or select evidence, then generate a reviewable draft.',
      label: 'HYPOTHESIS',
      createdAt: now
    });
    return { ok: true, added: true, state: next, ideaId: id };
  }

  // ---------- Private library import ----------
  function validateRawPosts(raw) {
    if (!Array.isArray(raw)) {
      return { ok: false, total: 0, accepted: [], rejected: [], errors: ['The payload must be a JSON array of post records (the posts.json export).'], code: 'NOT_AN_ARRAY' };
    }
    if (raw.length === 0) return { ok: false, total: 0, accepted: [], rejected: [], errors: ['The array is empty, so there is no library to import.'], code: 'EMPTY_PAYLOAD' };
    if (raw.length > MAX_IMPORT_RECORDS) {
      return { ok: false, total: raw.length, accepted: [], rejected: [], errors: [`The array has ${raw.length} records; the limit is ${MAX_IMPORT_RECORDS}.`], code: 'TOO_MANY_RECORDS' };
    }
    const accepted = [];
    const rejected = [];
    const seen = new Map();
    raw.forEach((item, rowIndex) => {
      const reject = (code, message) => rejected.push({ rowIndex, code, message });
      if (!isObject(item)) return reject('NOT_AN_OBJECT', 'Record must be an object.');
      const badField = REQUIRED_STRING_FIELDS.find(field => typeof item[field] !== 'string' || item[field].length > MAX_FIELD_LENGTH);
      if (badField) return reject('INVALID_FIELD', `Field "${badField}" must be a string of at most ${MAX_FIELD_LENGTH} characters.`);
      if (!CORE.safeHttpsUrl(item.url, true)) return reject('INVALID_URL', 'URL must be an HTTPS linkedin.com link.');
      const clean = Object.fromEntries(REQUIRED_STRING_FIELDS.map(field => [field, item[field]]));
      const record = CORE.normalizePost(clean, rowIndex);
      if (record.error) return reject(record.error, record.error === 'NO_ACTIVITY_ID' ? 'URL has no 19-digit LinkedIn activity ID.' : 'Collection date or time is invalid.');
      if (seen.has(record.activityId)) return reject('DUPLICATE_ACTIVITY_ID', `Activity ID already appears at row ${seen.get(record.activityId)}.`);
      seen.set(record.activityId, rowIndex);
      accepted.push({ rowIndex, raw: clean, record });
    });
    const errors = rejected.slice(0, 5).map(item => `Row ${item.rowIndex}: ${item.message}`);
    if (rejected.length > 5) errors.push(`${rejected.length - 5} more rejected row(s).`);
    return { ok: rejected.length === 0, total: raw.length, accepted, rejected, errors, code: rejected.length ? 'ROW_ERRORS' : null };
  }

  function makeQuarantine(raw, validation, now) {
    const payloadKind = Array.isArray(raw) ? 'array' : raw === null ? 'null' : typeof raw;
    const payload = Array.isArray(raw) ? raw.slice(0, MAX_IMPORT_RECORDS) : raw;
    return {
      id: CORE.makeId('quarantine', `${payloadKind}:${validation.total}:${validation.code}:${JSON.stringify(validation.rejected.slice(0, 20))}`),
      at: new Date(now).toISOString(),
      reason: validation.errors[0] || 'Payload failed validation.',
      code: validation.code,
      payloadKind,
      total: validation.total,
      rejectedCount: validation.rejected.length,
      rows: validation.rejected.slice(0, 50),
      payload
    };
  }

  function validateHubState(state) {
    const preliminary = CORE.validateStateV2(state);
    if (!preliminary.ok) return preliminary;
    const normalized = CORE.normalizePosts(state.customPosts || []);
    if (normalized.quarantine.length) return { ok: false, errors: ['A custom source could not be normalized.'], value: null };
    const ids = normalized.records.map(record => record.id);
    if (new Set(ids).size !== ids.length) return { ok: false, errors: ['Duplicate source activity ID.'], value: null };
    return CORE.validateStateV2(state, new Set(ids));
  }

  function importPrivateLibrary(state, raw, options = {}) {
    const now = options.now || new Date();
    const validation = validateRawPosts(raw);
    if (!validation.ok) {
      return { ok: false, imported: 0, skippedExisting: 0, rejected: validation.rejected, errors: validation.errors, quarantine: makeQuarantine(raw, validation, now) };
    }
    const kept = (state.customPosts || []).filter(item => item.origin !== 'private-import');
    const keptIds = new Set(kept.map(activityIdOf));
    const fresh = validation.accepted.filter(item => !keptIds.has(item.record.activityId));
    const skippedExisting = validation.accepted.length - fresh.length;
    const next = structuredClone(state);
    next.customPosts = [...kept, ...fresh.map(item => ({ ...item.raw, origin: 'private-import' }))];
    next.meta = { ...(next.meta || {}), libraryImport: { importedAt: new Date(now).toISOString(), count: fresh.length, skippedExisting, source: 'posts.json', storage: 'browser localStorage (Phase 1)' } };
    const check = validateHubState(next);
    if (!check.ok) return { ok: false, imported: 0, skippedExisting, rejected: [], errors: check.errors, quarantine: null };
    return { ok: true, imported: fresh.length, skippedExisting, rejected: [], errors: [], quarantine: null, state: next };
  }

  function libraryRecords(state) {
    return CORE.normalizePosts((state.customPosts || []).filter(item => item.origin === 'private-import')).records;
  }

  // Phase 1 backups do not contain the corpus (it was bundled in that app). Restore them against the local library.
  function mergeLibraryIntoBackup(candidate, currentState) {
    const merged = structuredClone(candidate);
    merged.customPosts = merged.customPosts || [];
    const present = new Set(merged.customPosts.map(activityIdOf));
    for (const item of (currentState.customPosts || [])) {
      if (item.origin === 'private-import' && !present.has(activityIdOf(item))) merged.customPosts.push(structuredClone(item));
    }
    const libraryMeta = currentState.meta && currentState.meta.libraryImport;
    if (libraryMeta && !(merged.meta && merged.meta.libraryImport)) merged.meta = { ...(merged.meta || {}), libraryImport: libraryMeta };
    return merged;
  }

  return {
    PRIVATE_SEED_POSTS,
    MONITOR_SCHEDULE,
    MONITOR_NOTE,
    MONITORED_AUTHOR_NAMES,
    MAX_IMPORT_RECORDS,
    mapRadarTopic,
    suggestedAngle,
    monitoredAuthors,
    radarPostToSource,
    topicIdeaId,
    sendRadarPost,
    sendRadarTopic,
    validateRawPosts,
    validateHubState,
    importPrivateLibrary,
    libraryRecords,
    mergeLibraryIntoBackup
  };
});

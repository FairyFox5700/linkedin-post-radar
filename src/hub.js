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
  const MONITOR_NOTE = 'Monitored by an external scheduled Hermes job that runs outside this page. This page does not fetch, scrape or check LinkedIn, so the status is informational. New posts are reviewed by you before they are added to the Radar data.';
  const RADAR_STATUSES = Object.freeze(['New', 'Queued', 'Drafted', 'Used', 'Skip']);
  const QUARANTINE_LIMITS = Object.freeze({ reason: 300, code: 60, row: 50, errors: 5, errorLength: 200 });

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

  const clip = (value, limit) => String(value === undefined || value === null ? '' : value).slice(0, limit);

  function payloadHash(raw) {
    let text;
    try { text = typeof raw === 'string' ? raw : JSON.stringify(raw === undefined ? null : raw); } catch { text = String(raw); }
    text = text === undefined ? '' : text;
    return `${CORE.hashText(text)}:${text.length}`;
  }

  // A quarantine entry is bounded metadata only: kind, error codes/messages and a hash of the rejected payload.
  // The rejected (private) payload itself is never stored.
  function makeQuarantineEntry(raw, info, now) {
    const at = new Date(now || Date.now()).toISOString();
    const hash = payloadHash(raw);
    return {
      id: CORE.makeId('quarantine', `${hash}:${at}:${clip(info.code, 60)}`),
      at,
      reason: clip(info.reason || 'Payload failed validation.', QUARANTINE_LIMITS.reason),
      code: clip(info.code || 'REJECTED', QUARANTINE_LIMITS.code),
      payloadKind: clip(info.payloadKind || (Array.isArray(raw) ? 'array' : raw === null ? 'null' : typeof raw), 20),
      total: Number.isFinite(info.total) ? info.total : null,
      rejectedCount: Number.isFinite(info.rejectedCount) ? info.rejectedCount : 0,
      rows: (info.rows || []).slice(0, QUARANTINE_LIMITS.row).map(row => ({ rowIndex: Number.isInteger(row.rowIndex) ? row.rowIndex : null, code: clip(row.code, 40), message: clip(row.message, 120) })),
      errors: (info.errors || []).slice(0, QUARANTINE_LIMITS.errors).map(message => clip(message, QUARANTINE_LIMITS.errorLength)),
      payloadHash: hash
    };
  }

  function makeQuarantine(raw, validation, now) {
    return makeQuarantineEntry(raw, {
      reason: validation.errors[0],
      code: validation.code,
      payloadKind: Array.isArray(raw) ? 'array' : raw === null ? 'null' : typeof raw,
      total: validation.total,
      rejectedCount: validation.rejected.length,
      rows: validation.rejected,
      errors: validation.errors
    }, now);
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

  // Apply a change to a CLONE of the state, validate it, and only then hand it back. A failed change never
  // touches the caller's state, so a rejected save cannot leave a half-applied edit in memory.
  function applyMutation(state, mutator, options = {}) {
    const next = structuredClone(state);
    let result;
    try { result = mutator(next); } catch (error) {
      return { ok: false, errors: [`The change could not be applied: ${clip(error && error.message, 120)}`] };
    }
    if (result === false) return { ok: false, aborted: true, errors: ['The change was cancelled.'] };
    next.updatedAt = new Date(options.now || Date.now()).toISOString();
    next.meta = { ...(next.meta || {}) };
    next.meta.editsSinceExport = (Number.isInteger(next.meta.editsSinceExport) ? next.meta.editsSinceExport : 0) + (options.countEdit === false ? 0 : 1);
    const checked = validateHubState(next);
    if (!checked.ok) return { ok: false, errors: checked.errors };
    return { ok: true, state: next, result };
  }

  // ---------- Dependent artifacts of imported posts ----------
  function describeDependents(state, postIds) {
    const has = id => postIds.has(id);
    const removedIdeas = (state.ideas || []).filter(idea => has(idea.sourcePostId));
    const removedIdeaIds = new Set(removedIdeas.map(idea => idea.id));
    const counts = {
      triage: Object.keys(state.triage || {}).filter(has).length,
      engagementSnapshots: (state.engagementSnapshots || []).filter(item => has(item.postId)).length,
      comments: (state.comments || []).filter(item => has(item.postId)).length,
      ideas: removedIdeas.length,
      drafts: (state.drafts || []).filter(draft => has(draft.sourcePostId) || removedIdeaIds.has(draft.ideaId)).length,
      ideaReferencesPruned: (state.ideas || []).filter(idea => !removedIdeaIds.has(idea.id) && (idea.supportingPostIds || []).some(has)).length
    };
    return { postCount: postIds.size, counts, total: Object.values(counts).reduce((sum, value) => sum + value, 0) };
  }

  function removeDependents(next, postIds) {
    const has = id => postIds.has(id);
    const removedIdeaIds = new Set((next.ideas || []).filter(idea => has(idea.sourcePostId)).map(idea => idea.id));
    next.triage = Object.fromEntries(Object.entries(next.triage || {}).filter(([id]) => !has(id)));
    next.engagementSnapshots = (next.engagementSnapshots || []).filter(item => !has(item.postId));
    next.comments = (next.comments || []).filter(item => !has(item.postId));
    next.drafts = (next.drafts || []).filter(draft => !has(draft.sourcePostId) && !removedIdeaIds.has(draft.ideaId));
    next.ideas = (next.ideas || []).filter(idea => !removedIdeaIds.has(idea.id)).map(idea => (
      (idea.supportingPostIds || []).some(has) ? { ...idea, supportingPostIds: idea.supportingPostIds.filter(id => !has(id)) } : idea
    ));
    // Evidence, profile, opportunities, feedback and unrelated notes are personal data and are never touched.
  }

  function orphanMessage(orphans, action) {
    const parts = Object.entries({ triage: 'triage note(s)', engagementSnapshots: 'metric reading(s)', comments: 'captured discussion(s)', ideas: 'idea(s)', drafts: 'draft(s)', ideaReferencesPruned: 'idea link(s) to prune' })
      .filter(([key]) => orphans.counts[key] > 0).map(([key, label]) => `${orphans.counts[key]} ${label}`);
    return `${orphans.total} local artifact(s) (${parts.join(', ')}) reference ${orphans.postCount} imported post(s) that ${action}. Nothing was changed. Review the list, then explicitly choose to remove the dependent items (personal evidence is never removed).`;
  }

  function importPrivateLibrary(state, raw, options = {}) {
    const now = options.now || new Date();
    const validation = validateRawPosts(raw);
    if (!validation.ok) {
      return { ok: false, imported: 0, skippedExisting: 0, total: validation.accepted.length, rejected: validation.rejected, errors: validation.errors, quarantine: makeQuarantine(raw, validation, now) };
    }
    const kept = (state.customPosts || []).filter(item => item.origin !== 'private-import');
    const keptIds = new Set(kept.map(activityIdOf));
    const fresh = validation.accepted.filter(item => !keptIds.has(item.record.activityId));
    const skippedExisting = validation.accepted.length - fresh.length;
    const total = validation.accepted.length;
    const next = structuredClone(state);
    next.customPosts = [...kept, ...fresh.map(item => ({ ...item.raw, origin: 'private-import' }))];
    const nextIds = new Set(CORE.normalizePosts(next.customPosts).records.map(record => record.id));
    const orphanIds = new Set(libraryRecords(state).map(record => record.id).filter(id => !nextIds.has(id)));
    const orphans = describeDependents(state, orphanIds);
    if (orphans.total > 0) {
      if (options.removeOrphans !== true) {
        return { ok: false, code: 'ORPHANED_REFERENCES', imported: 0, skippedExisting, total, rejected: [], errors: [orphanMessage(orphans, 'are not in the new file; to replace the library you must remove these dependent items')], orphans, quarantine: null };
      }
      removeDependents(next, orphanIds);
    }
    next.meta = { ...(next.meta || {}), libraryImport: { importedAt: new Date(now).toISOString(), count: fresh.length, skippedExisting, total, source: 'posts.json', storage: 'browser localStorage (Phase 1)' } };
    const check = validateHubState(next);
    if (!check.ok) return { ok: false, code: 'INVALID_STATE', imported: 0, skippedExisting, total, rejected: [], errors: check.errors, quarantine: null };
    return { ok: true, imported: fresh.length, skippedExisting, total, rejected: [], errors: [], quarantine: null, state: next, removed: orphans };
  }

  function libraryRecords(state) {
    return CORE.normalizePosts((state.customPosts || []).filter(item => item.origin === 'private-import')).records;
  }

  const UNRESOLVED_HANDLES = Object.freeze(['unknown']);
  const POST_LINK = /^https:\/\/(?:www\.)?linkedin\.com\/posts\/[^\s"'<>]+$/i;

  // People directory for the saved (imported) library. The source rows carry only a handle: no display name is
  // stored, guessed or derived from it, and no profile URL is invented. Links are the saved posts' own validated
  // LinkedIn post URLs. Nothing here schedules monitoring: only the four Radar authors are monitored.
  function savedLibraryAuthors(records) {
    const byHandle = new Map();
    for (const record of records || []) {
      const handle = String(record && record.source && record.source.handle || 'unknown');
      if (!byHandle.has(handle)) byHandle.set(handle, { handle, postCount: 0, topics: new Map(), posts: [], latestAt: '', latestUrl: null });
      const entry = byHandle.get(handle);
      entry.postCount += 1;
      const topic = record.source.topic;
      entry.topics.set(topic, (entry.topics.get(topic) || 0) + 1);
      const url = record.source.url;
      if (typeof url === 'string' && POST_LINK.test(url) && CORE.extractActivityId(url)) {
        entry.posts.push({ id: record.id, url, title: record.titleClean, publishedAt: record.publishedAt });
        if (!entry.latestUrl || String(record.publishedAt) > entry.latestAt) { entry.latestAt = String(record.publishedAt); entry.latestUrl = url; }
      }
    }
    return [...byHandle.values()].map(entry => {
      const unresolved = UNRESOLVED_HANDLES.includes(entry.handle);
      return {
        handle: entry.handle,
        displayName: null,
        label: unresolved ? 'No handle recorded' : 'LinkedIn handle',
        unresolved,
        monitored: false,
        postCount: entry.postCount,
        topics: [...entry.topics.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([topic, count]) => ({ topic, count })),
        posts: entry.posts.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)) || a.url.localeCompare(b.url)),
        latestUrl: entry.latestUrl
      };
    }).sort((a, b) => b.postCount - a.postCount || a.handle.localeCompare(b.handle));
  }

  function planLibraryRemoval(state) {
    return describeDependents(state, new Set(libraryRecords(state).map(record => record.id)));
  }

  // Fail-closed by default. { removeDependents: true } is the explicit option that also removes artifacts that
  // reference the imported posts (and nothing else).
  function removeImportedLibrary(state, options = {}) {
    const ids = new Set(libraryRecords(state).map(record => record.id));
    const orphans = describeDependents(state, ids);
    if (orphans.total > 0 && options.removeDependents !== true) {
      return { ok: false, code: 'ORPHANED_REFERENCES', errors: [orphanMessage(orphans, 'would be removed from this browser')], orphans };
    }
    const next = structuredClone(state);
    next.customPosts = (next.customPosts || []).filter(item => item.origin !== 'private-import');
    removeDependents(next, ids);
    next.meta = { ...(next.meta || {}) };
    delete next.meta.libraryImport;
    const check = validateHubState(next);
    if (!check.ok) return { ok: false, code: 'INVALID_STATE', errors: check.errors, orphans };
    return { ok: true, state: next, removed: orphans };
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

  // ---------- Backups with Radar workflow statuses ----------
  const radarIdSet = radarIds => new Set([...(radarIds && radarIds.posts || []), ...(radarIds && radarIds.topics || [])]);

  // Validate a Radar status map: allowed status values and stable Radar IDs only. strict=false drops bad entries
  // (used for the local, already-stored map); strict=true rejects them (used for imported backups).
  function validateRadarStatuses(map, radarIds, strict = true) {
    const errors = [];
    const value = {};
    const known = radarIdSet(radarIds);
    if (map === undefined || map === null) {
      return strict && map === null ? { ok: false, errors: ['radarStatus must be an object.'], value } : { ok: true, errors, value };
    }
    if (!isObject(map)) return { ok: false, errors: ['radarStatus must be an object.'], value };
    for (const [id, entry] of Object.entries(map)) {
      let problem = '';
      if (!known.has(id)) problem = 'is not a known Radar id';
      else if (!isObject(entry) || !RADAR_STATUSES.includes(entry.status)) problem = 'has an unknown status';
      else if (entry.updatedAt !== undefined && entry.updatedAt !== null && !CORE.isIsoDate(entry.updatedAt)) problem = 'has an invalid updatedAt';
      if (problem) { errors.push(`radarStatus.${clip(id, 60)} ${problem}.`); continue; }
      Object.defineProperty(value, id, { value: entry.updatedAt ? { status: entry.status, updatedAt: entry.updatedAt } : { status: entry.status }, enumerable: true, writable: true, configurable: true });
    }
    return { ok: strict ? errors.length === 0 : true, errors, value };
  }

  function radarIdsInQueue(state, radarIds) {
    const known = radarIdSet(radarIds);
    const ids = new Set();
    for (const idea of (state.ideas || [])) {
      if (idea.sourceKind === 'radar-post' && known.has(idea.radarId)) ids.add(idea.radarId);
      if (idea.sourceKind === 'radar-topic' && known.has(idea.topicId)) ids.add(idea.topicId);
    }
    for (const item of (state.customPosts || [])) if (item.origin === 'radar' && known.has(item.radarId)) ids.add(item.radarId);
    return ids;
  }

  // The Radar status map and the Intelligence queue must agree: an item that is in the queue is never "New", and
  // "Queued" is never shown for an item that is not in the queue. Other statuses are the user's own decisions.
  function reconcileRadarStatuses(map, state, radarIds, now = new Date()) {
    const stamp = new Date(now).toISOString();
    const result = {};
    for (const [id, entry] of Object.entries(map || {})) Object.defineProperty(result, id, { value: { ...entry }, enumerable: true, writable: true, configurable: true });
    const queue = radarIdsInQueue(state, radarIds);
    const changes = [];
    const statusOf = id => (result[id] && result[id].status) || 'New';
    for (const id of queue) {
      if (statusOf(id) === 'New') {
        changes.push({ id, from: 'New', to: 'Queued', reason: 'It is in the Intelligence queue.' });
        result[id] = { status: 'Queued', updatedAt: stamp };
      }
    }
    for (const id of Object.keys(result)) {
      if (result[id].status === 'Queued' && !queue.has(id)) {
        changes.push({ id, from: 'Queued', to: 'New', reason: 'It is not in the Intelligence queue.' });
        result[id] = { status: 'New', updatedAt: stamp };
      }
    }
    return { map: result, changes };
  }

  function buildBackup(state, radarMap, now = new Date()) {
    const radarStatus = {};
    for (const [id, entry] of Object.entries(radarMap || {})) {
      if (isObject(entry) && RADAR_STATUSES.includes(entry.status)) {
        Object.defineProperty(radarStatus, id, { value: entry.updatedAt ? { status: entry.status, updatedAt: entry.updatedAt } : { status: entry.status }, enumerable: true, writable: true, configurable: true });
      }
    }
    return { version: 2, exportedAt: new Date(now).toISOString(), app: 'linkedin-intelligence-hub', state: structuredClone(state), radarStatus };
  }

  // Parse and validate a backup file. Never throws; never changes anything. On success returns the candidate state
  // and the reconciled Radar status map to restore together.
  function readBackup(parsed, currentState, radarIds, now = new Date(), currentRadar = {}) {
    const fail = errors => ({ ok: false, errors });
    try {
      if (!isObject(parsed) || parsed.version !== 2) return fail(['This file is not a version 2 backup.']);
      if (!isObject(parsed.state)) return fail(['The backup has no readable state.']);
      const radar = parsed.radarStatus === undefined ? validateRadarStatuses(currentRadar, radarIds, false) : validateRadarStatuses(parsed.radarStatus, radarIds, true);
      if (!radar.ok) return fail(radar.errors);
      const coerced = CORE.coerceStateShape(structuredClone(parsed.state), now);
      const shape = CORE.validateStateV2(coerced);
      if (!shape.ok) return fail(shape.errors);
      const candidate = mergeLibraryIntoBackup(coerced, currentState || {});
      const checked = validateHubState(candidate);
      if (!checked.ok) return fail(checked.errors);
      const reconciled = reconcileRadarStatuses(radar.value, candidate, radarIds, now);
      return { ok: true, candidate, radar: reconciled.map, reconciled: reconciled.changes, errors: [], hadRadarStatus: parsed.radarStatus !== undefined };
    } catch {
      return fail(['This backup could not be read.']);
    }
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
    savedLibraryAuthors,
    planLibraryRemoval,
    removeImportedLibrary,
    describeDependents,
    makeQuarantineEntry,
    applyMutation,
    validateRadarStatuses,
    reconcileRadarStatuses,
    buildBackup,
    readBackup,
    RADAR_STATUSES,
    mergeLibraryIntoBackup
  };
});

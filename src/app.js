(function () {
  'use strict';

  const CORE = globalThis.LinkedInCore;
  const HUB = globalThis.LinkedInHub;
  const VAULT = globalThis.LinkedInVault;
  const ENCRYPTED_VAULT = globalThis.ENCRYPTED_PRIVATE_LIBRARY;
  const RADAR_POSTS = (globalThis.POSTS || []);
  const RADAR_TOPICS = (globalThis.TOPICS || []);
  const RADAR_META = (globalThis.TRACKER_META || {});
  const STATE_KEY = 'iryna-linkedin-intelligence-engine-v2';
  const RADAR_KEY = 'linkedin-post-radar-state-v1';
  const ROUTES = ['radar', 'home', 'discover', 'engage', 'create', 'knowledge'];
  const KNOWLEDGE_TABS = ['profile', 'evidence', 'people', 'library', 'data'];
  const RADAR_STATUSES = HUB.RADAR_STATUSES;
  const RADAR_IDS = { posts: RADAR_POSTS.map(post => post.id), topics: RADAR_TOPICS.map(topic => topic.id) };
  const KNOWN_RADAR_IDS = new Set([...RADAR_IDS.posts, ...RADAR_IDS.topics]);
  const V1_KEY = 'iryna-linkedin-idea-studio-v1';
  const LABELS = Object.freeze({ OBSERVED: 'OBSERVED', COMPUTED: 'OBSERVED_DERIVED', HYPOTHESIS: 'HYPOTHESIS' });
  // The public build ships no private posts: the base corpus is always empty and the library is imported locally.
  const baseCorpus = HUB.PRIVATE_SEED_POSTS.slice();
  let route = (location.hash.replace('#/', '') || 'radar').split('/')[0];
  if (!ROUTES.includes(route)) route = 'radar';
  let state = loadState();
  let radar = loadRadar();
  let pendingImport = null;
  let unlocking = false;
  let quarantineCounter = 0;
  let ui = { discoverTab: 'ideas', engageTab: 'recommendations', createTab: 'drafts', knowledgeTab: 'profile', search: '', topic: '', sort: 'score', radarSearch: '', radarProfile: '', radarTopic: '', radarStatus: '', peopleSearch: '' };
  let toastTimer;

  const $ = selector => document.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const safeHref = (value, linkedinOnly = false) => CORE.safeHttpsUrl(value, linkedinOnly);
  const nowIso = () => new Date().toISOString();

  // Missing fields of an older v2 state are filled with defaults; malformed values are NOT masked and fail validation.
  function ensureState(value) {
    if (value && value.version === 2) return CORE.coerceStateShape(value, new Date());
    return CORE.createEmptyState(baseCorpus, new Date());
  }

  function validateState(candidate) {
    return HUB.validateHubState(candidate);
  }

  function loadState() {
    const storedRaw = localStorage.getItem(STATE_KEY);
    try {
      const stored = JSON.parse(storedRaw || 'null');
      if (stored && stored.version === 2) {
        const hydrated = ensureState(stored);
        const checked = validateState(hydrated);
        if (checked.ok) return hydrated;
        localStorage.setItem(`${STATE_KEY}-corrupt-${Date.now()}`, storedRaw);
        console.warn('Stored state failed validation and was preserved under a corrupt-state backup key.', checked.errors);
      }
      const old = JSON.parse(localStorage.getItem(V1_KEY) || 'null');
      const migrated = ensureState(CORE.migrateAnyState(old || {}, baseCorpus, new Date()));
      const checkedMigration = validateState(migrated);
      if (!checkedMigration.ok) throw new Error(`Migrated state failed validation: ${checkedMigration.errors.join(' ')}`);
      localStorage.setItem(STATE_KEY, JSON.stringify(migrated));
      return migrated;
    } catch (error) {
      if (storedRaw) {
        try { localStorage.setItem(`${STATE_KEY}-corrupt-${Date.now()}`, storedRaw); } catch { /* preserve best effort only */ }
      }
      console.warn('State load failed; the original payload was preserved and a clean state was opened.', error);
      return ensureState(CORE.createEmptyState(baseCorpus, new Date()));
    }
  }

  function corpus() {
    return CORE.normalizePosts(state.customPosts || []).records;
  }

  // Every state change goes through commit(): the change is applied to a clone, validated and written to storage
  // first, and only a fully saved candidate replaces the in-memory state. A failed save leaves `state` untouched.
  function commit(mutator, message, options = {}) {
    const applied = HUB.applyMutation(state, mutator, { now: new Date(), countEdit: options.countEdit });
    if (!applied.ok) {
      if (!applied.aborted) {
        showToast(`Save blocked: ${applied.errors[0]}`);
        console.error('State validation failed before save.', applied.errors);
      }
      return { ok: false };
    }
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(applied.state));
    } catch (error) {
      showToast('Storage is unavailable or full. Export a backup now.');
      console.error(error);
      return { ok: false };
    }
    state = applied.state;
    if (message) showToast(message);
    return { ok: true, result: applied.result };
  }

  // Replace the whole state with an already validated candidate (imports, restores, removals).
  const replaceWith = candidate => draft => {
    for (const key of Object.keys(draft)) delete draft[key];
    Object.assign(draft, structuredClone(candidate));
  };

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 1500);
  }

  function latestSnapshot(postId) {
    return CORE.latestEngagementFor(postId, state.engagementSnapshots);
  }

  function triage(postId) {
    return state.triage[postId] || { status: 'New', note: '', myReaction: '', myComment: '', updatedAt: null };
  }

  function evidenceForTopic(topic) {
    return state.evidence.filter(item => (item.topics || []).includes(topic));
  }

  function scoreRecord(record) {
    const draftTexts = state.drafts.map(item => CORE.titleTokens(item.text || '')).filter(tokens => tokens.length);
    const similarity = draftTexts.length ? Math.max(...draftTexts.map(tokens => CORE.jaccardTokens(record.titleTokens, tokens))) : 0;
    const novelty = Math.max(0, 100 - similarity * 100);
    const evidenceFit = evidenceForTopic(record.source.topic).some(item => item.userConfirmed && item.verificationStatus === 'verified') ? 100 : 0;
    return CORE.scorePost(record, latestSnapshot(record.id) || {}, {
      asOf: new Date(),
      topicWeights: state.profile.topicWeights || CORE.DEFAULT_TOPIC_WEIGHTS,
      novelty,
      evidenceFit
    });
  }

  function rankedCorpus() {
    return corpus().map(record => ({ record, rank: scoreRecord(record) }))
      .sort((a, b) => b.rank.score - a.rank.score || b.record.publishedAt.localeCompare(a.record.publishedAt));
  }

  function setRoute(next) {
    route = next;
    location.hash = `#/${next}`;
    document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view.id === `view-${next}`));
    document.querySelectorAll('.bottom-nav button').forEach(button => button.classList.toggle('active', button.dataset.route === next));
    renderRoute();
    scrollTo({ top: 0, behavior: 'instant' });
  }

  function labelChip(label) {
    const css = label === LABELS.HYPOTHESIS ? 'hypothesis' : label === LABELS.COMPUTED ? 'computed' : 'observed';
    const text = label === LABELS.COMPUTED ? 'Computed' : label === LABELS.HYPOTHESIS ? 'Hypothesis' : 'Observed';
    return `<span class="tag ${css}">${text}</span>`;
  }

  function progressCounts() {
    return {
      measured: new Set(state.engagementSnapshots.map(item => item.postId)).size,
      shortlisted: Object.values(state.triage).filter(item => item.status === 'Shortlist').length,
      drafts: state.drafts.filter(item => item.status !== 'Used').length,
      used: state.drafts.filter(item => item.status === 'Used').length
    };
  }

  function renderRoute() {
    if (route === 'radar') renderRadar();
    if (route === 'home') renderHome();
    if (route === 'discover') renderDiscover();
    if (route === 'engage') renderEngage();
    if (route === 'create') renderCreate();
    if (route === 'knowledge') renderKnowledge();
  }

  function screenHead(title, text, action = '') {
    return `<div class="screen-head wide"><div><h2>${esc(title)}</h2><p>${esc(text)}</p></div>${action}</div>`;
  }

  function renderHome() {
    const records = corpus();
    const briefing = CORE.buildDailyBriefing(records, state, { asOf: new Date() });
    const counts = progressCounts();
    const trends = CORE.computeSavedLibraryTrends(records).slice(0, 3);
    const opportunities = deriveRelationshipOpportunities(records).slice(0, 3);
    $('#view-home').innerHTML = `${screenHead('Daily intelligence', 'What is worth discussing, where to contribute, and what perspective you can add.')}
      ${records.length ? vaultCard() : emptyLibraryCard()}
      <section class="wide"><div class="progress-strip">
        <div class="progress-stat"><b>${counts.measured}</b><span>measured</span></div>
        <div class="progress-stat"><b>${counts.shortlisted}</b><span>shortlisted</span></div>
        <div class="progress-stat"><b>${counts.drafts}</b><span>${counts.drafts === 1 ? 'draft' : 'drafts'}</span></div>
        <div class="progress-stat"><b>${counts.used}</b><span>used</span></div>
      </div></section>
      <section class="section"><div class="section-title"><h3>Today's briefing</h3><small>${esc(briefing.date)}</small></div>
        ${briefing.items.length ? briefing.items.map((item, index) => `<article class="card briefing-item"><div class="marker">${index + 1}</div><div><div class="meta">${labelChip(item.label)}<span>${esc(item.type)}</span></div><h3>${esc(item.title)}</h3><p>${esc(item.why)}</p><p class="next-action">Next: ${esc(item.nextAction)}</p><button class="secondary" data-action="briefing" data-type="${esc(item.type)}" data-id="${esc(item.postId || item.draftId || '')}">${esc(({ measure: 'Add numbers', contribute: 'Develop idea', evidence: 'Add evidence', profile: 'Edit profile', trend: 'View trend', dedupe: 'Review group' })[item.type] || 'Review')}</button></div></article>`).join('') : '<div class="empty">Nothing urgent. Explore Discover or add fresh evidence.</div>'}
      </section>
      <section class="section"><div class="section-title"><h3>Observed in your saved library</h3><button data-action="goto" data-route="discover" data-tab="trends">View trends</button></div>
        ${trends.map(item => trendCard(item)).join('') || '<div class="empty">Trends appear once your saved library has posts. They describe only your saved library, not the wider market.</div>'}
      </section>
      <section class="section wide"><div class="section-title"><h3>Relationship opportunities</h3><button data-action="add-opportunity">Add</button></div>
        <div class="success"><strong>Monitored Radar authors:</strong> ${HUB.MONITORED_AUTHOR_NAMES.map(esc).join(', ')} (${esc(HUB.MONITOR_SCHEDULE)}). <span data-monitor-note>${esc(HUB.MONITOR_NOTE)}</span> See Knowledge > People.</div>
        ${opportunities.map(opportunityCard).join('') || '<div class="empty">No relationship opportunity is strong enough yet.</div>'}
      </section>`;
  }

  function deriveRelationshipOpportunities(records) {
    const counts = new Map();
    for (const record of records) {
      if (!counts.has(record.source.handle)) counts.set(record.source.handle, { handle: record.source.handle, posts: 0, topics: new Map(), latest: record.source.url, latestAt: record.publishedAt });
      const item = counts.get(record.source.handle);
      item.posts += 1;
      item.topics.set(record.source.topic, (item.topics.get(record.source.topic) || 0) + 1);
      if (record.publishedAt > item.latestAt) {
        item.latest = record.source.url;
        item.latestAt = record.publishedAt;
      }
    }
    const generated = [...counts.values()].filter(item => item.posts >= 3).map(item => {
      const topic = [...item.topics.entries()].sort((a, b) => b[1] - a[1])[0][0];
      return {
        id: `relationship:${item.handle}`,
        type: 'Industry expert',
        title: `Learn from @${item.handle}`,
        why: `${item.posts} saved posts connect this person to ${topic}. This is a relationship hypothesis, not a recommendation to contact them automatically.`,
        nextAction: 'Read one recent post and add a useful technical comment only if you have something concrete to contribute.',
        url: item.latest,
        label: LABELS.HYPOTHESIS,
        status: 'Open'
      };
    });
    return [...state.opportunities, ...generated].sort((a, b) => String(a.status).localeCompare(String(b.status)) || String(a.title).localeCompare(String(b.title)));
  }

  function opportunityCard(item) {
    const href = safeHref(item.url);
    return `<article class="card opportunity"><div class="meta">${labelChip(item.label || LABELS.OBSERVED)}<span>${esc(item.type)}</span><span>${esc(item.status || 'Open')}</span></div><h3>${esc(item.title)}</h3><div class="why">Why: ${esc(item.why || item.reason || 'Added manually.')}</div><p class="next-action">${esc(item.nextAction || '')}</p><div class="actions">${href ? `<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(href)}">Open source</a>` : ''}<button data-action="track-opportunity" data-id="${esc(item.id)}">Track</button></div></article>`;
  }

  function renderDiscover() {
    $('#view-discover').innerHTML = `${screenHead('Discover', 'Find original ideas, observed patterns, duplicates and gaps.', '<button class="primary" data-action="add-source">+ Add source</button>')}
      ${tabs('discover', ['ideas', 'trends', 'library'], ui.discoverTab)}<div id="discoverContent" class="wide"></div>`;
    renderDiscoverContent();
  }

  function tabs(group, values, active) {
    return `<div class="tabs wide tabs-${values.length}" data-tabs="${group}">${values.map(value => `<button data-action="tab" data-group="${group}" data-tab="${value}" class="${value === active ? 'active' : ''}">${value[0].toUpperCase() + value.slice(1)}</button>`).join('')}</div>`;
  }

  function renderDiscoverContent() {
    const target = $('#discoverContent');
    if (!target) return;
    if (ui.discoverTab === 'ideas') target.innerHTML = renderIdeaDiscovery();
    if (ui.discoverTab === 'trends') target.innerHTML = renderTrends();
    if (ui.discoverTab === 'library') target.innerHTML = renderLibrary();
    bindLibraryControls();
  }

  const suggestedAngle = (topic, index = 0) => HUB.suggestedAngle(topic, index);

  function relatedRecords(record, records) {
    return records.map(item => ({ item, similarity: CORE.jaccardTokens(record.titleTokens, item.titleTokens) }))
      .filter(x => x.item.id !== record.id && x.similarity >= 0.25)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3).map(x => x.item);
  }

  function renderIdeaDiscovery() {
    const records = corpus();
    const draftSources = new Set(state.drafts.map(draft => draft.sourcePostId));
    const candidates = rankedCorpus().filter(item => !draftSources.has(item.record.id) && triage(item.record.id).status !== 'Skip').slice(0, 12);
    return `<div class="section-title"><h3>Original contribution opportunities</h3><small>${candidates.length} prioritized</small></div>
      ${candidates.map((item, index) => {
        const angle = suggestedAngle(item.record.source.topic, index % 2);
        const idea = CORE.generateIdea(item.record, angle, relatedRecords(item.record, records));
        return `<article class="card"><div class="card-head"><div><div class="meta">${labelChip(idea.label)}<span class="tag">${esc(item.record.source.topic)}</span></div><h3>${esc(idea.headline)}</h3></div>${scoreChip(item.rank)}</div><p>${esc(idea.centralArgument)}</p><div class="why">Why it matters: ${esc(idea.whyItMatters)}</div><div class="meta"><span>Audience: ${esc(idea.audience.join(', '))}</span><span>Format: ${esc(idea.suggestedFormat)}</span></div><p class="warning">Evidence needed: ${esc(idea.evidenceNeeded.join(' · '))}</p><div class="actions"><button class="primary" data-action="develop" data-post="${esc(item.record.id)}" data-angle="${esc(angle)}">Develop idea</button><button data-action="related" data-post="${esc(item.record.id)}">Related posts</button></div></article>`;
      }).join('') || emptyLibraryNote()}`;
  }

  function renderTrends() {
    const trends = CORE.computeSavedLibraryTrends(corpus());
    const max = Math.max(...trends.flatMap(item => item.series.map(point => point.count)), 1);
    return `<div class="warning">These are observed patterns in your saved library. They are not claims about the wider LinkedIn market.</div>
      <div class="section-title"><h3>Topic activity over time</h3><small>${trends.length} topics</small></div>
      ${trends.map(item => `<article class="card trend-row"><div><div class="meta">${labelChip(item.label)}<span>${esc(item.scope)}</span></div><strong>${esc(item.topic)}</strong><span class="muted">${item.total} saves · latest change ${item.delta >= 0 ? '+' : ''}${item.delta}</span></div><div class="spark" aria-label="Monthly save counts">${item.series.slice(-8).map(point => `<i title="${esc(point.month)}: ${point.count}" style="height:${Math.max(3, Math.round(point.count / max * 34))}px"></i>`).join('')}</div></article>`).join('')}`;
  }

  function renderLibrary() {
    const topics = [...new Set(corpus().map(item => item.source.topic))].sort();
    const rows = filteredLibrary();
    return `<div class="toolbar"><input id="librarySearch" class="control search" type="search" value="${esc(ui.search)}" placeholder="Search saved posts"><select id="libraryTopic" class="control"><option value="">Topic: All</option>${topics.map(topic => `<option ${ui.topic === topic ? 'selected' : ''}>${esc(topic)}</option>`).join('')}</select><select id="librarySort" class="control"><option value="score" ${ui.sort === 'score' ? 'selected' : ''}>Sort: Opportunity</option><option value="engagement" ${ui.sort === 'engagement' ? 'selected' : ''}>Sort: Engagement</option><option value="recent" ${ui.sort === 'recent' ? 'selected' : ''}>Sort: Recent</option></select></div><div class="filters-count">${rows.length} of ${corpus().length} saved posts</div>${rows.map(postCard).join('') || '<div class="empty">No saved posts match these filters.</div>'}`;
  }

  function filteredLibrary() {
    let rows = rankedCorpus().filter(item => !ui.search || `${item.record.titleClean} ${item.record.source.handle} ${item.record.source.topic}`.toLowerCase().includes(ui.search.toLowerCase()))
      .filter(item => !ui.topic || item.record.source.topic === ui.topic);
    if (ui.sort === 'engagement') rows.sort((a, b) => (b.rank.components.engagement.value ?? -1) - (a.rank.components.engagement.value ?? -1));
    if (ui.sort === 'recent') rows.sort((a, b) => b.record.publishedAt.localeCompare(a.record.publishedAt));
    return rows;
  }

  function scoreChip(result) {
    return `<button class="score ${result.band !== 'measured' ? 'provisional' : ''}" data-action="score-info" data-post="${esc(result.postId)}">${Math.round(result.score)}<small>${result.band === 'measured' ? 'SCORE ⓘ' : 'PROVISIONAL ⓘ'}</small></button>`;
  }

  function postCard(item) {
    const record = item.record;
    const snapshot = latestSnapshot(record.id);
    const postState = triage(record.id);
    const href = safeHref(record.source.url, true);
    return `<article class="card post-card" data-post="${esc(record.id)}"><div class="card-head"><div><div class="meta"><span class="tag">${esc(record.source.topic)}</span><span>@${esc(record.source.handle)}</span><span>${esc(record.collectedAt.slice(0, 10))}</span></div><h3>${esc(record.titleClean)}</h3><div class="meta"><span>${snapshot ? `Manual engagement: ${esc(snapshot.reactions)}/${esc(snapshot.comments)}/${esc(snapshot.reposts)}` : 'Engagement unavailable'}</span><span>Status: ${esc(postState.status)}</span></div></div>${scoreChip(item.rank)}</div><div class="why">Why: ${esc(item.rank.components.relevance.reason)} · confidence ${Math.round(item.rank.confidence * 100)}%</div><div class="actions"><button class="primary" data-action="${snapshot ? 'develop' : 'measure'}" data-post="${esc(record.id)}">${snapshot ? 'Develop idea' : 'Add numbers'}</button>${href ? `<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(href)}">Open on LinkedIn</a>` : ''}<button data-action="post-detail" data-post="${esc(record.id)}">Details</button></div></article>`;
  }

  function bindLibraryControls() {
    const search = $('#librarySearch');
    if (search) search.oninput = event => { ui.search = event.target.value; renderDiscoverContent(); };
    const topic = $('#libraryTopic');
    if (topic) topic.onchange = event => { ui.topic = event.target.value; renderDiscoverContent(); };
    const sort = $('#librarySort');
    if (sort) sort.onchange = event => { ui.sort = event.target.value; renderDiscoverContent(); };
  }

  function renderEngage() {
    $('#view-engage').innerHTML = `${screenHead('Engage', 'Prioritize meaningful discussions and draft comments for manual review.')}
      ${tabs('engage', ['recommendations', 'measure', 'comments'], ui.engageTab)}<div id="engageContent" class="wide"></div>`;
    renderEngageContent();
  }

  function renderEngageContent() {
    const target = $('#engageContent');
    if (!target) return;
    if (ui.engageTab === 'recommendations') target.innerHTML = renderDiscussionRecommendations();
    if (ui.engageTab === 'measure') target.innerHTML = renderMeasureQueue();
    if (ui.engageTab === 'comments') target.innerHTML = renderComments();
  }

  function missingPerspective(record) {
    const map = {
      'Agents & MCP': 'The discussion may be missing authorization, evaluation and recovery boundaries.',
      '.NET, Azure & cloud': 'The discussion may be missing a concrete .NET implementation and Azure operating boundary.',
      'RAG & search': 'The discussion may be missing retrieval evaluation, permissions and failure analysis.',
      'System design': 'The discussion may be missing explicit trade-offs, failure signals and rollback ownership.'
    };
    return map[record.source.topic] || 'The discussion may benefit from a concrete mechanism, constraint or decision rule.';
  }

  function commentOptions(record) {
    const topic = record.source.topic;
    return [
      { type: 'Technical', text: `A useful implementation question for ${topic} is where deterministic controls stop and model judgment begins. That boundary usually decides whether the design remains testable in production.` },
      { type: 'Challenging', text: `I would challenge one assumption here: does this still hold when permissions change, tools fail, or the model is upgraded? The failure path may be more informative than the happy path.` },
      { type: 'Friendly', text: `Useful framing. I would be interested in how you would measure success in production and which signal would make you stop or redesign the approach.` }
    ];
  }

  function renderDiscussionRecommendations() {
    const recommendations = rankedCorpus().filter(item => triage(item.record.id).status !== 'Skip').slice(0, 12);
    return `<div class="warning">Recommendations prioritize fit and a missing technical perspective. High engagement alone is not treated as professional value.</div>${recommendations.length ? '' : emptyLibraryNote()}${recommendations.map(item => `<article class="card"><div class="card-head"><div><div class="meta">${labelChip(LABELS.HYPOTHESIS)}<span class="tag">${esc(item.record.source.topic)}</span></div><h3>${esc(item.record.titleClean)}</h3></div>${scoreChip(item.rank)}</div><div class="why">Relevant because: ${esc(missingPerspective(item.record))}</div><div class="actions"><button class="primary" data-action="comment-ideas" data-post="${esc(item.record.id)}">Draft comments</button><a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(safeHref(item.record.source.url, true))}">Open discussion</a></div></article>`).join('')}`;
  }

  function renderMeasureQueue() {
    const rows = rankedCorpus().filter(item => !latestSnapshot(item.record.id)).slice(0, 20);
    return `<div class="section-title"><h3>Manual engagement queue</h3><small>${rows.length} shown</small></div>${rows.length ? rows.map(item => `<article class="card quick-entry" data-post="${esc(item.record.id)}"><div class="meta"><span class="tag">${esc(item.record.source.topic)}</span><span>@${esc(item.record.source.handle)}</span></div><h3>${esc(item.record.titleClean)}</h3><div class="metric-grid"><label class="field-label">Reactions<input class="num" data-metric="reactions" type="number" min="0" inputmode="numeric" placeholder="0"></label><label class="field-label">Comments<input class="num" data-metric="comments" type="number" min="0" inputmode="numeric" placeholder="0"></label><label class="field-label">Reposts<input class="num" data-metric="reposts" type="number" min="0" inputmode="numeric" placeholder="0"></label></div><div class="actions"><a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(safeHref(item.record.source.url, true))}">Open on LinkedIn</a><button class="primary" data-action="save-metrics" data-post="${esc(item.record.id)}">Save</button></div></article>`).join('') : (corpus().length ? '<div class="empty">Every saved post has a manual engagement reading.</div>' : emptyLibraryNote())}`;
  }

  function renderComments() {
    return `<div class="section-title"><h3>Captured discussions</h3><button class="primary" data-action="add-comment">+ Add discussion</button></div>${state.comments.length ? state.comments.slice().reverse().map(comment => `<article class="card"><div class="meta"><span class="tag">${esc(comment.tag)}</span>${labelChip(comment.label || LABELS.OBSERVED)}</div><p>${esc(comment.text)}</p><div class="comment-drafts">${(comment.suggestions || []).map(option => `<div class="comment-option"><b>${esc(option.type)}</b><br>${esc(option.text)}</div>`).join('')}</div><div class="actions"><button data-action="comment-to-evidence" data-id="${esc(comment.id)}">Save as evidence</button><button data-action="delete-comment" data-id="${esc(comment.id)}" class="danger">Delete</button></div></article>`).join('') : '<div class="empty">Paste a discussion excerpt you chose to study. The app will suggest tags and three review-only comments.</div>'}`;
  }

  function renderCreate() {
    $('#view-create').innerHTML = `${screenHead('Create', 'Develop original, evidence-aware drafts. Nothing is published automatically.')}
      ${tabs('create', ['ideas', 'drafts', 'used'], ui.createTab)}<div id="createContent" class="wide"></div>`;
    renderCreateContent();
  }

  function renderCreateContent() {
    const target = $('#createContent');
    if (!target) return;
    if (ui.createTab === 'ideas') {
      const records = corpus();
      const ideas = state.ideas.map(idea => ({ idea, record: records.find(item => item.id === idea.sourcePostId) || null })).filter(item => item.record || item.idea.sourceKind === 'radar-topic');
      target.innerHTML = ideas.length ? ideas.slice().reverse().map(({ idea, record }) => ideaCard(idea, record)).join('') : '<div class="empty">No ideas yet. Send a Radar post or topic to Intelligence, or shortlist an idea in Discover.</div>';
    }
    if (ui.createTab === 'drafts') {
      const drafts = state.drafts.filter(item => item.status !== 'Used');
      target.innerHTML = drafts.length ? drafts.slice().reverse().map(draftCard).join('') : '<div class="empty">No drafts yet. Start from a prioritized idea in Discover.</div>';
    }
    if (ui.createTab === 'used') {
      const used = state.drafts.filter(item => item.status === 'Used');
      target.innerHTML = used.length ? used.slice().reverse().map(draftCard).join('') : '<div class="empty">No draft has been marked used. Publishing remains manual.</div>';
    }
  }

  function ideaOrigin(idea) {
    return idea.sourceKind === 'radar-topic' ? 'From Radar topic' : idea.sourceKind === 'radar-post' ? 'From Radar post' : 'From saved library';
  }

  function ideaCard(idea, record) {
    const hook = idea.suggestedHook ? `<div class="why">Template hook (not your experience): ${esc(idea.suggestedHook)}</div>` : '';
    return `<article class="card idea-card" data-idea-card="${esc(idea.id)}"><div class="meta">${labelChip(idea.label || LABELS.HYPOTHESIS)}<span class="tag">${esc(idea.angle)}</span><span class="tag computed">${esc(ideaOrigin(idea))}</span></div><h3>${esc(idea.headline)}</h3><p>${esc(idea.centralArgument)}</p>${hook}<div class="why">Evidence needed: ${esc((idea.evidenceNeeded || []).join(' · '))}</div><button class="primary" data-action="open-studio" data-idea="${esc(idea.id)}">Continue</button></article>`;
  }

  function draftCard(draft) {
    const lint = CORE.groundingLint(draft.text || '', state.evidence.filter(item => (draft.evidenceIds || []).includes(item.id)));
    return `<article class="card"><div class="meta"><span class="tag">${esc(draft.status)}</span><span>${esc(draft.angle)}</span><span>${draft.revisions.length} version${draft.revisions.length === 1 ? '' : 's'}</span></div><h3>${esc(draft.centralArgument || 'Untitled draft')}</h3><div class="draft-preview">${esc(draft.text || 'No text generated yet.')}</div><div class="checklist"><div class="check ${lint.pass ? 'pass' : 'error'}">${lint.pass ? 'Grounding checks pass for recorded evidence.' : `${lint.violations.length} grounding issue(s) require review.`}</div></div><div class="actions"><button class="primary" data-action="edit-draft" data-draft="${esc(draft.id)}">Edit</button><button data-action="versions" data-draft="${esc(draft.id)}">Versions</button></div></article>`;
  }

  function renderKnowledge() {
    $('#view-knowledge').innerHTML = `${screenHead('Knowledge', 'Profile, evidence, people, your private library, and data backup. Everything stays in this browser.')}
      ${tabs('knowledge', KNOWLEDGE_TABS, ui.knowledgeTab)}<div id="knowledgeContent" class="wide"></div>`;
    renderKnowledgeContent();
  }

  function renderKnowledgeContent() {
    const target = $('#knowledgeContent');
    if (!target) return;
    if (ui.knowledgeTab === 'profile') target.innerHTML = renderProfile();
    if (ui.knowledgeTab === 'evidence') target.innerHTML = renderEvidence();
    if (ui.knowledgeTab === 'people') target.innerHTML = renderPeople();
    if (ui.knowledgeTab === 'library') target.innerHTML = renderKnowledgeLibrary();
    if (ui.knowledgeTab === 'data') target.innerHTML = renderData();
  }

  function renderProfile() {
    const profile = state.profile;
    const proposal = CORE.proposeProfileUpdate(profile, state.feedback);
    return `<div class="section-title"><h3>Editable professional profile</h3><button class="primary" data-action="edit-profile">Edit</button></div><div class="profile-list"><div class="profile-row"><b>Positioning</b>${esc(profile.professionalPositioning)}</div><div class="profile-row"><b>Expertise</b>${esc(profile.technicalExpertise.join(', '))}</div><div class="profile-row"><b>Interests</b>${esc(profile.interests.join(', '))}</div><div class="profile-row"><b>Writing style</b>${esc(profile.writingStyle.join(', '))}</div><div class="profile-row"><b>Content pillars</b>${esc(profile.contentPillars.join(', '))}</div><div class="profile-row"><b>Objectives</b>${esc(profile.objectives.join(', '))}</div></div><div class="warning"><strong>No silent profile changes.</strong> Feedback may propose updates, but you must review and apply them explicitly.</div>${proposal.reasons.length ? `<article class="card"><div class="meta">${labelChip(LABELS.HYPOTHESIS)}</div><h3>Profile adjustment proposal</h3>${proposal.reasons.map(reason => `<p>${esc(reason)}</p>`).join('')}<button data-action="apply-profile-proposal">Review and apply</button></article>` : ''}`;
  }

  function renderEvidence() {
    return `<div class="section-title"><h3>Personal evidence bank</h3><button class="primary" data-action="add-evidence">+ Add evidence</button></div><div class="warning">Personal-experience claims require confirmed evidence. Unverified notes can guide a draft but cannot support a personal claim or metric.</div>${state.evidence.length ? state.evidence.slice().reverse().map(item => `<article class="card evidence-card"><div class="meta"><span class="tag">${esc(item.kind)}</span><span>${esc(item.verificationStatus)}</span><span class="confidence">Confidence: ${esc(item.confidence || 'unknown')}</span></div><h3>${esc(item.description)}</h3><p>${esc(item.context || '')}</p><div class="chips">${(item.topics || []).map(topic => `<span class="tag computed">${esc(topic)}</span>`).join('')}</div><div class="actions"><button data-action="edit-evidence" data-id="${esc(item.id)}">Edit</button><button class="danger" data-action="delete-evidence" data-id="${esc(item.id)}">Delete</button></div></article>`).join('') : '<div class="empty">Add a project, architecture decision, lesson, verified metric, talk or publication. This becomes the only source for personal-experience claims.</div>'}`;
  }

  const isPlain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const dateLabel = (value, fallback = 'never') => (typeof value === 'string' && CORE.isIsoDate(value) ? value.slice(0, 10) : fallback);
  const countOf = value => (Number.isInteger(value) && value >= 0 ? value : 0);

  // Imported vs skipped-existing wording; never implies every file record became a private-import record.
  function importSummary(info) {
    if (!isPlain(info)) return '';
    const count = countOf(info.count);
    const skipped = countOf(info.skippedExisting);
    const total = Number.isInteger(info.total) && info.total >= 0 ? info.total : count + skipped;
    return `${total} valid in the last file, ${skipped} skipped because ${skipped === 1 ? 'it already exists' : 'they already exist'} as Radar source${skipped === 1 ? '' : 's'}`;
  }

  function renderKnowledgeLibrary() {
    const records = corpus();
    const privateCount = HUB.libraryRecords(state).length;
    const radarCount = (state.customPosts || []).filter(item => item.origin === 'radar').length;
    const info = isPlain(state.meta) && isPlain(state.meta.libraryImport) ? state.meta.libraryImport : null;
    const duplicates = CORE.detectDuplicateClusters(records).clusters.filter(cluster => cluster.members.length > 1);
    return `<div class="success"><strong>Private library:</strong> <span data-library-count>${privateCount}</span> imported posts held in this browser's localStorage (Phase 1)${info ? ` (${esc(importSummary(info))})` : ''}. ${radarCount} source${radarCount === 1 ? '' : 's'} sent from Radar. ${records.length} sources in total. Keyword similarity and title-based duplicate detection are local and deterministic; no semantic embeddings.</div>
      ${privateCount ? '' : `${vaultCard()}<div class="warning">No private library is loaded. Unlock the encrypted vault above, or import your own <code>posts.json</code> under Data/Backup. No plaintext library is stored in GitHub.</div><div class="actions"><button data-action="goto-data">Open Data/Backup</button></div>`}
      <div class="section-title"><h3>Title-similar groups</h3><small>${duplicates.length} groups</small></div>${duplicates.map(cluster => `<article class="card"><div class="meta">${labelChip(LABELS.COMPUTED)}<span>${esc(cluster.method)}</span><span>Similarity ${Math.round(cluster.similarity * 100)}%</span></div><h3>${cluster.members.length} related saved records</h3><button data-action="cluster" data-id="${esc(cluster.id)}">Review group</button></article>`).join('') || '<div class="empty">No title-similar groups in the saved library.</div>'}`;
  }

  // Directory of every author (by LinkedIn handle) in the imported library. Names are never invented from handles.
  function renderSavedAuthors() {
    const people = HUB.savedLibraryAuthors(HUB.libraryRecords(state));
    if (!people.length) return '<div class="section-title"><h3>Authors in your saved library</h3><small>0 authors</small></div><div class="empty">Unlock your encrypted vault or import your library to list its authors here. Only the four Radar authors above are monitored.</div>';
    const unresolved = people.filter(person => person.unresolved).length;
    return `<div class="section-title"><h3>Authors in your saved library</h3><small data-saved-authors-count>${people.length} authors${unresolved ? ` (${people.length - unresolved} with a handle, ${unresolved} without)` : ''}</small></div>
      <div class="success">Built from the handles in your imported file: no display names are stored or guessed. Saved authors are <strong>not monitored</strong>; no schedule is created for them. Links open the saved LinkedIn post URLs.</div>
      <input id="peopleSearch" class="control" type="search" placeholder="Search saved authors by handle" aria-label="Search saved authors by handle" value="${esc(ui.peopleSearch)}">
      <div id="peopleList">${savedAuthorRows(people)}</div>`;
  }

  function savedAuthorRows(people) {
    const query = ui.peopleSearch.trim().toLowerCase();
    const shown = query ? people.filter(person => person.handle.toLowerCase().includes(query)) : people;
    return `${query ? `<div class="filters-count">${shown.length} of ${people.length} authors match</div>` : ''}${shown.map(person => `<article class="card saved-author" data-saved-author="${esc(person.handle)}" data-post-count="${person.postCount}"><div class="meta"><span class="tag handle-label">${esc(person.label)}</span><span>${person.postCount} saved post${person.postCount === 1 ? '' : 's'}</span><span>not monitored</span></div><h3>@${esc(person.handle)}</h3>${person.topics.length ? `<p class="muted">${person.topics.slice(0, 3).map(item => `${esc(item.topic)} (${item.count})`).join(' · ')}</p>` : ''}${person.posts.length ? `<details><summary>${person.posts.length} saved post link${person.posts.length === 1 ? '' : 's'}</summary><ul class="orphan-list">${person.posts.map(post => { const href = safeHref(post.url, true); return href ? `<li><a data-post-link target="_blank" rel="noopener noreferrer" href="${esc(href)}">${esc(post.title)}</a></li>` : ''; }).join('')}</ul></details>` : ''}</article>`).join('') || '<div class="empty">No saved author matches that search.</div>'}`;
  }

  function renderPeople() {
    const authors = HUB.monitoredAuthors(RADAR_POSTS);
    const opportunities = deriveRelationshipOpportunities(corpus());
    return `<div class="section-title"><h3>Monitored Radar authors</h3><small>${authors.length} authors</small></div>
      <div class="warning">${esc(HUB.MONITOR_NOTE)}</div>
      ${authors.map(author => { const href = safeHref(author.profileUrl, true); return `<article class="card monitored-author" data-monitored="${esc(author.name)}"><div class="meta"><span class="tag computed">Monitored</span><span>${author.postCount} Radar post${author.postCount === 1 ? '' : 's'}</span></div><h3>${esc(author.name)}</h3><p class="muted">${esc(author.role)}</p><div class="why">${esc(author.schedule)}</div>${href ? `<div class="actions"><a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(href)}">Open profile</a></div>` : ''}</article>`; }).join('')}
      ${renderSavedAuthors()}
      <div class="section-title"><h3>Relationship and professional opportunities</h3><button class="primary" data-action="add-opportunity">+ Add</button></div>
      ${opportunities.map(opportunityCard).join('') || '<div class="empty">No opportunity yet. Hypotheses appear when a saved author has three or more posts, or add one manually. Nothing is contacted automatically.</div>'}`;
  }

  function renderData() {
    const privateCount = HUB.libraryRecords(state).length;
    const quarantined = quarantineKeys();
    const meta = isPlain(state.meta) ? state.meta : {};
    const info = isPlain(meta.libraryImport) ? meta.libraryImport : null;
    return `<div class="section-title"><h3>Data and backup</h3></div>
      <div class="success"><strong>Where your data lives:</strong> this browser's localStorage (Phase 1 integration, validated before every save). It is not sent to GitHub or any server. Clearing site data removes it, so export a backup.</div>
      <div class="profile-list">
        <div class="profile-row"><b>Private library</b><span>${privateCount} imported posts${info ? ` · last import ${esc(dateLabel(info.importedAt, 'unknown'))} · ${esc(importSummary(info))}` : ''}</span></div>
        <div class="profile-row"><b>Local state</b><span>Schema v${esc(state.version)} · ${corpus().length} sources · ${state.ideas.length} ideas · ${state.evidence.length} evidence · ${state.drafts.length} drafts</span></div>
        <div class="profile-row"><b>Last export</b><span>${esc(dateLabel(meta.lastExportAt))} · ${countOf(meta.editsSinceExport)} edits since</span></div>
      </div>
      ${privateCount ? '' : vaultCard()}
      <div class="sheet-actions"><button class="primary" data-action="import">Import posts.json or backup</button><button data-action="export">Export complete backup</button></div>
      <div class="warning"><strong>Importing your library:</strong> choose the <code>posts.json</code> array from your source ZIP, or a backup exported here (backups include your Radar workflow statuses). Every record is validated; duplicate activity IDs or malformed rows reject the whole file. Only bounded error metadata and a hash of a rejected file are kept locally, never the file itself, and nothing changes. A pre-import backup downloads before anything is replaced. Backups contain your private library: keep them private.</div>
      <div class="warning"><strong>Human control:</strong> no automatic publishing, messaging, commenting, connecting or liking. No scraping. No external service receives your data.</div>
      ${privateCount ? '<div class="actions"><button class="danger" data-action="remove-library">Remove imported library from this browser</button></div>' : ''}
      <div class="section-title"><h3>Rejected imports</h3><small>${quarantined.length}</small></div>
      ${quarantined.map(item => `<article class="card"><div class="meta"><span class="tag">${esc(item.value.code || 'rejected')}</span><span>${esc(String(item.value.at || '').slice(0, 16))}</span></div><p>${esc(item.value.reason || 'Rejected payload')}</p>${item.value.payloadHash ? `<p class="muted">Payload not stored · hash ${esc(item.value.payloadHash)}</p>` : ''}<div class="actions"><button class="danger" data-action="discard-quarantine" data-key="${esc(item.key)}">Discard</button></div></article>`).join('') || '<div class="empty">No rejected imports. Rejected files leave only a short error record (in this browser only) until you discard it.</div>'}`;
  }

  function quarantineKeys() {
    const out = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(`${STATE_KEY}-quarantine-`)) {
        try { out.push({ key, value: JSON.parse(localStorage.getItem(key)) || {} }); } catch { out.push({ key, value: { reason: 'Unreadable quarantined payload' } }); }
      }
    }
    return out.sort((a, b) => String(b.value.at || '').localeCompare(String(a.value.at || '')));
  }

  // Entries are bounded metadata (built by HUB.makeQuarantineEntry): reason, codes, counts and a payload hash. The
  // rejected payload itself is never written to storage.
  function quarantinePayload(entry) {
    if (!entry) return false;
    quarantineCounter += 1;
    try {
      localStorage.setItem(`${STATE_KEY}-quarantine-${Date.now()}-${quarantineCounter}`, JSON.stringify(entry));
      return true;
    } catch {
      return false;
    }
  }

  const rejectEntry = (payload, info) => quarantinePayload(HUB.makeQuarantineEntry(payload, info, new Date()));

  function emptyLibraryNote() {
    return '<div class="empty">No saved posts yet. Send a Radar post to Intelligence, or import your own posts.json under Knowledge &gt; Data/Backup.</div>';
  }

  // Client-side vault unlock card (not server authentication). Shown while no private library is imported.
  function vaultCard() {
    if (!VAULT || !ENCRYPTED_VAULT || HUB.libraryRecords(state).length) return '';
    return `<section class="card onboarding vault-card wide" data-vault-card><div class="meta"><span class="tag">Encrypted private library</span></div><h3>Unlock your ${ENCRYPTED_VAULT.recordCount}-post private library</h3><p>The encrypted library is hosted with this site as ciphertext. Your key file stays on your device. Unlocking decrypts locally in this browser: no login, backend or network. The decrypted records are then stored in this browser's localStorage for this device. This is a client-side vault unlock, not server authentication.</p><div class="actions"><button class="primary" data-action="unlock-vault">Unlock my ${ENCRYPTED_VAULT.recordCount}-post vault</button></div><p class="muted">You will be asked to choose your key JSON file. It is read once in memory and never stored.</p></section>`;
  }

  function emptyLibraryCard() {
    return `${vaultCard()}<section class="card onboarding wide"><div class="meta"><span class="tag">Private library not loaded</span></div><h3>Start with the public Radar, add your library when ready</h3><p>The public Radar works immediately. For private ranking, trends, duplicates and evidence-gated drafts, unlock your encrypted vault or import your own <code>posts.json</code> from your source ZIP. It stays in this browser.</p><div class="actions"><button class="primary" data-action="goto" data-route="radar">Open Radar</button><button data-action="goto-data">Import posts.json</button></div></section>`;
  }

  function trendCard(item) {
    return `<article class="card trend-row"><div><div class="meta">${labelChip(item.label)}</div><strong>${esc(item.topic)}</strong><span class="muted">${item.total} saves · ${esc(item.direction)}</span></div><span class="tag computed">${item.delta >= 0 ? '+' : ''}${item.delta}</span></article>`;
  }

  // ---------- Radar (public data from data.js; workflow status kept in this browser) ----------
  function loadRadar() {
    try {
      const value = JSON.parse(localStorage.getItem(RADAR_KEY) || '{}');
      return HUB.validateRadarStatuses(value, RADAR_IDS, false).value;
    } catch { return {}; }
  }

  function saveRadar(map = radar) {
    try { localStorage.setItem(RADAR_KEY, JSON.stringify(map)); return true; } catch { showToast('Storage is full or unavailable. Export a backup.'); return false; }
  }

  const radarStatus = id => (radar[id] && RADAR_STATUSES.includes(radar[id].status)) ? radar[id].status : 'New';

  // The in-memory map only changes once the new map has been written.
  function setRadarStatus(id, status) {
    if (!RADAR_STATUSES.includes(status) || !KNOWN_RADAR_IDS.has(id)) return false;
    const next = { ...radar, [id]: { ...(radar[id] || {}), status, updatedAt: nowIso() } };
    if (!saveRadar(next)) return false;
    radar = next;
    return true;
  }

  const formatCount = value => Number.isFinite(value) ? new Intl.NumberFormat('en', { notation: value > 999 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value) : 'Unknown';

  function radarPostSent(post) {
    const activityId = CORE.extractActivityId(post.postUrl);
    return (state.ideas || []).some(idea => idea.sourceKind === 'radar-post' && idea.radarId === post.id) || (state.customPosts || []).some(item => item.origin === 'radar' && CORE.extractActivityId(item.url) === activityId);
  }

  const radarTopicSent = topic => (state.ideas || []).some(idea => idea.id === HUB.topicIdeaId(topic));

  function sentChip(sent) {
    return sent ? '<span class="tag computed sent-chip">In Intelligence queue</span>' : '';
  }

  function sendRadarPostAction(id) {
    const post = RADAR_POSTS.find(item => item.id === id);
    if (!post) return;
    const result = HUB.sendRadarPost(state, post, { now: new Date() });
    if (!result.ok) { showToast('This Radar post could not be converted to a source.'); return; }
    if (!result.added) { showToast('Already in your Intelligence queue.'); return; }
    if (!commit(replaceWith(result.state), 'Sent to Intelligence: see Create > Ideas.').ok) return;
    if (radarStatus(id) === 'New') setRadarStatus(id, 'Queued');
    renderRadar();
  }

  function sendRadarTopicAction(id) {
    const topic = RADAR_TOPICS.find(item => item.id === id);
    if (!topic) return;
    const result = HUB.sendRadarTopic(state, topic, { now: new Date() });
    if (!result.added) { showToast('Already in your Intelligence queue.'); return; }
    if (!commit(replaceWith(result.state), 'Topic sent to Intelligence: see Create > Ideas.').ok) return;
    if (radarStatus(id) === 'New') setRadarStatus(id, 'Queued');
    renderRadar();
  }

  function renderRadar() {
    const authors = HUB.monitoredAuthors(RADAR_POSTS);
    const profiles = [...new Set(RADAR_POSTS.map(post => post.profile))].sort();
    const topics = [...new Set(RADAR_POSTS.map(post => post.topic))].sort();
    const queued = (state.ideas || []).filter(idea => idea.sourceKind === 'radar-post' || idea.sourceKind === 'radar-topic').length;
    $('#view-radar').innerHTML = `${screenHead('Radar', 'Public high-engagement posts and original topic opportunities. Send any item to Intelligence to work on it privately.')}
      <section class="wide"><div class="progress-strip">
        <div class="progress-stat"><b>${RADAR_POSTS.length}</b><span>public posts</span></div>
        <div class="progress-stat"><b>${profiles.length}</b><span>authors</span></div>
        <div class="progress-stat"><b>${RADAR_TOPICS.length}</b><span>topics</span></div>
        <div class="progress-stat"><b>${queued}</b><span>in Intelligence</span></div>
      </div></section>
      <section class="section wide" aria-labelledby="monitorHeading"><div class="section-title"><h3 id="monitorHeading">Monitored authors</h3></div>
        <div class="monitor-list">${authors.map(author => `<div class="monitor-row"><b>${esc(author.name)}</b><span class="tag computed">Monitored</span><small>${esc(author.schedule)}</small></div>`).join('')}</div>
        <p class="route-note">${esc(HUB.MONITOR_NOTE)}</p></section>
      <section class="section wide" aria-labelledby="topicHeading"><div class="section-title"><h3 id="topicHeading">Topic Radar</h3><small>${RADAR_TOPICS.length} opportunities</small></div>
        <div class="radar-grid">${RADAR_TOPICS.map(radarTopicCard).join('')}</div></section>
      <section class="section wide" aria-labelledby="postsHeading"><div class="section-title"><h3 id="postsHeading">Public post Radar</h3><small id="radarShown"></small></div>
        <div class="toolbar"><input id="radarSearch" class="control search" type="search" value="${esc(ui.radarSearch)}" placeholder="Search topic, hook, profile" aria-label="Search Radar"><select id="radarProfile" class="control" aria-label="Author filter"><option value="">All authors</option>${profiles.map(item => `<option ${ui.radarProfile === item ? 'selected' : ''}>${esc(item)}</option>`).join('')}</select><select id="radarTopic" class="control" aria-label="Topic filter"><option value="">All topics</option>${topics.map(item => `<option ${ui.radarTopic === item ? 'selected' : ''}>${esc(item)}</option>`).join('')}</select><select id="radarStatus" class="control" aria-label="Status filter"><option value="">All statuses</option>${RADAR_STATUSES.map(item => `<option ${ui.radarStatus === item ? 'selected' : ''}>${item}</option>`).join('')}</select></div>
        <div id="radarPosts" class="radar-grid"></div></section>
      <p class="route-note wide"><strong>Method:</strong> ${esc(RADAR_META.methodology || '')} Workflow status is private to this browser. Reuse the idea or structure, not the author's wording. No automatic LinkedIn actions.</p>`;
    renderRadarPosts();
  }

  function radarTopicCard(topic) {
    return `<article class="card radar-card" data-radar-topic="${esc(topic.id)}"><div class="meta"><span class="tag">${esc(topic.pillar)}</span>${sentChip(radarTopicSent(topic))}</div><h3>${esc(topic.title)}</h3><p>${esc(topic.angle)}</p><div class="why">Template hook: ${esc(topic.hook)}</div><div class="meta"><span>${esc(topic.format)}</span></div><div class="actions"><button class="primary" data-action="send-radar-topic" data-id="${esc(topic.id)}">Send to Intelligence</button><button data-action="copy-radar-hook" data-id="${esc(topic.id)}">Copy hook</button><select class="control status-select" data-radar-status="${esc(topic.id)}" aria-label="Topic workflow status">${RADAR_STATUSES.map(item => `<option ${item === radarStatus(topic.id) ? 'selected' : ''}>${item}</option>`).join('')}</select></div></article>`;
  }

  function radarPostCard(post) {
    const href = safeHref(post.postUrl, true);
    return `<article class="card radar-card" data-radar-post="${esc(post.id)}"><div class="meta"><span class="tag ${post.signal === 'Standout' ? 'hypothesis' : ''}">${esc(post.signal)}</span><span>${esc(post.date)}</span>${sentChip(radarPostSent(post))}</div><h3>${esc(post.title)}</h3><div class="meta"><b>${esc(post.profile)}</b><span>${esc(post.role)}</span></div><div class="meta"><span>${esc(post.topic)} · ${esc(post.contentType)}</span></div><div class="metric-grid"><div class="metric"><b>${formatCount(post.reactions)}</b><span>reactions</span></div><div class="metric"><b>${formatCount(post.comments)}</b><span>comments</span></div><div class="metric"><b>${formatCount(post.engagementKnown)}</b><span>known total</span></div></div><div class="why"><b>Why it worked:</b> ${esc(post.whyItWorked)}</div><div class="why reuse"><b>Reuse angle:</b> ${esc(post.reuseAngle)}</div><div class="why">Suggested hook: ${esc(post.iraHook)}</div><div class="actions"><button class="primary" data-action="send-radar-post" data-id="${esc(post.id)}">Send to Intelligence</button>${href ? `<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(href)}">Open post</a>` : ''}<button data-action="copy-radar-hook" data-id="${esc(post.id)}">Copy hook</button><select class="control status-select" data-radar-status="${esc(post.id)}" aria-label="Workflow status">${RADAR_STATUSES.map(item => `<option ${item === radarStatus(post.id) ? 'selected' : ''}>${item}</option>`).join('')}</select></div></article>`;
  }

  function renderRadarPosts() {
    const target = $('#radarPosts');
    if (!target) return;
    const q = ui.radarSearch.trim().toLowerCase();
    const rows = RADAR_POSTS.filter(post => (!q || Object.values(post).join(' ').toLowerCase().includes(q)) && (!ui.radarProfile || post.profile === ui.radarProfile) && (!ui.radarTopic || post.topic === ui.radarTopic) && (!ui.radarStatus || radarStatus(post.id) === ui.radarStatus))
      .sort((a, b) => (Number.isFinite(b.engagementKnown) ? b.engagementKnown : -1) - (Number.isFinite(a.engagementKnown) ? a.engagementKnown : -1));
    $('#radarShown').textContent = `Showing ${rows.length} of ${RADAR_POSTS.length} · sorted by visible interactions`;
    target.innerHTML = rows.map(radarPostCard).join('') || '<div class="empty">No posts match these filters.</div>';
  }

  function openSheet(title, body) {
    $('#sheetTitle').textContent = title;
    $('#sheetBody').innerHTML = body;
    $('#sheet').showModal();
  }

  function closeSheet() { if ($('#sheet').open) $('#sheet').close(); }

  function postById(id) { return corpus().find(item => item.id === id); }

  function openScoreInfo(id) {
    const record = postById(id);
    const result = scoreRecord(record);
    openSheet('Why this is recommended', `<div class="sheet-grid">${Object.entries(result.components).map(([name, component]) => `<div class="profile-row"><b>${esc(name)}</b><span>${component.value === null ? 'Missing' : component.value} · weight ${Math.round(component.weight * 100)}%</span><p>${esc(component.reason)}</p><small>${esc(component.label)}</small></div>`).join('')}<div class="success">Final score ${result.score} · confidence ${Math.round(result.confidence * 100)}% · ${esc(result.band)}</div></div>`);
  }

  function openMeasure(id) {
    const record = postById(id);
    openSheet('Add manual engagement', `<div class="sheet-grid"><div class="source"><b>${esc(record.titleClean)}</b><br>@${esc(record.source.handle)}</div><label class="field-label">Reactions<input id="metricReactions" class="num" type="number" min="0" inputmode="numeric" placeholder="0"></label><label class="field-label">Comments<input id="metricComments" class="num" type="number" min="0" inputmode="numeric" placeholder="0"></label><label class="field-label">Reposts<input id="metricReposts" class="num" type="number" min="0" inputmode="numeric" placeholder="0"></label><div class="sheet-actions"><a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(safeHref(record.source.url, true))}">Open on LinkedIn</a><button class="primary" data-action="save-sheet-metrics" data-post="${esc(id)}">Save reading</button></div></div>`);
  }

  function saveMetricFromValues(postId, values) {
    const reactions = Number(values.reactions);
    const comments = Number(values.comments);
    const reposts = Number(values.reposts);
    if (![reactions, comments, reposts].every(value => Number.isFinite(value) && value >= 0)) {
      showToast('Enter non-negative numbers.'); return false;
    }
    const snapshot = { id: `metric:${crypto.randomUUID()}`, postId, reactions, comments, reposts, capturedAt: nowIso(), capturedAtEstimated: false, source: 'manual' };
    return commit(next => { next.engagementSnapshots.push(snapshot); }, 'Engagement reading saved.').ok;
  }

  function ensureIdea(record, angle) {
    const existing = state.ideas.find(item => item.sourcePostId === record.id && item.angle === angle);
    if (existing) return existing;
    const idea = CORE.generateIdea(record, angle, relatedRecords(record, corpus()));
    idea.createdAt = nowIso();
    const done = commit(next => {
      next.ideas.push(idea);
      const currentTriage = next.triage[record.id] || { status: 'New', note: '', myReaction: '', myComment: '', updatedAt: null };
      next.triage[record.id] = { ...currentTriage, status: currentTriage.status === 'New' ? 'Shortlist' : currentTriage.status, updatedAt: nowIso() };
    }, 'Idea shortlisted.');
    return done.ok ? idea : null;
  }

  function topicOfIdea(idea) {
    const record = idea.sourcePostId ? postById(idea.sourcePostId) : null;
    return record ? record.source.topic : (idea.topic || 'Other tech');
  }

  function topicOfDraft(draft) {
    const record = draft.sourcePostId ? postById(draft.sourcePostId) : null;
    if (record) return record.source.topic;
    const idea = state.ideas.find(item => item.id === draft.ideaId);
    return idea ? topicOfIdea(idea) : 'Other tech';
  }

  function openIdeaStudio(postId, angle) {
    const record = postById(postId);
    const idea = ensureIdea(record, angle || suggestedAngle(record.source.topic));
    if (idea) openStudioForIdea(idea);
  }

  function openStudioForIdea(idea) {
    const record = idea.sourcePostId ? postById(idea.sourcePostId) : null;
    const topic = topicOfIdea(idea);
    const relevantEvidence = evidenceForTopic(topic);
    const sourceLine = record
      ? `<b>Source theme:</b> ${esc(record.titleClean)}<br><span>@${esc(record.source.handle)}</span>`
      : `<b>Radar topic:</b> ${esc(idea.headline)}<br><span>${esc(idea.radarPillar || topic)} · a prompt, not a record of your experience</span>`;
    openSheet('Develop original insight', `<div class="sheet-grid"><div class="source">${sourceLine}</div><label class="field-label">Angle<select id="studioAngle" class="field">${CORE.IDEA_ANGLES.map(item => `<option ${item === idea.angle ? 'selected' : ''}>${esc(item)}</option>`).join('')}</select></label><label class="field-label">Central argument<textarea id="studioCentral" class="field textarea">${esc(idea.centralArgument)}</textarea></label><label class="field-label">Confirmed evidence<select id="studioEvidence" class="field"><option value="">No evidence selected</option>${relevantEvidence.map(item => `<option value="${esc(item.id)}">${esc(item.description.slice(0, 90))}</option>`).join('')}</select></label><div class="warning">If evidence is missing, the draft keeps an explicit placeholder and cannot be marked used.</div><div class="sheet-actions"><button class="primary" data-action="generate-draft" data-idea="${esc(idea.id)}">Generate review draft</button></div></div>`);
  }

  function createOrUpdateDraft(ideaId, angle, centralArgument, evidenceId) {
    const idea = state.ideas.find(item => item.id === ideaId);
    const record = idea.sourcePostId ? postById(idea.sourcePostId) : null;
    const topic = topicOfIdea(idea);
    const updatedIdea = { ...idea, angle, centralArgument, topic };
    const selectedEvidence = evidenceId ? state.evidence.filter(item => item.id === evidenceId) : [];
    const result = CORE.generateDraft(updatedIdea, selectedEvidence);
    const done = commit(next => {
      let draft = next.drafts.find(item => item.status !== 'Used' && (item.ideaId ? item.ideaId === idea.id : (record && item.sourcePostId === record.id)));
      if (!draft) {
        draft = { id: `draft:${crypto.randomUUID()}`, ideaId: idea.id, sourcePostId: idea.sourcePostId, createdAt: nowIso(), revisions: [] };
        if (idea.sourceKind === 'radar-topic') draft.sourceKind = 'radar-topic';
        next.drafts.push(draft);
      }
      Object.assign(draft, { angle, centralArgument, evidenceIds: selectedEvidence.map(item => item.id), text: result.text, status: 'Drafted', updatedAt: nowIso() });
      draft.revisions.push({ id: `${draft.id}:r${draft.revisions.length + 1}`, text: result.text, createdAt: nowIso(), origin: 'local-template', provider: 'local-template' });
      next.feedback.push({ id: `feedback:${crypto.randomUUID()}`, action: 'generate', topic, targetId: draft.id, at: nowIso() });
    }, 'Draft generated for review.');
    if (!done.ok) return;
    closeSheet();
    ui.createTab = 'drafts';
    setRoute('create');
  }

  function editDraft(draftId) {
    const draft = state.drafts.find(item => item.id === draftId);
    const evidence = state.evidence.filter(item => (draft.evidenceIds || []).includes(item.id));
    const lint = CORE.groundingLint(draft.text || '', evidence);
    openSheet('Review draft', `<div class="sheet-grid"><label class="field-label">Draft<textarea id="draftText" class="field textarea" style="min-height:320px">${esc(draft.text)}</textarea></label><div class="checklist">${lint.pass ? '<div class="check pass">Grounding checks pass for recorded evidence.</div>' : lint.violations.map(item => `<div class="check error">${esc(item.message)}</div>`).join('')}</div><div class="sheet-actions"><button class="primary" data-action="save-draft" data-draft="${esc(draft.id)}">Save version</button><button data-action="copy-draft" data-draft="${esc(draft.id)}">Copy</button><button data-action="mark-used" data-draft="${esc(draft.id)}" ${lint.pass ? '' : 'disabled'}>Mark used manually</button></div></div>`);
  }

  function addEvidenceSheet(existingId = '') {
    const item = state.evidence.find(entry => entry.id === existingId) || { kind: 'experience', description: '', context: '', contribution: '', technicalDetails: '', verifiedMetrics: [], sourceReference: '', topics: [], confidence: 'medium', verificationStatus: 'unverified', userConfirmed: false };
    openSheet(existingId ? 'Edit evidence' : 'Add personal evidence', `<div class="sheet-grid"><label class="field-label">Type<select id="evKind" class="field">${['experience','measurement','artifact','opinion','talk','publication','architecture decision','lesson learned'].map(value => `<option ${item.kind === value ? 'selected' : ''}>${esc(value)}</option>`).join('')}</select></label><label class="field-label">Description<textarea id="evDescription" class="field textarea">${esc(item.description)}</textarea></label><label class="field-label">Context<textarea id="evContext" class="field textarea">${esc(item.context || '')}</textarea></label><label class="field-label">My contribution<textarea id="evContribution" class="field textarea">${esc(item.contribution || '')}</textarea></label><label class="field-label">Technical details<textarea id="evTechnical" class="field textarea">${esc(item.technicalDetails || '')}</textarea></label><label class="field-label">Verified metrics (comma-separated)<input id="evMetrics" class="field" value="${esc((item.verifiedMetrics || []).join(', '))}"></label><label class="field-label">Supporting source<input id="evSource" class="field" value="${esc(item.sourceReference || '')}"></label><label class="field-label">Topics<select id="evTopics" class="field" multiple size="5">${Object.keys(CORE.DEFAULT_TOPIC_WEIGHTS).map(topic => `<option value="${esc(topic)}" ${(item.topics || []).includes(topic) ? 'selected' : ''}>${esc(topic)}</option>`).join('')}</select></label><label class="field-label">Confidence<select id="evConfidence" class="field">${['low','medium','high'].map(value => `<option ${item.confidence === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label><label class="row"><input id="evConfirmed" type="checkbox" ${item.userConfirmed ? 'checked' : ''}> I confirm this describes my actual experience or evidence.</label><label class="row"><input id="evVerified" type="checkbox" ${item.verificationStatus === 'verified' ? 'checked' : ''}> Supporting reference or metric has been verified.</label><button class="primary" data-action="save-evidence" data-id="${esc(existingId)}">Save evidence</button></div>`);
  }

  function profileSheet() {
    const p = state.profile;
    const field = (id, label, values) => `<label class="field-label">${label}<textarea id="${id}" class="field textarea">${esc(Array.isArray(values) ? values.join(', ') : values)}</textarea></label>`;
    openSheet('Edit professional profile', `<div class="sheet-grid">${field('pfPosition','Positioning',p.professionalPositioning)}${field('pfExpertise','Technical expertise',p.technicalExpertise)}${field('pfInterests','Areas of interest',p.interests)}${field('pfStyle','Writing style',p.writingStyle)}${field('pfPillars','Content pillars',p.contentPillars)}${field('pfObjectives','Career and networking objectives',p.objectives)}<button class="primary" data-action="save-profile">Save profile</button></div>`);
  }

  function dataMenu() {
    ui.knowledgeTab = 'data';
    setRoute('knowledge');
  }

  function exportState(download = true, fileName = 'linkedin-intelligence-hub-backup.json') {
    // The backup carries the Radar workflow statuses next to the state so a restore brings both back together.
    const payload = JSON.stringify(HUB.buildBackup(state, radar, new Date()), null, 2);
    if (download) {
      const blob = new Blob([payload], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      const objectUrl = link.href;
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      commit(next => { next.meta.lastExportAt = nowIso(); next.meta.editsSinceExport = 0; }, 'Backup exported.', { countEdit: false });
    }
    return payload;
  }

  const preImportBackupName = () => `linkedin-intelligence-hub-pre-import-backup-${nowIso().replace(/[:.]/g, '-')}.json`;
  const ORPHAN_LABELS = Object.freeze({ triage: 'triage note(s)', engagementSnapshots: 'metric reading(s)', comments: 'captured discussion(s)', ideas: 'idea(s)', drafts: 'draft(s)', ideaReferencesPruned: 'idea link(s) that will be pruned' });
  const orphanList = orphans => `<ul class="orphan-list">${Object.entries(ORPHAN_LABELS).filter(([key]) => orphans.counts[key] > 0).map(([key, label]) => `<li>${orphans.counts[key]} ${label}</li>`).join('')}</ul>`;
  const KEPT_NOTE = '<div class="success">Kept: your personal evidence, profile, opportunities, feedback and anything that is not tied to the removed posts.</div>';
  const destructiveConfirm = (total, buttonAction, buttonLabel) => `<label class="row"><input id="confirmDestructive" type="checkbox"> I understand these ${total} item(s) will be permanently removed from this browser.</label><div class="sheet-actions"><button class="danger" data-action="${buttonAction}" disabled>${esc(buttonLabel)}</button><button data-action="close-sheet">Cancel</button></div>`;

  function importRejected(title, errors, quarantined) {
    openSheet(title, `<div class="sheet-grid"><div class="check error">Nothing was changed.</div>${errors.map(message => `<div class="check error">${esc(message)}</div>`).join('')}${quarantined ? '<div class="warning">A short error record (no file content) was kept in this browser only. Review or discard it under Knowledge &gt; Data/Backup.</div>' : ''}<div class="sheet-actions"><button data-action="close-sheet">Close</button></div></div>`);
  }

  function handleImportText(text) {
    let parsed;
    try { parsed = JSON.parse(text); } catch {
      importRejected('Import rejected', ['The file is not valid JSON.'], rejectEntry(text, { reason: 'Invalid JSON', code: 'INVALID_JSON', payloadKind: 'text' }));
      return;
    }
    if (Array.isArray(parsed)) { previewLibraryImport(parsed); return; }
    if (parsed && typeof parsed === 'object' && parsed.version === 2 && parsed.state !== undefined) { previewBackupImport(parsed); return; }
    const reason = 'Unrecognised file: expected a posts.json array or a backup file.';
    importRejected('Import rejected', [reason], rejectEntry(parsed, { reason, code: 'UNRECOGNISED', payloadKind: typeof parsed }));
  }

  function orphanBlockedSheet(result, raw, origin) {
    pendingImport = { kind: 'library-orphans', raw, origin };
    openSheet('Replacement blocked', `<div class="sheet-grid"><div class="check error">Nothing was changed. Your current library is kept.</div><div class="warning">${esc(result.errors[0])}</div>${orphanList(result.orphans)}<div class="sheet-actions"><button class="danger" data-action="review-orphan-replace">Review removal option</button><button data-action="close-sheet">Keep current library</button></div></div>`);
  }

  function destructiveReplaceSheet() {
    if (!pendingImport || pendingImport.kind !== 'library-orphans') return;
    const preview = HUB.importPrivateLibrary(state, pendingImport.raw, { now: new Date(), removeOrphans: true });
    if (!preview.ok) { importRejected('Library import rejected', preview.errors, false); return; }
    openSheet('Replace library and remove dependent items', `<div class="sheet-grid"><div class="warning"><b>${preview.removed.total} dependent local item(s) will be permanently removed</b> because they reference imported posts that are not in the new file:</div>${orphanList(preview.removed)}${KEPT_NOTE}<div class="profile-row"><b>Result</b>${preview.imported} imported posts${preview.skippedExisting ? `, ${preview.skippedExisting} skipped (already Radar sources)` : ''}. A pre-import backup downloads first.</div>${destructiveConfirm(preview.removed.total, 'confirm-destructive-library-import', 'Back up, replace and remove')}</div>`);
  }

  function previewLibraryImport(raw, options = {}) {
    const origin = options.origin;
    const result = HUB.importPrivateLibrary(state, raw, { now: new Date() });
    if (!result.ok) {
      if (result.code === 'ORPHANED_REFERENCES') { orphanBlockedSheet(result, raw, origin); return; }
      // A rejected vault never writes a quarantine record: nothing derived from the decrypted library is kept.
      importRejected(origin === 'vault' ? 'Vault library rejected' : 'Library import rejected', result.errors, origin === 'vault' ? false : quarantinePayload(result.quarantine));
      return;
    }
    pendingImport = { kind: 'library', raw, origin };
    const replaced = HUB.libraryRecords(state).length;
    const skipped = result.skippedExisting;
    openSheet(origin === 'vault' ? 'Unlocked encrypted library' : 'Import private library', `<div class="sheet-grid">${origin === 'vault' ? '<div class="success"><b>Decrypted locally in this browser.</b> The key file was not stored and nothing was sent anywhere.</div>' : ''}<div class="success"><b>${result.total} valid posts</b> passed validation (no duplicate activity IDs, no malformed rows). ${result.imported} will be imported as private records${skipped ? `; ${skipped} already ${skipped === 1 ? 'exists' : 'exist'} as a Radar source and will be skipped` : ''}.</div><div class="profile-row"><b>Storage</b>Browser localStorage in this browser only (Phase 1). Not uploaded and not in GitHub.</div>${replaced ? `<div class="warning">This replaces your previous import of ${replaced} posts. Drafts, evidence and notes are kept.</div>` : ''}<div class="warning">A pre-import backup file downloads first.</div><div class="sheet-actions"><button class="primary" data-action="confirm-library-import">Back up and import ${result.imported} posts</button><button data-action="close-sheet">Cancel</button></div></div>`);
  }

  function confirmLibraryImport(options = {}) {
    if (!pendingImport || !['library', 'library-orphans'].includes(pendingImport.kind)) return;
    const removeOrphans = options.removeOrphans === true;
    if (removeOrphans) {
      const box = $('#confirmDestructive');
      if (!box || !box.checked) { showToast('Tick the confirmation box to remove the dependent items.'); return; }
    }
    const raw = pendingImport.raw;
    const origin = pendingImport.origin;
    exportState(true, preImportBackupName());
    const result = HUB.importPrivateLibrary(state, raw, { now: new Date(), removeOrphans });
    pendingImport = null;
    if (!result.ok) {
      if (result.code === 'ORPHANED_REFERENCES') { orphanBlockedSheet(result, raw, origin); return; }
      importRejected('Library import rejected', result.errors, origin === 'vault' ? false : quarantinePayload(result.quarantine));
      return;
    }
    const removedNote = removeOrphans && result.removed.total ? `; removed ${result.removed.total} dependent item(s)` : '';
    const done = commit(replaceWith(result.state), `Imported ${result.imported} posts locally${origin === 'vault' ? ' from the encrypted vault' : ''}${result.skippedExisting ? `; ${result.skippedExisting} skipped (already Radar sources)` : ''}${removedNote}.`);
    closeSheet();
    if (!done.ok) return;
    ui.knowledgeTab = 'library';
    setRoute('knowledge');
  }

  // Vault unlock: the key text lives only in this call chain. It is parsed, used once to import a non-extractable
  // CryptoKey, and never written to storage, the DOM, a toast, a download or a log.
  async function unlockFromKeyText(keyText) {
    unlocking = true;
    let result;
    try { result = await VAULT.unlockVault(ENCRYPTED_VAULT, keyText); } catch { result = { ok: false, errors: ['The library could not be unlocked.'] }; } finally { unlocking = false; }
    keyText = null;
    if (!result.ok) { importRejected('Vault not unlocked', result.errors, false); return; }
    previewLibraryImport(result.records, { origin: 'vault' });
  }

  function handleVaultKeyFile(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file || unlocking) return;
    if (file.size > VAULT.MAX_KEY_FILE_BYTES) { importRejected('Vault not unlocked', ['That file is too large to be a key file.'], false); return; }
    let reader = new FileReader();
    reader.onerror = () => { reader = null; importRejected('Vault not unlocked', ['The key file could not be read.'], false); };
    reader.onload = () => { const text = String(reader.result); reader = null; unlockFromKeyText(text); };
    reader.readAsText(file);
  }

  function openRemoveLibrarySheet() {
    const count = HUB.libraryRecords(state).length;
    if (!count) return;
    const plan = HUB.planLibraryRemoval(state);
    const action = plan.total
      ? `<div class="warning"><b>${plan.total} dependent local item(s) reference these imported posts</b> and are removed together with them:</div>${orphanList(plan)}${KEPT_NOTE}${destructiveConfirm(plan.total, 'confirm-remove-library', 'Back up, remove library and dependent items')}`
      : `<div class="warning">Nothing else depends on these posts. Radar sources are not affected.</div><div class="sheet-actions"><button class="danger" data-action="confirm-remove-library">Back up and remove ${count} imported posts</button><button data-action="close-sheet">Cancel</button></div>`;
    openSheet('Remove imported library', `<div class="sheet-grid"><div class="success">Removes ${count} imported posts from this browser's localStorage. A pre-removal backup downloads first.</div>${action}</div>`);
  }

  function confirmRemoveLibrary() {
    const plan = HUB.planLibraryRemoval(state);
    if (plan.total > 0) {
      const box = $('#confirmDestructive');
      if (!box || !box.checked) { showToast('Tick the confirmation box to remove the dependent items.'); return; }
    }
    exportState(true, preImportBackupName());
    const result = HUB.removeImportedLibrary(state, { removeDependents: plan.total > 0 });
    if (!result.ok) { showToast(`Removal blocked: ${result.errors[0]}`); return; }
    const done = commit(replaceWith(result.state), 'Imported library removed from this browser.');
    closeSheet();
    if (done.ok) renderKnowledgeContent();
  }

  function previewBackupImport(parsed) {
    const result = HUB.readBackup(parsed, state, RADAR_IDS, new Date(), radar);
    if (!result.ok) {
      const hint = result.errors.some(message => /unknown post/i.test(message)) ? ['If this backup came from the Phase 1 app, import your posts.json first, then import the backup.'] : [];
      importRejected('Backup rejected', [...result.errors.slice(0, 4), ...hint], rejectEntry(parsed, { reason: result.errors[0], code: 'BACKUP_INVALID', payloadKind: 'object', errors: result.errors }));
      return;
    }
    const candidate = result.candidate;
    pendingImport = { kind: 'backup', candidate, radar: result.radar };
    const summary = `${candidate.drafts.length} drafts, ${candidate.evidence.length} evidence records, ${candidate.ideas.length} ideas and ${candidate.engagementSnapshots.length} metric readings`;
    const changes = result.reconciled.length;
    const radarNote = `${result.hadRadarStatus ? 'Radar statuses are restored from the backup.' : 'This backup has no Radar statuses; your current Radar statuses are kept.'}${changes ? ` ${changes} Radar status${changes === 1 ? '' : 'es'} reconciled with the Intelligence queue so the two cannot disagree.` : ''}`;
    openSheet('Restore backup', `<div class="sheet-grid"><div class="success">Backup is valid: ${esc(summary)}, ${candidate.customPosts.length} sources.</div><div class="profile-row"><b>Radar</b>${esc(radarNote)}</div><div class="warning">This replaces your current local state. A pre-import backup downloads first.</div><div class="sheet-actions"><button class="primary" data-action="confirm-backup-import">Back up and restore</button><button data-action="close-sheet">Cancel</button></div></div>`);
  }

  function confirmBackupImport() {
    if (!pendingImport || pendingImport.kind !== 'backup') return;
    const pending = pendingImport;
    pendingImport = null;
    exportState(true, preImportBackupName());
    const done = commit(replaceWith(pending.candidate), 'Backup restored.');
    if (done.ok) { radar = pending.radar; saveRadar(); }
    closeSheet();
    renderRoute();
  }

  function addCommentSheet() {
    if (!corpus().length) { openSheet('Capture a discussion excerpt', '<div class="empty">Add a source first: send a Radar post to Intelligence or import your library.</div>'); return; }
    const options = corpus().slice(0, 100).map(record => `<option value="${esc(record.id)}">${esc(record.titleClean.slice(0, 90))}</option>`).join('');
    openSheet('Capture a discussion excerpt', `<div class="sheet-grid"><label class="field-label">Related post<select id="commentPost" class="field">${options}</select></label><label class="field-label">Comment or discussion excerpt<textarea id="commentText" class="field textarea" placeholder="Paste only the discussion you chose to study."></textarea></label><button class="primary" data-action="save-comment">Analyze locally</button></div>`);
  }

  function inferCommentTag(text) {
    if (/\?/.test(text)) return 'Question';
    if (/\b(?:but|however|doesn.?t|disagree|risk)\b/i.test(text)) return 'Objection';
    if (/\d|%/.test(text)) return 'Data point';
    if (/\b(?:example|built|used|implemented)\b/i.test(text)) return 'Example';
    return 'Other';
  }

  function addOpportunitySheet() {
    openSheet('Add professional opportunity', `<div class="sheet-grid"><label class="field-label">Type<select id="opType" class="field">${['Community','Conference speaking','Technical collaboration','Industry expert','Mentor','Startup founder','Potential customer','Business opportunity'].map(value => `<option>${value}</option>`).join('')}</select></label><label class="field-label">Title<input id="opTitle" class="field"></label><label class="field-label">Why relevant<textarea id="opWhy" class="field textarea"></textarea></label><label class="field-label">Natural next step<textarea id="opNext" class="field textarea"></textarea></label><label class="field-label">Source URL<input id="opUrl" class="field" type="url"></label><button class="primary" data-action="save-opportunity">Save opportunity</button></div>`);
  }

  function addSourceSheet() {
    const topics = Object.keys(CORE.DEFAULT_TOPIC_WEIGHTS);
    openSheet('Add saved source', `<div class="sheet-grid"><label class="field-label">LinkedIn post URL<input id="srcUrl" class="field" type="url" placeholder="https://www.linkedin.com/posts/..."></label><label class="field-label">Title or central theme<input id="srcTitle" class="field"></label><label class="field-label">Author handle<input id="srcHandle" class="field"></label><label class="field-label">Topic<select id="srcTopic" class="field">${topics.map(value => `<option>${esc(value)}</option>`).join('')}</select></label><button class="primary" data-action="save-source">Save source</button></div>`);
  }

  document.addEventListener('click', async event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'goto') { if (button.dataset.tab) ui.discoverTab = button.dataset.tab; setRoute(button.dataset.route); }
    if (action === 'tab') {
      ui[`${button.dataset.group}Tab`] = button.dataset.tab;
      renderRoute();
    }
    if (action === 'score-info') openScoreInfo(button.dataset.post);
    if (action === 'measure') openMeasure(button.dataset.post);
    if (action === 'develop') openIdeaStudio(button.dataset.post, button.dataset.angle);
    if (action === 'briefing') {
      if (button.dataset.type === 'measure' && button.dataset.id) openMeasure(button.dataset.id);
      else if (button.dataset.type === 'contribute' && button.dataset.id) openIdeaStudio(button.dataset.id);
      else if (button.dataset.type === 'evidence') { ui.knowledgeTab = 'evidence'; setRoute('knowledge'); }
      else setRoute(button.dataset.type === 'trend' || button.dataset.type === 'dedupe' ? 'discover' : 'knowledge');
    }
    if (action === 'related') {
      const record = postById(button.dataset.post);
      const related = relatedRecords(record, corpus());
      openSheet('Related saved posts', related.length ? related.map(item => `<article class="card"><div class="meta"><span class="tag">${esc(item.source.topic)}</span></div><h3>${esc(item.titleClean)}</h3><a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(safeHref(item.source.url, true))}">Open source</a></article>`).join('') : '<div class="empty">No strong title-based relationship was found. Semantic search arrives in Phase 2.</div>');
    }
    if (action === 'post-detail') {
      const record = postById(button.dataset.post);
      const item = rankedCorpus().find(row => row.record.id === record.id);
      const postState = triage(record.id);
      const sourceDrafts = state.drafts.filter(draft => draft.sourcePostId === record.id);
      const derivedStatus = sourceDrafts.some(draft => draft.status === 'Used') ? 'Used' : sourceDrafts.length ? 'Drafted' : postState.status;
      const editableStatus = ['New', 'Shortlist', 'Skip'].includes(postState.status) ? postState.status : 'Shortlist';
      openSheet('Saved source details', `<div class="sheet-grid"><div class="source"><b>${esc(record.titleClean)}</b><br>@${esc(record.source.handle)} · ${esc(record.source.topic)}</div><div class="success"><b>Workflow status:</b> ${esc(derivedStatus)}. Drafted and Used are derived from actual drafts.</div><label class="field-label">Triage status<select id="detailStatus" class="field">${['New', 'Shortlist', 'Skip'].map(value => `<option ${value === editableStatus ? 'selected' : ''}>${value}</option>`).join('')}</select></label><label class="field-label">Personal note<textarea id="detailNote" class="field textarea">${esc(postState.note)}</textarea></label><label class="field-label">My reaction<textarea id="detailReaction" class="field textarea">${esc(postState.myReaction)}</textarea></label><label class="field-label">My comment<textarea id="detailComment" class="field textarea">${esc(postState.myComment)}</textarea></label><div class="why">Score ${item.rank.score} · confidence ${Math.round(item.rank.confidence * 100)}%</div><button class="primary" data-action="save-post-detail" data-post="${esc(record.id)}">Save details</button></div>`);
    }
    if (action === 'save-post-detail') {
      const entry = { status: $('#detailStatus').value, note: $('#detailNote').value, myReaction: $('#detailReaction').value, myComment: $('#detailComment').value, updatedAt: nowIso() };
      if (commit(next => { next.triage[button.dataset.post] = entry; }, 'Source details saved.').ok) { closeSheet(); renderRoute(); }
    }
    if (action === 'save-metrics') {
      const card = button.closest('.quick-entry');
      const values = {};
      card.querySelectorAll('[data-metric]').forEach(input => { values[input.dataset.metric] = input.value; });
      if (saveMetricFromValues(button.dataset.post, values)) renderEngageContent();
    }
    if (action === 'save-sheet-metrics') {
      if (saveMetricFromValues(button.dataset.post, { reactions: $('#metricReactions').value, comments: $('#metricComments').value, reposts: $('#metricReposts').value })) { closeSheet(); renderRoute(); }
    }
    if (action === 'comment-ideas') {
      const record = postById(button.dataset.post);
      const options = commentOptions(record);
      openSheet('Three possible comments', `<div class="source"><b>${esc(record.titleClean)}</b><br>${esc(missingPerspective(record))}</div><div class="comment-drafts">${options.map(option => `<div class="comment-option"><b>${esc(option.type)}</b><br>${esc(option.text)}<div class="actions"><button data-action="copy-text" data-text="${esc(option.text)}">Copy</button></div></div>`).join('')}</div><div class="warning">These are hypotheses for review. Add your own knowledge or evidence before using one.</div>`);
    }
    if (action === 'copy-text') {
      try { await navigator.clipboard.writeText(button.dataset.text); showToast('Copied for review.'); } catch { showToast('Clipboard unavailable. Select and copy manually.'); }
    }
    if (action === 'add-comment') addCommentSheet();
    if (action === 'save-comment') {
      const record = postById($('#commentPost').value);
      const text = $('#commentText').value.trim();
      if (!text) { showToast('Paste a discussion excerpt first.'); return; }
      const entry = { id: `comment:${crypto.randomUUID()}`, postId: record.id, text, tag: inferCommentTag(text), label: LABELS.OBSERVED, suggestions: commentOptions(record), createdAt: nowIso() };
      if (commit(next => { next.comments.push(entry); }, 'Discussion captured.').ok) { closeSheet(); renderEngageContent(); }
    }
    if (action === 'comment-to-evidence') {
      const comment = state.comments.find(item => item.id === button.dataset.id);
      const record = postById(comment.postId);
      const entry = { id: `evidence:${crypto.randomUUID()}`, kind: 'opinion', description: comment.text, context: 'Captured from a saved LinkedIn discussion.', contribution: '', technicalDetails: '', verifiedMetrics: [], sourceReference: record.source.url, topics: [record.source.topic], confidence: 'low', verificationStatus: 'unverified', userConfirmed: false, createdAt: nowIso() };
      if (commit(next => { next.evidence.push(entry); }, 'Comment saved as unverified evidence.').ok) { ui.knowledgeTab = 'evidence'; setRoute('knowledge'); }
    }
    if (action === 'delete-comment') { if (commit(next => { next.comments = next.comments.filter(item => item.id !== button.dataset.id); }, 'Comment removed.').ok) renderEngageContent(); }
    if (action === 'open-studio') {
      const idea = state.ideas.find(item => item.id === button.dataset.idea);
      openStudioForIdea(idea);
    }
    if (action === 'generate-draft') createOrUpdateDraft(button.dataset.idea, $('#studioAngle').value, $('#studioCentral').value, $('#studioEvidence').value);
    if (action === 'edit-draft') editDraft(button.dataset.draft);
    if (action === 'save-draft') {
      const text = $('#draftText').value;
      const ok = commit(next => {
        const draft = next.drafts.find(item => item.id === button.dataset.draft);
        if (!draft) return false;
        draft.text = text;
        draft.updatedAt = nowIso();
        draft.revisions.push({ id: `${draft.id}:r${draft.revisions.length + 1}`, text, createdAt: nowIso(), origin: 'human-edit' });
        next.feedback.push({ id: `feedback:${crypto.randomUUID()}`, action: 'edit', topic: topicOfDraft(draft), targetId: draft.id, at: nowIso() });
      }, 'New draft version saved.').ok;
      if (ok) { closeSheet(); renderCreateContent(); }
    }
    if (action === 'copy-draft') {
      const visibleText = $('#draftText') ? $('#draftText').value : state.drafts.find(item => item.id === button.dataset.draft).text;
      try { await navigator.clipboard.writeText(visibleText); showToast('Visible draft copied for manual review.'); } catch { showToast('Clipboard unavailable.'); }
    }
    if (action === 'mark-used') {
      const current = state.drafts.find(item => item.id === button.dataset.draft);
      const visibleText = $('#draftText') ? $('#draftText').value : current.text;
      const lint = CORE.groundingLint(visibleText, state.evidence.filter(item => (current.evidenceIds || []).includes(item.id)));
      if (!lint.pass) { showToast('Resolve evidence issues before marking used.'); return; }
      const ok = commit(next => {
        const draft = next.drafts.find(item => item.id === button.dataset.draft);
        if (visibleText !== draft.text) {
          draft.text = visibleText;
          draft.revisions.push({ id: `${draft.id}:r${draft.revisions.length + 1}`, text: visibleText, createdAt: nowIso(), origin: 'human-edit-before-use' });
        }
        draft.status = 'Used'; draft.updatedAt = nowIso();
        next.feedback.push({ id: `feedback:${crypto.randomUUID()}`, action: 'approve', topic: topicOfDraft(draft), targetId: draft.id, at: nowIso() });
      }, 'Marked used after manual confirmation.').ok;
      if (ok) { closeSheet(); renderCreateContent(); }
    }
    if (action === 'versions') {
      const draft = state.drafts.find(item => item.id === button.dataset.draft);
      openSheet('Draft version history', draft.revisions.slice().reverse().map(revision => `<div class="revision"><b>${esc(revision.origin)}</b> · ${esc(revision.createdAt)}<div class="draft-preview">${esc(revision.text)}</div></div>`).join(''));
    }
    if (action === 'add-evidence') addEvidenceSheet();
    if (action === 'edit-evidence') addEvidenceSheet(button.dataset.id);
    if (action === 'save-evidence') {
      const existingId = button.dataset.id;
      const existing = state.evidence.find(item => item.id === existingId);
      const description = $('#evDescription').value.trim();
      if (!description) { showToast('Evidence needs a description.'); return; }
      const candidate = {
        id: existing?.id || `evidence:${crypto.randomUUID()}`,
        createdAt: existing?.createdAt || nowIso(),
        kind: $('#evKind').value,
        description,
        context: $('#evContext').value.trim(),
        contribution: $('#evContribution').value.trim(),
        technicalDetails: $('#evTechnical').value.trim(),
        verifiedMetrics: $('#evMetrics').value.split(',').map(x => x.trim()).filter(Boolean),
        sourceReference: $('#evSource').value.trim(),
        topics: [...$('#evTopics').selectedOptions].map(option => option.value),
        confidence: $('#evConfidence').value,
        userConfirmed: $('#evConfirmed').checked,
        verificationStatus: $('#evVerified').checked ? 'verified' : 'unverified',
        updatedAt: nowIso()
      };
      const ok = commit(next => {
        const target = next.evidence.find(item => item.id === existingId);
        if (target) Object.assign(target, candidate); else next.evidence.push(candidate);
      }, 'Evidence saved.').ok;
      if (ok) { closeSheet(); renderKnowledgeContent(); }
    }
    if (action === 'delete-evidence') { if (confirm('Delete this evidence item?')) { if (commit(next => { next.evidence = next.evidence.filter(item => item.id !== button.dataset.id); }, 'Evidence deleted.').ok) renderKnowledgeContent(); } }
    if (action === 'edit-profile') profileSheet();
    if (action === 'save-profile') {
      const split = id => $(id).value.split(',').map(x => x.trim()).filter(Boolean);
      const profile = { professionalPositioning: $('#pfPosition').value.trim(), technicalExpertise: split('#pfExpertise'), interests: split('#pfInterests'), writingStyle: split('#pfStyle'), contentPillars: split('#pfPillars'), objectives: split('#pfObjectives'), updatedAt: nowIso() };
      if (commit(next => { Object.assign(next.profile, profile); }, 'Profile updated explicitly.').ok) { closeSheet(); renderKnowledgeContent(); }
    }
    if (action === 'apply-profile-proposal') {
      const proposal = CORE.proposeProfileUpdate(state.profile, state.feedback);
      if (confirm(`Apply these proposed topic-weight changes?\n\n${proposal.reasons.join('\n')}`)) {
        const appliedAt = nowIso();
        const ok = commit(next => {
          next.profile = proposal.candidate;
          next.profile.updatedAt = appliedAt;
          next.feedback.forEach(event => { if (!event.profileAppliedAt && ['approve', 'reject'].includes(event.action)) event.profileAppliedAt = appliedAt; });
        }, 'Profile proposal applied.').ok;
        if (ok) renderKnowledgeContent();
      }
    }
    if (action === 'cluster') {
      const result = CORE.detectDuplicateClusters(corpus());
      const cluster = result.clusters.find(item => item.id === button.dataset.id);
      openSheet('Title-similar saved records', cluster.members.map(id => { const record = postById(id); return `<article class="card"><h3>${esc(record.titleClean)}</h3><div class="meta"><span>@${esc(record.source.handle)}</span>${labelChip(LABELS.COMPUTED)}</div><a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(safeHref(record.source.url, true))}">Open source</a></article>`; }).join(''));
    }
    if (action === 'add-opportunity') addOpportunitySheet();
    if (action === 'save-opportunity') {
      const title = $('#opTitle').value.trim(); if (!title) { showToast('Opportunity needs a title.'); return; }
      const rawUrl = $('#opUrl').value.trim();
      const url = rawUrl ? safeHref(rawUrl) : '';
      if (rawUrl && !url) { showToast('Opportunity links must use HTTPS.'); return; }
      const entry = { id: `opportunity:${crypto.randomUUID()}`, type: $('#opType').value, title, why: $('#opWhy').value.trim(), nextAction: $('#opNext').value.trim(), url, status: 'Open', label: LABELS.OBSERVED, createdAt: nowIso() };
      if (commit(next => { next.opportunities.push(entry); }, 'Opportunity saved.').ok) { closeSheet(); renderHome(); }
    }
    if (action === 'track-opportunity') {
      const item = state.opportunities.find(op => op.id === button.dataset.id);
      if (item) { if (commit(next => { const target = next.opportunities.find(op => op.id === item.id); target.status = target.status === 'Tracked' ? 'Open' : 'Tracked'; }, 'Opportunity status updated.').ok) renderHome(); }
      else showToast('Generated relationship suggestions remain hypotheses until you add one manually.');
    }
    if (action === 'add-source') addSourceSheet();
    if (action === 'save-source') {
      const rawUrl = $('#srcUrl').value.trim();
      const url = safeHref(rawUrl, true);
      if (!url || !CORE.extractActivityId(url)) { showToast('Use an HTTPS LinkedIn /posts/ URL that contains the 19-digit activity ID in its path.'); return; }
      const candidate = { date: new Date().toLocaleDateString('en-GB'), time: new Date().toTimeString().slice(0, 5), handle: $('#srcHandle').value.trim() || 'unknown', url, title: $('#srcTitle').value.trim() || 'Open LinkedIn post', topic: $('#srcTopic').value, origin: 'manual' };
      const normalized = CORE.normalizePost(candidate, state.customPosts.length);
      if (normalized.error) { showToast('The source could not be normalized.'); return; }
      if (corpus().some(record => record.id === normalized.id)) { showToast('Duplicate source activity ID. Nothing changed.'); return; }
      if (commit(next => { next.customPosts.push(candidate); }, 'Source added locally.').ok) { closeSheet(); renderDiscover(); }
    }
    if (action === 'export') exportState(true);
    if (action === 'import') $('#importFile').click();
    if (action === 'unlock-vault' && !unlocking) $('#vaultKeyFile').click();
    if (action === 'confirm-library-import') confirmLibraryImport();
    if (action === 'review-orphan-replace') destructiveReplaceSheet();
    if (action === 'confirm-destructive-library-import') confirmLibraryImport({ removeOrphans: true });
    if (action === 'confirm-backup-import') confirmBackupImport();
    if (action === 'close-sheet') { pendingImport = null; closeSheet(); }
    if (action === 'goto-data') { ui.knowledgeTab = 'data'; setRoute('knowledge'); }
    if (action === 'discard-quarantine') { localStorage.removeItem(button.dataset.key); renderKnowledgeContent(); showToast('Rejected-import record discarded.'); }
    if (action === 'remove-library') openRemoveLibrarySheet();
    if (action === 'confirm-remove-library') confirmRemoveLibrary();
    if (action === 'send-radar-post') sendRadarPostAction(button.dataset.id);
    if (action === 'send-radar-topic') sendRadarTopicAction(button.dataset.id);
    if (action === 'copy-radar-hook') {
      const item = RADAR_POSTS.find(post => post.id === button.dataset.id) || RADAR_TOPICS.find(topic => topic.id === button.dataset.id);
      try { await navigator.clipboard.writeText(item.iraHook || item.hook); showToast('Hook copied for review.'); } catch { showToast('Clipboard unavailable. Select and copy manually.'); }
    }
  });

  document.querySelectorAll('.bottom-nav button').forEach(button => button.onclick = () => setRoute(button.dataset.route));
  $('#sheetClose').onclick = closeSheet;
  $('#dataMenuBtn').onclick = dataMenu;
  $('#globalSearchBtn').onclick = () => {
    if (corpus().length) { ui.discoverTab = 'library'; setRoute('discover'); setTimeout(() => $('#librarySearch')?.focus(), 0); }
    else { setRoute('radar'); setTimeout(() => $('#radarSearch')?.focus(), 0); }
  };
  $('#importFile').onchange = event => {
    const file = event.target.files[0]; if (!file) return;
    const reader = new FileReader(); reader.onload = () => handleImportText(String(reader.result)); reader.readAsText(file); event.target.value = '';
  };
  $('#vaultKeyFile').onchange = event => handleVaultKeyFile(event.target);
  document.addEventListener('input', event => {
    if (event.target.id === 'radarSearch') { ui.radarSearch = event.target.value; renderRadarPosts(); }
    if (event.target.id === 'peopleSearch') {
      ui.peopleSearch = event.target.value;
      const list = $('#peopleList');
      if (list) list.innerHTML = savedAuthorRows(HUB.savedLibraryAuthors(HUB.libraryRecords(state)));
    }
  });
  document.addEventListener('change', event => {
    const target = event.target;
    if (target.id === 'radarProfile') { ui.radarProfile = target.value; renderRadarPosts(); }
    if (target.id === 'radarTopic') { ui.radarTopic = target.value; renderRadarPosts(); }
    if (target.id === 'radarStatus') { ui.radarStatus = target.value; renderRadarPosts(); }
    if (target.matches && target.matches('[data-radar-status]')) { if (!setRadarStatus(target.dataset.radarStatus, target.value)) renderRadar(); else if (ui.radarStatus) renderRadarPosts(); }
    if (target.id === 'confirmDestructive') {
      const gate = document.querySelector('[data-action="confirm-destructive-library-import"], [data-action="confirm-remove-library"]');
      if (gate) gate.disabled = !target.checked;
    }
  });
  window.addEventListener('hashchange', () => {
    const next = (location.hash.replace('#/', '') || 'radar').split('/')[0];
    if (ROUTES.includes(next) && next !== route) setRoute(next);
  });
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  setRoute(route);
})();

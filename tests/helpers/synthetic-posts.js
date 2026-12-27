'use strict';
// Deterministic SYNTHETIC fixtures shaped like the private posts.json export.
// Nothing here is derived from a real library: handles, titles and activity IDs are generated.
const TOPICS = ['Agents & MCP', '.NET, Azure & cloud', 'RAG & search', 'System design', 'Data & ML', 'Career & interviews', 'Learning resources', 'Startups & founders', 'Other tech'];
const WORDS = ['alpha', 'bravo', 'cobalt', 'delta', 'ember', 'fjord', 'garnet', 'harbor', 'indigo', 'juniper', 'kestrel', 'lumen'];

function activityId(i) {
  return (7400000000000000000n + BigInt(i) * 987654321012n).toString();
}

function syntheticPosts(count = 244) {
  const posts = [];
  for (let i = 0; i < count; i += 1) {
    const month = String((i % 9) + 1).padStart(2, '0');
    const day = String((i % 27) + 1).padStart(2, '0');
    const author = `synthetic-author-${i % 12}`;
    posts.push({
      date: `${day}/${month}/2026`,
      time: `${String(i % 24).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}`,
      handle: author,
      url: `https://www.linkedin.com/posts/${author}_fixture-${i}-activity-${activityId(i)}-x${String(i).padStart(3, '0')}`,
      title: `Fixture ${WORDS[i % WORDS.length]} insight ${i} on ${WORDS[(i * 5) % WORDS.length]} systems`,
      topic: TOPICS[i % TOPICS.length]
    });
  }
  if (count >= 202) {
    // Reordered title tokens => token-set duplicate cluster; identical titles => duplicate cluster.
    posts[101].title = posts[100].title.split(' ').reverse().join(' ');
    posts[201].title = posts[200].title;
  }
  if (count >= 52) {
    // Short titles must never be merged into near-duplicate clusters.
    posts[50].title = 'Hi there';
    posts[51].title = 'Hi there';
  }
  return posts;
}

// Same shape as the private export (date, time, handle, url, title, topic; no author/name field) with exactly
// `handles` distinct handles across `count` records: the first (count % handles) handles own an extra post.
function syntheticPeoplePosts(count = 244, handles = 157) {
  return syntheticPosts(count).map((post, i) => {
    const author = `synthetic-author-${i % handles}`;
    return { ...post, handle: author, url: `https://www.linkedin.com/posts/${author}_fixture-${i}-activity-${activityId(i)}-x${String(i).padStart(3, '0')}` };
  });
}

module.exports = { syntheticPosts, syntheticPeoplePosts, activityId, TOPICS };

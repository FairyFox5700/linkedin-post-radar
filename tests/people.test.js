const test = require('node:test');
const assert = require('node:assert/strict');
const hub = require('../src/hub.js');
const { syntheticPeoplePosts } = require('./helpers/synthetic-posts.js');

const NOW = new Date('2026-12-27T12:00:00Z');
const importPeople = (posts = syntheticPeoplePosts()) => {
  const result = hub.importPrivateLibrary({ ...require('../src/core.js').createEmptyState([], NOW) }, posts, { now: NOW });
  assert.equal(result.ok, true, result.errors && result.errors.join('; '));
  return hub.libraryRecords(result.state);
};

test('regression: 244 records with 157 distinct handles (real schema shape, no name field) yield exactly 157 people', () => {
  const posts = syntheticPeoplePosts();
  assert.equal(posts.length, 244);
  assert.equal(new Set(posts.map(post => post.handle)).size, 157);
  assert.deepEqual(Object.keys(posts[0]).sort(), ['date', 'handle', 'time', 'title', 'topic', 'url']);
  const people = hub.savedLibraryAuthors(importPeople(posts));
  assert.equal(people.length, 157);
  assert.equal(people.reduce((sum, person) => sum + person.postCount, 0), 244);
  assert.equal(people.filter(person => person.postCount === 2).length, 87);
  assert.equal(people.filter(person => person.postCount === 1).length, 70);
  assert.equal(new Set(people.map(person => person.handle)).size, 157);
  for (const person of people) assert.equal(person.postCount, posts.filter(post => post.handle === person.handle).length);
});

test('people carry no invented names: displayName is null and the label says LinkedIn handle', () => {
  const people = hub.savedLibraryAuthors(importPeople());
  for (const person of people) {
    assert.equal(person.displayName, null);
    assert.equal(person.label, 'LinkedIn handle');
    assert.equal('name' in person, false);
    assert.equal(person.monitored, false);
  }
});

test('people links come only from valid LinkedIn post URLs of that author', () => {
  const posts = syntheticPeoplePosts();
  const people = hub.savedLibraryAuthors(importPeople(posts));
  for (const person of people) {
    assert.ok(person.posts.length === person.postCount);
    for (const post of person.posts) {
      assert.match(post.url, /^https:\/\/(?:www\.)?linkedin\.com\/posts\/[^\s]+\d{19}/);
      assert.ok(posts.some(raw => raw.handle === person.handle && raw.url === post.url), 'link equals a source post URL');
    }
    assert.ok(person.latestUrl && person.posts.some(post => post.url === person.latestUrl));
    assert.equal('profileUrl' in person, false, 'no profile URL is invented from a handle');
  }
  // A record whose URL is not a LinkedIn post link is counted but never linked.
  const records = importPeople(posts.slice(0, 3));
  records[0] = { ...records[0], source: { ...records[0].source, url: 'http://example.com/x' } };
  const mixed = hub.savedLibraryAuthors(records);
  const first = mixed.find(person => person.handle === records[0].source.handle);
  assert.equal(first.postCount, 1);
  assert.equal(first.posts.length, 0);
  assert.equal(first.latestUrl, null);
});

test('the placeholder handle is kept as one group but is not labelled as a LinkedIn handle', () => {
  const posts = syntheticPeoplePosts(6, 3);
  posts[0] = { ...posts[0], handle: 'unknown' };
  const people = hub.savedLibraryAuthors(importPeople(posts));
  const unknown = people.find(person => person.handle === 'unknown');
  assert.equal(unknown.label, 'No handle recorded');
  assert.equal(unknown.unresolved, true);
});

test('the four public Radar authors stay the only monitored authors', () => {
  assert.equal(hub.MONITORED_AUTHOR_NAMES.length, 4);
  assert.deepEqual([...hub.MONITORED_AUTHOR_NAMES], ['Satya Nadella', 'Jensen Huang', 'Amanda K. Silver', 'Mark Russinovich']);
  const people = hub.savedLibraryAuthors(importPeople());
  assert.equal(people.some(person => person.monitored), false);
});

test('ordering is posts descending then handle ascending and deterministic', () => {
  const people = hub.savedLibraryAuthors(importPeople());
  for (let i = 1; i < people.length; i += 1) {
    const a = people[i - 1]; const b = people[i];
    assert.ok(a.postCount > b.postCount || (a.postCount === b.postCount && a.handle.localeCompare(b.handle) <= 0));
  }
});

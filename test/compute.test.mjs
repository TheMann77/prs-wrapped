import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAll, ticketStats, titleWords, reviewStats, fileStats, isBot } from '../scripts/compute.mjs';

let n = 0;
const human = (login) => ({ login, __typename: 'User' });
const pr = (over = {}) => ({
  number: ++n,
  title: 'Something',
  url: `https://example/${n}`,
  createdAt: '2026-03-02T10:00:00Z',
  mergedAt: '2026-03-02T12:00:00Z',
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  author: human('alice'),
  files: [],
  reviews: [],
  repo: 'org/repo',
  ...over,
});
const review = (login, comments, state = 'COMMENTED') => ({ author: human(login), state, comments: { totalCount: comments } });

test('ties on line count are broken by characters changed', async () => {
  const a = pr({ additions: 1 });
  const b = pr({ additions: 1 });
  const big = pr({ additions: 50, deletions: 50 });
  const zero = pr({ additions: 0, deletions: 0 });
  const chars = { [a.number]: 40, [b.number]: 3 };
  const stats = await computeAll({ 'org/repo': { prs: [a, b, big, zero], veterans: [] } }, { year: 2026, diffChars: async (_r, num) => chars[num] });
  assert.equal(stats.smallest.number, b.number);
  assert.equal(stats.smallest.tiedWith, 1);
  assert.equal(stats.biggest.number, big.number);
});

test('biggest code PRs count only source-code lines', async () => {
  const words = pr({ additions: 5000, files: [{ path: 'words.txt', additions: 5000, deletions: 0 }, { path: 'A.kt', additions: 2, deletions: 0 }] });
  const code = pr({ additions: 30, deletions: 10, files: [{ path: 'src/B.kt', additions: 20, deletions: 10 }, { path: 'app.ts', additions: 10, deletions: 0 }] });
  const docs = pr({ additions: 100, files: [{ path: 'README.md', additions: 100, deletions: 0 }] });
  const stats = await computeAll({ 'org/repo': { prs: [words, code, docs], veterans: [] } }, { year: 2026, diffChars: async () => 0 });
  assert.equal(stats.biggest.number, words.number);
  assert.deepEqual(stats.biggestCode.map((p) => [p.number, p.codeLines, p.codeFiles]), [[code.number, 40, 2], [words.number, 2, 1]]);
});

test('review stats ignore the PR author, bots and pending reviews', () => {
  const p = pr({
    author: human('alice'),
    reviews: [review('alice', 9), review('bob', 2), review('bob', 1), review('carol', 4, 'PENDING'), { author: { login: 'copilot', __typename: 'Bot' }, state: 'COMMENTED', comments: { totalCount: 7 } }],
  });
  const s = reviewStats([p, pr({ author: human('dave'), reviews: [review('bob', 0, 'APPROVED')] })]);
  assert.equal(s.total, 3);
  assert.equal(s.botComments, 7);
  assert.deepEqual(s.topReviewers[0], { login: 'bob', count: 2 });
  assert.deepEqual(s.topCommenters[0], { login: 'bob', count: 3 });
  assert.equal(s.mostDiscussed[0].number, p.number);
});

test('tickets are counted once per PR across title formats', () => {
  const s = ticketStats([pr({ title: 'PDJB-12: thing' }), pr({ title: 'pdjb 12 more (PDJB-12)' }), pr({ title: 'PDJB-7 other' })]);
  assert.equal(s.top[0].ticket, 'PDJB-12');
  assert.equal(s.top[0].count, 2);
  assert.equal(s.distinct, 2);
});

test('title words count distinct titles and drop stop words and ticket ids', () => {
  const words = titleWords([pr({ title: 'PDJB-1 Landlord landlord dashboard' }), pr({ title: 'Fix the landlord page' })]);
  assert.deepEqual(words[0], { word: 'landlord', count: 2 });
  assert.ok(!words.some((w) => ['the', 'fix', 'pdjb'].includes(w.word)));
});

test('title words merge plurals and ignore PDJB-NONE and commit prefixes', () => {
  const words = titleWords([pr({ title: 'PDJB-NONE: feat: landlords page' }), pr({ title: 'PDJB-2: landlord status' })]);
  assert.deepEqual(words[0], { word: 'landlord', count: 2 });
  assert.ok(words.some((w) => w.word === 'status'));
  assert.ok(!words.some((w) => ['none', 'feat', 'landlords'].includes(w.word)));
});

test('file stats exclude lock files', () => {
  const s = fileStats([
    pr({ files: [{ path: 'package-lock.json', additions: 900, deletions: 900 }, { path: 'src/A.kt', additions: 5, deletions: 1 }] }),
    pr({ files: [{ path: 'src/A.kt', additions: 1, deletions: 1 }] }),
  ]);
  assert.deepEqual(s.topByEdits[0], { repo: 'repo', path: 'src/A.kt', count: 2 });
  assert.equal(s.topByLines[0].lines, 8);
});

test('code-only churn ranking skips non-code files', () => {
  const s = fileStats([
    pr({ files: [{ path: 'words.txt', additions: 1000, deletions: 0 }, { path: 'config.yml', additions: 500, deletions: 0 }, { path: 'src/A.kt', additions: 5, deletions: 1 }] }),
  ]);
  assert.equal(s.topByLines[0].path, 'words.txt');
  assert.deepEqual(s.topCodeByLines.map((f) => f.path), ['src/A.kt']);
});

test('bot detection', () => {
  assert.ok(isBot({ login: 'dependabot', __typename: 'Bot' }));
  assert.ok(isBot({ login: 'renovate[bot]', __typename: 'User' }));
  assert.ok(!isBot(human('alice')));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAll, ticketStats, titleWords, reviewStats, fileStats, isBot, charChange, busiestDays } from '../scripts/compute.mjs';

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
  assert.deepEqual(stats.smallest.jointWith, []);
  assert.equal(stats.biggest.number, big.number);
});

test('smallest PR is the fewest characters changed, with joint winners', async () => {
  const oneLine = pr({ additions: 1 });
  const tweak = pr({ additions: 1, deletions: 1, createdAt: '2026-01-01T00:00:00Z' });
  const twin = pr({ additions: 1, deletions: 1, createdAt: '2026-02-01T00:00:00Z' });
  const large = pr({ additions: 10 });
  const chars = { [oneLine.number]: 20, [tweak.number]: 1, [twin.number]: 1 };
  const fetched = [];
  const stats = await computeAll({ 'org/repo': { prs: [large, twin, oneLine, tweak], veterans: [] } }, {
    year: 2026,
    diffChars: async (_r, num) => { fetched.push(num); return chars[num]; },
  });
  assert.equal(stats.smallest.number, tweak.number);
  assert.equal(stats.smallest.chars, 1);
  assert.deepEqual(stats.smallest.jointWith.map((p) => p.number), [twin.number]);
  assert.ok(!fetched.includes(large.number), 'PRs that cannot beat the best are never fetched');
});

test('charChange counts only the characters that differ', () => {
  const diff = (body) => `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n ctx\n${body}\n ctx`;
  assert.equal(charChange(diff('-  retention = 7\n+  retention = 35')), 3);
  assert.equal(charChange(diff('-Hello world\n+Hello world.')), 1);
  assert.equal(charChange(diff('+new line')), 8);
  assert.equal(charChange(diff('+')), 1);
  assert.equal(charChange(diff('-same\n\\ No newline at end of file\n+same')), 1);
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

test('flawless PRs were reviewed by a human but got no human review comments', () => {
  const bot = { author: { login: 'copilot', __typename: 'Bot' }, state: 'COMMENTED', comments: { totalCount: 3 } };
  const s = reviewStats([
    pr({ author: human('erin'), reviews: [review('bob', 0, 'APPROVED'), bot, review('erin', 2)] }),
    pr({ author: human('erin'), reviews: [review('bob', 0, 'APPROVED')] }),
    pr({ author: human('erin'), reviews: [review('bob', 1, 'APPROVED')] }),
    pr({ author: human('erin'), reviews: [] }),
    pr({ author: human('frank'), reviews: [review('bob', 0, 'APPROVED')] }),
  ]);
  assert.deepEqual(s.flawless.slice(0, 2), [{ login: 'erin', count: 2, of: 4 }, { login: 'frank', count: 1, of: 1 }]);
  assert.equal(s.flawlessTotal, 3);
});

test('busiest days use London dates for the team and for one person', () => {
  const at = (login, createdAt) => pr({ author: human(login), createdAt });
  const s = busiestDays([
    at('gina', '2026-06-01T23:30:00Z'), // 00:30 BST on 2 June
    at('gina', '2026-06-02T09:00:00Z'),
    at('hal', '2026-06-02T10:00:00Z'),
    at('hal', '2026-03-05T10:00:00Z'),
    at('hal', '2026-03-05T11:00:00Z'),
    at('ivy', '2026-03-05T12:00:00Z'),
    at('gina', '2026-07-07T09:00:00Z'),
    at('gina', '2026-07-07T10:00:00Z'),
  ]);
  assert.equal(s.team.date, '2026-03-05');
  assert.equal(s.team.count, 3);
  assert.deepEqual(s.team.authors[0], { login: 'hal', count: 2 });
  assert.equal(s.person.count, 2);
  assert.deepEqual(s.person.holders, [
    { login: 'gina', days: ['2026-06-02', '2026-07-07'] },
    { login: 'hal', days: ['2026-03-05'] },
  ]);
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

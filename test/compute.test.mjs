import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAll, detectTicketPrefix, ticketStats, titleWords, reviewStats, fileStats, isBot, charChange, busiestDays } from '../scripts/compute.mjs';

let n = 0;
const human = (login) => ({ login, isBot: false });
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
  const stats = await computeAll({ 'org/repo': { prs: [a, b, big, zero] } }, { name: 'Test', year: 2026, diffChars: async (_r, num) => chars[num], veterans: [] });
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
  const stats = await computeAll({ 'org/repo': { prs: [large, twin, oneLine, tweak] } }, {
    name: 'Test',
    year: 2026,
    diffChars: async (_r, num) => { fetched.push(num); return chars[num]; },
    veterans: [],
  });
  assert.equal(stats.smallest.number, tweak.number);
  assert.equal(stats.smallest.chars, 1);
  assert.deepEqual(stats.smallest.jointWith.map((p) => p.number), [twin.number]);
  assert.ok(!fetched.includes(large.number), 'PRs that cannot beat the best are never fetched');
});

test('charChange counts only the characters that differ', () => {
  const diff = (body, oldCount = 3) => `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,${oldCount} +1,3 @@\n ctx\n${body}\n ctx`;
  assert.equal(charChange(diff('-  retention = 7\n+  retention = 35')), 3);
  assert.equal(charChange(diff('-Hello world\n+Hello world.')), 1);
  assert.equal(charChange(diff('+new line', 2)), 8);
  assert.equal(charChange(diff('+', 2)), 1);
  assert.equal(charChange('--- a/f\n+++ b/f\n@@ -1 +1 @@\n-same\n\\ No newline at end of file\n+same\n'), 1);
});

test('charChange counts header-like hunk lines but not the next file headers', () => {
  const diff = [
    '--- a/file',
    '+++ b/file',
    '@@ -1 +1 @@',
    '--- same',
    '\\ No newline at end of file',
    '+++ same',
    '\\ No newline at end of file',
    '--- /dev/null',
    '+++ b/other',
    '@@ -0,0 +1 @@',
    '+++value',
    '',
  ].join('\n');
  assert.equal(charChange(diff), 11); // Four changed signs, plus seven added characters.
});

test('biggest code PRs count only source-code lines', async () => {
  const words = pr({ additions: 5000, files: [{ path: 'words.txt', additions: 5000, deletions: 0 }, { path: 'A.kt', additions: 2, deletions: 0 }] });
  const code = pr({ additions: 30, deletions: 10, files: [{ path: 'src/B.kt', additions: 20, deletions: 10 }, { path: 'app.ts', additions: 10, deletions: 0 }] });
  const docs = pr({ additions: 100, files: [{ path: 'README.md', additions: 100, deletions: 0 }] });
  const empty = pr({ additions: 0, changedFiles: 0, files: [] });
  const bot = pr({ author: { login: 'helper', isBot: true }, files: null });
  const stats = await computeAll({ 'org/repo': { prs: [words, code, docs, empty, bot] } }, { name: 'Test', year: 2026, diffChars: async () => 100, veterans: [] });
  assert.equal(stats.biggest.number, words.number);
  assert.deepEqual(stats.biggestCode.map((p) => [p.number, p.codeLines, p.codeFiles]), [[code.number, 40, 2], [words.number, 2, 1]]);
  assert.equal(stats.files.distinctFiles, 5);
  assert.equal(stats.files.topCodeByLines[0].path, 'src/B.kt');
});

test('withheld human file lists suppress file-based rankings across the cohort', async () => {
  const known = pr({ additions: 3, files: [{ path: 'src/A.kt', additions: 3, deletions: 0 }] });
  const withheld = pr({ additions: 20, files: null, reviews: [review('bob', 2)] });
  const stats = await computeAll({ 'org/api': { prs: [known] }, 'other/api': { prs: [withheld] } }, {
    name: 'Test', year: 2026, diffChars: async () => 3,
  });
  assert.deepEqual(stats.files, { distinctFiles: null, topByEdits: [], topByLines: [], topCodeByLines: [] });
  assert.deepEqual(stats.biggestCode, []);
  assert.equal(stats.totals.prs, 2);
  assert.equal(stats.totals.additions, 23);
  assert.equal(stats.biggest.number, withheld.number);
  assert.equal(stats.smallest.number, known.number);
  assert.equal(stats.reviews.total, 2);
});

test('review stats ignore the PR author, bots and pending reviews', () => {
  const p = pr({
    author: human('alice'),
    reviews: [review('alice', 9), review('bob', 2), review('bob', 1), review('carol', 4, 'PENDING'), { author: { login: 'copilot', isBot: true }, state: 'COMMENTED', comments: { totalCount: 7 } }],
  });
  const s = reviewStats([p, pr({ author: human('dave'), reviews: [review('bob', 0, 'APPROVED')] })]);
  assert.equal(s.total, 3);
  assert.equal(s.botComments, 7);
  assert.deepEqual(s.topReviewers[0], { login: 'bob', count: 2 });
  assert.deepEqual(s.topCommenters[0], { login: 'bob', count: 3 });
  assert.equal(s.mostDiscussed[0].number, p.number);
});

test('flawless PRs were reviewed by a human but got no human review comments', () => {
  const bot = { author: { login: 'copilot', isBot: true }, state: 'COMMENTED', comments: { totalCount: 3 } };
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
  const s = ticketStats([pr({ title: 'PDJB-12: thing' }), pr({ title: 'pdjb 12 more (PDJB-12)' }), pr({ title: 'PDJB-7 other' })], 'PDJB');
  assert.equal(s.top[0].ticket, 'PDJB-12');
  assert.equal(s.top[0].count, 2);
  assert.equal(s.distinct, 2);
});

test('title words count distinct titles and drop stop words and ticket ids', () => {
  const words = titleWords([pr({ title: 'PDJB-1 Landlord landlord dashboard' }), pr({ title: 'Fix the landlord page' })], 'PDJB');
  assert.deepEqual(words[0], { word: 'landlord', count: 2 });
  assert.ok(!words.some((w) => ['the', 'fix', 'pdjb'].includes(w.word)));
});

test('title words merge plurals and ignore PDJB-NONE and commit prefixes', () => {
  const words = titleWords([pr({ title: 'PDJB-NONE: feat: landlords page' }), pr({ title: 'PDJB-2: landlord status' })], 'PDJB');
  assert.deepEqual(words[0], { word: 'landlord', count: 2 });
  assert.ok(words.some((w) => w.word === 'status'));
  assert.ok(!words.some((w) => ['none', 'feat', 'landlords'].includes(w.word)));
});

test('file stats exclude lock files', () => {
  const s = fileStats([
    pr({ files: [{ path: 'package-lock.json', additions: 900, deletions: 900 }, { path: 'src/A.kt', additions: 5, deletions: 1 }] }),
    pr({ files: [{ path: 'src/A.kt', additions: 1, deletions: 1 }] }),
  ]);
  assert.deepEqual(s.topByEdits[0], { repo: 'org/repo', path: 'src/A.kt', count: 2 });
  assert.equal(s.topByLines[0].lines, 8);
});

test('code-only churn ranking skips non-code files', () => {
  const s = fileStats([
    pr({ files: [{ path: 'words.txt', additions: 1000, deletions: 0 }, { path: 'config.yml', additions: 500, deletions: 0 }, { path: 'src/A.kt', additions: 5, deletions: 1 }] }),
  ]);
  assert.equal(s.topByLines[0].path, 'words.txt');
  assert.deepEqual(s.topCodeByLines.map((f) => f.path), ['src/A.kt']);
});

test('file stats distinguish withheld file lists from known empty ones', () => {
  assert.deepEqual(fileStats([pr({ files: [] })]), {
    distinctFiles: 0, topByEdits: [], topByLines: [], topCodeByLines: [],
  });
  assert.deepEqual(fileStats([pr({ files: null })]), {
    distinctFiles: null, topByEdits: [], topByLines: [], topCodeByLines: [],
  });
});

test('bot detection', () => {
  assert.ok(isBot({ login: 'x', isBot: true }));
  assert.ok(isBot({ login: 'renovate[bot]', isBot: false }));
  assert.ok(!isBot(human('alice')));
});

test('ticket detection counts each prefix once per PR and resolves ties deterministically', () => {
  const detect = (titles) => detectTicketPrefix(titles.map((title) => pr({ title })));
  const titles = ['ZED-1 ZED-2 ZED-3 [ABC-1]', 'ZED-4 abc 2', 'ZED-5 ABC_3', 'ZED-6 ABC4', 'ZED-7 ABC-5'];
  assert.equal(detect(titles), 'ABC');
  assert.equal(detect([...titles].reverse()), 'ABC');
  assert.equal(detect([...titles.slice(0, 4), 'plain']), null);
});

test('ticket detection needs five PRs and ten percent of the cohort, excluding tech and version tokens', () => {
  const detect = (titles) => detectTicketPrefix(titles.map((title) => pr({ title })));
  const tech = 'CVE-1 RFC-1 UTF-8 HTTP-2 IPv6 JDK-20 NODE-20 [v3-1-test] RFC2-1 step2-3 Bump tool to 1.2';
  const tagged = Array.from({ length: 5 }, (_, i) => `${tech} PDJB-${i}`);
  assert.equal(detect(Array(5).fill(tech)), null);
  assert.equal(detect([...tagged, ...Array(45).fill(tech)]), 'PDJB');
  assert.equal(detect([...tagged, ...Array(46).fill(tech)]), null);
});

test('ticket detection prefers an explicit separator after a digit-bearing prefix', () => {
  const prs = ['OPS2-1-fix', 'ops2_2', 'OPS2 3', '[OPS2-4]', 'OPS2-5'].map((title) => pr({ title }));
  assert.equal(detectTicketPrefix(prs), 'OPS2');
});

const digitPrefixPrs = () => [
  ...Array.from({ length: 5 }, () => pr({ title: 'OPS2-1-routing' })),
  pr({ title: '[ops26] dashboard' }),
];

test('ticket stats use the detected digit-bearing prefix for compact tickets', () => {
  const prs = digitPrefixPrs();
  const s = ticketStats(prs, detectTicketPrefix(prs));
  assert.deepEqual(s.top.map(({ ticket, count }) => [ticket, count]), [['OPS2-1', 5], ['OPS2-6', 1]]);
});

test('title words omit compact tickets with the detected digit-bearing prefix', () => {
  const prs = digitPrefixPrs();
  assert.deepEqual(titleWords(prs, detectTicketPrefix(prs)), [
    { word: 'routing', count: 5 },
    { word: 'dashboard', count: 1 },
  ]);
});

test('ticket stats keep canonical PR refs and match only the selected prefix', () => {
  const a = pr({ title: '[SHIP_7] SHIP7 and SHIP-27', repo: 'org/api' });
  const b = pr({ title: 'ship 7', repo: 'other/api' });
  const s = ticketStats([a, b, pr({ title: 'airship-7 OPS-7' })], 'SHIP');
  assert.deepEqual([s.prefix, s.distinct, s.prsWithTicket], ['SHIP', 2, 2]);
  assert.deepEqual([s.top[0].ticket, s.top[0].count], ['SHIP-7', 2]);
  assert.deepEqual(s.top[0].prs.map((item) => item.repo), ['org/api', 'other/api']);
  assert.deepEqual(ticketStats([a], null), { prefix: null, distinct: 0, prsWithTicket: 0, top: [] });
});

test('ticket stats do not count an explicit ticket as a shorter compact ticket', () => {
  const prs = [pr({ title: 'OPS2-1-fix OPS2_1 OPS2 1' }), pr({ title: 'OPS2: followup' })];
  assert.deepEqual(ticketStats(prs, 'OPS').top.map(({ ticket, count }) => [ticket, count]), [['OPS-2', 1]]);
  assert.deepEqual(ticketStats(prs, 'OPS2').top.map(({ ticket, count }) => [ticket, count]), [['OPS2-1', 1]]);
});

test('title words omit detected ticket tokens and no-ticket markers without deleting ordinary words', () => {
  const words = (title, prefix) => titleWords([pr({ title })], prefix).map((w) => w.word);
  assert.deepEqual(words('PRSD-NONE: landlord page', null), ['landlord', 'page']);
  assert.deepEqual(words('[SHIP7] [ship none] [NO-TICKET] Update the shipment route', 'SHIP'), ['route', 'shipment']);
});

test('title words remove only the selected ticket prefix and keep ticket suffix words', () => {
  const prs = [pr({ title: 'OPS2-1-routing OPS3 dashboard' })];
  const words = (prefix) => titleWords(prs, prefix).map(({ word }) => word);
  assert.deepEqual(words('OPS'), ['dashboard', 'ops2', 'routing']);
  assert.deepEqual(words('OPS2'), ['dashboard', 'ops3', 'routing']);
});

test('computeAll keeps same-basename repos separate in metadata and PR and file stats', async () => {
  const a = pr({ repo: 'wrong/input', author: { ...human('alice'), avatarUrl: 'ignored' }, files: [{ path: 'src/A.kt', additions: 1, deletions: 0 }] });
  const b = pr({ additions: 2, files: [{ path: 'src/A.kt', additions: 2, deletions: 0 }] });
  const s = await computeAll({ 'org/api': { prs: [a] }, 'other/api': { prs: [b] } }, {
    name: 'Tiny', year: 2026, diffChars: async (repo) => repo === 'org/api' ? 1 : 2, veterans: null,
  });
  assert.deepEqual(s.meta, { name: 'Tiny', repos: ['org/api', 'other/api'], year: 2026, generatedAt: s.generatedAt, provider: 'github' });
  assert.equal(s.year, 2026);
  assert.ok(!Object.hasOwn(s, 'repos'));
  assert.deepEqual(Object.keys(s.byRepo), ['org/api', 'other/api']);
  assert.equal(s.smallest.repo, 'org/api');
  assert.equal(s.biggest.repo, 'other/api');
  assert.ok(!Object.hasOwn(s.smallest, 'avatar'));
  assert.deepEqual(s.files.topByLines.map((item) => item.repo), ['other/api', 'org/api']);
  assert.equal(s.newcomers, null);
});

test('newcomers excludes cohort-wide veterans and reports each person’s first PR without avatars', async () => {
  const first = pr({ createdAt: '2026-03-01T10:00:00Z' });
  const later = pr();
  const veteran = pr({ author: human('bob') });
  const s = await computeAll({ 'org/api': { prs: [later, veteran] }, 'other/api': { prs: [first] } }, {
    name: 'Team', year: 2026, provider: 'example', diffChars: async () => 1, veterans: ['bob'],
  });
  assert.equal(s.meta?.provider, 'example');
  assert.deepEqual(s.newcomers.map(({ login, firstPr, ...rest }) => [login, firstPr.number, firstPr.repo, rest]), [
    ['alice', first.number, 'other/api', {}],
  ]);
});

test('empty human cohorts do not fabricate winners', async () => {
  const bot = pr({ author: { login: 'helper', isBot: true } });
  const s = await computeAll({ 'org/repo': { prs: [bot] } }, {
    name: 'Empty', year: 2026, diffChars: () => assert.fail('No human diff should be measured'),
  });
  assert.equal(s.totals.prs, 0);
  assert.equal(s.totals.medianMergeMs, 0);
  assert.deepEqual(s.bots.top, [{ login: 'helper', count: 1 }]);
  assert.deepEqual([s.biggest, s.smallest, s.longest, s.shortest], [null, null, null, null]);
  assert.deepEqual([s.rhythm.busiestMonth, s.rhythm.busiestDay, s.rhythm.busiestHour, s.rhythm.nightOwl], [null, null, null, null]);
  assert.deepEqual(s.busiestDays, { team: null, person: null });
  assert.deepEqual([s.biggestCode, s.reviews.mostDiscussed, s.titleWords, s.newcomers], [[], [], [], []]);
});

test('a single author can have PR and timing records without fictional review activity', async () => {
  const lone = pr({ reviews: [review('bob', 0, 'APPROVED')] });
  const s = await computeAll({ 'org/repo': { prs: [lone] } }, {
    name: 'Solo', year: 2026, diffChars: async () => 1, veterans: [],
  });
  assert.deepEqual([s.biggest.number, s.smallest.number, s.longest.number, s.shortest.number], Array(4).fill(lone.number));
  assert.deepEqual(s.reviews.topReviewers, [{ login: 'bob', count: 1 }]);
  assert.deepEqual(s.reviews.topCommenters, []);
  assert.deepEqual(s.reviews.mostDiscussed, []);
  assert.deepEqual(s.busiestDays.person.holders, [{ login: 'alice', days: ['2026-03-02'] }]);
});

test('smallest is unknown when an unmeasured PR could win or tie the measured best', async () => {
  for (const [additions, deletions] of [[1, 0], [2, 2]]) {
    const winner = pr({ additions: 2 });
    const unknown = pr({ additions, deletions });
    const s = await computeAll({ 'org/repo': { prs: [winner, unknown] } }, {
      name: 'Test', year: 2026, diffChars: async (_r, number) => number === winner.number ? 2 : null,
    });
    assert.equal(s.smallest, null, `unmeasured PR with ${additions} additions and ${deletions} deletions`);
  }
});

test('smallest remains measured when an unknown PR cannot reach the best character count', async () => {
  const small = pr();
  const big = pr({ additions: 5 });
  const otherBig = pr({ additions: 5 });
  const s = await computeAll({ 'org/repo': { prs: [big, small, otherBig] } }, {
    name: 'Test', year: 2026, diffChars: async (_r, number) => number === small.number ? 2 : null,
  });
  assert.equal(s.smallest.number, small.number);
  assert.equal(s.smallest.chars, 2);
});

test('smallest can skip an unbalanced PR without missing a tie from a larger balanced PR', async () => {
  const small = pr();
  const unbalanced = pr({ additions: 3 });
  const balanced = pr({ additions: 2, deletions: 2 });
  const fetched = [];
  const s = await computeAll({ 'org/repo': { prs: [small, unbalanced, balanced] } }, {
    name: 'Test',
    year: 2026,
    diffChars: async (_r, number) => {
      fetched.push(number);
      return number === unbalanced.number ? null : 2;
    },
  });
  assert.equal(s.smallest?.number, small.number);
  assert.deepEqual(s.smallest.jointWith.map(({ number }) => number), [balanced.number]);
  assert.ok(!fetched.includes(unbalanced.number));
});

for (const [description, invalid] of [
  ['fractional', 4.5],
  ['below the paired-line lower bound', 2],
  ['below the unbalanced line lower bound', 3],
]) {
  test(`character extrema are unresolved when a measurement is ${description}`, async () => {
    const measured = pr({ additions: 3, deletions: 2 });
    const unknown = pr({ additions: 1, deletions: 4 });
    const s = await computeAll({ 'org/repo': { prs: [measured, unknown] } }, {
      name: 'Test', year: 2026, diffChars: async (_r, number) => number === measured.number ? 8 : invalid,
    });
    assert.deepEqual([s.smallest, s.biggest.tieUnresolved], [null, true]);
  });
}

test('biggest reports the exact line leaders without a winner or chars when a measurement is missing', async () => {
  const unknown = pr({ number: 1, additions: 10 });
  const measured = pr({ number: 1, additions: 10, createdAt: '2026-03-01T10:00:00Z' });
  const fewer = pr({ additions: 9 });
  const measuredRepos = [];
  const s = await computeAll({ 'org/repo': { prs: [unknown, fewer] }, 'other/repo': { prs: [measured] } }, {
    name: 'Test', year: 2026,
    diffChars: async (repo, number) => {
      measuredRepos.push([repo, number]);
      return repo === 'other/repo' ? 100 : number === fewer.number ? 200 : null;
    },
  });
  assert.equal(s.biggest.tieUnresolved, true);
  assert.equal(s.biggest.lines, 10);
  assert.equal(s.biggest.tiedWith, 1);
  assert.ok(!Object.hasOwn(s.biggest, 'number') && !Object.hasOwn(s.biggest, 'chars'));
  assert.deepEqual(s.biggest.jointWith.map(({ repo, number }) => [repo, number]), [['other/repo', 1], ['org/repo', 1]]);
  assert.deepEqual(measuredRepos.sort(), [['org/repo', 1], ['org/repo', fewer.number], ['other/repo', 1]].sort());
});

test('measured biggest ties rank by chars and retain exact joint winners', async () => {
  const smaller = pr({ additions: 10, createdAt: '2026-01-01T00:00:00Z' });
  const later = pr({ additions: 10, createdAt: '2026-02-02T00:00:00Z' });
  const earlier = pr({ additions: 10, createdAt: '2026-02-01T00:00:00Z' });
  const s = await computeAll({ 'org/repo': { prs: [smaller, later, earlier] } }, {
    name: 'Test', year: 2026, diffChars: async (_r, number) => number === smaller.number ? 10 : 30,
  });
  assert.equal(s.biggest.number, earlier.number);
  assert.equal(s.biggest.chars, 30);
  assert.equal(s.biggest.tiedWith, 2);
  assert.deepEqual(s.biggest.jointWith?.map((item) => item.number), [later.number]);
});

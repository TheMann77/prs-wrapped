import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWrap, NotEnoughActivityError, PublicRepoError, resolvePublicRepos } from '../scripts/build-wrap.mjs';
import { ApiError, DeferError, TooBigError } from '../scripts/providers/github.mjs';

const repo = { fullName: 'Owner/Repo', repositoryId: 'R_Original', defaultBranch: 'main', public: true };
const replacement = { ...repo, repositoryId: 'R_Replacement' };
const human = { login: 'person', isBot: false };
const bot = { login: 'dependabot[bot]', isBot: true };
const pr = (number, { author = human, additions = 0, deletions = 0, files = [] } = {}) => ({
  repo: repo.fullName, number, title: `PR ${number}`, url: `https://github.com/Owner/Repo/pull/${number}`,
  createdAt: '2026-03-01T10:00:00Z', mergedAt: '2026-03-01T11:00:00Z',
  additions, deletions, changedFiles: files?.length ?? 1, author, files, reviews: [],
});
const change = (n, additions = 1, deletions = 1) =>
  pr(n, { additions, deletions, files: [{ path: 'example.js', additions, deletions }] });
const zeroes = [11, 12, 13, 14, 15].map((n) => pr(n));
const fake = (prs = zeroes, overrides = {}) => ({
  name: 'github', resolveRepo: async () => repo, fetchCohort: async () => prs,
  fetchVeterans: async () => [], fetchDiff: async () => assert.fail('Unexpected diff request'),
  ...overrides,
});
const run = (provider, overrides = {}) =>
  buildWrap({ name: 'Test', repos: [repo], year: 2026, client: {}, provider, ...overrides });
const diffHeader = 'diff --git a/example.js b/example.js\n--- a/example.js\n+++ b/example.js\n';
const validDiff = `${diffHeader}@@ -1 +1 @@ heading\n-before\n+before!\n`;
const unavailableDiff = () => { throw new ApiError(406, 'private response body'); };
const useCache = (t) => {
  const dir = `data/raw/build-wrap-test-${randomUUID()}`;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('rejects bot-only and four-human cohorts before veterans or diffs', async () => {
  const bots = Array.from({ length: 10 }, (_, i) => pr(i + 100, { author: bot, additions: 1 }));
  for (const prs of [bots, [...bots, ...zeroes.slice(0, 4)]]) {
    const fetchVeterans = () => assert.fail('Veterans must not be fetched without five humans');
    await assert.rejects(run(fake(prs, { fetchVeterans })), NotEnoughActivityError);
  }
});

test('canonical aliases are deduped for resolution, build and metadata', async () => {
  const resolved = await resolvePublicRepos({}, ['owner/old', 'OWNER/REPO'], fake());
  assert.deepEqual(resolved.map((r) => r.fullName), [repo.fullName]);
  let cohortCalls = 0;
  const stats = await run(fake(zeroes, {
    fetchCohort: async () => { cohortCalls++; return zeroes; },
    fetchVeterans: async (_client, repos) => { assert.equal(repos.length, 1); return []; },
  }), { repos: [{ ...resolved[0], webUrl: 'https://github.com/Owner/Repo', extra: 'not provenance' },
    { ...repo, fullName: 'OWNER/REPO' }] });
  assert.equal(cohortCalls, 1);
  assert.equal(stats.totals.prs, 5);
  assert.deepEqual(stats.meta.repos, [repo.fullName]);
  assert.deepEqual(stats.meta.sources, [{ fullName: repo.fullName, repositoryId: repo.repositoryId, defaultBranch: repo.defaultBranch }]);
});

test('canonical aliases with conflicting immutable IDs fail before cohort acquisition', async () => {
  const provider = fake(zeroes, {
    resolveRepo: async (_client, ref) => ref === 'owner/old' ? repo : replacement,
    fetchCohort: () => assert.fail('Conflicting source IDs cannot be acquired'),
  });
  await assert.rejects(resolvePublicRepos({}, ['owner/old', 'OWNER/REPO'], provider), PublicRepoError);
  await assert.rejects(run(provider, { repos: [repo, { ...replacement, fullName: 'OWNER/REPO' }] }), PublicRepoError);
});

test('rejects repos without explicit public visibility before acquisition', async () => {
  const { public: _ignored, ...unknown } = repo;
  for (const unverified of [unknown, { ...repo, public: false }, { ...repo, public: 'public' }, null,
    { ...repo, repositoryId: undefined }, { ...repo, repositoryId: 'R_bad\n' }]) {
    const provider = fake(zeroes, { fetchCohort: () => assert.fail('Cohort must not be fetched') });
    await assert.rejects(run(provider, { repos: [unverified] }), PublicRepoError);
    await assert.rejects(resolvePublicRepos({}, ['owner/repo'], { ...provider, resolveRepo: async () => unverified }), PublicRepoError);
  }
});

test('rejects an identity, default branch or visibility change before reusing a cache', async (t) => {
  const cacheDir = useCache(t);
  await run(fake(), { cacheDir });
  for (const renamed of [{ ...repo, fullName: 'Owner/Replaced' }, { ...repo, defaultBranch: 'trunk' }, { ...repo, public: false }, replacement]) {
    await assert.rejects(run(fake(zeroes, {
      resolveRepo: async () => renamed,
      fetchCohort: () => assert.fail('Changed scope cannot be fetched'),
      fetchVeterans: () => assert.fail('Cached authors cannot be used after a scope change'),
    }), { cacheDir }), PublicRepoError);
  }
});

test('a freshly resolved same-name replacement cannot use the original cohort cache', async (t) => {
  const cacheDir = useCache(t);
  const original = await run(fake(), { cacheDir });
  const current = await run(fake([...zeroes, pr(16)], { resolveRepo: async () => replacement }), {
    cacheDir, repos: [replacement],
  });
  assert.equal(original.totals.prs, 5);
  assert.equal(current.totals.prs, 6);
  assert.equal(current.meta.sources[0].repositoryId, replacement.repositoryId);
});

test('ignores legacy cache entries with no immutable source identity', async (t) => {
  const cacheDir = useCache(t);
  const key = createHash('sha256').update(JSON.stringify([1, 'github', 2026, [['owner/repo', 'main']]])).digest('hex');
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(join(cacheDir, `${key}.json`), JSON.stringify({ 'owner/repo': zeroes }));
  const stats = await run(fake([...zeroes, pr(16)]), { cacheDir });
  assert.equal(stats.totals.prs, 6);
});

test('rejects a visibility change after acquisition instead of returning publishable stats', async () => {
  let current = repo;
  await assert.rejects(run(fake(zeroes, {
    resolveRepo: async () => current,
    fetchVeterans: async () => { current = { ...repo, public: false }; return []; },
  })), PublicRepoError);
});

test('rejects replacement detected during a diff read before returning publishable stats', async () => {
  let current = repo;
  await assert.rejects(run(fake([...zeroes, change(1)], {
    resolveRepo: async () => current,
    fetchDiff: async (_client, _name, _number, { expectedRepo }) => {
      assert.equal(expectedRepo.repositoryId, repo.repositoryId);
      current = replacement;
      return validDiff;
    },
  })), PublicRepoError);
});

test('rechecks immutable scope before a diff read', async () => {
  let current = repo;
  await assert.rejects(run(fake([...zeroes, change(1)], {
    resolveRepo: async () => current,
    fetchVeterans: async () => { current = replacement; return []; },
  })), PublicRepoError);
});

test('withheld file data survives a cache round trip without file ranking winners or raw data', async (t) => {
  const cacheDir = useCache(t);
  const privateMarker = 'raw body not part of RawPR';
  const prs = [...zeroes, change(1), { ...pr(2, { files: null }), body: privateMarker }];
  const live = await run(fake(prs, { fetchDiff: async () => validDiff }), { cacheDir });
  const cached = await run(fake([], {
    fetchCohort: () => assert.fail('Should load the cached cohort'),
    fetchDiff: async () => validDiff,
  }), { cacheDir });
  for (const stats of [live, cached]) {
    assert.equal(stats.files.distinctFiles, null);
    assert.deepEqual(stats.files.topByLines, []);
    assert.deepEqual(stats.files.topByEdits, []);
    assert.deepEqual(stats.biggestCode, []);
    assert.equal(stats.smallest.chars, 1);
    assert.doesNotMatch(JSON.stringify(stats), /raw body not part of RawPR|diff --git|\"pr[s]\":\[/);
  }
});

test('cache separates years, default branches and cohort composition, and refresh bypasses it', async (t) => {
  const cacheDir = useCache(t);
  const branch = { ...repo, defaultBranch: 'trunk' };
  const another = { ...repo, fullName: 'Owner/Another', repositoryId: 'R_Another' };
  const provider = (resolved) => fake(zeroes, {
    resolveRepo: async (_client, ref) => ref === another.fullName ? another : resolved,
    fetchCohort: async () => { calls++; return zeroes; },
  });
  let calls = 0;
  for (const [resolved, options] of [
    [repo, {}], [repo, {}], [repo, { year: 2025 }], [branch, { repos: [branch] }],
    [repo, { repos: [repo, another] }], [repo, { refresh: true }],
  ]) await run(provider(resolved), { cacheDir, ...options });
  assert.equal(calls, 6);
});

test('rejects a cache outside ignored data/raw', async () => {
  await assert.rejects(run(fake(), { cacheDir: 'data/wraps' }), /cache must be under data[/\\]raw/i);
});

test('measures a complete multi-hunk diff against separate addition and deletion counts', async () => {
  const diff = `${diffHeader}@@ -1,2 +1,2 @@\n-before\n+before!\n context\n@@ -5 +5 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file\n`;
  const stats = await run(fake([...zeroes, change(1, 2, 2)], { fetchDiff: async () => diff }));
  assert.equal(stats.smallest.chars, 7);
});

test('cannot declare a smallest winner from a malformed or incomplete diff', async () => {
  const malformed = [
    validDiff.replace('@@ -1 +1 @@', '@@ -1,2 +1,2 @@'), // Reconciles changes, but context is missing.
    validDiff.replace('@@ -1 +1 @@', '@@ -1 +1 @@garbage'),
    validDiff.replace('@@ -1 +1 @@', '@@ -9007199254740992 +1 @@'),
    validDiff.replace('@@ -1 +1 @@', '@@ -1 +2 @@'),
    validDiff.replace('+before!\n', '+before!\n+unexpected line\n'),
    validDiff.replace('+before!\n', '+before!\n\\ truncated\n'),
    validDiff.replace('+before!\n', '\\ No newline at end of file\n\\ No newline at end of file\n+before!\n'),
    validDiff.replace('+++ b/example.js\n', ''),
    `${validDiff}diff --git a/other b/other\n`, // Begins another file but has no valid body.
    `${validDiff}@@ -4 +4 @@\n unchanged\n`, // A context-only hunk is not a change.
    `${diffHeader}@@ -0,0 +1,2 @@\n+before\n+before!\n`, // Correct sum, wrong side totals.
    validDiff.slice(0, -1), // Ends mid-response.
  ];
  for (const diff of malformed) {
    const stats = await run(fake([...zeroes, change(1)], { fetchDiff: async () => diff }));
    assert.equal(stats.smallest, null, JSON.stringify(diff));
  }
});

test('known unavailable diff leaves unknown contenders, not line-count character estimates', async () => {
  const stats = await run(fake([...zeroes, change(1), change(2)], {
    fetchDiff: async (_client, _repo, n) => n === 1 ? validDiff : unavailableDiff(),
  }));
  assert.equal(stats.smallest, null);
  assert.equal(stats.biggest.tieUnresolved, true);
  assert.deepEqual(stats.biggest.jointWith.map(({ number }) => number), [1, 2]);
  assert.equal(stats.biggest.chars, undefined);
});

test('diff and cohort failures do not expose provider details or turn into approximate winners', async () => {
  const expectSanitized = (error) => {
    assert.doesNotMatch(String(error.stack), /private response body/);
    assert.equal(error.cause, undefined);
    return true;
  };
  for (const status of [0, 500, 503]) {
    const fetchDiff = () => { throw new ApiError(status, 'private response body'); };
    await assert.rejects(run(fake([...zeroes, change(1)], { fetchDiff })), expectSanitized);
  }
  const fetchCohort = () => { throw new Error('private response body'); };
  await assert.rejects(run(fake(zeroes, { fetchCohort })), expectSanitized);
});

test('explicit hard budgets, deadlines and rate-limit deferrals propagate', async () => {
  for (const failure of [new TooBigError('diff budget'), new DeferError('job deadline'), new DeferError('rate limit')]) {
    const fetchDiff = () => { throw failure; };
    await assert.rejects(run(fake([...zeroes, change(1)], { fetchDiff })), (error) => error === failure);
  }
});

test('CLI validates before authentication and does not echo invalid arguments', () => {
  const result = spawnSync(process.execPath, [
    'scripts/build-data.mjs', '--name', 'PRS', '--repos', 'https://other.invalid/private-token-that-must-not-leak', '--year', 'invalid',
  ], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GitHub repository in owner\/name form/);
  assert.doesNotMatch(result.stdout + result.stderr, /private-token-that-must-not-leak|\.mjs:\d+|Building/);
});

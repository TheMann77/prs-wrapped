import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { ApiError, DeferError, TooBigError, createClient, defaultToken } from '../scripts/providers/github.mjs';
import * as github from '../scripts/providers/github.mjs';

const publicRepo = { fullName: 'Owner/project.js', repositoryId: 'R_Original', defaultBranch: 'release/v1.2', public: true };
const restRepo = {
  full_name: publicRepo.fullName, node_id: publicRepo.repositoryId, default_branch: publicRepo.defaultBranch,
  visibility: 'public', private: false,
};
const graphRepo = { nameWithOwner: publicRepo.fullName, id: publicRepo.repositoryId, visibility: 'PUBLIC', isPrivate: false };
const wrongId = { ...graphRepo, id: 'R_Replacement' };
const page = (nodes, endCursor = null) => ({ nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } });
const search = (nodes, issueCount = nodes.length, cursor = null, repository = graphRepo) => ({
  repository, search: { issueCount, ...page(nodes, cursor) },
});
const prNode = (number, overrides = {}) => ({
  repository: graphRepo, number, title: `PR ${number}`, url: `https://github.com/${publicRepo.fullName}/pull/${number}`,
  baseRefName: publicRepo.defaultBranch, createdAt: '2026-01-02T00:00:00Z', mergedAt: '2027-01-01T00:00:00Z',
  additions: 3, deletions: 1, changedFiles: 1, author: { login: 'automation[bot]', __typename: 'Bot', extra: true },
  files: null, reviews: page([]), extra: true, ...overrides,
});
const january = (q) => q.includes('created:2026-01-01..2026-01-31');

const hosted = github.hostedGitHub;
const directPr = (number, createdAt = '2026-01-02T00:00:00Z', overrides = {}) =>
  prNode(number, { id: `PR_${number}`, createdAt, author: { login: 'Alice', __typename: 'User' }, ...overrides });
const directPage = (rows, cursor, repo = graphRepo, totalCount = (rows?.length ?? 0) + Number(cursor != null)) => ({
  repository: { isEmpty: false, defaultBranchRef: { name: publicRepo.defaultBranch }, ...repo,
    pullRequests: { ...page(rows, cursor), totalCount } },
});
const directCount = (totalCount, repo = graphRepo) => ({
  repository: { isEmpty: false, defaultBranchRef: { name: publicRepo.defaultBranch }, ...repo, pullRequests: { totalCount } },
});
const isDirectCount = (query) => query.includes('pullRequests(') && !query.includes('after:');
const withoutSearch = (graphql) => ({
  graphql: async (query, variables) => /\bsearch\(/.test(query)
    ? search([]) : graphql(query, variables),
  search: async () => ({ total_count: 0, incomplete_results: false, items: [] }),
  rest: async () => restRepo,
});

test('hosted accepts a missing default ref only for an explicitly empty public repository', async () => {
  const empty = { ...graphRepo, isEmpty: true, defaultBranchRef: null };
  const queries = [];
  const client = withoutSearch(async (query) => {
    queries.push(query);
    return isDirectCount(query) ? directCount(0, empty) : directPage([], null, empty);
  });
  assert.equal(await hosted.countCohort(client, publicRepo, 2026), 0);
  assert.deepEqual(await hosted.fetchCohort(client, publicRepo, 2026), []);
  for (const query of queries) {
    assert.match(query, /\bisEmpty\b/);
    assert.match(query, /pullRequests\(/, 'an empty repo must not be hydrated');
  }

  for (const data of [
    directPage([], null, { ...empty, isEmpty: undefined }),
    directPage([], null, { ...empty, isEmpty: false }),
    directPage([], null, { ...empty, id: wrongId.id }),
    directPage([], null, { ...empty, visibility: 'PRIVATE' }),
    directPage([directPr(1)], null, empty),
  ]) {
    await assert.rejects(() => hosted.countCohort(withoutSearch(async () => data), publicRepo, 2026), ApiError);
  }
});

test('hosted count and hydration share a shallow UTC/default-base index when Search returns zero', async () => {
  const recent = directPr(4, '2026-12-31T23:59:59.999Z', {
    files: page([{ path: 'a', additions: 3, deletions: 1, ignored: true }], 'files'),
    reviews: page([{ author: null, state: 'COMMENTED', submittedAt: null, comments: { totalCount: 0 } }], 'reviews'),
    changedFiles: 2,
  });
  const first = directPr(3, '2025-12-31T19:00:00-05:00');
  const queries = [];
  const client = withoutSearch(async (query, vars) => {
    if (query.includes('pullRequests(')) {
      assert.match(query, /states:\s*\[MERGED\]/);
      assert.match(query, /baseRefName:\s*\$branch/);
      assert.match(query, /field:\s*CREATED_AT,\s*direction:\s*DESC/);
      assert.doesNotMatch(query, /\b(?:title|files|reviews)\b/);
      assert.equal(vars.branch, publicRepo.defaultBranch);
      if (isDirectCount(query)) {
        queries.push('confirm');
        return directCount(5);
      }
      queries.push(vars.cursor);
      if (vars.cursor === null) return directPage([directPr(5, '2027-01-01T00:00:00Z'), recent], 'older', graphRepo, 5);
      assert.equal(vars.cursor, 'older');
      return directPage([first, directPr(2, '2026-01-01T00:59:59+01:00')], 'history', graphRepo, 5);
    }
    if (query.includes('nodes(ids:')) {
      assert.deepEqual(vars.ids, [recent.id, first.id]);
      return { nodes: [first, recent] };
    }
    assert.equal(vars.number, recent.number);
    const node = vars.cursor === 'files'
      ? { ...recent, files: page([{ path: 'b', additions: 0, deletions: 0 }]) }
      : { ...recent, reviews: page([{ author: { login: 'Bob', __typename: 'User' },
        state: 'APPROVED', submittedAt: null, comments: { totalCount: 1, ignored: true }, ignored: true }]) };
    return { repository: { ...graphRepo, pullRequest: node } };
  });
  assert.equal(await hosted.countCohort(client, publicRepo, 2026), 2);
  const prs = await hosted.fetchCohort(client, publicRepo, 2026);
  assert.deepEqual(queries, [null, 'older', 'confirm', 'confirm']);
  assert.deepEqual(prs.map(({ number }) => number).sort(), [3, 4]);
  const pr = prs.find(({ number }) => number === 4);
  assert.deepEqual(pr.files, [{ path: 'a', additions: 3, deletions: 1 }, { path: 'b', additions: 0, deletions: 0 }]);
  assert.deepEqual(pr.reviews, [
    { author: null, state: 'COMMENTED', submittedAt: null, comments: { totalCount: 0 } },
    { author: { login: 'Bob', isBot: false }, state: 'APPROVED', submittedAt: null, comments: { totalCount: 1 } },
  ]);
  assert.equal('id' in pr || 'repository' in pr || 'extra' in pr, false);
  assert.equal(prs.find(({ number }) => number === 3).files, null);
});

test('hosted veterans classify authors from complete cached earlier history across repositories', async () => {
  const other = { ...publicRepo, fullName: 'Owner/other', repositoryId: 'R_Other' };
  const calls = [];
  const client = withoutSearch(async (_query, { name, cursor }) => {
    calls.push([name, cursor]);
    if (name === 'other') return directPage([directPr(1, '2024-01-02T00:00:00Z', {
      author: { login: 'CAROL', __typename: 'User' },
    })], null, { ...graphRepo, id: other.repositoryId, nameWithOwner: other.fullName });
    assert.equal(cursor, null);
    return directPage([directPr(3), directPr(2, '2025-01-02T00:00:00Z'), directPr(1, '2024-01-02T00:00:00Z', {
      author: { login: 'Bob', __typename: 'User' },
    })]);
  });
  await hosted.countCohort(client, publicRepo, 2026);
  await hosted.countCohort(client, other, 2026);
  assert.deepEqual(await hosted.fetchVeterans(client, [publicRepo, other], 2026, ['ALICE', 'bob', 'carol', 'Dora']),
    ['ALICE', 'bob', 'carol']);
  assert.deepEqual(calls, [['project.js', null], ['other', null]]);
});

test('hosted veterans use no history requests that could exhaust the time for mandatory checks', async () => {
  const jobDeadline = 60_000;
  let time = 0;
  const client = createClient({ token: 'fixture', now: () => time, jobDeadline, fetch: async (url, init) => {
    if (url.endsWith('/graphql')) {
      const { variables: { cursor } } = JSON.parse(init.body);
      if (cursor !== null) time = jobDeadline;
      return Response.json({ data: directPage([directPr(1), directPr(2, '2025-01-01T00:00:00Z')], 'older') });
    }
    return Response.json(restRepo);
  } });
  await hosted.countCohort(client, publicRepo, 2026);
  time = jobDeadline - 1_000;
  assert.deepEqual(await hosted.fetchVeterans(client, [publicRepo], 2026, ['Alice']), ['Alice']);
  assert.equal(await hosted.fetchVeterans(client, [publicRepo], 2026, ['Alice', 'Bob']), null);
  assert.deepEqual(await hosted.resolveRepo(client, publicRepo.fullName), {
    ...publicRepo, webUrl: `https://github.com/${publicRepo.fullName}`,
  });
  assert.equal(client.used.graphql, 1);
});

test('hosted veterans cannot start a scan without a completed index', async () => {
  let reads = 0;
  const client = withoutSearch(async () => {
    reads++;
    return directPage([]);
  });
  assert.equal(await hosted.fetchVeterans(client, [publicRepo], 2026, ['Alice']), null);
  assert.equal(reads, 0);
});

test('hosted index rejects changed or incomplete direct connection counts', async () => {
  for (const [first, second, confirm] of [
    [directPage([directPr(2)], 'next', graphRepo, 2), directPage([directPr(1)], null, graphRepo, 3), 2],
    [directPage([directPr(2)], 'next', graphRepo, 3), directPage([directPr(1)], null, graphRepo, 3), 3],
    [directPage([directPr(2)], 'next', graphRepo, 2), directPage([directPr(1)]), 2],
    [directPage([directPr(2)], 'next', graphRepo, 2), directPage([directPr(1)], null, graphRepo, 2), 3],
  ]) {
    const client = withoutSearch(async (query, { cursor }) =>
      isDirectCount(query) ? directCount(confirm) : cursor === null ? first : second);
    await assert.rejects(() => hosted.countCohort(client, publicRepo, 2026), /GitHub.*pull request count/i);
  }
});

test('hosted hydration rejects a changed direct count after fetching details', async () => {
  const pr = directPr(1);
  let hydrated = false;
  const client = withoutSearch(async (query) => {
    if (isDirectCount(query)) {
      assert.equal(hydrated, true);
      return directCount(2);
    }
    if (query.includes('pullRequests(')) return directPage([pr]);
    hydrated = true;
    return { nodes: [pr] };
  });
  await assert.rejects(() => hosted.fetchCohort(client, publicRepo, 2026), /GitHub.*pull request count/i);
});

test('hosted index rejects a reused cursor even on a terminal page', async () => {
  const first = directPage([directPr(2)], 'reused');
  const last = directPage([directPr(1)], null, graphRepo, 2);
  last.repository.pullRequests.pageInfo.endCursor = 'reused';
  const client = withoutSearch(async (query, { cursor }) => {
    if (isDirectCount(query)) return directCount(2);
    return cursor === null ? first : last;
  });
  await assert.rejects(() => hosted.countCohort(client, publicRepo, 2026), /repeated GitHub pagination cursor/);
});

test('hosted index stops on the 4,001st in-year PR without hydrating', async () => {
  for (const [size, tooBig] of [[4000, false], [4001, true]]) {
    const client = withoutSearch(async (query, { cursor, first }) => {
      assert.match(query, /pullRequests\(/);
      if (isDirectCount(query)) return directCount(size);
      const offset = Number(cursor ?? 0);
      const end = Math.min(offset + first, size);
      return directPage(Array.from({ length: end - offset }, (_, i) => directPr(offset + i + 1)),
        end === size ? null : String(end), graphRepo, size);
    });
    if (tooBig) await assert.rejects(() => hosted.fetchCohort(client, publicRepo, 2026), TooBigError);
    else assert.equal(await hosted.countCohort(client, publicRepo, 2026), size);
  }
});

test('hosted index bounds the scan even when no page reaches the requested year', async () => {
  let requests = 0;
  const client = withoutSearch(async () => {
    const n = ++requests;
    assert.ok(n <= 50);
    return directPage([directPr(n, '2027-01-01T00:00:00Z')], `future-${n}`, graphRepo, 51);
  });
  await assert.rejects(() => hosted.countCohort(client, publicRepo, 2026), TooBigError);
  assert.ok(requests > 1);
});

test('hosted index rejects invalid repository metadata, rows, order and cursor progress', async () => {
  for (const [initial, following] of [
    [{ repository: null }],
    [directPage([], null, wrongId)],
    [directPage([], null, { ...graphRepo, nameWithOwner: 'Owner/other' })],
    [directPage([], null, { ...graphRepo, isPrivate: true })],
    [directPage([], null, { ...graphRepo, defaultBranchRef: null })],
    [directPage(null)],
    [directPage([null])],
    [directPage([directPr(1, undefined, { id: null })])],
    [directPage([directPr(1, undefined, { baseRefName: 'main' })])],
    [directPage([directPr(1, undefined, { mergedAt: null })])],
    [directPage([directPr(1, '2026-01-02T00:00:00')])],
    [directPage([], 'next')],
    [directPage([directPr(1)], 'next', graphRepo, 3), directPage([directPr(2)], 'next', graphRepo, 3)],
    [directPage([directPr(1)], 'next'), directPage([], null, graphRepo, 2)],
    [directPage([directPr(1)], 'next'), directPage([directPr(1)], null, graphRepo, 2)],
    [directPage([directPr(1)], 'next'), directPage([directPr(2)], null, { ...graphRepo, isPrivate: true }, 2)],
    [directPage([directPr(1)], 'next'), directPage([directPr(2, '2026-03-01T00:00:00Z')], null, graphRepo, 2)],
  ]) {
    const client = withoutSearch(async (_query, { cursor }) => cursor === null ? initial : following);
    await assert.rejects(() => hosted.countCohort(client, publicRepo, 2026), ApiError);
  }
});

test('hosted hydration and follow-ups require the indexed PR identity and complete connections', async () => {
  const pr = directPr(1);
  for (const bad of [null, [null], [], [pr, pr], ...[
    { id: 'PR_Other' }, { number: 2 }, { repository: wrongId }, { baseRefName: 'main' },
    { createdAt: '2026-01-03T00:00:00Z' }, { mergedAt: '2027' }, { reviews: null }, { reviews: page([null]) },
    { files: page(null) }, { author: undefined },
  ].map((overrides) => [{ ...pr, ...overrides }])]) {
    const client = withoutSearch(async (query) => query.includes('pullRequests(')
      ? directPage([pr]) : { nodes: bad });
    await assert.rejects(() => hosted.fetchCohort(client, publicRepo, 2026), ApiError);
  }
  for (const identity of [{ id: 'PR_Other' }, { number: 2 }, { baseRefName: 'main' }]) {
    const client = withoutSearch(async (query) => {
      if (query.includes('pullRequests(')) return directPage([pr]);
      if (query.includes('nodes(ids:')) return { nodes: [{ ...pr, reviews: page([{
        author: null, state: 'APPROVED', submittedAt: null, comments: { totalCount: 0 },
      }], 'next') }] };
      return { repository: { ...graphRepo, pullRequest: { ...pr, reviews: page([]), ...identity } } };
    });
    await assert.rejects(() => hosted.fetchCohort(client, publicRepo, 2026), ApiError);
  }
});

test('hosted index shares the actual GraphQL cap with hydration', async () => {
  const client = createClient({ token: 'fixture', limits: { graphql: 1 }, fetch: async (_url, init) => {
    const { query } = JSON.parse(init.body);
    return Response.json({ data: query.includes('pullRequests(') ? directPage([directPr(1)]) : search([]) });
  } });
  assert.equal(await hosted.countCohort(client, publicRepo, 2026), 1);
  await assert.rejects(() => hosted.fetchCohort(client, publicRepo, 2026), TooBigError);
  assert.equal(client.used.graphql, 1);
});

test('resolves canonical repo identity and requires both public visibility flags', async () => {
  assert.equal(typeof github.resolveRepo, 'function');
  for (const [flags, expected] of [
    [{}, true], [{ visibility: 'private', private: true }, false], [{ visibility: 'internal' }, false],
    [{ visibility: undefined }, false], [{ private: undefined }, false], [{ private: true }, false],
  ]) {
    const client = { rest: async (path) => {
      assert.equal(path, '/repos/owner/project.js');
      return { ...restRepo, ...flags };
    } };
    assert.deepEqual(await github.resolveRepo(client, ' owner/project.js '), {
      ...publicRepo, public: expected, repositoryId: expected ? publicRepo.repositoryId : null,
      webUrl: 'https://github.com/Owner/project.js',
    });
  }
  for (const status of [403, 404, 451]) {
    assert.equal(await github.resolveRepo({ rest: async () => { throw new ApiError(status); } }, publicRepo.fullName), null);
  }
  const unexpected = { rest: async () => assert.fail('invalid ref must not make a request') };
  for (const ref of ['Owner/..', 'Owner/project/issues', 'Owner/%2e%2e', 'Owner\\project', 'Owner/project?x']) {
    await assert.rejects(() => github.resolveRepo(unexpected, ref), ApiError);
  }
  await assert.rejects(() => github.resolveRepo({ rest: async () => ({ ...restRepo, full_name: 'Owner/..' }) },
    publicRepo.fullName), ApiError);
});

test('fails closed when explicitly public REST data lacks a well-formed node ID', async () => {
  for (const node_id of [undefined, '', 123, 'R_bad\n']) {
    await assert.rejects(github.resolveRepo({ rest: async () => ({ ...restRepo, node_id }) }, publicRepo.fullName), ApiError);
  }
});

test('counts UTC creation-year merges into the default branch without requesting search nodes', async () => {
  assert.equal(typeof github.countCohort, 'function');
  const client = { graphql: async (query, variables) => {
    assert.match(query, /first:\s*0/);
    assert.match(query, /search\(query: \$q/);
    assert.match(variables.q, /repo:Owner\/project\.js is:pr is:merged base:release\/v1\.2 created:2026-01-01\.\.2026-12-31/);
    return { repository: graphRepo, search: { issueCount: 165 } };
  } };
  assert.equal(await github.countCohort(client, publicRepo, 2026), 165);
  for (const repo of [null, { ...publicRepo, public: false }, { ...publicRepo, public: undefined },
    { ...publicRepo, fullName: 'Owner/project?x' }, { ...publicRepo, defaultBranch: 'main repo:other/private' }]) {
    const blocked = { graphql: async () => assert.fail('unverified input must not make a request') };
    await assert.rejects(() => github.countCohort(blocked, repo, 2026), ApiError);
    await assert.rejects(() => github.fetchCohort(blocked, repo, 2026), ApiError);
  }
  for (const repository of [null, { ...graphRepo, isPrivate: undefined }, { ...graphRepo, visibility: 'INTERNAL' },
    { ...graphRepo, nameWithOwner: 'Other/project.js' }]) {
    await assert.rejects(() => github.countCohort({
      graphql: async () => ({ repository, search: { issueCount: 0 } }),
    }, publicRepo, 2026), ApiError);
  }
});

test('requests and binds count and search metadata to the REST node ID', async () => {
  const graphql = async (query) => {
    assert.match(query, /\brepository(?:\([^)]*\))?\s*{\s*[^}]*\bid\b/);
    return search([]);
  };
  assert.equal(await github.countCohort({ graphql }, publicRepo, 2026), 0);
  assert.deepEqual(await github.fetchCohort({ graphql }, publicRepo, 2026), []);
  for (const repository of [wrongId, { ...graphRepo, id: undefined }]) {
    const client = { graphql: async () => search([], 0, null, repository) };
    await assert.rejects(github.countCohort(client, publicRepo, 2026), ApiError);
    await assert.rejects(github.fetchCohort(client, publicRepo, 2026), ApiError);
  }
});

test('cohort searches quote punctuated default branches and verify the literal returned base', async () => {
  const repo = { ...publicRepo, defaultBranch: 'release+stable' };
  const client = (baseRefName = repo.defaultBranch) => ({
    graphql: async (query, { q }) => {
      assert.match(q, / is:merged base:"release\+stable" created:/);
      if (query.includes('first: 0')) return { repository: graphRepo, search: { issueCount: 1 } };
      return january(q) ? search([prNode(1, { baseRefName })]) : search([]);
    },
  });
  assert.equal(await github.countCohort(client(), repo, 2026), 1);
  assert.deepEqual((await github.fetchCohort(client(), repo, 2026)).map(({ number }) => number), [1]);
  await assert.rejects(() => github.fetchCohort(client('release+Stable'), repo, 2026),
    /GitHub PR did not match the requested base branch/);
});

test('rejects default branches that cannot safely be sent as one search phrase', async () => {
  const unexpected = () => assert.fail('invalid branch must not make a request');
  const client = { graphql: unexpected, rest: unexpected, search: unexpected };
  for (const defaultBranch of [
    '', null, 'release"stable', 'release\\stable', 'release stable', 'release\n',
    'release\u007Fstable', 'release\u0085stable', 'release\u200Bstable', 'release\uD800',
  ]) {
    const repo = { ...publicRepo, defaultBranch };
    const unsupported = /Unsupported GitHub default branch for search/;
    await assert.rejects(() => github.countCohort(client, repo, 2026), unsupported);
    await assert.rejects(() => github.fetchCohort(client, repo, 2026), unsupported);
    await assert.rejects(() => github.fetchVeterans(client, [repo], 2026, ['Alice']), unsupported);
  }
});

test('splits over-cap monthly windows and paginates every PR in each half', async () => {
  assert.equal(typeof github.fetchCohort, 'function');
  const windows = new Set();
  const client = { graphql: async (query, { q, cursor }) => {
    assert.match(query, /first:\s*25/);
    const window = /created:(\S+)/.exec(q)[1];
    windows.add(window);
    if (january(q)) return search([], 1001);
    if (window === '2026-01-01..2026-01-16') {
      const offset = Number(cursor ?? 0);
      return search(Array.from({ length: 25 }, (_, i) => prNode(offset + i + 1)), 1000,
        offset < 975 ? String(offset + 25) : null);
    }
    if (window === '2026-01-17..2026-01-31') return search([prNode(1001, { createdAt: '2026-01-17T00:00:00Z' })]);
    return search([]);
  } };
  const prs = await github.fetchCohort(client, publicRepo, 2026);
  assert.deepEqual([...windows].slice(0, 3), ['2026-01-01..2026-01-31', '2026-01-01..2026-01-16', '2026-01-17..2026-01-31']);
  assert.equal(windows.size, 14);
  assert.deepEqual(prs.map(({ number }) => number), Array.from({ length: 1001 }, (_, i) => i + 1));
  await assert.rejects(() => github.fetchCohort({ graphql: async () => search([], 1001) }, publicRepo, 2026), TooBigError);
});

test('rejects incomplete or drifting cohort searches and cursor loops', async () => {
  assert.equal(typeof github.fetchCohort, 'function');
  const incomplete = [
    () => search([prNode(1)], 2),
    (cursor) => cursor ? search([prNode(2)], 3) : search([prNode(1)], 2, 'next'),
    (cursor) => cursor ? search([], 3, 'next') : search([prNode(1)], 3, 'next'),
    (cursor) => cursor ? search([prNode(1)], 2) : search([prNode(1)], 2, 'next'),
    (_cursor, q) => january(q) ? search([], 1001) : search([]),
  ];
  for (const respond of incomplete) {
    await assert.rejects(() => github.fetchCohort({
      graphql: async (_query, { q, cursor }) => respond(cursor, q),
    }, publicRepo, 2026), ApiError);
  }
});

test('rejects wrong-repo, private or unverified search nodes before fetching their details', async () => {
  assert.equal(typeof github.fetchCohort, 'function');
  for (const repository of [null, { ...graphRepo, visibility: undefined }, { ...graphRepo, isPrivate: true },
    { ...graphRepo, nameWithOwner: 'Other/project.js' }, wrongId, { ...graphRepo, id: undefined }]) {
    await assert.rejects(() => github.fetchCohort({ graphql: async (_query, { q }) => {
      assert.ok(january(q));
      return search([prNode(1, { repository, files: page([], 'follow') })]);
    } }, publicRepo, 2026), ApiError);
  }
});

test('follows files and reviews independently and returns only RawPR fields', async () => {
  assert.equal(typeof github.fetchCohort, 'function');
  const file = (path) => ({ path, additions: 2, deletions: 0, extra: true });
  const review = { author: null, state: 'APPROVED', submittedAt: null, comments: { totalCount: 1, extra: true }, extra: true };
  const firstFiles = Array.from({ length: 100 }, (_, i) => file(`file-${i}`));
  const firstReviews = Array.from({ length: 100 }, () => review);
  const node = prNode(1, {
    changedFiles: 101, files: page(firstFiles, 'files-2'), reviews: page(firstReviews, 'reviews-2'),
  });
  const client = { graphql: async (query, variables) => {
    if (variables.q) {
      assert.match(query, /on PullRequest\s*{\s*repository\s*{\s*[^}]*\bid\b/);
      return january(variables.q) ? search([node, prNode(2, { author: null })]) : search([]);
    }
    assert.match(query, /first:\s*100/);
    assert.match(query, /\brepository\([^)]*\)\s*{\s*[^}]*\bid\b/);
    assert.equal(variables.owner, 'Owner');
    assert.equal(variables.name, 'project.js');
    assert.equal(variables.number, 1);
    const key = variables.cursor === 'files-2' ? 'files' : 'reviews';
    assert.match(query, new RegExp(`${key}\\(first: 100, after: \\$cursor\\)`));
    return { repository: { ...graphRepo, pullRequest: { number: 1, [key]: page(key === 'files' ? [file('last')] : [review]) } } };
  } };
  const [pr, unavailable] = await github.fetchCohort(client, publicRepo, 2026);
  assert.deepEqual(pr, {
    repo: publicRepo.fullName, number: 1, title: node.title, url: node.url, createdAt: node.createdAt, mergedAt: node.mergedAt,
    additions: 3, deletions: 1, changedFiles: 101, author: { login: 'automation[bot]', isBot: true },
    files: [...firstFiles, file('last')].map(({ path, additions, deletions }) => ({ path, additions, deletions })),
    reviews: Array.from({ length: 101 }, () => ({ author: null, state: 'APPROVED', submittedAt: null, comments: { totalCount: 1 } })),
  });
  assert.equal(unavailable.files, null);
  assert.equal(unavailable.author, null);
});

test('rejects same-name replacement IDs on files and reviews follow-up pages', async () => {
  for (const key of ['files', 'reviews']) {
    const file = { path: 'example.js', additions: 3, deletions: 1 };
    const node = prNode(1, { [key]: page([], 'follow') });
    const graphql = async (_query, { q }) => q ? (january(q) ? search([node]) : search([]))
      : { repository: { ...wrongId, pullRequest: { number: 1, [key]: page(key === 'files' ? [file] : []) } } };
    await assert.rejects(github.fetchCohort({ graphql }, publicRepo, 2026), ApiError);
  }
});

test('rejects wrong-repo, nonpublic, wrong-PR or looping follow-up pages', async () => {
  assert.equal(typeof github.fetchCohort, 'function');
  for (const repository of [
    { ...graphRepo, visibility: 'PRIVATE' }, { ...graphRepo, nameWithOwner: 'Other/project.js' },
    { ...graphRepo, pullRequest: { number: 2, files: page([]) } },
    { ...graphRepo, pullRequest: { number: 1, files: page([], 'again') } },
  ]) {
    const node = prNode(1, { files: page([], 'again') });
    const client = { graphql: async (_query, { q }) => q ? (january(q) ? search([node]) : search([])) : { repository } };
    await assert.rejects(() => github.fetchCohort(client, publicRepo, 2026), ApiError);
  }
});

async function assertVeteranPace() {
  assert.equal(typeof github.fetchVeterans, 'function');
  const other = { ...publicRepo, fullName: 'Owner/second', repositoryId: 'R_Second' };
  const third = { ...publicRepo, fullName: 'Owner/third', repositoryId: 'R_Third', defaultBranch: 'release+stable' };
  const searches = [];
  let time = 30_000;
  const waits = [];
  const client = createClient({ token: 'fixture-token', now: () => time, sleep: async (ms) => {
    waits.push(ms);
    time += ms;
  }, fetch: async (href, init) => {
    const url = new URL(href);
    if (url.pathname === '/graphql') {
      const { variables } = JSON.parse(init.body);
      assert.deepEqual(variables, { owner: 'Owner', name: 'third', number: 1 });
      const identity = { ...graphRepo, nameWithOwner: third.fullName, id: third.repositoryId };
      return json({ data: { repository: { ...identity, pullRequest: prNode(1, {
        repository: identity, baseRefName: third.defaultBranch, createdAt: '2025-12-31T23:59:59Z', author: { login: 'Alice' },
      }) } } });
    }
    if (url.pathname === '/search/issues') {
      assert.equal(url.searchParams.get('per_page'), '1');
      const q = url.searchParams.get('q');
      searches.push(q);
      const items = q.includes('author:Alice') && q.includes(' base:"release+stable" ')
        ? [{ number: 1, repository_url: `https://api.github.com/repos/${third.fullName}` }] : [];
      return json({ total_count: items.length, incomplete_results: false, items });
    }
    const repo = [publicRepo, other, third].find(({ fullName }) => url.pathname === `/repos/${fullName}`);
    assert.ok(repo);
    return json({ ...restRepo, full_name: repo.fullName, node_id: repo.repositoryId, default_branch: repo.defaultBranch });
  } });
  assert.deepEqual(await github.fetchVeterans(client, [publicRepo, other, third], 2026, ['Alice', 'alice', 'Bob']), ['Alice']);
  assert.equal(searches.length, 4);
  assert.deepEqual(waits, [2100, 2100, 2100]);
  assert.match(searches[0], /is:pr is:merged author:Alice created:<2026-01-01 base:release\/v1\.2 repo:Owner\/project\.js repo:Owner\/second/);
  assert.match(searches[1], /base:"release\+stable" repo:Owner\/third$/);
  assert.equal(await github.fetchVeterans(client, [publicRepo], 2026, Array.from({ length: 151 }, (_, i) => `user-${i}`)), null);
  assert.equal(searches.length, 4);
}

test('does not report definite newcomers from incomplete or unverified veteran searches', async () => {
  assert.equal(typeof github.fetchVeterans, 'function');
  const old = prNode(1, { createdAt: '2025-12-31T23:59:59Z', author: { login: 'Alice' } });
  const item = { number: 1, repository_url: `https://api.github.com/repos/${publicRepo.fullName}` };
  for (const result of [
    { total_count: 0, items: [], incomplete_results: true },
    { total_count: 0, items: [] },
    { total_count: 1, items: [], incomplete_results: false },
    { total_count: 1, items: [{ ...item, repository_url: 'https://api.github.com/repos/Other/project.js' }], incomplete_results: false },
  ]) {
    await assert.rejects(() => github.fetchVeterans({
      rest: async () => restRepo, search: async () => result,
      graphql: async () => assert.fail('an invalid result must not fetch PR details'),
    }, [publicRepo], 2026, ['Alice']), ApiError);
  }
  for (const [identity, node] of [[{ ...graphRepo, visibility: 'PRIVATE' }, old],
    [graphRepo, { ...old, repository: { ...graphRepo, nameWithOwner: 'Other/project.js' } }],
    [graphRepo, { ...old, baseRefName: 'release/v1.3' }], [wrongId, old], [graphRepo, { ...old, repository: wrongId }]]) {
    await assert.rejects(() => github.fetchVeterans({
      rest: async () => restRepo,
      search: async () => ({ total_count: 1, items: [item], incomplete_results: false }),
      graphql: async () => ({ repository: { ...identity, pullRequest: node } }),
    }, [publicRepo], 2026, ['Alice']), ApiError);
  }
  for (const [repos, authors] of [[[publicRepo], ['Alice repo:Other/project']], [[{ ...publicRepo, public: false }], ['Alice']]]) {
    await assert.rejects(() => github.fetchVeterans({
      graphql: async () => assert.fail('unverified input must not make a request'),
    }, repos, 2026, authors), ApiError);
  }
});

test('rejects a veteran miss after a visibility change or same-name repository replacement', async () => {
  for (const delta of [{ visibility: 'private', private: true }, { node_id: wrongId.id }]) {
    let searched = false;
    await assert.rejects(() => github.fetchVeterans({
      rest: async () => searched ? { ...restRepo, ...delta } : restRepo,
      search: async () => {
        searched = true;
        return { total_count: 0, incomplete_results: false, items: [] };
      },
    }, [publicRepo], 2026, ['Alice']), ApiError);
    assert.equal(searched, true);
  }
});

test('does not request a diff when the caller’s repository has been replaced at the same path', async () => {
  let diffCalls = 0;
  const client = {
    rest: async () => ({ ...restRepo, node_id: wrongId.id }),
    diff: async () => { diffCalls++; return diff; },
  };
  await assert.rejects(github.fetchDiff(client, publicRepo.fullName, 42, { expectedRepo: publicRepo }), ApiError);
  assert.equal(diffCalls, 0);
});

test('fetches diff text only from the fixed canonical public PR endpoint', async () => {
  assert.equal(typeof github.fetchDiff, 'function');
  const paths = [];
  const { client } = fixture(async (url, init) => {
    paths.push(new URL(url).pathname);
    if (paths.length === 1) return json(restRepo);
    assert.equal(init.headers.get('accept'), 'application/vnd.github.diff');
    return diffResponse();
  });
  assert.equal(await github.fetchDiff(client, publicRepo.fullName, 42), diff);
  assert.deepEqual(paths, ['/repos/Owner/project.js', '/repos/Owner/project.js/pulls/42']);
  for (const args of [['Owner/..', 42], [publicRepo.fullName, 0], [publicRepo.fullName, '42']]) {
    await assert.rejects(() => github.fetchDiff(client, ...args), ApiError);
  }
  assert.equal(paths.length, 2);
  for (const repo of [{ ...restRepo, visibility: undefined }, { ...restRepo, full_name: 'Owner/second' }]) {
    await assert.rejects(() => github.fetchDiff({
      rest: async () => repo, diff: async () => assert.fail('unverified identity must not request the diff'),
    }, publicRepo.fullName, 42), ApiError);
  }
  const redirected = fixture(async (url) => new URL(url).pathname.endsWith('/pulls/42')
    ? new Response(null, { status: 301, headers: { location: '/repos/Other/project.js/pulls/43' } })
    : json(restRepo));
  await assert.rejects(() => github.fetchDiff(redirected.client, publicRepo.fullName, 42), ApiError);
  assert.equal(redirected.client.used.diffs, 1);
});

test('GitHub profile and avatar URLs encode the login as one segment', () => {
  assert.equal(github.name, 'github');
  assert.equal(github.profileUrl('example[bot]/test'), 'https://github.com/example%5Bbot%5D%2Ftest');
  assert.equal(github.avatarUrl('example[bot]/test'), 'https://github.com/example%5Bbot%5D%2Ftest.png?size=240');
});

const json = (body, status = 200, headers) => Response.json(body, { status, headers });
const diff = 'diff --git a/example.txt b/example.txt\n';
const diffResponse = () => new Response(diff);

function fixture(fetch, options = {}) {
  let time = 0;
  const waits = [];
  const client = createClient({
    token: 'fixture-token',
    fetch,
    now: () => time,
    sleep: async (ms) => { waits.push(ms); time += ms; },
    ...options,
  });
  return { client, waits, advance: (ms) => { time += ms; } };
}

test('defaultToken prefers the configured environment token', (t) => {
  const before = process.env.GITHUB_TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = before;
  });
  process.env.GITHUB_TOKEN = 'fixture-token';
  assert.equal(defaultToken(), 'fixture-token');
});

test('GraphQL retries an HTTP 200 secondary limit and counts both authenticated attempts', async () => {
  const query = 'query($id: ID!) { node(id: $id) { id } }';
  const variables = { id: 'node-id' };
  const { client, waits } = fixture(async (url, init) => {
    assert.equal(String(url), 'https://api.github.com/graphql');
    assert.equal(init.method, 'POST');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer fixture-token');
    assert.equal(headers.get('user-agent'), 'github-wrapped');
    assert.equal(headers.get('x-github-api-version'), '2022-11-28');
    assert.equal(headers.get('accept'), 'application/vnd.github+json');
    assert.equal(headers.get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(init.body), { query, variables });
    return waits.length
      ? json({ data: { node: { id: 'node-id' } } })
      : json({ errors: [{ message: 'You have exceeded a secondary rate limit' }] });
  });
  assert.deepEqual(await client.graphql(query, variables), { node: { id: 'node-id' } });
  assert.deepEqual(waits, [60_000]);
  assert.equal(client.used.graphql, 2);
});

test('a rate-limit wait that reaches either deadline defers without sleeping or making another call', async () => {
  for (const options of [{ limits: { ms: 65_000 } }, { jobDeadline: 65_000 }]) {
    let attempts = 0;
    const { client, waits } = fixture(async () => {
      attempts++;
      return json({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '60' });
    }, options);
    await assert.rejects(client.rest('/rate_limit'), DeferError);
    assert.deepEqual(waits, []);
    assert.equal(attempts, 1);
  }
});

test('a rate-limit sleep that overruns the wrap deadline still defers', async () => {
  let time = 0;
  const { client } = fixture(async () => json({}, 429, { 'retry-after': '1' }), {
    limits: { ms: 1_500 },
    now: () => time,
    sleep: async () => { time = 1_500; },
  });
  await assert.rejects(client.graphql('query { viewer { login } }'), DeferError);
  assert.equal(client.used.graphql, 1);
});

test('network failures and 5xx responses share a five-attempt transport allowance', async () => {
  let attempts = 0;
  const { client, waits } = fixture(async () => {
    if (++attempts % 2 === 1) throw new ApiError(0, 'fixture-token: private transport text');
    return json({ message: 'fixture-token' }, 503);
  });
  await assert.rejects(client.graphql('query { viewer { login } }'), (error) => {
    assert.ok(error instanceof ApiError);
    assert.doesNotMatch(inspect(error), /fixture-token|private transport text/);
    return true;
  });
  assert.equal(attempts, 5);
  assert.equal(client.used.graphql, 5);
  assert.deepEqual(waits, [2_000, 4_000, 6_000, 8_000]);
});

test('transport retry waits use the error for the deadline they would reach', async () => {
  for (const fetch of [
    async () => { throw new Error('network unavailable'); },
    async () => json({}, 503),
  ]) {
    for (const [options, ErrorType] of [
      [{ limits: { ms: 2_000 } }, TooBigError],
      [{ jobDeadline: 2_000 }, DeferError],
    ]) {
      const { client, waits } = fixture(fetch, options);
      await assert.rejects(client.graphql('query { viewer { login } }'), ErrorType);
      assert.deepEqual(waits, []);
      assert.equal(client.used.graphql, 1);
    }
  }
});

test('hard budgets count only actual attempts, including retries and diff redirects', async () => {
  let attempts = 0;
  const { client, waits } = fixture(async () => {
    attempts++;
    return attempts < 3
      ? json({}, 503)
      : new Response(null, { status: 301, headers: { location: '/repositories/42/pulls/1' } });
  }, { limits: { graphql: 2, diffs: 1 } });
  await assert.rejects(client.graphql('query { viewer { login } }'), TooBigError);
  await assert.rejects(client.graphql('query { viewer { login } }'), TooBigError);
  await assert.rejects(client.diff('/repos/example/old/pulls/1'), TooBigError);
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [2_000]);
  assert.deepEqual(client.used, { graphql: 2, diffs: 1 });
});

test('the default request budgets allow exactly 450 GraphQL and 150 diff attempts', async () => {
  let attempts = 0;
  const { client } = fixture(async (url) => {
    attempts++;
    return new URL(url).pathname === '/graphql' ? json({ data: {} }) : diffResponse();
  });
  for (let i = 0; i < 450; i++) await client.graphql('query { viewer { login } }');
  for (let i = 0; i < 150; i++) await client.diff('/repos/example/repo/pulls/1');
  await assert.rejects(client.graphql('query { viewer { login } }'), TooBigError);
  await assert.rejects(client.diff('/repos/example/repo/pulls/1'), TooBigError);
  assert.equal(attempts, 600);
});

test('no new HTTP attempt starts at the wrap or job deadline', async () => {
  for (const [options, elapsed, ErrorType] of [
    [{}, 3_600_000, TooBigError],
    [{ jobDeadline: 200 }, 200, DeferError],
  ]) {
    let attempts = 0;
    const { client, advance } = fixture(async () => { attempts++; return json({}); }, options);
    advance(elapsed);
    await assert.rejects(client.rest('/rate_limit'), ErrorType);
    assert.equal(attempts, 0);
  }
});

test('the remaining job time bounds both a hanging fetch and its body read', async () => {
  for (const hangBody of [false, true]) {
    let signal;
    let started = false;
    const { client } = fixture(async (_url, init) => {
      signal = init.signal;
      if (!hangBody) {
        started = true;
        return new Promise(() => {});
      }
      return {
        ok: true, status: 200, headers: new Headers(),
        text() { started = true; return new Promise(() => {}); },
      };
    }, { jobDeadline: 15 });
    await assert.rejects(client.graphql('query { viewer { login } }'), DeferError);
    assert.equal(started, true);
    assert.equal(signal.aborted, true);
    assert.equal(client.used.graphql, 1);
  }
});

test('API errors preserve status but omit URLs, response messages, and GraphQL error details', async () => {
  const replies = [
    json({ message: 'fixture-token\nprivate REST message' }, 404),
    json({ errors: [{ message: 'fixture-token\nprivate GraphQL message' }] }),
  ];
  const { client } = fixture(async () => replies.shift());
  for (const [operation, status] of [
    [client.rest('/repos/example/repo?query=fixture-token'), 404],
    [client.graphql('query { viewer { login } }'), 200],
  ]) {
    await assert.rejects(operation, (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, status);
      assert.doesNotMatch(inspect(error), /fixture-token|private .* message/);
      return true;
    });
  }
});

test('successful JSON responses must have the expected container and GraphQL data shape', async () => {
  const replies = [
    new Response('not json'), json(null), json('string'), json([]),
    json({ data: [] }), json({ data: {}, errors: 'wrong shape' }),
  ];
  const { client } = fixture(async () => replies.shift());
  for (let i = 0; i < 3; i++) await assert.rejects(client.rest('/repos/example/repo'), ApiError);
  for (let i = 0; i < 3; i++) await assert.rejects(client.graphql('query { viewer { login } }'), ApiError);
});

test('REST sends JSON bodies and supports JSON list responses', async () => {
  const body = { title: 'public example' };
  const { client } = fixture(async (url, init) => {
    assert.equal(String(url), 'https://api.github.com/repos/example/repo/issues');
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(init.body), body);
    return json([{ number: 42 }]);
  });
  assert.deepEqual(await client.rest('https://api.github.com/repos/example/repo/issues', { method: 'POST', body }), [{ number: 42 }]);
});

test('diff uses its negotiated media type and rejects a successful non-diff response', async () => {
  const unified = '--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n';
  const replies = [diffResponse(), new Response(unified), json({ message: 'not a diff' })];
  const { client } = fixture(async (_url, init) => {
    assert.equal(new Headers(init.headers).get('accept'), 'application/vnd.github.diff');
    return replies.shift();
  });
  assert.equal(await client.diff('/repos/example/repo/pulls/1'), diff);
  assert.equal(await client.diff('/repos/example/repo/pulls/1'), unified);
  await assert.rejects(client.diff('/repos/example/repo/pulls/1'), ApiError);
});

test('authenticated calls reject other origins and URL credentials before fetching', async () => {
  let attempts = 0;
  const { client } = fixture(async () => { attempts++; return json({}); });
  for (const path of [
    'https://example.test/repos/example/repo',
    '//example.test/repos/example/repo',
    'https://api.github.com.example.test/repos/example/repo',
    'http://api.github.com/repos/example/repo',
    'https://someone@api.github.com/repos/example/repo',
  ]) {
    await assert.rejects(client.rest(path), ApiError);
  }
  assert.equal(attempts, 0);
});

test('renamed-repository diff redirects stay authenticated on the fixed API origin', async () => {
  const paths = [];
  const { client } = fixture(async (url, init) => {
    assert.equal(init.redirect, 'manual');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-token');
    paths.push(new URL(url).pathname);
    if (paths.length === 1) {
      return new Response(null, { status: 301, headers: { location: 'https://api.github.com/repositories/42/pulls/1' } });
    }
    return diffResponse();
  });
  assert.equal(await client.diff('/repos/example/old/pulls/1'), diff);
  assert.deepEqual(paths, ['/repos/example/old/pulls/1', '/repositories/42/pulls/1']);
  assert.equal(client.used.diffs, 2);
});

test('caller redirect options cannot forward credentials off origin and redirect loops are bounded', async () => {
  for (const [location, expectOne] of [
    ['https://example.test/repos/example/elsewhere', true],
    ['/user', true],
    ['/repos/example/renamed', false],
  ]) {
    const urls = [];
    const { client } = fixture(async (url, init) => {
      assert.equal(init.redirect, 'manual');
      urls.push(new URL(url));
      if (urls.length > 10) return json({});
      return new Response(null, { status: 302, headers: { location } });
    });
    await assert.rejects(client.rest('/repos/example/old', { redirect: 'follow' }), ApiError);
    assert.ok(urls.every((url) => url.origin === 'https://api.github.com'));
    if (expectOne) assert.equal(urls.length, 1);
    else assert.ok(urls.length > 1 && urls.length <= 6);
  }
});

test('REST search starts are paced across clients without waiting for retries to finish', async () => {
  let time = 0;
  const starts = [];
  const options = {
    token: 'fixture-token',
    now: () => time,
    sleep: async (ms) => { time += ms; },
    fetch: async (url) => {
      const attempt = starts.push([new URL(url).search, time]);
      await new Promise((resolve) => setImmediate(resolve));
      return attempt === 1 ? json({}, 503) : json({ total_count: 0 });
    },
  };
  const first = createClient(options);
  const second = createClient(options);
  const results = await Promise.all([
    first.search('/search/issues?q=first'),
    second.rest('/search/issues?q=second'),
  ]);
  assert.deepEqual(results, [{ total_count: 0 }, { total_count: 0 }]);
  assert.deepEqual(starts, [['?q=first', 0], ['?q=second', 2_100], ['?q=first', 4_200]]);
});

test('search pacing rejects a caller that cannot start before its deadline while another search is pending', async () => {
  // Use one clock for both clients, ahead of the previous test's last search start.
  const time = 10_000;
  let markStarted;
  let finish;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const reply = new Promise((resolve) => { finish = resolve; });
  const first = createClient({
    token: 'fixture-token',
    now: () => time,
    fetch: () => { markStarted(); return reply; },
  });
  const pending = first.search('/search/issues?q=pending');
  await started;
  try {
    for (const [options, ErrorType] of [
      [{ limits: { ms: 2_100 } }, TooBigError],
      [{ jobDeadline: time + 2_100 }, DeferError],
    ]) {
      let attempts = 0;
      const { client, waits } = fixture(async () => { attempts++; return json({}); }, {
        now: () => time,
        ...options,
      });
      const outcome = client.search('/search/issues?q=next').then(() => null, (error) => error);
      const result = await Promise.race([outcome, new Promise((resolve) => setImmediate(resolve, 'still waiting'))]);
      assert.ok(result instanceof ErrorType, `Expected ${ErrorType.name}, got ${result}`);
      assert.equal(attempts, 0);
      assert.deepEqual(waits, []);
    }
  } finally {
    finish(json({}));
    await pending;
  }
});

test('deadline crossings during attempt setup do not dispatch or charge an attempt', async (t) => {
  let time = 20_000;
  let setupAdvance = 0;
  const setAttemptTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (...args) => {
    time += setupAdvance;
    setupAdvance = 0;
    return setAttemptTimer(...args);
  });
  const starts = [];
  const waits = [];
  const options = {
    token: 'fixture-token',
    now: () => time,
    sleep: async (ms) => { waits.push(ms); time += ms; },
    fetch: async (url) => { starts.push(new URL(url).pathname); return json({}); },
  };

  const wrap = createClient({ ...options, limits: { ms: 100 } });
  setupAdvance = 100;
  await assert.rejects(wrap.graphql('query { viewer { login } }'), TooBigError);

  const job = createClient({ ...options, jobDeadline: time + 100 });
  setupAdvance = 101;
  await assert.rejects(job.search('/search/issues'), DeferError);

  assert.deepEqual(starts, []);
  assert.equal(wrap.used.graphql, 0);

  // The rejected search must not delay the next client.
  await createClient(options).search('/search/issues');
  assert.deepEqual(starts, ['/search/issues']);
  assert.deepEqual(waits, []);
});

test('groups veteran lookups by base, deduplicates authors and uses global search pace', assertVeteranPace);

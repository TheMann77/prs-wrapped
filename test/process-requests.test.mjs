import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ApiError, DeferError, TooBigError } from '../scripts/providers/github.mjs';
import { wrapId } from '../scripts/requests.mjs';

const load = () => import('../scripts/process-requests.mjs');
const config = { siteRepo: 'Owner/site', siteUrl: 'https://owner.github.io/site/' };
const { fullName, ...identity } = { fullName: 'Owner/Repo', repositoryId: 'R_Original', defaultBranch: 'main' };
const source = { fullName, ...identity };
const repo = { ...source, public: true };
const timestamp = '2026-12-14T11:00:00Z';
const bot = { login: 'github-actions[bot]', id: 41898282, type: 'Bot' };
const form = (name, refs = 'owner/repo') => `### Wrap name\n\n${name}\n\n### Repositories\n\n${refs}\n\n### Year\n\n2026`;
const issue = (number, name, refs, author = number) => ({
  number, title: 'RAW-TITLE', body: form(name, refs), created_at: timestamp, user: { login: `author-${author}`, id: author },
});
const idFor = (name) => wrapId(name, [fullName], 2026);
const snapshot = (name, sources = [source]) => ({
  id: idFor(name), stats: { meta: { name, year: 2026, repos: [fullName], generatedAt: timestamp, sources },
    totals: { prs: 7, allPrs: 10 } },
});
const rev = (n) => n.toString(16).padStart(40, '0');
const prs = Array.from({ length: 5 }, (_, i) => ({
  number: i + 1, title: 'Public PR', url: `https://github.com/${fullName}/pull/${i + 1}`,
  createdAt: '2026-03-01T10:00:00Z', mergedAt: '2026-03-01T11:00:00Z',
  additions: 0, deletions: 0, changedFiles: 0, author: { login: 'contributor', isBot: false }, files: [], reviews: [],
}));
const cohortOf = (total) => [...prs, ...Array.from({ length: total - prs.length }, (_, i) => ({
  ...prs[0], number: prs.length + i + 1, title: 'RAW-COHORT-PR', author: { login: 'automation[bot]', isBot: true },
}))];

function fixture({ open = [], recent = open, wraps = [], comments = [], remaining = 1000,
  resolveRepo = () => repo, count = () => 10, cohort = () => cohortOf(10), initialBuild, afterPost, rejectPush,
  remoteWraps, advanceOnOpen = false, buildHistory, rejectClose, additionalWrap } = {}) {
  const events = [], messages = [];
  let time = Date.parse(timestamp), current = remoteWraps ? 2 : 1, head = rev(advanceOnOpen ? 1 : current),
    build = initialBuild ?? { commit: rev(1), status: 'built' };
  const fileMap = (entries) => new Map(entries.map(({ id, stats }) => [id, stats]));
  const revisions = new Map([[rev(1), fileMap(wraps)]]);
  if (remoteWraps) revisions.set(rev(current), fileMap(remoteWraps));
  const history = new Map(comments.map(([n, records]) => [n, [...records]]));
  const json = (value) => structuredClone(value);
  const site = {
    async rest(path, { method = 'GET', body } = {}) {
      assert.ok(path.startsWith(`/repos/${config.siteRepo}/`));
      const { pathname, searchParams } = new URL(path.slice(`/repos/${config.siteRepo}`.length), 'https://api.github.com');
      if (pathname === '/labels' && method === 'POST') return {};
      if (pathname === '/issues') {
        assert.equal(searchParams.get('labels'), 'wrap-request');
        const page = Number(searchParams.get('page'));
        const state = searchParams.get('state');
        events.push(['page', state, page]);
        if (advanceOnOpen && state === 'open' && head === rev(1)) head = rev(2);
        return (state === 'open' ? open : recent).slice((page - 1) * 100, page * 100);
      }
      if (pathname === '/pages/builds/latest') {
        if (typeof build === 'function') return build();
        events.push(['build', build.commit, build.status]);
        return build;
      }
      if (pathname === '/pages/builds' && method === 'POST') {
        events.push(['publish', head]);
        build = afterPost ? afterPost(head, events) : { commit: head, status: 'built' };
        return { status: 'queued' };
      }
      if (pathname === '/pages/builds') {
        events.push(['history']);
        return buildHistory ?? [{ commit: rev(1), status: 'built' }];
      }
      const [, number, suffix] = /^\/issues\/(\d+)(\/.*)?$/.exec(pathname) ?? [];
      const n = Number(number);
      assert.ok(n > 0, 'unexpected request path');
      if (suffix === '/comments' && method === 'GET') {
        const start = (Number(searchParams.get('page')) - 1) * 100;
        return (history.get(n) ?? []).slice(start, start + 100);
      }
      if (suffix === '/comments' && method === 'POST') {
        const record = { body: body.body, user: bot };
        history.set(n, [...(history.get(n) ?? []), record]);
        messages.push([n, body.body]);
        events.push(['comment', n]);
      } else if (method === 'PATCH') {
        if (rejectClose?.(n)) throw new ApiError(403);
        events.push(['close', n, body.state_reason]);
      } else if (method === 'POST' && suffix === '/labels') {
        events.push(['label', n, body.labels[0]]);
      } else if (method !== 'DELETE' || suffix !== '/labels/wrap-queued') {
        assert.fail('unexpected issue operation');
      }
      return {};
    },
  };
  const git = {
    async refresh() { return head; },
    async readWraps() { return [...revisions.get(head)].map(([id, stats]) => ({ id, stats: json(stats) })); },
    async readWrapAt(revision, id) { return revisions.get(revision)?.get(id) ?? null; },
    async publicationWraps(target) {
      return [...revisions.get(target)].map(([id, stats]) => ({ id, stats: json(stats) }));
    },
    async store(id, stats, number, beforePush) {
      await beforePush?.();
      events.push(['store', id, number]);
      if (rejectPush?.(current, revisions.get(head))) return false;
      const files = new Map(revisions.get(head)).set(id, json(stats));
      if (additionalWrap) files.set(additionalWrap.id, json(additionalWrap.stats));
      head = rev(++current);
      revisions.set(head, files);
      return true;
    },
    async clean() { events.push(['clean']); },
  };
  const provider = {
    name: 'github',
    async resolveRepo(client, ref) { events.push(['resolve', ref]); return resolveRepo(ref, events, client); },
    async countCohort(_client, repo, year) { events.push(['count', repo.fullName]); return count(repo, year); },
    async fetchCohort() { events.push(['cohort']); return cohort(); },
    async fetchVeterans() { return []; },
  };
  return {
    events, messages, history, git, site, options: {
      config, site, git, provider, makeClient: () => ({ graphql: async () => ({ rateLimit: { remaining } }) }),
      now: () => time, sleep: async (ms) => { time += ms; }, log: (msg) => events.push(['log', msg]), runId: '100',
    },
  };
}

test('rejects invalid and private inputs without persisting or echoing them', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, '<RAW-INPUT>'), issue(2, 'Private', 'owner/private-scope')],
    resolveRepo: () => ({ ...repo, public: false }) });
  await runRequests(f.options);
  assert.deepEqual(f.events.filter(([op]) => op === 'resolve'), [['resolve', 'owner/private-scope']]);
  assert.deepEqual(f.events.filter(([op]) => op === 'close'), [['close', 1, 'not_planned'], ['close', 2, 'not_planned']]);
  assert.match(f.messages[1][1], /missing, inaccessible, or not public/i);
  assert.doesNotMatch(JSON.stringify(f.messages), /RAW-INPUT|RAW-TITLE|private-scope/);
  assert.deepEqual(await f.git.readWraps(), []);
});

test('paginates and counts only preceding requests before attempting any source lookup', async () => {
  const { runRequests } = await load();
  const capped = issue(4, 'Capped', undefined, 77);
  const recent = [...Array.from({ length: 100 }, (_, i) => issue(i + 100, 'Other')),
    ...[1, 2, 3].map((n) => issue(n, 'Earlier', undefined, 77)), capped];
  const f = fixture({ open: [capped], recent });
  await runRequests(f.options);
  assert.ok(f.events.some((event) => JSON.stringify(event) === '["page","all",2]'));
  assert.equal(f.events.some(([op]) => op === 'resolve'), false);
  assert.match(f.messages[0][1], /limit of 3/i);
});

test('processes the exempt author past the quota without skipping public-repo verification', async () => {
  const { runRequests } = await load();
  const author = 51410756;
  const open = [issue(4, 'Public wrap', 'owner/repo', author), issue(5, 'Private wrap', 'owner/private-scope', author)];
  const recent = [...[1, 2, 3].map((n) => issue(n, 'Earlier', undefined, author)), ...open];
  const f = fixture({ open, recent, resolveRepo: (ref) => ref.toLowerCase() === 'owner/repo' ? repo : { ...repo, public: false } });
  await runRequests(f.options);
  assert.deepEqual(f.events.filter(([op]) => op === 'store'), [['store', idFor('Public wrap'), 4]]);
  assert.match(f.messages.find(([n]) => n === 4)?.[1], /Your wrap is ready/);
  assert.match(f.messages.find(([n]) => n === 5)?.[1], /missing, inaccessible, or not public/i);
});

test('deduplicates aliases before building a canonical snapshot', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, 'New', 'owner/old\nOWNER/REPO')] });
  await runRequests(f.options);
  assert.deepEqual(f.events.filter(([op]) => op === 'count'), [['count', fullName]]);
  assert.equal(f.events.filter(([op]) => op === 'cohort').length, 1);
  const result = await f.git.readWrapAt(rev(2), idFor('New'));
  assert.deepEqual(result.meta.sources, [source]);
  assert.deepEqual(result.meta.repos, [fullName]);
  assert.equal(result.totals.prs, 5);
  assert.equal(result.totals.allPrs, 10);
});

test('one publication check deduplicates sources and blocks unverifiable non-exempt snapshots', async () => {
  const { runRequests } = await load();
  const good = [snapshot('One'), snapshot('Two')];
  const f = fixture({ wraps: good });
  await runRequests(f.options);
  assert.deepEqual(f.events.filter(([op]) => op === 'resolve'), [['resolve', fullName]]);
  const legacy = snapshot('Legacy');
  delete legacy.stats.meta.sources;
  const demo = snapshot('Demo');
  demo.stats.meta.demo = true;
  for (const candidate of [legacy, demo, snapshot('Different ID', [{ ...source, repositoryId: 'R_Replacement' }]),
    snapshot('Different branch', [{ ...source, defaultBranch: 'develop' }])]) {
    const unsafe = fixture({ wraps: [...good, candidate] });
    assert.deepEqual(await runRequests(unsafe.options), { publicationHalted: true });
    assert.equal(unsafe.events.some(([op]) => op === 'publish'), false);
  }
});

test('checks a sibling and an exact link for current identity before use', async () => {
  const { runRequests } = await load();
  for (const name of ['Exact', 'Sibling']) {
    let lookups = 0;
    const f = fixture({ open: [issue(1, name)], wraps: [snapshot('Exact')],
      resolveRepo: (_ref, _events, client) => !client.graphql || ++lookups === 1 ? repo : { ...repo, repositoryId: 'R_Replacement' } });
    await runRequests(f.options);
    assert.equal(f.events.some(([op]) => ['store', 'publish', 'cohort'].includes(op)), false);
    assert.match(f.messages[0][1], /missing, inaccessible, or not public/i);
  }
});

test('records only one trusted marker per run, ignores forgery, and fails on the third distinct deferral', async () => {
  const { runRequests } = await load();
  const deferred = issue(1, 'First');
  const forged = { user: { ...bot, id: 123 }, body: '<!-- wrap:queued:98 -->' };
  const f = fixture({ open: [issue(2, 'Second'), deferred], remaining: 0, comments: [[1, [forged]]] });
  for (const runId of ['100', '100', '101']) await runRequests({ ...f.options, runId });
  assert.equal(f.events.some(([op]) => op === 'close'), false);
  assert.equal(f.messages.filter(([, text]) => text.includes('retry automatically')).length, 1);
  assert.equal(f.history.get(1).length, 3);
  await runRequests({ ...f.options, runId: '102' });
  assert.deepEqual(f.events.filter(([op]) => op === 'close'), [['close', 1, 'not_planned']]);
  assert.equal(f.history.get(1).filter(({ body, user }) => user.id === bot.id && body.includes('<!-- wrap:queued:')).length, 3);
  assert.match(f.messages.find(([number]) => number === 2)?.[1] ?? '', /retry automatically/i);
  assert.equal(f.events.some(([op]) => ['store', 'publish', 'cohort'].includes(op)), false);
});

test('batches a sibling copy and exact reuse, waiting for the matching build before closing', async () => {
  const { runRequests } = await load();
  const original = snapshot('Original');
  const f = fixture({ open: [issue(2, 'New'), issue(1, 'Original')], wraps: [original],
    afterPost: (head, events) => {
      const last = { commit: head, status: 'built' };
      const builds = [{ commit: rev(1), status: 'built' }, { commit: head, status: 'building' }];
      return () => {
        const build = builds.shift() ?? last;
        events.push(['build', build.commit, build.status]);
        return build;
      };
    } });
  await runRequests(f.options);
  assert.deepEqual(f.events.filter(([op]) => op === 'publish'), [['publish', rev(2)]]);
  assert.deepEqual(await f.git.readWrapAt(rev(2), idFor('New')), {
    ...original.stats, meta: { ...original.stats.meta, name: 'New' },
  });
  assert.deepEqual(await f.git.readWrapAt(rev(2), original.id), original.stats);
  assert.equal(f.events.some(([op]) => op === 'cohort'), false);
  const built = f.events.findIndex(([op, revision, status]) => op === 'build' && revision === rev(2) && status === 'built');
  assert.ok(built >= 0);
  assert.deepEqual(f.events.slice(built).filter(([op]) => op === 'close'), [
    ['close', 1, 'completed'], ['close', 2, 'completed'],
  ]);
  assert.equal(f.messages.some(([, body]) => /delayed/i.test(body)), false);
});

test('rebuilds an out-of-bounds exact snapshot that arrives after startup verification', async () => {
  const { runRequests } = await load();
  const invalid = snapshot('Original');
  invalid.stats.totals.allPrs = 4001;
  const f = fixture({ open: [issue(1, 'Original')], remoteWraps: [invalid], advanceOnOpen: true });

  await runRequests(f.options);

  assert.ok(f.events.some(([op]) => op === 'cohort'));
  assert.deepEqual(f.events.filter(([op]) => op === 'publish'), [['publish', rev(3)]]);
  assert.equal((await f.git.readWrapAt(rev(3), invalid.id)).totals.allPrs, 10);
  assert.match(f.messages[0]?.[1] ?? '', /your wrap is ready/i);
});

test('does not copy an out-of-bounds sibling when preflight rejects the rebuild', async () => {
  const { runRequests } = await load();
  const invalid = snapshot('Original');
  invalid.stats.totals.allPrs = 9;
  const f = fixture({ open: [issue(1, 'New')], remoteWraps: [invalid], advanceOnOpen: true, count: () => 9 });

  await runRequests(f.options);

  assert.match(f.messages[0]?.[1] ?? '', /not enough activity/i);
  assert.deepEqual(f.events.filter(([op]) => op === 'close'), [['close', 1, 'not_planned']]);
  assert.equal(f.events.some(([op]) => ['cohort', 'store', 'publish'].includes(op)), false);
});

test('does not describe unbuilt output as published, even when an older wrap is already served', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, 'Original'), issue(2, 'New')], wraps: [snapshot('Original')],
    afterPost: (head) => ({ commit: head, status: 'errored' }) });
  await runRequests(f.options);
  assert.match(f.messages[0][1], /your wrap is ready/i);
  assert.match(f.messages[1][1], /publishing is delayed/i);
  assert.doesNotMatch(f.messages[1][1], /your wrap is ready/i);
  assert.deepEqual(f.events.filter(([op]) => op === 'close'), [['close', 1, 'completed'], ['close', 2, 'completed']]);
});

test('heals an errored revision and waits for its replacement without posting twice', async () => {
  const { runRequests } = await load();
  const errored = { commit: rev(1), status: 'errored', url: 'https://api.github.com/build/1' };
  const f = fixture({ open: [issue(1, 'Existing')], wraps: [snapshot('Existing')], initialBuild: errored,
    afterPost: (head, events) => {
      const last = { commit: head, status: 'built', url: 'https://api.github.com/build/2' };
      const builds = [errored, errored];
      return () => {
        const build = builds.shift() ?? last;
        events.push(['build', build.commit, build.status]);
        return build;
      };
    } });
  await runRequests(f.options);
  assert.deepEqual(f.events.filter(([op]) => op === 'publish'), [['publish', rev(1)]]);
  assert.match(f.messages[0][1], /your wrap is ready/i);
});

test('does not start a duplicate build for an already-running main revision', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, 'Existing')], wraps: [snapshot('Existing')],
    initialBuild: () => ({ commit: rev(1), status: 'building' }), buildHistory: [] });
  await runRequests(f.options);
  assert.equal(f.events.some(([op]) => op === 'publish'), false);
  assert.match(f.messages[0][1], /publishing is delayed/i);
});

test('startup refuses to publish an earlier pushed wrap with changed identity or missing provenance', async () => {
  const { runRequests } = await load();
  for (const candidate of [snapshot('Pushed'), snapshot('Pushed', [])]) {
    const f = fixture({ remoteWraps: [candidate], resolveRepo: () => ({ ...repo, repositoryId: 'R_Replacement' }) });
    await runRequests(f.options);
    assert.equal(f.events.some(([op]) => op === 'publish'), false);
    assert.ok(f.events.some(([op, msg]) => op === 'log' && /publication halted/i.test(msg)));
  }
});

for (const [total, status] of [[9, 'errored'], [4001, 'built'], [undefined, 'errored'], ['10', 'errored']]) {
  test(`startup blocks hosted exact total ${JSON.stringify(total)} when build status is ${status}`, async () => {
    const { runRequests } = await load();
    const invalid = snapshot('Pushed');
    invalid.stats.totals.allPrs = total;
    const f = fixture({ open: [issue(1, 'Pushed')], remoteWraps: [invalid], initialBuild: { commit: rev(2), status } });

    assert.deepEqual(await runRequests(f.options), { publicationHalted: true });
    assert.equal(f.events.some(([op]) => ['publish', 'store', 'close'].includes(op)), false);
    assert.deepEqual(f.messages, []);
  });
}

test('rechecks after staging and before the push, not only before writing', async () => {
  const { runRequests } = await load();
  for (const [failAt, attempted] of [[3, 0], [5, 1]]) {
    let lookups = 0;
    const f = fixture({ open: [issue(1, 'New')], wraps: [snapshot('Original')], rejectPush: () => true,
      resolveRepo: (_ref, _events, client) => !client.graphql || ++lookups < failAt ? repo : { ...repo, public: false } });
    await runRequests(f.options);
    assert.equal(f.events.filter(([op]) => op === 'store').length, attempted);
    assert.equal(f.events.some(([op]) => op === 'publish'), false);
    assert.match(f.messages[0][1], /missing, inaccessible, or not public/i);
  }
});

test('halts readiness when an unpublished snapshot loses verification during the Pages build', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, 'New')], wraps: [snapshot('Original')],
    resolveRepo: (_ref, events) => events.some(([op]) => op === 'publish') ? { ...repo, public: false } : repo });
  await runRequests(f.options);
  assert.deepEqual(f.events.filter(([op]) => op === 'publish'), [['publish', rev(2)]]);
  assert.ok(f.events.some(([op, msg]) => op === 'log' && /publication halted/i.test(msg)));
  assert.doesNotMatch(JSON.stringify(f.messages), /your wrap is ready/i);
});

test('a later run still rejects the snapshot when an already-started Pages build finished', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, 'New')], wraps: [snapshot('Original')],
    resolveRepo: (_ref, events) => events.some(([op]) => op === 'publish') ? { ...repo, public: false } : repo });
  assert.deepEqual(await runRequests(f.options), { publicationHalted: true });
  const secondRun = f.events.length;
  assert.deepEqual(await runRequests({ ...f.options, runId: '101' }), { publicationHalted: true });
  assert.ok(f.events.slice(secondRun).some(([op, msg]) => op === 'log' && /publication halted/i.test(msg)));
  assert.deepEqual(f.events.filter(([op]) => op === 'publish'), [['publish', rev(2)]]);
  assert.equal(f.messages.length, 0);
});

test('batch verification includes unpublished snapshots outside the ready queue', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, 'New')], wraps: [snapshot('Original')],
    additionalWrap: snapshot('Unknown', []) });
  await runRequests(f.options);
  assert.equal(f.events.filter(([op]) => op === 'store').length, 1);
  assert.equal(f.events.some(([op]) => op === 'publish' || op === 'close'), false);
  assert.ok(f.events.some(([op, msg]) => op === 'log' && /publication halted/i.test(msg)));
});

test('a newer successful deployment with no snapshot supersedes older positive evidence', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, 'Original'), issue(2, 'New')], wraps: [snapshot('Original')],
    afterPost: () => ({ commit: rev(3), status: 'built' }) });
  await runRequests(f.options);
  assert.doesNotMatch(JSON.stringify(f.messages), /your wrap is ready/i);
  assert.match(f.messages[0][1], /publishing is delayed/i);
});

test('refreshes successful history when a queued build hides a newer successful deployment', async () => {
  const { runRequests } = await load();
  const queued = { commit: rev(4), status: 'queued' };
  const f = fixture({ open: [issue(1, 'New')], wraps: [snapshot('Original')],
    afterPost: (head) => {
      let first = true;
      return () => {
        if (!first) return queued;
        first = false;
        return { commit: head, status: 'built' };
      };
    },
    buildHistory: [queued, { commit: rev(3), status: 'built' }, { commit: rev(2), status: 'built' }],
  });
  await runRequests(f.options);
  assert.match(f.messages[0]?.[1] ?? '', /publishing is delayed/i);
  assert.ok(f.events.some(([op]) => op === 'history'));
});

test('startup retains the last deployed snapshot while a newer build is pending', async () => {
  const { runRequests } = await load();
  const existing = snapshot('Original');
  const f = fixture({ open: [issue(1, 'Original')], wraps: [existing], remoteWraps: [existing],
    initialBuild: { commit: rev(2), status: 'building' } });
  await runRequests(f.options);
  assert.equal(f.events.some(([op]) => op === 'publish'), false);
  assert.match(f.messages[0][1], /your wrap is ready/i);
});

test('reconciles an unfinished third deferral before any repository lookup', async () => {
  const { runRequests } = await load();
  const records = ['97', '98', '99'].map((run) => ({ user: bot, body: `<!-- wrap:queued:${run} -->` }));
  let block = true;
  const f = fixture({ open: [issue(1, 'Waiting')], comments: [[1, records]], rejectClose: () => block });
  await runRequests(f.options);
  block = false;
  await runRequests({ ...f.options, runId: '101' });
  assert.equal(f.events.some(([op]) => op === 'resolve'), false);
  assert.deepEqual(f.events.filter(([op]) => op === 'close'), [['close', 1, 'not_planned']]);
  assert.equal(f.messages.filter(([, body]) => /limits kept getting in the way/i.test(body)).length, 1);
});

test('a concurrent push cannot overwrite a different identity at the output path', async () => {
  const { runRequests } = await load();
  const replacement = snapshot('New', [{ ...source, repositoryId: 'R_Replacement' }]);
  const f = fixture({ open: [issue(1, 'New')], rejectPush: (_revision, files) => {
    files.set(replacement.id, replacement.stats);
    return true;
  } });
  await runRequests(f.options);
  assert.equal(f.events.filter(([op]) => op === 'store').length, 1);
  assert.deepEqual(await f.git.readWrapAt(rev(1), replacement.id), replacement.stats);
  assert.deepEqual(f.events.filter(([op]) => op === 'close'), [['close', 1, 'not_planned']]);
});

test('stops trying to push after three attempts and leaves unrelated wraps in place', async () => {
  const { runRequests } = await load();
  const existing = snapshot('Original');
  const f = fixture({ open: [issue(1, 'New')], wraps: [existing], rejectPush: () => true });
  await runRequests(f.options);
  assert.deepEqual(f.events.filter(([op]) => op === 'store'), Array(3).fill(['store', idFor('New'), 1]));
  assert.deepEqual(await f.git.readWraps(), [existing]);
  assert.match(f.messages[0][1], /https:\/\/github\.com\/Owner\/site\/actions\/runs\/100/);
});

test('checkout writes and cleans only the requested tracked output and never force-pushes', async (t) => {
  const { createWrapCheckout } = await load();
  const cwd = resolve(`processor-test-${randomUUID()}`);
  mkdirSync(cwd);
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const localGit = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  localGit('init', '-q', '-b', 'main');
  localGit('config', 'user.name', 'Fixture');
  localGit('config', 'user.email', 'fixture@example.com');
  const ignored = `${idFor('Ignored')}.json`;
  writeFileSync(join(cwd, '.gitignore'), `data/wraps/${ignored}\n`);
  localGit('add', '--', '.gitignore');
  localGit('commit', '-qm', 'Fixture');
  const base = localGit('rev-parse', 'HEAD').trim();
  const output = snapshot('Output');
  const path = `data/wraps/${output.id}.json`;
  const pushes = [];
  let rejectCommit = true;
  const git = createWrapCheckout(cwd, (...args) => {
    if (args[0] === 'fetch') return localGit('fetch', '--no-tags', '.', 'refs/heads/main');
    if (args[0] === 'push') { pushes.push(args); return ''; }
    if (args.includes('commit') && rejectCommit) throw new Error('Rejected fixture commit');
    return localGit(...args);
  });
  assert.equal(git.refresh(), base);
  await assert.rejects(async () => git.store(output.id, output.stats, 7, async () => {}), /Rejected fixture commit/);
  git.clean();
  assert.equal(localGit('status', '--porcelain'), '');
  mkdirSync(join(cwd, 'data', 'wraps'), { recursive: true });
  writeFileSync(join(cwd, 'data', 'wraps', ignored), '{}');
  assert.deepEqual(git.readWraps(), []);
  rejectCommit = false;
  assert.equal(await git.store(output.id, output.stats, 7, async () => {}), true);
  assert.deepEqual(pushes, [['push', 'origin', 'HEAD:refs/heads/main']]);
  assert.equal(localGit('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim(), path);
  const committed = localGit('rev-parse', 'HEAD').trim();
  assert.deepEqual(git.readWrapAt(committed, output.id), output.stats);
  assert.deepEqual(git.publicationWraps(base), []);
  assert.deepEqual(git.publicationWraps(committed), [output]);
  assert.equal(localGit('status', '--porcelain'), '');

  const migrated = 'prs-2026-04fe4d90.json';
  const migratedPath = join(cwd, 'data', 'wraps', migrated);
  const migratedUrl = new URL(`../data/wraps/${migrated}`, import.meta.url);
  writeFileSync(migratedPath, readFileSync(migratedUrl));
  localGit('add', '--', migratedPath);
  localGit('commit', '-qm', 'Migrated fixture');
  assert.deepEqual(git.publicationWraps(localGit('rev-parse', 'HEAD').trim()), [output]);
  writeFileSync(migratedPath, '{}');
  localGit('add', '--', migratedPath);
  localGit('commit', '-qm', 'Modified migration fixture');
  assert.deepEqual(git.publicationWraps(localGit('rev-parse', 'HEAD').trim()), [output, { id: migrated.slice(0, -5), stats: {} }]);
});

test('only the exact tracked demo blob is exempt from publication provenance checks', async (t) => {
  const { createWrapCheckout } = await load();
  const cwd = resolve(`processor-test-${randomUUID()}`);
  const path = join(cwd, 'data', 'wraps', 'demo.json');
  mkdirSync(join(cwd, 'data', 'wraps'), { recursive: true });
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const localGit = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  localGit('init', '-q', '-b', 'main');
  localGit('config', 'user.name', 'Fixture');
  localGit('config', 'user.email', 'fixture@example.com');
  localGit('config', 'core.autocrlf', 'true');
  const demo = readFileSync(new URL('../data/wraps/demo.json', import.meta.url), 'utf8').replace(/\r?\n/g, '\r\n');
  const commitDemo = (content) => {
    writeFileSync(path, content);
    localGit('add', '--', 'data/wraps/demo.json');
    localGit('commit', '-qm', 'Demo fixture');
    return localGit('rev-parse', 'HEAD').trim();
  };
  const git = createWrapCheckout(cwd, localGit);
  assert.deepEqual(git.publicationWraps(commitDemo(demo)), []);
  assert.throws(() => git.publicationWraps(commitDemo(`${demo} `)), /Invalid wrap id/i);
});

test('keeps hard bounds separate from rate deferral and safely handles Pages permissions', async () => {
  const { runRequests } = await load();
  const f = fixture({ open: [issue(1, 'Too Big')], count: () => { throw new TooBigError('RAW-ERROR'); } });
  await runRequests(f.options);
  assert.match(f.messages[0][1], /too big to wrap/i);
  assert.doesNotMatch(JSON.stringify(f.messages), /RAW-ERROR|queued/i);
  const deferred = fixture({ open: [issue(1, 'Deferred')], count: () => { throw new DeferError('RAW-ERROR'); } });
  await runRequests(deferred.options);
  assert.match(deferred.messages[0][1], /retry automatically/i);
  const blocked = fixture({ open: [issue(1, 'Existing')], wraps: [snapshot('Existing')], buildHistory: [], initialBuild: () => {
    throw new ApiError(403, 'RAW-ERROR');
  } });
  await runRequests(blocked.options);
  assert.ok(blocked.events.some(([op, msg]) => op === 'log' && /Pages.*permission/i.test(msg)));
  assert.match(blocked.messages[0][1], /publishing is delayed/i);
  assert.doesNotMatch(JSON.stringify(blocked.events), /RAW-ERROR/);
});

test('reserves GraphQL headroom for veteran verification as well as the preflight buffer', async () => {
  const { runRequests } = await load();
  // 400 PRs and one repo: estimate 48, base buffer 100, up to 150 veteran verifications.
  const f = fixture({ open: [issue(1, 'Deferred')], remaining: 297, count: () => 400 });
  await runRequests(f.options);
  assert.match(f.messages[0][1], /retry automatically/i);
  assert.equal(f.events.some(([op]) => ['cohort', 'store', 'publish'].includes(op)), false);
});

for (const [preflight, actual, diagnostic] of [
  [10, 9, /not enough activity/i],
  [4000, 4001, /too big to wrap/i],
]) {
  test(`rejects a fetched cohort of ${actual} including bots after a preflight count of ${preflight}`, async () => {
    const { runRequests } = await load();
    const f = fixture({ open: [issue(1, 'Drift')], count: () => preflight, cohort: () => cohortOf(actual) });
    await runRequests(f.options);
    assert.ok(f.events.some(([op]) => op === 'cohort'));
    assert.match(f.messages[0]?.[1] ?? '', diagnostic);
    assert.doesNotMatch(JSON.stringify(f.messages), /RAW-COHORT-PR|\?w=/);
    assert.equal(f.events.some(([op]) => op === 'store' || op === 'publish'), false);
    assert.deepEqual(f.events.filter(([op]) => op === 'close'), [['close', 1, 'not_planned']]);
  });
}

test('entrypoint denies a developer checkout without contacting git or exposing configuration', () => {
  const entrypoint = fileURLToPath(new URL('../scripts/process-requests.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [entrypoint], {
    env: { ...process.env, GITHUB_ACTIONS: 'false', GITHUB_TOKEN: 'RAW-CREDENTIAL' }, encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /trusted GitHub Actions checkout/i);
  assert.doesNotMatch(result.stderr, /RAW-CREDENTIAL/);
});

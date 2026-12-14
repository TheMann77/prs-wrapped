import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { ApiError, DeferError, TooBigError, createClient, defaultToken } from '../scripts/providers/github.mjs';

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

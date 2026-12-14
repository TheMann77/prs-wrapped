import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseRepoRef, validateRequest } from '../assets/shared/validate.js';
import { shortRepoLabels } from '../assets/shared/labels.js';
import {
  parseIssueBody, slug, wrapId, capExceeded, reuseDecision, findReusable,
  estimateCost, monthWindows, splitWindow, classifyRateLimit,
} from '../scripts/requests.mjs';

const NOW = new Date('2026-01-01T00:00:00Z');
const valid = { name: 'Team', repos: ['a/b'], year: 2026 };

test('normaliseRepoRef accepts owner/name and GitHub URLs with suffixes', () => {
  assert.deepEqual(normaliseRepoRef('communitiesuk/prsdb-webapp'), { ref: 'communitiesuk/prsdb-webapp' });
  assert.deepEqual(normaliseRepoRef(' https://github.com/NodeJS/Node/pulls?state=open#top '), { ref: 'NodeJS/Node' });
  assert.deepEqual(normaliseRepoRef('http://www.github.com/a-b/c.d_e?tab=readme'), { ref: 'a-b/c.d_e' });
});

test('normaliseRepoRef removes a trailing .git', () => {
  for (const [input, ref] of [['github.com/a/b.git', 'a/b'], ['a/B.GIT', 'a/B']]) {
    const result = normaliseRepoRef(input);
    assert.deepEqual(result, { ref });
    assert.deepEqual(normaliseRepoRef(result.ref), result);
  }
});

test('normaliseRepoRef rejects ambiguous repeated .git suffixes', () => {
  const format = normaliseRepoRef('not a repo').error;
  for (const input of ['a/b.git.git', 'https://github.com/a/b.GIT.git/pulls']) {
    assert.deepEqual(normaliseRepoRef(input), { error: format }, input);
  }
});

test('normaliseRepoRef uses generic guidance for URI schemes and malformed provider paths', () => {
  const format = normaliseRepoRef('not a repo').error;
  for (const input of [
    'mailto:private@example.com',
    'urn:example:private/project',
    'file:/private/project',
    'ftp://private.example/team/project',
    'gitlab:group',
    'gitlab:group//project',
  ]) {
    assert.deepEqual(normaliseRepoRef(input), { error: format }, input);
  }
});

test('normaliseRepoRef gives different guidance for provider prefixes and invalid references', () => {
  const provider = normaliseRepoRef('gitlab:group/project').error;
  assert.match(provider, /provider.*not supported/i);
  assert.equal(normaliseRepoRef('GitLab:group_name/subgroup/project.git').error, provider);
  assert.equal(normaliseRepoRef('bitbucket:team/project').error, provider);

  const format = normaliseRepoRef('not a repo').error;
  assert.match(format, /owner\/name/);
  assert.notEqual(format, provider);
  for (const input of [
    'https://gitlab.com/group/project',
    'https://octocat@github.com/octocat/Hello-World',
    'https:/github.com/octocat/Hello-World',
    'owner_only',
    'with_underscore/repo',
    'owner/répo',
    'owner/repo name',
    'owner/repo/wiki',
    'owner/.',
    'owner/..',
    'github.com/owner/.',
    'https://github.com/owner/../repo',
    'owner/...git',
  ]) {
    assert.deepEqual(normaliseRepoRef(input), { error: format }, input);
  }
});

test('validateRequest skips blank slots and keeps distinct refs in input order', () => {
  assert.deepEqual(validateRequest({
    name: ' Équipe & Co. 2 ',
    repos: ['A/B', 'https://github.com/a/b.git', '', 'c/d', '  ', 'e/f', 'g/h', 'i/j'],
    year: ' 2026 ',
  }, NOW), {
    ok: true, errors: [], value: { name: 'Équipe & Co. 2', repos: ['A/B', 'c/d', 'e/f', 'g/h', 'i/j'], year: 2026 },
  });
});

test('validateRequest requires one to five distinct repo refs', () => {
  for (const repos of [['', '  '], ['a/1', 'a/2', 'a/3', 'a/4', 'a/5', 'a/6']]) {
    const result = validateRequest({ ...valid, repos }, NOW);
    assert.equal(result.ok, false);
    assert.equal(result.value, null);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /1.*5.*repositories/);
  }
});

test('validateRequest accepts years from 2008 through the current UTC year', () => {
  for (const year of [2008, 2026]) {
    assert.deepEqual(validateRequest({ ...valid, year }, NOW), {
      ok: true, errors: [], value: { ...valid, year },
    });
  }
  for (const year of [2007, 2027, 2026.5, '2.026e3', '0x7ea', '02026']) {
    const result = validateRequest({ ...valid, year }, NOW);
    assert.equal(result.ok, false, String(year));
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /2008.*2026/);
  }
});

test('validateRequest accepts allowed Unicode names through 30 characters', () => {
  for (const name of ["Équipe d'Ü & Co._-2", '𐐀'.repeat(30)]) {
    assert.equal(validateRequest({ ...valid, name }, NOW).value?.name, name);
  }
  const result = validateRequest({ ...valid, name: '𐐀'.repeat(31) }, NOW);
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /name.*30/i);
});

test('validateRequest reports all field errors without echoing submitted data', () => {
  const name = 'Private team!';
  const repo = 'gitlab:private/project';
  const year = 'last year';
  const result = validateRequest({ name, repos: ['a/b', repo], year }, NOW);
  assert.equal(result.ok, false);
  assert.equal(result.value, null);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors.join('\n'), /name/i);
  assert.match(result.errors.join('\n'), /provider/i);
  assert.match(result.errors.join('\n'), /year/i);
  for (const input of [name, repo, 'gitlab', 'private/project', year]) {
    assert.ok(!result.errors.join('\n').includes(input));
  }
});

test('shortRepoLabels strips the PRS prefix and keeps canonical keys in input order', () => {
  const repos = ['communitiesuk/prsdb-webapp', 'communitiesuk/prsdb-infra'];
  const labels = shortRepoLabels(repos);
  assert.ok(labels instanceof Map);
  assert.deepEqual([...labels], [
    ['communitiesuk/prsdb-webapp', 'webapp'],
    ['communitiesuk/prsdb-infra', 'infra'],
  ]);
});

test('shortRepoLabels uses basenames for three distinct repos without a shared prefix', () => {
  assert.deepEqual([...shortRepoLabels(['acme/web', 'acme/api', 'acme/infra']).values()], [
    'web', 'api', 'infra',
  ]);
});

test('shortRepoLabels keeps every full name if basenames collide ignoring case', () => {
  const repos = ['Alice/team-API', 'bob/team-api', 'carol/team-web'];
  assert.deepEqual([...shortRepoLabels(repos)], repos.map((repo) => [repo, repo]));
});

test('shortRepoLabels does not strip an entire shorter basename', () => {
  assert.deepEqual([...shortRepoLabels(['x/prsdb', 'x/prsdb-infra']).values()], ['prsdb', 'prsdb-infra']);
  assert.deepEqual([...shortRepoLabels(['x/my-app', 'x/my-app-api']).values()], ['app', 'app-api']);
});

test('shortRepoLabels strips the longest shared prefix on hyphen boundaries', () => {
  assert.deepEqual([...shortRepoLabels(['x/my-app-web', 'x/my-app-webhook-v2']).values()], [
    'web', 'webhook-v2',
  ]);
});

test('shortRepoLabels keeps an untrimmed basename for a single repo', () => {
  assert.deepEqual(shortRepoLabels(['Solo/thing-one']), new Map([['Solo/thing-one', 'thing-one']]));
});

test('shortRepoLabels returns an empty Map for an empty list', () => {
  assert.deepEqual(shortRepoLabels([]), new Map());
});

test('shortRepoLabels does not strip a trailing hyphen if that would leave an empty label', () => {
  assert.deepEqual([...shortRepoLabels(['x/my-app-', 'x/my-app-api']).values()], ['app-', 'app-api']);
});

test('parseIssueBody reads known headings case-insensitively and preserves repository lines', () => {
  const body = [
    'Intro', '### wRaP NaMe', '', ' Team ', '', '### Repositories', '',
    ' o/web ', '', 'not a repo', ' https://github.com/o/api ', '',
    '### Notes', 'Ignore this', '### yEaR', '', ' 2026 ',
  ].join('\r\n');
  assert.deepEqual(parseIssueBody(body), {
    name: 'Team', repos: ['o/web', 'not a repo', 'https://github.com/o/api'], year: '2026',
  });
});

test('parseIssueBody defaults missing and unanswered sections and ignores unknown headings', () => {
  const empty = { name: '', repos: [], year: '' };
  assert.deepEqual(parseIssueBody(null), empty);
  assert.deepEqual(parseIssueBody('### Wrap name\n\n_No response_\n### Repositories\n\n_No response_\n### constructor\nignored'), empty);
});

test('parseIssueBody rejects repeated known headings without reporting their contents', () => {
  const body = '### Wrap name\nPrivate Team\n### Repositories\no/web\n### Year\n2026\n### WRAP NAME\nOther Team';
  const parsed = parseIssueBody(body);
  assert.match(parsed.error, /duplicate/i);
  assert.equal(validateRequest(parsed, NOW).ok, false);
  assert.doesNotMatch(JSON.stringify(parsed), /Private Team|Other Team/);
});

test('wrapId is stable across name whitespace, case and repo order but changes with the name', () => {
  const id = 'team-co-2026-1adc0652';
  assert.equal(wrapId(' Team & Co ', ['O/Web', 'o/api'], 2026), id);
  assert.equal(wrapId('team & co', ['O/API', 'o/web'], 2026), id);
  assert.notEqual(wrapId('Team B', ['o/api', 'o/web'], 2026), id);
});

test('wrapId does not change when aliases resolve to the same canonical repository', () => {
  const id = wrapId('Team', ['o/api', 'o/web'], 2026);
  assert.equal(wrapId('Team', ['O/Web', 'o/api', 'o/web'], 2026), id);
});

test('wrap slugs are hyphen-safe and bounded and fall back for names without ASCII alphanumerics', () => {
  assert.equal(slug(`${'X'.repeat(29)} & z`), 'x'.repeat(29));
  assert.equal(slug('資料'), 'wrap');
  const id = wrapId('X'.repeat(200), ['o/web'], 2026);
  assert.match(id, /^x{30}-2026-[a-f0-9]{8}$/);
  assert.ok(id.length <= 80);
});

const issueAt = (number, created_at, user = { login: 'Amy' }) => ({ number, created_at, user });
const recentAt = '2026-12-14T09:00:00Z';

test('capExceeded counts only earlier issues in the rolling 24-hour window regardless of input order', () => {
  const current = issueAt(7, recentAt);
  const before = [
    issueAt(8, recentAt), // Later on tie.
    issueAt(1, '2026-12-13T08:00:00Z'),
    issueAt(2, '2026-12-13T09:00:00Z'), // Exactly 24 hours earlier.
    issueAt(4, '2026-12-14T10:00:00+01:00'), // Same instant, earlier number.
    issueAt(3, '2026-12-14T08:00:00Z'),
    issueAt(6, '2026-12-14T09:00:01Z'),
    current,
  ];
  assert.equal(capExceeded(current, before), false);
  assert.equal(capExceeded(current, [...before, issueAt(5, recentAt, { login: 'aMY' })]), true);
});

test('capExceeded prefers stable author IDs, ignores pull requests, and does not equate missing logins', () => {
  const current = issueAt(7, recentAt, { id: 12, login: 'NewLogin' });
  const sameAuthor = [1, 2, 3].map((n) => issueAt(n, recentAt, { id: 12, login: 'OldLogin' }));
  const unrelated = [
    { ...issueAt(4, recentAt, current.user), pull_request: {} },
    issueAt(5, recentAt, { id: 13, login: 'NewLogin' }),
  ];
  assert.equal(capExceeded(current, [...sameAuthor.slice(1), ...unrelated]), false);
  assert.equal(capExceeded(current, [...sameAuthor, ...unrelated]), true);
  assert.equal(capExceeded(issueAt(7, recentAt, {}), [1, 2, 3].map((n) => issueAt(n, recentAt, {}))), false);
});

test('only the exempt GitHub account ID skips the cap, regardless of login', () => {
  const overCap = (author) => capExceeded(issueAt(4, recentAt, author),
    [1, 2, 3].map((n) => issueAt(n, recentAt, author)));
  assert.equal(overCap({ id: 51410756, login: 'RenamedMaintainer' }), false);
  assert.equal(overCap({ id: 77, login: 'TheMann77' }), true);
  assert.equal(overCap({ login: 'TheMann77' }), true);
});

test('reuseDecision distinguishes final, fresh and stale at the UTC and age boundaries', () => {
  const now = new Date('2027-03-01T00:00:00Z');
  assert.equal(reuseDecision({ year: 2026, generatedAt: '2027-01-08T00:00:01Z' }, now), 'final');
  assert.equal(reuseDecision({ year: 2026, generatedAt: '2027-01-08T00:00:00Z' }, now), 'stale');
  assert.equal(reuseDecision({ year: 2027, generatedAt: '2027-02-22T00:00:01Z' }, now), 'fresh');
  assert.equal(reuseDecision({ year: 2027, generatedAt: '2027-02-22T00:00:00Z' }, now), 'stale');
});

test('reuseDecision will not reuse absent, invalid or future generation timestamps', () => {
  const now = new Date('2027-03-01T00:00:00Z');
  assert.equal(reuseDecision(undefined, now), null);
  assert.equal(reuseDecision({ year: 2026, generatedAt: 'unknown' }, now), 'stale');
  assert.equal(reuseDecision({ year: 2026, generatedAt: '2027-02-29T00:00:00Z' }, now), 'stale');
  assert.equal(reuseDecision({ year: 2026, generatedAt: '2027-03-02T00:00:00Z' }, now), 'stale');
});

test('findReusable prefers a matching same wrap and only reuses usable non-demo cohort data', () => {
  const now = new Date('2027-03-01T00:00:00Z');
  const wrap = (id, meta = {}) => ({
    id, stats: { meta: { repos: ['o/web', 'o/api'], year: 2027, generatedAt: '2027-02-25T00:00:00Z', ...meta } },
  });
  const sibling = wrap('sibling');
  const same = wrap('target');
  const request = { id: 'target', year: 2027, fullNames: ['O/API', 'O/Web'] };
  assert.deepEqual(findReusable([sibling, same], request, now), { kind: 'same', wrap: same });

  const unusable = [
    wrap('demo'), wrap('sample', { demo: true }), wrap('target', { repos: ['o/other'] }),
    wrap('wrong-year', { year: 2026 }), wrap('stale', { generatedAt: '2027-02-01T00:00:00Z' }),
  ];
  assert.deepEqual(findReusable([...unusable, sibling], request, now), { kind: 'sibling', wrap: sibling });
  assert.equal(findReusable(unusable, request, now), null);
  assert.equal(findReusable([wrap('target', { year: 2026 })], request, now), null);
  assert.equal(findReusable([wrap('target', { demo: true })], request, now), null);
});

test('findReusable matches the distinct canonical repositories on both sides', () => {
  const now = new Date('2027-03-01T00:00:00Z');
  const wrap = {
    id: 'target',
    stats: { meta: { repos: ['O/Web', 'o/api', 'o/web'], year: 2027, generatedAt: '2027-02-25T00:00:00Z' } },
  };
  const request = { id: 'target', year: 2027, fullNames: ['o/web', 'O/API'] };
  assert.deepEqual(findReusable([wrap], request, now), { kind: 'same', wrap });
  const sibling = { ...wrap, id: 'sibling', stats: { meta: { ...wrap.stats.meta, repos: request.fullNames } } };
  assert.deepEqual(findReusable([sibling], { ...request, fullNames: wrap.stats.meta.repos }, now), {
    kind: 'sibling', wrap: sibling,
  });
});

test('estimateCost rounds page counts up before adding per-repository and fixed costs', () => {
  assert.equal(estimateCost(1560, 2), 107);
  assert.equal(estimateCost(50, 1), 34);
});

test('monthWindows uses inclusive UTC dates including leap day', () => {
  const leap = monthWindows(2024);
  assert.equal(leap.length, 12);
  assert.deepEqual(leap[0], { from: '2024-01-01', to: '2024-01-31' });
  assert.deepEqual(leap[1], { from: '2024-02-01', to: '2024-02-29' });
  assert.deepEqual(leap[11], { from: '2024-12-01', to: '2024-12-31' });
  assert.deepEqual(monthWindows(2026)[1], { from: '2026-02-01', to: '2026-02-28' });
});

test('splitWindow partitions odd and even inclusive date ranges without gaps or overlap', () => {
  assert.deepEqual(splitWindow({ from: '2024-02-01', to: '2024-02-29' }), [
    { from: '2024-02-01', to: '2024-02-15' }, { from: '2024-02-16', to: '2024-02-29' },
  ]);
  assert.deepEqual(splitWindow({ from: '2026-01-31', to: '2026-02-01' }), [
    { from: '2026-01-31', to: '2026-01-31' }, { from: '2026-02-01', to: '2026-02-01' },
  ]);
  assert.equal(splitWindow({ from: '2026-02-01', to: '2026-02-01' }), null);
});

const rateNow = Date.parse('2026-02-01T00:00:00Z');
const rateLimit = (status, body, headers, attempt) => (
  classifyRateLimit({ status, body, headers: new Headers(headers) }, { now: rateNow, attempt })
);

test('classifyRateLimit uses the primary reset plus five seconds for HTTP and GraphQL limits', () => {
  const headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(rateNow / 1000 + 60) };
  assert.deepEqual(rateLimit(403, {}, headers), { kind: 'primary', waitMs: 65_000 });
  assert.deepEqual(rateLimit(429, {}, headers), { kind: 'primary', waitMs: 65_000 });
  const gql = { errors: [{ type: 'RATE_LIMITED' }] };
  assert.deepEqual(rateLimit(200, gql, { 'x-ratelimit-reset': String(rateNow / 1000) }), { kind: 'primary', waitMs: 5_000 });
});

test('explicit secondary errors take precedence over primary rate limit indicators', () => {
  const message = 'You have exceeded a secondary rate limit.';
  const restHeaders = { 'x-ratelimit-remaining': '0', 'retry-after': '30' };
  assert.deepEqual(rateLimit(403, { message }, restHeaders), { kind: 'secondary', waitMs: 30_000 });
  assert.deepEqual(rateLimit(429, { errors: [{ message }] }, restHeaders), { kind: 'secondary', waitMs: 30_000 });
  const gql = { errors: [{ type: 'RATE_LIMITED', message }] };
  assert.deepEqual(rateLimit(200, gql, {}, 2), { kind: 'secondary', waitMs: 240_000 });
});

test('classifyRateLimit ignores HTTP 200 top-level messages and uses GraphQL errors', () => {
  const message = 'You have exceeded a secondary rate limit.';
  assert.equal(rateLimit(200, { message }), null);
  assert.deepEqual(
    rateLimit(200, { message, errors: [{ type: 'RATE_LIMITED' }] }, { 'retry-after': '30' }),
    { kind: 'primary', waitMs: 30_000 },
  );
});

test('generic 429 uses valid Retry-After seconds or HTTP dates and caps fallback backoff', () => {
  assert.deepEqual(rateLimit(429, {}, { 'retry-after': '0' }), { kind: 'secondary', waitMs: 0 });
  const date = new Date(rateNow + 90_000).toUTCString();
  assert.deepEqual(rateLimit(429, {}, { 'retry-after': date }), { kind: 'secondary', waitMs: 90_000 });
  assert.deepEqual(rateLimit(429, {}, { 'retry-after': '-1' }, 1), { kind: 'secondary', waitMs: 120_000 });
  assert.deepEqual(rateLimit(429, {}, { 'retry-after': 'not a date' }, 9), { kind: 'secondary', waitMs: 480_000 });
  assert.deepEqual(rateLimit(429, {}), { kind: 'secondary', waitMs: 60_000 });
});

for (const [format, header] of [
  ['delay seconds', '720'],
  ['IMF-fixdate', 'Sun, 01 Feb 2026 00:12:00 GMT'],
  ['RFC 850', 'Sunday, 01-Feb-26 00:12:00 GMT'],
  ['asctime', 'Sun Feb  1 00:12:00 2026'],
]) {
  test(`Retry-After ${format} can exceed the fallback backoff cap`, () => {
    assert.deepEqual(rateLimit(429, {}, { 'retry-after': header }, 9), { kind: 'secondary', waitMs: 720_000 });
  });
}

test('Retry-After RFC 850 dates roll back a century only when more than 50 years ahead', () => {
  assert.deepEqual(rateLimit(429, {}, { 'retry-after': 'Saturday, 01-Feb-76 00:00:00 GMT' }), {
    kind: 'secondary', waitMs: Date.parse('2076-02-01T00:00:00Z') - rateNow,
  });
  assert.deepEqual(rateLimit(429, {}, { 'retry-after': 'Sunday, 01-Feb-76 00:00:01 GMT' }), {
    kind: 'secondary', waitMs: 0,
  });
});

test('Retry-After accepts an asctime date with a two-digit day and a leap second', () => {
  const headers = new Headers({ 'retry-after': 'Sat Dec 31 23:59:60 2016' });
  const now = Date.parse('2016-12-31T23:59:59Z');
  assert.deepEqual(classifyRateLimit({ status: 429, headers }, { now }), { kind: 'secondary', waitMs: 1000 });
});

test('Retry-After falls back for non-HTTP date strings and malformed HTTP dates', () => {
  for (const header of [
    '2026-02-01T00:12:00Z',
    'February 1, 2026 00:12:00 GMT',
    'Sun Feb 1 00:12:00 2026',
    'Sun Feb  1 00:12:00 2026 GMT',
    'Sunday, 01-Feb-26 00:12:00 UTC',
    'Mon, 01 Feb 2026 00:12:00 GMT',
    'Tuesday, 31-Feb-26 00:12:00 GMT',
    'Sun, 01 Feb 2026 24:00:00 GMT',
  ]) {
    assert.deepEqual(rateLimit(429, {}, { 'retry-after': header }, 1), { kind: 'secondary', waitMs: 120_000 }, header);
  }
});

test('classifyRateLimit ignores data titles and unrelated errors', () => {
  const data = { data: { search: { nodes: [{ title: 'Handle secondary rate limit' }] } }, errors: [null] };
  assert.equal(rateLimit(200, data, { 'x-ratelimit-remaining': '0' }), null);
  assert.equal(rateLimit(403, { message: 'Resource not accessible' }, { 'x-ratelimit-remaining': '10' }), null);
  assert.equal(rateLimit(404, { message: 'Secondary rate limit' }), null);
});

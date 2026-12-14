import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseRepoRef, validateRequest } from '../assets/shared/validate.js';
import { shortRepoLabels } from '../assets/shared/labels.js';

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

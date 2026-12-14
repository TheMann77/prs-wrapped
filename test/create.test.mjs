import assert from 'node:assert/strict';
import test from 'node:test';

const config = { siteRepo: 'example/wrapped', siteUrl: 'https://example.github.io/wrapped/' };
const now = new Date('2026-01-01T00:00:00Z');

async function prepare() {
  const { prepareIssueRequest } = await import('../assets/create.js');
  return prepareIssueRequest;
}

test('prefills the configured GitHub issue with encoded, normalized request fields', async () => {
  const buildIssue = (await prepare())(config);
  const { url, errors } = buildIssue({
    name: ' Équipe & R&D ',
    repos: ['https://github.com/acme/web.git', 'ACME/WEB', '', 'other/api'],
    year: '2026',
  }, now);

  assert.deepEqual(errors, []);
  assert.equal(url.href, 'https://github.com/example/wrapped/issues/new'
    + '?template=wrap.yml&title=Wrap+request&name=%C3%89quipe+%26+R%26D&repos=acme%2Fweb%0Aother%2Fapi&year=2026');
});

test('invalid input returns useful shared errors and no prefilled URL', async () => {
  const buildIssue = (await prepare())(config);
  const { url, errors } = buildIssue({ name: '', repos: [''], year: '' }, now);

  assert.equal(url, null);
  assert.deepEqual(errors, [
    'Wrap name must be 1–30 letters, numbers, spaces or & \' . _ -',
    'Choose between 1 and 5 repositories.',
    'Year must be between 2008 and 2026.',
  ]);
});

test('missing or unsafe configuration cannot create an issue destination', async () => {
  const prepareIssueRequest = await prepare();
  for (const invalidConfig of [
    null,
    { siteRepo: 'example/wrapped' },
    { ...config, siteRepo: 'example/..' },
    { ...config, siteRepo: 'example/wrapped\n' },
    { ...config, siteRepo: 'example/wrapped?x=' },
    { ...config, siteRepo: '//evil.example/wrapped' },
    { ...config, siteUrl: 'https://unrelated.example/wrapped/' },
  ]) {
    assert.throws(() => prepareIssueRequest(invalidConfig), /Invalid site configuration/);
  }
});

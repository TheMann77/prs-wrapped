import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createSlideDeck } from '../assets/app.js';

const load = () => import('../scripts/make-demo.mjs');
const min = 60_000;
const day = 24 * 60 * min;
const people = ['maya-codes', 'devon-k', 'priya-ships', 'sam-the-dev', 'leo-builds', 'ana-reviews', 'kit-ops', 'jo-tests'];

test('builds a fictional cohort with realistic PRs and reviews', async () => {
  const { createDemoRaw } = await load();
  const raw = createDemoRaw();
  const reviews = [];
  const authors = new Set();
  assert.deepEqual(Object.keys(raw), ['acme/web', 'acme/api', 'acme/infra']);
  for (const [repo, humanCount] of [['acme/web', 300], ['acme/api', 200], ['acme/infra', 100]]) {
    const { prs } = raw[repo];
    assert.equal(prs.length, humanCount + (repo === 'acme/web' ? 20 : 0));
    for (const [i, pr] of prs.entries()) {
      assert.deepEqual([pr.repo, pr.number, pr.url, pr.author.isBot], [repo, i + 1, '#', i >= humanCount]);
      if (pr.author.isBot) {
        assert.deepEqual(pr.author, { login: 'dependabot[bot]', isBot: true });
        assert.match(pr.title, /^Bump .+ from 1\.\d+ to 1\.\d+$/);
      } else {
        authors.add(pr.author.login);
      }
      assert.ok(pr.createdAt >= '2026-01-01' && pr.createdAt < '2026-12-01' && pr.createdAt.endsWith('Z'));
      assert.ok(pr.mergedAt < '2026-12-01' && pr.mergedAt.endsWith('Z'));
      const duration = Date.parse(pr.mergedAt) - Date.parse(pr.createdAt);
      assert.ok(duration >= 10 * min && duration <= 30 * day);
      assert.ok(pr.files.length >= 1 && pr.files.length <= 8);
      assert.equal(pr.changedFiles, new Set(pr.files.map(({ path }) => path)).size);
      assert.equal(pr.changedFiles, pr.files.length);
      for (const kind of ['additions', 'deletions']) {
        assert.equal(pr[kind], pr.files.reduce((sum, file) => sum + file[kind], 0));
      }
      assert.ok(pr.reviews.length === 1 || pr.reviews.length === 2);
      for (const review of pr.reviews) {
        assert.ok(people.includes(review.author.login) && review.author.login !== pr.author.login && !review.author.isBot);
        assert.ok(pr.createdAt <= review.submittedAt && review.submittedAt <= pr.mergedAt);
        reviews.push(review);
      }
    }
  }
  assert.deepEqual(authors, new Set(people));
  assert.deepEqual(new Set(reviews.map(({ state }) => state)), new Set(['APPROVED', 'COMMENTED']));
  assert.ok(reviews.some(({ comments }) => comments.totalCount > 3));
});

test('the checked-in demo is generated from the cohort and contains the expected stories', async () => {
  const { createDemoStats } = await load();
  const stats = await createDemoStats();
  const snapshot = readFileSync(new URL('../data/wraps/demo.json', import.meta.url), 'utf8');
  assert.equal(JSON.stringify(stats, null, 2), snapshot.replaceAll('\r\n', '\n'));
  assert.deepEqual(stats.meta, {
    name: 'Acme', repos: ['acme/web', 'acme/api', 'acme/infra'], year: 2026,
    generatedAt: '2026-12-01T00:00:00.000Z', provider: 'github', demo: true,
  });
  assert.equal(stats.generatedAt, stats.meta.generatedAt);
  assert.deepEqual([stats.totals.prs, stats.totals.allPrs, stats.totals.authors], [600, 620, 8]);
  assert.deepEqual(stats.bots.top, [{ login: 'dependabot[bot]', count: 20 }]);
  assert.deepEqual(new Set(stats.newcomers.map(({ login }) => login)), new Set(people.slice(5)));
  assert.equal(stats.tickets.prefix, 'DEMO');
  const { biggest, smallest } = stats;
  assert.deepEqual([biggest.repo, biggest.number, biggest.additions, biggest.deletions, biggest.changedFiles], ['acme/web', 1, 2400, 0, 1]);
  assert.deepEqual([smallest.repo, smallest.number, smallest.chars, smallest.additions, smallest.deletions, smallest.changedFiles], ['acme/api', 2, 1, 1, 1, 1]);
  assert.doesNotMatch(snapshot, /https?:|avatarUrl/i);
});

test('generates the checked-in demo under different default collations', () => {
  const demo = new URL('../scripts/make-demo.mjs', import.meta.url);
  const script = `
    const defaultLocale = process.argv[1];
    // Windows Node does not honor locale environment overrides. Change only implicit collation in this child.
    const { localeCompare } = String.prototype;
    String.prototype.localeCompare = function (other, locale = defaultLocale, options) {
      return localeCompare.call(this, other, locale, options);
    };
    const { createDemoStats } = await import(${JSON.stringify(demo.href)});
    process.stdout.write(JSON.stringify(await createDemoStats(), null, 2));
  `;
  const snapshot = readFileSync(new URL('../data/wraps/demo.json', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  for (const locale of ['en-GB', 'cs-CZ']) {
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script, locale]);
    assert.equal(digest(output), digest(snapshot), `Demo bytes differ under ${locale} collation`);
  }
});

test('the demo has distinct overall and code-only winners to show both stories', async () => {
  const { createDemoStats } = await load();
  const slides = createSlideDeck(await createDemoStats()).map(({ id }) => id);
  assert.deepEqual(slides.filter((id) => ['size', 'size-code', 'file-lines', 'file-code'].includes(id)),
    ['size', 'size-code', 'file-lines', 'file-code']);
});

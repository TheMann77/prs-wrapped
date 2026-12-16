import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as player from '../assets/app.js';

const repos = ['alpha/common-web', 'alpha/common-infra', 'beta/common-api'];
const pr = { repo: repos[0], number: 42, author: 'violet-fox', title: `A <note> & "quotes"`, url: '#' };
const wrap = (extra = {}) => ({
  year: 2026,
  generatedAt: '2026-12-01T00:00:00Z',
  meta: { name: 'Research & <notes>', provider: 'github', repos },
  totals: { prs: 0, authors: 0, additions: 0, deletions: 0, medianMergeMs: null },
  files: { distinctFiles: null, topByEdits: [], topByLines: [], topCodeByLines: [] },
  ...extra,
});
const find = (data, id, options) => player.createSlideDeck(data, options).find((s) => s.id === id);

test('root and demo route separately; legacy redirects keep playback flags', () => {
  assert.equal(player.resolveRoute('').kind, 'create');
  assert.deepEqual(player.resolveRoute('?year=2026&slide=ticket&pause&still'), {
    kind: 'redirect', href: '?w=prs-2026-04fe4d90&slide=ticket&pause&still',
  });
  assert.deepEqual(player.resolveRoute('?year=2026&w=demo'), { kind: 'wrap', id: 'demo' });
  assert.deepEqual(player.resolveRoute('?year=toString'), { kind: 'redirect', href: './' });
});

test('wrap routes accept only bounded lowercase IDs; sharing drops playback flags', () => {
  for (const id of ['', '../x', 'UPPER', 'with_underscore', 'x\n', 'a'.repeat(81)]) {
    assert.equal(player.resolveRoute(`?w=${encodeURIComponent(id)}&year=2026`).kind, 'invalid');
  }
  assert.equal(player.resolveRoute(`?w=${'a'.repeat(80)}`).kind, 'wrap');
  assert.equal(player.shareUrl(new URL('https://example.org/wrapped/?w=demo&slide=summary&still&pause&embed#frag'), 'demo'),
    'https://example.org/wrapped/?w=demo');
});

test('the public PRS wrap keeps both repositories and its named slides', () => {
  const data = JSON.parse(readFileSync(new URL('../data/wraps/prs-2026-04fe4d90.json', import.meta.url)));
  assert.match(find(data, 'intro').render(), /communitiesuk.*<div class="pop"[\s\S]+<strong>webapp<\/strong> &amp; <strong>infra<\/strong>/s);
  assert.match(find(data, 'versus').render(), /<em>webapp<\/em> vs <em>infra<\/em>/);
  assert.match(find(data, 'ticket').render(), /PDJB-\d+/);
  assert.match(find(data, 'reviewers').render(), /Nothing got merged without them/);
  assert.match(find(data, 'newcomers').render(), /first PRS pull request/);
  assert.match(find(data, 'summary').render(), /PRS Wrapped 2026[\s\S]+each repo's default branch/);
});

test('versus uses three columns only for three repositories; four skip the slide', () => {
  const data = wrap({ byRepo: Object.fromEntries(repos.map((r) => [r, { prs: 0 }])) });
  const html = find(data, 'versus').render();
  assert.match(html, /<em>web<\/em> vs <em>infra<\/em> vs <em>api<\/em>/);
  assert.equal((html.match(/class="versus three"/g) ?? []).length, 5);
  assert.match(find(data, 'intro').render(), /alpha · beta[\s\S]+<strong>web<\/strong>, <strong>infra<\/strong> &amp; <strong>api<\/strong>/);
  data.meta.repos = [...repos, 'beta/common-cli'];
  assert.equal(find(data, 'versus'), undefined);
});

test('three-repo comparisons share one label for each row and keep the full counts', () => {
  const additions = [953_728, 2_500_000, 42];
  const data = wrap({ byRepo: Object.fromEntries(repos.map((r, i) => [r, { additions: additions[i] }])) });
  const html = find(data, 'versus').render();
  for (const label of ['Pull requests', 'Lines added', 'Lines deleted', 'Contributors', 'Median merge']) {
    assert.equal(html.split(label).length - 1, 1, label);
  }
  assert.match(html.replaceAll('<wbr>', ''), /Lines added[\s\S]+>953,728<[\s\S]+>2,500,000<[\s\S]+>42</);
});

test('unavailable rankings and review data skip their slides without inventing file totals', () => {
  const data = wrap({ meta: { name: 'Solo', repos: [repos[0]], provider: 'github' } });
  assert.deepEqual(player.createSlideDeck(data).map((slide) => slide.id), ['intro', 'summary']);
  assert.match(find(data, 'summary').render(), /Files touched<\/div><div class="v">Unavailable/);
  const timed = wrap({
    biggest: { tieUnresolved: true },
    smallest: { ...pr, chars: 1 },
  });
  assert.equal(find(timed, 'size'), undefined);
  assert.equal(find(wrap({ biggest: pr, smallest: null }), 'size'), undefined);
  assert.equal(find(wrap({ reviews: { topReviewers: [{ count: 3 }], topCommenters: [{ count: 0 }] } }), 'reviewers'), undefined);
  const leads = wrap({ reviews: {
    topReviewers: [{ login: 'vivid', count: 3 }, { login: 'zero-reviewer', count: 0 }],
    topCommenters: [{ login: 'bright', count: 2 }, { login: 'zero-commenter', count: 0 }],
  } });
  assert.doesNotMatch(find(leads, 'reviewers').render(), /zero-reviewer|zero-commenter/);
});

test('Review buddies leads straight to Flawless even when a most-discussed PR exists', () => {
  const data = wrap({
    totals: { prs: 5 },
    reviews: {
      buddies: [{ reviewer: 'vivid', author: pr.author, count: 2 }],
      mostDiscussed: [{ ...pr, comments: 4 }],
      flawless: [{ login: pr.author, count: 1, of: 2 }],
      flawlessTotal: 1,
    },
  });
  const slides = player.createSlideDeck(data);
  assert.ok(!slides.some((slide) => slide.id === 'debate'));
  const buddies = slides.findIndex((slide) => slide.id === 'buddies');
  assert.match(slides[buddies].render(), /Review buddies/);
  assert.match(slides[buddies + 1].render(), /Reviewed and merged without a single comment/);
});

test('code stories compare repo as well as PR number or file path', () => {
  const file = { repo: repos[0], path: 'src/same.js', lines: 4, edits: 1 };
  const data = wrap({
    biggest: pr,
    smallest: { ...pr, number: 10, chars: 1 },
    biggestCode: [{ ...pr, repo: repos[1], codeLines: 5 }],
    files: { topByLines: [file], topCodeByLines: [{ ...file, repo: repos[1] }] },
  });
  assert.ok(find(data, 'size-code'));
  assert.ok(find(data, 'file-code'));
  data.biggestCode[0].repo = pr.repo;
  data.files.topCodeByLines[0].repo = file.repo;
  assert.equal(find(data, 'size-code'), undefined);
  assert.equal(find(data, 'file-code'), undefined);
});

test('the code winner appears when an unresolved overall tie hides the size slide', () => {
  const second = { ...pr, repo: repos[1], title: 'Second line leader' };
  const code = { ...pr, repo: repos[2], title: 'Independent code winner', codeLines: 5 };
  const data = wrap({
    biggest: { tieUnresolved: true, lines: 10, tiedWith: 1, jointWith: [pr, second] },
    biggestCode: [code],
  });
  assert.match(find(data, 'size-code')?.render() ?? '', /Independent code winner/);
  for (const overall of [pr, second]) {
    data.biggestCode[0] = { ...code, repo: overall.repo, number: overall.number };
    assert.match(find(data, 'size-code')?.render() ?? '', /Independent code winner/);
  }
});

test('the code winner is not deduplicated against a joint overall winner when smallest is null', () => {
  const second = { ...pr, repo: repos[1], title: 'Known code winner' };
  const data = wrap({
    biggest: { ...pr, chars: 100, tiedWith: 1, jointWith: [second] },
    biggestCode: [{ ...second, codeAdditions: 5, codeDeletions: 0, codeLines: 5, codeFiles: 1 }],
    smallest: null,
  });
  assert.equal(find(data, 'size'), undefined);
  assert.match(find(data, 'size-code')?.render() ?? '', /Known code winner/);
});

test('measured biggest ties name every joint winner and do not repeat one as the code winner', () => {
  const first = { ...pr, title: 'First measured winner', additions: 10, deletions: 1 };
  const second = { ...first, repo: repos[1], title: 'Second measured winner' };
  const third = { ...first, repo: repos[2], title: 'Third measured winner' };
  const data = wrap({
    biggest: { ...first, chars: 100, tiedWith: 3, jointWith: [second, third] },
    biggestCode: [{ ...second, codeLines: 5 }],
    smallest: { ...pr, number: 10, chars: 1 },
  });
  const html = find(data, 'size').render();
  assert.match(html, /joint winners[\s\S]+First measured winner[\s\S]+Second measured winner[\s\S]+Third measured winner/);
  assert.doesNotMatch(html, />The Behemoth</);
  assert.equal(find(data, 'size-code'), undefined);
});

test('demo avatars are local and every PR link branch uses plain titles', () => {
  const data = wrap({
    biggest: pr,
    smallest: { ...pr, chars: 1, jointWith: [pr] },
    tickets: { prefix: 'TEST', top: [{ ticket: 'TEST-1', prs: [pr] }] },
  });
  const size = find(data, 'size', { demo: true }).render();
  const ticket = find(data, 'ticket', { demo: true }).render();
  const sources = [...size.matchAll(/src="(data:image\/svg\+xml,[^"]+)"/g)].map(([, src]) => src);
  assert.equal(sources.length, 3);
  assert.equal(new Set(sources).size, 1);
  assert.match(decodeURIComponent(sources[0]), />VF<\/text>/);
  for (const html of [size, ticket]) {
    assert.match(html, /A &lt;note&gt; &amp; &quot;quotes&quot;/);
    assert.doesNotMatch(html, /<a\b|https:\/\/github\.com/);
  }
  assert.doesNotMatch(ticket, /Runners-up/);
});

test('only canonical GitHub PR links become anchors; numbers cannot enter markup raw', () => {
  const good = 'https://github.com/alpha/common-web/pull/42';
  const data = wrap({
    tickets: { prefix: 'TEST', top: [{ ticket: 'TEST-1', count: `5" & '6'`, prs: [
      { ...pr, url: good },
      { ...pr, url: 'https://example.org/alpha/common-web/pull/42', title: 'Different host' },
      { ...pr, url: `${good}?view=all`, title: 'Noncanonical PR' },
      { ...pr, url: 'https://github.com/beta/common-api/pull/42', title: 'Different repository' },
      { ...pr, url: '#', number: `42" & '43'`, title: 'No link' },
    ] }] },
  });
  const html = find(data, 'ticket').render();
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href), [good]);
  assert.doesNotMatch(html, /data-count=|42" &/);
  assert.match(html, /<span class="num">#—<\/span><span class="pr-title">No link/);
  assert.match(html, /Different host[\s\S]+Noncanonical PR[\s\S]+Different repository[\s\S]+No link/);
  assert.match(find(data, 'summary').render(), /Research &amp; &lt;notes&gt;/);
});

test('only the embedded recap auto-advances', () => {
  assert.equal(find(wrap(), 'summary').duration, Infinity);
  assert.equal(find(wrap(), 'summary', { embed: true }).duration, 6000);
});

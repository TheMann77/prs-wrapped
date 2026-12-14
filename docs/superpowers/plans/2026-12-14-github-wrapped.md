# GitHub Wrapped Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generalise PRS Wrapped so anyone can request a wrap for 1–5 public GitHub repos via a pre-filled issue. A GitHub Action then fetches the data, commits `data/wraps/<id>.json`, publishes Pages and comments a share link.

**Architecture:** The site remains a zero-build static site.
- Pure request logic lives in two places. `assets/shared/*.js` runs in both the browser and Node. `scripts/requests.mjs` runs in Node only.
- Host-specific fetching sits behind a provider module, `scripts/providers/github.mjs`. It returns provider-neutral `RawPR` objects.
- `scripts/compute.mjs` turns `RawPR` objects into stats.
- `scripts/process-requests.mjs` drains the issue queue inside `.github/workflows/wrap.yml`.
- `assets/app.js` routes between the create page (`assets/create.js`) and the player.

**Tech Stack:** Node 20 (ESM, `node --test`, global `fetch`), vanilla HTML/CSS/JS, GitHub Actions, the GitHub REST and GraphQL APIs, and branch-based GitHub Pages.

**Spec:** `docs/superpowers/specs/2026-12-14-github-wrapped-design.md`. Read it before starting. It defines the behaviour; this plan defines the steps.

**Conventions (existing codebase):**
- The repo is at `C:\Users\aleman\IdeaProjects\prs-wrapped` (Windows, PowerShell). `cd` there in every command. Run tests with `npm test` (`node --test test/`). Local Node is v20, so do **not** use `Map.groupBy` or other Node 21+ APIs.
- Slides in `assets/app.js` are `{ id, theme, duration, when?, render(D) }`. `d(s, extra)` emits the *only* `style=` attribute an element may have; never add a second `style=` to the same element.
- Every data-derived string rendered into HTML must go through `esc()`.
- Every commit message ends with a blank line then `Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>`.
- Commit steps stage exactly the files in that task's **Files** list (plus any test files it creates) with `git add <paths>`; never `git add -A`.
- Don't run `npm run data` between Task 4 and Task 7: the old `build-data.mjs` doesn't pass `veterans` to the new `computeAll`.
- Visual QA:
  - Start a server with `npx --yes http-server -p 8099 -c-1 -s .` (async).
  - Open the browser canvas at `http://localhost:8099/?w=<id>&slide=<slideId>&pause&still`.
  - To stop it, get the PID from `Get-NetTCPConnection -LocalPort 8099` and pass it to `Stop-Process -Id`.

## File structure

| File | Status | Responsibility |
|---|---|---|
| `assets/shared/validate.js` | create | Name and repo regexes, `normaliseRepoRef`, `validateRequest`. Pure, and used by both browser and Node. |
| `assets/shared/labels.js` | create | `shortRepoLabels(fullNames)`, which returns a Map of display labels. Pure. |
| `scripts/requests.mjs` | create | Issue-body parsing, `wrapId`, cap check, reuse decision and `findReusable`, cost estimate, month windows, rate-limit classification. |
| `scripts/compute.mjs` | modify | Takes `RawPR` input, keys repos by full name, auto-detects the ticket prefix, adds `meta`, and is safe on sparse data. |
| `scripts/providers/github.mjs` | create | HTTP client with budgets and rate limiting, plus `resolveRepo`, `countCohort`, `fetchCohort`, `fetchVeterans` and `fetchDiff`. |
| `scripts/providers/README.md` | create | The `RawPR` contract and the provider interface. |
| `scripts/build-wrap.mjs` | create | `buildWrap()`: provider plus optional disk cache plus `computeAll`. |
| `scripts/build-data.mjs` | rewrite | Local CLI: `--name --repos --year [--refresh]` writes `data/wraps/<id>.json`. |
| `scripts/fetch.mjs` | delete | Replaced by the provider. |
| `scripts/process-requests.mjs` | create | The queue processor the Action runs. |
| `scripts/make-demo.mjs` | create | Writes deterministic fake data to `data/wraps/demo.json`. |
| `site.config.json` | create | `siteRepo`, `siteUrl`. |
| `.github/ISSUE_TEMPLATE/wrap.yml`, `config.yml` | create | The request form. |
| `.github/workflows/wrap.yml` | create | Runs the processor. |
| `index.html` | modify | Generic branding, a create-page container and a hidden player. |
| `assets/app.js` | modify | Routing, branding, labels, versus for 2–3 repos, guards, demo avatars and embed mode. |
| `assets/create.js` | create | Create-page behaviour. |
| `assets/styles.css` | modify | Create-page styles, `.versus.three` and embed mode. |
| `test/requests.test.mjs` | create | Tests for `validate.js`, `labels.js` and `requests.mjs`. |
| `test/github.test.mjs` | create | Provider client tests using a fake `fetch`, and a `fetchCohort` window-split test. |
| `test/build-wrap.test.mjs` | create | `buildWrap` activity guard with a fake provider. |
| `test/compute.test.mjs` | modify | `RawPR` shape plus the new compute behaviour. |
| `data/wraps/*.json` | create | Wrap outputs. `data/2026.json` and `data/index.json` are deleted. |
| `README.md` | modify | Docs. |

---

## Chunk 1: Pure logic (validation, labels, request helpers, compute)

### Task 1: `assets/shared/validate.js`

**Files:**
- Create: `assets/shared/validate.js`
- Test: `test/requests.test.mjs` (new)

- [ ] **Step 1: Write the failing tests.** Create `test/requests.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseRepoRef, validateRequest, NAME_RE } from '../assets/shared/validate.js';

const NOW = new Date('2026-12-14T09:00:00Z');

test('normaliseRepoRef accepts owner/name and GitHub URLs', () => {
  assert.deepEqual(normaliseRepoRef('communitiesuk/prsdb-webapp'), { ref: 'communitiesuk/prsdb-webapp' });
  assert.deepEqual(normaliseRepoRef(' https://github.com/a-b/c.d_e/pulls?x=1 '), { ref: 'a-b/c.d_e' });
  assert.deepEqual(normaliseRepoRef('github.com/a/b.git'), { ref: 'a/b' });
  assert.match(normaliseRepoRef('gitlab:group/project').error, /not supported yet/);
  assert.match(normaliseRepoRef('not a repo').error, /owner\/name/);
});

test('validateRequest checks name, repos and year', () => {
  const ok = validateRequest({ name: ' PRS ', repos: ['a/b', 'A/B', '', 'c/d'], year: '2026' }, NOW);
  assert.deepEqual(ok, { ok: true, errors: [], value: { name: 'PRS', repos: ['a/b', 'c/d'], year: 2026 } });
  const bad = validateRequest({ name: '<img onerror=x>', repos: [], year: '2031' }, NOW);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 3);
  assert.equal(validateRequest({ name: 'X', repos: ['a/1', 'a/2', 'a/3', 'a/4', 'a/5', 'a/6'], year: '2026' }, NOW).ok, false);
  assert.equal(validateRequest({ name: 'X', repos: ['a/b'], year: '2007' }, NOW).ok, false);
  assert.ok(NAME_RE.test("Rowan's Team & Co. 2"));
  assert.ok(NAME_RE.test('Équipe Ü'));
  assert.ok(!NAME_RE.test('a'.repeat(31)));
});
```

- [ ] **Step 2: Run the tests.** Run `npm test`. Expected: FAIL with "Cannot find module … validate.js".
- [ ] **Step 3: Implement.** Create `assets/shared/validate.js`:

```js
// Request validation shared by the create page (browser) and the request processor (Node).
export const NAME_RE = /^[\p{L}\p{N} &'._-]{1,30}$/u;
export const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
export const MAX_REPOS = 5;
export const MIN_YEAR = 2008;

/** Accepts `owner/name`, `github.com/owner/name(/…)` or a full https URL. */
export function normaliseRepoRef(input) {
  const s = String(input ?? '').trim();
  const prefix = s.match(/^([a-z]+):(?!\/\/)/i);
  if (prefix) return { error: `${prefix[1]} repositories are not supported yet: ${s}` };
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s?#]+)/i);
  const ref = (m ? `${m[1]}/${m[2]}` : s).replace(/\.git$/i, '');
  return REPO_RE.test(ref) ? { ref } : { error: `"${s}" isn't a repository in owner/name form` };
}

export function validateRequest({ name, repos, year }, now = new Date()) {
  const errors = [];
  const cleanName = String(name ?? '').trim();
  if (!NAME_RE.test(cleanName)) errors.push("Wrap name must be 1–30 letters, numbers, spaces or & ' . _ -");
  const seen = new Set();
  const refs = [];
  for (const r of repos ?? []) {
    if (!String(r).trim()) continue;
    const { ref, error } = normaliseRepoRef(r);
    if (error) { errors.push(error); continue; }
    if (seen.has(ref.toLowerCase())) continue;
    seen.add(ref.toLowerCase());
    refs.push(ref);
  }
  if (refs.length < 1 || refs.length > MAX_REPOS) errors.push(`Choose between 1 and ${MAX_REPOS} repositories`);
  const y = Number(String(year ?? '').trim());
  const maxYear = now.getUTCFullYear();
  if (!Number.isInteger(y) || y < MIN_YEAR || y > maxYear) errors.push(`Year must be between ${MIN_YEAR} and ${maxYear}`);
  return errors.length ? { ok: false, errors, value: null } : { ok: true, errors, value: { name: cleanName, repos: refs, year: y } };
}
```

- [ ] **Step 4: Run the tests.** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Commit.** `git add assets/shared/validate.js test/requests.test.mjs`, then commit with the message "Add shared request validation" and the trailer.

### Task 2: `assets/shared/labels.js`

**Files:**
- Create: `assets/shared/labels.js`
- Test: `test/requests.test.mjs`

- [ ] **Step 1: Append the failing test.** Put the new `import` line at the top of the file with the other imports.

```js
import { shortRepoLabels } from '../assets/shared/labels.js';

test('short repo labels drop owner and shared hyphen prefix, but keep owners on collisions', () => {
  const labels = (names) => [...shortRepoLabels(names).values()];
  assert.deepEqual(labels(['communitiesuk/prsdb-webapp', 'communitiesuk/prsdb-infra']), ['webapp', 'infra']);
  assert.deepEqual(labels(['acme/web', 'acme/api', 'acme/infra']), ['web', 'api', 'infra']);
  assert.deepEqual(labels(['alice/api', 'bob/api']), ['alice/api', 'bob/api']);
  assert.deepEqual(labels(['x/prsdb', 'x/prsdb-infra']), ['prsdb', 'prsdb-infra']);
  assert.deepEqual(labels(['x/my-app-web', 'x/my-app-api']), ['web', 'api']);
  assert.deepEqual(labels(['solo/thing-one']), ['thing-one']);
  assert.equal(shortRepoLabels(['a/b']).get('a/b'), 'b');
});
```

- [ ] **Step 2: Run the test.** Run `npm test`. Expected: FAIL because the module is missing.
- [ ] **Step 3: Implement.** Create `assets/shared/labels.js`:

```js
/**
 * Display labels for repos. Drop the owner when repo names are unique, then strip the longest shared
 * hyphen-separated prefix, but only if every label keeps at least one segment. Colliding names keep owner/name.
 */
export function shortRepoLabels(fullNames) {
  const names = fullNames.map((f) => f.split('/')[1]);
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) return new Map(fullNames.map((f) => [f, f]));
  let labels = names;
  if (names.length > 1) {
    const parts = names.map((n) => n.split('-'));
    let shared = 0;
    while (parts.every((p) => p.length > shared + 1 && p[shared] === parts[0][shared])) shared++;
    labels = parts.map((p) => p.slice(shared).join('-'));
  }
  return new Map(fullNames.map((f, i) => [f, labels[i]]));
}
```

- [ ] **Step 4: Run the tests.** Run `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Commit with the message "Add short repo labels".

### Task 3: `scripts/requests.mjs`

**Files:**
- Create: `scripts/requests.mjs`
- Test: `test/requests.test.mjs`

- [ ] **Step 1: Append the failing tests.** Move the import to the top of the file.

```js
import { parseIssueBody, wrapId, capExceeded, reuseDecision, findReusable, estimateCost, monthWindows, splitWindow, classifyRateLimit } from '../scripts/requests.mjs';

test('parseIssueBody reads issue-form sections', () => {
  const body = '### Wrap name\r\n\r\nPRS\r\n\r\n### Repositories\r\n\r\ncommunitiesuk/prsdb-webapp\r\n\r\nhttps://github.com/communitiesuk/prsdb-infra\r\n\r\n### Year\r\n\r\n_No response_';
  assert.deepEqual(parseIssueBody(body), { name: 'PRS', repos: ['communitiesuk/prsdb-webapp', 'https://github.com/communitiesuk/prsdb-infra'], year: '' });
  assert.deepEqual(parseIssueBody(null), { name: '', repos: [], year: '' });
});

test('wrapId is order- and case-insensitive but name-sensitive', () => {
  const a = wrapId('PRS', ['communitiesuk/prsdb-webapp', 'communitiesuk/prsdb-infra'], 2026);
  assert.match(a, /^prs-2026-[0-9a-f]{8}$/);
  assert.equal(wrapId('prs', ['CommunitiesUK/prsdb-infra', 'communitiesuk/prsdb-webapp'], 2026), a);
  assert.notEqual(wrapId('Team B', ['communitiesuk/prsdb-webapp', 'communitiesuk/prsdb-infra'], 2026), a);
  assert.match(wrapId('!!!', ['a/b'], 2026), /^wrap-2026-[0-9a-f]{8}$/);
  assert.ok(wrapId('x'.repeat(30), ['a/b'], 2026).length <= 80);
});

test('cap counts the same author earlier requests in the 24h before this one', () => {
  const iss = (number, login, created_at) => ({ number, user: { login }, created_at });
  const all = [
    iss(1, 'amy', '2026-12-13T08:00:00Z'), // 25h before the others: outside the window
    iss(2, 'amy', '2026-12-14T09:00:00Z'),
    iss(3, 'amy', '2026-12-14T09:00:00Z'),
    iss(4, 'bob', '2026-12-14T09:00:00Z'),
    iss(5, 'amy', '2026-12-14T09:00:00Z'),
    iss(6, 'amy', '2026-12-14T09:00:00Z'),
  ];
  assert.equal(capExceeded(all[1], all), false); // nothing earlier
  assert.equal(capExceeded(all[4], all), false); // #2, #3 earlier
  assert.equal(capExceeded(all[5], all), true); // #2, #3, #5 earlier
});

test('reuseDecision distinguishes final, fresh and stale', () => {
  const now = new Date('2027-03-01T00:00:00Z');
  assert.equal(reuseDecision({ year: 2026, generatedAt: '2027-01-09T00:00:00Z' }, now), 'final');
  assert.equal(reuseDecision({ year: 2026, generatedAt: '2026-12-31T00:00:00Z' }, now), 'stale');
  assert.equal(reuseDecision({ year: 2027, generatedAt: '2027-02-25T00:00:00Z' }, now), 'fresh');
  assert.equal(reuseDecision(undefined, now), null);
});

test('findReusable prefers the same wrap, then a sibling with the same repos and year', () => {
  const now = new Date('2027-03-01T00:00:00Z');
  const meta = (name, repos, year, generatedAt = '2027-02-27T00:00:00Z') => ({ name, repos, year, generatedAt });
  const wraps = [
    { id: 'a-2027-1', stats: { meta: meta('A', ['o/x', 'o/y'], 2027) } },
    { id: 'old-2027-2', stats: { meta: meta('Old', ['o/z'], 2027, '2027-01-01T00:00:00Z') } },
  ];
  assert.deepEqual(findReusable(wraps, { id: 'a-2027-1', year: 2027, fullNames: ['o/x', 'o/y'] }, now), { kind: 'same', wrap: wraps[0] });
  assert.deepEqual(findReusable(wraps, { id: 'b-2027-3', year: 2027, fullNames: ['O/Y', 'o/x'] }, now), { kind: 'sibling', wrap: wraps[0] });
  assert.equal(findReusable(wraps, { id: 'b-2026-4', year: 2026, fullNames: ['o/x', 'o/y'] }, now), null);
  assert.equal(findReusable(wraps, { id: 'c-2027-5', year: 2027, fullNames: ['o/z'] }, now), null); // stale
});

test('estimateCost and month windows', () => {
  assert.equal(estimateCost(1560, 2), 63 + 24 + 20);
  const w = monthWindows(2026);
  assert.equal(w.length, 12);
  assert.deepEqual(w[1], { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(w[11], { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(splitWindow({ from: '2026-02-01', to: '2026-02-28' }), [{ from: '2026-02-01', to: '2026-02-14' }, { from: '2026-02-15', to: '2026-02-28' }]);
  assert.equal(splitWindow({ from: '2026-02-01', to: '2026-02-01' }), null);
});

test('classifyRateLimit spots primary and secondary limits', () => {
  const h = (o) => new Headers(o);
  const now = 1_000_000_000_000;
  const at = (attempt) => ({ now, attempt });
  assert.deepEqual(classifyRateLimit({ status: 403, headers: h({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 60) }), body: {} }, at(0)), { kind: 'primary', waitMs: 65_000 });
  assert.deepEqual(classifyRateLimit({ status: 429, headers: h({ 'retry-after': '30' }), body: { message: 'You have exceeded a secondary rate limit' } }, at(0)), { kind: 'secondary', waitMs: 30_000 });
  assert.deepEqual(classifyRateLimit({ status: 200, headers: h({}), body: { errors: [{ message: 'You have exceeded a secondary rate limit.' }] } }, at(2)), { kind: 'secondary', waitMs: 240_000 });
  assert.deepEqual(classifyRateLimit({ status: 200, headers: h({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000) }), body: { errors: [{ type: 'RATE_LIMITED' }] } }, at(0)), { kind: 'primary', waitMs: 5_000 });
  assert.equal(classifyRateLimit({ status: 429, headers: h({}), body: { message: 'secondary rate limit' } }, at(9)).waitMs, 480_000);
  assert.equal(classifyRateLimit({ status: 404, headers: h({}), body: {} }, at(0)), null);
  assert.equal(classifyRateLimit({ status: 200, headers: h({}), body: { data: { search: { nodes: [{ title: 'Handle secondary rate limit' }] } } } }, at(0)), null);
  assert.equal(classifyRateLimit({ status: 403, headers: h({ 'x-ratelimit-remaining': '10' }), body: { message: 'Resource not accessible' } }, at(0)), null);
});
```

- [ ] **Step 2: Run the tests.** Run `npm test`. Expected: FAIL because the module is missing.
- [ ] **Step 3: Implement.** Create `scripts/requests.mjs`:

```js
// Pure helpers for the wrap request queue.
import { createHash } from 'node:crypto';

export const DAILY_CAP = 3;
export const MAX_PRS = 4000;
export const MIN_PRS = 10;
export const MIN_HUMAN_PRS = 5;
const DAY = 86_400_000;

const SECTIONS = { 'wrap name': 'name', repositories: 'repos', year: 'year' };

/** Parses the markdown GitHub generates from the issue form. */
export function parseIssueBody(body) {
  const out = { name: '', repos: [], year: '' };
  const parts = String(body ?? '').replace(/\r\n/g, '\n').split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const [heading, ...rest] = part.split('\n');
    const key = SECTIONS[heading.trim().toLowerCase()];
    if (!key) continue;
    const lines = rest.map((l) => l.trim()).filter((l) => l && l !== '_No response_');
    if (key === 'repos') out.repos = lines;
    else out[key] = lines.join(' ');
  }
  return out;
}

export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '') || 'wrap';

export function wrapId(name, fullNames, year) {
  const key = `${String(name).trim().toLowerCase()}|${fullNames.map((r) => r.toLowerCase()).sort().join(',')}|${year}`;
  return `${slug(name)}-${year}-${createHash('sha1').update(key).digest('hex').slice(0, 8)}`;
}

const before = (a, b) => a.created_at < b.created_at || (a.created_at === b.created_at && a.number < b.number);

/** True when the author already made DAILY_CAP requests in the 24h before (and ordered before) this one. */
export function capExceeded(issue, allIssues) {
  const t = Date.parse(issue.created_at);
  const earlier = allIssues.filter((o) => o.user?.login === issue.user?.login && o.number !== issue.number
    && before(o, issue) && t - Date.parse(o.created_at) < DAY);
  return earlier.length >= DAILY_CAP;
}

/** 'final' once generated after 8 Jan of the following year, 'fresh' if under 7 days old, otherwise 'stale'. */
export function reuseDecision(meta, now = new Date()) {
  if (!meta?.generatedAt) return null;
  const generated = Date.parse(meta.generatedAt);
  if (generated > Date.parse(`${meta.year + 1}-01-08T00:00:00Z`)) return 'final';
  return now - generated < 7 * DAY ? 'fresh' : 'stale';
}

const repoKey = (repos) => repos.map((r) => r.toLowerCase()).sort().join(',');
/**
 * Picks an existing wrap to reuse instead of fetching: `{ kind: 'same', wrap }` when this exact wrap exists and is
 * usable, `{ kind: 'sibling', wrap }` for a usable wrap of the same repos and year under another name, else null.
 */
export function findReusable(wraps, { id, year, fullNames }, now = new Date()) {
  const usable = (w) => ['final', 'fresh'].includes(reuseDecision(w?.stats?.meta, now));
  const same = wraps.find((w) => w.id === id);
  if (usable(same)) return { kind: 'same', wrap: same };
  const key = repoKey(fullNames);
  const sibling = wraps.find((w) => w.id !== id && w.stats.meta?.year === year && repoKey(w.stats.meta.repos ?? []) === key && usable(w));
  return sibling ? { kind: 'sibling', wrap: sibling } : null;
}

export const estimateCost = (totalPrs, repoCount) => Math.ceil(totalPrs / 25) + 12 * repoCount + 20;

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
export function monthWindows(year) {
  return Array.from({ length: 12 }, (_, m) => ({ from: isoDay(Date.UTC(year, m, 1)), to: isoDay(Date.UTC(year, m + 1, 0)) }));
}
/** Splits an inclusive date window in two, or returns null for a single day. */
export function splitWindow({ from, to }) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (a >= b) return null;
  const mid = a + Math.floor((b - a) / DAY / 2) * DAY;
  return [{ from, to: isoDay(mid) }, { from: isoDay(mid + DAY), to }];
}

const SECONDARY = /secondary rate limit/i;
const backoff = (retryAfter, attempt) => (retryAfter ? Number(retryAfter) * 1000 : Math.min(60_000 * 2 ** attempt, 480_000));

/** Returns { kind: 'primary'|'secondary', waitMs } for a rate-limited response, else null. */
export function classifyRateLimit({ status, headers, body }, { now = Date.now(), attempt = 0 } = {}) {
  const remaining = headers.get('x-ratelimit-remaining');
  const reset = Number(headers.get('x-ratelimit-reset'));
  const retryAfter = headers.get('retry-after');
  // Only look at error text: `data`/`items` can legitimately contain the phrase (e.g. PR titles).
  const errorText = [body?.message, ...(Array.isArray(body?.errors) ? body.errors.flatMap((e) => [e?.message, e?.type]) : [])].filter(Boolean).join(' ');
  if ([200, 403, 429].includes(status) && SECONDARY.test(errorText)) return { kind: 'secondary', waitMs: backoff(retryAfter, attempt) };
  const gqlLimited = Array.isArray(body?.errors) && body.errors.some((e) => e.type === 'RATE_LIMITED');
  if (((status === 403 || status === 429) && remaining === '0') || gqlLimited) return { kind: 'primary', waitMs: reset ? Math.max(0, reset * 1000 - now) + 5_000 : backoff(retryAfter, attempt) };
  if (status === 429) return { kind: 'secondary', waitMs: backoff(retryAfter, attempt) };
  return null;
}
```

- [ ] **Step 4: Run the tests.** Run `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Commit with the message "Add request queue helpers".

### Task 4: Generalise `scripts/compute.mjs`

**Files:**
- Modify: `scripts/compute.mjs`
- Test: `test/compute.test.mjs`

Background:
- `computeAll(rawByRepo, { year, diffChars })` currently reads `rawByRepo[repo].veterans`, so newcomers get filtered by `veterans`.
- It uses `repoShort()` for repo keys and hardcodes `PDJB`.
- `flatten()` sets `pr.repo` from the map key and must stay that way.

- [ ] **Step 1: Update the existing tests to the new shape.** In `test/compute.test.mjs`:
  - `const human = (login) => ({ login, isBot: false });`
  - Change every `computeAll(x, { year: 2026, diffChars })` call to `computeAll(x, { year: 2026, name: 'Test', diffChars, veterans: [] })`. Remove any `veterans: []` entries inside the `rawByRepo` values. Where a test relied on veterans, move them into the options.
  - The `isBot` test asserts `isBot({ login: 'x', isBot: true }) === true`, `isBot({ login: 'renovate[bot]', isBot: false }) === true` and `isBot({ login: 'alice', isBot: false }) === false`. Any bot author built with `__typename: 'Bot'` becomes `isBot: true`.
  - Ticket and word tests pass the prefix: `ticketStats(prs, 'PDJB')` and `titleWords(prs, 'PDJB')`.
  - Repo keys in assertions become full names. For example, file stats expect `repo: 'org/repo'`, and any `byRepo.repo` lookups become `byRepo['org/repo']`.
- [ ] **Step 2: Add the new failing tests.**

```js
import { detectTicketPrefix } from '../scripts/compute.mjs';

test('detectTicketPrefix finds the dominant prefix and ignores tech words', () => {
  const titles = ['PDJB-1 a', 'PDJB-2 b', 'pdjb 3 c', '[PDJB-4] d', 'PDJB-5: e', 'Bump node 20', 'Use HTTP-2', 'UTF-8 fix', 'f', 'g'];
  assert.equal(detectTicketPrefix(titles.map((title) => pr({ title }))), 'PDJB');
  assert.equal(detectTicketPrefix(['Use HTTP-2', 'UTF-8', 'a', 'b', 'c', 'd'].map((title) => pr({ title }))), null);
  assert.equal(detectTicketPrefix([0, 1, 2, 3].map((i) => pr({ title: `ABC-${i}` }))), null); // fewer than 5 PRs
  assert.equal(detectTicketPrefix([...Array(5).fill('ABC-1 x'), ...Array(60).fill('plain')].map((title) => pr({ title }))), null); // under 10%
  assert.equal(detectTicketPrefix(['Bump a to 1.2', 'Bump b to 2.0', 'Bump c to 3', 'Bump d to 4.1', 'Bump e to 5', '[v3-1-test] f', '[v3-1-test] g', '[v3-1-test] h', '[v3-1-test] i', '[v3-1-test] j'].map((title) => pr({ title }))), null); // words and versions
});

test('ticket and word stats cope with no prefix', () => {
  assert.deepEqual(ticketStats([pr({ title: 'x' })], null), { prefix: null, distinct: 0, prsWithTicket: 0, top: [] });
  const words = titleWords([pr({ title: 'PRSD-NONE: landlord page' })], null).map((w) => w.word);
  assert.deepEqual(words, ['landlord', 'page']);
});

test('computeAll adds meta, keys repos by full name, and survives sparse data', async () => {
  const lone = pr({ title: 'only one' });
  const stats = await computeAll({ 'a/api': { prs: [lone] }, 'b/api': { prs: [] } }, { year: 2026, name: 'Tiny', diffChars: async () => 1, veterans: null });
  assert.deepEqual(stats.meta, { name: 'Tiny', repos: ['a/api', 'b/api'], year: 2026, generatedAt: stats.generatedAt, provider: 'github' });
  assert.deepEqual(Object.keys(stats.byRepo), ['a/api', 'b/api']);
  assert.equal(stats.biggest.repo, 'a/api');
  assert.equal(stats.newcomers, null);
  assert.deepEqual(stats.reviews.topReviewers, []);
  assert.equal(stats.tickets.prefix, null);
  const empty = await computeAll({ 'a/api': { prs: [] } }, { year: 2026, name: 'Empty', diffChars: async () => 1, veterans: [] });
  assert.equal(empty.totals.prs, 0);
  assert.equal(empty.biggest, null);
  assert.equal(empty.smallest, null);
  assert.equal(empty.longest, null);
});
```

- [ ] **Step 3: Run the tests.** Run `npm test`. Expected: the new and updated tests FAIL.
- [ ] **Step 4: Implement** in `scripts/compute.mjs`:
  1. Delete `TICKET_RE` and `repoShort`. Add `none` to `STOP_WORDS`.
  2. Change `isBot` to `export const isBot = (a) => !a || a.isBot === true || /\[bot\]$|^dependabot|^renovate/i.test(a.login);`
  3. In `summarise`, set `repo: pr.repo` and remove the `avatar` line.
  4. Add the following after `STOP_WORDS`. The lazy prefix makes `PDJB1234` yield `PDJB` rather than `PDJB123`.

```js
const PREFIX_RE = /\b([A-Za-z][A-Za-z0-9]{1,9}?)[-_ ]?(\d{1,6})\b/g;
const NOT_TICKETS = new Set('HTTP HTTPS UTF ISO SHA PR CVE ES TLS SSL IPV OAUTH MD H V JDK JAVA NODE PY PYTHON GO RFC RELEASE SPRINT PHASE VERSION STEP PART ISSUE'.split(' '));
// English words like "to" in "Bump foo to 1.2" and version tags like "v3" are never ticket prefixes.
const ENGLISH = new Set([...STOP_WORDS].filter((w) => w !== 'pdjb' && w !== 'prsd'));
const notTicket = (p) => NOT_TICKETS.has(p) || ENGLISH.has(p.toLowerCase()) || /^[A-Z]\d+$/.test(p);

/** The most common "ABC-123"-style title prefix, counted once per PR. Needs ≥5 PRs and ≥10% of all PRs, else null. */
export function detectTicketPrefix(prs) {
  const counts = new Map();
  for (const pr of prs) {
    const found = new Set([...pr.title.matchAll(PREFIX_RE)].map((m) => m[1].toUpperCase()).filter((p) => !notTicket(p)));
    for (const p of found) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return best && best[1] >= 5 && best[1] >= prs.length * 0.1 ? best[0] : null;
}
const ticketRe = (prefix, flags = 'gi') => new RegExp(`\\b${prefix}[-_ ]?(\\d{1,6})\\b`, flags);
```

  5. `ticketStats(prs, prefix)`:
     - If `!prefix`, return `{ prefix: null, distinct: 0, prsWithTicket: 0, top: [] }`.
     - Otherwise, use `ticketRe(prefix)` where the old code used `TICKET_RE`, and build IDs with `` `${prefix}-${m[1]}` ``.
     - Count `prsWithTicket` with `ticketRe(prefix, 'i').test(p.title)`.
     - Use `repo: p.repo` in the PR list.
     - Add `prefix` to the returned object.
  6. `titleWords(prs, prefix, n = 40)`: replace the hardcoded `(PDJB|PRSD)` replace with:
     ```js
     let t = pr.title.replace(/\b[a-z][a-z0-9]{1,9}[-_]none\b/gi, ' ');
     if (prefix) t = t.replace(ticketRe(prefix), ' ');
     ```
     Then run the existing lowercase and split pipeline on `t`.
  7. In `fileStats`, use ``const key = `${pr.repo}:${f.path}`;``. `split` already uses the first `:`, and full repo names never contain one.
  8. `newcomers(veterans, humanPrs)`:
     - If `veterans === null`, return `null`.
     - Otherwise, `const vets = new Set(veterans)`.
     - Drop the `avatar` field from the result.
  9. Change the signature to `computeAll(rawByRepo, { year, name, provider = 'github', diffChars, veterans = [] })`:
     - `const prefix = detectTicketPrefix(human);`
     - Key `byRepo` by the full `repo`.
     - Use `biggest: biggest.pr ? summarise(…) : null`, and apply the same null guard to `smallest`, `longest` and `shortest`. Wherever the existing code calls `summarise` on a possibly-undefined PR, guard it.
     - Set `tickets: ticketStats(human, prefix)`, `titleWords: titleWords(human, prefix)` and `newcomers: newcomers(veterans, human)`.
     - Remove the top-level `repos`. Keep the top-level `year` and `generatedAt`.
     - Add `meta: { name, repos: Object.keys(rawByRepo), year, generatedAt, provider }`, using the same `generatedAt` value.
  10. Run every helper over an empty list and fix any that throw. `rhythm([])`, `busiestDays([])`, `reviewStats([])`, `median([])` and `biggestCodePrs([])` must all return without error; for empty lists, `median` returns `0`.
- [ ] **Step 5: Run the tests.** Run `npm test`. Expected: all PASS.
- [ ] **Step 6: Commit.** Commit with the message "compute: provider-neutral input, ticket auto-detect, meta, sparse safety".

---

## Chunk 2: GitHub provider, buildWrap and migration

### Task 5: Provider HTTP client

**Files:**
- Create: `scripts/providers/github.mjs`
- Test: `test/github.test.mjs`

- [ ] **Step 1: Write the failing tests.** Create `test/github.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, TooBigError, DeferError, ApiError } from '../scripts/providers/github.mjs';

const res = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const fake = (replies) => async () => replies.shift();

test('client waits out a secondary limit then succeeds', async () => {
  const waits = [];
  const client = createClient({ token: 't', fetch: fake([res(200, { errors: [{ message: 'You have exceeded a secondary rate limit' }] }), res(200, { data: { ok: 1 } })]), sleep: async (ms) => { waits.push(ms); }, now: () => 0 });
  assert.deepEqual(await client.graphql('query{ok}'), { ok: 1 });
  assert.deepEqual(waits, [60_000]);
  assert.equal(client.used.graphql, 1);
});

test('client defers when a wait would exceed the wrap time budget', async () => {
  const client = createClient({ token: 't', fetch: async () => res(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4000' }), sleep: async () => {}, now: () => 0, limits: { ms: 60_000 } });
  await assert.rejects(client.rest('/x'), DeferError);
});

test('client enforces request budgets and surfaces API errors', async () => {
  const client = createClient({ token: 't', fetch: async () => res(200, { data: {} }), sleep: async () => {}, now: () => 0, limits: { graphql: 2 } });
  await client.graphql('q');
  await client.graphql('q');
  await assert.rejects(client.graphql('q'), TooBigError);
  const notFound = createClient({ token: 't', fetch: async () => res(404, { message: 'Not Found' }), sleep: async () => {}, now: () => 0 });
  await assert.rejects(notFound.rest('/repos/a/b'), (e) => e instanceof ApiError && e.status === 404);
});
```

- [ ] **Step 2: Run the tests.** Run `npm test`. Expected: FAIL because the module is missing.
- [ ] **Step 3: Implement.** Create `scripts/providers/github.mjs` with the client:

```js
// GitHub provider. Everything host-specific lives here; it returns provider-neutral RawPR objects (see README.md).
import { execFileSync } from 'node:child_process';
import { classifyRateLimit, monthWindows, splitWindow } from '../requests.mjs';

export class TooBigError extends Error {}
export class DeferError extends Error {}
export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const API = 'https://api.github.com';
export const DEFAULT_LIMITS = { graphql: 450, diffs: 150, ms: 60 * 60_000 };
// One search pacer per process (spec: searches are paced across the whole run, not per wrap).
let lastSearch = -Infinity;

export function defaultToken() {
  return process.env.GITHUB_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
}

/**
 * One client per wrap: `limits` are per-wrap budgets. `jobDeadline` (epoch ms) makes long rate-limit waits defer
 * instead of running past the Actions job timeout.
 */
export function createClient({ token = defaultToken(), fetch: doFetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, limits = {}, jobDeadline = Infinity } = {}) {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const start = now();
  const used = { graphql: 0, diffs: 0 };

  async function request(url, init = {}, { text = false, budget } = {}) {
    if (budget && ++used[budget] > L[budget]) throw new TooBigError(`needs more than ${L[budget]} ${budget} requests`);
    for (let attempt = 0, failures = 0; ;) {
      if (now() - start > L.ms) throw new TooBigError('took longer than the time limit');
      let r;
      try {
        r = await doFetch(url, { ...init, headers: { authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'github-wrapped', ...init.headers } });
      } catch (e) {
        if (++failures >= 5) throw e;
        await sleep(2000 * failures);
        continue;
      }
      const raw = await r.text();
      let body = {};
      if (!text || !r.ok) try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const limit = classifyRateLimit({ status: r.status, headers: r.headers, body }, { now: now(), attempt });
      if (limit) {
        const resumeAt = now() + limit.waitMs;
        if (resumeAt - start > L.ms || resumeAt > jobDeadline) throw new DeferError(`rate limited (${limit.kind})`);
        await sleep(limit.waitMs);
        attempt++;
        continue;
      }
      if (r.status >= 500 && ++failures < 5) { await sleep(2000 * failures); continue; }
      if (!r.ok) throw new ApiError(`${init.method ?? 'GET'} ${url}: ${r.status} ${body.message ?? ''}`.trim(), r.status);
      if (text) return raw;
      if (body.errors?.length) throw new ApiError(`GraphQL: ${JSON.stringify(body.errors).slice(0, 300)}`, r.status);
      return body;
    }
  }

  return {
    used,
    graphql: async (query, variables = {}) => (await request(`${API}/graphql`, { method: 'POST', body: JSON.stringify({ query, variables }) }, { budget: 'graphql' })).data,
    rest: (path, { body, ...init } = {}) => request(path.startsWith('http') ? path : `${API}${path}`, { ...init, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    diff: (path) => request(`${API}${path}`, { headers: { accept: 'application/vnd.github.diff' } }, { text: true, budget: 'diffs' }),
    async search(path) {
      const wait = lastSearch + 2100 - now();
      if (wait > 0) await sleep(wait);
      lastSearch = now();
      return request(`${API}${path}`);
    },
  };
}
```

- [ ] **Step 4: Run the tests.** Run `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Commit with the message "Add GitHub provider client with budgets and rate-limit handling".

### Task 6: Provider data functions and README

**Files:**
- Modify: `scripts/providers/github.mjs`
- Create: `scripts/providers/README.md`

- [ ] **Step 1: Append the provider functions** to `github.mjs`. The PR fields mirror the old `scripts/fetch.mjs`.

```js
const PR_FIELDS = `number title url createdAt mergedAt additions deletions changedFiles
  author { login __typename }
  files(first: 100) { pageInfo { hasNextPage endCursor } nodes { path additions deletions } }
  reviews(first: 100) { pageInfo { hasNextPage endCursor } nodes { author { login __typename } state submittedAt comments { totalCount } } }`;
const SEARCH_QUERY = `query($q: String!, $cursor: String) { search(query: $q, type: ISSUE, first: 25, after: $cursor) {
  issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${PR_FIELDS} } } } }`;
const COUNT_QUERY = 'query($q: String!) { search(query: $q, type: ISSUE, first: 0) { issueCount } }';
const more = (key, fields) => `query($owner: String!, $name: String!, $number: Int!, $cursor: String) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { ${key}(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { ${fields} } } } } }`;
const MORE_FILES = more('files', 'path additions deletions');
const MORE_REVIEWS = more('reviews', 'author { login __typename } state submittedAt comments { totalCount }');

const cohortQuery = (repo, w) => `repo:${repo.fullName} is:pr is:merged base:${repo.defaultBranch} created:${w.from}..${w.to} sort:created-asc`;
const toAuthor = (a) => (a ? { login: a.login, isBot: a.__typename === 'Bot' } : null);

export const name = 'github';
export const avatarUrl = (login) => `https://github.com/${encodeURIComponent(login)}.png?size=240`;
export const profileUrl = (login) => `https://github.com/${encodeURIComponent(login)}`;

/** { fullName, defaultBranch, public, webUrl }, or null if the repo doesn't exist or can't be seen. */
export async function resolveRepo(client, ref) {
  try {
    const r = await client.rest(`/repos/${ref}`);
    return { fullName: r.full_name, defaultBranch: r.default_branch, public: !r.private && r.visibility !== 'internal', webUrl: r.html_url };
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403 || e.status === 451)) return null;
    throw e;
  }
}

export async function countCohort(client, repo, year) {
  const d = await client.graphql(COUNT_QUERY, { q: cohortQuery(repo, { from: `${year}-01-01`, to: `${year}-12-31` }) });
  return d.search.issueCount;
}

async function completeConnection(client, repo, pr, key, query) {
  let page = pr[key] ?? { nodes: [], pageInfo: { hasNextPage: false } }; // `files` is null for very large diffs
  const nodes = [...page.nodes];
  const [owner, nm] = repo.fullName.split('/');
  while (page.pageInfo.hasNextPage) {
    const d = await client.graphql(query, { owner, name: nm, number: pr.number, cursor: page.pageInfo.endCursor });
    page = d.repository.pullRequest[key];
    nodes.push(...page.nodes);
  }
  return nodes;
}

/** Every PR created in `year` (UTC) and merged into the repo's default branch, as RawPR objects. */
export async function fetchCohort(client, repo, year, { log = () => {} } = {}) {
  const found = [];
  const queue = monthWindows(year);
  while (queue.length) {
    const w = queue.shift();
    let cursor = null;
    let first = true;
    do {
      const d = await client.graphql(SEARCH_QUERY, { q: cohortQuery(repo, w), cursor });
      if (first && d.search.issueCount > 1000) { // search caps results at 1,000: split the window and retry
        const halves = splitWindow(w);
        if (!halves) throw new TooBigError(`more than 1,000 PRs on ${w.from}`);
        queue.unshift(...halves);
        break;
      }
      first = false;
      for (const n of d.search.nodes) if (n?.number) found.push(n);
      cursor = d.search.pageInfo.hasNextPage ? d.search.pageInfo.endCursor : null;
      log(`  ${repo.fullName}: ${found.length} PRs`);
    } while (cursor);
  }
  const out = [];
  for (const pr of found) {
    const files = await completeConnection(client, repo, pr, 'files', MORE_FILES);
    const reviews = await completeConnection(client, repo, pr, 'reviews', MORE_REVIEWS);
    out.push({
      repo: repo.fullName, number: pr.number, title: pr.title, url: pr.url, createdAt: pr.createdAt, mergedAt: pr.mergedAt,
      additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles, author: toAuthor(pr.author),
      files: files.map(({ path, additions, deletions }) => ({ path, additions, deletions })),
      reviews: reviews.map((r) => ({ author: toAuthor(r.author), state: r.state, submittedAt: r.submittedAt, comments: { totalCount: r.comments.totalCount } })),
    });
  }
  return out;
}

/** Logins with a merged PR created before `year` into any of `repos`. Returns null if there are too many authors to check. */
export async function fetchVeterans(client, repos, year, logins, { max = 150 } = {}) {
  if (logins.length > max) return null;
  const byBase = new Map();
  for (const r of repos) byBase.set(r.defaultBranch, [...(byBase.get(r.defaultBranch) ?? []), r]);
  const veterans = [];
  for (const login of logins) {
    for (const [base, rs] of byBase) {
      const q = `is:pr is:merged author:${login} created:<${year}-01-01 base:${base} ${rs.map((r) => `repo:${r.fullName}`).join(' ')}`;
      const res = await client.search(`/search/issues?per_page=1&q=${encodeURIComponent(q)}`);
      if (res.total_count > 0) { veterans.push(login); break; }
    }
  }
  return veterans;
}

export const fetchDiff = (client, fullName, number) => client.diff(`/repos/${fullName}/pulls/${number}`);
```

- [ ] **Step 2: Write `scripts/providers/README.md`.** It should be about 40 lines and cover:
  - **Provider interface.** Each provider exports `name`, `resolveRepo`, `countCohort`, `fetchCohort`, `fetchVeterans`, `fetchDiff`, `avatarUrl` and `profileUrl`, with the signatures shown above.
  - **`RawPR` shape:**

    ```
    { repo, number, title, url, createdAt, mergedAt, additions, deletions, changedFiles,
      author: { login, isBot } | null,
      files: [{ path, additions, deletions }],
      reviews: [{ author, state, submittedAt, comments: { totalCount } }] }
    ```

  - **Cohort definition.** A wrap covers every PR *created* in the calendar year (UTC) and merged into each repo's default branch. PRs by bots (`author.isBot`) are fetched but excluded from people stats by `compute.mjs`.
  - **Rules.** `compute.mjs` and the player must never call a host API. Adding GitLab means writing `providers/gitlab.mjs` and passing it to `buildWrap`; nothing else should need to change.
- [ ] **Step 3: Live smoke test.** Run:

```powershell
cd C:\Users\aleman\IdeaProjects\prs-wrapped; node -e "import('./scripts/providers/github.mjs').then(async (g) => { const c = g.createClient(); const r = await g.resolveRepo(c, 'communitiesuk/prsdb-infra'); console.log(r, await g.countCohort(c, r, 2026), await g.resolveRepo(c, 'TheMann77/definitely-not-a-repo')); })"
```

  Expected:
  - The repo object with `defaultBranch: 'main'` and `public: true`.
  - A count of about 165.
  - `null` for the missing repo.
- [ ] **Step 4: Add a fake-client test for `fetchCohort`.** Append to `test/github.test.mjs` (add `fetchCohort` to the import):

```js
test('fetchCohort splits a window with over 1,000 results and keeps every PR', async () => {
  const node = (n) => ({ number: n, title: `t${n}`, url: '', createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-02T00:00:00Z', additions: 1, deletions: 0, changedFiles: 1,
    author: { login: 'a', __typename: 'User' }, files: null, reviews: { nodes: [], pageInfo: { hasNextPage: false } } });
  const queries = [];
  const client = { graphql: async (_q, { q }) => {
    queries.push(q);
    const big = q.includes('created:2026-01-01..2026-01-31');
    return { search: { issueCount: big ? 1001 : 1, pageInfo: { hasNextPage: false }, nodes: big ? [] : [node(queries.length)] } };
  } };
  const prs = await fetchCohort(client, { fullName: 'o/r', defaultBranch: 'main' }, 2026);
  assert.ok(queries.some((q) => q.includes('created:2026-01-01..2026-01-16')));
  assert.ok(queries.some((q) => q.includes('created:2026-01-17..2026-01-31')));
  assert.equal(prs.length, 13); // two January halves + Feb..Dec
  assert.deepEqual(prs[0].files, []);
  assert.deepEqual(prs[0].author, { login: 'a', isBot: false });
});
```

  Run `npm test`. Expected: PASS. (January 2026 has 31 days; `splitWindow` gives 1–16 and 17–31.)
- [ ] **Step 5: Commit.** Commit with the message "GitHub provider: cohort search, veterans, diffs".

### Task 7: `buildWrap`, the CLI, and the PRS migration

**Files:**
- Create: `scripts/build-wrap.mjs`
- Rewrite: `scripts/build-data.mjs`
- Modify: `package.json`
- Delete: `scripts/fetch.mjs`, `data/2026.json`, `data/index.json`
- Create: `data/wraps/<prs-id>.json`
- Test: `test/build-wrap.test.mjs`

- [ ] **Step 1: Create `scripts/build-wrap.mjs`.**

```js
// Fetches (with an optional on-disk cache) and computes one wrap. Shared by the CLI and the request processor.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as github from './providers/github.mjs';
import { computeAll, charChange, isBot } from './compute.mjs';
import { MIN_HUMAN_PRS } from './requests.mjs';

export class NotEnoughActivityError extends Error {}

const fileSafe = (fullName) => fullName.replace('/', '__');

/** `repos` are resolved repo objects from provider.resolveRepo. */
export async function buildWrap({ name, repos, year, client, provider = github, cacheDir = null, refresh = false, log = () => {} }) {
  const raw = {};
  for (const repo of repos) {
    const file = cacheDir && join(cacheDir, `${fileSafe(repo.fullName)}.json`);
    if (file && !refresh && existsSync(file)) {
      raw[repo.fullName] = JSON.parse(readFileSync(file, 'utf8'));
      log(`  ${repo.fullName}: using cache`);
      continue;
    }
    raw[repo.fullName] = { prs: await provider.fetchCohort(client, repo, year, { log }) };
    if (file) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify(raw[repo.fullName])); }
  }
  const humans = Object.values(raw).flatMap((r) => r.prs).filter((p) => !isBot(p.author));
  if (humans.length < MIN_HUMAN_PRS) throw new NotEnoughActivityError(`only ${humans.length} PRs by people (need ${MIN_HUMAN_PRS})`);
  const logins = [...new Set(humans.map((p) => p.author.login))];
  const veterans = await provider.fetchVeterans(client, repos, year, logins);
  const diffDir = cacheDir && join(cacheDir, 'diffs');
  const linesOf = new Map(Object.entries(raw).flatMap(([fullName, r]) => r.prs.map((p) => [`${fullName}#${p.number}`, p.additions + p.deletions])));
  return computeAll(raw, {
    year, name, provider: provider.name, veterans,
    // Diffs only break ties, so a refused or over-budget diff falls back to the line count rather than failing the wrap.
    diffChars: async (fullName, number) => {
      const f = diffDir && join(diffDir, `${fileSafe(fullName)}__${number}.diff`);
      if (f && existsSync(f)) return charChange(readFileSync(f, 'utf8'));
      let text;
      try {
        text = await provider.fetchDiff(client, fullName, number);
      } catch (e) {
        if (!(e instanceof github.TooBigError || e instanceof github.ApiError)) throw e;
        log(`  ${fullName}#${number}: diff unavailable (${e.message}), using line count`);
        return linesOf.get(`${fullName}#${number}`) ?? 0;
      }
      if (f) { mkdirSync(diffDir, { recursive: true }); writeFileSync(f, text); }
      return charChange(text);
    },
  });
}
```

  Veterans are not cached. The CLI re-runs them each time, which takes about 30 searches and roughly a minute. That is acceptable.
- [ ] **Step 1b: Test the activity guard.** Create `test/build-wrap.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWrap, NotEnoughActivityError } from '../scripts/build-wrap.mjs';

const pr = (n, author) => ({ repo: 'o/r', number: n, title: `t${n}`, url: '', createdAt: '2026-03-01T10:00:00Z', mergedAt: '2026-03-01T11:00:00Z',
  additions: 1, deletions: 1, changedFiles: 1, author, files: [{ path: 'a', additions: 1, deletions: 1 }], reviews: [] });
const fakeProvider = (prs) => ({ name: 'fake', fetchCohort: async () => prs, fetchVeterans: async () => [], fetchDiff: async () => '' });
const bot = { login: 'dependabot[bot]', isBot: true };

test('buildWrap rejects bot-only and nearly-bot-only cohorts', async () => {
  const repos = [{ fullName: 'o/r', defaultBranch: 'main' }];
  const botsOnly = Array.from({ length: 30 }, (_, i) => pr(i + 1, bot));
  await assert.rejects(buildWrap({ name: 'X', repos, year: 2026, client: {}, provider: fakeProvider(botsOnly) }), NotEnoughActivityError);
  const fourHumans = [...botsOnly, ...[1, 2, 3, 4].map((i) => pr(100 + i, { login: `h${i}`, isBot: false }))];
  await assert.rejects(buildWrap({ name: 'X', repos, year: 2026, client: {}, provider: fakeProvider(fourHumans) }), NotEnoughActivityError);
});
```

  Run `npm test`. Expected: PASS. The guard runs before veterans or diffs are fetched, so the fake provider's other methods are never needed.
- [ ] **Step 2: Rewrite `scripts/build-data.mjs`.**

```js
// Usage: npm run data -- --name PRS --repos communitiesuk/prsdb-webapp,communitiesuk/prsdb-infra --year 2026 [--refresh]
// Builds data/wraps/<id>.json locally. Raw API responses are cached in data/raw/<id>/ (gitignored).
import { mkdirSync, writeFileSync } from 'node:fs';
import * as github from './providers/github.mjs';
import { buildWrap } from './build-wrap.mjs';
import { validateRequest } from '../assets/shared/validate.js';
import { wrapId } from './requests.mjs';

const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const v = validateRequest({ name: arg('name'), repos: (arg('repos') ?? '').split(','), year: arg('year') ?? new Date().getUTCFullYear() });
if (!v.ok) { console.error(v.errors.join('\n')); process.exit(1); }

const client = github.createClient({ limits: { graphql: Infinity, diffs: Infinity, ms: Infinity } });
const repos = [];
for (const ref of v.value.repos) {
  const r = await github.resolveRepo(client, ref);
  if (!r?.public) { console.error(`${ref} doesn't exist or isn't public`); process.exit(1); }
  repos.push(r);
}
const id = wrapId(v.value.name, repos.map((r) => r.fullName), v.value.year);
console.log(`Building ${v.value.name} Wrapped ${v.value.year} → ${id}`);
const stats = await buildWrap({ ...v.value, repos, client, cacheDir: `data/raw/${id}`, refresh: args.includes('--refresh'), log: console.log });
mkdirSync('data/wraps', { recursive: true });
writeFileSync(`data/wraps/${id}.json`, JSON.stringify(stats, null, 2));
console.log(`Wrote data/wraps/${id}.json (${stats.totals.prs} human PRs, ${stats.bots.prs} bot PRs)`);
```

  In `package.json`, set `"description": "Spotify Wrapped-style year in review for GitHub repositories"`.
- [ ] **Step 3: Migrate PRS 2026.** This takes about 5 minutes. Run it with `initial_wait` of at least 400.

```powershell
cd C:\Users\aleman\IdeaProjects\prs-wrapped; node scripts/build-data.mjs --name PRS --repos communitiesuk/prsdb-webapp,communitiesuk/prsdb-infra --year 2026
```

  Expected: `Wrote data/wraps/prs-2026-xxxxxxxx.json`. Record the ID; Task 11 needs it.
- [ ] **Step 4: Regression check against the old output.** Write a throwaway `tmp-compare.mjs` that loads `data/2026.json` (old) and the new file, then prints `OK` or `DIFF` with both values for each of:
  - `totals.prs`, `totals.additions`, `totals.deletions`, `totals.authors`, `totals.medianMergeMs`
  - `topAuthors` (JSON)
  - `biggest.number`, `smallest.number`, `longest.number`, `shortest.number`
  - `reviews.total`, `reviews.topReviewers`, `reviews.topCommenters`, `reviews.flawlessTotal`
  - `tickets.top[0].ticket` (new `tickets.prefix` must be `'PDJB'`)
  - `titleWords.slice(0, 5)`
  - `files.topByEdits[0].path`, `files.topByLines[0].path`
  - `busiestDays.team`
  - `newcomers.length`

  Run it. `newcomers` may differ, because veterans now require `is:merged` and search across both repos; note the difference. Everything else should match. Values may be marginally higher only because PRs merged since the old snapshot are now included.

  If a value differs for any other reason, investigate before continuing. Likely causes are:
  - the search date-boundary semantics (UTC);
  - PRSD-number tokens in titles, where `prsd` is a stop word and digits are dropped, so they should be unaffected;
  - `repo` keys.

  Afterwards, delete `tmp-compare.mjs`.
- [ ] **Step 5: Delete the old files.** Run:

  ```powershell
  git rm scripts/fetch.mjs data/2026.json data/index.json
  Remove-Item -Recurse data/raw/2026
  ```

  `data/raw` is gitignored. Then run `npm test`; expected: PASS. Run `Select-String -Path scripts\*.mjs,assets\*.js -Pattern 'fetch.mjs|index.json|data/\$\{year\}'`. It should only match lines in `assets/app.js`, which Task 11 replaces.
- [ ] **Step 6: Commit.**

  ```powershell
  git add scripts test package.json data/wraps
  ```

  Commit with the message "buildWrap + CLI; migrate PRS 2026 to data/wraps".

  Note: the live site's player still reads `data/2026.json` until Task 11. **Do not push** until Chunk 4 is done.

---

## Chunk 3: Request pipeline (config, issue form, processor, workflow)

### Task 8: Config and issue form

**Files:**
- Create: `site.config.json`
- Create: `.github/ISSUE_TEMPLATE/wrap.yml`
- Create: `.github/ISSUE_TEMPLATE/config.yml`

- [ ] **Step 1: Create `site.config.json`.**

```json
{
  "siteRepo": "TheMann77/prs-wrapped",
  "siteUrl": "https://themann77.github.io/prs-wrapped/"
}
```

- [ ] **Step 2: Create `.github/ISSUE_TEMPLATE/wrap.yml`.** The field ids must be `name`, `repos` and `year`, because the create page pre-fills them by id.

```yaml
name: Wrap request
description: Ask for a GitHub Wrapped for up to 5 public repositories
title: Wrap request
labels: [wrap-request]
body:
  - type: markdown
    attributes:
      value: "Check the details below and press **Submit new issue**. A bot will comment here with your link, usually within 15 minutes."
  - type: input
    id: name
    attributes:
      label: Wrap name
      description: "Shown as '<name> Wrapped'. 1–30 letters, numbers, spaces or & ' . _ -"
      placeholder: PRS
    validations:
      required: true
  - type: textarea
    id: repos
    attributes:
      label: Repositories
      description: 1–5 public GitHub repositories, one per line, as owner/name
      placeholder: "communitiesuk/prsdb-webapp\ncommunitiesuk/prsdb-infra"
    validations:
      required: true
  - type: input
    id: year
    attributes:
      label: Year
      placeholder: "2026"
    validations:
      required: true
```

- [ ] **Step 3: Create `.github/ISSUE_TEMPLATE/config.yml`** containing the single line `blank_issues_enabled: true`.
- [ ] **Step 4: Commit.** Commit with the message "Add site config and wrap request issue form".

### Task 9: `scripts/process-requests.mjs`

**Files:**
- Create: `scripts/process-requests.mjs`

All the decision logic is already unit-tested in `requests.mjs` and `validate.js`. This file is the orchestration, and it is verified end to end in Task 15. Its behaviour must match the spec's "Processor" steps; re-read them before starting.

There are two clients:
- `site` talks to the site repo, with unlimited budgets.
- A fresh per-request `client` carries that wrap's budgets: 450 GraphQL requests, 150 diffs and 60 minutes.

- [ ] **Step 1: Implement.**

```js
// Drains the open wrap-request issues. Run by .github/workflows/wrap.yml with GITHUB_TOKEN.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as github from './providers/github.mjs';
import { buildWrap, NotEnoughActivityError } from './build-wrap.mjs';
import { validateRequest } from '../assets/shared/validate.js';
import { parseIssueBody, wrapId, capExceeded, findReusable, estimateCost, MAX_PRS, MIN_PRS, DAILY_CAP } from './requests.mjs';

const config = JSON.parse(readFileSync('site.config.json', 'utf8'));
const SITE_REPO = process.env.GITHUB_REPOSITORY || config.siteRepo;
const RUN_URL = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${SITE_REPO}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';
const JOB_DEADLINE = Date.now() + 170 * 60_000; // the job's timeout-minutes is 180
const QUEUED_MARK = '<!-- wrap:queued -->';
const MAX_DEFERRALS = 3;
const LABELS = { 'wrap-request': '7c3aed', 'wrap-failed': 'd73a4a', 'wrap-queued': 'fbca04' };
const UNLIMITED = { graphql: Infinity, diffs: Infinity, ms: Infinity };

const site = github.createClient({ limits: UNLIMITED, jobDeadline: JOB_DEADLINE });
const api = (path, init) => site.rest(`/repos/${SITE_REPO}${path}`, init);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const shareLink = (id) => `${config.siteUrl}?w=${id}`;
const comment = (n, body) => api(`/issues/${n}/comments`, { method: 'POST', body: { body } });
const close = (n, reason = 'completed') => api(`/issues/${n}`, { method: 'PATCH', body: { state: 'closed', state_reason: reason } });
const addLabel = (n, l) => api(`/issues/${n}/labels`, { method: 'POST', body: { labels: [l] } });
const removeLabel = (n, l) => api(`/issues/${n}/labels/${l}`, { method: 'DELETE' }).catch(() => {});

async function fail(n, message) {
  await comment(n, `😢 ${message}`);
  await addLabel(n, 'wrap-failed');
  await removeLabel(n, 'wrap-queued');
  await close(n, 'not_planned');
}

async function paginate(path) {
  const out = [];
  for (let page = 1; ; page++) {
    const batch = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    out.push(...batch.filter((i) => !i.pull_request));
    if (batch.length < 100) return out;
  }
}

function syncMain() {
  try { git('rebase', '--abort'); } catch { /* no rebase in progress */ }
  git('fetch', 'origin', 'main');
  git('reset', '--hard', 'origin/main');
}

function readWraps() {
  if (!existsSync('data/wraps')) return [];
  return readdirSync('data/wraps').filter((f) => f.endsWith('.json') && f !== 'demo.json')
    .map((f) => ({ id: f.slice(0, -5), stats: JSON.parse(readFileSync(`data/wraps/${f}`, 'utf8')) }));
}

/** Writes, commits and pushes one wrap. On a push race, rebase; if that fails, reset and rewrite. Up to 3 attempts. */
function commitWrap(id, stats, issueNumber) {
  for (let attempt = 1; ; attempt++) {
    mkdirSync('data/wraps', { recursive: true });
    writeFileSync(`data/wraps/${id}.json`, JSON.stringify(stats, null, 2));
    git('add', `data/wraps/${id}.json`);
    if (!git('status', '--porcelain')) return; // identical content is already on main
    git('commit', '-m', `Add wrap ${id} (#${issueNumber})`);
    try { git('push', 'origin', 'HEAD:main'); return; } catch (e) {
      if (attempt >= 3) throw e;
      try { git('pull', '--rebase', 'origin', 'main'); git('push', 'origin', 'HEAD:main'); return; } catch { syncMain(); }
    }
  }
}

/** Requests one Pages build for HEAD and waits up to 10 minutes. Returns 'built', 'errored' or 'timeout'. */
async function publish() {
  const head = git('rev-parse', 'HEAD');
  await api('/pages/builds', { method: 'POST' });
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 10_000));
    const b = await api('/pages/builds/latest');
    if (b.commit === head && ['built', 'errored'].includes(b.status)) return b.status;
  }
  return 'timeout';
}

/**
 * Deferral is recorded as a marker comment on each deferral, rather than a single comment, so the count survives
 * across runs. The spec's "fail after 3 deferrals" rule reads it back.
 */
async function defer(issue) {
  const comments = await api(`/issues/${issue.number}/comments?per_page=100`);
  // This would be deferral number MAX_DEFERRALS, so fail instead (spec: "deferred on 3 separate runs fails").
  if (comments.filter((c) => c.body?.includes(QUEUED_MARK)).length >= MAX_DEFERRALS - 1) {
    await fail(issue.number, 'GitHub API limits kept getting in the way. Please try again later.');
    return;
  }
  await addLabel(issue.number, 'wrap-queued');
  await comment(issue.number, `⏳ Queued: the GitHub API limit has been reached for now, so I'll retry automatically.${QUEUED_MARK}`);
}

/** Returns { id } when the wrap is ready to link, { stop: true } to end the run (deferred), or {} when handled (failed). */
async function processIssue(issue, recent) {
  const n = issue.number;
  if (capExceeded(issue, recent)) {
    await fail(n, `Sorry, there's a limit of ${DAILY_CAP} wrap requests per person per day. Please try again tomorrow.`);
    return {};
  }
  const v = validateRequest(parseIssueBody(issue.body));
  if (!v.ok) {
    await fail(n, `I couldn't process this request:\n\n${v.errors.map((e) => `- ${e}`).join('\n')}`);
    return {};
  }
  const { name, year } = v.value;
  const client = github.createClient({ jobDeadline: JOB_DEADLINE });
  const repos = [];
  for (const ref of v.value.repos) {
    const r = await github.resolveRepo(client, ref);
    if (!r?.public) {
      await fail(n, `\`${ref}\` doesn't exist or isn't public. Only public repositories can be wrapped.`);
      return {};
    }
    repos.push(r);
  }
  const fullNames = repos.map((r) => r.fullName);
  const id = wrapId(name, fullNames, year);
  const reuse = findReusable(readWraps(), { id, year, fullNames });
  if (reuse?.kind === 'same') return { id, reused: true };
  if (reuse?.kind === 'sibling') {
    const sibling = reuse.wrap;
    commitWrap(id, { ...sibling.stats, meta: { ...sibling.stats.meta, name, repos: fullNames } }, n);
    return { id };
  }

  let total = 0;
  for (const r of repos) total += await github.countCohort(client, r, year);
  if (total > MAX_PRS) {
    await fail(n, `These repositories have ${total.toLocaleString('en-GB')} merged PRs in ${year}, which is over the ${MAX_PRS.toLocaleString('en-GB')} limit.`);
    return {};
  }
  if (total < MIN_PRS) {
    await fail(n, `Not enough activity: only ${total} merged PRs in ${year} (at least ${MIN_PRS} are needed).`);
    return {};
  }
  const { rateLimit } = await client.graphql('query { rateLimit { remaining } }');
  if (rateLimit.remaining < estimateCost(total, repos.length) + 100) {
    await defer(issue);
    return { stop: true };
  }
  const stats = await buildWrap({ name, repos, year, client });
  commitWrap(id, stats, n);
  return { id };
}

async function main() {
  for (const [name, color] of Object.entries(LABELS)) await api('/labels', { method: 'POST', body: { name, color } }).catch(() => {});
  syncMain();
  const latest = await api('/pages/builds/latest').catch(() => null);
  if (!latest || latest.commit !== git('rev-parse', 'HEAD') || latest.status === 'errored') await api('/pages/builds', { method: 'POST' }).catch(() => {});

  const since = new Date(Date.now() - 48 * 3600_000).toISOString();
  const recent = await paginate(`/issues?labels=wrap-request&state=all&since=${since}`);
  const open = (await paginate('/issues?labels=wrap-request&state=open'))
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.number - b.number);
  const everyone = [...recent, ...open.filter((o) => !recent.some((r) => r.number === o.number))];
  const ready = [];

  for (const issue of open) {
    // Leave room for a full 60-minute wrap plus publishing before the job timeout; the next cron run picks up the rest.
    if (Date.now() > JOB_DEADLINE - 75 * 60_000) break;
    try {
      syncMain();
      const result = await processIssue(issue, everyone);
      if (result.id) ready.push({ issue, ...result });
      if (result.stop) break;
    } catch (e) {
      if (e instanceof github.DeferError) { await defer(issue).catch((err) => console.error(err)); break; }
      console.error(`#${issue.number}:`, e);
      const message = e instanceof github.TooBigError ? `This is too big to wrap (${e.message}). Try fewer repositories.`
        : e instanceof NotEnoughActivityError ? `Not enough activity: ${e.message}.`
          : `Something went wrong while making this wrap.${RUN_URL ? ` [Run log](${RUN_URL})` : ''}`;
      await fail(issue.number, message).catch((err) => console.error(err));
      try { syncMain(); } catch (err) { console.error(err); }
    }
  }

  if (!ready.length) return;
  const status = ready.every((r) => r.reused) ? 'built' : await publish().catch((e) => { console.error(e); return 'errored'; });
  const note = status === 'built' ? '' : '\n\n_Publishing is taking a little longer than usual. If the link shows "not found", try again in a few minutes._';
  for (const { issue, id } of ready) {
    await comment(issue.number, `🎁 Your wrap is ready: ${shareLink(id)}${note}`);
    await removeLabel(issue.number, 'wrap-queued');
    await close(issue.number);
  }
}

await main();
```

- [ ] **Step 2: Syntax check.** Run `node --check scripts/process-requests.mjs`. Expected: no output, exit code 0.
- [ ] **Step 3: Commit.** Commit with the message "Add wrap request processor".

### Task 10: Workflow

**Files:**
- Create: `.github/workflows/wrap.yml`

- [ ] **Step 1: Create the workflow.** Never reference `github.event.issue.*` in this file; the processor reads issues through the API.

```yaml
name: Process wrap requests
on:
  issues:
    types: [opened]
  schedule:
    - cron: '*/30 * * * *'
  workflow_dispatch:
concurrency:
  group: wrap
  cancel-in-progress: false
permissions:
  contents: write
  issues: write
  pages: write
jobs:
  process:
    runs-on: ubuntu-latest
    timeout-minutes: 180
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Configure git
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
      - name: Process requests
        run: node scripts/process-requests.mjs
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

- [ ] **Step 2: Commit.** Commit with the message "Add wrap request workflow".

---

## Chunk 4: Player, demo and create page

### Task 11: Generalise the player (`assets/app.js`, `index.html`, `assets/styles.css`)

**Files:** Modify `assets/app.js`, `index.html`, `assets/styles.css`

Context: `main()` (near the end of `app.js`) currently fetches `data/index.json` and `data/${year}.json`, then sets `document.title` and `#brand-year`. Slides receive `D` (the stats) and `ctx` (`{ years }`).

- [ ] **Step 1: Update `index.html`.**
  - Set the title to `GitHub Wrapped`.
  - Set the meta description to `Spotify Wrapped for your GitHub repositories.`
  - Replace the brand span with `<span class="brand" id="brand">GitHub <b>Wrapped</b></span>`.
  - Add `<main class="create" id="create" hidden></main>` directly before the player.
  - Add `hidden` to `<main class="player" id="player" …>`.
- [ ] **Step 2: Routing and loading in `main()`.**
  - Add `import { shortRepoLabels } from './shared/labels.js';` at the top of `app.js`. The `<script type="module">` tag allows this.
  - Add the following module-level state:

```js
const LEGACY = { 2026: '<PRS ID FROM TASK 7>' };
const ID_RE = /^[a-z0-9-]{1,80}$/;
let DEMO = false;
let EMBED = false;
let LABELS = new Map();
const repoLabel = (r) => LABELS.get(r) ?? r;
```

  - At the start of `main()`:

```js
const q = new URLSearchParams(location.search);
if (q.has('year') && !q.has('w')) { location.replace(LEGACY[q.get('year')] ? `?w=${LEGACY[q.get('year')]}` : './'); return; }
const w = q.get('w');
if (!w) {
  document.documentElement.classList.add('creating');
  document.getElementById('create').hidden = false;
  (await import('./create.js')).initCreate(document.getElementById('create'));
  return;
}
document.getElementById('player').hidden = false;
EMBED = q.has('embed');
document.documentElement.classList.toggle('embed', EMBED);
const D = ID_RE.test(w) ? await getJSON(`data/wraps/${w}.json`).catch(() => null) : null;
if (!D) { renderNotFound(); return; }
DEMO = !!D.meta?.demo;
LABELS = shortRepoLabels(D.meta.repos);
document.getElementById('brand').innerHTML = `${esc(D.meta.name)} <b>Wrapped</b> ${D.year}`;
document.title = `${D.meta.name} Wrapped ${D.year}`;
```

  - Delete the old loading code this replaces: the `getJSON('data/index.json')` try/catch, the `let D; let years;` declarations, and the line that sets `#brand-year` (that element no longer exists, so leaving it throws).

  - `renderNotFound()` puts this into `#stage`:

    ```html
    <div class="slide center"><div class="kicker">Hmm</div><h2 class="h2">This wrap doesn't exist (yet)</h2><p class="p">If you only just asked for it, give it a few minutes.</p><a class="btn" href="./">Make your own</a></div>
    ```

    It also hides the progress bar, the pause button and `#hint`.
  - Remove `years` and `ctx` entirely: drop it from `slide.render(D, { years })` and from the intro.
  - Make sure `getJSON` throws on a non-OK response. Check the existing implementation.
- [ ] **Step 3: Helpers.**
  - `demoAvatar(login)`. Use `encodeURIComponent` on the whole SVG.

```js
function demoAvatar(login) {
  let h = 0;
  for (const c of login) h = (h * 31 + c.charCodeAt(0)) % 360;
  const initials = login.split(/[^a-z0-9]+/i).filter(Boolean).slice(0, 2).map((s) => s[0].toUpperCase()).join('');
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="hsl(${h},70%,55%)"/><text x="50" y="50" dy=".35em" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="40" fill="#fff">${initials}</text></svg>`)}`;
}
```

  - `avatar(login, cls)`: `src` is `DEMO ? demoAvatar(login) : `https://github.com/${encodeURIComponent(login)}.png?size=240``. The rest stays unchanged.
  - Replace every `esc(pr.repo)`, `esc(top.repo)` and similar repo display with `esc(repoLabel(x.repo))`. Find them with `Select-String -Path assets\app.js -Pattern '\.repo\b'`.
- [ ] **Step 4: Branding copy.**
  - **Intro** (replace the whole render):

```js
render: (D) => {
  const owners = [...new Set(D.meta.repos.map((r) => r.split('/')[0]))].join(' · ');
  const labels = D.meta.repos.map((r) => `<strong>${esc(repoLabel(r))}</strong>`);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} &amp; ${labels.at(-1)}` : labels[0];
  const disc = D.meta.name.length > 6 ? D.meta.name.slice(0, 5) + '…' : D.meta.name;
  return `<div class="slide center">
    <div class="kicker rise">${esc(owners)}</div>
    <div class="pop" ${d(0.1)}><div class="disc spin"><div class="label" style="font-size:${disc.length > 4 ? 15 : 22}px">${esc(disc)}</div></div></div>
    <h1 class="h1 rise" ${d(0.35)}>Your <em>${D.year}</em><br>Wrapped</h1>
    <p class="p rise" ${d(0.55)}>A year of pull requests on ${list}.</p>
    <div class="rise" ${d(0.8)}><button class="btn" data-action="next" type="button">Press play ▶</button></div>
  </div>`;
},
```

  Check the `.disc .label` CSS for an existing font size, and keep the inline style only if it looks right.
  - **reviewers:** change the h2 to `Nothing got merged without them`.
  - **newcomers:** set `when: (D) => D.newcomers?.length` and change the copy to `people merged their first ${esc(D.meta.name)} pull request this year`.
  - **summary:**
    - The kicker becomes `${esc(D.meta.name)} Wrapped ${D.year}`.
    - The footer becomes `PRs created in ${D.year} and merged into each repo's default branch · data from …`.
    - Copy link: build `const shareUrl = location.origin + location.pathname + '?w=' + encodeURIComponent(new URLSearchParams(location.search).get('w'))`, which strips `slide`, `pause` and `embed`. Use it for `navigator.clipboard.writeText(shareUrl)` and for any fallback that currently shows `location.href`.
  - **`prCard`:** when `pr.url === '#'` (demo data), render the title without a link instead of `<a href="#" target="_blank">`.
- [ ] **Step 5: Versus for 2–3 repos.** Replace the versus slide:

```js
{
  id: 'versus', theme: 'blue', duration: 10000, when: (D) => [2, 3].includes(D.meta.repos.length),
  render: (D) => {
    const entries = D.meta.repos.map((r) => [r, D.byRepo[r]]);
    const anim = entries.length === 3 ? ['slide-l', 'rise', 'slide-r'] : ['slide-l', 'slide-r'];
    const rows = [['Pull requests', 'prs', fmt], ['Lines added', 'additions', fmt], ['Lines deleted', 'deletions', fmt], ['Contributors', 'authors', fmt], ['Median merge', 'medianMergeMs', shortDuration]];
    return `<div class="slide">
      <div class="kicker rise">Head to head</div>
      <h2 class="h2 rise" ${d(0.1)}>${entries.map(([r]) => `<em>${esc(repoLabel(r))}</em>`).join(' vs ')}</h2>
      ${rows.map(([label, key, f], i) => `<div class="versus ${entries.length === 3 ? 'three' : ''}">
        ${entries.map(([, s], j) => `<div class="card ${anim[j]}" ${d(0.3 + i * 0.15)}><div class="label">${label}</div><div class="h2" style="margin-top:4px">${f(s[key])}</div></div>`).join('')}
      </div>`).join('')}
    </div>`;
  },
},
```

  CSS (next to the existing `.versus` rule):

```css
.versus.three { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.versus.three .card { padding: 10px; }
.versus.three .h2 { font-size: clamp(16px, 4.6vw, 24px); }
```

- [ ] **Step 6: Slide guards.** Set or extend `when` on each of these slides:

  | Slide id | `when` |
  |---|---|
  | `prs`, `lines`, `rhythm`, `danger` | `(D) => D.totals.prs > 0` |
  | `comments` | `(D) => D.totals.prs > 0 && D.reviews.total > 0` |
  | `size` | `(D) => D.biggest && D.smallest` |
  | `size-code` | see the code block below the table |
  | `time` | `(D) => D.longest && D.shortest` |
  | `authors` | `(D) => D.topAuthors.length` |
  | `reviewers` | `(D) => D.reviews.topReviewers[0]?.count > 0 && D.reviews.topCommenters[0]?.count > 0` |
  | `ticket` | `(D) => D.tickets.prefix && D.tickets.top.length` |
  | `words` | `(D) => D.titleWords.length` |
  | `file-edits` | `(D) => D.files.topByEdits.length` |
  | `file-lines` | `(D) => D.files.topByLines.length` |
  | `file-code` | `(D) => D.files.topByLines.length && D.files.topCodeByLines?.length && D.files.topCodeByLines[0].path !== D.files.topByLines[0].path` |

  The `size-code` guard:

  ```js
  (D) => D.biggest && D.biggestCode?.length && (D.biggestCode[0].repo !== D.biggest.repo || D.biggestCode[0].number !== D.biggest.number)
  ```

  In the ticket slide, render the "Runners-up: …" sentence only when `D.tickets.top.length > 1`; otherwise render just the totals sentence. In the ticket slide's PR list, apply the same rule as `prCard`: when `url === '#'`, render the title as plain text with no `<a>`. In the `reviewers` leaderboards, drop entries whose count is 0 before rendering. Leaderboards are sorted by count, so the guard's `[0]?.count > 0` check means each list keeps at least one entry.
- [ ] **Step 7: Embed mode.**
  - CSS: `.embed .chrome, .embed .hint { display: none; }`.
  - In the player:
    - When `EMBED`, override the summary slide's duration to 6000. The `slides` array is built from `SLIDES.filter(...)`; map it to `{ ...s, duration: 6000 }` for `summary`.
    - In the auto-advance callback, if `EMBED && index === slides.length - 1`, call `go(0)` instead of stopping.
    - Skip the `visibilitychange` pause when embedded.
- [ ] **Step 8: Escaping audit.** Run `Select-String -Path assets\app.js -Pattern '\$\{(?!esc\(|count\(|fmt\(|d\(|plural\(|avatar\(|D\.year|i |label|delay)'`. Check each hit and confirm none interpolates a data string (title, login, path, name, repo, word or ticket) without `esc()`. Fix any that do.
- [ ] **Step 9: Test and QA.**
  - Run `npm test`; expected: PASS.
  - Start the server and open the canvas at:
    - `?w=<prs id>`: check the intro (owner kicker "communitiesuk", "webapp & infra"), `versus`, `ticket` (PDJB), `newcomers`, `reviewers` and `summary`.
    - `?year=2026`: should redirect.
    - `?w=nope` and `?w=../x`: should show not found.
  - Escaping and 1-repo QA happen in Task 12 Step 3, once the demo wrap exists.
  - Stop the server.
- [ ] **Step 10: Commit.** Commit with the message "Player: wrap routing, branding, repo labels, 2–3 repo versus, guards, embed".

### Task 12: Demo wrap

**Files:** Create `scripts/make-demo.mjs`, `data/wraps/demo.json`

- [ ] **Step 1: Implement `scripts/make-demo.mjs`.** It must be deterministic and must not touch the network.
  - **PRNG:** `mulberry32(2026)`, plus helpers `rand(n)` (an integer in `[0, n)`), `pick(arr)`, and `weighted(entries)`.
  - **Repos and volumes:** `acme/web` 300, `acme/api` 200, `acme/infra` 100.
  - **`createdAt`:** a random day in 2026 before 1 Dec, retrying on weekends 90% of the time. The hour is 8–18 UTC 90% of the time, otherwise 19–23. Use random minutes.
  - **`mergedAt`:** `createdAt + exp(normal(mean ln(6h), sd 1.4))`, clamped to 10 minutes … 30 days. Use Box–Muller for the normal.
  - **Authors:** weighted `maya-codes` 22, `devon-k` 18, `priya-ships` 15, `sam-the-dev` 12, `leo-builds` 10, `ana-reviews` 8, `kit-ops` 8, `jo-tests` 7, all `isBot: false`.
  - **Bots:** add 20 extra `acme/web` PRs by `{ login: 'dependabot[bot]', isBot: true }` titled `Bump <pkg> from 1.x to 1.y`.
  - **Titles:** `DEMO-${100 + rand(60)}: ${verb} ${noun}` 70% of the time, otherwise `${verb} ${noun}`.
    - verbs: `Add`, `Update`, `Refactor`, `Fix`, `Remove`, `Tidy`, `Speed up`
    - nouns: `login page`, `checkout flow`, `API client`, `search index`, `dashboard`, `billing service`, `user settings`, `dark mode`, `error handling`, `deploy pipeline`
  - **Files:** 1–8 paths per PR, chosen from a list of about 15 plausible paths per repo.
    - Examples: `src/pages/Login.tsx`, `src/api/client.ts`, `test/api/client.test.ts`, `terraform/main.tf`, `package-lock.json`.
    - Each file gets `additions` of `2 + rand(80)` and `deletions` of `1 + rand(40)`, so every ordinary PR has at least 3 changed lines. The smallest PR is ranked by characters, so the `diffChars` stub below gives the tiny outlier 1 character and every other PR at least 10, which guarantees it wins.
    - PR `additions` and `deletions` are the sums over its files, and `changedFiles` is the number of files.
  - **Outliers:**
    - The 1st web PR becomes the behemoth: one file with 2,400 additions.
    - The 2nd api PR becomes the tiny one: one file, 1 addition and 1 deletion.
  - **Reviews:** 1–2 per PR by authors other than the PR author (`author: { login, isBot: false }`), with `state` `APPROVED` 70% of the time or `COMMENTED`. Use `comments.totalCount` of `rand(4)` normally, or `rand(25)` with 5% probability.
  - **Shape:** `raw` is `{ 'acme/web': { prs: [...] }, 'acme/api': { prs }, 'acme/infra': { prs } }`, each PR being a `RawPR` (see `scripts/providers/README.md`).
  - **Fields:** every PR also gets `url: '#'`, a per-repo incrementing `number` starting at 1, and `repo`.
  - **Compute and write:**

```js
const stats = await computeAll(raw, { year: 2026, name: 'Acme', veterans: ['maya-codes', 'devon-k', 'priya-ships', 'sam-the-dev', 'leo-builds'], diffChars: async (r, n) => (r === 'acme/api' && n === 2 ? 1 : 10 + (n % 7)) });
stats.generatedAt = stats.meta.generatedAt = '2026-12-01T00:00:00.000Z';
stats.meta.demo = true;
writeFileSync('data/wraps/demo.json', JSON.stringify(stats, null, 2));
```

- [ ] **Step 2: Check determinism.**
  - Run `node scripts/make-demo.mjs`, then `git add data/wraps/demo.json`.
  - Run `node scripts/make-demo.mjs` again, then `git diff --stat data/wraps/demo.json`. Expected: no diff.
  - Check that `stats.tickets.prefix === 'DEMO'`. Also check that `stats.newcomers` contains `ana-reviews`, `kit-ops` and `jo-tests`.
- [ ] **Step 3: QA.** Open the canvas at `?w=demo`. Step through every slide (use `?slide=<id>&pause&still` for each) and check that:
  - all slides render;
  - `versus` shows 3 columns, "web vs api vs infra";
  - avatars are coloured initials;
  - PR links are `#`.

  Also check that `?w=demo&embed` auto-plays without the header or hint, and loops after the summary.

  **Escaping and 1-repo QA (spec: Player escaping, Visual QA).** Write a throwaway `tmp-qa.mjs` that reads `data/wraps/demo.json` and writes two local files (never commit them):
  - `data/wraps/zz-xss.json`: set `meta.name`, `biggest.title`, `topAuthors[0].login`, `files.topByEdits[0].path` and `titleWords[0].word` to `<img src=x onerror=alert(1)>`.
  - `data/wraps/zz-one.json`: set `meta.repos` to `['acme/web']`.

  Open `?w=zz-xss` and step through the brand, intro, size, authors, words, file-edits and summary slides: the payload must show as literal text, with no broken image and no alert. Open `?w=zz-one`: the intro says "A year of pull requests on **web**." (one label, no "&"), and the versus slide never appears when stepping through. Then delete both files and `tmp-qa.mjs`, and confirm `git status` shows neither.
- [ ] **Step 4: Commit.** Commit with the message "Add deterministic demo wrap".

### Task 13: Create page

**Files:** Create `assets/create.js`; Modify `assets/styles.css`

- [ ] **Step 1: Implement `assets/create.js`.**

```js
import { validateRequest, MAX_REPOS, MIN_YEAR } from './shared/validate.js';

const repoRow = () => `<div class="repo-row"><input name="repo" placeholder="owner/name" autocomplete="off" spellcheck="false" aria-label="Repository"><button type="button" class="icon-btn remove" aria-label="Remove repository">✕</button></div>`;

export async function initCreate(root) {
  const cfg = await fetch('site.config.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .catch(() => ({ siteRepo: 'TheMann77/prs-wrapped' }));
  const year = new Date().getUTCFullYear();
  root.innerHTML = `
    <section class="create-copy">
      <div class="kicker">Year in review</div>
      <h1 class="h1">GitHub <em>Wrapped</em></h1>
      <p class="p lede">Spotify Wrapped for your team's pull requests. Pick up to ${MAX_REPOS} public repos and get a shareable, animated year in review.</p>
      <form class="card create-form" novalidate>
        <label>Wrap name<input name="name" maxlength="30" placeholder="PRS" required autocomplete="off"></label>
        <fieldset><legend>Repositories</legend><div class="repos">${repoRow()}</div>
          <button type="button" class="btn ghost add-repo">+ Add repo</button></fieldset>
        <label>Year<input name="year" type="number" min="${MIN_YEAR}" max="${year}" value="${year}" required></label>
        <ul class="errors" aria-live="polite"></ul>
        <button class="btn" type="submit">Request my wrap 🎁</button>
        <p class="small opened" hidden>We've opened GitHub in a new tab. Press <strong>Submit new issue</strong> there, and a bot will reply with your link.</p>
      </form>
      <ol class="how small">
        <li>We open a pre-filled GitHub issue (you'll need to be signed in).</li>
        <li>You press Submit.</li>
        <li>A bot comments with your link, usually within 15 minutes.</li>
      </ol>
      <p class="small fine">Public repos only. Counts PRs created in the year and merged into each repo's default branch. Your request, and the wrap, are public. Limit of 3 requests per person per day.</p>
    </section>
    <aside class="phone" aria-label="Example wrap"><iframe src="?w=demo&embed" title="Example wrap" loading="lazy"></iframe></aside>`;

  const form = root.querySelector('form');
  const repos = root.querySelector('.repos');
  const add = root.querySelector('.add-repo');
  const sync = () => {
    const rows = repos.querySelectorAll('.repo-row');
    add.disabled = rows.length >= MAX_REPOS;
    rows.forEach((r) => { r.querySelector('.remove').hidden = rows.length === 1; });
  };
  add.addEventListener('click', () => { repos.insertAdjacentHTML('beforeend', repoRow()); sync(); repos.lastElementChild.querySelector('input').focus(); });
  repos.addEventListener('click', (e) => { if (e.target.closest('.remove')) { e.target.closest('.repo-row').remove(); sync(); } });
  sync();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const v = validateRequest({ name: data.get('name'), repos: data.getAll('repo'), year: data.get('year') });
    const errors = form.querySelector('.errors');
    errors.replaceChildren(...v.errors.map((msg) => Object.assign(document.createElement('li'), { textContent: msg })));
    if (!v.ok) return;
    const url = new URL(`https://github.com/${cfg.siteRepo}/issues/new`);
    url.search = new URLSearchParams({ template: 'wrap.yml', title: 'Wrap request', name: v.value.name, repos: v.value.repos.join('\n'), year: String(v.value.year) });
    window.open(url, '_blank', 'noopener');
    form.querySelector('.opened').hidden = false;
  });
}
```

- [ ] **Step 2: Styles.** Append to `assets/styles.css`. Lines 22 and 42 set `overflow: hidden` on the page; read them first, and if they apply to `html` or `body`, add the override below.

```css
html.creating, html.creating body { overflow: auto; height: auto; }
.create { position: relative; z-index: 1; min-height: 100dvh; display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 48px; align-items: center; max-width: 1080px; margin: 0 auto; padding: 48px 24px; color: #fff; }
.create[hidden] { display: none; }
.create-copy { display: flex; flex-direction: column; gap: 18px; }
.create .lede { font-size: 19px; max-width: 34em; }
.create-form { display: flex; flex-direction: column; gap: 14px; }
.create-form label, .create-form legend { display: flex; flex-direction: column; gap: 6px; font-weight: 600; font-size: 14px; }
.create-form fieldset { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.create-form input { font: inherit; font-weight: 500; color: #fff; background: rgba(255, 255, 255, .08); border: 1px solid rgba(255, 255, 255, .2); border-radius: 12px; padding: 10px 12px; }
.create-form input:focus { outline: 2px solid #c6ff3d; outline-offset: 1px; }
.repo-row { display: flex; gap: 8px; }
.repo-row input { flex: 1; }
.errors { margin: 0; padding-left: 18px; color: #ff8a8a; }
.errors:empty { display: none; }
.how { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
.phone { aspect-ratio: 9 / 19.5; border-radius: 36px; overflow: hidden; border: 6px solid #1c1c26; box-shadow: 0 30px 80px rgba(0, 0, 0, .55); background: #0b0b12; }
.phone iframe { width: 100%; height: 100%; border: 0; display: block; }
@media (max-width: 860px) {
  .create { grid-template-columns: 1fr; gap: 28px; }
  .phone { order: -1; width: min(300px, 80vw); justify-self: center; }
}
```

  Reuse the existing `.card`, `.btn`, `.btn.ghost`, `.icon-btn`, `.kicker`, `.h1`, `.p` and `.small` classes. If any look wrong on the create page, for example because they depend on `.player` theme variables like `--c1`, set those variables on `.create` with the lime theme values: `--c1: #c6ff3d; --c2: #0b1f17; --c3: #16a34a;`. Also give `.create` a background.
- [ ] **Step 3: QA in the canvas.**
  - Open `http://localhost:8099/` in a wide and then a narrow viewport.
  - Submit the form with the name and repo empty (the year is pre-filled): two errors should appear. Clear the year too and submit: three.
  - Add 5 repos: "Add repo" should be disabled.
  - Submit a valid form: a GitHub tab opens. Check that its URL contains `template=wrap.yml&title=Wrap+request&name=…&repos=a%2Fb%0Ac%2Fd&year=2026`. To inspect it, temporarily `console.log(url.href)`, then remove it.
  - Check that the demo plays inside the phone frame.
  - Stop the server.
- [ ] **Step 4: Commit.** Commit with the message "Add create page".

---

## Chunk 5: Docs, deploy and end-to-end

### Task 14: README

**Files:** Rewrite `README.md`

- [ ] Rewrite `README.md` to cover:
  - what it is;
  - how to request a wrap (website form or issue);
  - how it works (issue → Action → `data/wraps/<id>.json` → Pages build → comment);
  - limits: public repos only, 5 repos, 4,000 PRs, 3 requests per person per day, minimum activity;
  - local CLI usage (`npm run data -- --name … --repos … --year …`);
  - regenerating the demo (`node scripts/make-demo.mjs`);
  - `site.config.json`, and how renaming the repo or URL means updating it plus `LEGACY` links;
  - providers, linking to `scripts/providers/README.md`;
  - the existing stat definitions, with "PDJB" generalised to "auto-detected ticket prefix";
  - tests (`npm test`).

  Check every command the README mentions exists (`npm run data`, `node scripts/make-demo.mjs`, `npm test`). Commit with the message "Docs: GitHub Wrapped".

### Task 15: Deploy and end-to-end test

- [ ] **Step 1: Push.** Preflight: `gh repo view TheMann77/prs-wrapped --json hasIssuesEnabled`, `gh api repos/TheMann77/prs-wrapped/actions/permissions` and `gh api repos/TheMann77/prs-wrapped/pages` should show issues and Actions enabled and Pages on `main` `/`. The default workflow token permission can stay read-only because `wrap.yml` declares its own `permissions:`. Check that `npm test` passes, then run `git push origin main`.
- [ ] **Step 2: Create the labels.** The workflow also ensures they exist, but create them now so the very first issue is labelled.

```powershell
gh label create wrap-request -R TheMann77/prs-wrapped -c 7c3aed -f; gh label create wrap-failed -R TheMann77/prs-wrapped -c d73a4a -f; gh label create wrap-queued -R TheMann77/prs-wrapped -c fbca04 -f
```

- [ ] **Step 3: Check the site is live.**
  - Run `gh api repos/TheMann77/prs-wrapped/pages/builds/latest --jq '.status + " " + .commit'` until it shows `built` and the pushed SHA.
  - In the canvas, check each of these live:
    - `https://themann77.github.io/prs-wrapped/` (create page)
    - `?w=demo`
    - `?w=<prs id>`
    - `?year=2026`, which should redirect
- [ ] **Step 4: End-to-end test with a valid request.**
  - Pick a small public repo not owned by TheMann77 with roughly 20–200 merged PRs in 2026. Check candidates with `gh search prs --repo <owner/name> --merged --created 2026-01-01..2026-12-31 --limit 1000 --json number --jq length`. Try, for example, `sindresorhus/ky` or `tj/commander.js`.
  - Then run:

```powershell
$body = "### Wrap name`n`nE2E test`n`n### Repositories`n`n<owner/name>`n`n### Year`n`n2026"; gh issue create -R TheMann77/prs-wrapped --title "Wrap request" --label wrap-request --body $body
```

  - Wait about 10 seconds, then run `gh run list -R TheMann77/prs-wrapped --workflow wrap.yml --event issues --limit 1`, then `gh run watch <id> -R TheMann77/prs-wrapped`.
  - Expected:
    - the run succeeds;
    - `git fetch; git log origin/main -3 --oneline` shows `Add wrap e2e-test-2026-… (#N)`;
    - the issue has a 🎁 comment with the link, without the "taking a little longer" note, and is closed;
    - `gh api repos/TheMann77/prs-wrapped/pages/builds/latest --jq .status` is `built`;
    - the link works in the canvas. Step through it and confirm the 1-repo intro copy is right and the versus slide is skipped.
  - If it fails, read the run log with `gh run view --log-failed`, fix the problem, push, and re-run with `gh workflow run wrap.yml -R TheMann77/prs-wrapped` after reopening the issue or opening a new one.
- [ ] **Step 5: End-to-end test with an invalid request.** Open an issue the same way for `TheMann77/does-not-exist`. Expected: a 😢 comment containing "doesn't exist or isn't public" (not the daily-cap message; all test issues come from one account, so stay under 3 per 24 hours), the `wrap-failed` label, and the issue closed as not planned. Check with `gh issue view <n> -R TheMann77/prs-wrapped --comments`.
- [ ] **Step 6: Clean up.**
  - `git pull`, then `git rm data/wraps/e2e-test-2026-*.json`, commit "Remove E2E wrap", and push. The human push triggers a Pages build.
  - Leave the closed test issues in place; they don't count towards anyone's cap after 24 hours.
- [ ] **Step 7: Report to the user.** Include:
  - links to the create page, the PRS wrap and the demo;
  - that old `?year=2026` links redirect;
  - how to rename the site, via `site.config.json` and the README.

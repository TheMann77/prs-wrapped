import { execFileSync } from 'node:child_process';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { classifyRateLimit, MAX_PRS, monthWindows, splitWindow } from '../requests.mjs';

const API = 'https://api.github.com';
const JSON_MEDIA = 'application/vnd.github+json';
const DIFF_MEDIA = 'application/vnd.github.diff';
const SEARCH_INTERVAL = 2_100;
const ATTEMPT_TIMEOUT = 30_000;
const MAX_TRANSPORT_ATTEMPTS = 5;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TRANSPORT_FAILURE = Symbol('transport failure');
const repoPath = /^\/(?:repos|repositories)\//;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export class TooBigError extends Error {}
export class DeferError extends Error {}
export class ApiError extends Error {
  constructor(status, summary = 'GitHub API request failed') {
    super(status ? `${summary} (HTTP ${status})` : summary);
    this.name = 'ApiError';
    this.status = status;
  }
}

export const DEFAULT_LIMITS = Object.freeze({ graphql: 450, diffs: 150, ms: 3_600_000 });

let lastSearch = -Infinity;

export function defaultToken() {
  const configured = process.env.GITHUB_TOKEN?.trim();
  if (configured) return configured;
  try {
    const token = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    }).trim();
    if (token) return token;
  } catch {
    // The CLI's error can include captured output; never surface it.
  }
  throw new Error('GitHub authentication required: set GITHUB_TOKEN or run gh auth login');
}

function apiUrl(path, base = API, status = 0) {
  try {
    if (typeof path === 'string' && path.trim()) {
      const url = new URL(path, base);
      if (url.protocol === 'https:' && url.origin === API && !url.username && !url.password) return url;
    }
  } catch {
    // Do not surface the URL parser's message, which can include the input.
  }
  throw new ApiError(status, 'Invalid GitHub API URL');
}

async function timedAttempt(run, timeout, timeoutError, callerSignal) {
  const controller = new AbortController();
  const cancelled = new ApiError(0, 'GitHub API request cancelled');
  if (callerSignal?.aborted) throw cancelled;
  let cancel;
  let timer;
  const stopped = new Promise((_, reject) => {
    const stop = (error) => {
      reject(error);
      controller.abort();
    };
    cancel = () => stop(cancelled);
    callerSignal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => stop(timeoutError), timeout);
  });
  try {
    // An injected transport or response body may not honor the signal.
    return await Promise.race([run(controller.signal), stopped]);
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', cancel);
  }
}

function payload(raw, status, ok, kind) {
  if (ok && kind === 'diffs') {
    if (raw.startsWith('diff --git ') || /^--- [^\r\n]+\r?\n\+\+\+ /.test(raw)) return raw;
    throw new ApiError(status, 'Invalid GitHub diff response');
  }
  try {
    return JSON.parse(raw);
  } catch {
    if (!ok) return null;
    throw new ApiError(status, 'Invalid GitHub JSON response');
  }
}

/** One client per wrap; jobDeadline is an absolute timestamp in milliseconds. */
export function createClient({
  token = defaultToken(),
  fetch: doFetch = globalThis.fetch,
  sleep = sleepFor,
  now = Date.now,
  limits = {},
  jobDeadline = Infinity,
} = {}) {
  const cap = { ...DEFAULT_LIMITS, ...limits };
  const wrapDeadline = now() + cap.ms;
  const deadline = Math.min(wrapDeadline, jobDeadline);
  const attempts = { graphql: 0, diffs: 0 };
  const used = Object.freeze({
    get graphql() { return attempts.graphql; },
    get diffs() { return attempts.diffs; },
  });

  function deadlineError() {
    return wrapDeadline <= jobDeadline
      ? new TooBigError('took longer than the time limit')
      : new DeferError('GitHub job deadline reached');
  }

  function checkBudget(kind) {
    if (now() >= deadline) throw deadlineError();
    if (kind && attempts[kind] >= cap[kind]) {
      throw new TooBigError(`needs more than ${cap[kind]} ${kind} requests`);
    }
  }

  async function wait(ms, rateLimitReason) {
    if (now() + ms < deadline) {
      if (ms > 0) await sleep(ms);
      if (now() < deadline) return;
    }
    throw rateLimitReason ? new DeferError(rateLimitReason) : deadlineError();
  }

  async function request(url, init, body, kind, search, followRedirects) {
    let headers;
    let encoded;
    try {
      headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${token}`);
      headers.set('user-agent', 'github-wrapped');
      headers.set('x-github-api-version', '2022-11-28');
      headers.set('accept', kind === 'diffs' ? DIFF_MEDIA : JSON_MEDIA);
      if (body !== undefined) {
        encoded = JSON.stringify(body);
        headers.set('content-type', 'application/json');
      }
    } catch {
      throw new ApiError(0, 'Invalid GitHub API request');
    }

    const method = (init.method ?? 'GET').toUpperCase();
    let failures = 0;
    let rateAttempts = 0;
    let redirects = 0;
    while (true) {
      checkBudget(kind);
      if (search) {
        const delay = lastSearch + SEARCH_INTERVAL - now();
        if (delay > 0) {
          await wait(delay);
          continue; // Another caller may have started while this one slept.
        }
      }
      const remaining = deadline - now();
      if (remaining <= 0) throw deadlineError();

      let response;
      let raw;
      try {
        ({ response, raw } = await timedAttempt(async (signal) => {
          const href = url.href;
          const fetchInit = { ...init, method, headers, body: encoded, signal, redirect: 'manual' };
          const dispatchedAt = now();
          if (dispatchedAt >= deadline) throw deadlineError();
          if (search) lastSearch = dispatchedAt;
          if (kind) attempts[kind]++;
          try {
            const response = await doFetch(href, fetchInit);
            if (REDIRECTS.has(response.status)) {
              void response.body?.cancel().catch(() => {});
              return { response };
            }
            return { response, raw: await response.text() };
          } catch {
            throw TRANSPORT_FAILURE;
          }
        }, Math.min(remaining, ATTEMPT_TIMEOUT), remaining <= ATTEMPT_TIMEOUT ? deadlineError() : TRANSPORT_FAILURE, init.signal));
      } catch (error) {
        if (error !== TRANSPORT_FAILURE) throw error;
        if (now() >= deadline) throw deadlineError();
        if (++failures === MAX_TRANSPORT_ATTEMPTS) throw new ApiError(0, 'GitHub transport failed');
        checkBudget(kind);
        await wait(2_000 * failures);
        continue;
      }

      if (now() >= deadline) throw deadlineError();
      const { status, ok } = response;
      if (REDIRECTS.has(status)) {
        const next = apiUrl(response.headers.get('location'), url, status);
        // GitHub may redirect repository reads to the canonical numeric repository path.
        if (!followRedirects || ++redirects > MAX_REDIRECTS || method !== 'GET' || !repoPath.test(url.pathname) || !repoPath.test(next.pathname)) {
          throw new ApiError(status, 'GitHub API redirect refused');
        }
        url = next;
        continue;
      }

      const parsed = payload(raw, status, ok, kind);
      const rate = classifyRateLimit({ status, headers: response.headers, body: parsed }, { now: now(), attempt: rateAttempts });
      if (rate) {
        checkBudget(kind);
        await wait(rate.waitMs, `GitHub ${rate.kind} rate-limit wait exceeds the deadline`);
        rateAttempts++;
        continue;
      }
      if (status >= 500 && ++failures < MAX_TRANSPORT_ATTEMPTS) {
        checkBudget(kind);
        await wait(2_000 * failures);
        continue;
      }
      if (!ok) throw new ApiError(status);
      if (kind === 'diffs') return parsed;
      if (kind === 'graphql') {
        if (isObject(parsed) && Array.isArray(parsed.errors) && parsed.errors.length) {
          throw new ApiError(status, 'GitHub GraphQL request failed');
        }
        if (!isObject(parsed) || !isObject(parsed.data) || ('errors' in parsed && !Array.isArray(parsed.errors))) {
          throw new ApiError(status, 'Invalid GitHub GraphQL response');
        }
        return parsed.data;
      }
      if (!isObject(parsed) && !Array.isArray(parsed)) throw new ApiError(status, 'Invalid GitHub REST response');
      return parsed;
    }
  }

  async function start(path, init, body, kind, { paceSearch = false, followRedirects = true } = {}) {
    const url = apiUrl(path);
    const search = paceSearch || url.pathname.startsWith('/search/');
    return request(url, init, body, kind, search, followRedirects);
  }

  return {
    used,
    graphql: (query, variables = {}) => start('/graphql', { method: 'POST' }, { query, variables }, 'graphql'),
    rest: (path, { body, ...init } = {}) => start(path, init, body),
    diff: (path, options) => start(path, {}, undefined, 'diffs', options),
    search: (path) => start(path, {}, undefined, undefined, { paceSearch: true }),
  };
}

export const name = 'github';
export const avatarUrl = (login) => `${profileUrl(login)}.png?size=240`;
export const profileUrl = (login) => `https://github.com/${encodeURIComponent(login)}`;

const REPO_REF = /^([a-z0-9-]+)\/([a-z0-9._-]+)$/i;
const PLAIN_SEARCH_BRANCH = /^[a-z0-9_][a-z0-9._/-]*$/i;
const SEARCH_LOGIN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const sameRepo = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
export const isRepositoryId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 128
  && !/[^A-Za-z0-9_+/=-]/.test(value);

function repoRef(fullName) {
  const parts = typeof fullName === 'string' && REPO_REF.exec(fullName);
  if (!parts || parts[0] !== fullName || /^\.{1,2}$/.test(parts[2])) {
    throw new ApiError(0, 'Invalid GitHub repository reference');
  }
  const [, owner, repoName] = parts;
  return { owner, repoName, path: `${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}` };
}

/** Resolve a GitHub owner/name, including aliases, without assuming missing visibility flags mean public. */
export async function resolveRepo(client, ref) {
  const { path } = repoRef(typeof ref === 'string' ? ref.trim() : ref);
  let r;
  try {
    r = await client.rest(`/repos/${path}`);
  } catch (e) {
    if (e instanceof ApiError && [403, 404, 451].includes(e.status)) return null;
    throw e;
  }
  const canonical = repoRef(r?.full_name);
  if (typeof r.default_branch !== 'string') throw new ApiError(0, 'Invalid GitHub default branch');
  const isPublic = r.visibility === 'public' && r.private === false;
  if (isPublic && !isRepositoryId(r.node_id)) throw new ApiError(0, 'Invalid GitHub repository identity');
  return {
    fullName: r.full_name, defaultBranch: r.default_branch,
    public: isPublic, repositoryId: isPublic ? r.node_id : null,
    webUrl: `https://github.com/${canonical.path}`,
  };
}

function baseSearchQualifier(branch) {
  if (typeof branch !== 'string' || !branch || /["\\\p{White_Space}\p{Cc}\p{Cf}\p{Cs}]/u.test(branch)) {
    throw new ApiError(0, 'Unsupported GitHub default branch for search');
  }
  return PLAIN_SEARCH_BRANCH.test(branch) ? `base:${branch}` : `base:"${branch}"`;
}

function publicRepo(repo) {
  if (repo?.public !== true || !isRepositoryId(repo.repositoryId)) {
    throw new ApiError(0, 'GitHub repository identity is not verified public');
  }
  const { owner, repoName } = repoRef(repo.fullName);
  const branch = repo.defaultBranch;
  if (typeof branch !== 'string' || !branch) throw new ApiError(0, 'Invalid GitHub default branch');
  return { fullName: repo.fullName, repositoryId: repo.repositoryId, branch, owner, name: repoName };
}

function searchableRepo(input) {
  const baseQualifier = baseSearchQualifier(input?.defaultBranch);
  return { ...publicRepo(input), baseQualifier };
}

function cohortYear(year) {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) throw new ApiError(0, 'Invalid GitHub cohort year');
  return year;
}

const REPO_FIELDS = 'id nameWithOwner visibility isPrivate';
const PR_SCOPE = `repository { ${REPO_FIELDS} } baseRefName createdAt mergedAt`;
const FILE_FIELDS = 'path additions deletions';
const REVIEW_FIELDS = 'author { login __typename } state submittedAt comments { totalCount }';
const PAGE = 'pageInfo { hasNextPage endCursor }';
const PR_FIELDS = `${PR_SCOPE} number title url additions deletions changedFiles author { login __typename }
  files(first: 100) { ${PAGE} nodes { ${FILE_FIELDS} } }
  reviews(first: 100) { ${PAGE} nodes { ${REVIEW_FIELDS} } }`;
const REPOSITORY = `repository(owner: $owner, name: $name) { ${REPO_FIELDS} }`;
const COUNT_QUERY = `query($owner: String!, $name: String!, $q: String!) {
  ${REPOSITORY} search(query: $q, type: ISSUE, first: 0) { issueCount } }`;
const SEARCH_QUERY = `query($owner: String!, $name: String!, $q: String!, $cursor: String) {
  ${REPOSITORY} search(query: $q, type: ISSUE, first: 25, after: $cursor) {
    issueCount ${PAGE} nodes { ... on PullRequest { ${PR_FIELDS} } } } }`;
const more = (key, fields, direct = false) => `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) { ${REPO_FIELDS}
    pullRequest(number: $number) { number ${direct ? 'id baseRefName' : ''}
      ${key}(first: 100, after: $cursor) { ${PAGE} nodes { ${fields} } } } } }`;
const MORE_FILES = more('files', FILE_FIELDS);
const MORE_REVIEWS = more('reviews', REVIEW_FIELDS);
const VETERAN_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { ${REPO_FIELDS}
    pullRequest(number: $number) { ${PR_SCOPE} number author { login } } } }`;

function verifyPublicRepository(metadata, repo) {
  if (!sameRepo(metadata?.nameWithOwner, repo.fullName) || metadata.id !== repo.repositoryId
    || metadata.visibility !== 'PUBLIC' || metadata.isPrivate !== false) {
    throw new ApiError(0, 'GitHub response did not verify the expected public repository');
  }
}

const searchQuery = ({ fullName, baseQualifier }, { from, to }) =>
  `repo:${fullName} is:pr is:merged ${baseQualifier} created:${from}..${to} sort:created-asc`;

function issueCount(search) {
  const count = search?.issueCount;
  if (!Number.isSafeInteger(count) || count < 0) throw new ApiError(0, 'Invalid GitHub search count');
  return count;
}

const repoVariables = ({ owner, name }) => ({ owner, name });

export async function countCohort(client, repo, year) {
  const verified = searchableRepo(repo);
  const y = cohortYear(year);
  const q = searchQuery(verified, { from: `${y}-01-01`, to: `${y}-12-31` });
  const data = await client.graphql(COUNT_QUERY, { ...repoVariables(verified), q });
  verifyPublicRepository(data?.repository, verified);
  return issueCount(data.search);
}

function nodes(page) {
  if (!Array.isArray(page?.nodes) || page.nodes.some((node) => !isObject(node))) {
    throw new ApiError(0, 'Incomplete GitHub results page');
  }
  return page.nodes;
}

function nextCursor(page, seen) {
  const info = page?.pageInfo;
  if (info?.hasNextPage === false) return null;
  const cursor = info?.endCursor;
  if (info?.hasNextPage !== true || typeof cursor !== 'string' || !cursor || seen.has(cursor)) {
    throw new ApiError(0, 'Invalid or repeated GitHub pagination cursor');
  }
  seen.add(cursor);
  return cursor;
}

const ZONED_DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

function prTime(timestamp, requireZone = false) {
  const time = typeof timestamp === 'string' && (!requireZone || ZONED_DATE_TIME.exec(timestamp)?.[0] === timestamp)
    ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(time)) throw new ApiError(0, 'Invalid GitHub pull request date');
  return time;
}

const utcDay = (time) => new Date(time).toISOString().slice(0, 10);

function verifyPr(pr, repo, direct = false) {
  verifyPublicRepository(pr.repository, repo);
  if (pr.baseRefName !== repo.branch) throw new ApiError(0, 'GitHub PR did not match the requested base branch');
  prTime(pr.mergedAt, direct);
  return prTime(pr.createdAt, direct);
}

async function completeConnection(client, repo, pr, key, query, direct) {
  let page = pr[key];
  const all = [];
  const seen = new Set();
  while (true) {
    // GitHub can explicitly omit files on very large PRs; a partial list would be misleading.
    if (key === 'files' && page === null) return null;
    const batch = nodes(page);
    const cursor = nextCursor(page, seen);
    if (direct && (batch.length > 100 || (!batch.length && (all.length || cursor !== null)))) {
      throw new ApiError(0, 'Invalid GitHub pull request connection page');
    }
    all.push(...batch);
    if (cursor === null) return all;
    const data = await client.graphql(query, { ...repoVariables(repo), number: pr.number, cursor });
    verifyPublicRepository(data?.repository, repo);
    const next = data.repository.pullRequest;
    if (next?.number !== pr.number || (direct && (next.id !== pr.id || next.baseRefName !== repo.branch))) {
      throw new ApiError(0, 'GitHub response did not match the requested pull request');
    }
    page = next[key];
  }
}

const toAuthor = (author) => author == null ? null : { login: author.login, isBot: author.__typename === 'Bot' };

function checkedAuthor(author) {
  if (author !== null && (!isObject(author) || typeof author.login !== 'string' || !author.login
    || typeof author.__typename !== 'string' || !author.__typename)) {
    throw new ApiError(0, 'Invalid GitHub author identity');
  }
  return toAuthor(author);
}

const nonnegativeInt = (value) => Number.isSafeInteger(value) && value >= 0;
const DIRECT_MORE_FILES = more('files', FILE_FIELDS, true);
const DIRECT_MORE_REVIEWS = more('reviews', REVIEW_FIELDS, true);

async function rawPullRequest(client, repo, pr, direct = false) {
  const author = direct ? checkedAuthor(pr.author) : toAuthor(pr.author);
  if (direct && (![pr.additions, pr.deletions, pr.changedFiles].every(nonnegativeInt) || typeof pr.title !== 'string'
    || !sameRepo(pr.url, `https://github.com/${repo.fullName}/pull/${pr.number}`))) {
    throw new ApiError(0, 'Invalid GitHub pull request data');
  }
  const files = await completeConnection(client, repo, pr, 'files', direct ? DIRECT_MORE_FILES : MORE_FILES, direct);
  if (files !== null && files.length !== pr.changedFiles) throw new ApiError(0, 'GitHub PR file list was incomplete');
  const reviews = await completeConnection(client, repo, pr, 'reviews', direct ? DIRECT_MORE_REVIEWS : MORE_REVIEWS, direct);
  if (direct && (files?.some(({ path, additions, deletions }) =>
    typeof path !== 'string' || !path || !nonnegativeInt(additions) || !nonnegativeInt(deletions))
    || reviews.some(({ state, submittedAt, comments }) => typeof state !== 'string' || !state
      || (submittedAt !== null && (typeof submittedAt !== 'string' || !Number.isFinite(Date.parse(submittedAt))))
      || !nonnegativeInt(comments?.totalCount)))) {
    throw new ApiError(0, 'Invalid GitHub pull request files or reviews');
  }
  return {
    repo: repo.fullName, number: pr.number, title: pr.title, url: pr.url, createdAt: pr.createdAt, mergedAt: pr.mergedAt,
    additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles, author,
    files: files === null ? null : files.map(({ path, additions, deletions }) => ({ path, additions, deletions })),
    reviews: reviews.map((r) => ({ author: direct ? checkedAuthor(r.author) : toAuthor(r.author),
      state: r.state, submittedAt: r.submittedAt, comments: { totalCount: r.comments.totalCount } })),
  };
}

/** Every PR created in the given UTC calendar year and merged into the default branch. */
export async function fetchCohort(client, repo, year, { log = () => {} } = {}) {
  const verified = searchableRepo(repo);
  const found = new Map();
  const drift = () => new ApiError(0, 'GitHub cohort search changed or was incomplete');

  async function collect(window) {
    const q = searchQuery(verified, window);
    const seen = new Set();
    const offset = found.size;
    let expected;
    let cursor = null;
    do {
      const data = await client.graphql(SEARCH_QUERY, { ...repoVariables(verified), q, cursor });
      verifyPublicRepository(data?.repository, verified);
      const total = issueCount(data.search);
      if (cursor === null && total > 1000) {
        const halves = splitWindow(window);
        if (!halves) throw new TooBigError(`more than 1,000 PRs on ${window.from}`);
        const left = await collect(halves[0]);
        const right = await collect(halves[1]);
        if (left + right !== total) throw drift();
        return total;
      }
      expected ??= total;
      if (expected !== total) throw drift();
      for (const pr of nodes(data.search)) {
        if (!positiveInt(pr.number) || found.has(pr.number)) throw drift();
        const day = utcDay(verifyPr(pr, verified));
        if (day < window.from || day > window.to) throw drift();
        found.set(pr.number, pr);
      }
      cursor = nextCursor(data.search, seen);
      const collected = found.size - offset;
      if (cursor === null ? collected !== expected : collected >= expected) throw drift();
      log(`  ${verified.fullName}: ${found.size} PRs`);
    } while (cursor !== null);
    return expected;
  }

  for (const window of monthWindows(cohortYear(year))) await collect(window);
  const out = [];
  for (const pr of found.values()) {
    out.push(await rawPullRequest(client, verified, pr));
  }
  return out;
}

async function checkPublicPath(client, fullName, expected) {
  const repo = await resolveRepo(client, fullName);
  if (!repo?.public || !sameRepo(repo.fullName, fullName)
    || (expected && (repo.repositoryId !== expected.repositoryId || repo.defaultBranch !== expected.branch))) {
    throw new ApiError(0, 'GitHub repository is not verified public at the requested path');
  }
}

/** Logins with a pre-year PR merged into a requested default branch; null when author lookups are capped. */
export async function fetchVeterans(client, repos, year, logins, { max = 150 } = {}) {
  const y = cohortYear(year);
  const byBranch = new Map();
  for (const input of repos) {
    const repo = searchableRepo(input);
    if (!byBranch.has(repo.branch)) byBranch.set(repo.branch, []);
    byBranch.get(repo.branch).push(repo);
  }
  const distinct = new Map();
  for (const login of logins) {
    if (typeof login !== 'string' || SEARCH_LOGIN.exec(login)?.[0] !== login) throw new ApiError(0, 'Invalid GitHub author login');
    const key = login.toLowerCase();
    if (!distinct.has(key)) distinct.set(key, login);
  }
  if (!Number.isSafeInteger(max) || max < 0) throw new ApiError(0, 'Invalid GitHub veteran search limit');
  if (distinct.size > Math.min(max, 150)) return null;
  if (!distinct.size || !byBranch.size) return [];

  const groups = [...byBranch.values()].map((rs) => ({
    baseQualifier: rs[0].baseQualifier,
    qualifiers: rs.map((repo) => `repo:${repo.fullName}`).join(' '),
    byUrl: new Map(rs.map((repo) => [`${API}/repos/${repoRef(repo.fullName).path}`.toLowerCase(), repo])),
  }));
  async function checkSources() {
    for (const rs of byBranch.values()) {
      for (const repo of rs) await checkPublicPath(client, repo.fullName, repo);
    }
  }

  await checkSources();
  const veterans = [];
  for (const [key, login] of distinct) {
    for (const { baseQualifier, qualifiers, byUrl } of groups) {
      const q = `is:pr is:merged author:${login} created:<${y}-01-01 ${baseQualifier} ${qualifiers}`;
      // REST exposes incomplete_results even on a successful search with no hits.
      const { total_count: total, incomplete_results: incomplete, items } =
        await client.search(`/search/issues?per_page=1&q=${encodeURIComponent(q)}`);
      if (incomplete !== false || !Number.isSafeInteger(total) || total < 0
        || !Array.isArray(items) || items.length !== Math.min(total, 1)) {
        throw new ApiError(0, 'Incomplete GitHub veteran search');
      }
      if (total === 0) continue;

      const [hit] = items;
      const url = hit?.repository_url;
      const repo = typeof url === 'string' && byUrl.get(url.toLowerCase());
      if (!repo || !positiveInt(hit.number)) throw new ApiError(0, 'Invalid GitHub veteran search hit');

      const data = await client.graphql(VETERAN_QUERY, { ...repoVariables(repo), number: hit.number });
      verifyPublicRepository(data?.repository, repo);
      const pr = data.repository.pullRequest;
      if (pr?.number !== hit.number || !sameRepo(pr.author?.login, key) || utcDay(verifyPr(pr, repo)) >= `${y}-01-01`) {
        throw new ApiError(0, 'GitHub PR did not match the veteran search');
      }
      veterans.push(login);
      break;
    }
  }
  await checkSources();
  return veterans;
}

export async function fetchDiff(client, fullName, number, { expectedRepo } = {}) {
  const { path } = repoRef(fullName);
  if (!positiveInt(number)) throw new ApiError(0, 'Invalid GitHub pull request number');
  const expected = expectedRepo === undefined ? null : publicRepo(expectedRepo);
  if (expected && !sameRepo(expected.fullName, fullName)) throw new ApiError(0, 'GitHub diff path did not match the expected repository');
  await checkPublicPath(client, fullName, expected);
  return client.diff(`/repos/${path}/pulls/${number}`, { followRedirects: false });
}

const INDEX_PAGE_SIZE = 100;
const MAX_INDEX_PAGES = 50;
const HYDRATION_BATCH = 25;
const DIRECT_REPO_FIELDS = `${REPO_FIELDS} isEmpty defaultBranchRef { name }`;
const MERGED_DEFAULT = 'states: [MERGED], baseRefName: $branch, orderBy: {field: CREATED_AT, direction: DESC}';
const INDEX_QUERY = `query($owner: String!, $name: String!, $branch: String!, $first: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) { ${DIRECT_REPO_FIELDS}
    pullRequests(${MERGED_DEFAULT}, first: $first, after: $cursor) {
      totalCount ${PAGE} nodes { id number baseRefName createdAt mergedAt author { login __typename } }
    } } }`;
const DIRECT_COUNT_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) { ${DIRECT_REPO_FIELDS}
    pullRequests(${MERGED_DEFAULT}, first: 1) { totalCount }
  } }`;
const HYDRATE_QUERY = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id ${PR_FIELDS} } } }`;
const directIndexes = new WeakMap();

function directCount(repository, repo) {
  verifyPublicRepository(repository, repo);
  const count = repository.pullRequests?.totalCount;
  if (!nonnegativeInt(count)) throw new ApiError(0, 'Invalid GitHub repository pull request count');
  if (repository.defaultBranchRef?.name !== repo.branch
    && !(repository.defaultBranchRef == null && repository.isEmpty === true && count === 0)) {
    throw new ApiError(0, 'GitHub response did not match the requested default branch');
  }
  if (repository.isEmpty === true && count !== 0) throw new ApiError(0, 'Invalid GitHub empty repository pull request count');
  return count;
}

function verifyDirectCount(count, expected) {
  if (count !== expected) throw new ApiError(0, 'GitHub repository pull request count changed during the scan');
}

async function confirmDirectCount(client, repo, expected) {
  const data = await client.graphql(DIRECT_COUNT_QUERY, { ...repoVariables(repo), branch: repo.branch });
  verifyDirectCount(directCount(data?.repository, repo), expected);
}

async function readDirectPage(client, repo, scan) {
  const data = await client.graphql(INDEX_QUERY, {
    ...repoVariables(repo), branch: repo.branch, first: INDEX_PAGE_SIZE, cursor: scan.cursor,
  });
  const repository = data?.repository;
  const count = directCount(repository, repo);
  scan.totalCount ??= count;
  verifyDirectCount(count, scan.totalCount);

  const page = repository.pullRequests;
  const batch = nodes(page);
  const continuing = scan.cursor !== null;
  scan.cursor = nextCursor(page, scan.cursors);
  const end = page.pageInfo.endCursor;
  if (scan.cursor === null && end != null && (typeof end !== 'string' || !end || scan.cursors.has(end))) {
    throw new ApiError(0, 'Invalid or repeated GitHub pagination cursor');
  }
  if (batch.length > INDEX_PAGE_SIZE || (!batch.length && (continuing || scan.cursor !== null))) {
    throw new ApiError(0, 'Invalid GitHub repository pull request page');
  }
  const seenCount = scan.ids.size + batch.length;
  if (scan.cursor === null ? seenCount !== count : seenCount >= count) {
    throw new ApiError(0, 'GitHub repository pull request count did not match the pages');
  }
  return batch.map((pr) => {
    const time = prTime(pr.createdAt, true);
    if (!isRepositoryId(pr.id) || !positiveInt(pr.number) || scan.ids.has(pr.id) || scan.numbers.has(pr.number)
      || time > scan.latest || pr.baseRefName !== repo.branch) {
      throw new ApiError(0, 'Invalid GitHub repository pull request identity or order');
    }
    prTime(pr.mergedAt, true);
    scan.latest = time;
    scan.ids.add(pr.id);
    scan.numbers.add(pr.number);
    return { id: pr.id, number: pr.number, time, author: checkedAuthor(pr.author) };
  });
}

async function scanCohort(client, repo, year) {
  const scan = { cursor: null, latest: Infinity, ids: new Set(), numbers: new Set(), cursors: new Set() };
  const from = Date.UTC(year, 0, 1);
  const until = Date.UTC(year + 1, 0, 1);
  const cohort = [];
  for (let n = 0; n < MAX_INDEX_PAGES; n++) {
    const older = [];
    for (const { id, number, time, author } of await readDirectPage(client, repo, scan)) {
      if (time < from) older.push(author);
      else if (time < until) {
        cohort.push({ id, number, time });
        if (cohort.length > MAX_PRS) throw new TooBigError('too many merged PRs in the requested year');
      }
    }
    const complete = scan.cursor === null;
    if (older.length || complete) {
      if (n > 0) await confirmDirectCount(client, repo, scan.totalCount);
      return { cohort, older, complete, totalCount: scan.totalCount };
    }
  }
  throw new TooBigError('needs more repository PR pages to verify the requested year');
}

const directIndexKey = (repo, year) => JSON.stringify([repo.fullName.toLowerCase(), repo.repositoryId, repo.branch, year]);

function directIndex(client, repo, year) {
  const key = directIndexKey(repo, cohortYear(year));
  if (!directIndexes.has(client)) directIndexes.set(client, new Map());
  const indexes = directIndexes.get(client);
  if (!indexes.has(key)) {
    const entry = {};
    entry.pending = scanCohort(client, repo, year).then((result) => (entry.result = result));
    indexes.set(key, entry);
  }
  return indexes.get(key).pending;
}

async function countHostedCohort(client, input, year) {
  return (await directIndex(client, publicRepo(input), year)).cohort.length;
}

async function fetchHostedCohort(client, input, year, { log = () => {} } = {}) {
  const repo = publicRepo(input);
  const { cohort, totalCount } = await directIndex(client, repo, year);
  const out = [];
  for (let offset = 0; offset < cohort.length; offset += HYDRATION_BATCH) {
    const batch = cohort.slice(offset, offset + HYDRATION_BATCH);
    const data = await client.graphql(HYDRATE_QUERY, { ids: batch.map(({ id }) => id) });
    const returned = new Map(nodes(data).map((pr) => [pr.id, pr]));
    if (returned.size !== batch.length || returned.size !== data.nodes.length) {
      throw new ApiError(0, 'Incomplete GitHub pull request hydration');
    }
    // Verify the whole response before following any file or review cursor.
    for (const { id, number, time } of batch) {
      const pr = returned.get(id);
      if (pr?.number !== number || verifyPr(pr, repo, true) !== time) {
        throw new ApiError(0, 'GitHub response did not match the indexed pull request');
      }
    }
    for (const { id } of batch) out.push(await rawPullRequest(client, repo, returned.get(id), true));
    log(`  ${repo.fullName}: ${out.length} PRs`);
  }
  await confirmDirectCount(client, repo, totalCount);
  return out;
}

async function fetchHostedVeterans(client, repos, year, logins, { max = 150 } = {}) {
  cohortYear(year);
  const requested = [...new Set(logins)];
  for (const login of requested) {
    if (typeof login !== 'string' || SEARCH_LOGIN.exec(login)?.[0] !== login) throw new ApiError(0, 'Invalid GitHub author login');
  }
  if (!nonnegativeInt(max)) throw new ApiError(0, 'Invalid GitHub veteran lookup limit');
  const missing = new Set(requested.map((login) => login.toLowerCase()));
  if (missing.size > Math.min(max, 150)) return null;
  if (!missing.size) return [];

  // Only use completed index data so optional lookup can't spend time needed by mandatory checks.
  const indexes = directIndexes.get(client);
  let complete = true;
  for (const input of repos) {
    const repo = publicRepo(input);
    const result = indexes?.get(directIndexKey(repo, year))?.result;
    if (!result?.complete) complete = false;
    for (const author of result?.older ?? []) {
      if (author === null) complete = false;
      else if (!author.isBot) missing.delete(author.login.toLowerCase());
    }
  }
  if (!complete && missing.size) return null;
  return requested.filter((login) => !missing.has(login.toLowerCase()));
}

/** GitHub Actions uses repository connections rather than installation-token Search. */
export const hostedGitHub = Object.freeze({
  name, avatarUrl, profileUrl, resolveRepo, fetchDiff,
  countCohort: countHostedCohort, fetchCohort: fetchHostedCohort, fetchVeterans: fetchHostedVeterans,
});

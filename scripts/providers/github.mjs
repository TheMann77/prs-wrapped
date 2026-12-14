import { execFileSync } from 'node:child_process';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { classifyRateLimit } from '../requests.mjs';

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

  async function request(url, init, body, kind, search) {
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
        if (++redirects > MAX_REDIRECTS || method !== 'GET' || !repoPath.test(url.pathname) || !repoPath.test(next.pathname)) {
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

  async function start(path, init, body, kind, forceSearch = false) {
    const url = apiUrl(path);
    const search = forceSearch || url.pathname.startsWith('/search/');
    return request(url, init, body, kind, search);
  }

  return {
    used,
    graphql: (query, variables = {}) => start('/graphql', { method: 'POST' }, { query, variables }, 'graphql'),
    rest: (path, { body, ...init } = {}) => start(path, init, body),
    diff: (path) => start(path, {}, undefined, 'diffs'),
    search: (path) => start(path, {}, undefined, undefined, true),
  };
}

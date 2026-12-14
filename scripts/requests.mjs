import { createHash } from 'node:crypto';

export const DAILY_CAP = 3;
export const MAX_PRS = 4000;
export const MIN_PRS = 10;
export const MIN_HUMAN_PRS = 5;

const CAP_EXEMPT_AUTHOR_ID = 51410756; // @TheMann77
const DAY = 86_400_000;
const SECTIONS = new Map([
  ['wrap name', 'name'],
  ['repositories', 'repos'],
  ['year', 'year'],
]);

export function parseIssueBody(body) {
  const empty = { name: '', repos: [], year: '' };
  const sections = new Map();
  let lines;
  for (const rawLine of (body ?? '').split(/\r?\n/)) {
    const heading = rawLine.match(/^###[ \t]+(.*)$/);
    if (heading) {
      const key = SECTIONS.get(heading[1].trim().toLowerCase());
      lines = undefined;
      if (!key) continue;
      // Keep ambiguous forms invalid when passed to the shared validator.
      if (sections.has(key)) return { ...empty, error: 'Duplicate request section.' };
      lines = [];
      sections.set(key, lines);
    } else if (lines) {
      const line = rawLine.trim();
      if (line && line !== '_No response_') lines.push(line);
    }
  }
  return {
    name: sections.get('name')?.join(' ') ?? empty.name,
    repos: sections.get('repos') ?? empty.repos,
    year: sections.get('year')?.join(' ') ?? empty.year,
  };
}

export function slug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '').slice(0, 30).replace(/-$/, '') || 'wrap';
}

const repoKey = (repos) => [...new Set(repos.map((repo) => repo.toLowerCase()))].sort().join(',');

export function wrapId(name, fullNames, year) {
  const key = `${String(name).trim().toLowerCase()}|${repoKey(fullNames)}|${year}`;
  const hash = createHash('sha1').update(key).digest('hex').slice(0, 8);
  return `${slug(name)}-${year}-${hash}`;
}

const login = (user) => typeof user?.login === 'string' ? user.login.trim().toLowerCase() : '';

function sameAuthor(a, b) {
  if (a?.id != null && b?.id != null) return a.id === b.id;
  const name = login(a);
  return name !== '' && name === login(b);
}

export function capExceeded(issue, allIssues) {
  if (issue.pull_request || issue.user?.id === CAP_EXEMPT_AUTHOR_ID) return false;
  const created = Date.parse(issue.created_at);
  let count = 0;
  for (const other of allIssues) {
    if (other.pull_request || other.number === issue.number || !sameAuthor(issue.user, other.user)) continue;
    const age = created - Date.parse(other.created_at);
    if (age < DAY && (age > 0 || (age === 0 && other.number < issue.number))) {
      if (++count >= DAILY_CAP) return true;
    }
  }
  return false;
}

export function reuseDecision(meta, now = new Date()) {
  if (!meta?.generatedAt) return null;
  const { generatedAt } = meta;
  const date = typeof generatedAt === 'string'
    && generatedAt.match(/^(\d{4}-\d{2}-\d{2})(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/i)?.[1];
  if (!date) return 'stale';
  const generated = Date.parse(generatedAt);
  const age = now - generated;
  // Date.parse can roll invalid calendar dates into the next month.
  if (!(age >= 0) || isoDay(Date.parse(date)) !== date) return 'stale';
  if (generated > Date.UTC(meta.year + 1, 0, 8)) return 'final';
  return age < 7 * DAY ? 'fresh' : 'stale';
}

export function findReusable(wraps, { id, year, fullNames }, now = new Date()) {
  const key = repoKey(fullNames);
  const usable = (wrap) => {
    const meta = wrap?.stats?.meta;
    return meta?.year === year && wrap.id !== 'demo' && !meta.demo
      && Array.isArray(meta.repos) && meta.repos.every((repo) => typeof repo === 'string')
      && repoKey(meta.repos) === key
      && ['final', 'fresh'].includes(reuseDecision(meta, now));
  };
  const same = wraps.find((wrap) => wrap?.id === id && usable(wrap));
  if (same) return { kind: 'same', wrap: same };
  const sibling = wraps.find((wrap) => wrap?.id !== id && usable(wrap));
  return sibling ? { kind: 'sibling', wrap: sibling } : null;
}

// Callers must deduplicate case-insensitive canonical names after resolving aliases, before counting PRs and repos.
export const estimateCost = (totalPrs, repoCount) => Math.ceil(totalPrs / 25) + 12 * repoCount + 20;

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

export function monthWindows(year) {
  return Array.from({ length: 12 }, (_, month) => ({
    from: isoDay(Date.UTC(year, month, 1)),
    to: isoDay(Date.UTC(year, month + 1, 0)),
  }));
}

export function splitWindow({ from, to }) {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!(start < end)) return null;
  const mid = start + Math.floor((end - start) / (2 * DAY)) * DAY;
  return [{ from, to: isoDay(mid) }, { from: isoDay(mid + DAY), to }];
}

const secondaryMessage = (message) => typeof message === 'string' && /\bsecondary rate limit/i.test(message);
const errorCodes = (error) => [error?.type, error?.extensions?.code];
const secondaryCode = (code) => code === 'SECONDARY_RATE_LIMIT' || code === 'SECONDARY_RATE_LIMITED';

function secondsToMs(value) {
  const ms = /^\d+$/.test(value ?? '') ? Number(value) * 1000 : NaN;
  return Number.isFinite(ms) ? ms : null;
}

const HTTP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HTTP_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function httpDateMs(value, now) {
  if (typeof value !== 'string') return null;
  // RFC 9110 HTTP-date: IMF-fixdate, RFC 850, or asctime (implicitly UTC).
  const parts = (
    /^(?<weekday>[A-Z][a-z]{2}), (?<day>\d{2}) (?<month>[A-Z][a-z]{2}) (?<year>\d{4}) (?<time>\d\d:\d\d:\d\d) GMT$/.exec(value)
    ?? /^(?<weekday>[A-Z][a-z]+), (?<day>\d{2})-(?<month>[A-Z][a-z]{2})-(?<year>\d{2}) (?<time>\d\d:\d\d:\d\d) GMT$/.exec(value)
    ?? /^(?<weekday>[A-Z][a-z]{2}) (?<month>[A-Z][a-z]{2}) (?<day>[ \d]\d) (?<time>\d\d:\d\d:\d\d) (?<year>\d{4})$/.exec(value)
  )?.groups;
  if (!parts) return null;

  const { weekday, day, month, year, time } = parts;
  const monthNumber = HTTP_MONTHS.indexOf(month) + 1;
  if (!monthNumber) return null;
  const monthDay = `${String(monthNumber).padStart(2, '0')}-${day.trim().padStart(2, '0')}`;
  let fullYear = Number(year);
  const twoDigitYear = year.length === 2;
  if (twoDigitYear) {
    const current = new Date(now);
    const cutoffYear = current.getUTCFullYear() + 50;
    fullYear += Math.floor(cutoffYear / 100) * 100;
    if (fullYear > cutoffYear || (fullYear === cutoffYear && `${monthDay}T${time}` > current.toISOString().slice(5, 19))) {
      fullYear -= 100;
    }
  }
  if (fullYear < 1900) return null;

  const leapSecond = time === '23:59:60';
  const iso = `${fullYear}-${monthDay}T${leapSecond ? '23:59:59' : time}.000Z`;
  const date = new Date(iso);
  // Date can normalize out-of-range calendar days, so require a round trip.
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso) return null;
  const dayName = HTTP_WEEKDAYS[date.getUTCDay()];
  if (weekday !== (twoDigitYear ? dayName : dayName.slice(0, 3))) return null;
  return date.getTime() + (leapSecond ? 1000 : 0);
}

function retryWait(retryAfter, now, attempt) {
  const seconds = secondsToMs(retryAfter);
  if (seconds !== null) return seconds;
  const date = httpDateMs(retryAfter, now);
  if (date !== null) return Math.max(0, date - now);
  return Math.min(60_000 * 2 ** attempt, 480_000);
}

export function classifyRateLimit({ status, headers, body }, { now = Date.now(), attempt = 0 } = {}) {
  const limitedStatus = status === 403 || status === 429;
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  // Only REST rate-limit statuses use a top-level error message.
  const secondary = (limitedStatus && secondaryMessage(body?.message))
    || errors.some((error) => secondaryMessage(error?.message) || errorCodes(error).some(secondaryCode));
  if (secondary && (limitedStatus || status === 200)) {
    return { kind: 'secondary', waitMs: retryWait(headers?.get('retry-after'), now, attempt) };
  }
  const primary = (limitedStatus && headers?.get('x-ratelimit-remaining') === '0')
    || errors.some((error) => errorCodes(error).includes('RATE_LIMITED'));
  if (primary && !secondary) {
    const reset = secondsToMs(headers?.get('x-ratelimit-reset'));
    const waitMs = reset === null ? retryWait(headers?.get('retry-after'), now, attempt) : Math.max(0, reset - now) + 5000;
    return { kind: 'primary', waitMs };
  }
  return status === 429 ? { kind: 'secondary', waitMs: retryWait(headers?.get('retry-after'), now, attempt) } : null;
}

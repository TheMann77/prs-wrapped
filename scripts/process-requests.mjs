import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { REPO_RE, validateRequest } from '../assets/shared/validate.js';
import { buildWrap, NotEnoughActivityError, PublicRepoError, resolvePublicRepos } from './build-wrap.mjs';
import * as github from './providers/github.mjs';
import { capExceeded, DAILY_CAP, estimateCost, findReusable, MAX_PRS, MIN_PRS, parseIssueBody, wrapId } from './requests.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const JOB_TIME = 170 * MINUTE;
const WRAP_RESERVE = 75 * MINUTE;
const LABELS = { 'wrap-request': '7c3aed', 'wrap-failed': 'd73a4a', 'wrap-queued': 'fbca04' };
const BOT = 'github-actions[bot]';
const BOT_ID = 41898282;
const BOT_EMAIL = `${BOT_ID}+${BOT}@users.noreply.github.com`;
const COAUTHOR = 'Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>';
const QUEUE_NOTE = "⏳ Queued: the GitHub API limit has been reached for now, so I'll retry automatically.";
const TERMINAL_DEFER = 'GitHub API limits kept getting in the way. Please try again later.';
const PUBLIC_ERROR = 'A repository is missing, inaccessible, or not public with the expected identity. Only public repositories can be wrapped.';
const RUN_ID = /^[1-9][0-9]{0,19}$/;
const WRAP_ID = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?-[0-9]{4}-[a-f0-9]{8}$/;
const REVISION = /^[a-f0-9]{40}$/;
// Register static artifacts by staged blob (`git ls-files --stage`), never by a demo flag.
const STATIC_WRAP_BLOBS = new Map([
  ['data/wraps/prs-2026-04fe4d90.json', '1c7fbb88d5528b43483692cccdaaeb641b4a36f6'],
  ['data/wraps/demo.json', 'd0eca30941e55dd3e34b5a16bef293186149d855'],
]);
const positiveInt = (n) => Number.isSafeInteger(n) && n > 0;
const statusIs = (error, ...codes) => error instanceof github.ApiError && codes.includes(error.status);
const marker = (id) => `<!-- wrap:queued:${id} -->`;
const isString = (value) => typeof value === 'string';
const matches = (pattern, value) => isString(value) && pattern.exec(value)?.[0] === value;
const comparableName = (name) => isString(name) ? name.trim().toLowerCase() : null;
const jsonEqual = (left, right) => JSON.stringify(left) === JSON.stringify(right);

class CollisionError extends Error {}
class LabelExistsError extends github.ApiError {}

function checkedConfig(config) {
  const { siteRepo, siteUrl } = config ?? {};
  if (!matches(REPO_RE, siteRepo) || /\/\.{1,2}$/.test(siteRepo)) throw new Error('Invalid site configuration.');
  const [owner, repo] = siteRepo.toLowerCase().split('/');
  const expected = `https://${owner}.github.io/${repo === `${owner}.github.io` ? '' : `${repo}/`}`;
  if (siteUrl !== expected) throw new Error('Invalid site configuration.');
  return { siteRepo, siteUrl };
}

function issuePath(number) {
  if (!positiveInt(number)) throw new Error('Invalid issue number.');
  return `/issues/${number}`;
}

function cohortSizeError(total) {
  if (!Number.isSafeInteger(total)) return 'Could not verify the total number of merged PRs.';
  if (total > MAX_PRS) return `This is too big to wrap: more than ${MAX_PRS.toLocaleString('en-GB')} merged PRs. Try fewer repositories.`;
  if (total < MIN_PRS) return `Not enough activity: at least ${MIN_PRS} merged PRs are needed.`;
}

function sourceListMatches(sources, repos) {
  if (!Array.isArray(sources) || sources.length !== repos.length) return false;
  const byName = new Map(repos.map((repo) => [repo.fullName, repo]));
  for (const source of sources) {
    const repo = byName.get(source?.fullName);
    if (!repo || source.repositoryId !== repo.repositoryId || source.defaultBranch !== repo.defaultBranch) return false;
    byName.delete(source.fullName);
  }
  return !byName.size;
}

function compatible(meta, year, repos) {
  const names = new Set(repos.map(({ fullName }) => fullName));
  return meta?.year === year && !meta.demo && Array.isArray(meta.repos) && meta.repos.length === names.size
    && meta.repos.every((name) => names.delete(name)) && sourceListMatches(meta.sources, repos);
}

function assertCanWrite(existing, { name, year, repos }) {
  if (existing && (!compatible(existing.stats?.meta, year, repos)
    || comparableName(existing.stats.meta.name) !== comparableName(name))) throw new CollisionError();
}

async function recheck(client, provider, repos) {
  const current = await resolvePublicRepos(client, repos.map(({ fullName }) => fullName), provider);
  if (!sourceListMatches(current, repos)) throw new PublicRepoError(PUBLIC_ERROR);
}

async function saveWrap(git, request, number, verify) {
  const { id, stats } = request;
  for (let attempt = 0; attempt < 3; attempt++) {
    await git.refresh();
    const existing = (await git.readWraps()).find((wrap) => wrap.id === id);
    assertCanWrite(existing, request);
    await verify();
    if ((existing && jsonEqual(existing.stats, stats)) || await git.store(id, stats, number, verify)) {
      await git.clean();
      return;
    }
    await git.clean();
  }
  throw new Error('Could not fast-forward main.');
}

function pagesPublisher(api, now, sleep, jobDeadline, log, verifyDeployment) {
  const requested = new Map();
  let accepted;
  let blocked = false;
  let halted = false;
  const halt = () => {
    if (!halted) log('Pages publication halted: review tracked wrap provenance, cohort sizes, source visibility, and the current main revision before retrying. This cannot recall an already requested build or a served snapshot.');
    halted = true;
  };
  const report = (error, requesting) => {
    if (statusIs(error, 401, 403) || (requesting && statusIs(error, 404))) {
      if (!blocked) log('Pages API permission or configuration blocked publication.');
      blocked = true;
    } else {
      log('Pages API request failed; a later run can retry publication.');
    }
  };
  const latest = async (deadline) => {
    try {
      return await api('/pages/builds/latest', { deadline });
    } catch (error) {
      if (!statusIs(error, 404)) report(error, false);
      return null;
    }
  };
  const currentDeployment = async (deadline) => {
    if (now() >= deadline) return;
    const observed = await latest(deadline);
    if (observed?.status === 'built') return matches(REVISION, observed.commit) ? observed : undefined;
    try {
      for (let page = 1; page <= 10 && now() < deadline; page++) {
        const builds = await api(`/pages/builds?per_page=100&page=${page}`, { deadline });
        if (!Array.isArray(builds)) throw new Error('Invalid Pages build history.');
        const successful = builds.find((build) => build?.status === 'built');
        if (successful) return matches(REVISION, successful.commit) ? successful : undefined;
        if (builds.length < 100) return;
      }
    } catch (error) {
      if (!statusIs(error, 404)) report(error, false);
    }
  };
  const verify = async (target, deadline, confirmMain = true) => {
    if (halted) return false;
    try {
      await verifyDeployment(target, Math.min(now() + MINUTE, deadline), confirmMain);
      return true;
    } catch {
      halt();
      return false;
    }
  };
  const start = async (target, observed, deadline) => {
    if (blocked || requested.has(target) || (observed?.commit === target
      && ['built', 'queued', 'building'].includes(observed.status))) return;
    if (!await verify(target, deadline)) return;
    const previousError = observed?.commit === target && observed.status === 'errored' ? observed : null;
    requested.set(target, { previousError, progressed: false });
    try {
      await api('/pages/builds', { method: 'POST', deadline });
    } catch (error) {
      report(error, true);
    }
  };
  const finished = (target, build) => {
    if (build?.commit !== target) return false;
    if (build.status === 'built') return true;
    const attempt = requested.get(target);
    if (attempt && ['queued', 'building'].includes(build.status)) attempt.progressed = true;
    if (build.status !== 'errored') return false;
    const previous = attempt?.previousError;
    // The failed build that prompted startup recovery can still be "latest" while the new build queues.
    return !previous || attempt.progressed || ['url', 'created_at'].some((key) =>
      isString(previous[key]) && isString(build[key]) && previous[key] !== build[key]);
  };
  const buildKey = ({ commit, url, created_at }) => JSON.stringify([commit, url, created_at]);
  return {
    get halted() { return halted; },
    halt,
    async heal(head) {
      const deadline = Math.min(now() + MINUTE, jobDeadline);
      const observed = await latest(deadline);
      if (observed?.commit === head && ['built', 'queued', 'building'].includes(observed.status)) {
        if (await verify(head, deadline) && observed.status === 'built') accepted = buildKey(observed);
      } else {
        await start(head, observed, deadline);
      }
    },
    async publish(target) {
      const deadline = Math.min(now() + 10 * MINUTE, jobDeadline);
      let build = await latest(deadline);
      await start(target, build, deadline);
      if (!requested.has(target) && build?.commit !== target) return;
      if (build?.commit === target && ['queued', 'building'].includes(build.status)
        && !await verify(target, deadline)) return;
      while (!halted && !blocked) {
        if (finished(target, build)) {
          if (build.status === 'built' && await verify(target, deadline)) accepted = buildKey(build);
          return;
        }
        const remaining = deadline - now();
        if (remaining <= 0) return;
        await sleep(Math.min(10_000, remaining));
        if (now() >= deadline) return;
        build = await latest(deadline);
      }
    },
    async provesPublished(matchesOutput) {
      const deadline = Math.min(now() + MINUTE, jobDeadline);
      const build = await currentDeployment(deadline);
      if (!build || !await matchesOutput(build.commit)) return false;
      const key = buildKey(build);
      if (accepted === key) return true;
      // The confirmed deployment need not be current main, but it still needs valid sources.
      if (!await verify(build.commit, deadline, false)) return false;
      accepted = key;
      const fresh = await currentDeployment(deadline);
      return Boolean(fresh && buildKey(fresh) === key);
    },
  };
}

/** Drain the request queue. Runtime I/O is supplied by the guarded CLI below. */
export async function runRequests({
  config, site, makeClient, git, runId, provider = github, now = Date.now, sleep = sleepFor,
  log = () => {}, jobDeadline = now() + JOB_TIME,
}) {
  const { siteRepo, siteUrl } = checkedConfig(config);
  if (!matches(RUN_ID, runId)) throw new Error('Invalid workflow run identifier.');
  const runUrl = `https://github.com/${siteRepo}/actions/runs/${runId}`;
  const api = (path, init) => site.rest(`/repos/${siteRepo}${path}`, init);
  const post = (body) => ({ method: 'POST', body });
  const comment = (n, body) => api(`${issuePath(n)}/comments`, post({ body }));
  const label = (n, name) => api(`${issuePath(n)}/labels`, post({ labels: [name] }));
  const close = async (n, reason) => {
    try {
      await api(`${issuePath(n)}/labels/wrap-queued`, { method: 'DELETE' });
    } catch (error) {
      // The shared client expects JSON; GitHub returns an empty 204 for this operation.
      if (!statusIs(error, 204, 404)) throw error;
    }
    await api(issuePath(n), { method: 'PATCH', body: { state: 'closed', state_reason: reason } });
  };
  const fail = async (n, message) => {
    await comment(n, `😢 ${message}`);
    await label(n, 'wrap-failed');
    await close(n, 'not_planned');
  };
  const paginate = async (path) => {
    const result = [];
    for (let page = 1; ; page++) {
      const batch = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      if (!Array.isArray(batch)) throw new Error('Invalid GitHub collection.');
      result.push(...batch);
      if (batch.length < 100) return result;
    }
  };
  const knownIssues = (items) => items.filter((issue) => !issue?.pull_request && positiveInt(issue?.number)
    && Number.isFinite(Date.parse(issue.created_at)));
  const keyOrder = (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.number - b.number;

  async function readDeferrals(n) {
    const comments = await paginate(`${issuePath(n)}/comments`);
    const runs = new Set();
    let notedFailure = false;
    for (const { body, user } of comments) {
      if (user?.id !== BOT_ID || user.login !== BOT || user.type !== 'Bot' || !isString(body)) continue;
      if (body === `😢 ${TERMINAL_DEFER}`) notedFailure = true;
      const prefix = `${QUEUE_NOTE}\n\n`;
      const text = body.startsWith(prefix) ? body.slice(prefix.length) : body;
      const previous = /^<!-- wrap:queued:([1-9][0-9]{0,19}) -->$/.exec(text);
      if (previous?.[0] === text) runs.add(previous[1]);
    }
    return { runs, notedFailure };
  }

  async function finishDeferral(n, notedFailure) {
    if (!notedFailure) await comment(n, `😢 ${TERMINAL_DEFER}`);
    await label(n, 'wrap-failed');
    await close(n, 'not_planned');
  }

  async function defer(n) {
    const { runs, notedFailure } = await readDeferrals(n);
    if (!runs.has(runId)) {
      if (runs.size < 2) await label(n, 'wrap-queued');
      await comment(n, `${runs.size ? '' : `${QUEUE_NOTE}\n\n`}${marker(runId)}`);
      runs.add(runId);
    }
    if (runs.size < 3) return true;
    await finishDeferral(n, notedFailure);
    return false;
  }

  async function prepare(issue, recent) {
    const n = issue.number;
    if (capExceeded(issue, recent)) {
      await fail(n, `Sorry, there's a limit of ${DAILY_CAP} wrap requests per person per day. Please try again tomorrow.`);
      return;
    }
    const { runs, notedFailure } = await readDeferrals(n);
    if (runs.size >= 3) {
      try {
        await finishDeferral(n, notedFailure);
      } catch {
        log('Could not finalize a terminal wrap request deferral; a later run can retry.');
      }
      return;
    }
    const v = validateRequest(parseIssueBody(isString(issue.body) ? issue.body : ''), new Date(now()));
    if (!v.ok) {
      await fail(n, `I couldn't process this request:\n\n${v.errors.map((error) => `- ${error}`).join('\n')}`);
      return;
    }
    await git.refresh();
    const { name, year, repos: refs } = v.value;
    const client = makeClient({ jobDeadline });
    const repos = await resolvePublicRepos(client, refs, provider);
    const fullNames = repos.map((repo) => repo.fullName);
    const id = wrapId(name, fullNames, year);
    const request = { id, name, year, repos, number: n };
    const wraps = await git.readWraps();
    assertCanWrite(wraps.find((wrap) => wrap.id === id), request);
    const reuse = findReusable(wraps.filter(({ stats }) => compatible(stats?.meta, year, repos)
      && !cohortSizeError(stats.totals?.allPrs)),
      { id, year, fullNames }, new Date(now()));
    const verify = () => recheck(client, provider, repos);
    if (reuse?.kind === 'same') {
      await verify();
      return { ...request, stats: reuse.wrap.stats, written: false };
    }
    let stats;
    if (reuse?.kind === 'sibling') {
      stats = { ...reuse.wrap.stats, meta: { ...reuse.wrap.stats.meta, name } };
    } else {
      let total = 0;
      for (const repo of repos) total += await provider.countCohort(client, repo, year);
      const preflightError = cohortSizeError(total);
      if (preflightError) {
        await fail(n, preflightError);
        return;
      }
      const { rateLimit } = await client.graphql('query { rateLimit { remaining } }');
      if (!Number.isSafeInteger(rateLimit?.remaining) || rateLimit.remaining < 0) throw new Error('Invalid rate limit.');
      // Reserve quota for follow-up pages and veteran checks; transport enforces the hard request budget.
      const veteranChecks = Math.min(total, 150);
      if (rateLimit.remaining < estimateCost(total, repos.length) + 100 + veteranChecks) throw new github.DeferError();
      stats = await buildWrap({ name, repos, year, client, provider });
      const fetchedError = cohortSizeError(stats.totals.allPrs);
      if (fetchedError) {
        await fail(n, fetchedError);
        return;
      }
      stats.meta.generatedAt = stats.generatedAt = new Date(now()).toISOString();
    }
    await saveWrap(git, { ...request, stats }, n, verify);
    return { ...request, stats, written: true };
  }

  const reportFailure = async (number, error) => {
    let message;
    if (error instanceof PublicRepoError) message = PUBLIC_ERROR;
    else if (error instanceof CollisionError) message = 'A different wrap already uses this link. Try a different wrap name.';
    else if (error instanceof github.TooBigError) message = 'This is too big to wrap. Try fewer repositories.';
    else if (error instanceof NotEnoughActivityError) message = 'Not enough human activity: at least 5 merged PRs by people are needed.';
    else {
      log('Unexpected wrap request failure.');
      message = `Something went wrong while making this wrap. [Run log](${runUrl})`;
    }
    try {
      await fail(number, message);
    } catch {
      log('Could not record a wrap request failure.');
    }
  };
  const handleIssueError = async (number, error) => {
    if (error instanceof github.DeferError) {
      try {
        return await defer(number);
      } catch {
        log('Could not record a wrap request deferral.');
        return true;
      }
    }
    await reportFailure(number, error);
    return false;
  };

  for (const [name, color] of Object.entries(LABELS)) {
    try {
      await api('/labels', post({ name, color }));
    } catch (error) {
      if (!(error instanceof LabelExistsError)) throw error;
    }
  }
  const publisher = pagesPublisher(api, now, sleep, jobDeadline, log, async (target, deadline, confirmMain) => {
    const checkTime = () => {
      if (now() >= deadline) throw new Error('Pages verification deadline reached.');
    };
    const identities = new Map();
    for (const { id, stats } of await git.publicationWraps(target, checkTime)) {
      checkTime();
      const meta = stats?.meta;
      const sources = meta?.sources;
      if (!Array.isArray(sources) || !sources.length || sources.length > 5
        || !Number.isInteger(meta.year) || !isString(meta.name) || !compatible(meta, meta.year, sources)
        || wrapId(meta.name, meta.repos, meta.year) !== id) throw new PublicRepoError(PUBLIC_ERROR);
      const sizeError = cohortSizeError(stats.totals?.allPrs);
      if (sizeError) throw new Error(sizeError);
      for (const source of sources) {
        const prior = identities.get(source.fullName);
        if (prior && !sourceListMatches([prior], [source])) throw new PublicRepoError(PUBLIC_ERROR);
        identities.set(source.fullName, source);
      }
    }
    const client = { rest: (path, init) => site.rest(path, { ...init, deadline }) };
    for (const source of identities.values()) {
      checkTime();
      await recheck(client, provider, [source]);
    }
    if (confirmMain && await git.refresh() !== target) throw new Error('Main changed before Pages publication.');
    checkTime();
  });
  const startHead = await git.refresh();
  await publisher.heal(startHead);
  if (publisher.halted) return { publicationHalted: true };
  const listed = knownIssues(await paginate('/issues?labels=wrap-request&state=open'));
  const open = [...new Map(listed.map((issue) => [issue.number, issue])).values()].sort(keyOrder);
  if (!open.length) return;
  const since = new Date(Math.min(now() - 2 * DAY, Date.parse(open[0].created_at) - DAY)).toISOString();
  const recent = knownIssues(await paginate(`/issues?labels=wrap-request&state=all&since=${encodeURIComponent(since)}`));
  const everyone = [...new Map([...recent, ...open].map((issue) => [issue.number, issue])).values()];
  const ready = [];

  for (const issue of open) {
    if (now() >= jobDeadline - WRAP_RESERVE) break;
    try {
      const result = await prepare(issue, everyone);
      if (result) ready.push(result);
    } catch (error) {
      await git.clean();
      if (await handleIssueError(issue.number, error)) break;
    }
  }

  if (!ready.length) return;
  const target = await git.refresh();
  const matchesOutput = async (revision, { id, stats }) => jsonEqual(await git.readWrapAt(revision, id), stats);
  const verified = [];
  let unsafeWrite = false;
  for (const result of ready) {
    try {
      if (!await matchesOutput(target, result)) throw new CollisionError();
      await recheck(site, provider, result.repos);
      verified.push(result);
    } catch (error) {
      unsafeWrite ||= result.written;
      await handleIssueError(result.number, error);
    }
  }
  if (unsafeWrite) publisher.halt();
  if (publisher.halted) return { publicationHalted: true };
  if (!verified.length) return;
  await publisher.publish(target);
  if (publisher.halted) return { publicationHalted: true };
  for (const result of verified) {
    const { id, number, repos } = result;
    try {
      await recheck(site, provider, repos);
    } catch (error) {
      await handleIssueError(number, error);
      continue;
    }
    try {
      const published = await publisher.provesPublished(async (revision) => {
        try {
          return await matchesOutput(revision, result);
        } catch {
          return false;
        }
      });
      if (publisher.halted) return { publicationHalted: true };
      const link = `${siteUrl}?w=${id}`;
      await comment(number, published ? `🎁 Your wrap is ready: ${link}`
        : `Publishing is delayed. Your wrap should appear here after the next Pages build: ${link}`);
      await close(number, 'completed');
    } catch {
      log('Could not finalize a wrap request; a later run can retry.');
    }
  }
  await git.clean();
}

function statIfPresent(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function wrapPath(id) {
  if (!matches(WRAP_ID, id)) throw new Error('Invalid wrap identifier.');
  return `data/wraps/${id}.json`;
}

export function createWrapCheckout(cwd, git) {
  const dirs = [join(cwd, 'data'), join(cwd, 'data', 'wraps')];
  let pending;
  const workPath = (id) => {
    wrapPath(id);
    return join(dirs[1], `${id}.json`);
  };
  const directory = (create = false) => {
    for (const dir of dirs) {
      const current = statIfPresent(dir);
      if (current && !current.isDirectory()) throw new Error('Unsafe wrap directory.');
      if (!current) {
        if (!create) return false;
        mkdirSync(dir);
      }
    }
    return true;
  };
  const status = () => git('status', '--porcelain=v1', '-z', '--untracked-files=all');
  const assertClean = () => {
    if (pending || status()) throw new Error('Wrap checkout is not clean.');
  };
  const wrapTree = (revision) => {
    if (!matches(REVISION, revision)) throw new Error('Invalid wrap tree revision.');
    const entries = git('ls-tree', '-r', '-z', revision, '--', 'data/wraps/').split('\0').filter(Boolean);
    return new Map(entries.flatMap((entry) => {
      const tab = entry.indexOf('\t');
      const path = entry.slice(tab + 1);
      if (tab < 0 || !path.startsWith('data/wraps/')) throw new Error('Invalid wrap tree path.');
      if (!path.endsWith('.json')) return [];
      return [[path, entry.slice(0, tab)]];
    }));
  };
  const clean = () => {
    if (pending) {
      const path = wrapPath(pending);
      if (!directory()) throw new Error('Unsafe wrap cleanup.');
      const file = workPath(pending);
      const stat = statIfPresent(file);
      if (stat && !stat.isFile()) throw new Error('Unsafe wrap output.');
      if (git('ls-files', '-z', '--', path) === `${path}\0`) {
        git('restore', '--source=HEAD', '--staged', '--worktree', '--', path);
      } else if (stat) {
        unlinkSync(file);
      }
      pending = undefined;
    }
    assertClean();
  };
  return {
    clean,
    refresh() {
      assertClean();
      git('fetch', '--no-tags', 'origin', 'refs/heads/main');
      const revision = git('rev-parse', '--verify', 'FETCH_HEAD^{commit}').trim();
      if (!matches(REVISION, revision)) throw new Error('Invalid main revision.');
      git('checkout', '--detach', '--no-overwrite-ignore', revision);
      assertClean();
      return revision;
    },
    readWraps() {
      if (!directory()) return [];
      return git('ls-files', '-z', '--', 'data/wraps/').split('\0').flatMap((file) => {
        if (!file.startsWith('data/wraps/') || !file.endsWith('.json')) return [];
        const id = file.slice('data/wraps/'.length, -5);
        if (!matches(WRAP_ID, id)) return [];
        const path = workPath(id);
        if (!statIfPresent(path)?.isFile()) throw new Error('Unsafe wrap file.');
        return [{ id, stats: JSON.parse(readFileSync(path, 'utf8')) }];
      });
    },
    readWrapAt(revision, id) {
      if (!matches(REVISION, revision)) throw new Error('Invalid Pages revision.');
      const path = wrapPath(id);
      const entry = git('ls-tree', '-z', revision, '--', path);
      if (!entry) return null;
      const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.*)\0$/.exec(entry);
      if (!match || match[2] !== path) throw new Error('Unsafe wrap revision.');
      return JSON.parse(git('cat-file', 'blob', match[1]));
    },
    publicationWraps(target, checkTime = () => {}) {
      checkTime();
      return [...wrapTree(target)].flatMap(([path, entry]) => {
        checkTime();
        const trusted = STATIC_WRAP_BLOBS.get(path);
        if (trusted && entry === `100644 blob ${trusted}`) return [];
        const id = path.slice('data/wraps/'.length, -5);
        wrapPath(id);
        const match = /^100(?:644|755) blob ([a-f0-9]{40})$/.exec(entry);
        if (!match) throw new Error('Unsafe unpublished wrap.');
        return [{ id, stats: JSON.parse(git('cat-file', 'blob', match[1])) }];
      });
    },
    async store(id, stats, number, beforePush) {
      issuePath(number);
      assertClean();
      const path = wrapPath(id);
      const file = workPath(id);
      directory(true);
      const existing = statIfPresent(file);
      const tracked = git('ls-files', '-z', '--', path) === `${path}\0`;
      if (existing ? !existing.isFile() || !tracked : tracked) throw new Error('Unsafe wrap output.');
      pending = id;
      writeFileSync(file, JSON.stringify(stats, null, 2), { flag: existing ? 'w' : 'wx' });
      git('add', '--', path);
      if (status() !== `${existing ? 'M' : 'A'}  ${path}\0`) throw new Error('Only the exact wrap output may be committed.');
      git('-c', 'commit.gpgsign=false', 'commit', '-m', `Add wrap ${id} (#${number})`, '-m', COAUTHOR);
      pending = undefined;
      assertClean();
      await beforePush();
      try {
        git('push', 'origin', 'HEAD:refs/heads/main');
        return true;
      } catch {
        return false;
      }
    },
  };
}

function onlyOnActions(env, root) {
  if (env.GITHUB_ACTIONS !== 'true' || env.CI !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted'
    || env.GITHUB_SERVER_URL !== 'https://github.com' || env.GITHUB_API_URL !== 'https://api.github.com'
    || env.GITHUB_REF !== 'refs/heads/main' || !['issues', 'workflow_dispatch', 'schedule'].includes(env.GITHUB_EVENT_NAME)
    || !matches(REVISION, env.GITHUB_SHA) || !matches(RUN_ID, env.GITHUB_RUN_ID)
    || !env.GITHUB_TOKEN?.trim() || !env.GITHUB_WORKSPACE || !isAbsolute(env.GITHUB_WORKSPACE)
    || realpathSync(env.GITHUB_WORKSPACE) !== root || realpathSync(process.cwd()) !== root
    || !lstatSync(join(root, '.git')).isDirectory() || !lstatSync(join(root, 'site.config.json')).isFile()
    || Object.keys(env).some((key) => /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*)$/i.test(key))) {
    throw new Error('Invalid runner context.');
  }
}

function siteClient(options, siteRepo) {
  const client = github.createClient(options);
  return {
    async rest(path, { deadline, ...init } = {}) {
      const scoped = deadline === undefined ? options : { ...options, jobDeadline: deadline };
      const provision = path === `/repos/${siteRepo}/labels`;
      const publish = path === `/repos/${siteRepo}/pages/builds`;
      const comment = /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(path);
      if (init.method !== 'POST' || (!provision && !publish && !comment)) {
        return (deadline === undefined ? client : github.createClient(scoped)).rest(path, init);
      }
      // A transport retry of an ambiguous POST can queue a second build or post a second comment.
      let dispatched = false, alreadyExists = false;
      const once = github.createClient({
        ...scoped,
        fetch: async (url, request) => {
          if (dispatched) return new Response(null, { status: 409 });
          dispatched = true;
          const response = await fetch(url, request);
          if (provision && response.status === 422) {
            const body = await response.clone().json().catch(() => null);
            alreadyExists = Array.isArray(body?.errors) && body.errors.length > 0 && body.errors.every(
              (error) => error?.resource === 'Label' && error.field === 'name' && error.code === 'already_exists');
          }
          return response;
        },
      });
      try {
        return await once.rest(path, init);
      } catch (error) {
        if (alreadyExists && statusIs(error, 422)) throw new LabelExistsError(422);
        throw error;
      }
    },
  };
}

async function main() {
  const env = process.env;
  const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'));
  let config, runGit;
  try {
    onlyOnActions(env, root);
    config = checkedConfig(JSON.parse(readFileSync(join(root, 'site.config.json'), 'utf8')));
    if (env.GITHUB_REPOSITORY?.toLowerCase() !== config.siteRepo.toLowerCase()) throw new Error('Site repository mismatch.');
    const gitEnv = {
      ...env, GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: BOT, GIT_AUTHOR_EMAIL: BOT_EMAIL, GIT_COMMITTER_NAME: BOT, GIT_COMMITTER_EMAIL: BOT_EMAIL,
    };
    delete gitEnv.GITHUB_TOKEN;
    runGit = (...args) => {
      try {
        return execFileSync('git', args, { cwd: root, env: gitEnv, encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
      } catch {
        throw new Error('Git command failed.');
      }
    };
    const expected = `https://github.com/${config.siteRepo.toLowerCase()}`;
    const isOrigin = (url) => [expected, `${expected}.git`].includes(url.trim().toLowerCase());
    if (realpathSync(runGit('rev-parse', '--show-toplevel').trim()) !== root
      || runGit('rev-parse', '--verify', 'HEAD').trim() !== env.GITHUB_SHA
      || !isOrigin(runGit('remote', 'get-url', '--all', 'origin'))
      || !isOrigin(runGit('remote', 'get-url', '--push', '--all', 'origin'))) throw new Error('Checkout mismatch.');
  } catch {
    console.error('Wrap processor requires a trusted GitHub Actions checkout.');
    process.exitCode = 1;
    return;
  }
  const token = env.GITHUB_TOKEN.trim();
  const jobDeadline = Date.now() + JOB_TIME;
  const site = siteClient({ token, jobDeadline, limits: { graphql: Infinity, diffs: Infinity, ms: Infinity } }, config.siteRepo);
  const result = await runRequests({
    config, site, provider: github.hostedGitHub, makeClient: (options) => github.createClient({ ...options, token }),
    git: createWrapCheckout(root, runGit), runId: env.GITHUB_RUN_ID, jobDeadline, log: (message) => console.error(message),
  });
  if (result?.publicationHalted) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch(() => {
    console.error('Wrap processor stopped before it could finish safely.');
    process.exitCode = 1;
  });
}

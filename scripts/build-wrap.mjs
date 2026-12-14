import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_RE } from '../assets/shared/validate.js';
import { charChange, computeAll, isBot } from './compute.mjs';
import * as github from './providers/github.mjs';
import { MIN_HUMAN_PRS } from './requests.mjs';

export class NotEnoughActivityError extends Error {}
export class PublicRepoError extends Error {}
export class BuildWrapError extends Error {}

const cacheRoot = fileURLToPath(new URL('../data/raw', import.meta.url));
const repoKey = (r) => r.fullName.toLowerCase();
const publicRequired = () => new PublicRepoError('A repository is missing, inaccessible, or lacks a verified public identity.');
const scopeChanged = () => new PublicRepoError('A repository no longer matches the expected public identity, canonical name, and default branch.');

function assertPublic(repo) {
  if (repo?.public !== true || !github.isRepositoryId(repo.repositoryId)
    || typeof repo.fullName !== 'string' || !REPO_RE.test(repo.fullName)
    || /\/\.{1,2}$/.test(repo.fullName) || typeof repo.defaultBranch !== 'string' || !repo.defaultBranch) {
    throw publicRequired();
  }
}

function distinctPublicRepos(repos) {
  const found = new Map();
  const namesById = new Map();
  for (const repo of repos) {
    assertPublic(repo);
    const key = repoKey(repo);
    const existing = found.get(key);
    const previousName = namesById.get(repo.repositoryId);
    if ((existing && (existing.repositoryId !== repo.repositoryId || existing.defaultBranch !== repo.defaultBranch))
      || (previousName && previousName !== key)) throw scopeChanged();
    namesById.set(repo.repositoryId, key);
    if (!existing) found.set(key, repo);
  }
  if (!found.size) throw publicRequired();
  return [...found.values()];
}

async function providerCall(phase, fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof github.TooBigError || error instanceof github.DeferError) throw error;
    const status = error instanceof github.ApiError && Number.isInteger(error.status)
      && error.status >= 100 && error.status <= 599 ? ` (HTTP ${error.status})` : '';
    throw new BuildWrapError(`${phase} failed${status}.`);
  }
}

/** Resolve validated refs before consumers count, budget, or derive a wrap ID. */
export async function resolvePublicRepos(client, refs, provider = github) {
  const resolved = [];
  for (const ref of refs) {
    const repo = await providerCall('Repository lookup', () => provider.resolveRepo(client, ref));
    assertPublic(repo);
    resolved.push(repo);
  }
  return distinctPublicRepos(resolved);
}

async function recheckRepo(client, provider, repo) {
  const current = await providerCall('Public repository recheck', () => provider.resolveRepo(client, repo.fullName));
  if (current?.public !== true || typeof current.fullName !== 'string'
    || repoKey(current) !== repoKey(repo) || current.repositoryId !== repo.repositoryId
    || current.defaultBranch !== repo.defaultBranch) throw scopeChanged();
}

function statIfPresent(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function localCache(cacheDir, repos, year, provider) {
  const dir = resolve(cacheDir);
  const sub = relative(cacheRoot, dir);
  if (sub === '..' || sub.startsWith(`..${sep}`) || isAbsolute(sub)) {
    throw new BuildWrapError('The local cache must be under data/raw.');
  }
  const sources = [...repos].sort((a, b) => repoKey(a).localeCompare(repoKey(b)))
    .map((r) => [repoKey(r), r.repositoryId, r.defaultBranch]);
  const key = createHash('sha256').update(JSON.stringify([2, provider.name, year, sources])).digest('hex');
  const file = join(dir, `${key}.json`);
  const checkPath = () => {
    let path = resolve(cacheRoot, '..');
    for (const part of ['raw', ...(sub ? sub.split(sep) : [])]) {
      if (statIfPresent(path)?.isSymbolicLink()) throw new BuildWrapError('The local cache cannot use symbolic links.');
      path = join(path, part);
    }
    if (statIfPresent(path)?.isSymbolicLink() || statIfPresent(file)?.isSymbolicLink()) {
      throw new BuildWrapError('The local cache cannot use symbolic links.');
    }
  };
  return {
    read() {
      checkPath();
      if (!statIfPresent(file)) return null;
      const cached = JSON.parse(readFileSync(file, 'utf8'));
      if (!repos.every((r) => Array.isArray(cached?.[repoKey(r)]))) throw new Error('Invalid cache');
      return cached;
    },
    write(cohorts) {
      checkPath();
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify(cohorts));
    },
  };
}

const rawAuthor = (author) => author == null ? null : { login: author.login, isBot: author.isBot };
const rawPr = ({ number, title, url, createdAt, mergedAt, additions, deletions, changedFiles, author, files, reviews }) => ({
  number, title, url, createdAt, mergedAt, additions, deletions, changedFiles, author: rawAuthor(author),
  files: files === null ? null : files.map(({ path, additions, deletions }) => ({ path, additions, deletions })),
  reviews: reviews.map(({ author, state, submittedAt, comments }) => ({
    author: rawAuthor(author), state, submittedAt, comments: { totalCount: comments.totalCount },
  })),
});

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:[ \t].*)?$/;
const gitHeader = /^diff --git (?:"?a\/).+ (?:"?b\/).+$/;
const gitMetadata = /^(?:index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]{6})?|(?:old mode|new mode|new file mode|deleted file mode) [0-7]{6}|(?:dis)?similarity index \d+%|(?:rename|copy) (?:from|to) .+|Binary files .+ and .+ differ)$/;
const metadataOnly = (headers) => headers.some((line) => /^(?:new file mode |deleted file mode |Binary files )/.test(line))
  || ['old mode |new mode ', 'rename from |rename to ', 'copy from |copy to '].some((pair) =>
    pair.split('|').every((prefix) => headers.some((line) => line.startsWith(prefix))));

// charChange scores edits but does not check the integrity of the surrounding patch.
function measureDiff(diff, pr) {
  if (typeof diff !== 'string' || !diff.endsWith('\n') || diff.includes('\0')) return null;
  const text = diff.split('\n');
  text.pop();
  let additions = 0, deletions = 0;
  let file = null, hunk = null;
  const startFile = (git) => ({ git, headers: [], paths: 0, hunks: 0, oldEnd: 0, newEnd: 0, oldEof: false, newEof: false });
  const completeFile = () => !file || file.hunks > 0
    || (file.git && file.paths === 0 && metadataOnly(file.headers));
  const completeHunk = () => !hunk || (!hunk.old && !hunk.new && hunk.changed);

  for (const raw of text) {
    const line = raw.replace(/\r$/, '');
    if (hunk && line === '\\ No newline at end of file') {
      if (!hunk.last) return null;
      if (hunk.last !== '+') file.oldEof = true;
      if (hunk.last !== '-') file.newEof = true;
      hunk.last = null;
      continue;
    }
    if (hunk && (hunk.old || hunk.new)) {
      const marker = raw[0];
      if (marker !== '-' && marker !== '+' && marker !== ' ') return null;
      if (marker !== '+') {
        if (!hunk.old || file.oldEof) return null;
        hunk.old--;
      }
      if (marker !== '-') {
        if (!hunk.new || file.newEof) return null;
        hunk.new--;
      }
      if (marker === '+') additions++;
      if (marker === '-') deletions++;
      if (marker !== ' ') hunk.changed = true;
      hunk.last = marker;
      continue;
    }
    if (!completeHunk()) return null;
    hunk = null;
    if (gitHeader.test(line)) {
      if (!completeFile()) return null;
      file = startFile(true);
    } else if (line.startsWith('--- ') && line.length > 4) {
      if (!file || (!file.git && file.hunks)) file = startFile(false);
      if (file.paths) return null;
      file.paths = 1;
    } else if (line.startsWith('+++ ') && line.length > 4 && file?.paths === 1) {
      file.paths = 2;
    } else if (file?.git && !file.paths && gitMetadata.test(line)) {
      file.headers.push(line);
    } else {
      const match = hunkHeader.exec(line);
      if (!match || file?.paths !== 2) return null;
      const [oldStart, oldCount, newStart, newCount] = match.slice(1).map((value) => Number(value ?? 1));
      const oldIndex = oldStart - Number(oldCount > 0), newIndex = newStart - Number(newCount > 0);
      const oldEnd = oldIndex + oldCount, newEnd = newIndex + newCount;
      if (![oldStart, oldCount, newStart, newCount, oldEnd, newEnd].every(Number.isSafeInteger)
        || (!oldCount && !newCount) || oldIndex < file.oldEnd || newIndex < file.newEnd
        || oldIndex - file.oldEnd !== newIndex - file.newEnd
        || (file.oldEof && oldCount) || (file.newEof && newCount)) return null;
      file.oldEnd = oldEnd;
      file.newEnd = newEnd;
      file.hunks++;
      hunk = { old: oldCount, new: newCount, last: null, changed: false };
    }
  }
  if (!file || !completeFile() || !completeHunk() || additions !== pr.additions || deletions !== pr.deletions) return null;
  return charChange(diff);
}

function unavailableDiff(error) {
  return error instanceof github.ApiError && ([404, 406, 410, 451].includes(error.status)
    || (error.status === 200 && error.message === 'Invalid GitHub diff response (HTTP 200)'));
}

/** Revalidates resolved public repos and returns stats; opt-in raw cohort caching is local-only. */
export async function buildWrap({ name, repos, year, client, provider = github, cacheDir = null, refresh = false, log = () => {} }) {
  try {
    const sources = distinctPublicRepos(repos);
    const recheck = async () => {
      for (const repo of sources) await recheckRepo(client, provider, repo);
    };
    await recheck();
    const cache = cacheDir === null ? null : localCache(cacheDir, sources, year, provider);
    const cached = refresh ? null : cache?.read();
    const cohorts = {};
    const raw = {};
    const byName = new Map();
    for (const repo of sources) {
      const key = repoKey(repo);
      if (!cached) log(`  ${repo.fullName}: fetching ${year} cohort`);
      const prs = (cached?.[key] ?? await providerCall('Cohort acquisition', () => provider.fetchCohort(client, repo, year))).map(rawPr);
      cohorts[key] = prs;
      raw[repo.fullName] = { prs };
      byName.set(repo.fullName, { repo, prs: new Map(prs.map((pr) => [pr.number, pr])) });
      log(`  ${repo.fullName}: ${prs.length} PRs${cached ? ' (cached)' : ''}`);
    }
    const humans = Object.values(cohorts).flat().filter((pr) => !isBot(pr.author));
    if (humans.length < MIN_HUMAN_PRS) {
      throw new NotEnoughActivityError(`Only ${humans.length} PRs by people (need ${MIN_HUMAN_PRS}).`);
    }
    if (cache && !cached) {
      await recheck();
      cache.write(cohorts);
    }
    const logins = [...new Set(humans.map((pr) => pr.author.login))];
    const veterans = await providerCall('Veteran lookup', () => provider.fetchVeterans(client, sources, year, logins));
    const stats = await computeAll(raw, {
      name, year, provider: provider.name, veterans,
      diffChars: async (fullName, number) => {
        const { repo, prs } = byName.get(fullName);
        const pr = prs.get(number);
        if (pr.additions === 0 && pr.deletions === 0) return null;
        await recheckRepo(client, provider, repo);
        const diff = await providerCall('Diff acquisition', async () => {
          try {
            return await provider.fetchDiff(client, fullName, number, { expectedRepo: repo });
          } catch (error) {
            if (unavailableDiff(error)) return null;
            throw error;
          }
        });
        await recheckRepo(client, provider, repo);
        const chars = measureDiff(diff, pr);
        log(`  ${fullName}#${number}: ${chars === null ? 'diff could not be measured exactly' : `${chars} changed characters`}`);
        return chars;
      },
    });
    await recheck();
    stats.meta.sources = sources.map(({ fullName, repositoryId, defaultBranch }) => ({ fullName, repositoryId, defaultBranch }));
    return stats;
  } catch (error) {
    if (error instanceof BuildWrapError || error instanceof PublicRepoError || error instanceof NotEnoughActivityError
      || error instanceof github.TooBigError || error instanceof github.DeferError) throw error;
    throw new BuildWrapError('Could not build wrap stats or access the local cache. Try rebuilding with --refresh if using a cache.');
  }
}

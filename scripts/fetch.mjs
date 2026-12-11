// Downloads raw PR data for a year into data/raw/<year>/<repo>.json using the gh CLI.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const REPOS = ['communitiesuk/prsdb-webapp', 'communitiesuk/prsdb-infra'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function gh(args, { raw = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = execFileSync('gh', args, { maxBuffer: 512 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return raw ? out : JSON.parse(out);
    } catch (e) {
      if (attempt >= 5) throw e;
      console.warn(`  gh failed (attempt ${attempt}): ${String(e.stderr || e.message).split('\n')[0]}; retrying`);
      await sleep(2000 * attempt);
    }
  }
}

async function graphql(query, vars) {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [k, v] of Object.entries(vars)) if (v !== null && v !== undefined) args.push(typeof v === 'number' ? '-F' : '-f', `${k}=${v}`);
  const res = await gh(args);
  if (res.errors) throw new Error(JSON.stringify(res.errors));
  return res.data;
}

const PR_FIELDS = `
  number title url createdAt mergedAt additions deletions changedFiles
  author { login avatarUrl __typename }
  files(first: 100) { pageInfo { hasNextPage endCursor } nodes { path additions deletions } }
  reviews(first: 100) { pageInfo { hasNextPage endCursor } nodes { author { login __typename } state submittedAt comments { totalCount } } }
`;

const LIST_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 25, after: $cursor, baseRefName: "main", states: MERGED, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PR_FIELDS} }
    }
  }
}`;

const MORE_FILES_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    files(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { path additions deletions } }
  } }
}`;

const MORE_REVIEWS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviews(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { author { login __typename } state submittedAt comments { totalCount } } }
  } }
}`;

async function completeConnection(owner, name, pr, key, query) {
  let page = pr[key];
  const nodes = [...page.nodes];
  while (page.pageInfo.hasNextPage) {
    const data = await graphql(query, { owner, name, number: pr.number, cursor: page.pageInfo.endCursor });
    page = data.repository.pullRequest[key];
    nodes.push(...page.nodes);
  }
  return nodes;
}

async function fetchRepo(repo, year) {
  const [owner, name] = repo.split('/');
  const start = `${year}-01-01T00:00:00Z`;
  const end = `${year + 1}-01-01T00:00:00Z`;
  const prs = [];
  let cursor = null;
  let done = false;
  while (!done) {
    const data = await graphql(LIST_QUERY, { owner, name, cursor });
    const conn = data.repository.pullRequests;
    for (const pr of conn.nodes) {
      if (pr.createdAt < start) { done = true; break; }
      if (pr.createdAt >= end) continue;
      prs.push(pr);
    }
    process.stdout.write(`\r  ${repo}: ${prs.length} PRs`);
    if (!conn.pageInfo.hasNextPage) done = true;
    cursor = conn.pageInfo.endCursor;
  }
  process.stdout.write('\n');
  for (const pr of prs) {
    pr.files = await completeConnection(owner, name, pr, 'files', MORE_FILES_QUERY);
    pr.reviews = await completeConnection(owner, name, pr, 'reviews', MORE_REVIEWS_QUERY);
  }
  return prs;
}

// Logins whose earliest merged PR into main in this repo predates the year.
async function fetchVeterans(repo, year, logins) {
  const veterans = [];
  for (const login of logins) {
    const res = await gh(['api', '-X', 'GET', 'search/issues', '-f', `q=repo:${repo} is:pr base:main author:${login} created:<${year}-01-01`, '-f', 'per_page=1']);
    if (res.total_count > 0) veterans.push(login);
    await sleep(2100); // search API allows 30 requests/minute
  }
  return veterans;
}

export async function fetchYear(year, { force = false } = {}) {
  const dir = join('data', 'raw', String(year));
  mkdirSync(dir, { recursive: true });
  const result = {};
  for (const repo of REPOS) {
    const file = join(dir, `${repo.replace('/', '__')}.json`);
    if (!force && existsSync(file)) {
      console.log(`  ${repo}: using cached ${file}`);
      result[repo] = JSON.parse(readFileSync(file, 'utf8'));
      continue;
    }
    const prs = await fetchRepo(repo, year);
    const logins = [...new Set(prs.filter((p) => p.author && p.author.__typename !== 'Bot').map((p) => p.author.login))];
    const veterans = await fetchVeterans(repo, year, logins);
    result[repo] = { repo, year, fetchedAt: new Date().toISOString(), prs, veterans };
    writeFileSync(file, JSON.stringify(result[repo]));
  }
  return result;
}

export async function fetchDiffChars(repo, number) {
  const diff = await gh(['api', `repos/${repo}/pulls/${number}`, '-H', 'Accept: application/vnd.github.diff'], { raw: true });
  let added = 0;
  let deleted = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += line.length - 1;
    else if (line.startsWith('-')) deleted += line.length - 1;
  }
  return added + deleted;
}

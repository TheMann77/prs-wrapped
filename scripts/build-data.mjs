// Usage: npm run data -- --name PRS --repos communitiesuk/prsdb-webapp,communitiesuk/prsdb-infra --year 2026 [--refresh]
// Writes stats to data/wraps/<id>.json. Only the normalized cohort is cached under gitignored data/raw/<id>/.
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { validateRequest } from '../assets/shared/validate.js';
import { buildWrap, BuildWrapError, NotEnoughActivityError, PublicRepoError, resolvePublicRepos } from './build-wrap.mjs';
import * as github from './providers/github.mjs';
import { wrapId } from './requests.mjs';

async function main() {
  let args;
  try {
    ({ values: args } = parseArgs({
      options: { name: { type: 'string' }, repos: { type: 'string' }, year: { type: 'string' }, refresh: { type: 'boolean' } },
    }));
  } catch {
    throw new BuildWrapError('Usage: npm run data -- --name NAME --repos OWNER/REPO[,OWNER/REPO] [--year YEAR] [--refresh]');
  }
  const validation = validateRequest({
    name: args.name, repos: (args.repos ?? '').split(','), year: args.year ?? new Date().getUTCFullYear(),
  });
  if (!validation.ok) throw new BuildWrapError(validation.errors.join('\n'));

  let client;
  try {
    client = github.createClient({ limits: { graphql: Infinity, diffs: Infinity, ms: Infinity } });
  } catch {
    throw new BuildWrapError('GitHub authentication required: set GITHUB_TOKEN or run gh auth login.');
  }
  const { name, year } = validation.value;
  const repos = await resolvePublicRepos(client, validation.value.repos);
  const id = wrapId(name, repos.map((repo) => repo.fullName), year);
  console.log(`Building ${name} Wrapped ${year} → ${id}`);
  const stats = await buildWrap({ name, year, repos, client, cacheDir: `data/raw/${id}`, refresh: args.refresh, log: console.log });
  const path = `data/wraps/${id}.json`;
  mkdirSync('data/wraps', { recursive: true });
  writeFileSync(path, `${JSON.stringify(stats, null, 2)}\n`);
  console.log(`Wrote ${path} (${stats.totals.prs} human PRs, ${stats.bots.prs} bot PRs)`);
}

try {
  await main();
} catch (error) {
  const message = error instanceof BuildWrapError || error instanceof PublicRepoError || error instanceof NotEnoughActivityError
    ? error.message
    : error instanceof github.DeferError ? 'GitHub rate limits or the job deadline deferred this build; retry later.'
    : error instanceof github.TooBigError ? 'This wrap exceeded a GitHub search, request or time budget.'
    : 'Could not build or write the wrap.';
  console.error(message);
  process.exitCode = 1;
}

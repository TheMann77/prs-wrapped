// Usage: node scripts/build-data.mjs [--year 2026] [--refresh]
// Fetches PR data (cached in data/raw/) and writes data/<year>.json + data/index.json.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fetchYear, fetchDiff } from './fetch.mjs';
import { computeAll, charChange } from './compute.mjs';

const args = process.argv.slice(2);
const yearArg = args.indexOf('--year');
const year = yearArg >= 0 ? Number(args[yearArg + 1]) : new Date().getFullYear();
if (!Number.isInteger(year)) throw new Error('--year must be a number, e.g. --year 2026');

console.log(`Building PRS Wrapped data for ${year}`);
const raw = await fetchYear(year, { force: args.includes('--refresh') });
const diffDir = `data/raw/${year}/diffs`;
mkdirSync(diffDir, { recursive: true });
const stats = await computeAll(raw, {
  year,
  diffChars: async (repo, number) => {
    const file = `${diffDir}/${repo.replace('/', '__')}__${number}.diff`;
    if (!existsSync(file)) {
      console.log(`  fetching diff for ${repo}#${number}`);
      writeFileSync(file, await fetchDiff(repo, number));
    }
    return charChange(readFileSync(file, 'utf8'));
  },
});

writeFileSync(`data/${year}.json`, JSON.stringify(stats, null, 2));
const index = existsSync('data/index.json') ? JSON.parse(readFileSync('data/index.json', 'utf8')) : { years: [] };
index.years = [...new Set([...index.years, year])].sort((a, b) => a - b);
writeFileSync('data/index.json', JSON.stringify(index, null, 2));
console.log(`Wrote data/${year}.json (${stats.totals.prs} human PRs, ${stats.bots.prs} bot PRs)`);

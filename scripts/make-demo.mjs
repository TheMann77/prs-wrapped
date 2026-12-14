import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { computeAll } from './compute.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 0, 1);
const CUTOFF = Date.UTC(2026, 11, 1);
const iso = (ms) => new Date(ms).toISOString();

const AUTHORS = [
  ['maya-codes', 22], ['devon-k', 18], ['priya-ships', 15], ['sam-the-dev', 12],
  ['leo-builds', 10], ['ana-reviews', 8], ['kit-ops', 8], ['jo-tests', 7],
];
const VERBS = ['Add', 'Update', 'Refactor', 'Fix', 'Remove', 'Tidy', 'Speed up'];
const NOUNS = [
  'login page', 'checkout flow', 'API client', 'search index', 'dashboard', 'billing service',
  'user settings', 'dark mode', 'error handling', 'deploy pipeline',
];
const PACKAGES = ['vite', 'vitest', 'eslint', 'prettier', 'typescript'];
const REPOS = [
  ['acme/web', 300, [
    'src/i18n/en.json', 'src/pages/Checkout.tsx', 'src/pages/Dashboard.tsx', 'src/pages/Settings.tsx',
    'src/components/SearchBox.tsx', 'src/components/ThemeToggle.tsx', 'src/api/client.ts',
    'src/hooks/useSession.ts', 'src/routes.tsx', 'src/styles/tokens.css', 'src/styles/layout.css',
    'test/checkout.test.tsx', 'test/login.test.tsx', 'src/pages/Login.tsx', 'package-lock.json',
  ]],
  ['acme/api', 200, [
    'src/api/client.ts', 'src/routes/accounts.ts', 'src/routes/checkout.ts', 'src/routes/search.ts',
    'src/services/billing.ts', 'src/services/sessions.ts', 'src/services/search.ts', 'src/middleware/errors.ts',
    'src/db/pool.ts', 'db/migrations/001_accounts.sql', 'test/api/client.test.ts', 'test/api/billing.test.ts',
    'test/api/accounts.test.ts', 'docs/openapi.yaml', 'package-lock.json',
  ]],
  ['acme/infra', 100, [
    'terraform/main.tf', 'terraform/variables.tf', 'terraform/outputs.tf', 'terraform/network.tf',
    'terraform/modules/app/main.tf', 'terraform/modules/database/main.tf', 'kubernetes/api.yaml',
    'kubernetes/web.yaml', 'kubernetes/ingress.yaml', '.github/workflows/deploy.yml', 'scripts/deploy.sh',
    'scripts/check-health.sh', 'monitoring/alerts.yaml', 'monitoring/dashboard.json', 'docs/runbook.md',
  ]],
];

function mulberry32(seed) {
  return () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function createDemoRaw() {
  const random = mulberry32(2026);
  const rand = (n) => Math.floor(random() * n);
  const pick = (items) => items[rand(items.length)];
  const weighted = (entries) => {
    let roll = rand(entries.reduce((sum, [, weight]) => sum + weight, 0));
    for (const [value, weight] of entries) {
      roll -= weight;
      if (roll < 0) return value;
    }
  };

  function createdTime() {
    let date;
    let weekday;
    do {
      date = START + rand((CUTOFF - START) / DAY) * DAY;
      weekday = new Date(date).getUTCDay();
    } while ((weekday === 0 || weekday === 6) && random() < 0.9);
    const hour = random() < 0.9 ? 8 + rand(11) : 19 + rand(5);
    return date + hour * HOUR + rand(60) * MINUTE;
  }

  function makePr(repo, paths, number, isBot = false) {
    const author = { login: isBot ? 'dependabot[bot]' : weighted(AUTHORS), isBot };
    const lexicalTitle = `${pick(VERBS)} ${pick(NOUNS)}`;
    let title = random() < 0.7 ? `DEMO-${100 + rand(60)}: ${lexicalTitle}` : lexicalTitle;
    if (isBot) {
      const minor = rand(12);
      title = `Bump ${pick(PACKAGES)} from 1.${minor} to 1.${minor + 1}`;
    }

    // Box–Muller produces a standard normal for the log-normal merge delay.
    const normal = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    const delay = Math.round(Math.max(10 * MINUTE, Math.min(30 * DAY, Math.exp(Math.log(6 * HOUR) + 1.4 * normal))));
    let created;
    do { created = createdTime(); } while (created + delay >= CUTOFF);

    let files;
    if (repo === 'acme/web' && number === 1) {
      // Keep the overall winner separate from the code-only winner.
      files = [{ path: paths[0], additions: 2400, deletions: 0 }];
    } else if (repo === 'acme/api' && number === 2) {
      files = [{ path: paths[0], additions: 1, deletions: 1 }];
    } else {
      const available = [...paths];
      files = Array.from({ length: 1 + rand(8) }, () => ({
        path: available.splice(rand(available.length), 1)[0], additions: 2 + rand(80), deletions: 1 + rand(40),
      }));
    }

    const reviewers = AUTHORS.map(([login]) => login).filter((login) => login !== author.login);
    const reviews = Array.from({ length: 1 + rand(2) }, () => ({
      author: { login: reviewers.splice(rand(reviewers.length), 1)[0], isBot: false },
      state: random() < 0.7 ? 'APPROVED' : 'COMMENTED',
      submittedAt: iso(created + rand(delay)),
      comments: { totalCount: rand(random() < 0.05 ? 25 : 4) },
    })).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
    return {
      repo, number, url: '#', title, author, files, reviews, createdAt: iso(created), mergedAt: iso(created + delay),
      additions: files.reduce((total, file) => total + file.additions, 0),
      deletions: files.reduce((total, file) => total + file.deletions, 0),
      changedFiles: files.length,
    };
  }

  return Object.fromEntries(REPOS.map(([repo, count, paths]) => [
    repo, {
      prs: Array.from({ length: count + (repo === 'acme/web' ? 20 : 0) },
        (_, i) => makePr(repo, paths, i + 1, i >= count)),
    },
  ]));
}

export async function createDemoStats() {
  const stats = await computeAll(createDemoRaw(), {
    year: 2026,
    name: 'Acme',
    veterans: AUTHORS.slice(0, 5).map(([login]) => login),
    diffChars: async (repo, number) => repo === 'acme/api' && number === 2 ? 1 : 10 + number % 7,
  });
  stats.generatedAt = stats.meta.generatedAt = iso(CUTOFF);
  stats.meta.demo = true;
  return stats;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(new URL('../data/wraps/demo.json', import.meta.url), JSON.stringify(await createDemoStats(), null, 2));
}

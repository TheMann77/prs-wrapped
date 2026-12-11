// Pure functions turning raw PR data into the stats rendered by the site.

const TZ = 'Europe/London';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const TICKET_RE = /PDJB[-_ ]?(\d+)/gi;

export const STOP_WORDS = new Set(`a an and are as at be but by for from has have in into is it its of on or so that the this to was were will with
  when where which who why how not no yes up down out over under can could should would than then there these those we you your our i me my
  pdjb prsd via vs per also only just all any some new add adds added adding update updates updated updating fix fixes fixed fixing remove removes removed removing
  use uses using make makes made change changes changed feat chore wip bump merge revert part`.split(/\s+/).filter(Boolean));

export const isBot = (author) => !author || author.__typename === 'Bot' || /\[bot\]$|^dependabot|^renovate/i.test(author.login);

export function localParts(iso) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', hour: 'numeric', hourCycle: 'h23', month: 'numeric' })
      .formatToParts(new Date(iso)).map((p) => [p.type, p.value]),
  );
  return { weekday: WEEKDAYS.indexOf(parts.weekday), hour: Number(parts.hour), month: Number(parts.month) - 1 };
}

const repoShort = (repo) => repo.split('/')[1];

/** YYYY-MM-DD in the local timezone. */
export const localDate = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

export function flatten(rawByRepo) {
  const prs = [];
  for (const [repo, raw] of Object.entries(rawByRepo)) {
    for (const pr of raw.prs) prs.push({ ...pr, repo });
  }
  return prs;
}

export function summarise(pr, extra = {}) {
  return {
    repo: repoShort(pr.repo),
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: pr.author?.login ?? 'ghost',
    avatar: pr.author?.avatarUrl ?? null,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    createdAt: pr.createdAt,
    mergedAt: pr.mergedAt,
    durationMs: duration(pr),
    ...extra,
  };
}

export const duration = (pr) => new Date(pr.mergedAt) - new Date(pr.createdAt);
export const lines = (pr) => pr.additions + pr.deletions;

function countBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    for (const key of [keyFn(item)].flat()) {
      if (key == null) continue;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
  }
  return map;
}

export function rank(map, n = 5, valueKey = 'count', keyName = 'key') {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, n)
    .map(([k, v]) => ({ [keyName]: k, [valueKey]: v }));
}

/** Candidates tied on the extreme line count; `pick` chooses 'max' or 'min'. Zero-line PRs are never "smallest". */
export function extremeCandidates(prs, pick) {
  const pool = pick === 'min' ? prs.filter((p) => lines(p) > 0) : prs;
  if (!pool.length) return [];
  const target = pick === 'max' ? Math.max(...pool.map(lines)) : Math.min(...pool.map(lines));
  return pool.filter((p) => lines(p) === target);
}

/** Characters that actually differ in a unified diff: paired -/+ lines are compared after stripping their common prefix and suffix. */
export function charChange(diff) {
  let total = 0;
  let del = [];
  let add = [];
  const flush = () => {
    for (let i = 0; i < Math.max(del.length, add.length); i++) {
      const a = del[i];
      const b = add[i];
      if (a == null || b == null) {
        total += Math.max(1, (a ?? b).length);
        continue;
      }
      let p = 0;
      while (p < a.length && p < b.length && a[p] === b[p]) p++;
      let s = 0;
      while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
      // Identical pairs (e.g. a newline-at-EOF change) still count as one character.
      total += Math.max(1, a.length - p - s + (b.length - p - s));
    }
    del = [];
    add = [];
  };
  for (const line of diff.split('\n')) {
    if (line.startsWith('\\')) continue;
    if (line.startsWith('+++') || line.startsWith('---')) flush();
    else if (line.startsWith('-')) del.push(line.slice(1));
    else if (line.startsWith('+')) add.push(line.slice(1));
    else flush();
  }
  flush();
  return total;
}

/**
 * The PR(s) with the fewest characters changed. Each changed line costs at least one character (a -/+ pair at least one
 * between them), so a PR of L lines changes at least ceil(L/2) characters: we only fetch diffs that could still win.
 */
export async function smallestByChars(prs, diffChars) {
  const pool = prs.filter((p) => lines(p) > 0).sort((a, b) => lines(a) - lines(b) || a.createdAt.localeCompare(b.createdAt));
  let best = Infinity;
  const scored = [];
  for (const pr of pool) {
    if (Math.ceil(lines(pr) / 2) > best) break;
    const chars = await diffChars(pr.repo, pr.number);
    scored.push({ pr, chars });
    best = Math.min(best, chars);
  }
  const winners = scored.filter((x) => x.chars === best);
  return winners.length ? { pr: winners[0].pr, chars: best, joint: winners.slice(1).map((x) => x.pr) } : { pr: null };
}

export function reviewStats(prs) {
  const reviewers = new Map(); // login -> Set(pr keys)
  const commenters = new Map();
  const buddies = new Map();
  const perPr = [];
  let total = 0;
  let botComments = 0;
  const authored = new Map();
  const flawless = new Map();
  for (const pr of prs) {
    const key = `${pr.repo}#${pr.number}`;
    let prComments = 0;
    let humanReviewed = false;
    for (const r of pr.reviews) {
      const login = r.author?.login;
      if (!login || login === pr.author?.login) continue;
      if (isBot(r.author)) { botComments += r.comments.totalCount; continue; }
      if (r.state === 'PENDING') continue;
      humanReviewed = true;
      if (!reviewers.has(login)) reviewers.set(login, new Set());
      reviewers.get(login).add(key);
      const pair = `${login}→${pr.author.login}`;
      if (!buddies.has(pair)) buddies.set(pair, new Set());
      buddies.get(pair).add(key);
      commenters.set(login, (commenters.get(login) ?? 0) + r.comments.totalCount);
      prComments += r.comments.totalCount;
    }
    total += prComments;
    perPr.push({ pr, comments: prComments });
    const author = pr.author?.login;
    if (author) {
      authored.set(author, (authored.get(author) ?? 0) + 1);
      if (humanReviewed && prComments === 0) flawless.set(author, (flawless.get(author) ?? 0) + 1);
    }
  }
  const sizes = (m) => new Map([...m].map(([k, v]) => [k, v.size]));
  perPr.sort((a, b) => b.comments - a.comments || a.pr.number - b.pr.number);
  const reviewed = perPr.filter((p) => p.comments > 0).length;
  return {
    total,
    botComments,
    prsWithComments: reviewed,
    avgPerPr: prs.length ? total / prs.length : 0,
    topReviewers: rank(sizes(reviewers), 5, 'count', 'login'),
    topCommenters: rank(commenters, 5, 'count', 'login'),
    buddies: rank(sizes(buddies), 3, 'count', 'pair').map(({ pair, count }) => {
      const [reviewer, author] = pair.split('→');
      return { reviewer, author, count };
    }),
    mostDiscussed: perPr.slice(0, 3).map(({ pr, comments }) => summarise(pr, { comments })),
    // Reviewed by at least one human, with zero human review comments.
    flawless: rank(flawless, 5, 'count', 'login').map((x) => ({ ...x, of: authored.get(x.login) })),
    flawlessTotal: [...flawless.values()].reduce((a, b) => a + b, 0),
  };
}

export function ticketStats(prs) {
  const tickets = new Map();
  for (const pr of prs) {
    const ids = new Set([...pr.title.matchAll(TICKET_RE)].map((m) => `PDJB-${m[1]}`));
    for (const id of ids) {
      if (!tickets.has(id)) tickets.set(id, []);
      tickets.get(id).push(pr);
    }
  }
  const sorted = [...tickets.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  return {
    distinct: tickets.size,
    prsWithTicket: prs.filter((p) => new RegExp(TICKET_RE.source, 'i').test(p.title)).length,
    top: sorted.slice(0, 5).map(([ticket, list]) => ({
      ticket,
      count: list.length,
      prs: list.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((p) => ({ repo: repoShort(p.repo), number: p.number, title: p.title, url: p.url, author: p.author?.login })),
    })),
  };
}

export function titleWords(prs, n = 40) {
  const tokenised = prs.map((pr) => pr.title
    .replace(/(PDJB|PRSD)[-_ ]?(\d+|none)/gi, ' ')
    .toLowerCase()
    .replace(/[`'"’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)));
  const vocab = new Set(tokenised.flat());
  const singular = (w) => (/[^s]s$/.test(w) && vocab.has(w.slice(0, -1)) ? w.slice(0, -1) : w);
  const counts = countBy(tokenised, (words) => [...new Set(words.map(singular))]);
  return rank(counts, n, 'count', 'word');
}

export const GENERATED_FILE_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|gradle\.lockfile|\.terraform\.lock\.hcl)$|\.snap$|(^|\/)dist\//;
export const CODE_FILE_RE = /\.(kts?|java|groovy|[cm]?[jt]sx?|py|tf|sh|ps1|sql|html|s?css)$/i;

export function fileStats(prs) {
  const edits = new Map();
  const churn = new Map();
  for (const pr of prs) {
    for (const f of pr.files) {
      const key = `${repoShort(pr.repo)}:${f.path}`;
      edits.set(key, (edits.get(key) ?? 0) + 1);
      const c = churn.get(key) ?? { additions: 0, deletions: 0 };
      c.additions += f.additions;
      c.deletions += f.deletions;
      churn.set(key, c);
    }
  }
  const split = (key) => {
    const i = key.indexOf(':');
    return { repo: key.slice(0, i), path: key.slice(i + 1) };
  };
  const notGenerated = ([k]) => !GENERATED_FILE_RE.test(split(k).path);
  const byEdits = [...edits].filter(notGenerated).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const byLines = [...churn].filter(notGenerated)
    .map(([k, v]) => [k, { ...v, lines: v.additions + v.deletions, edits: edits.get(k) }])
    .sort((a, b) => b[1].lines - a[1].lines || a[0].localeCompare(b[0]));
  return {
    distinctFiles: edits.size,
    topByEdits: byEdits.slice(0, 5).map(([k, count]) => ({ ...split(k), count })),
    topByLines: byLines.slice(0, 5).map(([k, v]) => ({ ...split(k), ...v })),
    topCodeByLines: byLines.filter(([k]) => CODE_FILE_RE.test(split(k).path)).slice(0, 5).map(([k, v]) => ({ ...split(k), ...v })),
  };
}

/** PRs ranked by lines changed in source-code files only (see CODE_FILE_RE). */
export function biggestCodePrs(prs, n = 4) {
  return prs
    .map((pr) => {
      const code = pr.files.filter((f) => CODE_FILE_RE.test(f.path) && !GENERATED_FILE_RE.test(f.path));
      const codeAdditions = code.reduce((s, f) => s + f.additions, 0);
      const codeDeletions = code.reduce((s, f) => s + f.deletions, 0);
      return { pr, codeAdditions, codeDeletions, codeLines: codeAdditions + codeDeletions, codeFiles: code.length };
    })
    .filter((x) => x.codeLines > 0)
    .sort((a, b) => b.codeLines - a.codeLines || lines(b.pr) - lines(a.pr) || a.pr.createdAt.localeCompare(b.pr.createdAt))
    .slice(0, n)
    .map(({ pr, ...code }) => summarise(pr, code));
}

/**
 * The day the team raised the most PRs (ties go to the earliest), and the most PRs one person raised in a day,
 * with everyone who hit that record (most record days first).
 */
export function busiestDays(prs) {
  if (!prs.length) return { team: null, person: null };
  const days = new Map();
  const personDays = new Map(); // "date|login" -> count
  for (const pr of [...prs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const date = localDate(pr.createdAt);
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(pr);
    const key = `${date}|${pr.author.login}`;
    personDays.set(key, (personDays.get(key) ?? 0) + 1);
  }
  const [teamDate, teamPrs] = [...days].reduce((a, b) => (b[1].length > a[1].length || (b[1].length === a[1].length && b[0] < a[0]) ? b : a));
  const record = Math.max(...personDays.values());
  const holders = new Map();
  for (const [key, n] of [...personDays].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (n !== record) continue;
    const [date, login] = key.split('|');
    if (!holders.has(login)) holders.set(login, []);
    holders.get(login).push(date);
  }
  return {
    team: { date: teamDate, count: teamPrs.length, authors: rank(countBy(teamPrs, (p) => p.author.login), 5, 'count', 'login') },
    person: {
      count: record,
      holders: [...holders]
        .sort((a, b) => b[1].length - a[1].length || a[1][0].localeCompare(b[1][0]))
        .map(([login, d]) => ({ login, days: d })),
    },
  };
}

export function rhythm(prs) {
  const monthly = Array(12).fill(0);
  const weekday = Array(7).fill(0);
  const hours = Array(24).fill(0);
  let fridayMerges = 0;
  let afterHours = 0;
  let weekend = 0;
  const nightOwls = new Map();
  for (const pr of prs) {
    const c = localParts(pr.createdAt);
    monthly[c.month]++;
    weekday[c.weekday]++;
    hours[c.hour]++;
    const m = localParts(pr.mergedAt);
    if (m.weekday === 4 && m.hour >= 15) fridayMerges++;
    if (c.weekday >= 5) weekend++;
    if (c.hour >= 19 || c.hour < 6) {
      afterHours++;
      if (!isBot(pr.author)) nightOwls.set(pr.author.login, (nightOwls.get(pr.author.login) ?? 0) + 1);
    }
  }
  const busiestMonth = monthly.indexOf(Math.max(...monthly));
  const busiestDay = weekday.indexOf(Math.max(...weekday));
  const busiestHour = hours.indexOf(Math.max(...hours));
  return {
    monthly: monthly.map((count, i) => ({ month: MONTHS[i], count })),
    weekday: weekday.map((count, i) => ({ day: WEEKDAYS[i], count })),
    hours,
    busiestMonth: MONTHS[busiestMonth],
    busiestDay: WEEKDAYS[busiestDay],
    busiestHour,
    fridayAfternoonMerges: fridayMerges,
    afterHours,
    weekend,
    nightOwl: rank(nightOwls, 1, 'count', 'login')[0] ?? null,
  };
}

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function newcomers(rawByRepo, humanPrs) {
  const firstPr = new Map();
  for (const pr of [...humanPrs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (!firstPr.has(pr.author.login)) firstPr.set(pr.author.login, pr);
  }
  const veteranAnywhere = new Set(Object.values(rawByRepo).flatMap((r) => r.veterans ?? []));
  return [...firstPr.entries()]
    .filter(([login]) => !veteranAnywhere.has(login))
    .map(([login, pr]) => ({ login, avatar: pr.author.avatarUrl, firstPr: summarise(pr) }));
}

/**
 * Compute every stat. `diffChars(repo, number)` returns characters changed; used only to break ties.
 */
export async function computeAll(rawByRepo, { year, diffChars }) {
  const all = flatten(rawByRepo);
  const human = all.filter((p) => !isBot(p.author));
  const bots = all.filter((p) => isBot(p.author));

  async function breakTie(candidates, pick) {
    if (candidates.length <= 1) return { pr: candidates[0], tieBroken: false, tiedWith: 0 };
    const withChars = [];
    for (const pr of candidates) withChars.push({ pr, chars: await diffChars(pr.repo, pr.number) });
    withChars.sort((a, b) => (pick === 'max' ? b.chars - a.chars : a.chars - b.chars) || a.pr.createdAt.localeCompare(b.pr.createdAt));
    return { pr: withChars[0].pr, chars: withChars[0].chars, tieBroken: true, tiedWith: candidates.length - 1 };
  }

  const biggest = await breakTie(extremeCandidates(human, 'max'), 'max');
  const smallest = await smallestByChars(human, diffChars);
  const byDuration = [...human].sort((a, b) => duration(a) - duration(b));

  const repos = {};
  for (const repo of Object.keys(rawByRepo)) {
    const list = human.filter((p) => p.repo === repo);
    repos[repoShort(repo)] = {
      prs: list.length,
      additions: list.reduce((s, p) => s + p.additions, 0),
      deletions: list.reduce((s, p) => s + p.deletions, 0),
      authors: new Set(list.map((p) => p.author.login)).size,
      medianMergeMs: median(list.map(duration)),
    };
  }

  const reviews = reviewStats(human);

  return {
    year,
    generatedAt: new Date().toISOString(),
    repos: Object.keys(rawByRepo),
    totals: {
      prs: human.length,
      allPrs: all.length,
      additions: human.reduce((s, p) => s + p.additions, 0),
      deletions: human.reduce((s, p) => s + p.deletions, 0),
      authors: new Set(human.map((p) => p.author.login)).size,
      medianMergeMs: median(human.map(duration)),
    },
    byRepo: repos,
    rhythm: rhythm(human),
    busiestDays: busiestDays(human),
    biggest: biggest.pr && summarise(biggest.pr, { chars: biggest.chars, tiedWith: biggest.tiedWith }),
    smallest: smallest.pr && summarise(smallest.pr, { chars: smallest.chars, jointWith: smallest.joint.map((p) => summarise(p)) }),
    biggestCode: biggestCodePrs(human),
    longest: byDuration.length ? summarise(byDuration.at(-1)) : null,
    shortest: byDuration.length ? summarise(byDuration[0]) : null,
    topAuthors: rank(countBy(human, (p) => p.author.login), 5, 'count', 'login'),
    reviews,
    tickets: ticketStats(human),
    titleWords: titleWords(human),
    files: fileStats(human),
    newcomers: newcomers(rawByRepo, human),
    bots: {
      prs: bots.length,
      top: rank(countBy(bots, (p) => p.author?.login ?? 'ghost'), 3, 'count', 'login'),
      reviewComments: reviews.botComments,
    },
  };
}

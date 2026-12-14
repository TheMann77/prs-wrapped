import { shortRepoLabels } from './shared/labels.js';

const LEGACY_2026 = 'prs-2026-04fe4d90';
const ID_RE = /^[a-z0-9-]{1,80}$/;
const THEMES = {
  lime: ['#c6ff3d', '#0b1f17', '#16a34a'],
  pink: ['#ff5fb0', '#2a0730', '#ff9a3d'],
  blue: ['#6d8dff', '#0a1240', '#22d3ee'],
  orange: ['#ff8a3d', '#2b0d02', '#ffcc33'],
  purple: ['#c084fc', '#16062e', '#f472b6'],
  teal: ['#3ef0d0', '#02262a', '#a3e635'],
  red: ['#ff5a5a', '#2a0508', '#ff9f1c'],
  yellow: ['#ffe14d', '#241a00', '#ff7ab6'],
};
const DEFAULT_DURATION = 9000;
const still = () => document.documentElement.classList.contains('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const HOLD_MS = 220;

// ---------- helpers ----------
export function resolveRoute(search) {
  const q = new URLSearchParams(search);
  if (q.has('w')) {
    const id = q.get('w');
    return ID_RE.test(id) ? { kind: 'wrap', id } : { kind: 'invalid' };
  }
  if (!q.has('year')) return { kind: 'create' };
  if (q.get('year') !== '2026') return { kind: 'redirect', href: './' };
  q.delete('year');
  const redirect = new URLSearchParams({ w: LEGACY_2026 });
  for (const [k, v] of q) redirect.append(k, v);
  return { kind: 'redirect', href: `?${redirect}`.replace(/=(?=&|$)/g, '') };
}

export const shareUrl = ({ origin, pathname }, id) => `${origin}${pathname}?w=${encodeURIComponent(id)}`;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const finite = (n, fallback = 0) => Number.isFinite(n) ? n : fallback;
const fmt = (n, dp = 0) => Number.isFinite(n) ? n.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp }) : '—';
const d = (s, extra = '') => `style="--d:${finite(s)}s;${extra}"`;
const count = (n, delay = 0, dp = 0) => Number.isFinite(n)
  ? `<span data-count="${finite(n)}" data-delay="${finite(delay)}" data-dp="${finite(dp)}">0</span>` : '—';
const prNumber = (n) => Number.isSafeInteger(n) && n > 0 ? n : '—';
const plural = (n, word, many = `${word}s`) => `${fmt(n)} ${n === 1 ? word : many}`;
const pick = (arr, i) => arr[i % arr.length];

function demoAvatar(login) {
  let hue = 0;
  for (const c of login) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  const initials = login.split(/[^a-z0-9]+/i).filter(Boolean).slice(0, 2).map((s) => s[0].toUpperCase()).join('');
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="hsl(${hue},70%,55%)"/><text x="50" y="50" dy=".35em" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="40" fill="#fff">${initials}</text></svg>`)}`;
}

const githubProfileUrl = (login) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\[bot\])?$/i.test(login)
  ? `https://github.com/${encodeURIComponent(login)}` : null;
const GITHUB_LINKS = {
  avatarUrl(login) {
    const profile = githubProfileUrl(login);
    return profile ? `${profile}.png?size=240` : null;
  },
  prHref({ url, repo, number }) {
    // Require a canonical PR URL that describes the same PR, not a generic GitHub URL.
    const match = typeof url === 'string' && /^https:\/\/github\.com\/([a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+)\/pull\/([1-9]\d*)$/.exec(url);
    if (!match || /\/\.{1,2}$/.test(match[1]) || typeof repo !== 'string'
      || match[1].toLowerCase() !== repo.toLowerCase() || match[2] !== String(prNumber(number))) return null;
    return `https://github.com/${match[1]}/pull/${match[2]}`;
  },
};

function duration(ms) {
  if (!Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return plural(s, 'second');
  const m = Math.round(s / 60);
  if (m < 60) return plural(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24) return `${plural(h, 'hour')}${m % 60 ? ` ${plural(m % 60, 'min')}` : ''}`;
  const days = Math.floor(h / 24);
  return `${plural(days, 'day')}${h % 24 ? ` ${plural(h % 24, 'hour')}` : ''}`;
}
const compact = (n) => Number.isFinite(n)
  ? new Intl.NumberFormat('en-GB', { notation: 'compact', maximumFractionDigits: 0 }).format(n) : '—';
function shortDuration(ms) {
  if (!Number.isFinite(ms)) return '—';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
const date = (iso) => typeof iso === 'string' && Number.isFinite(Date.parse(iso))
  ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' }) : '—';
const hourLabel = (h) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
const DAY_NAMES = { Mon: 'Mondays', Tue: 'Tuesdays', Wed: 'Wednesdays', Thu: 'Thursdays', Fri: 'Fridays', Sat: 'Saturdays', Sun: 'Sundays' };

function workingDays(year, untilIso) {
  const end = new Date(Math.min(new Date(untilIso), new Date(`${year}-12-31T23:59:59Z`)));
  let n = 0;
  for (let t = new Date(`${year}-01-01T12:00:00Z`); t <= end; t.setUTCDate(t.getUTCDate() + 1)) if (t.getUTCDay() % 6) n++;
  return Math.max(n, 1);
}

function stackComparison(lines) {
  const metres = (lines / 50) * 0.0001; // 50 lines a page, 0.1mm a sheet
  const things = [['a coffee mug', 0.1], ['a house cat', 0.3], ['a fire hydrant', 0.75], ['a kitchen counter', 0.9], ['a fridge', 1.8], ['a front door', 2.1], ['a double-decker bus', 4.4], ['a giraffe', 5.5]];
  const beaten = things.filter(([, h]) => metres >= h).at(-1);
  return { pages: Math.round(lines / 50), metres, beaten: beaten?.[0] };
}

const diffStat = (pr) => `<span class="plus">+${fmt(pr.additions)}</span> <span class="minus">−${fmt(pr.deletions)}</span>`;

function vbars(items, labelKey, delay = 0) {
  const max = Math.max(...items.map((i) => finite(i.count)), 1);
  const peak = items.findIndex((i) => i.count === max);
  return `<div class="vbars">${items.map((it, i) => `<div class="vbar ${i === peak ? 'peak' : ''}"><div class="col" ${d(delay + i * 0.06, `--p:${finite(it.count) / max}`)}></div><span>${esc(String(it[labelKey]).slice(0, 3))}</span></div>`).join('')}</div>`;
}

function hbars(items, { label, value, cls = '', delay = 0 }) {
  const max = Math.max(...items.map((it) => finite(value(it))), 1);
  return `<div class="hbars">${items.map((it, i) => `<div class="hbar rise" ${d(delay + i * 0.12)}><span>${label(it)}</span><b>${fmt(value(it))}</b><div class="track"><div class="fill ${typeof cls === 'function' ? cls(it, i) : cls}" ${d(delay + 0.2 + i * 0.12, `--p:${finite(value(it)) / max}`)}></div></div></div>`).join('')}</div>`;
}

function clock(hours) {
  const max = Math.max(...hours.map((c) => finite(c)), 1);
  const spokes = hours.map((c, h) => {
    const len = 5 + (Math.max(0, finite(c)) / max) * 52;
    const peak = c === max;
    return `<g transform="rotate(${h * 15} 100 100)"><rect class="spoke" x="96.5" y="${60 - len}" width="7" height="${len}" rx="3.5" fill="${peak ? 'var(--c1)' : 'rgba(255,255,255,.45)'}" style="--d:${0.3 + h * 0.04}s"/></g>`;
  }).join('');
  const labels = [[0, '12am'], [6, '6am'], [12, '12pm'], [18, '6pm']].map(([h, t]) => {
    const a = (h * 15 - 90) * (Math.PI / 180);
    return `<text x="${100 + Math.cos(a) * 24}" y="${103 + Math.sin(a) * 24}" text-anchor="middle">${t}</text>`;
  }).join('');
  return `<svg class="clock pop" viewBox="0 0 200 200" ${d(0.2)}><circle cx="100" cy="100" r="38" fill="rgba(0,0,0,.25)" stroke="rgba(255,255,255,.12)"/>${spokes}${labels}</svg>`;
}

function bubbles(n, chars = ['💬', '🗨️', '💭', '👀', '✍️']) {
  return `<div class="bubbles">${Array.from({ length: n }, (_, i) => `<span class="bubble" style="--x:${Math.random() * 100}%;--d:${(Math.random() * 7).toFixed(2)}s;--t:${(6 + Math.random() * 5).toFixed(2)}s;--s:${18 + Math.random() * 24}px;--r:${(Math.random() * 60 - 30).toFixed(0)}deg">${pick(chars, i)}</span>`).join('')}</div>`;
}

function splitPath(path) {
  path = String(path ?? '');
  const i = path.lastIndexOf('/');
  return { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

// ---------- slides ----------
const hasPrs = (D) => finite(D.totals?.prs) > 0;
const hasBusyDay = (D) => typeof D.busiestDays?.team?.date === 'string'
  && Number.isFinite(Date.parse(`${D.busiestDays.team.date}T12:00:00Z`));
const showSize = ({ biggest, smallest }) => biggest && !biggest.tieUnresolved && Number.isFinite(smallest?.chars);
const samePr = (a, b) => a.repo === b.repo && a.number === b.number;
const sameFile = (a, b) => a.repo === b.repo && a.path === b.path;

function showCodeWinner(D) {
  const top = D.biggestCode?.[0];
  if (!top) return false;
  if (!showSize(D)) return true;
  const { biggest } = D;
  return ![biggest, ...(biggest.jointWith ?? [])].some((pr) => samePr(pr, top));
}

const slidesFor = ({ avatar, board, prCard, prLink, repoLabel }) => [
  {
    id: 'intro', theme: 'lime', confetti: true, duration: 7000,
    render: (D) => {
      const owners = [...new Set(D.meta.repos.map((r) => r.split('/')[0]))].join(' · ');
      const labels = D.meta.repos.map((r) => `<strong>${esc(repoLabel(r))}</strong>`);
      const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} &amp; ${labels.at(-1)}` : labels[0];
      const disc = D.meta.name.length > 6 ? `${D.meta.name.slice(0, 5)}…` : D.meta.name;
      return `<div class="slide center">
        <div class="kicker rise">${esc(owners)}</div>
        <div class="pop" ${d(0.1)}><div class="disc spin"><div class="label" style="font-size:${disc.length > 4 ? 15 : 22}px">${esc(disc)}</div></div></div>
        <h1 class="h1 rise" ${d(0.35)}>Your <em>${esc(D.year)}</em><br>Wrapped</h1>
        <p class="p rise" ${d(0.55)}>A year of pull requests on ${list}.</p>
        <div class="rise" ${d(0.8)}><button class="btn" data-action="next" type="button">Press play ▶</button></div>
      </div>`;
    },
  },
  {
    id: 'prs', theme: 'pink', duration: 10000, when: hasPrs,
    render: (D) => {
      const perDay = D.totals.prs / workingDays(D.year, D.generatedAt);
      const months = D.rhythm?.monthly ?? [];
      const peak = months.find((m) => m.month === D.rhythm.busiestMonth);
      return `<div class="slide">
        <div class="kicker rise">The headline</div>
        <h2 class="h2 rise" ${d(0.1)}>This year the team merged</h2>
        <div class="big pop" ${d(0.3)}>${count(D.totals.prs, 300)}</div>
        <h2 class="h2 rise" ${d(0.5)}>pull requests</h2>
        <p class="p rise" ${d(0.8)}>That's <strong>${fmt(perDay, 1)}</strong> every working day, from <strong>${fmt(D.totals.authors)}</strong> different people.</p>
        <div class="spacer"></div>
        ${months.length ? `<div class="fade" ${d(1)}>${vbars(months, 'month', 1.1)}</div>` : ''}
        ${peak ? `<p class="p rise" ${d(1.6)}><strong>${esc(peak.month)}</strong> was the busiest month with ${plural(peak.count, 'PR')}.</p>` : ''}
      </div>`;
    },
  },
  {
    id: 'lines', theme: 'blue', duration: 10000, when: hasPrs,
    render: (D) => {
      const { additions, deletions } = D.totals;
      const stack = Number.isFinite(additions) ? stackComparison(additions) : null;
      return `<div class="slide">
        <div class="kicker rise">Lines of code</div>
        <h2 class="h2 rise" ${d(0.1)}>You wrote…</h2>
        <div class="mid pop plus" ${d(0.3)}>+${count(additions, 300)}</div>
        <h2 class="h2 rise" ${d(0.6)}>…and bravely deleted</h2>
        <div class="mid pop minus" ${d(0.8)}>−${count(deletions, 800)}</div>
        ${hbars([{ k: 'Added', v: additions }, { k: 'Deleted', v: deletions }], { label: (x) => x.k, value: (x) => x.v, cls: (x) => (x.k === 'Added' ? 'green' : 'red'), delay: 1.2 })}
        ${stack ? `<p class="p rise" ${d(1.8)}>Printed out, the new lines fill <strong>${fmt(stack.pages)} pages</strong> — a stack ${stack.metres >= 1 ? `${fmt(stack.metres, 1)}m` : `${fmt(stack.metres * 100)}cm`} tall${stack.beaten ? `, taller than ${stack.beaten}` : ''}. 📄</p>` : ''}
      </div>`;
    },
  },
  {
    id: 'size', theme: 'orange', duration: 11000, when: showSize,
    render: (D) => {
      const joint = D.biggest.jointWith;
      const largest = joint?.length ? `<div class="card slide-l" ${d(0.4)}>
        <div class="label">The Behemoths (joint winners)</div>
        <div class="board size-ties" role="group" aria-label="Joint biggest pull requests" tabindex="0">
          ${[D.biggest, ...joint].map((p) => prLink(p, `${avatar(p.author)}<span class="name pair wrap">${esc(p.title)}<br><span class="small mono">${esc(repoLabel(p.repo))}#${prNumber(p.number)}</span></span>`, ' class="row"')).join('')}
        </div>
      </div>` : prCard('The Behemoth', D.biggest, `${diffStat(D.biggest)} · ${plural(D.biggest.changedFiles, 'file')}`, 0.4, 'slide-l');
      return `<div class="slide">
        <div class="kicker rise">Size matters</div>
        <h2 class="h2 rise" ${d(0.1)}>The <em>biggest</em> and the <em>smallest</em></h2>
        <div class="pop" ${d(0.3, 'font-size:64px')}>🐘</div>
        ${largest}
        <div class="mid rise" ${d(0.7)}>${count(D.biggest.additions + D.biggest.deletions, 700)} <span class="small">lines changed</span></div>
        <div class="pop" ${d(1.3, 'font-size:40px')}>🐜</div>
        ${prCard(D.smallest.jointWith?.length ? 'The Tiny Tweaks (joint winners)' : 'The Tiny Tweak', D.smallest, `${plural(D.smallest.chars, 'character')} changed`, 1.4, 'slide-r')}
        ${D.smallest.jointWith?.length ? `<div class="board">${D.smallest.jointWith.map((p, i) => prLink(p, `${avatar(p.author)}<span class="name pair wrap">${esc(p.title)}</span>`, ` class="row slide-r" ${d(1.6 + i * 0.12)}`)).join('')}</div>` : ''}
      </div>`;
    },
  },
  {
    id: 'size-code', theme: 'pink', duration: 10000,
    when: showCodeWinner,
    render: (D) => {
      const [top, ...rest] = D.biggestCode;
      const code = { additions: top.codeAdditions, deletions: top.codeDeletions };
      const demolition = top.codeDeletions > top.codeAdditions * 2;
      return `<div class="slide">
        <div class="kicker rise">OK, but actual code?</div>
        <h2 class="h2 rise" ${d(0.1)}>${demolition ? 'The biggest code change was… <em>a clear-out</em>' : 'The <em>real</em> heavyweight'}</h2>
        <div class="pop" ${d(0.3, 'font-size:64px')}>${demolition ? '🧹' : '🏗️'}</div>
        ${prCard('Most code changed', top, `${diffStat(code)} · ${plural(top.codeFiles, 'code file')}`, 0.4, 'slide-l')}
        <div class="mid rise" ${d(0.7)}>${count(top.codeLines, 700)} <span class="small">lines of code</span></div>
        ${rest.length ? `<p class="small rise" ${d(1.1)}>Runners-up</p>${hbars(rest, { label: (p) => `${esc(repoLabel(p.repo))}#${prNumber(p.number)} ${esc(p.title)}`, value: (p) => p.codeLines, cls: 'alt', delay: 1.2 })}` : ''}
        <p class="small rise" ${d(1.9)}>Counting source files only: no word lists, docs, YAML or JSON.</p>
      </div>`;
    },
  },
  {
    id: 'time', theme: 'purple', duration: 11000, when: (D) => D.longest && D.shortest,
    render: (D) => `<div class="slide">
      <div class="kicker rise">Time to merge</div>
      <h2 class="h2 rise" ${d(0.1)}>The <em>marathon</em> 🐢</h2>
      ${prCard(`Open for ${duration(D.longest.durationMs)}`, D.longest, `${date(D.longest.createdAt)} → ${date(D.longest.mergedAt)}`, 0.3, 'slide-l')}
      <h2 class="h2 rise" ${d(0.9)}>…and the <em>sprint</em> ⚡</h2>
      ${prCard(`Merged in ${duration(D.shortest.durationMs)}`, D.shortest, diffStat(D.shortest), 1.1, 'slide-r')}
      <div class="spacer"></div>
      <div class="card center pop" ${d(1.6)}><div class="label">Median time to merge</div><div class="mid" style="margin-top:6px;font-size:clamp(34px,10vw,52px)">${duration(D.totals?.medianMergeMs)}</div></div>
    </div>`,
  },
  {
    id: 'rhythm', theme: 'teal', duration: 10000, when: (D) => hasPrs(D) && D.rhythm?.hours?.length && D.rhythm?.weekday?.length,
    render: (D) => {
      const { busiestDay, busiestHour, hours, weekday } = D.rhythm;
      const peak = Object.hasOwn(DAY_NAMES, busiestDay)
        && Number.isInteger(busiestHour) && busiestHour >= 0 && busiestHour < 24;
      return `<div class="slide">
        <div class="kicker rise">Your rhythm</div>
        <h2 class="h2 rise" ${d(0.1)}>${peak ? `Peak PR o'clock was <em>${DAY_NAMES[busiestDay]}</em> around <em>${hourLabel(busiestHour)}</em>` : 'When you opened PRs'}</h2>
        ${clock(hours)}
        <p class="small center fade" ${d(1)}>PRs opened by hour of day</p>
        <div class="spacer"></div>
        ${vbars(weekday, 'day', 1.2)}
        <p class="small center fade" ${d(1.4)}>…and by day of the week</p>
      </div>`;
    },
  },
  {
    id: 'busy-day', theme: 'orange', duration: 10000, when: (D) => hasPrs(D) && hasBusyDay(D),
    render: (D) => {
      const t = D.busiestDays.team;
      const day = new Date(`${t.date}T12:00:00Z`);
      const part = (o) => day.toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
      const perDay = D.totals.prs / workingDays(D.year, D.generatedAt);
      return `<div class="slide">
        <div class="kicker rise">All hands on deck</div>
        <h2 class="h2 rise" ${d(0.1)}>The busiest day of the year</h2>
        <div class="calendar pop" ${d(0.3)}><div class="month">${part({ month: 'long' })}</div><div class="day">${part({ day: 'numeric' })}</div><div class="weekday">${part({ weekday: 'long' })}</div></div>
        <p class="p center rise" ${d(0.8)}><strong class="mid" style="display:block">${count(t.count, 800)}</strong>PRs raised in a single day. That's <strong>${fmt(t.count / perDay, 1)}×</strong> a normal day.</p>
        ${hbars((t.authors ?? []).slice(0, 3), { label: (a) => `${avatar(a.login)} ${esc(a.login)}`, value: (a) => a.count, delay: 1.2 })}
      </div>`;
    },
  },
  {
    id: 'record-day', theme: 'blue', duration: 10000, when: (D) => D.busiestDays?.person?.holders?.[0]?.days?.length,
    render: (D) => {
      const { count: n, holders } = D.busiestDays.person;
      const [top, ...rest] = holders;
      const chips = (days, delay) => `<div class="chips">${days.map((x, i) => `<span class="chip pop" ${d(delay + i * 0.1)}>${date(`${x}T12:00:00Z`)}</span>`).join('')}</div>`;
      const times = (k) => (k === 1 ? 'once' : k === 2 ? 'twice' : `${k} times`);
      return `<div class="slide">
        <div class="kicker rise">One-person PR factory 🏭</div>
        <h2 class="h2 rise" ${d(0.1)}>The most PRs one person raised in a single day</h2>
        <div class="big pop" ${d(0.3)}>${count(n, 300)}</div>
        <div class="card slide-l" ${d(0.7, 'display:flex;gap:14px;align-items:center')}>
          ${avatar(top.login, 'md')}
          <div style="flex:1;min-width:0"><div class="label">Record holder</div><div class="h2" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:24px">${esc(top.login)}</div>
          <div class="p">did it <strong>${times(top.days.length)}</strong></div>${chips(top.days, 1)}</div>
        </div>
        ${rest.length ? `<p class="small rise" ${d(1.3)}>Also matched by</p><div class="board">${rest.slice(0, 3).map((h, i) => `<div class="row slide-r" ${d(1.4 + i * 0.12)}>${avatar(h.login)}<span class="name">${esc(h.login)}</span><span class="val">×${fmt(h.days?.length)}</span></div>`).join('')}</div>` : ''}
      </div>`;
    },
  },
  {
    id: 'danger', theme: 'red', duration: 9000, when: (D) => hasPrs(D) && D.rhythm,
    render: (D) => `<div class="slide">
      <div class="kicker rise">Living dangerously</div>
      <div class="card slide-l" ${d(0.2)}><div class="label">Friday afternoon merges 😬</div><div class="mid">${count(D.rhythm.fridayAfternoonMerges, 300)}</div><p class="small">PRs merged after 3pm on a Friday. Brave.</p></div>
      <div class="card slide-r" ${d(0.5)}><div class="label">Weekend PRs 🏖️</div><div class="mid">${count(D.rhythm.weekend, 600)}</div><p class="small">Opened on a Saturday or Sunday.</p></div>
      <div class="card slide-l" ${d(0.8)}><div class="label">After hours 🌙</div><div class="mid">${count(D.rhythm.afterHours, 900)}</div><p class="small">Opened after 7pm or before 6am.</p></div>
      ${D.rhythm.nightOwl ? `<div class="row pop" ${d(1.3)}>🦉 ${avatar(D.rhythm.nightOwl.login)}<span class="name">Night owl: ${esc(D.rhythm.nightOwl.login)}</span><span class="val">${fmt(D.rhythm.nightOwl.count)}</span></div>` : ''}
    </div>`,
  },
  {
    id: 'authors', theme: 'yellow', confetti: true, duration: 10000, when: (D) => D.topAuthors?.length,
    render: (D) => {
      const [top, ...rest] = D.topAuthors;
      return `<div class="slide center">
        <div class="kicker rise">Top contributor</div>
        <div class="crown wobble pop" ${d(0.6)}>👑</div>
        <div class="pop" ${d(0.2)}>${avatar(top.login, 'xl')}</div>
        <h1 class="h1 rise" ${d(0.4)}>${esc(top.login)}</h1>
        <p class="p rise" ${d(0.6)}>raised <strong>${count(top.count, 600)}</strong> pull requests</p>
        <div style="width:100%">${board(rest.slice(0, 2), { delay: 1 })}</div>
      </div>`;
    },
  },
  {
    id: 'comments', theme: 'red', duration: 9000, when: (D) => hasPrs(D) && finite(D.reviews?.total) > 0,
    render: (D) => `<div class="slide center">
      ${bubbles(26)}
      <div class="kicker rise">Feedback loop</div>
      <h2 class="h2 rise" ${d(0.1)}>Reviewers left</h2>
      <div class="big pop" ${d(0.3)}>${count(D.reviews.total, 300)}</div>
      <h2 class="h2 rise" ${d(0.5)}>review comments</h2>
      <p class="p rise" ${d(0.9)}>across <strong>${fmt(D.reviews.prsWithComments)}</strong> PRs. That's <strong>${fmt(D.reviews.avgPerPr, 1)}</strong> for every PR merged.</p>
    </div>`,
  },
  {
    id: 'reviewers', theme: 'blue', duration: 11000,
    when: (D) => finite(D.reviews?.topReviewers?.[0]?.count) > 0 && finite(D.reviews?.topCommenters?.[0]?.count) > 0,
    render: (D) => {
      const positive = (p) => finite(p?.count) > 0;
      const [r, ...rr] = D.reviews.topReviewers.filter(positive);
      const [c, ...cc] = D.reviews.topCommenters.filter(positive);
      const half = (label, p, unit, rest, delay, cls) => `<div class="card ${cls}" ${d(delay, 'display:flex;gap:14px;align-items:center')}>
        <span class="rank-badge">1</span>${avatar(p.login, 'md')}
        <div style="flex:1;min-width:0"><div class="label">${label}</div><div class="h2" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:24px">${esc(p.login)}</div>
        <div class="p"><strong class="review-count">${count(p.count, delay * 1000 + 200)}<span aria-hidden="true">${fmt(p.count)}</span></strong> ${unit}</div></div></div>
        ${board(rest.slice(0, 2), { from: 2, delay: delay + 0.3 })}`;
      return `<div class="slide">
        <div class="kicker rise">The gatekeepers</div>
        <h2 class="h2 rise" ${d(0.1)}>Nothing got merged without them</h2>
        ${half('Most PRs reviewed', r, 'PRs reviewed', rr, 0.4, 'slide-l')}
        ${half('Most review comments', c, 'comments', cc, 1, 'slide-r')}
      </div>`;
    },
  },
  {
    id: 'buddies', theme: 'pink', duration: 9000, when: (D) => D.reviews?.buddies?.length,
    render: (D) => {
      const [b, ...rest] = D.reviews.buddies;
      return `<div class="slide center">
        <div class="kicker rise">Review buddies</div>
        <h2 class="h2 rise" ${d(0.1)}>The year's strongest partnership</h2>
        <div class="duo"><span class="slide-l" ${d(0.3)}>${avatar(b.reviewer, 'lg')}</span><span class="link fade" ${d(0.6)}></span><span class="slide-r" ${d(0.3)}>${avatar(b.author, 'lg')}</span></div>
        <p class="p rise" ${d(0.8)}><strong>${esc(b.reviewer)}</strong> reviewed <strong>${esc(b.author)}</strong>'s PRs</p>
        <div class="big pop" ${d(1)}>${count(b.count, 1000)}</div>
        <p class="p rise" ${d(1.2)}>times</p>
        <div class="board" style="width:100%">${rest.map((x, i) => `<div class="row slide-r" ${d(1.5 + i * 0.15)}>${avatar(x.reviewer)}${avatar(x.author)}<span class="name pair">${esc(x.reviewer)} <span class="small">reviewed</span><br>${esc(x.author)}</span><span class="val">${fmt(x.count)}</span></div>`).join('')}</div>
      </div>`;
    },
  },
  {
    id: 'debate', theme: 'orange', duration: 9000, when: (D) => finite(D.reviews?.mostDiscussed?.[0]?.comments) > 0,
    render: (D) => {
      const top = D.reviews.mostDiscussed[0];
      return `<div class="slide">
        ${bubbles(34, ['💬', '🤔', '🙃', '🔥', '✅', '❓'])}
        <div class="kicker rise">The great debate</div>
        <h2 class="h2 rise" ${d(0.1)}>The most talked-about PR collected</h2>
        <div class="big pop" ${d(0.3)}>${count(top.comments, 300)}</div>
        <h2 class="h2 rise" ${d(0.5)}>review comments</h2>
        ${prCard('Most discussed', top, diffStat(top), 0.8)}
      </div>`;
    },
  },
  {
    id: 'flawless', theme: 'teal', duration: 10000, when: (D) => hasPrs(D) && D.reviews?.flawless?.length,
    render: (D) => {
      const [top, ...rest] = D.reviews.flawless;
      const pct = (n, of) => fmt(Math.round((finite(n) / finite(of)) * 100));
      return `<div class="slide">
        ${bubbles(22, ['✨', '💎', '✅', '🌟'])}
        <div class="kicker rise">Flawless ✨</div>
        <h2 class="h2 rise" ${d(0.1)}>Reviewed and merged without a single comment</h2>
        <div class="big pop" ${d(0.3)}>${count(D.reviews.flawlessTotal, 300)}</div>
        <p class="p rise" ${d(0.6)}>PRs sailed through review untouched. That's <strong>${pct(D.reviews.flawlessTotal, D.totals.prs)}%</strong> of the year.</p>
        <div class="card slide-l" ${d(0.9, 'display:flex;gap:14px;align-items:center')}>
          <span class="rank-badge">1</span>${avatar(top.login, 'md')}
          <div style="flex:1;min-width:0"><div class="label">Most flawless PRs</div><div class="h2" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:24px">${esc(top.login)}</div>
          <div class="p"><strong>${count(top.count, 1100)}</strong> PRs, ${pct(top.count, top.of)}% of theirs</div></div>
        </div>
        ${board(rest.slice(0, 2), { from: 2, delay: 1.3 })}
      </div>`;
    },
  },
  {
    id: 'ticket', theme: 'lime', duration: 10000, when: (D) => D.tickets?.prefix && D.tickets.top?.length,
    render: (D) => {
      const t = D.tickets.top[0];
      const runners = D.tickets.top.slice(1, 3);
      return `<div class="slide">
        <div class="kicker rise">The ticket that wouldn't quit</div>
        <div class="ticket pop" ${d(0.3)}><span class="id">${esc(t.ticket)}</span><span class="count"><b>${count(t.count, 500)}</b>PRs</span></div>
        <ul class="prlist">${(t.prs ?? []).map((p, i) => `<li class="slide-r" ${d(0.9 + i * 0.12)}><span class="num">#${prNumber(p.number)}</span>${prLink(p, esc(p.title), ' class="pr-title"', 'span')}</li>`).join('')}</ul>
        <p class="p rise" ${d(1.4)}>${runners.length ? `Runners-up: ${runners.map((x) => `<strong>${esc(x.ticket)}</strong> (${fmt(x.count)})`).join(', ')}. ` : ''}In total, <strong>${fmt(D.tickets.prsWithTicket)}</strong> PRs referenced <strong>${fmt(D.tickets.distinct)}</strong> tickets.</p>
      </div>`;
    },
  },
  {
    id: 'words', theme: 'purple', duration: 10000, when: (D) => D.titleWords?.length,
    render: (D) => {
      const words = D.titleWords.slice(0, 32);
      const max = finite(words[0].count);
      const min = finite(words.at(-1).count);
      const order = words.map((w, i) => ({ ...w, i })).sort(() => Math.random() - 0.5);
      return `<div class="slide center">
        <div class="kicker rise">In a word</div>
        <h2 class="h2 rise" ${d(0.1)}>Your PR titles, summed up</h2>
        <div class="cloud">${order.map((w) => {
          const ratio = Math.min(1, Math.max(0, finite((finite(w.count) - min) / Math.max(max - min, 1))));
          const size = 14 + ratio * 42;
          return `<span class="${w.i === 0 ? 'top' : ''}"><span class="pop" style="--d:${0.3 + w.i * 0.05}s;display:inline-block"><span class="float" style="font-size:${size.toFixed(0)}px;--fd:${(Math.random() * 3).toFixed(2)}s;--rot:${(Math.random() * 6 - 3).toFixed(1)}deg;opacity:${0.55 + 0.45 * ratio}">${esc(w.word)}</span></span></span>`;
        }).join('')}</div>
        <p class="p rise" ${d(2)}><strong>“${esc(words[0].word)}”</strong> made it into <strong>${fmt(words[0].count)}</strong> PR titles.</p>
      </div>`;
    },
  },
  {
    id: 'file-edits', theme: 'teal', duration: 10000, when: (D) => D.files?.topByEdits?.length,
    render: (D) => {
      const [top, ...rest] = D.files.topByEdits;
      return `<div class="slide">
        <div class="kicker rise">Most edited file</div>
        <h2 class="h2 rise" ${d(0.1)}>One file just kept coming back</h2>
        <div class="file pop" ${d(0.3)} data-type="${esc(top.path)}" data-type-delay="500"></div>
        <p class="p rise" ${d(0.6)}><span class="mono">${esc(repoLabel(top.repo))}</span> · touched in</p>
        <div class="big pop" ${d(0.8)}>${count(top.count, 900)}</div>
        <p class="p rise" ${d(1)}>pull requests</p>
        <div class="board">${rest.slice(0, 3).map((f, i) => `<div class="row slide-r" ${d(1.3 + i * 0.12)}><span class="rank">${i + 2}</span><span class="name mono" style="font-size:13px">${esc(splitPath(f.path).name)}</span><span class="val">${fmt(f.count)}</span></div>`).join('')}</div>
      </div>`;
    },
  },
  {
    id: 'file-lines', theme: 'red', duration: 10000, when: (D) => D.files?.topByLines?.length,
    render: (D) => {
      const top = D.files.topByLines[0];
      return `<div class="slide">
        <div class="kicker rise">Most churned file</div>
        <h2 class="h2 rise" ${d(0.1)}>${top.edits > 1 ? 'Rewritten, again and again' : 'Dropped in, all at once'}</h2>
        <div class="file pop" ${d(0.3)} data-type="${esc(top.path)}" data-type-delay="500"></div>
        <div class="mid pop" ${d(0.8)}>${count(top.lines, 900)} <span class="small">lines</span></div>
        <p class="p rise" ${d(1)}><span class="mono">${esc(repoLabel(top.repo))}</span> · ${diffStat(top)} across ${plural(top.edits, 'PR')}</p>
        ${hbars(D.files.topByLines.slice(1, 5), { label: (f) => `<span class="mono" style="font-size:13px">${esc(splitPath(f.path).name)}</span>`, value: (f) => f.lines, cls: 'alt', delay: 1.3 })}
        <p class="small rise" ${d(2)}>Lock files and generated files excluded.</p>
      </div>`;
    },
  },
  {
    id: 'file-code', theme: 'orange', duration: 10000,
    when: (D) => D.files?.topByLines?.[0] && D.files?.topCodeByLines?.[0] && !sameFile(D.files.topCodeByLines[0], D.files.topByLines[0]),
    render: (D) => {
      const [top, ...rest] = D.files.topCodeByLines;
      const tests = D.files.topCodeByLines.filter((f) => /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.|Tests?\.\w+$/.test(f.path)).length;
      const all = D.files.topCodeByLines.length;
      return `<div class="slide">
        <div class="kicker rise">OK, but actual code?</div>
        <h2 class="h2 rise" ${d(0.1)}>${top.edits > 1 ? 'Rewritten, again and again' : 'Dropped in, all at once'}</h2>
        <div class="file pop" ${d(0.3)} data-type="${esc(top.path)}" data-type-delay="500"></div>
        <div class="mid pop" ${d(0.8)}>${count(top.lines, 900)} <span class="small">lines</span></div>
        <p class="p rise" ${d(1)}><span class="mono">${esc(repoLabel(top.repo))}</span> · ${diffStat(top)} across ${plural(top.edits, 'PR')}</p>
        ${hbars(rest.slice(0, 4), { label: (f) => `<span class="mono" style="font-size:12px">${esc(splitPath(f.path).name)}</span>`, value: (f) => f.lines, cls: 'alt', delay: 1.3 })}
        ${tests === all ? `<p class="p rise" ${d(2)}>Plot twist: the entire top ${all} is <strong>test code</strong> 🧪</p>` : tests >= all / 2 ? `<p class="p rise" ${d(2)}><strong>${tests} of the top ${all}</strong> are test files 🧪</p>` : ''}
        <p class="small rise" ${d(2.2)}>Source files only: Kotlin, TS/JS, Terraform, shell, SQL, templates and styles.</p>
      </div>`;
    },
  },
  {
    id: 'newcomers', theme: 'yellow', duration: 9000, when: (D) => D.newcomers?.length,
    render: (D) => `<div class="slide center">
      <div class="kicker rise">Fresh faces</div>
      <h2 class="h2 rise" ${d(0.1)}>Welcome to the team 👋</h2>
      <div class="big pop" ${d(0.3)}>${count(D.newcomers.length, 300)}</div>
      <p class="p rise" ${d(0.5)}>people merged their first ${esc(D.meta.name)} pull request this year</p>
      <div class="cloud" style="gap:10px">${D.newcomers.map((n, i) => `<span class="pop" style="--d:${0.8 + i * 0.08}s" title="${esc(n.login)}">${avatar(n.login, 'lg')}</span>`).join('')}</div>
      <p class="small rise" ${d(1.5)}>${D.newcomers.map((n) => esc(n.login)).join(' · ')}</p>
    </div>`,
  },
  {
    id: 'versus', theme: 'blue', duration: 10000, when: (D) => [2, 3].includes(D.meta.repos.length),
    render: (D) => {
      const entries = D.meta.repos.map((r) => [r, Object.hasOwn(D.byRepo ?? {}, r) ? D.byRepo[r] : null]);
      const three = entries.length === 3;
      const anim = three ? ['slide-l', 'rise', 'slide-r'] : ['slide-l', 'slide-r'];
      const rows = [['Pull requests', 'prs', fmt], ['Lines added', 'additions', fmt], ['Lines deleted', 'deletions', fmt], ['Contributors', 'authors', fmt], ['Median merge', 'medianMergeMs', shortDuration]];
      return `<div class="slide comparison">
        <div class="kicker rise">Head to head</div>
        <h2 class="h2 rise versus-heading${three ? ' three' : ''}" ${d(0.1)}>${entries.map(([r]) => `<em>${esc(repoLabel(r))}</em>`).join(' vs ')}</h2>
        ${rows.map(([label, key, f], i) => `<div class="versus${three ? ' three' : ''}">
          ${three ? `<div class="versus-metric rise" ${d(0.3 + i * 0.15)}>${label}</div>` : ''}
          ${entries.map(([, s], j) => {
            const value = f(s?.[key]);
            return `<div class="card ${anim[j]}" ${d(0.3 + i * 0.15)}>
              ${three ? '' : `<div class="label">${label}</div>`}
              <div class="h2 versus-value">${three ? value.replaceAll(',', ',<wbr>') : value}</div>
            </div>`;
          }).join('')}
        </div>`).join('')}
      </div>`;
    },
  },
  {
    id: 'robots', theme: 'teal', duration: 8000, when: (D) => D.bots?.prs || D.bots?.reviewComments,
    render: (D) => `<div class="slide center">
      <div class="kicker rise">Beep boop</div>
      <div class="pop" ${d(0.2, 'font-size:96px')}><span class="float" style="display:inline-block">🤖</span></div>
      <h2 class="h2 rise" ${d(0.4)}>The robots pulled their weight too</h2>
      <div class="versus" style="width:100%">
        <div class="card slide-l" ${d(0.6)}><div class="label">Bot PRs</div><div class="mid">${count(D.bots.prs, 600)}</div></div>
        <div class="card slide-r" ${d(0.8)}><div class="label">Bot comments</div><div class="mid">${count(D.bots.reviewComments, 800)}</div></div>
      </div>
      ${D.bots.top?.length ? `<p class="p rise" ${d(1.2)}>Hardest-working bot: <strong>${esc(D.bots.top[0].login)}</strong> with ${plural(D.bots.top[0].count, 'PR')}.</p>` : ''}
      <p class="small rise" ${d(1.4)}>(Bots are left out of every other slide.)</p>
    </div>`,
  },
  {
    id: 'summary', theme: 'lime', confetti: true, duration: Infinity,
    render: (D) => {
      const cell = (k, v) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`;
      const totals = D.totals ?? {};
      const team = D.busiestDays?.team;
      return `<div class="slide">
        <div class="summary pop" ${d(0.1)}>
          <div class="kicker">${esc(D.meta.name)} Wrapped ${esc(D.year)}</div>
          <div style="display:flex;margin-top:12px">${(D.topAuthors ?? []).slice(0, 5).map((a, i) => `<span style="margin-left:${i ? -10 : 0}px">${avatar(a.login, 'md')}</span>`).join('')}</div>
          <div class="grid">
            ${cell('Pull requests', fmt(totals.prs))}
            ${cell('Lines', `+${compact(totals.additions)} / −${compact(totals.deletions)}`)}
            ${cell('Contributors', fmt(totals.authors))}
            ${cell('Files touched', Number.isFinite(D.files?.distinctFiles) ? fmt(D.files.distinctFiles) : 'Unavailable')}
            ${cell('Review comments', fmt(D.reviews?.total))}
            ${cell('Median merge', shortDuration(totals.medianMergeMs))}
            ${cell('Busiest day', hasBusyDay(D) ? `${date(`${team.date}T12:00:00Z`)} · ${plural(team.count, 'PR')}` : '—')}
            ${cell('Word of the year', esc(D.titleWords?.[0]?.word ?? '—'))}
          </div>
        </div>
        <div class="actions rise" ${d(0.6)}>
          <button class="btn" data-action="replay" type="button">↺ Replay</button>
          <button class="btn ghost" data-action="share" type="button">🔗 Copy link</button>
        </div>
        <p class="small center rise" ${d(0.8)}>PRs created in ${esc(D.year)} and merged into each repo's default branch · data from ${date(D.generatedAt)}${date(D.generatedAt) === '—' ? '' : ` ${new Date(D.generatedAt).getUTCFullYear()}`}</p>
      </div>`;
    },
  },
];

export function createSlideDeck(D, { demo = false, embed = false } = {}) {
  const links = !demo && !D.meta.demo && D.meta.provider === 'github' ? GITHUB_LINKS : null;
  const labels = shortRepoLabels(D.meta.repos);
  const repoLabel = (r) => labels.get(r) ?? r;
  const avatar = (login, cls = '') => {
    const name = typeof login === 'string' ? login : '';
    const src = links?.avatarUrl(name) ?? demoAvatar(name);
    return `<img class="avatar ${cls}" src="${esc(src)}" alt="" loading="eager">`;
  };
  const prLink = (pr, content, attrs = '', plainTag = 'div') => {
    const href = labels.has(pr.repo) ? links?.prHref(pr) : null;
    if (href) return `<a${attrs} href="${esc(href)}" target="_blank" rel="noopener">${content}</a>`;
    return attrs ? `<${plainTag}${attrs}>${content}</${plainTag}>` : content;
  };
  const prCard = (label, pr, body = '', delay = 0, cls = 'rise') => `<div class="card ${cls}" ${d(delay)}>
    <div class="label">${label}</div>
    ${prLink(pr, `<div class="title">${esc(pr.title)}</div>`)}
    <div class="meta">${avatar(pr.author)} <span>${esc(pr.author)}</span> · <span class="mono">${esc(repoLabel(pr.repo))}#${prNumber(pr.number)}</span></div>
    ${body ? `<div class="meta sub">${body}</div>` : ''}
  </div>`;
  const board = (rows, { from = 2, delay = 0 }) => `<div class="board">${rows.map((r, i) => `<div class="row slide-r" ${d(delay + i * 0.12)}><span class="rank">${i + from}</span>${avatar(r.login)}<span class="name">${esc(r.login)}</span><span class="val">${fmt(r.count)}</span></div>`).join('')}</div>`;

  return slidesFor({ avatar, board, prCard, prLink, repoLabel })
    .filter((s) => !s.when || s.when(D))
    .map(({ render, when, ...s }) => ({
      ...s, duration: embed && s.id === 'summary' ? 6000 : s.duration, render: () => render(D),
    }));
}

// ---------- effects ----------
function slideEffectClock(root, paused) {
  let elapsed = 0;
  let startedAt = performance.now();
  const jobs = new Set();
  const now = () => elapsed + (paused ? 0 : performance.now() - startedAt);

  function queue(callback, delay) {
    const deadline = now() + (delay ?? 0);
    let handle;
    const run = () => {
      jobs.delete(job);
      if (root.isConnected) callback(now());
    };
    const job = {
      start() {
        handle = delay === undefined
          ? requestAnimationFrame(run)
          : setTimeout(run, Math.max(0, deadline - now()));
      },
      cancel() {
        if (delay === undefined) cancelAnimationFrame(handle);
        else clearTimeout(handle);
      },
    };
    jobs.add(job);
    if (!paused) job.start();
  }

  return {
    now,
    frame: (callback) => queue(callback),
    after: queue,
    setPaused(pause) {
      if (pause === paused) return;
      elapsed = now();
      startedAt = performance.now();
      paused = pause;
      for (const job of jobs) {
        if (paused) job.cancel();
        else job.start();
      }
    },
    stop() {
      for (const job of jobs) job.cancel();
      jobs.clear();
    },
  };
}

function runCountUps(root, clock) {
  const reduce = still();
  for (const el of root.querySelectorAll('[data-count]')) {
    const target = Number(el.dataset.count);
    const dp = Number(el.dataset.dp || 0);
    if (reduce) { el.textContent = fmt(target, dp); continue; }
    const delay = Number(el.dataset.delay || 0);
    const dur = 1600;
    const start = clock.now() + delay;
    const tick = (now) => {
      if (!el.isConnected) return;
      const t = Math.min(Math.max((now - start) / dur, 0), 1);
      const eased = t === 1 ? 1 : 1 - 2 ** (-10 * t);
      el.textContent = fmt(target * eased, dp);
      if (t < 1) clock.frame(tick);
    };
    clock.frame(tick);
  }
}

/** Shrink a slide's content (via --fit) when it's taller than the screen, e.g. on short phones or laptop windows. */
function fitSlide(el) {
  const typed = [...el.querySelectorAll('[data-type]')];
  typed.forEach((t) => { t.textContent = t.dataset.type; });
  const cs = getComputedStyle(el);
  const kids = [...el.children].filter((k) => getComputedStyle(k).position !== 'absolute');
  const gaps = (parseFloat(cs.rowGap) || 0) * Math.max(0, kids.length - 1);
  const avail = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - gaps;
  const need = kids.reduce((s, k) => s + k.offsetHeight, 0);
  typed.forEach((t) => { t.textContent = ''; });
  if (need > avail) el.style.setProperty('--fit', Math.max(0.55, (avail / need) * 0.98).toFixed(3));
}

function runTypewriters(root, clock) {
  for (const el of root.querySelectorAll('[data-type]')) {
    const text = el.dataset.type;
    const { dir, name } = splitPath(text);
    const done = () => { el.innerHTML = `<span class="dir">${esc(dir)}</span><span class="name">${esc(name)}</span>`; };
    if (still()) { done(); continue; }
    let i = 0;
    el.innerHTML = '<span class="typed"></span><span class="caret"></span>';
    const typed = el.querySelector('.typed');
    const step = Math.max(12, Math.min(40, 1400 / text.length));
    clock.after(function type() {
      if (!el.isConnected) return;
      typed.textContent = text.slice(0, ++i);
      if (i < text.length) clock.after(type, step);
      else clock.after(() => { if (el.isConnected) done(); }, 500);
    }, Number(el.dataset.typeDelay || 0));
  }
}

function confetti(host, clock) {
  if (still()) return;
  const colours = ['var(--c1)', 'var(--c3)', '#fff', '#ff5fb0', '#ffe14d', '#6d8dff'];
  const layer = document.createElement('div');
  layer.className = 'confetti';
  layer.innerHTML = Array.from({ length: 90 }, (_, i) => `<i style="--x:${Math.random() * 100}%;--c:${pick(colours, i)};--t:${(2.2 + Math.random() * 2.2).toFixed(2)}s;--d:${(Math.random() * 0.8).toFixed(2)}s;--dx:${(Math.random() * 160 - 80).toFixed(0)}px;--r:${(Math.random() * 1080 - 540).toFixed(0)}deg"></i>`).join('');
  host.appendChild(layer);
  clock.after(() => layer.remove(), 5500);
}

// ---------- player ----------
async function getJSON(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw Object.assign(new Error('Could not load wrap'), { status: res.status });
  return res.json();
}

function validWrap(D) {
  return typeof D?.meta?.name === 'string' && Array.isArray(D.meta.repos) && D.meta.repos.length > 0
    && D.meta.repos.every((r) => typeof r === 'string' && /^[^/]+\/[^/]+$/.test(r))
    && Number.isInteger(D.year) && D.year >= 1000 && D.year <= 9999 && D.totals && typeof D.totals === 'object';
}

async function showCreate() {
  const root = document.getElementById('create');
  document.documentElement.classList.add('creating');
  root.hidden = false;
  root.innerHTML = '<div class="create-placeholder center" role="status">Loading GitHub Wrapped…</div>';
  try {
    const { initCreate } = await import('./create.js');
    await initCreate(root);
  } catch {
    root.innerHTML = '<div class="create-placeholder center"><h1 class="h1">GitHub Wrapped</h1><p class="p">The wrap creator is not available yet.</p></div>';
  }
}

function renderLoadError(stage, notFound) {
  stage.innerHTML = `<div class="slide center"><div class="kicker">Hmm</div><h2 class="h2">${notFound
    ? "This wrap doesn't exist (yet)" : "Couldn't load this wrap"}</h2><p class="p">${notFound
    ? 'If you only just asked for it, give it a few minutes.' : 'Something went wrong. Please try again in a moment.'}</p><a class="btn" href="./">Make your own</a></div>`;
}

async function main() {
  const query = new URLSearchParams(location.search);
  const route = resolveRoute(query);
  if (route.kind === 'redirect') { location.replace(route.href); return; }
  if (route.kind === 'create') { await showCreate(); return; }

  const stage = document.getElementById('stage');
  const player = document.getElementById('player');
  const progress = document.getElementById('progress');
  const pauseBtn = document.getElementById('pause-btn');
  const previewPauseBtn = document.getElementById('preview-pause');
  const hint = document.getElementById('hint');
  const embed = query.has('embed');

  document.documentElement.classList.toggle('embed', embed);
  document.documentElement.classList.toggle('still', query.has('still'));
  player.hidden = false;
  if (route.kind === 'invalid') { renderLoadError(stage, true); return; }

  const { id } = route;
  let D;
  let slides;
  try {
    D = await getJSON(`data/wraps/${id}.json`);
    if (!validWrap(D)) throw new Error('Invalid wrap data');
    slides = createSlideDeck(D, { demo: id === 'demo', embed });
  } catch (e) {
    renderLoadError(stage, e?.status === 404);
    return;
  }

  const brand = document.getElementById('brand');
  const bold = brand.querySelector('b');
  brand.textContent = `${D.meta.name} `;
  brand.append(bold, ` ${D.year}`);
  document.title = `${D.meta.name} Wrapped ${D.year}`;
  brand.title = document.title;
  progress.hidden = pauseBtn.hidden = hint.hidden = false;
  progress.innerHTML = slides.map(() => '<div class="seg"><i></i></div>').join('');
  const segs = [...progress.children];
  const share = shareUrl(location, id);

  let index = -1;
  let timer = null;
  let remaining = 0;
  let startedAt = 0;
  let paused = false;
  let previewPaused = false;
  let current = null;
  let effects = null;

  function applyTheme(name) {
    const [c1, c2, c3] = THEMES[name];
    for (const [k, v] of Object.entries({ '--c1': c1, '--c2': c2, '--c3': c3 })) document.documentElement.style.setProperty(k, v);
  }

  function schedule(ms) {
    clearTimeout(timer);
    remaining = Math.max(0, ms);
    startedAt = performance.now();
    if (!paused && Number.isFinite(remaining)) {
      timer = setTimeout(() => go(embed && index === slides.length - 1 ? 0 : index + 1), remaining);
    }
  }

  function renderPauseState() {
    player.classList.toggle('paused', paused);
    pauseBtn.textContent = paused ? '▶' : '❚❚';
    pauseBtn.setAttribute('aria-label', paused ? 'Play' : 'Pause');
  }

  function setPaused(p) {
    if (p === paused) return;
    paused = p;
    renderPauseState();
    if (embed) effects?.setPaused(p);
    if (p) {
      clearTimeout(timer);
      remaining = Math.max(0, remaining - (performance.now() - startedAt));
    } else {
      schedule(remaining);
    }
  }

  function go(i) {
    if (i < 0 || i >= slides.length) return;
    const slide = slides[i];
    index = i;
    applyTheme(slide.theme);
    segs.forEach((s, j) => {
      s.className = `seg ${j < i ? 'done' : ''} ${j === i ? (Number.isFinite(slide.duration) ? 'current' : 'done') : ''}`;
      s.querySelector('i').style.animation = 'none';
      void s.offsetWidth;
      s.querySelector('i').style.animation = '';
    });
    const dur = slide.duration ?? DEFAULT_DURATION;
    if (Number.isFinite(dur)) progress.style.setProperty('--dur', `${dur}ms`);

    paused = previewPaused;
    renderPauseState();
    effects?.stop();
    if (current) {
      const old = current;
      if (previewPaused) {
        stage.querySelectorAll('.slide.leaving').forEach((el) => el.remove());
        old.remove();
      } else {
        old.classList.add('leaving');
        if (embed) {
          old.addEventListener('animationend', (event) => {
            if (event.target === old && event.animationName === 'slide-out') old.remove();
          });
        } else {
          setTimeout(() => old.remove(), 450);
        }
      }
    }
    const holder = document.createElement('div');
    try {
      holder.innerHTML = slide.render();
    } catch (e) {
      console.error(`Slide ${slide.id} failed`, e);
      holder.innerHTML = `<div class="slide center"><p class="p">This story is missing some data.</p></div>`;
    }
    current = holder.firstElementChild;
    current.dataset.id = slide.id;
    if (previewPaused) current.classList.add('skip-entrance');
    stage.querySelector('.loading')?.remove();
    stage.appendChild(current);
    fitSlide(current);
    effects = slideEffectClock(current, previewPaused);
    runCountUps(current, effects);
    runTypewriters(current, effects);
    if (slide.confetti) confetti(current, effects);
    hint.style.opacity = i > 0 ? 0 : '';

    schedule(dur);
  }

  let downAt = 0;
  let holdTimer = null;
  let held = false;

  function togglePreviewPause() {
    previewPaused = !previewPaused;
    previewPauseBtn.textContent = previewPaused ? 'Resume preview' : 'Pause preview';
    setPaused(previewPaused || held);
  }

  function endHold() {
    clearTimeout(holdTimer);
    if (!held) return false;
    held = false;
    downAt = 0;
    setPaused(previewPaused);
    return true;
  }

  // Tap left third = back, elsewhere = forward, hold = pause.
  player.addEventListener('pointerdown', (e) => {
    if (e.target.closest('a, button, .size-ties')) return;
    downAt = performance.now();
    held = false;
    holdTimer = setTimeout(() => { held = true; setPaused(true); }, HOLD_MS);
  });
  player.addEventListener('pointerup', (e) => {
    if (endHold() || !downAt || e.target.closest('a, button, .size-ties')) return;
    downAt = 0;
    const rect = player.getBoundingClientRect();
    if (e.clientX - rect.left < rect.width * 0.3) go(index - 1);
    else go(index + 1);
  });
  const cancelPointer = () => { endHold(); downAt = 0; };
  player.addEventListener('pointerleave', cancelPointer);
  player.addEventListener('pointercancel', cancelPointer);
  player.addEventListener('contextmenu', (e) => e.preventDefault());

  player.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'next') go(index + 1);
    if (action === 'replay') go(0);
    if (action === 'share') {
      try {
        await navigator.clipboard.writeText(share);
        e.target.textContent = '✓ Copied';
      } catch {
        e.target.textContent = share;
      }
    }
  });
  pauseBtn.addEventListener('click', () => setPaused(!paused));
  previewPauseBtn.addEventListener('click', togglePreviewPause);
  player.addEventListener('error', (e) => {
    if (e.target.matches?.('img.avatar')) e.target.style.visibility = 'hidden';
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') go(index + 1);
    else if (e.key === 'ArrowLeft') go(index - 1);
    else if (e.key === ' ' && e.target !== previewPauseBtn) {
      e.preventDefault();
      if (embed) togglePreviewPause();
      else setPaused(!paused);
    }
    else if (e.key === 'Home') go(0);
  });
  if (!embed) document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });

  const startAt = Math.max(0, slides.findIndex((s) => s.id === query.get('slide')));
  if (embed && query.has('pause')) togglePreviewPause();
  go(startAt);
  if (!embed && query.has('pause')) setPaused(true);
  previewPauseBtn.hidden = !embed;
}

if (typeof document !== 'undefined') main();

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
if (new URLSearchParams(location.search).has('still')) document.documentElement.classList.add('still');
const HOLD_MS = 220;

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n, dp = 0) => Number(n).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const d = (s, extra = '') => `style="--d:${s}s;${extra}"`;
const count = (n, delay = 0, dp = 0) => `<span data-count="${n}" data-delay="${delay}" data-dp="${dp}">0</span>`;
const avatar = (login, cls = '') => `<img class="avatar ${cls}" src="https://github.com/${encodeURIComponent(login)}.png?size=240" alt="" loading="eager" onerror="this.style.visibility='hidden'">`;
const plural = (n, word, many = `${word}s`) => `${fmt(n)} ${n === 1 ? word : many}`;
const pick = (arr, i) => arr[i % arr.length];

function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return plural(s, 'second');
  const m = Math.round(s / 60);
  if (m < 60) return plural(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24) return `${plural(h, 'hour')}${m % 60 ? ` ${plural(m % 60, 'min')}` : ''}`;
  const days = Math.floor(h / 24);
  return `${plural(days, 'day')}${h % 24 ? ` ${plural(h % 24, 'hour')}` : ''}`;
}
const compact = (n) => new Intl.NumberFormat('en-GB', { notation: 'compact', maximumFractionDigits: 0 }).format(n);
function shortDuration(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
const date = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' });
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

function prCard(label, pr, body = '', delay = 0, cls = 'rise') {
  if (!pr) return '';
  return `<div class="card ${cls}" ${d(delay)}>
    <div class="label">${label}</div>
    <a href="${esc(pr.url)}" target="_blank" rel="noopener"><div class="title">${esc(pr.title)}</div></a>
    <div class="meta">${avatar(pr.author)} <span>${esc(pr.author)}</span> · <span class="mono">${esc(pr.repo)}#${pr.number}</span></div>
    ${body ? `<div class="meta sub">${body}</div>` : ''}
  </div>`;
}

const diffStat = (pr) => `<span class="plus">+${fmt(pr.additions)}</span> <span class="minus">−${fmt(pr.deletions)}</span>`;

function vbars(items, labelKey, delay = 0) {
  const max = Math.max(...items.map((i) => i.count), 1);
  const peak = items.findIndex((i) => i.count === max);
  return `<div class="vbars">${items.map((it, i) => `<div class="vbar ${i === peak ? 'peak' : ''}"><div class="col" style="--p:${it.count / max};--d:${delay + i * 0.06}s"></div><span>${esc(String(it[labelKey]).slice(0, 3))}</span></div>`).join('')}</div>`;
}

function hbars(items, { label, value, cls = '', delay = 0 }) {
  const max = Math.max(...items.map(value), 1);
  return `<div class="hbars">${items.map((it, i) => `<div class="hbar rise" ${d(delay + i * 0.12)}><span>${label(it)}</span><b>${fmt(value(it))}</b><div class="track"><div class="fill ${typeof cls === 'function' ? cls(it, i) : cls}" style="--p:${value(it) / max};--d:${delay + 0.2 + i * 0.12}s"></div></div></div>`).join('')}</div>`;
}

function board(rows, { from = 2, unit = '', delay = 0 }) {
  return `<div class="board">${rows.map((r, i) => `<div class="row slide-r" ${d(delay + i * 0.12)}><span class="rank">${i + from}</span>${avatar(r.login)}<span class="name">${esc(r.login)}</span><span class="val">${fmt(r.count)}${unit}</span></div>`).join('')}</div>`;
}

function clock(hours) {
  const max = Math.max(...hours, 1);
  const spokes = hours.map((c, h) => {
    const len = 5 + (c / max) * 52;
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
  const i = path.lastIndexOf('/');
  return { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

// ---------- slides ----------
const SLIDES = [
  {
    id: 'intro', theme: 'lime', confetti: true, duration: 7000,
    render: (D, ctx) => `<div class="slide center">
      <div class="kicker rise">communitiesuk · prsdb</div>
      <div class="pop" ${d(0.1)}><div class="disc spin"><div class="label">PRS</div></div></div>
      <h1 class="h1 rise" ${d(0.35)}>Your <em>${D.year}</em><br>Wrapped</h1>
      <p class="p rise" ${d(0.55)}>A year of pull requests into <strong>main</strong> on prsdb-webapp &amp; prsdb-infra.</p>
      ${ctx.years.length > 1 ? `<div class="years rise" ${d(0.7)}>${ctx.years.map((y) => `<a class="btn ${y === D.year ? '' : 'ghost'}" href="?year=${y}">${y}</a>`).join('')}</div>` : ''}
      <div class="rise" ${d(0.8)}><button class="btn" data-action="next" type="button">Press play ▶</button></div>
    </div>`,
  },
  {
    id: 'prs', theme: 'pink', duration: 10000,
    render: (D) => {
      const perDay = D.totals.prs / workingDays(D.year, D.generatedAt);
      const peak = D.rhythm.monthly.find((m) => m.month === D.rhythm.busiestMonth);
      return `<div class="slide">
        <div class="kicker rise">The headline</div>
        <h2 class="h2 rise" ${d(0.1)}>This year the team merged</h2>
        <div class="big pop" ${d(0.3)}>${count(D.totals.prs, 300)}</div>
        <h2 class="h2 rise" ${d(0.5)}>pull requests</h2>
        <p class="p rise" ${d(0.8)}>That's <strong>${fmt(perDay, 1)}</strong> every working day, from <strong>${D.totals.authors}</strong> different people.</p>
        <div class="spacer"></div>
        <div class="fade" ${d(1)}>${vbars(D.rhythm.monthly, 'month', 1.1)}</div>
        <p class="p rise" ${d(1.6)}><strong>${D.rhythm.busiestMonth}</strong> was the busiest month with ${plural(peak.count, 'PR')}.</p>
      </div>`;
    },
  },
  {
    id: 'lines', theme: 'blue', duration: 10000,
    render: (D) => {
      const { additions, deletions } = D.totals;
      const stack = stackComparison(additions);
      return `<div class="slide">
        <div class="kicker rise">Lines of code</div>
        <h2 class="h2 rise" ${d(0.1)}>You wrote…</h2>
        <div class="mid pop plus" ${d(0.3)}>+${count(additions, 300)}</div>
        <h2 class="h2 rise" ${d(0.6)}>…and bravely deleted</h2>
        <div class="mid pop minus" ${d(0.8)}>−${count(deletions, 800)}</div>
        ${hbars([{ k: 'Added', v: additions }, { k: 'Deleted', v: deletions }], { label: (x) => x.k, value: (x) => x.v, cls: (x) => (x.k === 'Added' ? 'green' : 'red'), delay: 1.2 })}
        <p class="p rise" ${d(1.8)}>Printed out, the new lines fill <strong>${fmt(stack.pages)} pages</strong> — a stack ${stack.metres >= 1 ? `${fmt(stack.metres, 1)}m` : `${fmt(stack.metres * 100)}cm`} tall${stack.beaten ? `, taller than ${stack.beaten}` : ''}. 📄</p>
      </div>`;
    },
  },
  {
    id: 'size', theme: 'orange', duration: 11000,
    render: (D) => `<div class="slide">
      <div class="kicker rise">Size matters</div>
      <h2 class="h2 rise" ${d(0.1)}>The <em>biggest</em> and the <em>smallest</em></h2>
      <div class="pop" ${d(0.3, 'font-size:64px')}>🐘</div>
      ${prCard('The Behemoth', D.biggest, `${diffStat(D.biggest)} · ${plural(D.biggest.changedFiles, 'file')}`, 0.4, 'slide-l')}
      <div class="mid rise" ${d(0.7)}>${count(D.biggest.additions + D.biggest.deletions, 700)} <span class="small">lines changed</span></div>
      <div class="pop" ${d(1.3, 'font-size:40px')}>🐜</div>
      ${prCard(D.smallest.jointWith?.length ? 'The Tiny Tweaks (joint winners)' : 'The Tiny Tweak', D.smallest, `${plural(D.smallest.chars, 'character')} changed`, 1.4, 'slide-r')}
      ${D.smallest.jointWith?.length ? `<div class="board">${D.smallest.jointWith.map((p, i) => `<a class="row slide-r" ${d(1.6 + i * 0.12)} href="${esc(p.url)}" target="_blank" rel="noopener">${avatar(p.author)}<span class="name pair wrap">${esc(p.title)}</span></a>`).join('')}</div>` : ''}
    </div>`,
  },
  {
    id: 'size-code', theme: 'pink', duration: 10000, when: (D) => D.biggestCode?.length && D.biggestCode[0].url !== D.biggest.url,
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
        ${rest.length ? `<p class="small rise" ${d(1.1)}>Runners-up</p>${hbars(rest, { label: (p) => `#${p.number} ${esc(p.title)}`, value: (p) => p.codeLines, cls: 'alt', delay: 1.2 })}` : ''}
        <p class="small rise" ${d(1.9)}>Counting source files only: no word lists, docs, YAML or JSON.</p>
      </div>`;
    },
  },
  {
    id: 'time', theme: 'purple', duration: 11000,
    render: (D) => `<div class="slide">
      <div class="kicker rise">Time to merge</div>
      <h2 class="h2 rise" ${d(0.1)}>The <em>marathon</em> 🐢</h2>
      ${prCard(`Open for ${duration(D.longest.durationMs)}`, D.longest, `${date(D.longest.createdAt)} → ${date(D.longest.mergedAt)}`, 0.3, 'slide-l')}
      <h2 class="h2 rise" ${d(0.9)}>…and the <em>sprint</em> ⚡</h2>
      ${prCard(`Merged in ${duration(D.shortest.durationMs)}`, D.shortest, diffStat(D.shortest), 1.1, 'slide-r')}
      <div class="spacer"></div>
      <div class="card center pop" ${d(1.6)}><div class="label">Median time to merge</div><div class="mid" style="margin-top:6px;font-size:clamp(34px,10vw,52px)">${duration(D.totals.medianMergeMs)}</div></div>
    </div>`,
  },
  {
    id: 'rhythm', theme: 'teal', duration: 10000,
    render: (D) => `<div class="slide">
      <div class="kicker rise">Your rhythm</div>
      <h2 class="h2 rise" ${d(0.1)}>Peak PR o'clock was <em>${DAY_NAMES[D.rhythm.busiestDay]}</em> around <em>${hourLabel(D.rhythm.busiestHour)}</em></h2>
      ${clock(D.rhythm.hours)}
      <p class="small center fade" ${d(1)}>PRs opened by hour of day</p>
      <div class="spacer"></div>
      ${vbars(D.rhythm.weekday, 'day', 1.2)}
      <p class="small center fade" ${d(1.4)}>…and by day of the week</p>
    </div>`,
  },
  {
    id: 'busy-day', theme: 'orange', duration: 10000, when: (D) => D.busiestDays?.team,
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
        ${hbars(t.authors.slice(0, 3), { label: (a) => `${avatar(a.login)} ${esc(a.login)}`, value: (a) => a.count, delay: 1.2 })}
      </div>`;
    },
  },
  {
    id: 'record-day', theme: 'blue', duration: 10000, when: (D) => D.busiestDays?.person?.holders.length,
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
        ${rest.length ? `<p class="small rise" ${d(1.3)}>Also matched by</p><div class="board">${rest.slice(0, 3).map((h, i) => `<div class="row slide-r" ${d(1.4 + i * 0.12)}>${avatar(h.login)}<span class="name">${esc(h.login)}</span><span class="val">×${h.days.length}</span></div>`).join('')}</div>` : ''}
      </div>`;
    },
  },
  {
    id: 'danger', theme: 'red', duration: 9000,
    render: (D) => `<div class="slide">
      <div class="kicker rise">Living dangerously</div>
      <div class="card slide-l" ${d(0.2)}><div class="label">Friday afternoon merges 😬</div><div class="mid">${count(D.rhythm.fridayAfternoonMerges, 300)}</div><p class="small">PRs merged after 3pm on a Friday. Brave.</p></div>
      <div class="card slide-r" ${d(0.5)}><div class="label">Weekend PRs 🏖️</div><div class="mid">${count(D.rhythm.weekend, 600)}</div><p class="small">Opened on a Saturday or Sunday.</p></div>
      <div class="card slide-l" ${d(0.8)}><div class="label">After hours 🌙</div><div class="mid">${count(D.rhythm.afterHours, 900)}</div><p class="small">Opened after 7pm or before 6am.</p></div>
      ${D.rhythm.nightOwl ? `<div class="row pop" ${d(1.3)}>🦉 ${avatar(D.rhythm.nightOwl.login)}<span class="name">Night owl: ${esc(D.rhythm.nightOwl.login)}</span><span class="val">${D.rhythm.nightOwl.count}</span></div>` : ''}
    </div>`,
  },
  {
    id: 'authors', theme: 'yellow', confetti: true, duration: 10000,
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
    id: 'comments', theme: 'red', duration: 9000,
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
    render: (D) => {
      const [r, ...rr] = D.reviews.topReviewers;
      const [c, ...cc] = D.reviews.topCommenters;
      const half = (label, p, unit, rest, delay, cls) => `<div class="card ${cls}" ${d(delay, 'display:flex;gap:14px;align-items:center')}>
        <span class="rank-badge">1</span>${avatar(p.login, 'md')}
        <div style="flex:1;min-width:0"><div class="label">${label}</div><div class="h2" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:24px">${esc(p.login)}</div>
        <div class="p"><strong>${count(p.count, delay * 1000 + 200)}</strong> ${unit}</div></div></div>
        ${board(rest.slice(0, 2), { from: 2, delay: delay + 0.3 })}`;
      return `<div class="slide">
        <div class="kicker rise">The gatekeepers</div>
        <h2 class="h2 rise" ${d(0.1)}>Nothing got into <em>main</em> without them</h2>
        ${half('Most PRs reviewed', r, 'PRs reviewed', rr, 0.4, 'slide-l')}
        ${half('Most review comments', c, 'comments', cc, 1, 'slide-r')}
      </div>`;
    },
  },
  {
    id: 'buddies', theme: 'pink', duration: 9000, when: (D) => D.reviews.buddies.length,
    render: (D) => {
      const [b, ...rest] = D.reviews.buddies;
      return `<div class="slide center">
        <div class="kicker rise">Review buddies</div>
        <h2 class="h2 rise" ${d(0.1)}>The year's strongest partnership</h2>
        <div class="duo"><span class="slide-l" ${d(0.3)}>${avatar(b.reviewer, 'lg')}</span><span class="link fade" ${d(0.6)}></span><span class="slide-r" ${d(0.3)}>${avatar(b.author, 'lg')}</span></div>
        <p class="p rise" ${d(0.8)}><strong>${esc(b.reviewer)}</strong> reviewed <strong>${esc(b.author)}</strong>'s PRs</p>
        <div class="big pop" ${d(1)}>${count(b.count, 1000)}</div>
        <p class="p rise" ${d(1.2)}>times</p>
        <div class="board" style="width:100%">${rest.map((x, i) => `<div class="row slide-r" ${d(1.5 + i * 0.15)}>${avatar(x.reviewer)}${avatar(x.author)}<span class="name pair">${esc(x.reviewer)} <span class="small">reviewed</span><br>${esc(x.author)}</span><span class="val">${x.count}</span></div>`).join('')}</div>
      </div>`;
    },
  },
  {
    id: 'debate', theme: 'orange', duration: 9000, when: (D) => D.reviews.mostDiscussed[0]?.comments,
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
    id: 'flawless', theme: 'teal', duration: 10000, when: (D) => D.reviews.flawless?.length,
    render: (D) => {
      const [top, ...rest] = D.reviews.flawless;
      const pct = (x) => Math.round((x.count / x.of) * 100);
      return `<div class="slide">
        ${bubbles(22, ['✨', '💎', '✅', '🌟'])}
        <div class="kicker rise">Flawless ✨</div>
        <h2 class="h2 rise" ${d(0.1)}>Reviewed and merged without a single comment</h2>
        <div class="big pop" ${d(0.3)}>${count(D.reviews.flawlessTotal, 300)}</div>
        <p class="p rise" ${d(0.6)}>PRs sailed through review untouched. That's <strong>${Math.round((D.reviews.flawlessTotal / D.totals.prs) * 100)}%</strong> of the year.</p>
        <div class="card slide-l" ${d(0.9, 'display:flex;gap:14px;align-items:center')}>
          <span class="rank-badge">1</span>${avatar(top.login, 'md')}
          <div style="flex:1;min-width:0"><div class="label">Most flawless PRs</div><div class="h2" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:24px">${esc(top.login)}</div>
          <div class="p"><strong>${count(top.count, 1100)}</strong> PRs, ${pct(top)}% of theirs</div></div>
        </div>
        ${board(rest.slice(0, 2), { from: 2, delay: 1.3 })}
      </div>`;
    },
  },
  {
    id: 'ticket', theme: 'lime', duration: 10000, when: (D) => D.tickets.top.length,
    render: (D) => {
      const t = D.tickets.top[0];
      return `<div class="slide">
        <div class="kicker rise">The ticket that wouldn't quit</div>
        <div class="ticket pop" ${d(0.3)}><span class="id">${esc(t.ticket)}</span><span class="count"><b>${count(t.count, 500)}</b>PRs</span></div>
        <ul class="prlist">${t.prs.map((p, i) => `<li class="slide-r" ${d(0.9 + i * 0.12)}><span class="num">#${p.number}</span><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title)}</a></li>`).join('')}</ul>
        <p class="p rise" ${d(1.4)}>Runners-up: ${D.tickets.top.slice(1, 3).map((x) => `<strong>${esc(x.ticket)}</strong> (${x.count})`).join(', ')}. In total, <strong>${fmt(D.tickets.prsWithTicket)}</strong> PRs referenced <strong>${fmt(D.tickets.distinct)}</strong> tickets.</p>
      </div>`;
    },
  },
  {
    id: 'words', theme: 'purple', duration: 10000,
    render: (D) => {
      const words = D.titleWords.slice(0, 32);
      const max = words[0].count;
      const min = words.at(-1).count;
      const order = words.map((w, i) => ({ ...w, i })).sort(() => Math.random() - 0.5);
      return `<div class="slide center">
        <div class="kicker rise">In a word</div>
        <h2 class="h2 rise" ${d(0.1)}>Your PR titles, summed up</h2>
        <div class="cloud">${order.map((w) => {
          const size = 14 + ((w.count - min) / Math.max(max - min, 1)) * 42;
          return `<span class="${w.i === 0 ? 'top' : ''}"><span class="pop" style="--d:${0.3 + w.i * 0.05}s;display:inline-block"><span class="float" style="font-size:${size.toFixed(0)}px;--fd:${(Math.random() * 3).toFixed(2)}s;--rot:${(Math.random() * 6 - 3).toFixed(1)}deg;opacity:${0.55 + (0.45 * (w.count - min)) / Math.max(max - min, 1)}">${esc(w.word)}</span></span></span>`;
        }).join('')}</div>
        <p class="p rise" ${d(2)}><strong>“${esc(words[0].word)}”</strong> made it into <strong>${fmt(words[0].count)}</strong> PR titles.</p>
      </div>`;
    },
  },
  {
    id: 'file-edits', theme: 'teal', duration: 10000,
    render: (D) => {
      const [top, ...rest] = D.files.topByEdits;
      return `<div class="slide">
        <div class="kicker rise">Most edited file</div>
        <h2 class="h2 rise" ${d(0.1)}>One file just kept coming back</h2>
        <div class="file pop" ${d(0.3)} data-type="${esc(top.path)}" data-type-delay="500"></div>
        <p class="p rise" ${d(0.6)}><span class="mono">${esc(top.repo)}</span> · touched in</p>
        <div class="big pop" ${d(0.8)}>${count(top.count, 900)}</div>
        <p class="p rise" ${d(1)}>pull requests</p>
        <div class="board">${rest.slice(0, 3).map((f, i) => `<div class="row slide-r" ${d(1.3 + i * 0.12)}><span class="rank">${i + 2}</span><span class="name mono" style="font-size:13px">${esc(splitPath(f.path).name)}</span><span class="val">${f.count}</span></div>`).join('')}</div>
      </div>`;
    },
  },
  {
    id: 'file-lines', theme: 'red', duration: 10000,
    render: (D) => {
      const top = D.files.topByLines[0];
      return `<div class="slide">
        <div class="kicker rise">Most churned file</div>
        <h2 class="h2 rise" ${d(0.1)}>${top.edits > 1 ? 'Rewritten, again and again' : 'Dropped in, all at once'}</h2>
        <div class="file pop" ${d(0.3)} data-type="${esc(top.path)}" data-type-delay="500"></div>
        <div class="mid pop" ${d(0.8)}>${count(top.lines, 900)} <span class="small">lines</span></div>
        <p class="p rise" ${d(1)}>${diffStat(top)} across ${plural(top.edits, 'PR')}</p>
        ${hbars(D.files.topByLines.slice(1, 5), { label: (f) => `<span class="mono" style="font-size:13px">${esc(splitPath(f.path).name)}</span>`, value: (f) => f.lines, cls: 'alt', delay: 1.3 })}
        <p class="small rise" ${d(2)}>Lock files and generated files excluded.</p>
      </div>`;
    },
  },
  {
    id: 'file-code', theme: 'orange', duration: 10000, when: (D) => D.files.topCodeByLines?.length && D.files.topCodeByLines[0].path !== D.files.topByLines[0].path,
    render: (D) => {
      const [top, ...rest] = D.files.topCodeByLines;
      const tests = D.files.topCodeByLines.filter((f) => /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.|Tests?\.\w+$/.test(f.path)).length;
      const all = D.files.topCodeByLines.length;
      return `<div class="slide">
        <div class="kicker rise">OK, but actual code?</div>
        <h2 class="h2 rise" ${d(0.1)}>${top.edits > 1 ? 'Rewritten, again and again' : 'Dropped in, all at once'}</h2>
        <div class="file pop" ${d(0.3)} data-type="${esc(top.path)}" data-type-delay="500"></div>
        <div class="mid pop" ${d(0.8)}>${count(top.lines, 900)} <span class="small">lines</span></div>
        <p class="p rise" ${d(1)}>${diffStat(top)} across ${plural(top.edits, 'PR')}</p>
        ${hbars(rest.slice(0, 4), { label: (f) => `<span class="mono" style="font-size:12px">${esc(splitPath(f.path).name)}</span>`, value: (f) => f.lines, cls: 'alt', delay: 1.3 })}
        ${tests === all ? `<p class="p rise" ${d(2)}>Plot twist: the entire top ${all} is <strong>test code</strong> 🧪</p>` : tests >= all / 2 ? `<p class="p rise" ${d(2)}><strong>${tests} of the top ${all}</strong> are test files 🧪</p>` : ''}
        <p class="small rise" ${d(2.2)}>Source files only: Kotlin, TS/JS, Terraform, shell, SQL, templates and styles.</p>
      </div>`;
    },
  },
  {
    id: 'newcomers', theme: 'yellow', duration: 9000, when: (D) => D.newcomers.length,
    render: (D) => `<div class="slide center">
      <div class="kicker rise">Fresh faces</div>
      <h2 class="h2 rise" ${d(0.1)}>Welcome to the team 👋</h2>
      <div class="big pop" ${d(0.3)}>${count(D.newcomers.length, 300)}</div>
      <p class="p rise" ${d(0.5)}>people merged their first PRS pull request this year</p>
      <div class="cloud" style="gap:10px">${D.newcomers.map((n, i) => `<span class="pop" style="--d:${0.8 + i * 0.08}s" title="${esc(n.login)}">${avatar(n.login, 'lg')}</span>`).join('')}</div>
      <p class="small rise" ${d(1.5)}>${D.newcomers.map((n) => esc(n.login)).join(' · ')}</p>
    </div>`,
  },
  {
    id: 'versus', theme: 'blue', duration: 10000, when: (D) => Object.keys(D.byRepo).length > 1,
    render: (D) => {
      const [a, b] = Object.entries(D.byRepo);
      const rows = [['Pull requests', 'prs', fmt], ['Lines added', 'additions', fmt], ['Lines deleted', 'deletions', fmt], ['Contributors', 'authors', fmt], ['Median merge', 'medianMergeMs', shortDuration]];
      return `<div class="slide">
        <div class="kicker rise">Head to head</div>
        <h2 class="h2 rise" ${d(0.1)}><em>${esc(a[0].replace('prsdb-', ''))}</em> vs <em>${esc(b[0].replace('prsdb-', ''))}</em></h2>
        ${rows.map(([label, key, f], i) => `<div class="versus">
          <div class="card slide-l" ${d(0.3 + i * 0.15)}><div class="label">${label}</div><div class="h2" style="margin-top:4px">${f(a[1][key])}</div></div>
          <div class="card slide-r" ${d(0.3 + i * 0.15)}><div class="label">${label}</div><div class="h2" style="margin-top:4px">${f(b[1][key])}</div></div>
        </div>`).join('')}
      </div>`;
    },
  },
  {
    id: 'robots', theme: 'teal', duration: 8000, when: (D) => D.bots.prs || D.bots.reviewComments,
    render: (D) => `<div class="slide center">
      <div class="kicker rise">Beep boop</div>
      <div class="pop" ${d(0.2, 'font-size:96px')}><span class="float" style="display:inline-block">🤖</span></div>
      <h2 class="h2 rise" ${d(0.4)}>The robots pulled their weight too</h2>
      <div class="versus" style="width:100%">
        <div class="card slide-l" ${d(0.6)}><div class="label">Bot PRs</div><div class="mid">${count(D.bots.prs, 600)}</div></div>
        <div class="card slide-r" ${d(0.8)}><div class="label">Bot comments</div><div class="mid">${count(D.bots.reviewComments, 800)}</div></div>
      </div>
      ${D.bots.top.length ? `<p class="p rise" ${d(1.2)}>Hardest-working bot: <strong>${esc(D.bots.top[0].login)}</strong> with ${plural(D.bots.top[0].count, 'PR')}.</p>` : ''}
      <p class="small rise" ${d(1.4)}>(Bots are left out of every other slide.)</p>
    </div>`,
  },
  {
    id: 'summary', theme: 'lime', confetti: true, duration: Infinity,
    render: (D) => {
      const cell = (k, v, accent) => `<div><div class="k">${k}</div><div class="v ${accent ? 'accent' : ''}">${v}</div></div>`;
      return `<div class="slide">
        <div class="summary pop" ${d(0.1)}>
          <div class="kicker">PRS Wrapped ${D.year}</div>
          <div style="display:flex;margin-top:12px">${D.topAuthors.slice(0, 5).map((a, i) => `<span style="margin-left:${i ? -10 : 0}px">${avatar(a.login, 'md')}</span>`).join('')}</div>
          <div class="grid">
            ${cell('Pull requests', fmt(D.totals.prs), true)}
            ${cell('Lines', `+${compact(D.totals.additions)} / −${compact(D.totals.deletions)}`)}
            ${cell('Contributors', fmt(D.totals.authors))}
            ${cell('Files touched', fmt(D.files.distinctFiles))}
            ${cell('Review comments', fmt(D.reviews.total), true)}
            ${cell('Median merge', shortDuration(D.totals.medianMergeMs))}
            ${cell('Busiest day', D.busiestDays?.team ? `${date(`${D.busiestDays.team.date}T12:00:00Z`)} · ${D.busiestDays.team.count} PRs` : '—')}
            ${cell('Word of the year', esc(D.titleWords[0]?.word ?? '—'), true)}
          </div>
        </div>
        <div class="actions rise" ${d(0.6)}>
          <button class="btn" data-action="replay" type="button">↺ Replay</button>
          <button class="btn ghost" data-action="share" type="button">🔗 Copy link</button>
        </div>
        <p class="small center rise" ${d(0.8)}>PRs created in ${D.year} and merged into main · data from ${date(D.generatedAt)} ${new Date(D.generatedAt).getFullYear()}</p>
      </div>`;
    },
  },
];

// ---------- effects ----------
function runCountUps(root) {
  const reduce = still();
  for (const el of root.querySelectorAll('[data-count]')) {
    const target = Number(el.dataset.count);
    const dp = Number(el.dataset.dp || 0);
    if (reduce) { el.textContent = fmt(target, dp); continue; }
    const delay = Number(el.dataset.delay || 0);
    const dur = 1600;
    const start = performance.now() + delay;
    const tick = (now) => {
      if (!el.isConnected) return;
      const t = Math.min(Math.max((now - start) / dur, 0), 1);
      const eased = t === 1 ? 1 : 1 - 2 ** (-10 * t);
      el.textContent = fmt(target * eased, dp);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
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

function runTypewriters(root) {
  for (const el of root.querySelectorAll('[data-type]')) {
    const text = el.dataset.type;
    const { dir, name } = splitPath(text);
    const done = () => { el.innerHTML = `<span class="dir">${esc(dir)}</span><span class="name">${esc(name)}</span>`; };
    if (still()) { done(); continue; }
    let i = 0;
    el.innerHTML = '<span class="typed"></span><span class="caret"></span>';
    const typed = el.querySelector('.typed');
    const step = Math.max(12, Math.min(40, 1400 / text.length));
    setTimeout(function type() {
      if (!el.isConnected) return;
      typed.textContent = text.slice(0, ++i);
      if (i < text.length) setTimeout(type, step);
      else setTimeout(done, 500);
    }, Number(el.dataset.typeDelay || 0));
  }
}

function confetti(host) {
  if (still()) return;
  const colours = ['var(--c1)', 'var(--c3)', '#fff', '#ff5fb0', '#ffe14d', '#6d8dff'];
  const layer = document.createElement('div');
  layer.className = 'confetti';
  layer.innerHTML = Array.from({ length: 90 }, (_, i) => `<i style="--x:${Math.random() * 100}%;--c:${pick(colours, i)};--t:${(2.2 + Math.random() * 2.2).toFixed(2)}s;--d:${(Math.random() * 0.8).toFixed(2)}s;--dx:${(Math.random() * 160 - 80).toFixed(0)}px;--r:${(Math.random() * 1080 - 540).toFixed(0)}deg"></i>`).join('');
  host.appendChild(layer);
  setTimeout(() => layer.remove(), 5500);
}

// ---------- player ----------
async function getJSON(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

async function main() {
  const stage = document.getElementById('stage');
  const player = document.getElementById('player');
  const progress = document.getElementById('progress');
  const pauseBtn = document.getElementById('pause-btn');
  const hint = document.getElementById('hint');

  let D;
  let years;
  try {
    ({ years } = await getJSON('data/index.json'));
    const requested = Number(new URLSearchParams(location.search).get('year'));
    const year = years.includes(requested) ? requested : Math.max(...years);
    D = await getJSON(`data/${year}.json`);
  } catch (e) {
    stage.innerHTML = `<div class="slide center"><h2 class="h2">Couldn't load the data 😢</h2><p class="p">${esc(e.message)}</p></div>`;
    return;
  }
  document.getElementById('brand-year').textContent = D.year;
  document.title = `PRS Wrapped ${D.year}`;

  const slides = SLIDES.filter((s) => !s.when || s.when(D));
  progress.innerHTML = slides.map(() => '<div class="seg"><i></i></div>').join('');
  const segs = [...progress.children];

  let index = -1;
  let timer = null;
  let remaining = 0;
  let startedAt = 0;
  let paused = false;
  let current = null;

  function applyTheme(name) {
    const [c1, c2, c3] = THEMES[name];
    for (const [k, v] of Object.entries({ '--c1': c1, '--c2': c2, '--c3': c3 })) document.documentElement.style.setProperty(k, v);
  }

  function schedule(ms) {
    clearTimeout(timer);
    if (!Number.isFinite(ms)) return;
    remaining = ms;
    startedAt = performance.now();
    timer = setTimeout(() => go(index + 1), ms);
  }

  function setPaused(p) {
    if (p === paused) return;
    paused = p;
    player.classList.toggle('paused', p);
    pauseBtn.textContent = p ? '▶' : '❚❚';
    pauseBtn.setAttribute('aria-label', p ? 'Play' : 'Pause');
    if (p) {
      clearTimeout(timer);
      remaining -= performance.now() - startedAt;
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
    progress.style.setProperty('--dur', `${dur}ms`);

    if (current) {
      const old = current;
      old.classList.add('leaving');
      setTimeout(() => old.remove(), 450);
    }
    const holder = document.createElement('div');
    try {
      holder.innerHTML = slide.render(D, { years });
    } catch (e) {
      console.error(`Slide ${slide.id} failed`, e);
      holder.innerHTML = `<div class="slide center"><p class="p">This story is missing some data.</p></div>`;
    }
    current = holder.firstElementChild;
    current.dataset.id = slide.id;
    stage.querySelector('.loading')?.remove();
    stage.appendChild(current);
    fitSlide(current);
    runCountUps(current);
    runTypewriters(current);
    if (slide.confetti) confetti(current);
    if (i > 0) hint.style.opacity = 0;

    paused = false;
    player.classList.remove('paused');
    pauseBtn.textContent = '❚❚';
    schedule(dur);
  }

  // Tap left third = back, elsewhere = forward, hold = pause.
  let downAt = 0;
  let holdTimer = null;
  let held = false;
  player.addEventListener('pointerdown', (e) => {
    if (e.target.closest('a, button')) return;
    downAt = performance.now();
    held = false;
    holdTimer = setTimeout(() => { held = true; setPaused(true); }, HOLD_MS);
  });
  player.addEventListener('pointerup', (e) => {
    clearTimeout(holdTimer);
    if (e.target.closest('a, button')) return;
    if (held) { setPaused(false); return; }
    if (!downAt) return;
    downAt = 0;
    const rect = player.getBoundingClientRect();
    if (e.clientX - rect.left < rect.width * 0.3) go(index - 1);
    else go(index + 1);
  });
  player.addEventListener('pointerleave', () => { clearTimeout(holdTimer); if (held) { held = false; setPaused(false); } downAt = 0; });
  player.addEventListener('contextmenu', (e) => e.preventDefault());

  player.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'next') go(index + 1);
    if (action === 'replay') go(0);
    if (action === 'share') {
      try {
        await navigator.clipboard.writeText(location.href);
        e.target.textContent = '✓ Copied';
      } catch {
        e.target.textContent = location.href;
      }
    }
  });
  pauseBtn.addEventListener('click', () => setPaused(!paused));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') go(index + 1);
    else if (e.key === 'ArrowLeft') go(index - 1);
    else if (e.key === ' ') { e.preventDefault(); setPaused(!paused); }
    else if (e.key === 'Home') go(0);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });

  const query = new URLSearchParams(location.search);
  const startAt = Math.max(0, slides.findIndex((s) => s.id === query.get('slide')));
  go(startAt);
  if (query.has('pause')) setPaused(true);
}

main();

# GitHub Wrapped (generalising PRS Wrapped) — design

## Goal

Turn PRS Wrapped into a general "GitHub Wrapped" site. Anyone can request a wrap for 1–5 **public**
repositories and a year from the home page. A GitHub Action fetches the data, saves it in this repo and
replies with a shareable link that the requester sends to their team.

Hosting stays a zero-build static site on GitHub Pages (`TheMann77/prs-wrapped`, built from `main` `/`).
There is no server, no external storage and no user tokens.

## Definitions

- **Cohort.** A wrap covers PRs that were **created** in the calendar year (Europe/London is irrelevant
  here; GitHub's UTC dates are used) and later **merged** into the repo's **default branch**. This is the
  same rule as today, so the PRS numbers don't change.
- **Repo identity.** Repos are identified internally by their canonical `owner/name`, as returned by
  `GET /repos`. Every key uses the full name, including `byRepo` and file keys (`owner/name:path`).
  Short labels exist only for display (see Player).

## User flow

1. The visitor opens `/`, the **create page**:
   - Hero: "GitHub Wrapped".
   - A **live example wrap** that plays in a phone-sized frame, using dummy data (see Demo).
   - A form:
     - Wrap name, e.g. "PRS". It is shown as "<name> Wrapped".
     - Repositories: 1–5 inputs in `owner/name` form, with "+ Add repo" up to 5.
     - Year, defaulting to the current year.
   - Client-side validation:
     - Name matches `^[\p{L}\p{N} &'._-]{1,30}$`u.
     - Each repo matches `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`, with no duplicates.
     - Year is from 2008 to the current year.
2. **Request my wrap** opens a pre-filled issue on `TheMann77/prs-wrapped` in a new tab.
   - URL: `https://github.com/TheMann77/prs-wrapped/issues/new?template=wrap.yml&title=Wrap+request&name=…&repos=…&year=…`,
     built with `URLSearchParams`. Repos are newline-separated.
   - The visitor must be signed in to GitHub and clicks **Submit**. The page explains this.
   - The page also says the link will be commented on the issue, usually within 10–15 minutes, longer
     when busy.
3. The Action processes the request and comments "🎁 Your wrap is ready: <link>".
   - Link format: `https://themann77.github.io/prs-wrapped/?w=<id>`.
4. Anyone with the link can watch the wrap. It plays in the existing player, generalised.

### Routing (`index.html` + `assets/app.js`)

| URL | Behaviour |
|---|---|
| `/` (no params) | Create page. The player markup is hidden. |
| `/?w=<id>` | Load `data/wraps/<id>.json` and play it. `id` must match `^[a-z0-9-]{1,80}$`, otherwise show not-found. A 404 shows a friendly "wrap not found" with a link home. |
| `/?year=<y>` (legacy) | `location.replace('?w=<PRS id>')` using a hardcoded map `{2026: '<id>'}`, so the already-shared link keeps working. |
| `/?w=demo` | Plays the demo wrap. `&embed` hides the hint and the brand chrome, and loops after the summary. |

The existing `slide`, `pause` and `still` QA params keep working alongside `w`.

## Request pipeline

### Issue form — `.github/ISSUE_TEMPLATE/wrap.yml`

- Default title `Wrap request`. Label `wrap-request`.
- Fields (ids):
  - `name` (input, required)
  - `repos` (textarea, required, one per line)
  - `year` (input, required)
- **Labels must be provisioned.** Issue forms don't create labels. Create `wrap-request`, `wrap-failed` and
  `wrap-queued` once with `gh label create` during deployment. The workflow also ensures they exist at the
  start of each run (`POST /labels`, ignoring 422).

### Workflow — `.github/workflows/wrap.yml`

- Triggers:
  - `issues: { types: [opened] }`
  - `schedule: [{ cron: '*/30 * * * *' }]`
  - `workflow_dispatch`
- `concurrency: { group: wrap, cancel-in-progress: false }`.
  - Only one run happens at a time. A newer pending run may replace an older pending one.
  - That is fine because **every run drains the whole queue**.
- `permissions: { contents: write, issues: write, pages: write }`.
- `timeout-minutes: 180`.
- Steps:
  1. Check out with `fetch-depth: 0`.
  2. Set up Node 20.
  3. Configure the git identity as `github-actions[bot]`.
  4. Run `node scripts/process-requests.mjs` with `GITHUB_TOKEN` and `GITHUB_REPOSITORY`.
- **Security:**
  - The issue title and body are **never** interpolated into `run:` or `${{ }}`. The script reads them
    through the REST API as data.
  - All user-supplied values are validated in the processor (see below).
  - The player escapes every data value it renders.

### Processor — `scripts/process-requests.mjs`

1. Run `git fetch origin main && git reset --hard origin/main`.
   - The run's checkout SHA may predate commits from the previous run.
   - This is repeated before each request.
2. List open issues labelled `wrap-request`, oldest first. Process them sequentially.
3. For each issue:
   1. **Per-person cap.** Checked first, with no repo API calls.
      - List the repo's `wrap-request` issues once per run (`GET /issues?labels=wrap-request&state=all&since=<now-48h>`,
        paginated). Filter locally; don't use search, because its index lags.
      - Count the same author's issues that come **before this one** in `(created_at, number)` order,
        within the 24h before this issue's `created_at`.
      - If 3 or more, comment that the daily limit is 3, add `wrap-failed` and close.
      - This is evaluated per issue, so the first three of a burst succeed and later ones fail,
        regardless of when they are processed.
   2. **Parse** the issue-form markdown body into `{ name, repos[], year }`.
      - Sections are `### Wrap name`, `### Repositories` and `### Year`.
      - Trim values. `_No response_` counts as empty.
      - Accept `https://github.com/owner/name(/...)` URLs as well as `owner/name`.
      - Strip one trailing `.git` suffix (case-insensitive); reject repeated trailing `.git` suffixes.
      - Dedupe repos case-insensitively.
   3. **Validate.** Server-side, the same rules as the client:
      - The name regex.
      - 1–5 repos, each matching the regex.
      - Year from 2008 to the current year.
      - Each repo exists and is public (`GET /repos/{r}`). From the response, take `full_name`,
        `default_branch` and `private`.
      - On failure: comment the reason, add `wrap-failed` and close.
   4. **ID:**
      - `key = lower(name) + '|' + sorted(lower(full_name)).join(',') + '|' + year`.
      - `id = slug(name) + '-' + year + '-' + sha1(key).slice(0, 8)`, where `slug` lower-cases and maps
        non-`[a-z0-9]` runs to `-`, truncated to 30.
      - The same name, repos and year always give the same ID, regardless of order. Different names give
        different wraps.
   5. **Reuse:**
      - A wrap file is **final** if its `meta.generatedAt` is later than `year+1-01-08` (one week after the
        year ends, to catch late merges).
      - It is **fresh** if generated in the last 7 days.
      - If `data/wraps/<id>.json` is final or fresh, comment the existing link and close.
      - Otherwise, if another wrap file has the same repos and year that is final or fresh, copy its stats
        with new `meta` (name), commit, comment and close. This needs no fetching.
      - Otherwise fetch. Refreshing overwrites the same file, so links that were already shared update in
        place.
   6. **Budget preflight:**
      - For each repo, run a GraphQL `search` with `issueCount` for the cohort query:
        `repo:R is:pr is:merged base:B created:Y-01-01..Y-12-31`.
      - If the total is more than 4,000, comment, add `wrap-failed` and close.
      - If the total is fewer than 10 human-plausible PRs (the issueCount, before bot filtering), comment
        "not enough activity", add `wrap-failed` and close.
      - Estimated GraphQL cost is `ceil(total / 25) + 12 × repos + 20`.
      - If `rateLimit.remaining` is less than the estimate + 100, **defer**:
        - Add `wrap-queued` and comment once ("⏳ queued — will retry automatically").
        - Stop the queue for this run.
      - An issue deferred on **3** separate runs (counted from the processor's own marker comments) fails
        instead, so nothing waits forever.
   7. **Fetch and compute** (see Data pipeline), then write `data/wraps/<id>.json`.
      - **Hard per-wrap limits.** Exceeding any of them fails the request with a "too big to wrap" comment
        and `wrap-failed`; it is not deferred.
        - 450 GraphQL requests, counting list pages plus follow-up file and review pages.
        - 150 diff downloads.
        - 60 minutes wall time.
      - **Rate limiting** is handled centrally in one request helper and is **not** a failure:
        - Primary limit: HTTP 403/429 with `x-ratelimit-remaining: 0`, or a GraphQL `RATE_LIMITED` error.
          Sleep until `x-ratelimit-reset` + 5s.
        - Secondary limit: HTTP 403/429 mentioning "secondary rate limit", or a GraphQL error of that type,
          including inside HTTP 200 responses. Honour `retry-after` if present; otherwise wait 60s,
          doubling up to 8 minutes.
        - Sleeping continues only if it fits within the wrap's 60-minute limit and the job's remaining
          time. Otherwise the issue is deferred (step 6). Partial progress is discarded.
      - All REST search calls share a single pacer at 2.1s or more, across the whole run.
      - **After fetching:** if fewer than 5 **human** PRs remain once bots are excluded, fail with
        "not enough human activity". This covers bot-only repos.
   8. **Commit and push.** Run `git add data/wraps/<id>.json`, commit `Add wrap <id> (#<n>)`, then push.
      - On rejection: `git fetch && git rebase origin/main`. If that fails, `git rebase --abort`,
        `git reset --hard origin/main`, rewrite the file and commit again.
      - Retry up to 3 times. The working tree is always clean before the next issue.
   9. **Publish.** `GITHUB_TOKEN` pushes do **not** trigger branch-based Pages builds. Builds are capped at
      a soft limit of about 10 per hour, so publishing is **batched**:
      - Successful wraps join a "ready" list for this run. Issues are not commented or closed yet.
      - After the queue is drained, or at a defer stop, make one `POST /repos/{repo}/pages/builds` call.
      - Poll `…/pages/builds/latest` until it reaches `built` or `errored` (10-minute limit).
        - `built`: comment the link and close every ready issue as completed, removing `wrap-queued`.
        - `errored` or timeout: comment the link with "publishing is delayed, it should appear soon" and
          close. The next run's self-heal (below) retries the build.
   10. **Self-heal at run start.** If `pages/builds/latest.commit` is not `origin/main` HEAD, or it is
       `errored`, request a build before processing the queue. This means a pushed-but-unpublished wrap is
       always republished by the next run, including after the 30-minute schedule.
   11. **Unexpected error** (anything other than validation or rate limiting):
       - Comment a short message and the run URL, add `wrap-failed` and close.
       - Reset git state, then continue with the next issue.

### Budget sanity

The `GITHUB_TOKEN` limits are about 1,000 GraphQL points per hour and 1,000 REST requests per hour.

- **PRS 2026:** about 1,560 PRs → about 63 list pages + about 8 extra file pages + 4 searches → **about 80 points**.
- **Maximum wrap:** 4,000 PRs → about 160 list pages + extras → **about 220 points**.
- **REST and search:**
  - Diffs are only fetched for PRs with 2 changed lines or fewer (typically under 100).
  - Veteran searches are capped at 150 authors (see below). At 2.1s pacing, they stay under the search
    limit of 30 per minute.

## Data pipeline changes

### Provider abstraction (so GitLab can be added later)

- All host-specific fetching lives in `scripts/providers/<provider>.mjs`. Only `github.mjs` is built now.
- Each provider exports:
  - `resolveRepo(ref) → { fullName, defaultBranch, public, webUrl }`
  - `countCohort(repo, year) → number`
  - `fetchCohort(repo, year, budget) → RawPR[]`
  - `fetchVeterans(repos, year, logins) → string[] | null`
  - `fetchDiff(repo, number) → string`
  - `avatarUrl(login)` and `profileUrl(login)`
- **`RawPR` is the provider-neutral contract** that `compute.mjs` consumes. It is today's shape, documented
  in `scripts/providers/README.md`:
  - `{ repo, number, title, url, createdAt, mergedAt, additions, deletions, author: { login, isBot },
    files: [{ path, additions, deletions }], reviews: [{ author: { login, isBot }, state, submittedAt, comments }] }`
  - `author.__typename === 'Bot'` checks become `author.isBot`.
- `compute.mjs` and the player never call a host API or build host URLs. Wrap JSON carries
  `meta.provider` (`"github"`), and the player picks the avatar and profile URL format from it.
- Repo references in requests and IDs may later be prefixed (`gitlab:group/project`). A bare `owner/name`
  means GitHub. The parser reserves the "not supported yet" message for explicit provider prefixes with
  a repo-like slash-separated path. Unrelated URI schemes and non-GitHub URLs get the generic format
  error. Neither error echoes the input.
- Out of scope now: implementing GitLab, including how to map its approvals and discussions onto
  "reviews".

### `scripts/providers/github.mjs` (rewritten from `scripts/fetch.mjs`)

- **Transport:** `fetch()` to `api.github.com` with `Authorization: Bearer $GITHUB_TOKEN`. Locally, the token
  falls back to `gh auth token`.
  - Includes retries and rate-limit waits, as described above.
- **Cohort listing** uses the GraphQL `search(type: ISSUE, first: 25)` over the cohort query, one
  **month** at a time. This avoids scanning newer years' PRs when wrapping an older year.
  - Search returns at most 1,000 results per query. If a month's `issueCount` exceeds 1,000, split it
    into halves recursively.
  - Each result is `... on PullRequest { PR_FIELDS }`, with the same fields as today.
  - Files and reviews beyond 100 are fetched with the existing follow-up queries.
- **Veterans:**
  - A veteran is a non-bot author with a merged PR into any of the wrap's repos created before the year.
  - Detected with one REST search per author:
    `is:pr is:merged author:X created:<Y-01-01 repo:A base:BA …`.
  - If a repo needs its own base branch, run one search per repo.
  - Paced at 2.1s. If there are more than 150 distinct authors, skip veteran detection and set
    `newcomers: null`, which hides that slide.
- **Diffs** for the smallest-PR character count work as before, via REST with the diff `Accept` header.
- **API:** `buildWrap({ name, repos: [{ fullName, defaultBranch }], year, cacheDir? }) → stats`.
  - Shared by the processor and the local CLI.

### `scripts/compute.mjs`

- Use full `owner/name` for internal keys. `repoShort` is removed from the keys, and summaries carry
  `repo` (the full name).
- **Ticket prefix auto-detection** — `detectTicketPrefix(prs)`:
  - Counts upper-cased prefixes matching `\b([A-Za-z][A-Za-z0-9]{1,9})[-_ ]?(\d{1,6})\b` in titles,
    once per PR.
  - Excludes `HTTP`, `HTTPS`, `UTF`, `ISO`, `SHA`, `PR`, `CVE`, `ES`, `TLS`, `SSL`, `IPV`, `OAUTH`, `MD`,
    `H`, `V`, `JDK`, `JAVA`, `NODE`, `PY`, `PYTHON`, `GO`, `RFC`.
  - Returns the most common prefix if it appears in at least 10% of PRs and at least 5 PRs. Otherwise
    returns `null`.
- `ticketStats(prs, prefix)` reports `prefix`. With `prefix === null` it returns
  `{ prefix: null, distinct: 0, prsWithTicket: 0, top: [] }`.
- `titleWords(prs, prefix)` strips `<prefix>[-_ ]?(\d+|none)` instead of the hardcoded `PDJB|PRSD`.
- **Sparse-data safety:**
  - Every stat function must handle empty inputs (no reviews, no comments, no non-bot PRs, a single
    author or a single PR) and return `null` or empty arrays rather than throw.
  - Covered by a sparse fixture test.
- `computeAll(raw, { year, name, repos })` adds:
  - `meta: { name, repos: [fullName…], year, generatedAt, demo?: false }`.

### Other scripts

- `scripts/build-data.mjs` becomes a local CLI:
  - `node scripts/build-data.mjs --name PRS --repos a/b,c/d --year 2026 [--refresh]`.
  - It writes `data/wraps/<id>.json`.
  - Raw caches stay in `data/raw/` (gitignored).
- **Migration:**
  - Rebuild PRS 2026 into `data/wraps/<id>.json`.
  - **Regression check:** compare it with the current `data/2026.json`. Differences are allowed only for
    `meta`, full-name repo keys and fields that intentionally changed shape.
  - The headline numbers (totals, top lists, biggest and smallest, tickets, words, files) must match.
  - Then delete `data/2026.json` and `data/index.json`.

## Player generalisation (`assets/app.js`)

- **Escaping:** every data string rendered into HTML goes through `esc()`. This covers the name, repos,
  logins, titles, words, file paths and ticket IDs. `textContent` is used for `document.title` and the
  header.
  - Audit all templates.
  - Tested with a wrap whose name contains `<img onerror>`-style text. The processor's regex blocks it
    anyway; this is defence in depth.
- **Branding:**
  - The header shows `${name} Wrapped ${year}`.
  - The intro kicker lists the distinct owners. The intro disc label is the name, truncated to 6 chars,
    with the font scaled.
  - Intro copy: "A year of pull requests on A, B & C".
  - Summary kicker: `${name} Wrapped ${year}`.
  - Newcomers: "people merged their first ${name} pull request this year".
- **Short repo labels** for display:
  - If the repo names are unique, drop the owner.
  - Then strip the longest shared hyphen-separated prefix (`prsdb-webapp` / `prsdb-infra` →
    `webapp` / `infra`), falling back to the repo name if that leaves it empty.
  - If repo names collide across owners, use `owner/name`.
- **Versus slide:**
  - Shown only when `meta.repos.length` is 2 or 3.
  - For 3 repos, render a 3-column grid without the "vs" column, with a smaller font.
- **Ticket slide:** `when: D.tickets.prefix && D.tickets.top.length`.
- **Slide guards:**
  - Every slide's `when` checks the data it needs, such as a biggest PR, a top author, reviewers,
    `newcomers !== null`, words or files.
  - The intro and summary always show.
  - If no human PRs exist, the processor refuses the request (see the under-10 rule).

## Demo wrap

- `data/wraps/demo.json` is generated by `scripts/make-demo.mjs`.
  - The script runs `computeAll` over deterministic, seeded fake raw PRs: about 600 PRs, 3 repos
    (`acme/web`, `acme/api`, `acme/infra`), 8 fictional people and ticket prefix `DEMO`.
  - Titles, files, reviews and dates are plausible.
  - The file has `meta.demo: true`.
- **Avatars:** when `meta.demo` is set, `avatar()` renders an inline SVG data-URI circle with initials and a
  hue hashed from the login, instead of `github.com/<login>.png`. This avoids showing real people.
- PR links point to `#`.
- On the create page, the demo plays in `<iframe src="?w=demo&embed" title="Example wrap">`, sized like a
  phone.

## Create page

- Static HTML in `index.html`, shown when there is no `w`.
- Uses the existing design language: dark backdrop, Bricolage Grotesque and coloured blobs.
- Layout: two columns on desktop (form left, demo right); on mobile the demo stacks above the form.
- Small print:
  - "Public repos only."
  - "Up to 3 requests per person per day."
  - "Anyone with the link can see the wrap."
  - "Counts PRs created in the year and merged into each repo's default branch."

## Error handling summary

| Case | Result |
|---|---|
| Over the daily cap | Comment, `wrap-failed`, close (checked first) |
| Invalid input, or a private or missing repo | Comment the reason, `wrap-failed`, close |
| Over 4,000 PRs, under 10 PRs, or under 5 human PRs | Comment, `wrap-failed`, close |
| Hard per-wrap limit exceeded (requests, diffs, 60 minutes) | "Too big to wrap" comment, `wrap-failed`, close |
| API budget low | `wrap-queued`, comment once, retried on the next run; fails after 3 deferrals |
| Pages build slow or errored | Comment the link with a delay note; the next run self-heals |
| Rate limited mid-fetch | Sleep until reset if time allows, otherwise defer |
| Push conflict | Rebase or reset and retry 3 times, then treat as an unexpected error |
| Unexpected error | Comment with the run link, `wrap-failed`, close, reset git, continue |
| Unknown or invalid `?w=` | Friendly not-found page with a link home |

## Testing

- **Unit tests** (`node --test`):
  - Issue-body parsing, including URLs, `_No response_`, blank lines and CRLF.
  - Validation, including the name regex rejecting `<`.
  - `wrapId` stability: order- and case-insensitive, and name-sensitive.
  - Cap eligibility:
    - A burst of 4 → the first 3 are OK.
    - Same-second timestamps are ordered by issue number.
    - An old issue outside the window is ignored.
  - Rate-limit classification: primary, secondary, a secondary limit inside an HTTP 200 GraphQL response,
    and the backoff schedule.
  - A bot-only fixture is rejected.
  - Reuse decision (final, fresh, stale, sibling copy).
  - The budget estimate.
  - `detectTicketPrefix`: PDJB-heavy → `PDJB`; none → `null`; `HTTP-2`/`UTF-8` ignored.
  - `ticketStats` and `titleWords` with a `null` prefix.
  - Short repo labels, including colliding basenames.
  - A sparse fixture (one PR, no reviews) through `computeAll` without throwing.
  - The month-splitting helper for search windows.
- **Regression:** the PRS 2026 comparison described under Migration.
- **Visual QA** with the browser canvas:
  - The create page (desktop and mobile widths).
  - The embedded demo.
  - A 1-repo wrap (no versus).
  - The 3-repo demo versus.
  - The PRS wrap and the legacy `?year=2026` redirect.
  - A not-found page.
- **End-to-end** after deployment:
  - Provision the labels.
  - Open a real request for an **unrelated** small public repo, to prove that `GITHUB_TOKEN` can read
    cross-repo GraphQL and search.
  - Confirm the comment, the commit, the Pages build and that the link works.
  - Open an invalid request (a private or missing repo) and confirm the failure comment.

## Out of scope

- Private repos, sign-in, user tokens and a backend.
- Editing or deleting wraps (handled manually by the repo owner).
- A gallery or listing of wraps.
- GitLab and other hosts. The provider abstraction above keeps the door open.

## Site configuration

- `site.config.json` at the repo root holds `{ "siteRepo": "TheMann77/prs-wrapped",
  "siteUrl": "https://themann77.github.io/prs-wrapped/" }`.
- The create page uses it for the issue link, and the processor uses it for the comment links.
  - The processor falls back to `GITHUB_REPOSITORY` for `siteRepo`.
- Renaming the repo or adding a custom domain later means editing this one file. Hardcoded
  `TheMann77/prs-wrapped` references elsewhere in this spec mean "the configured value".

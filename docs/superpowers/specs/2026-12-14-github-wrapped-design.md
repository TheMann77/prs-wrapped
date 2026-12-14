# GitHub Wrapped (generalising PRS Wrapped) — design

## Goal

Turn PRS Wrapped into a general "GitHub Wrapped" site. Anyone can request a wrap for 1–5 **public**
repositories and a year from the home page. A GitHub Action fetches the data, saves it in this repo,
and replies with a shareable link that the requester sends to their team.

Hosting stays a zero-build static site on GitHub Pages (`TheMann77/prs-wrapped`, built from `main` `/`).
There is no server, no external storage and no user tokens.

## User flow

1. The visitor opens `/`, the **create page**:
   - A hero titled "GitHub Wrapped".
   - A **live example wrap** that plays in a phone-sized frame, using dummy data (see Demo).
   - A form with:
     - Wrap name, e.g. "PRS". It is used as "<name> Wrapped".
     - Repositories: 1–5 inputs in `owner/name` form, with "+ Add repo" up to 5.
     - Year, defaulting to the current year.
   - Client-side validation: name 1–30 chars; each repo matches `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`;
     no duplicates; year from 2008 to the current year.
2. **Request my wrap** opens (in a new tab) a pre-filled issue on `TheMann77/prs-wrapped`.
   - It uses the issue form `wrap.yml` with URL params `name`, `repos` (newline separated) and `year`.
   - The visitor must be signed in to GitHub and clicks **Submit**.
   - The page explains this, and that the link will be commented on the issue (usually within 10 minutes).
3. The Action processes the request and comments: "🎁 Your wrap is ready: <link>".
   - The link is `https://themann77.github.io/prs-wrapped/?w=<id>`.
4. Anyone with the link watches the wrap. It is the existing player, generalised.

### Routing (`index.html` + `assets/app.js`)

| URL | Behaviour |
|---|---|
| `/` (no params) | Create page |
| `/?w=<id>` | Load `data/wraps/<id>.json` and play it. Show a friendly "wrap not found" plus a link home on 404 |
| `/?year=2026` or `/?year=<y>` (legacy) | `location.replace('?w=<PRS id>')`. A hardcoded map `{2026: '<id>'}` keeps the shared link working |
| `/?w=demo` | Play the demo wrap full-screen |

The existing `?slide=`, `&pause` and `&still` QA params keep working alongside `w`.

## Request pipeline

### Issue form — `.github/ISSUE_TEMPLATE/wrap.yml`

- Title: `Wrap request`. Label: `wrap-request`.
- Fields (ids): `name` (input), `repos` (textarea, one per line), `year` (input).
- `.github/ISSUE_TEMPLATE/config.yml` keeps blank issues enabled for normal use.

### Workflow — `.github/workflows/wrap.yml`

- Triggers:
  - `issues: [opened]`
  - `schedule: '*/30 * * * *'`
  - `workflow_dispatch`
- `concurrency: { group: wrap, cancel-in-progress: false }`. Only one runs at a time. A newer pending run
  may replace an older pending one, which is fine because **every run drains the whole queue**.
- `permissions: { contents: write, issues: write }`.
- Steps:
  1. Check out.
  2. Set up Node 20.
  3. Run `node scripts/process-requests.mjs` with `GITHUB_TOKEN`.
- Security: the issue title and body are **never** interpolated into `run:` / `${{ }}`. The script reads
  them through the REST API and treats them as data.

### Processor — `scripts/process-requests.mjs`

1. List open issues labelled `wrap-request`, oldest first.
2. For each issue:
   1. **Parse** the issue-form markdown body (`### Wrap name` / `### Repositories` / `### Year` sections)
      into `{ name, repos[], year }`.
      - Trim and dedupe the repos.
      - Accept `https://github.com/owner/name` URLs as well as `owner/name`.
      - Lower-case repos for the dedupe key only; keep the canonical casing returned by the API.
   2. **Validate**:
      - 1–5 repos, each matching the regex above.
      - Year from 2008 to the current year.
      - Each repo exists and is **public**, checked with `GET /repos/{r}`. Use the returned `default_branch`
        and canonical `full_name`.
      - On failure, comment the reason, add the label `wrap-failed` and close the issue.
   3. **Per-person cap**: count `wrap-request` issues by the same author created in the last 24h
      (any state, including this one). If there are more than 3, comment that the daily limit is 3 and
      close the issue.
   4. **Dedupe / reuse**:
      - `id = <first repo name, slugified>-<year>-<sha1(sorted lower-cased repos + year)[0..6]>`.
      - If `data/wraps/<id>.json` exists **and** (the year is over **or** `generatedAt` is less than
        7 days old), comment the existing link and close the issue without fetching.
   5. **Rate limit**: query `rateLimit { remaining resetAt }`. If fewer than 300 points remain, stop
      processing and leave the remaining issues open. Comment once ("⏳ queued — GitHub API limit reached,
      will retry automatically") unless that comment has already been posted. The next scheduled run
      continues.
   6. **Fetch and compute** (see Data pipeline), then write `data/wraps/<id>.json`.
      - If any repo has more than 5,000 merged PRs into its default branch in the year, abort with a
        `wrap-failed` comment.
   7. **Commit and push**:
      - Commit message `Add wrap <id> (#<issue>)`, authored by `github-actions[bot]`.
      - Push immediately so a later failure doesn't lose earlier work.
      - On a push race, pull with rebase and retry up to 3 times.
   8. **Comment** the link, mentioning that Pages may take a minute or two to publish, then close the
      issue as completed.
   9. Unexpected errors: comment a short error plus a link to the run, add `wrap-failed`, and close.
      Continue with the next issue.
3. Pages publishes automatically from `main` after the push.
   - Verify during the end-to-end test that a `GITHUB_TOKEN` push triggers the Pages build.
   - If it doesn't, add a step that calls `POST /repos/{owner}/{repo}/pages/builds`.

## Data pipeline changes

- `scripts/fetch.mjs`:
  - Replace `execFileSync('gh')` with `fetch()` against `api.github.com`, using `GITHUB_TOKEN`.
    Locally, fall back to `gh auth token`.
  - Make the repo list and base branch parameters: `fetchRepo(repo, year, baseBranch)`.
  - Remove the hardcoded `REPOS`.
  - Keep pagination, retries, the veterans search (with its 2.1s pacing) and the diff fetch.
- `scripts/compute.mjs`:
  - **Ticket prefix auto-detection** with `detectTicketPrefix(prs)`:
    - Count `\b([A-Z][A-Z0-9]{1,9})[-_ ]?(\d{1,6})\b` prefixes across titles, case-insensitive and
      upper-cased.
    - Return the most common prefix if it appears in at least 10% of PRs and at least 5 PRs. Otherwise
      return `null`.
    - Exclude common false positives: `HTTP`, `UTF`, `ISO`, `SHA`, `V`, `PR`, `CVE`, `ES`, `TLS`, `SSL`,
      `IPV`, `OAUTH`.
  - `ticketStats(prs, prefix)` uses that prefix. With `prefix === null` it returns `{ prefix: null, top: [] }`,
    and the slide's `when` hides it.
  - `titleWords` strips `<prefix>-\d+` and `<prefix>-none` instead of the hardcoded `PDJB|PRSD`.
  - `computeAll(raw, { year, name, repos })` adds `meta: { name, repos, year, generatedAt }` to the output.
- `scripts/build-data.mjs` becomes a local CLI:
  - `node scripts/build-data.mjs --name PRS --repos a/b,c/d --year 2026 [--refresh]`.
  - It writes `data/wraps/<id>.json` and shares the fetch-and-compute function `buildWrap()` with the
    processor.
  - Raw caches stay in `data/raw/` (gitignored, local only).
- **Migration**: rebuild PRS 2026 with name "PRS" and repos `communitiesuk/prsdb-webapp` +
  `communitiesuk/prsdb-infra` into `data/wraps/<id>.json`, then delete `data/2026.json` and
  `data/index.json`.

## Player generalisation (`assets/app.js`)

- **Branding**:
  - The header and `document.title` show `${meta.name} Wrapped ${year}`.
  - The intro kicker shows the repo owners and the intro disc label shows the name (truncated to 6 chars).
  - Intro copy: "A year of pull requests on repoA, repoB & repoC." The base branch is not named.
  - Summary kicker: `${name} Wrapped ${year}`.
  - Newcomers: "people merged their first ${name} pull request this year".
- **Versus slide**:
  - Shown only when `meta.repos.length` is 2 or 3.
  - For 3 repos it renders a 3-column grid, with no "vs" middle column and a smaller font.
  - The short repo label is the repo name with the longest shared hyphen-separated prefix removed (for
    example `prsdb-webapp` / `prsdb-infra` → `webapp` / `infra`). Fall back to the full name if that
    leaves it empty.
- **Ticket slide**: `when: D.tickets.prefix && D.tickets.top.length`.
- Repo labels on PR cards already use the short repo name, so they are unchanged.

## Demo wrap

- `data/wraps/demo.json` is hand-generated by `scripts/make-demo.mjs`.
  - The script runs `computeAll` over deterministic fake raw PRs: about 600 PRs, 3 repos, 8 fictional
    people, ticket prefix `DEMO`, plausible titles, files and reviews.
  - It has `meta.demo: true`.
- Fictional logins must not resolve to real GitHub avatars.
  - The `avatar()` helper takes a `demo` flag (module-level, set from `meta.demo`). When set, it renders
    an inline SVG data-URI circle with initials and a hue hashed from the login instead of
    `github.com/<login>.png`.
  - PR links in the demo point to `#`.
- On the create page the demo plays in an `<iframe src="?w=demo&embed">`, sized like a phone and muted
  of interaction hints.
  - `&embed` hides the hint text and loops back to slide 1 after the summary.

## Create page

- Static HTML in `index.html`, shown when there is no `w` param. The player markup is hidden in that case.
- Styled with the existing design language: dark backdrop, Bricolage Grotesque, coloured blobs.
- On desktop the layout is two columns (form left, demo right). On mobile the demo stacks above the form.
- Small print:
  - "Public repos only."
  - "Up to 3 requests per person per day."
  - "Wraps are public to anyone with the link."
  - "Data comes from merged PRs into each repo's default branch."

## Error handling summary

| Case | Result |
|---|---|
| Invalid input, private or missing repo | Comment the reason, `wrap-failed`, close |
| Over the daily cap | Comment, close |
| More than 5,000 PRs | Comment, `wrap-failed`, close |
| API limit low | Leave queued, comment once, retried on schedule |
| Unexpected error | Comment with run link, `wrap-failed`, close, continue the queue |
| Unknown `?w=` | Friendly not-found page with a link home |

## Testing

- **Unit tests** (`node --test`, in existing files or a new `test/requests.test.mjs`):
  - Issue-body parsing, including URLs, blank lines and `_No response_`.
  - Validation errors.
  - `wrapId` stability and case-insensitivity.
  - Cap counting.
  - Reuse decision (year over / stale / fresh).
  - `detectTicketPrefix` (PDJB-heavy titles → `PDJB`; no tickets → `null`; `HTTP-2` ignored).
  - `ticketStats` with a `null` prefix.
  - The versus short-label helper.
- **Regression**: the migrated PRS wrap must produce the same stats as the current `data/2026.json` apart
  from the new `meta` field. Diff the two before deleting the old file.
- **Visual QA**: check the create page (desktop and mobile), demo playback, a 1-repo wrap (no versus),
  a 3-repo versus and the PRS wrap via the browser canvas.
- **End-to-end**: after deployment, open a real request issue for a small public repo (for example
  `TheMann77/prs-wrapped` itself). Confirm the comment, the commit, the Pages publish and the link working.

## Out of scope

- Private repos, sign-in, user tokens and a backend.
- Editing or deleting wraps (handled manually by the repo owner).
- Gallery or listing of wraps.

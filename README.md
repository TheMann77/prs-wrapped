# PRS Wrapped 🎁

A Spotify Wrapped-style year in review for [`communitiesuk/prsdb-webapp`](https://github.com/communitiesuk/prsdb-webapp) and [`communitiesuk/prsdb-infra`](https://github.com/communitiesuk/prsdb-infra).

**Live:** https://themann77.github.io/prs-wrapped/

It's a zero-build static site: plain HTML, CSS and JS. The stats are fetched once from GitHub and committed as `data/<year>.json`.

## Controls

| Action | Input |
|---|---|
| Next / previous | Tap right / left · `→` / `←` |
| Pause | Hold anywhere · `Space` · ⏸ button |
| Pick a year | `?year=2026` (the intro shows buttons once more than one year exists) |

In the example wrap, **Pause preview** freezes both slide progress and the current slide's effects. **Resume preview** picks up where they left off. Theme colors change immediately when switching slides in the preview.

QA helpers: `?slide=<id>` jumps to a slide, `&pause` starts paused, and `&still` turns off animations (handy for screenshots).

## Regenerating data (e.g. next December)

Requires Node 20+ and an authenticated [`gh`](https://cli.github.com/) CLI with read access to both repos.

```sh
node scripts/build-data.mjs --year 2027            # fetch (cached in data/raw/) + compute
node scripts/build-data.mjs --year 2027 --refresh  # ignore the cache and re-fetch
npm test
npm run serve                                      # http://localhost:8080
```

This writes `data/2027.json` and adds the year to `data/index.json`; the site defaults to the latest year. Commit both files and Pages redeploys.

## How the stats are calculated

- **Scope:** PRs *created* in the calendar year (Europe/London) and *merged* into `main`.
- **Bots** (dependabot, renovate, anything ending `[bot]`) are excluded everywhere except the robots slide.
- **Lines:** GitHub's additions/deletions per PR. The biggest PR is ranked by additions + deletions, with characters changed as a tie-break. The smallest PR is the one with the fewest characters actually changed. Each changed line is diffed against its pair with the common prefix and suffix stripped, so `7` → `35` counts as 3. Ties are shown as joint winners, and PRs with 0 changed lines are ignored. A follow-up slide ranks PRs by lines changed in source-code files only (same file types as the code-only churn slide below). It's hidden if the overall biggest PR already wins.
- **Time to merge:** `mergedAt − createdAt`.
- **Reviews:** "most reviews" counts the distinct PRs a person submitted a review on. Review comments are inline review comments, excluding the PR author's own, bot comments and pending reviews. A "flawless" PR had at least one human review but no human review comments.
- **Tickets:** `PDJB-1234` (also `pdjb 1234` and `PDJB_1234`) in the title, counted once per PR.
- **Title words:** lower-cased, with stop words, ticket ids and `NONE` removed, and simple plurals merged.
- **Files:** lock files and generated files are excluded. "Most edited" counts the PRs touching a file; "most churned" sums additions + deletions. A follow-up slide repeats the churn ranking for source code only (`.kt`, `.java`, `.ts`/`.js`, `.tf`, `.sh`, `.sql`, `.html`, `.css` and similar; tests count as code, while `.txt`, `.md`, `.yml` and `.json` don't). It's hidden if the overall winner is already a code file.
- **Rhythm:** "after hours" means opened from 19:00 or before 06:00. "Friday afternoon" means merged on a Friday from 15:00.
- **Busiest days:** PRs grouped by the London date they were opened. The team's busiest day goes to the earliest date on a tie. For one person's busiest day, everyone who matched the record is shown, ranked by how many times they hit it.
- **Newcomers:** authors who had not opened a PR into `main` in either repo before the year.

## Layout

```
index.html, assets/       the site (player + slides in assets/app.js)
data/<year>.json          computed stats consumed by the site
scripts/fetch.mjs         GitHub GraphQL fetch → data/raw/ (git-ignored)
scripts/compute.mjs       pure stat functions (unit tested)
scripts/build-data.mjs    CLI tying the two together
```

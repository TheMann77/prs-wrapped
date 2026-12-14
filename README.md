# GitHub Wrapped

An animated, shareable year in review for pull requests across one or more public GitHub repositories. The site uses plain HTML, CSS, and JavaScript with no build step.

- [Create a wrap](https://themann77.github.io/prs-wrapped/)
- [PRS Wrapped 2026](https://themann77.github.io/prs-wrapped/?w=prs-2026-04fe4d90), the original snapshot for `communitiesuk/prsdb-webapp` and `communitiesuk/prsdb-infra`. The [old `?year=2026` link](https://themann77.github.io/prs-wrapped/?year=2026) still redirects to it.
- [Example wrap](https://themann77.github.io/prs-wrapped/?w=demo), using fictional data.

## Request a wrap

1. On the site, enter a wrap name, your repositories (`owner/name` or GitHub URLs), and a year. **Request my wrap** opens a prefilled GitHub issue; it does not submit anything. If the tab doesn't open, use the fallback link under the form. You can also open the [Wrap request issue form](https://github.com/TheMann77/prs-wrapped/issues/new?template=wrap.yml) directly and enter one repo per line.
2. Sign in to GitHub, review the details, and click **Submit new issue** there.
3. The bot comments on the issue with the shareable link, usually within **15 minutes**. A busy queue, GitHub API limits, or a delayed Pages build can take longer.

**Both the issue and the wrap are public.** The wrap can include public PR titles, author logins, file paths, and aggregate stats. Don't put sensitive information in your request. Deleting a wrap or making a source private later cannot recall previously served copies or data in public Git history.

### Limits

- **Repositories and year:** 1–5 public GitHub repositories; one year from **2008 through the current UTC year**, inclusive.
- **Requests:** 3 per GitHub account in a rolling 24-hour window, except for `@TheMann77`. The exemption uses the issue author's GitHub account ID and does not change any other limits.
- **Activity:** 10–4,000 qualifying merged PRs total (including bots), of which at least 5 must be by people, not necessarily different people.
- **Automation budget:** Each wrap gets up to 450 GraphQL requests, 150 diff downloads, and one hour. The processor has a 170-minute job budget inside a 180-minute Actions timeout and stops starting new wraps when 75 minutes or less remain. A wrap that exceeds its own budget can be rejected as too big even if it is under the PR limit; try fewer repositories.
- **Historical coverage:** A busy repository can exceed the hosted scan budget for an older year. If the cohort is complete but prior contributor activity cannot be verified within budget, the wrap omits newcomer stats.

### What the issue status means

| Status | What to expect |
|---|---|
| Open / `wrap-request` | The workflow checks open requests oldest first. It runs when issues open and on a 30-minute schedule, so an open request may wait for a later run. |
| `wrap-queued` | The workflow deferred processing, for example because there wasn't enough GitHub API quota or time left to finish. Leave the issue open; it retries automatically. After three deferred runs it closes the request as failed. |
| **Your wrap is ready** | A successful Pages build was verified to contain your wrap. The issue closes as completed. |
| **Publishing is delayed** | The wrap was saved, but Pages hasn't been confirmed to serve that snapshot yet. The issue closes with the link; it may not work until a later Pages build succeeds. |
| `wrap-failed` | The request closed without a usable result. Read the bot's comment before trying again. |

## How it works

The [GitHub Action](.github/workflows/wrap.yml) reads the issue, resolves and verifies each source's **current public identity** (canonical repository name, immutable GitHub ID, and default branch), and fetches only verified public data. It computes a scoped snapshot in `data/wraps/<id>.json` and commits the output to `main` when needed. The workflow revalidates the sources before requesting a branch-based GitHub Pages build, then comments on the issue. The static player reads the computed JSON, not the GitHub API for statistics.

The public provenance gate applies only to Pages builds the workflow requests or verifies. A direct push to the Pages source branch can trigger a separate build outside this gate. The check covers tracked wraps, not just the current request. A static wrap is exempt only if its tracked blob exactly matches the trusted blob registered for that path. If a previously published tracked wrap's source becomes nonpublic or its recorded identity or default branch changes, the gate can block the workflow from requesting or verifying a Pages build until a maintainer reviews and resolves the stale output or provenance. The gate cannot recall already-published data or cancel a build that was already requested. Raw cohort data is cached only by the local CLI under git-ignored `data/raw/`; it isn't part of the published wrap.

## Player controls

| Action | Input |
|---|---|
| Next / previous | Tap the right area / left third of the slide, or press `→` / `←` |
| Pause | Hold the slide, press `Space`, or use the pause button |
| Restart | Press `Home` or use the replay button at the end |

In the embedded example, **Pause preview** freezes both slide progress and the current effects; **Resume preview** picks up where they left off. Theme colors change immediately between preview slides. For QA, append `&slide=<id>` to a wrap URL to jump to a slide, `&pause` to start paused, or `&still` to disable animations.

## Local development

Use Node.js 20+ and authenticate with `GITHUB_TOKEN` or the [GitHub CLI](https://cli.github.com/) (`gh auth login`) to fetch public data. The demo and tests need no GitHub credentials.

```sh
npm run data -- --name "PRS Local" --repos communitiesuk/prsdb-webapp,communitiesuk/prsdb-infra --year 2026
npm test
npm run serve
```

Add `--refresh` after `--year 2026` to skip the local cohort cache and refetch. The CLI writes `data/wraps/<id>.json` without publishing; open `http://localhost:8080/?w=<id>` with the ID it prints. The hosted request queue limits do not apply to the CLI, but it still requires verified public sources and at least five human PRs, and remains subject to GitHub API limits.

Using `--name "PRS"` with the same repositories and year targets the original snapshot's ID. Keep `--name "PRS Local"` or use another name to avoid overwriting that tracked file, and don't replace the legacy snapshot with a fresh one.

To regenerate the deterministic, synthetic demo:

```sh
node scripts/make-demo.mjs
```

If `data/wraps/demo.json` changes, stage it and check its blob ID with `git ls-files --stage -- data/wraps/demo.json`. Update its trusted `STATIC_WRAP_BLOBS` entry in [`scripts/process-requests.mjs`](scripts/process-requests.mjs) to that staged ID in the same commit, so the publication gate still recognizes the demo.

### Hosting and renames

[`site.config.json`](site.config.json) contains `siteRepo` (the GitHub `owner/name`) and `siteUrl` (the corresponding `github.io` Pages URL, including its trailing slash). If you rename or move the site, update both values as applicable and update the links in this README. The Actions checkout must match `siteRepo` and use the same GitHub HTTPS repository for its fetch and push `origin`. Set the repository's default branch to `main`. Enable Issues and Actions, and set Pages to **Deploy from a branch**, `main` / `(root)`. The workflow declares the necessary contents, issues, and Pages write permissions.

Keep the legacy route and `LEGACY_2026` ID (`prs-2026-04fe4d90`) in [`assets/app.js`](assets/app.js) and preserve the original snapshot at that ID. A new hostname or path does not by itself keep old URLs working; retain a redirect from the old URL if you control it.

GitHub is the only supported provider. See the [provider interface](scripts/providers/README.md) for how data acquisition is separated from `scripts/compute.mjs` and the player. GitLab is out of scope.

## How the stats are calculated

- **Cohort:** PRs *created* in the selected calendar year in **UTC** and *merged* into each requested repo's current default branch. The merge can happen after the selected year. People stats exclude bots (including Dependabot, Renovate, and `[bot]` accounts) and missing authors; those PRs count toward cohort size and the robots slide.
- **PRs and merge time:** Each human PR counts once. The headline average uses UTC weekdays through the earlier of the snapshot date and year-end. Time to merge is `mergedAt − createdAt`; the median is used for the overall and per-repo merge-time stats.
- **Lines and characters:** Lines changed are GitHub's additions plus deletions. The biggest PR is ranked by lines, breaking a line-count tie by measured characters. The smallest is ranked by measured characters and excludes zero-line PRs. Paired diff lines are compared after stripping their common prefix and suffix, so `7` → `35` counts as three characters. Exact ties can have joint winners. If an unavailable or incomplete diff could change the result, the player skips the biggest/smallest slide rather than guessing or showing a missing count as zero.
- **Reviews:** "Most reviews" counts distinct PRs a person reviewed. Human inline review comments exclude the PR author's own comments, bot comments, and pending reviews. A "flawless" PR had at least one submitted review from another person but no human inline review comments.
- **Tickets and title words:** A ticket prefix is inferred if it appears in at least five human PR titles and at least 10% of those titles. IDs like `OPS-123` (also `ops 123`, `OPS_123`, or `OPS123`) count once per ticket per PR. Without a qualifying prefix, there is no ticket slide. Title words are lowercased, counted once per PR, cleaned of stop words, no-ticket markers and recognized ticket IDs, and merged with simple plurals when both forms appear.
- **Files and code:** "Most edited" counts PRs that touch a file; "most churned" adds lines inserted and deleted. The rankings exclude recognized lock and generated files. Code-only churn and PR rankings count source extensions such as `.kt`, `.java`, `.ts`, `.js`, `.tf`, `.sh`, `.sql`, `.html`, and `.css`, including tests but not `.txt`, `.md`, `.yml`, or `.json`. The player avoids repeating the same winner when both stories are available. If GitHub withholds a human PR's file list, the distinct-file count and file/code-only rankings are unavailable, not zero.
- **Rhythm and busiest days:** Group openings by **Europe/London** month, weekday, hour, or date. After hours means opened at or after 19:00 or before 06:00; Friday afternoon means merged on a Friday at or after 15:00. The team's busiest day goes to the earliest date in a tie. Everyone matching the individual single-day record is shown, ranked by how many times they hit it.
- **Newcomers:** Human authors in the cohort who had no PR created before the selected year and merged into a requested repo's current default branch. The slide uses their earliest qualifying PR in the year, not their first contribution to GitHub. Newcomer data is unavailable above 150 distinct authors.

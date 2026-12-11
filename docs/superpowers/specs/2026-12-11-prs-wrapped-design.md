# PRS Wrapped – design

A "Spotify Wrapped"-style story deck summarising a year of pull requests into `main`
for `communitiesuk/prsdb-webapp` and `communitiesuk/prsdb-infra`.

## Architecture

- **Static site, no build step.** `index.html`, `assets/styles.css`, `assets/app.js`.
  Hosted on GitHub Pages from `main` (root).
- **Data is generated once and committed.** `scripts/fetch.mjs` (Node 20, uses `gh api graphql`)
  downloads raw PR data to `data/raw/<year>/<repo>.json` (git-ignored cache), and
  `scripts/compute.mjs` turns it into `data/<year>.json`. `data/index.json` lists available years.
- **Year-aware.** `node scripts/build-data.mjs --year 2027` regenerates for another year.
  The site loads `?year=YYYY` or the latest year in `data/index.json`, and every slide shows the year.

## PR selection

PRs whose base is `main`, **created** in the calendar year and **merged** (any time up to fetch).
Bot authors (GraphQL `Bot` type, or login ending `[bot]`) are excluded from all stats except the
"robots" slide and the repo split.

## Definitions

| Stat | Definition |
|---|---|
| Lines added / deleted | Sum of PR `additions` / `deletions` |
| Biggest / smallest PR | Biggest: `additions + deletions`, ties broken by characters changed. Smallest: fewest characters actually changed (per changed-line pair, common prefix/suffix stripped), ties shown as joint winners; PRs with 0 line changes ignored |
| Longest / shortest PR | `mergedAt - createdAt` |
| Most PRs raised | Count of PRs by author |
| Review comments | Inline review comments (`reviews.comments`) on the PR, excluding the PR author's own |
| Most reviews | Distinct PRs a person submitted a review on (not their own PRs) |
| Most review comments | Inline review comments written by a person on others' PRs |
| Most-discussed PR | Most review comments (as above) |
| Ticket with most PRs | `PDJB-\d+` in title (case-insensitive), most distinct PRs |
| Title words | Words appearing in the most distinct PR titles, stop-words and ticket ids removed |
| Most edited file (edits) | Number of PRs touching the path |
| Most edited file (lines) | Sum of additions + deletions on the path |

## Slides

Intro → total PRs (+ monthly rhythm) → lines added/deleted → biggest/smallest → longest/shortest
→ fastest merge & Friday merges → busiest weekday/hour → top authors → review comments total
→ top reviewer / top commenter → review buddies → most-discussed PR → ticket with most PRs
→ title word cloud → most edited file (edits) → most edited file (lines) → newcomers
→ webapp vs infra → robots → summary card.

## Player

Full-screen, mobile-first; progress bars, tap left/right, arrow keys, swipe, hold/space to pause,
auto-advance (~8s). Each slide has its own gradient and entrance animations (count-ups, racing
bars, floating words, confetti). Respects `prefers-reduced-motion`.

## Testing

`node --test` unit tests for the pure computation functions in `scripts/compute.mjs`
using small fixtures. Manual visual check of the site in a browser.

# Wrap data providers

GitHub is the only implemented provider. A provider acquires host data; the
stats code (`compute.mjs`) and the player never call host APIs. A future host
such as GitLab should implement this interface for `buildWrap` rather than
adding host-specific cases to stats or the player.

## GitHub interface

Use one `createClient()` per wrap so all calls share that wrap's request budget.

| Export | Contract |
| --- | --- |
| `name` | `'github'` |
| `resolveRepo(client, ref)` | Accepts `owner/name`; returns `{ fullName, defaultBranch, public, webUrl }`, or `null` if missing or inaccessible. Aliases can resolve to a different canonical name. `public` is true only with explicit public visibility and `private: false`. |
| `countCohort(client, repo, year)` | GraphQL search count without fetching PR nodes. |
| `fetchCohort(client, repo, year, { log } = {})` | All cohort PRs as `RawPR[]`. Searches by month, bisects windows above the search cap, and rejects incomplete or inconsistent pages instead of returning a partial cohort. |
| `fetchVeterans(client, repos, year, logins, { max = 150 } = {})` | Distinct logins with a PR created before the year and merged into a requested default branch, or `null` above the lookup limit. Incomplete searches fail rather than classifying authors as newcomers. |
| `fetchDiff(client, fullName, number)` | Diff text for a positive PR number at a verified public canonical GitHub path. Redirects are refused; callers must still recheck public availability before using cached data or publishing. |
| `avatarUrl(login)`, `profileUrl(login)` | GitHub URLs with the login encoded as one path segment. |

Cohort and veteran lookups require resolved, public repository objects. The
provider checks the identity and visibility of repository data before using it
and checks returned PRs against the exact default branch. Simple names use an
unquoted `base:` qualifier; other safe names are quoted (e.g.
`base:"release+stable"`). Names containing a double quote are unsupported
even if valid Git refs: the provider does not attempt to escape them in search
syntax. Backslashes, whitespace, and control characters are also rejected
before searching.

## Cohort and data shape

A wrap covers PRs **created** during the calendar year in UTC and merged into
the repository's default branch. The merge can happen after the year ends.
Bot PRs are included in fetched data but excluded from people stats.

```text
RawPR {
  repo, number, title, url, createdAt, mergedAt, additions, deletions, changedFiles,
  author: { login, isBot } | null,
  files: [{ path, additions, deletions }] | null,
  reviews: [{ author: { login, isBot } | null, state, submittedAt, comments: { totalCount } }]
}
```

`files: null` means GitHub explicitly withheld the file list (for example, on
a very large PR); it is not equivalent to an empty list. If any human PR has
a withheld list, compute reports `distinctFiles: null` and returns empty arrays
for the file and code-only PR rankings. Other stats are unaffected. No other
API fields are included in `RawPR`.

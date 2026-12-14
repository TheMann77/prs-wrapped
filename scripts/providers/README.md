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
| `resolveRepo(client, ref)` | Accepts `owner/name`; returns `{ fullName, repositoryId, defaultBranch, public, webUrl }`, or `null` if missing or inaccessible. Aliases can resolve to a different canonical name. Public repos require explicit public visibility, `private: false`, and a valid REST `node_id` (the GraphQL `id`). Nonpublic resolutions have `repositoryId: null`. |
| `countCohort(client, repo, year)` | Count of qualifying PRs without file or review hydration. |
| `fetchCohort(client, repo, year, { log } = {})` | All cohort PRs as `RawPR[]`; rejects incomplete or inconsistent pages instead of returning a partial cohort. |
| `fetchVeterans(client, repos, year, logins, { max = 150 } = {})` | Logins with a PR created before the year and merged into a requested default branch, or `null` if classification cannot be verified. |
| `fetchDiff(client, fullName, number, { expectedRepo } = {})` | Diff text for a positive PR number at a verified public canonical GitHub path. When supplied, `expectedRepo` also binds the read to the resolved ID and default branch. Redirects are refused; callers must still recheck source identity and visibility before using cached data or publishing. |
| `avatarUrl(login)`, `profileUrl(login)` | GitHub URLs with the login encoded as one path segment. |

Cohort and veteran lookups require resolved, public repository objects. The
provider checks the canonical name, immutable ID and visibility of GraphQL
repository data before using it, including search result nodes and follow-up
pages. It also checks returned PRs against the exact default branch. The local
CLI uses GitHub Search, breaking the cohort into month windows and bisecting
windows above the search cap. Simple branch names use an unquoted `base:`
qualifier; other safe names are quoted (e.g.
`base:"release+stable"`). Names containing a double quote are unsupported
even if valid Git refs: the provider does not attempt to escape them in search
syntax. Backslashes, whitespace, and control characters are also rejected
before searching.

### Hosted lookup

The Actions processor uses the same `github` provider name and provenance,
but bypasses Search. Hosted read-only runs `49306764042` and `49306970972`
showed that the installation token can verify public repositories and read
their PR connections and detail nodes even when both Search APIs return zero.
No new credential is needed.

Preflight and cohort fetch share an in-memory index per client, source, and
year. It walks merged PRs on the resolved default branch in descending
creation order, stopping once it passes the start of the UTC year or reaches
the end. A missing default branch ref is accepted only when GitHub explicitly
reports `isEmpty: true` and zero PRs for the verified public repository ID.
The direct connection's filtered `totalCount` must agree across pages and is
rechecked after a multi-page scan and after in-year detail hydration. Count
drift or inconsistent pagination fails the build; the count is a consistency
check, not a snapshot of PR membership. A historical year in a very busy repo
can exceed the 50-page scan limit before its cohort can be counted. The hosted
4,000-PR total and the existing GraphQL, diff, and time caps still apply.

Veteran lookup uses only earlier authors already verified by completed index
scans, spending no API calls or retry time. If any requested login is unproven
and older history is incomplete or has unattributed PRs, newcomer stats are
unavailable. The local CLI's Search-based lookup is unchanged.

## Source provenance and reuse

`buildWrap` deduplicates aliases only when the case-insensitive canonical name,
immutable ID and default branch all match. Its versioned local cohort cache is
scoped to the provider, year, and those source values; pre-identity caches are
not reused. The build rechecks public identity and branch before reading cached
cohorts, around diff reads, and before returning publishable stats.

New wraps keep `meta.repos` and add
`meta.sources: [{ fullName, repositoryId, defaultBranch }]`. These entries only
contain allowlisted public source provenance, not REST responses. Task 9 must
require an exact source-set match (case-insensitive canonical names, exact IDs
and branches, same provider and year) against revalidated public sources before
reusing either a same-ID or sibling wrap; the current name-only `findReusable`
helper does not verify provenance. A wrap without complete provenance, including
the migrated PRS snapshot, remains readable at its existing link but is not
reusable. Rebuild it on request rather than assigning today's IDs to historical
content.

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

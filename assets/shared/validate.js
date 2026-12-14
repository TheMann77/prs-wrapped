// Shared by the browser create page and the Node request processor.
export const NAME_RE = /^[\p{L}\p{N} &'._-]{1,30}$/u;
export const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
export const MAX_REPOS = 5;
export const MIN_YEAR = 2008;

const REPO_FORMAT_ERROR = 'Enter a GitHub repository in owner/name form or as a GitHub URL.';
const PROVIDER_PREFIX_RE = /^(?!https?:)[a-z][a-z0-9+.-]*:[a-z0-9._-]+(?:\/[a-z0-9._-]+)+$/i;
const GITHUB_URL_RE = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#]+\/[^/?#]+)/i;
const INVALID_URL_CHAR_RE = /[\s\\\u0000-\u001f\u007f]/;
const GIT_SUFFIX_RE = /\.git$/i;

export function normaliseRepoRef(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (PROVIDER_PREFIX_RE.test(text)) {
    return { error: 'Repository provider prefixes are not supported yet; use GitHub owner/name.' };
  }

  // Match the literal path so URL resolution cannot erase dot segments.
  const url = text.match(GITHUB_URL_RE);
  if (url && INVALID_URL_CHAR_RE.test(text)) return { error: REPO_FORMAT_ERROR };

  const ref = (url ? url[1] : text).replace(GIT_SUFFIX_RE, '');
  if (!REPO_RE.test(ref) || /\/\.{1,2}$/.test(ref) || GIT_SUFFIX_RE.test(ref)) {
    return { error: REPO_FORMAT_ERROR };
  }
  return { ref };
}

export function validateRequest({ name, repos, year }, now = new Date()) {
  const errors = [];
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!NAME_RE.test(cleanName)) errors.push("Wrap name must be 1–30 letters, numbers, spaces or & ' . _ -");

  const seen = new Set();
  const refs = [];
  for (const repo of Array.isArray(repos) ? repos : []) {
    if (repo == null || (typeof repo === 'string' && !repo.trim())) continue;
    const result = normaliseRepoRef(repo);
    if (result.error) {
      errors.push(result.error);
      continue;
    }
    const key = result.ref.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(result.ref);
  }
  if (refs.length < 1 || refs.length > MAX_REPOS) errors.push(`Choose between 1 and ${MAX_REPOS} repositories.`);

  const yearText = typeof year === 'string' ? year.trim() : '';
  const y = /^\d{4}$/.test(yearText) ? Number(yearText) : year;
  const maxYear = now.getUTCFullYear();
  if (!(Number.isInteger(y) && y >= MIN_YEAR && y <= maxYear)) {
    errors.push(`Year must be between ${MIN_YEAR} and ${maxYear}.`);
  }

  if (errors.length) return { ok: false, errors, value: null };
  return { ok: true, errors, value: { name: cleanName, repos: refs, year: y } };
}

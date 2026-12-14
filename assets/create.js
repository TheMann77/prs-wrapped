import { MAX_REPOS, MIN_YEAR, REPO_RE, validateRequest } from './shared/validate.js';

export function prepareIssueRequest(config) {
  const { siteRepo, siteUrl } = config ?? {};
  if (typeof siteRepo !== 'string' || siteRepo !== siteRepo.trim()
    || !REPO_RE.test(siteRepo) || /\/\.{1,2}$/.test(siteRepo)) {
    throw new Error('Invalid site configuration.');
  }
  const [owner, repo] = siteRepo.toLowerCase().split('/');
  const expectedSite = `https://${owner}.github.io/${repo === `${owner}.github.io` ? '' : `${repo}/`}`;
  if (siteUrl !== expectedSite) throw new Error('Invalid site configuration.');

  const issuePage = `https://github.com/${siteRepo}/issues/new`;
  return (request, now) => {
    const { ok, value, errors } = validateRequest(request, now);
    if (!ok) return { url: null, errors };

    const url = new URL(issuePage);
    url.search = new URLSearchParams({
      template: 'wrap.yml',
      title: 'Wrap request',
      name: value.name,
      repos: value.repos.join('\n'),
      year: String(value.year),
    });
    return { url, errors };
  };
}

let issueRequest;
function loadIssueRequest() {
  issueRequest ??= fetch(new URL('../site.config.json', import.meta.url), {
    mode: 'same-origin',
    redirect: 'error',
  }).then((response) => {
    if (!response.ok) throw new Error('Could not load site configuration.');
    return response.json();
  }).then(prepareIssueRequest).catch(() => null);
  return issueRequest;
}

const repoRow = `
  <div class="repo-row">
    <label><span></span><input name="repo" placeholder="owner/name" autocomplete="off" spellcheck="false" aria-describedby="create-repo-help"></label>
    <button type="button" class="icon-btn remove">✕</button>
  </div>`;

export async function initCreate(root) {
  const buildIssue = await loadIssueRequest();
  const year = new Date().getUTCFullYear();
  root.innerHTML = `
    <section class="create-copy">
      <div class="kicker">Year in review</div>
      <h1 class="h1">GitHub <em>Wrapped</em></h1>
      <p class="p lede">See your team's year in pull requests. Pick up to ${MAX_REPOS} public repositories and get an animated wrap you can share.</p>
      <form class="card create-form" novalidate>
        <label>Wrap name<input name="name" placeholder="My team" required autocomplete="off"></label>
        <fieldset>
          <legend>Repositories</legend>
          <p id="create-repo-help" class="small">Enter 1–${MAX_REPOS} public repositories as <code>owner/name</code> or a GitHub repository URL.</p>
          <div class="repos">${repoRow}</div>
          <button type="button" class="btn ghost add-repo">+ Add repo</button>
        </fieldset>
        <label>Year<input name="year" type="number" min="${MIN_YEAR}" max="${year}" value="${year}" required></label>
        <ul class="errors" aria-label="Request errors" tabindex="-1" hidden></ul>
        <div>
          <button class="btn" type="submit" aria-describedby="create-open-help"${buildIssue ? '' : ' disabled'}>Request my wrap 🎁</button>
          <p class="create-config-error" role="alert"${buildIssue ? ' hidden' : ''}>The GitHub request link is unavailable because the site configuration could not be loaded or verified. Reload the page to try again.</p>
          <p class="create-status small" role="status"></p>
          <a class="fallback-link" target="_blank" rel="noopener noreferrer" hidden>Open the prefilled GitHub issue (new tab)</a>
        </div>
      </form>
      <ol class="how small">
        <li id="create-open-help">Review the prefilled issue in a new tab. You'll need to be signed in to GitHub.</li>
        <li>Choose <strong>Submit new issue</strong> on GitHub. Nothing is submitted from this page.</li>
        <li>A bot comments with your shareable link, usually within 15 minutes. It can take longer when busy.</li>
      </ol>
      <p class="small fine">Public repositories only. Counts PRs created in the selected year and merged into each repository's default branch. Your request and wrap are public; anyone with the link can see the wrap. Most accounts can submit up to 3 requests per 24 hours.</p>
    </section>
    <aside class="phone" aria-label="Example wrap"><iframe src="?w=demo&amp;embed" title="Example wrap" loading="lazy"></iframe></aside>`;

  const form = root.querySelector('form');
  const repos = form.querySelector('.repos');
  const add = form.querySelector('.add-repo');
  const errors = form.querySelector('.errors');
  const status = form.querySelector('.create-status');
  const fallback = form.querySelector('.fallback-link');

  function syncRows() {
    const rows = [...repos.children];
    add.disabled = rows.length >= MAX_REPOS;
    rows.forEach((row, index) => {
      const label = `Repository ${index + 1}`;
      row.querySelector('span').textContent = label;
      const remove = row.querySelector('.remove');
      remove.setAttribute('aria-label', `Remove ${label.toLowerCase()}`);
      remove.hidden = rows.length === 1;
    });
  }

  function clearFeedback() {
    errors.hidden = true;
    errors.replaceChildren();
    status.textContent = '';
    fallback.hidden = true;
    fallback.removeAttribute('href');
  }

  add.addEventListener('click', () => {
    if (repos.children.length >= MAX_REPOS) return;
    clearFeedback();
    repos.insertAdjacentHTML('beforeend', repoRow);
    syncRows();
    repos.lastElementChild.querySelector('input').focus();
  });
  repos.addEventListener('click', (event) => {
    const row = event.target.closest('.remove')?.closest('.repo-row');
    if (!row || repos.children.length === 1) return;
    const next = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    clearFeedback();
    syncRows();
    next.querySelector('input').focus();
  });
  form.addEventListener('input', clearFeedback);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearFeedback();
    if (!buildIssue) return;

    const data = new FormData(form);
    const result = buildIssue({ name: data.get('name'), repos: data.getAll('repo'), year: data.get('year') });
    if (!result.url) {
      errors.replaceChildren(...result.errors.map((message) =>
        Object.assign(root.ownerDocument.createElement('li'), { textContent: message })));
      errors.hidden = false;
      errors.focus();
      return;
    }

    fallback.href = result.url.href;
    fallback.hidden = false;
    status.textContent = 'Review and submit the issue on GitHub. If a new tab did not open, use this link:';
    window.open(result.url.href, '_blank', 'noopener,noreferrer');
  });
  syncRows();
}

// Recent desktop builds, under the newest release. The curated release lines and
// their anchors stay usable without this feed.
(async () => {
  const root = document.getElementById('desktop-builds');
  const list = document.getElementById('desktop-builds-list');
  const response = await fetch('/release.json');
  if (!response.ok) return;
  const { builds } = await response.json();
  if (!builds?.length) return;
  const github = 'https://github.com/nekko-labs/nekko-agent/';
  function add(parent, tag, text, className) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    parent.append(el);
    return el;
  }
  for (const build of builds) {
    const item = add(list, 'li', '');
    item.dataset.channel = build.nightly ? 'nightly' : 'stable';
    const name = add(item, 'div', '');
    add(name, 'span', build.version.replace(/^v/, ''), 'build-version');
    const day = new Date(build.date + 'T00:00:00Z').toLocaleDateString(document.documentElement.lang || 'en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    add(name, 'span', (build.nightly ? 'Nightly' : 'Stable') + ' · ' + day, 'build-meta');
    const body = add(item, 'div', '', 'build-body');
    for (const { title, pr } of build.changes) {
      const line = add(body, 'p', title + ' ', 'build-changes');
      add(line, 'a', '#' + pr).href = github + 'pull/' + pr;
    }
    const more = (build.total ?? build.changes.length) - build.changes.length;
    const link = add(add(body, 'p', '', 'build-more'), 'a', more > 0 ? 'And ' + more + ' more ↗' : 'Release notes ↗');
    link.href = github + 'releases/tag/' + build.version;
    link.rel = 'noopener';
  }
  root.hidden = false;
})().catch(() => {});

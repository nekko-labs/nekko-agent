// Keep the curated release lines and their anchors usable without this feed.
(async () => {
  const root = document.getElementById('desktop-builds');
  const response = await fetch('/release.json');
  if (!response.ok) return;
  const { builds } = await response.json();
  if (!builds?.length) return;
  const github = 'https://github.com/nekko-labs/nekko-agent/';
  function add(parent, tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  }
  for (const build of builds) {
    const details = add(root, 'details', '');
    const label = build.nightly ? 'Nightly' : 'Stable';
    add(details, 'summary', build.version + ' · ' + label + ' · ' + build.date);
    if (build.changes.length) {
      const list = add(details, 'ul', '');
      for (const { title, pr } of build.changes) {
        const item = add(list, 'li', title + ' ');
        add(item, 'a', '#' + pr).href = github + 'pull/' + pr;
      }
    }
    add(details, 'a', 'Full release notes ↗').href = github + 'releases/tag/' + build.version;
  }
  root.firstElementChild.open = true;
  root.hidden = false;
})().catch(() => {});

---
title: "Website search ranking and video indexing (2026-12-04)"
area: brand
---

# Website search ranking and video indexing (2026-12-04)

`[implemented; website tests pass; verified by rendering the pages headless in both looks and in Japanese. Search ranking and Google's video indexing are unverified until Google recrawls]`

**Intent.** Someone who searches for "nekko agent", a misspelling such as "neko agent" or "nekoagent", or a category term such as "local AI" should find nekkoagent.com, and the product video should be eligible for Google's video results. On 2026-12-04 a search for "nekko agent" showed nekkolabs.com above nekkoagent.com, and Search Console reported the homepage video as "No video indexed: video isn't on a watch page", because the homepage plays it as supplementary content.

**What the site does**

- **The homepage says "local AI" where search engines weigh it.** The title is "Nekko Agent | Private local AI and fastest model server", the description opens with "free, open-source local AI agent and model server", the eyebrow reads "LOCAL AI ON YOUR COMPUTER", the tagline is "The personal, local AI agent you can trust.", and the model-server section is "Local AI with your own model server, built in". The H1 stays "Nekko Agent".
- **Structured data names the brand and its spellings.** The `WebSite` and `SoftwareApplication` JSON-LD list `Nekko`, `Neko Agent`, `NekoAgent` and `Nekko AI` as alternate names, the app carries `keywords`, an `image` and a `screenshot`, and the app keeps its free Offer without a review or aggregate rating. The homepage and watch page identify the same publisher: `Nekko Labs` (`https://nekkolabs.com/#organization`), with canonical URL `https://nekkolabs.com/` and logo `https://nekkolabs.com/icon-512.png`. Generated docs reference that ID without defining a separate organization.
- **A watch page at `/video`.** The hero intro video (`media/hero-v2-light.mp4`, about 34 seconds) is the main content of its own page, with a static `src` and `poster` in the HTML so crawlers see it, a `VideoObject` (name, description, both posters as thumbnails, upload date, duration, content URL, publisher), a short written account of what the video shows, and the same benchmark caveats as the homepage. The Dark look swaps to the dark cut after load; crawlers and the White look keep the light one.
- **Discoverable.** `/video` is in `sitemap.xml` with a video sitemap entry, in `llms.txt`, linked from the hero caption ("Watch the full video") and from the homepage footer. It is translated with the other public pages (`sourcePages`), so `/l/ja/video` exists and carries hreflang links back to English.

**Acceptance**

- `/video` returns the page with one playable video, valid JSON-LD and a canonical of `https://nekkoagent.com/video`.
- Google's URL Inspection for `/video` reports the video as indexed once crawled. The homepage keeps reporting "not on a watch page"; that is expected and harmless.
- The raw homepage and watch-page JSON-LD agree on the publisher and keep the existing app and video IDs.
- `node scripts/build-docs.mjs --check` passes with the video entry in the sitemap.

**Finding the npm package (2026-12-25)** `[implemented; search results unverified until the change is live and Google recrawls]`

Someone who searches the web for "npm nekko agent" should reach the npm package or a page that tells them how to install it. On 2026-12-25 Google returned nothing for `site:npmjs.com/package/nekko-agent`, although the package was first published on 2026-10-10. The dash in the name was not the cause: npm's own search listed the package first for "nekko agent" and "nekko-agent". For "nekko-agent npm", Google's top results were the GitHub repository, nekkoagent.com and the docs, and none of them named the package.

- **A page we control answers the search.** `/docs/npm`, "Install Nekko Agent from npm", covers both packages, the supported computers, MCP client setup, updating and removing. It is in the sitemap and `llms.txt`.
- **Our own pages link to the npm page.** The homepage download section, `/docs`, `/docs/cli`, `/docs/npm`, the root README and `CONTRIBUTING.md` link to it, and the app's JSON-LD lists it in `sameAs`.
- **The npm listing names the product.** The description opens with "Nekko Agent", the homepage is nekkoagent.com, and the keywords include `nekko` and `nekko-agent`. npm shows these only after the next release.
- **The package names stay as they are.** `nekko-agent` matches the command, the repository and the search. An alias or a scoped name would split downloads and links between two listings, and would not make Google index either one.

npm decides whether search engines may index a package page. Other maintainers have reported npm sending `X-Robots-Tag: noindex` on theirs. We could not read that header for ours, so whether it applies is unknown.

**Not done here (open)**

- English pages carry no hreflang links to their Japanese versions (only the Japanese pages point back), so Google may ignore the pairing.
- Off-site work that matters more for a young domain than on-page copy: submitting the sitemap and requesting indexing in Search Console and Bing Webmaster Tools, GitHub repository topics, listings and launch posts that link to nekkoagent.com, and a YouTube upload of the video (YouTube is the most reliable route into video results).
- "local AI" and "neko" are crowded terms (LocalAI is an established open-source project with that name, and "neko" is a common word); ranking for them depends mostly on links and time, not on this page.

# Tickets: features missing for other people to use the gallery

Each feature below has a proposed issue title, labels and acceptance criteria.

Out of scope on purpose: a visitor-facing theme switch (themes are the owner's
choice, made in Studio), a feature image at the top of the home page, and
moving this site's own photos out of git.

---

## Release checks

- Run the Studio matrix on Windows and Linux. Verify HEIC conversion on a phone sample using each installed codec.
- Test the S3-compatible adapter with a disposable bucket, including upload failure, replacement, hidden images and cache invalidation.
- Verify the static-host presets on the intended account. Check redirects, caching, 404 status and plan limits.
- Before a public release, review GPS, names, older commits and object storage. A clean deployment cannot remove past copies.

## Remaining features

### Import RAW and WebP files

Labels: `studio`, `pipeline`

**Problem.** `.dng`, `.raf` and `.webp` are refused (`UNSUPPORTED_HINTS` in
`admin/lib/pipeline.mjs`). Photographers who shoot RAW must export JPEGs
first.

**Proposal.** Accept WebP through sharp. For RAW, use the embedded full-size
JPEG preview where there is one (most cameras embed one; `exifr` can extract
it), and say so in the import report. Full RAW development is out of scope.

**Acceptance criteria**
- WebP files import like JPEGs.
- A DNG or RAF with an embedded preview imports. The report says the preview
  was used.
- A RAW file without a usable preview is refused with a clear reason.

### RSS/Atom feed of new photos

Labels: `site`

**Problem.** Visitors can't follow the site for new photos.

**Proposal.** `/feed.xml` (Atom) with the newest photos, one entry per photo
(or per album once album pages exist). Each entry has the image, its title or
caption, and its tags.

**Acceptance criteria**
- The feed validates (W3C feed validator).
- Hidden and rejected photos never appear.
- `Layout.astro` advertises the feed with `<link rel="alternate">`.

### Translatable interface text

Labels: `site`, `studio`, `i18n`

**Problem.** `site.config.mjs` sets the page language and date locale, but the
interface text is English and spread through the pages ("All photos", "Search
across the gallery…", "No date", month names in `all.astro`).

**Proposal.** One strings module per language for the site, chosen by
`site.lang`. Month and day names come from `Intl.DateTimeFormat`, not
hard-coded arrays.

**Acceptance criteria**
- Setting `lang: 'fr'` with a French strings file translates every visible
  string on the site.
- Dates follow `site.locale` everywhere, including `all.astro`'s headings.

## Later

### Ship the site as an Astro theme package

Labels: `site`, `packaging`

**Problem.** The starter is a template: a new site copies the pages, and
fixes made afterwards don't reach it. Studio also loads theme fonts from the
site's `public/fonts` (`/media${font.file}` in
`admin/public/js/views-more.js`), so the fonts can't move into a package as
things stand.

**Proposal.** An Astro integration that injects the routes and reads
`photos.json`, `studio.json` and `site.config.mjs` through virtual modules,
like Starlight. Fonts are served by the integration, and Studio asks the site
for them rather than reading `public/`.

**Acceptance criteria**
- A site made of only config, `public/` photos and `src/data/` builds the
  same `dist` as today's template.
- Upgrading the site's code is a version bump.

### Custom themes without editing themes.css

Labels: `site`, `themes`

**Problem.** Themes are a list in `src/utils/site-themes.mjs` plus CSS blocks
in `src/styles/themes.css`. Adding one means editing both and keeping the
Studio preview values in step with the CSS by hand.

**Proposal.** A theme is a folder (tokens, fonts, optional CSS), registered
in config. Studio's preview values are derived from the tokens.

**Acceptance criteria**
- A theme added in its own folder appears in Settings → Site theme with a
  correct preview, without changes to core files.

### Licence per photo and a download link

Labels: `site`, `studio`

**Problem.** The footer reads "Copyright <name>" for every photo, and there's
no way to offer a full-size download or mark a photo as Creative Commons.

**Proposal.** A licence field per photo (default from `site.config.mjs`),
written to XMP and shown on the photo page. An optional download link for the
full-size JPEG on licensed photos.

**Acceptance criteria**
- The photo page shows the licence with a link to its deed.
- The download link appears only where the licence allows it.

### Video clips

Labels: `pipeline`, `site`

**Problem.** Only still images import. Many people's albums include short
phone clips.

**Proposal.** Import `.mp4`/`.mov` clips up to a size limit, generate a poster
frame and an H.264 web copy with ffmpeg, and play them inline on the photo
page.

**Acceptance criteria**
- A clip appears in the grid with its poster frame and plays on its page.
- Clips count towards Settings → Storage.

### Unlisted albums

Labels: `site`, `studio`

**Problem.** `hidden` keeps a photo off the site entirely. There's no way to
share an album with family without listing it publicly.

**Proposal.** An unlisted flag on albums: their pages build at an
unguessable URL, carry `noindex`, and stay out of the home page, All, tags,
search, the map, the sitemap and the feed. Say clearly that this isn't access
control. For real protection, document Cloudflare Access on the album path.

**Acceptance criteria**
- An unlisted album's photos appear on no listed page and in no index file.
- Studio shows and copies the album's link.

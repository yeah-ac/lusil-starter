# Lusil Studio

A local app for adding photos to a static photo site and curating them. It handles tags, people, places, picks and dates, then publishes by committing to git. Everything runs on your machine. Publishing may push commits or upload to configured object storage. Backup targets can also be remote.

```bash
npm run admin                        # from the site: installs Studio's packages on first run, then starts it
node admin/server.mjs                # project in the current folder → http://127.0.0.1:4322
node admin/server.mjs --root ../site --port 5000 --no-ai
```

In a site checkout, Studio's packages (face detection, similarity, image understanding) are installed into `admin/node_modules`, apart from the site's own. `start.mjs` installs them on the first `npm run admin` or `astro dev`, and again when `admin/package-lock.json` changes. The site's install, which is all Cloudflare Pages runs, doesn't include them.

The app only listens on 127.0.0.1 and has no login. Phone upload opens a second, LAN-only listener; see below.

### URLs

Every place in the app has its own URL, so reloading, Back/Forward, bookmarks and ⌘-click into a new tab all work:

| URL | |
|---|---|
| `/` · `/albums/33` · `/tags/beach` | photos, one album, one tag; add `?filter=untagged`, `?q=…`, `?photo=small/33/a.jpg` (selected), `&large` (large view), `?review` |
| `/people` · `/people/jon` | people, one person |
| `/map` · `/similar` · `/tags` · `/needs-attention` | map (keeps `album`, `tag`, `filter`, `q`), similar shots, tag list, problems |
| `/settings/privacy` | a Settings section (`/settings` opens the last one used) |

Places are history entries. Search, selection and stepping through photos update the current entry. Back closes the large view and review mode. `public/js/router.js` holds the mapping. The server returns the app for any path outside `/api`, `/app`, `/vendor`, `/media`, `/thumb` and `/face`.

### Downloads

Some features need a model or data file that isn't shipped with the app. On first open a setup dialog lists them with their sizes; they can also be fetched later from **Settings → Downloads**, the **Set up** item in the sidebar, or the prompt shown where a feature would appear. Nothing is downloaded until asked, and after each download the follow-up work runs on its own.

| Download | Size | Needed for | After it arrives |
|---|---|---|---|
| Face recognition (face-api.js weights) | 12 MB | People, names on faces | scans every photo for faces |
| Photo similarity (MobileNet v2, TF Hub) | 14 MB | Similar shots, tags from similar photos | indexes every photo |
| Place names (GeoNames cities15000, CC BY 4.0) | 3.4 MB | town and country tags | refreshes suggestions |
| Image understanding (CLIP, Hugging Face), optional | 156 MB | describe-to-search, tags from the image | indexes every photo |

Without any of them, tag suggestions still come from photos taken the same day or nearby. `lib/assets.mjs` lists the downloads; the client gates features by the ids in each entry's `features`.

## Features

| | |
|---|---|
| **Adding photos** | Drag in files or folders, use a file picker, a **watch folder** (any cloud-drive sync folder, a camera card, an inbox) or **phone upload** over Wi-Fi with a QR code. Exact duplicates are skipped, name clashes are renamed, and unreadable files are refused. |
| **Tags** | Autocomplete. **Suggestions** borrow tags from photos taken the same day, nearby, or that look similar, plus city/country from GPS (offline). **From the image** (CLIP, optional): ideas from the picture alone, scored against a ~330-word photo vocabulary (`lib/vocabulary.mjs`) plus your own tags, then mapped onto an existing tag where one means the same (spelling, singular/plural, synonyms — “ocean” → your “sea”) or written in your naming style when new (case, separator, and singular/plural learned from your tags). Also **presets**, rename/merge/delete, and copy/paste metadata (⌘⇧C / ⌘⇧V). |
| **People** | Faces are detected locally (face-api.js) and matched to people. In **People**: review suggested faces (confirm / not this person), choose a cover face, rename, move faces between people, and name groups of unnamed faces at once. |
| **Places** | Map editor with search and "nearby in time", a **Map** view where you drag photos onto the map, and **GPX geotagging** with automatic camera-clock offset detection. |
| **Privacy zones** | Inside a zone (e.g. home), GPS is removed from the published image files and the site shows no location, or one rounded to about 1 km. A check reports any already-published photos that break the rules. |
| **Curation** | Pick / reject / 0–5 stars, a full-screen **Review** mode (P, X, U, 0–5), **Similar shots** (bursts and near-duplicates: keep the best, reject the rest), **hide from site** without deleting, album titles and notes, date editing and time shifting. |
| **Search** | Text search, plus optional **describe-to-search** ("dog on the beach") with a local CLIP model. |
| **Publishing** | Commits exactly the chosen photos and the curated data files, then optionally pushes. Rejected, hidden and name-clash photos are left out by default. If the remote has newer commits (a dependency bot, another computer), yours are replayed on top of them in git's object store and pushed, with no force and no checkout, so uncommitted work is never touched; the local branch then catches up with `reset --keep`, or stays put and says which uncommitted files are in the way. A real clash, or a push that fails, keeps the commit and explains what to do. Needs git 2.40+ (older versions push as before). |
| **Safety nets** | Undo for everything, including undoing changes out of order. XMP sidecars next to originals (tags, caption, rating, GPS, named face regions in MWG format). Backup to a folder or with any command (rclone etc.). |

## How suggestions work

These approaches were measured on the author's library (about 870 photos) by hiding each photo's tags and checking what would have been suggested:

| | Precision | Photos helped |
|---|---|---|
| Tags: similar-looking photos only (the old `auto-tag` script, ≥0.6) | 57% | 8% |
| Tags: same day + nearby + similar (admin), a quarter of the shoot tagged first | 83% | 94% |
| People: the old `auto-tag` script (every person under 0.65 per face) | 11% | — |
| People: admin matcher, whole album held out | ~76–82% | recall ~37% |

The people matcher:
- builds profiles from faces you name, plus photos with exactly one usable face and one person tag;
- also uses photos where the number of faces equals the number of person tags;
- matches each face to at most one person by the mean of their 3 nearest samples, and only when the best match clearly beats the runner-up;
- ignores faces smaller than 5% of the photo.

About a quarter of photos tagged with people have no detectable face (backs of heads, sunglasses, distance), which caps recall. Naming faces in Studio is the biggest remaining improvement.

`src/data/face-index.json` holds face descriptors (biometric data): it's gitignored and stays on your machine. `face-labels.json` holds only the names and boxes you give faces, and stays local by default. Names copied into photo metadata can still be published.

## Running with an Astro site

`admin/astro.mjs` is an Astro integration. Add it to `astro.config.mjs` and `astro dev` starts Studio next to the site (on port 4322, unless a Studio is already running there). It also adds a **Lusil Studio** app to Astro's dev toolbar:
- Open the photo, tag or map you're looking at in Studio.
- See the chosen site theme, and preview the others on the page you're on.

```js
import { existsSync } from 'node:fs';
const studio = existsSync(new URL('./admin/astro.mjs', import.meta.url))
  ? (await import('./admin/astro.mjs')).default()   // options: { port: 4322, start: true }
  : null;
export default defineConfig({ integrations: [studio].filter(Boolean) });
```

Under `astro build` it does nothing, and Astro never ships the dev toolbar, so the production site contains no trace of Studio. The `existsSync` guard keeps the site working if `admin/` is removed. Set `LUSIL_STUDIO=off` to keep the toolbar app but not start Studio. Photo pages mark themselves for the app with a dev-only `data-studio-key` (the photo's key without the leading slash).

## Configuration

Put `lusil.config.mjs` (or `.js` / `.json`) in the project root. Every key is optional, and paths are relative to the project root.

```js
export default {
  publicDir: 'public',               // photo entry paths ("/small/1/a.jpg") resolve against this
  originalsDir: 'public/original',   // one sub-folder per album
  data: {                            // committed: photos, overrides, taxonomy, suggestions, studio, faceLabels
    photos: 'src/data/photos.json',
    overrides: 'src/data/photo-overrides.json',
    taxonomy: 'src/data/tag-taxonomy.json',
    suggestions: 'src/data/tag-suggestions.json',
    studio: 'src/data/studio.json',          // album titles, picks/rejects, ratings, presets
    faceLabels: 'src/data/face-labels.json', // names given to faces (no biometric data)
    faceIndex: 'src/data/face-index.json',   // face descriptors — biometric, keep out of git
    contentIndex: 'src/data/content-index.json',
  },
  localDir: '.lusil',       // machine-local settings, caches and models — gitignore it
  modelsDir: 'models/face-api',
  people: [],                        // person tags until tag-taxonomy.json has a "people" list
  site: { name: 'My photos', url: 'http://localhost:4321', photoUrl: '/photo/{slug}/', themes: [] }, // url: where "View on site" opens
  map: { tiles: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors' },
  geocoder: { search: 'https://nominatim.openstreetmap.org/search' }, // null = no network place search
  albums: { naming: 'number' },      // or 'month' (YYYY-MM)
  locale: 'en-GB',
  ui: { captionHint: '' },           // shown under the caption field
  publish: { extraFiles: [] },
  places: { case: undefined },       // 'lower' | 'title' for suggested place tags; inferred by default
  clip: { model: 'Xenova/clip-vit-base-patch32' },
  // Settings → Storage measures against these (defaults shown: Cloudflare Pages free, GitHub's guidance)
  limits: { deployFiles: 20000, repoBytes: 5 * 1024 ** 3, pagesPerPhoto: 1, otherFiles: null /* tags + 50 */ },
  ideas: { top: 4, minZ: 3 },        // image-only ideas: at most `top`, only concepts ≥ minZ standard deviations above the photo's average
  defaultPipeline: {                 // the built-in pipeline: JPEG width and quality, AVIF quality
    display: { dir: 'public/photography', width: 3200, quality: 90, avif: 68 }, // the full-size version
    thumb: { dir: 'public/small', width: 1200, quality: 60, avif: 55 },
  },
  pipeline: null,                    // a custom adapter, see below
};
```

Settings that belong to one computer, or are sensitive, live in `<localDir>/settings.json` and are edited in **Settings** (Importing, Privacy, Backup, Faces & similarity, Search & places, Downloads). **Settings → Storage** shows the repository size, the deploy's file count against `limits.deployFiles` (and how many more photos fit, from the adapter's outputs per photo), and whether the originals have a backup. That covers privacy zones (they contain home coordinates), watch folders, the backup target and the phone-upload port. `ai.workers` in the config sets the analysis pool size (default: CPU cores − 2, at most 4).

## The image pipeline and the site build

The built-in pipeline (`lib/images.mjs`) makes, for each original, a full-size and a grid-size JPEG with an AVIF copy of each. It writes a photo entry with the EXIF data, a five-colour palette, RGB histograms, a blurred placeholder and the served widths. It needs only sharp, exifr, piexifjs, get-rgba-palette.

The site build runs the same code, so what Studio shows is what the build publishes:

```bash
node admin/build.mjs metadata   # every photo in thumb.dir → photos.json; what `npm run build` runs
node admin/build.mjs images     # resize originals that have no copies yet
node admin/build.mjs            # both
```

`build.mjs` reads the same config file (`defaultPipeline`, `locale`, `data`), leaves out photos whose override says `hidden: true`, and adds new tags to the taxonomy. It matches file extensions in any case (`.JPG` too), so a Linux build includes the same photos as a Mac.

## Pipeline adapters

If your site already has its own build step, supply an adapter instead, so the app produces exactly what your build does.

```js
export default {
  async pipeline({ root, config }) {
    return {
      name: 'my-site',
      key: (rel) => `/small/${rel}`,            // the entry's smallFile for originals/<rel>
      rel: (key) => key.replace(/^\/small\//, ''),
      previewPath: (rel) => `${root}/public/small/${rel}`, // used for previews, faces, similarity
      outputs: (rel) => [/* every file the pipeline creates, absolute paths */],
      processOriginal: async (rel, { force }) => {},       // make the derived files
      describe: async (rel, { overrides }) => ({ /* photo entry, overrides spread on top */ }),
      formatDate: (date) => ({ date: '…', time: '…' }),   // optional
    };
  },
};
```

A photo entry needs:
- `id` (`album/name`), `slug`, `smallFile` and `file`;
- `CreateDate` (ISO), `date` and `time`;
- `Keywords`, `ImageDescription`, `latitude` and `longitude`;
- `ExifImageWidth` and `ExifImageHeight`.

`Make`, `Model`, `ISO`, `FNumber`, `ExposureTime`, `FocalLength` and `colors` are optional.

Edits are stored in the overrides file and must be spread over the entry by your build. A build should also skip entries where `hidden` is true.

## Data and privacy

- **Committed:** photo overrides, taxonomy and `studio.json`. Review names and edits even for excluded images. `photos.json` is committed too unless your `.gitignore` excludes it, which is right for sites that rebuild it at build time.
- **Never commit:** `face-index.json`, which holds 128-number face descriptors (biometric data), and the `localDir`.
- **Network use:** map tiles, and place search unless `geocoder` is null. The optional one-time downloads above, only when asked. Publishing and backup use the destinations you configure.

## Requirements

Use the Node version from the site’s `.node-version` and Git 2.40+ for publishing. Studio runs MobileNet and face analysis with TensorFlow.js and WebAssembly. Models are read from disk after download. Studio uses its own lockfile and `npm ci`. CI exercises import, metadata, duplicate detection, object staging and local Git publication on macOS, Windows and Linux.

For HEIC and HEIF imports, Studio tries sharp, macOS sips, then ImageMagick with HEIC support. Keep the original and the converted JPEG together. Use JPEG or PNG if no decoder is installed.

## Package entry points

The npm package `@lusil/studio` exposes the `lusil-studio` and `lusil-studio-build` commands, plus `@lusil/studio/astro`, `@lusil/studio/config` and `@lusil/studio/pipeline`. The starter includes the source so a site build only needs the image dependencies.

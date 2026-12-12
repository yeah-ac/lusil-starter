# My photography

An Astro gallery with [Lusil Studio](https://lusil.yeah.ac/docs/) for importing and organising photographs locally.

Use Node.js 24 and Git. Run these commands in your own copy of this template.

```sh
npm install
npm run setup
npm run dev
```

Open the gallery URL printed by Astro and click **Open Studio** in the header to import a JPEG in a new tab. The button appears only during development. Edit `site.config.mjs` to change the title, theme and public address.

## Publish

Run `npm run build` and inspect the result with `npm run preview`. Deploy only `dist/`. Keep the repository private if it contains personal metadata. Review captions, names and locations before sharing. Back up originals separately.

Commit the lockfile created by npm. To update Studio, run `npm install --save-exact @lusil/studio@latest` and check the build before deploying.

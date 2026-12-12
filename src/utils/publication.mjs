// Studio identifies photos by their local thumbnail path, even when a CDN
// serves the public files. Filter before replacing any paths.
export function visiblePhotos(entries, studio) {
  return entries.filter(p => !p.hidden && studio.flags?.[p.smallFile] !== 'reject');
}

export function publicPhoto(photo, site) {
  const result = { ...photo };
  if (site.showLocations === false) {
    result.latitude = '';
    result.longitude = '';
  }
  if (site.imageBaseUrl) {
    const base = new URL(site.imageBaseUrl);
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
      throw new Error('imageBaseUrl must be a public HTTPS address without credentials or query parameters.');
    }
    for (const field of ['file', 'smallFile', 'avif', 'smallAvif']) {
      if (photo[field]?.startsWith('/')) {
        result[field] = base.href.replace(/\/$/, '') + photo[field];
      }
    }
    result.localKey = photo.smallFile;
  }
  return result;
}

import { photos } from '../utils/data';

export const prerender = true;

function listTags(photo) {
  if (Array.isArray(photo.Keywords)) return photo.Keywords;
  if (photo.Keywords) return [photo.Keywords];
  return [];
}

function titleForPhoto(photo) {
  return photo.ImageDescription || photo.slug || 'Untitled photo';
}

export function GET() {
  const payload = photos.map((photo) => ({
    slug: photo.slug,
    href: `/photo/${photo.slug}/`,
    title: titleForPhoto(photo),
    description: photo.ImageDescription || '',
    date: photo.date || '',
    tags: listTags(photo),
    camera: [photo.Make, photo.Model].filter(Boolean).join(' '),
    thumb: photo.smallFile,
    thumbAvif: photo.smallAvif || '',
    lqip: photo.lqip || '',
    accent: photo.colors?.[0] || '#2a2440',
    width: photo.ExifImageWidth || 1200,
    height: photo.ExifImageHeight || 800,
    ratio: `${photo.ExifImageWidth || 1200} / ${photo.ExifImageHeight || 800}`,
  }));

  return new Response(JSON.stringify(payload), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=600',
    },
  });
}
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * XMP sidecars next to the originals ("IMG_1.jpg" → "IMG_1.jpg.xmp", the
 * digiKam/darktable convention), so tags, captions, ratings, locations and
 * named face regions travel with the files into backups and other photo apps
 * (Lightroom, digiKam, darktable, Apple Photos import, exiftool).
 * The originals themselves are never modified.
 */
const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function gpsCoord(value, pos, neg) {
  const abs = Math.abs(value);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  return `${deg},${min.toFixed(6)}${value >= 0 ? pos : neg}`;
}

/**
 * @param photo { keywords, description, lat, lng, createdAt, rating, flag, width, height }
 * @param people lower-case person names (tags that are people)
 * @param faces [{ box: {x,y,w,h}, person }] named faces
 */
export function buildXmp(photo, { people = new Set(), faces = [] } = {}) {
  const tags = photo.keywords || [];
  const persons = tags.filter((t) => people.has(t.toLowerCase()));
  const rating = photo.flag === 'reject' ? -1 : photo.rating || 0;
  const attrs = [
    `xmp:CreatorTool="Lusil Studio"`,
    `xmp:MetadataDate="${new Date().toISOString()}"`,
    rating ? `xmp:Rating="${rating}"` : '',
    photo.createdAt ? `photoshop:DateCreated="${esc(photo.createdAt)}"` : '',
  ].filter(Boolean).join('\n    ');
  const bag = (items) => `<rdf:Bag>${items.map((t) => `<rdf:li>${esc(t)}</rdf:li>`).join('')}</rdf:Bag>`;
  const parts = [];
  if (tags.length) parts.push(`<dc:subject>${bag(tags)}</dc:subject>`);
  if (photo.description) parts.push(`<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${esc(photo.description)}</rdf:li></rdf:Alt></dc:description>`);
  if (photo.lat != null && photo.lng != null) {
    parts.push(`<exif:GPSLatitude>${gpsCoord(photo.lat, 'N', 'S')}</exif:GPSLatitude>`);
    parts.push(`<exif:GPSLongitude>${gpsCoord(photo.lng, 'E', 'W')}</exif:GPSLongitude>`);
  }
  if (persons.length) parts.push(`<Iptc4xmpExt:PersonInImage>${bag(persons)}</Iptc4xmpExt:PersonInImage>`);
  if (faces.length) {
    const regions = faces.map((f) => `<rdf:li rdf:parseType="Resource">
          <mwg-rs:Name>${esc(f.person)}</mwg-rs:Name>
          <mwg-rs:Type>Face</mwg-rs:Type>
          <mwg-rs:Area stArea:x="${(f.box.x + f.box.w / 2).toFixed(4)}" stArea:y="${(f.box.y + f.box.h / 2).toFixed(4)}" stArea:w="${f.box.w.toFixed(4)}" stArea:h="${f.box.h.toFixed(4)}" stArea:unit="normalized"/>
        </rdf:li>`).join('\n        ');
    parts.push(`<mwg-rs:Regions rdf:parseType="Resource">
      ${photo.width && photo.height ? `<mwg-rs:AppliedToDimensions stDim:w="${photo.width}" stDim:h="${photo.height}" stDim:unit="pixel"/>` : ''}
      <mwg-rs:RegionList><rdf:Bag>
        ${regions}
      </rdf:Bag></mwg-rs:RegionList>
    </mwg-rs:Regions>`);
  }
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Lusil Studio">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"
    xmlns:exif="http://ns.adobe.com/exif/1.0/"
    xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/"
    xmlns:mwg-rs="http://www.metadataworkinggroup.com/schemas/regions/"
    xmlns:stArea="http://ns.adobe.com/xmp/sType/Area#"
    xmlns:stDim="http://ns.adobe.com/xap/1.0/sType/Dimensions#"
    ${attrs}>
   ${parts.join('\n   ')}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
}

/** Writes the sidecar if its content changed (ignoring the timestamp). Returns true if written. */
export function writeSidecar(originalPath, xml) {
  if (!existsSync(originalPath)) return false;
  const path = `${originalPath}.xmp`;
  const strip = (s) => s.replace(/xmp:MetadataDate="[^"]*"/, '');
  if (existsSync(path) && strip(readFileSync(path, 'utf-8')) === strip(xml)) return false;
  writeFileSync(path, xml);
  return true;
}

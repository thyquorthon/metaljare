// Adapter: Instagram "Download your information" JSON export (ZIP) -> RawPost[]
//
// RawPost = {
//   kind: 'post' | 'reel',
//   timestamp: number,            // unix seconds
//   caption: string,              // decoded text
//   media: [{ id, uri, timestamp }] // uri = path inside the ZIP
// }
//
// Only feed posts and reels are read. Stories, archived posts, DMs, likes,
// personal info, etc. are ignored on purpose: they must never reach the site.
import { ZipReader } from '../lib/zip.js';
import { fixMojibake } from '../lib/text.js';

// Export layout has moved over time (content/, your_instagram_activity/content/, .../media/)
const POSTS_FILE = /(^|\/)(content|media)\/posts_\d+\.json$/;
const REELS_FILE = /(^|\/)(content|media)\/reels\.json$/;

export function mediaIdFromUri(uri) {
  return uri.split('/').pop().replace(/\.[^.]+$/, '');
}

function toRawMedia(m) {
  return { id: mediaIdFromUri(m.uri), uri: m.uri, timestamp: m.creation_timestamp };
}

export function parsePostsJson(json) {
  return json
    .filter((p) => Array.isArray(p.media) && p.media.length)
    .map((p) => ({
      kind: 'post',
      // Carousels carry caption/timestamp at post level; single posts on the media item
      timestamp: p.creation_timestamp ?? p.media[0].creation_timestamp,
      caption: fixMojibake(p.title ?? p.media[0].title ?? ''),
      media: p.media.map(toRawMedia),
    }));
}

export function parseReelsJson(json) {
  return (json.ig_reels_media ?? [])
    .filter((r) => Array.isArray(r.media) && r.media.length)
    .map((r) => ({
      kind: 'reel',
      timestamp: r.creation_timestamp ?? r.media[0].creation_timestamp,
      caption: fixMojibake(r.title ?? r.media[0].title ?? ''),
      media: r.media.map(toRawMedia),
    }));
}

export async function extractFromExport(zipPath) {
  const zip = await ZipReader.open(zipPath);
  try {
    const names = zip.entries.map((e) => e.name);
    const postFiles = names.filter((n) => POSTS_FILE.test(n)).sort();
    const reelFiles = names.filter((n) => REELS_FILE.test(n));
    if (!postFiles.length && !reelFiles.length) {
      throw new Error(`No posts_*.json or reels.json found in ${zipPath}. Was the export requested in JSON format?`);
    }

    const posts = [];
    for (const f of postFiles) posts.push(...parsePostsJson(await zip.readJson(f)));
    for (const f of reelFiles) posts.push(...parseReelsJson(await zip.readJson(f)));

    const missing = posts.flatMap((p) => p.media).filter((m) => !zip.has(m.uri));
    if (missing.length) {
      console.warn(`⚠ ${missing.length} media files referenced but not in ZIP (e.g. ${missing[0].uri})`);
    }
    return { posts, files: [...postFiles, ...reelFiles] };
  } finally {
    await zip.close();
  }
}

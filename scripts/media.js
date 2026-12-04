// Copies the original photos/videos of the site's posts from the export ZIP into
// site/media, byte for byte (no resizing or re-encoding). The site scales them with CSS.
import { mkdir, readdir, rename, rm, stat, open } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { ZipReader } from './lib/zip.js';
import { mediaPath } from './transform.js';

const SIGNATURES = {
  '.jpg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  '.mp4': (b) => b.toString('ascii', 4, 8) === 'ftyp',
  '.mov': (b) => b.toString('ascii', 4, 8) === 'ftyp',
  '.m4v': (b) => b.toString('ascii', 4, 8) === 'ftyp',
  '.webm': (b) => b.readUInt32BE(0) === 0x1a45dfa3,
};

async function fileHeader(path) {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(12);
    await fh.read(buf, 0, 12, 0);
    return buf;
  } finally {
    await fh.close();
  }
}

const exists = (path) => stat(path).then((s) => s.size > 0, () => false);

/**
 * Copies the given raw media items that are not in `siteDir` yet, then removes files
 * in siteDir/media no longer referenced by `posts`. Returns counts and warnings.
 */
export async function syncMedia({ zipPath, media, posts, siteDir }) {
  const mediaDir = join(siteDir, 'media');
  await mkdir(mediaDir, { recursive: true });
  const stats = { copied: 0, present: 0, removed: 0, missing: 0 };
  const warnings = [];

  const zip = await ZipReader.open(zipPath);
  try {
    for (const m of media) {
      const target = join(siteDir, mediaPath(m));
      if (await exists(target)) {
        stats.present++;
        continue;
      }
      if (!zip.has(m.uri)) continue; // reported as missing below if a post still needs it
      const tmp = `${target}.part`;
      await zip.pipeTo(m.uri, createWriteStream(tmp));
      const ext = target.slice(target.lastIndexOf('.'));
      if (!SIGNATURES[ext]?.(await fileHeader(tmp))) {
        warnings.push(`${m.uri} is not a real ${ext.slice(1).toUpperCase()} file; browsers may not display it`);
      }
      await rename(tmp, target);
      stats.copied++;
    }
  } finally {
    await zip.close();
  }

  const referenced = new Set(posts.flatMap((p) => p.media.map((m) => m.src.split('/').pop())));
  for (const file of await readdir(mediaDir)) {
    if (!referenced.has(file)) {
      await rm(join(mediaDir, file));
      stats.removed++;
    }
  }
  for (const src of posts.flatMap((p) => p.media.map((m) => m.src))) {
    if (!(await exists(join(siteDir, src)))) {
      stats.missing++;
      warnings.push(`missing media file ${src} (not in this export or earlier ones)`);
    }
  }
  return { stats, warnings };
}

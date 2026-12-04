import { byNewest } from './transform.js';

/**
 * Upserts incoming posts into the existing list by id.
 * Exports may cover only a date range, so posts missing from the export are kept
 * unless `prune` is set (use it only with a full-history export).
 */
export function mergePosts(existing, incoming, { prune = false } = {}) {
  const result = new Map(prune ? [] : existing.map((p) => [p.id, p]));
  const before = new Map(existing.map((p) => [p.id, JSON.stringify(p)]));
  const stats = { added: 0, updated: 0, unchanged: 0, removed: 0 };

  for (const post of incoming) {
    const prev = before.get(post.id);
    if (prev === undefined) stats.added++;
    else if (prev === JSON.stringify(post)) stats.unchanged++;
    else stats.updated++;
    result.set(post.id, post);
  }
  if (prune) stats.removed = existing.filter((p) => !result.has(p.id)).length;

  return { posts: [...result.values()].sort(byNewest), stats };
}

const countBy = (values) => {
  const counts = {};
  for (const v of values) counts[v] = (counts[v] ?? 0) + 1;
  return counts;
};

const ranked = (counts) =>
  Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

/** Facet counts used by the site to build filter controls. */
export function buildFacets(posts) {
  const beers = posts.map((p) => p.beer).filter(Boolean);
  const field = (name) => beers.map((b) => b[name]).filter((v) => v !== undefined);
  const abvs = field('abv');
  return {
    total: posts.length,
    types: countBy(posts.map((p) => p.type)),
    months: Object.fromEntries(Object.entries(countBy(posts.map((p) => p.month))).sort()),
    hashtags: ranked(countBy(posts.flatMap((p) => p.hashtags))),
    beer: {
      total: beers.length,
      breweries: ranked(countBy(field('brewery').flat())),
      styles: ranked(countBy(field('style').flat())),
      countries: ranked(countBy(field('country'))),
      provinces: ranked(countBy(field('province'))),
      ratings: countBy(field('rating')),
      abv: abvs.length ? { min: Math.min(...abvs), max: Math.max(...abvs) } : null,
    },
  };
}

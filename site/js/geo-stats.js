// Pure aggregation for the geography page (no DOM), shared with the unit tests.

/** Lower bounds of the colour classes: 1–2, 3–9, 10–24, 25–49, 50–99, 100+. */
export const THRESHOLDS = [1, 3, 10, 25, 50, 100];

/** Colour class for a beer count: 0 for none, 1…THRESHOLDS.length otherwise. */
export function bucket(count) {
  let level = 0;
  while (level < THRESHOLDS.length && count >= THRESHOLDS[level]) level++;
  return level;
}

/** Legend text of each colour class (index 0 = class 1). */
export const bucketLabels = () => THRESHOLDS.map((min, i) => {
  const next = THRESHOLDS[i + 1];
  if (next === undefined) return `${min}+`;
  return next - 1 === min ? String(min) : `${min}–${next - 1}`;
});

const average = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

function topCounts(values, limit) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}

function stats(posts) {
  const best = posts.reduce((a, b) => (
    !a || b.beer.rating > a.beer.rating || (b.beer.rating === a.beer.rating && b.takenAt > a.takenAt) ? b : a
  ), null);
  return {
    count: posts.length,
    rating: average(posts.map((p) => p.beer.rating)),
    abv: average(posts.map((p) => p.beer.abv)),
    breweries: new Set(posts.flatMap((p) => p.beer.brewery ?? [])).size,
    styles: topCounts(posts.flatMap((p) => p.beer.style ?? []), 3),
    best,
  };
}

/**
 * Groups posts by map area. `valueOf(post)` gives the slug (country or province) and
 * `slugs` maps slugs to map ids; several slugs may share one id (nederland and
 * netherlands). Slugs without a map id get their own group with `id: null`.
 * Sorted by count, most beers first.
 */
export function summarize(posts, valueOf, slugs) {
  const groups = new Map();
  for (const post of posts) {
    const value = valueOf(post);
    if (!value) continue;
    const id = slugs[value] ?? null;
    const key = id ?? `~${value}`;
    if (!groups.has(key)) groups.set(key, { id, values: new Set(), posts: [] });
    const group = groups.get(key);
    group.values.add(value);
    group.posts.push(post);
  }
  return [...groups.values()]
    .map((g) => ({ id: g.id, values: [...g.values].sort(), ...stats(g.posts) }))
    .sort((a, b) => b.count - a.count || a.values[0].localeCompare(b.values[0]));
}

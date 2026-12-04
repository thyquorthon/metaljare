import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, readdir, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, crc32 } from 'node:zlib';

import { fixMojibake } from '../lib/text.js';
import { extractFromExport, parsePostsJson } from '../extract/from-export.js';
import { checkPlaceFields, detectType, extractHashtags, findBeerRow, monthOf, parseBeerRow, toPublished, transformPost } from '../transform.js';
import { mergePosts } from '../merge.js';
import { syncMedia } from '../media.js';
import { encodePath, topoFeatures } from '../lib/geo.js';
import { matchKnown, parseKnownList, rewriteKnownList } from '../known.js';

// Instagram-style escaping: UTF-8 bytes stored as \u00XX code units
const mangle = (s) => Buffer.from(s, 'utf8').toString('latin1');

/** Builds a ZIP in memory (first entry stored, the rest deflated). */
function makeZip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  Object.entries(files).forEach(([name, content], i) => {
    const data = Buffer.from(content);
    const method = i === 0 ? 0 : 8;
    const body = method ? deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc32(data), 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  });
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length / 2, 8);
  eocd.writeUInt16LE(central.length / 2, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

test('fixMojibake decodes Instagram escaping and leaves proper Unicode alone', () => {
  assert.equal(fixMojibake(mangle('Cádiz 🍻 ¡Olé!')), 'Cádiz 🍻 ¡Olé!');
  assert.equal(fixMojibake('Cádiz 🍻'), 'Cádiz 🍻');
  assert.equal(fixMojibake(undefined), '');
});

test('parsePostsJson uses post-level caption/timestamp for carousels', () => {
  const [single, carousel] = parsePostsJson([
    { media: [{ uri: 'media/posts/202001/111.jpg', creation_timestamp: 100, title: mangle('Hola ñ') }] },
    {
      title: 'Carousel caption',
      creation_timestamp: 200,
      media: [
        { uri: 'media/posts/222.heic', creation_timestamp: 199, title: '' },
        { uri: 'media/posts/333.mp4', creation_timestamp: 199, title: '' },
      ],
    },
    { media: [] },
  ]);
  assert.deepEqual(single, {
    kind: 'post', timestamp: 100, caption: 'Hola ñ',
    media: [{ id: '111', uri: 'media/posts/202001/111.jpg', timestamp: 100 }],
  });
  assert.equal(carousel.caption, 'Carousel caption');
  assert.equal(carousel.timestamp, 200);
  assert.deepEqual(carousel.media.map((m) => m.id), ['222', '333']);
});

test('detectType distinguishes reel, carousel, video and image', () => {
  const m = (uri) => ({ id: 'x', uri });
  assert.equal(detectType({ kind: 'reel', media: [m('a.mp4')] }), 'reel');
  assert.equal(detectType({ kind: 'post', media: [m('a.jpg'), m('b.mp4')] }), 'carousel');
  assert.equal(detectType({ kind: 'post', media: [m('a.MP4')] }), 'video');
  assert.equal(detectType({ kind: 'post', media: [m('a.heic')] }), 'image');
});

test('parseBeerRow maps the full 7-item row by position', () => {
  assert.deepEqual(parseBeerRow('§Naparbier §4ever §hazy_ipa §abv_6_1 §7jares §spain §navarra'), {
    beer: {
      brewery: ['naparbier'], name: '4ever', style: ['hazy_ipa'],
      abv: 6.1, rating: 7, country: 'spain', province: 'navarra',
    },
    warnings: [],
    extra: [],
  });
});

test('parseBeerRow handles joined breweries, abv without underscore and no province', () => {
  const { beer, warnings } = parseBeerRow('§engorile + §la_calavera §drunken_donuts §pastry_stout §abv10_4 §8jares §belgium ');
  assert.deepEqual(beer.brewery, ['engorile', 'la_calavera']);
  assert.equal(beer.abv, 10.4);
  assert.equal(beer.country, 'belgium');
  assert.ok(!('province' in beer));
  assert.deepEqual(warnings, []);
  assert.equal(parseBeerRow('§a §b §c §abv_5 §0jares §usa').beer.rating, 0);
});

test('parseBeerRow reads older # rows with prose, extra styles and trailing hashtags', () => {
  const row = 'Great one! #Reptilian #freak_power #imperial_stout #spicy #abv_7_6 #8jares #spain #tarragona #xmas';
  assert.deepEqual(parseBeerRow(row), {
    beer: {
      brewery: ['reptilian'], name: 'freak_power', style: ['imperial_stout', 'spicy'],
      abv: 7.6, rating: 8, country: 'spain', province: 'tarragona',
    },
    warnings: [],
    extra: ['xmas'],
  });
  // province is only taken for Spain; later items are hashtags
  const belgian = parseBeerRow('#chouffe #nice #strong_dark_ale #abv_10 #7jares #belgium #christmasbeer');
  assert.ok(!('province' in belgian.beer));
  assert.deepEqual(belgian.extra, ['christmasbeer']);
  assert.equal(parseBeerRow('#a #b #c #abv_6 _3 #6jare #spain').beer.abv, 6.3);
});

test('parseBeerRow does not shift fields when items are missing or malformed', () => {
  const noRating = parseBeerRow('§viven §chocolate_stout §stout §abv_5_5 §belgium');
  assert.equal(noRating.beer.country, 'belgium');
  assert.ok(!('rating' in noRating.beer));
  assert.deepEqual(noRating.warnings, ['missing rating (Njares)']);

  const noStyle = parseBeerRow('§rispa §imperial_stout §abv_8_5 §8jares §spain §girona');
  assert.deepEqual(noStyle.beer, {
    brewery: ['rispa'], name: 'imperial_stout', style: ['imperial_stout'],
    abv: 8.5, rating: 8, country: 'spain', province: 'girona',
  });
  assert.deepEqual(noStyle.warnings, []);

  const breweryOnly = parseBeerRow('§rispa §abv_8_5 §8jares §spain §girona');
  assert.ok(!('name' in breweryOnly.beer) && !('style' in breweryOnly.beer));
  assert.deepEqual(breweryOnly.warnings, ['missing name, style']);

  const badAbv = parseBeerRow('#basqueland + #eightstate #time_stretch #12_8 #9jares #spain #guipuzcoa');
  assert.equal(badAbv.beer.abv, 12.8);
  assert.deepEqual(badAbv.beer.style, ['time_stretch']);
  assert.deepEqual(badAbv.warnings, ['malformed ABV "12_8" (expected abv_X_Y)']);

  const misplaced = parseBeerRow('#sapporo #premium #lager #abv_4_9 #japan #4jares');
  assert.equal(misplaced.beer.rating, 4);
  assert.equal(misplaced.beer.country, 'japan');
  assert.deepEqual(misplaced.warnings, ['rating (Njares) is not right after the ABV']);

  const ratingFirst = parseBeerRow('#dougalls #fishman #imperial_stout §8jares #abv_10 #spain #cantabria');
  assert.deepEqual(ratingFirst.beer, {
    brewery: ['dougalls'], name: 'fishman', style: ['imperial_stout'],
    abv: 10, rating: 8, country: 'spain', province: 'cantabria',
  });
  assert.deepEqual(ratingFirst.warnings, ['rating (Njares) is not right after the ABV']);
});

test('parseBeerRow applies per-field aliases', () => {
  const aliases = { country: { belgiun: 'belgium' }, province: { bizkaia: 'vizcaya' }, style: { pils: 'pilsner' } };
  assert.equal(parseBeerRow('§a §b §c §abv_4 §7jares §Belgiun', aliases).beer.country, 'belgium');
  assert.equal(parseBeerRow('§a §b §c §abv_4 §7jares §spain §Bizkaia', aliases).beer.province, 'vizcaya');
  assert.deepEqual(parseBeerRow('§a §b §pils §pilsner §abv_4 §7jares §spain', aliases).beer.style, ['pilsner']);
  // the alias only applies to its own field
  assert.equal(parseBeerRow('§belgiun §b §c §abv_4 §7jares §spain', aliases).beer.brewery[0], 'belgiun');
});

test('findBeerRow finds § and # data rows, including rows split over two lines', () => {
  const caption = 'Great beer 🍻\n\n§a §b §c §abv_4 §7jares §spain §barcelona\n\n#beer #cerveza';
  assert.deepEqual(findBeerRow(caption), { row: '§a §b §c §abv_4 §7jares §spain §barcelona', lines: [2, 2] });
  assert.deepEqual(findBeerRow('Text\n\n#founders #kbs #imperial_stout\n#abv_12 #8jares #usa\n\n#beer'), {
    row: '#founders #kbs #imperial_stout #abv_12 #8jares #usa', lines: [2, 3],
  });
  assert.deepEqual(findBeerRow('Text\n#maset #tostada #weissbier\n#dunkel #abv_5_3 #6jares #spain'), {
    row: '#maset #tostada #weissbier #dunkel #abv_5_3 #6jares #spain', lines: [1, 2],
  });
  // a single item before the ABV is not joined with a prose line
  assert.equal(findBeerRow('Nice beer!\n#dunkel #abv_5_3 #6jares #spain').row, '#dunkel #abv_5_3 #6jares #spain');
  assert.equal(findBeerRow('No data here\n#beer #stout #spain'), undefined);
});

test('transformPost keeps data-row items out of the hashtags', () => {
  const post = transformPost({
    kind: 'post', timestamp: 1, media: [{ id: '1', uri: 'a.jpg' }],
    caption: 'Nice\n\n#a #b #c #abv_4 #7jares #belgium #christmasbeer\n\n#beer #cerveza',
  });
  assert.deepEqual(post.hashtags, ['beer', 'cerveza', 'christmasbeer']);
  assert.equal(post.beer.country, 'belgium');
  assert.ok(!('beer' in transformPost({ kind: 'post', timestamp: 1, caption: '#beer', media: [{ id: '1', uri: 'a.jpg' }] })));
});

test('checkPlaceFields flags country/province values used in the wrong field', () => {
  const post = (id, row) => transformPost({ kind: 'post', timestamp: 1, caption: row, media: [{ id, uri: 'a.jpg' }] });
  const posts = [
    post('1', '#a #b #c #abv_5 #6jares #spain #cantabria'),
    post('2', '#a #b #c #abv_5 #6jares #spain #cantabria'),
    post('3', '#a #b #c #abv_5 #6jares #cantabria'),
    post('4', '#a #b #c #abv_5 #6jares #russia'),
    post('5', '#a #b #c #abv_5 #6jares #spain #russia #barcelona'),
  ];
  const found = [];
  checkPlaceFields(posts, ({ post: p, message }) => found.push([p.id, message]));
  assert.deepEqual(found, [
    ['3', 'country "cantabria" looks like a province (missing spain?)'],
    ['5', 'province "russia" looks like a country'],
  ]);
  assert.deepEqual(parseBeerRow('#a #b #c #abv_45 #8jares #spain').warnings, ['ABV 45 looks too high']);
});

test('extractHashtags handles Unicode, case and duplicates', () => {
  assert.deepEqual(extractHashtags('#Beer #ビール #beer #cervezaArtesana, #año2024!'), [
    'beer', 'ビール', 'cervezaartesana', 'año2024',
  ]);
});

test('monthOf uses the site time zone, not UTC', () => {
  const newYearsEve = new Date('2025-12-31T23:30:00Z');
  assert.equal(monthOf(newYearsEve, 'Europe/Madrid'), '2026-01');
  assert.equal(monthOf(newYearsEve, 'UTC'), '2025-12');
});

test('transformPost maps media to the original files (images always .jpg)', () => {
  const post = transformPost({
    kind: 'post', timestamp: 1700000000, caption: ' Video #test ',
    media: [{ id: '42', uri: 'media/posts/42.MP4' }, { id: '43', uri: 'media/posts/202001/43.heic' }],
  });
  assert.equal(post.id, '42');
  assert.equal(post.type, 'carousel');
  assert.equal(post.caption, 'Video #test');
  assert.deepEqual(post.media, [
    { kind: 'video', src: 'media/42.mp4' },
    { kind: 'image', src: 'media/43.jpg' },
  ]);
  assert.ok(!('beer' in post));
});

test('syncMedia copies originals unchanged, skips existing files and removes unused ones', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'igmedia-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
  const zipPath = join(dir, 'export.zip');
  await writeFile(zipPath, makeZip({
    'media/posts/1.webp': jpeg, // JPEG data with a wrong extension, as Instagram does
    'media/posts/2.heic': 'not a jpeg',
    'media/reels/3.mp4': Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(50)]),
  }));
  const siteDir = join(dir, 'site');
  await mkdir(join(siteDir, 'media'), { recursive: true });
  await writeFile(join(siteDir, 'media', 'old.jpg'), 'unused');

  const rawPosts = [
    { kind: 'post', timestamp: 1, caption: '', media: [{ id: '1', uri: 'media/posts/1.webp' }, { id: '2', uri: 'media/posts/2.heic' }] },
    { kind: 'reel', timestamp: 2, caption: '', media: [{ id: '3', uri: 'media/reels/3.mp4' }] },
  ];
  const posts = rawPosts.map((r) => transformPost(r));
  const media = rawPosts.flatMap((r) => r.media);
  const first = await syncMedia({ zipPath, media, posts, siteDir });

  assert.deepEqual(first.stats, { copied: 3, present: 0, removed: 1, missing: 0 });
  assert.deepEqual(await readFile(join(siteDir, 'media', '1.jpg')), jpeg);
  assert.deepEqual(first.warnings, ['media/posts/2.heic is not a real JPG file; browsers may not display it']);
  assert.deepEqual((await readdir(join(siteDir, 'media'))).sort(), ['1.jpg', '2.jpg', '3.mp4']);

  const second = await syncMedia({ zipPath, media, posts, siteDir });
  assert.deepEqual(second.stats, { copied: 0, present: 3, removed: 0, missing: 0 });
});

test('toPublished keeps only beer posts with ABV and rating, without videos', () => {
  const post = (caption, media) => transformPost({ kind: 'post', timestamp: 1, caption, media });
  const img = (id) => ({ id, uri: `media/posts/${id}.jpg` });
  const vid = (id) => ({ id, uri: `media/posts/${id}.mp4` });
  const row = '#a #b #c #abv_5 #7jares #spain #girona';

  const carousel = toPublished(post(row, [img('1'), vid('2'), img('3')]));
  assert.deepEqual(carousel.media.map((m) => m.src), ['media/1.jpg', 'media/3.jpg']);
  assert.equal(carousel.type, 'carousel');
  assert.equal(toPublished(post(row, [img('4'), vid('5')])).type, 'image');

  assert.equal(toPublished(post(row, [vid('6')])), null);
  assert.equal(toPublished(post('#beer #cerveza', [img('7')])), null);
  assert.equal(toPublished(post('#a #b #c #abv_5 #spain', [img('8')])), null);
  assert.equal(toPublished(post('#a #b #c #7jares #spain', [img('9')])), null);
});

test('mergePosts upserts by id and only prunes when asked', () => {
  const p = (id, takenAt, caption = '') => ({ id, takenAt, caption });
  const existing = [p('a', '2024-01-01'), p('b', '2024-02-01')];
  const incoming = [p('b', '2024-02-01', 'edited'), p('c', '2024-03-01')];

  const merged = mergePosts(existing, incoming);
  assert.deepEqual(merged.posts.map((x) => x.id), ['c', 'b', 'a']);
  assert.deepEqual(merged.stats, { added: 1, updated: 1, unchanged: 0, removed: 0 });

  const pruned = mergePosts(existing, incoming, { prune: true });
  assert.deepEqual(pruned.posts.map((x) => x.id), ['c', 'b']);
  assert.equal(pruned.stats.removed, 1);
});

test('extractFromExport reads only feed posts and reels from the ZIP', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'igexport-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const zipPath = join(dir, 'export.zip');
  await writeFile(zipPath, makeZip({
    'media/posts/202401/1.jpg': 'img',
    'your_instagram_activity/media/posts_1.json': JSON.stringify([
      { media: [{ uri: 'media/posts/202401/1.jpg', creation_timestamp: 1, title: mangle('Café') }] },
    ]),
    'your_instagram_activity/media/reels.json': JSON.stringify({
      ig_reels_media: [{ media: [{ uri: 'media/reels/2.mp4', creation_timestamp: 2, title: 'Reel' }] }],
    }),
    'your_instagram_activity/media/archived_posts.json': JSON.stringify({ ig_archived_post_media: [] }),
    'your_instagram_activity/media/stories.json': '{}',
    'your_instagram_activity/messages/inbox/x/message_1.json': '{}',
  }));

  const { posts, files } = await extractFromExport(zipPath);
  assert.deepEqual(files, ['your_instagram_activity/media/posts_1.json', 'your_instagram_activity/media/reels.json']);
  assert.deepEqual(posts.map((p) => [p.kind, p.caption]), [['post', 'Café'], ['reel', 'Reel']]);
});

test('topoFeatures decodes quantized arcs, including reversed ones', () => {
  const topology = {
    transform: { scale: [0.5, 2], translate: [10, 20] },
    arcs: [[[0, 0], [10, 0], [0, 10]], [[10, 10], [-10, 0], [0, -10]]],
    objects: {
      areas: {
        type: 'GeometryCollection',
        geometries: [
          { type: 'Polygon', id: 'a', properties: { name: 'A' }, arcs: [[0, 1]] },
          { type: 'MultiPolygon', id: 'b', arcs: [[[~1, ~0]]] },
        ],
      },
    },
  };
  const [a, b] = topoFeatures(topology, 'areas');
  assert.deepEqual([a.id, a.properties.name, a.geometry.type], ['a', 'A', 'Polygon']);
  assert.deepEqual(a.geometry.coordinates, [[[10, 20], [15, 20], [15, 40], [10, 40], [10, 20]]]);
  assert.deepEqual(b.geometry.coordinates, [[[[10, 20], [10, 40], [15, 40], [15, 20], [10, 20]]]]);
});

test('encodePath writes compact relative paths and drops rings that collapse', () => {
  const geometry = {
    type: 'MultiPolygon',
    coordinates: [
      [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
      [[[50, 50], [50.2, 50], [50.2, 50.2], [50, 50]]],
    ],
  };
  const { d, box, main } = encodePath(geometry, (p) => p);
  assert.equal(d, 'M0 0l10 0 0 10-10 0z');
  assert.deepEqual(box, [0, 0, 10, 10]);
  assert.deepEqual(main, [0, 0, 10, 10]);
});

test('parseKnownList reads brewery,beer,status rows, dot rows, collaborations and flags odd lines', () => {
  const { entries, issues } = parseKnownList([
    'Basqueland,Gran Norte,posted',
    'Alpha.Sant Corneli,missing',
    '4pedres,Sikaru,Eugenia,WIP',
    'Alhambra,posted',
    '',
    'Edge,Pure Decadence,maybe',
  ].join('\r\n'));
  assert.deepEqual(entries.map((e) => [e.line, e.brewery, e.name, e.status]), [
    [1, 'Basqueland', 'Gran Norte', 'posted'],
    [2, 'Alpha', 'Sant Corneli', 'missing'],
    [3, '4pedres', 'Sikaru, Eugenia', 'wip'],
    [4, '', 'Alhambra', 'posted'],
    [6, 'Edge', 'Pure Decadence', 'missing'],
  ]);
  assert.deepEqual(entries[2].readings[0], { breweries: ['4pedres', 'Sikaru'], name: 'Eugenia' });
  assert.deepEqual(issues.map((i) => i.line), [4, 6]);
});

test('matchKnown links posts, lets only exact matches overrule the list status and adds unlisted posts', () => {
  const post = (id, brewery, name) => ({ id, takenAt: `2026-01-0${id}T10:00:00Z`, beer: { brewery, name } });
  const posts = [
    post('1', ['basqueland'], 'gran_norte'),
    post('2', ['4pedres', 'sikaru'], 'eugenia'),
    post('3', ['weihenstephaner'], 'winter_festbier'),
    post('4', ['27_club_brewery'], 'jimi'),
    post('5', ['edge'], 'pure_decadence'),
  ];
  const { entries } = parseKnownList([
    'Basqueland,Gran Norte,missing', // exact: becomes posted
    '4pedres,Sikaru,Eugenia,wip', // collaboration reading
    'Weihenstephaner,Festbier,missing', // only close: stays missing
    '27 Club Brewery,Jimmi,posted', // typo
    'Lervig,Konrads Stout,posted', // no post: stays posted
    'Edge,Other beer,wip',
  ].join('\n'));
  const { items, report } = matchKnown(entries, posts);
  const byName = Object.fromEntries(items.map((i) => [i.name, [i.status, i.posts?.join() ?? '']]));
  assert.deepEqual(byName, {
    'Gran Norte': ['posted', '1'],
    'Sikaru, Eugenia': ['posted', '2'],
    Festbier: ['missing', ''],
    Jimmi: ['posted', '4'],
    'Konrads Stout': ['posted', ''],
    'Other beer': ['wip', ''],
    winter_festbier: ['posted', '3'],
    pure_decadence: ['posted', '5'],
  });
  assert.deepEqual(report.statusChanged.map((r) => r.entry.name), ['Gran Norte', 'Sikaru, Eugenia']);
  assert.deepEqual(report.possible.map((r) => r.post.id), ['3']);
  assert.deepEqual(report.notFound.map((r) => r.entry.name), ['Konrads Stout']);
  assert.deepEqual(report.onlyInstagram.map((r) => r.post.id), ['3', '5']);
});

test('matchKnown prefers the first reading of a collaboration and reports duplicates and shared posts', () => {
  const post = (id, brewery, name) => ({ id, takenAt: `2026-02-0${id}T10:00:00Z`, beer: { brewery, name } });
  const posts = [
    post('1', ['robinsons', 'trooper'], '666'),
    post('2', ['robinsons', 'trooper'], 'trooper'),
    post('3', ['eichbaum', 'steam_brew'], 'wheat_pale_ale'),
    post('4', ['eichbaum', 'hop_rider'], 'wheat_pale_ale'),
    post('5', ['robinsons', 'trooper'], 'fear_of_the_dark'),
    post('6', ['edge'], 'pure_decadence'),
  ];
  const { entries } = parseKnownList([
    'Robinsons,Trooper,666,posted',
    'Robinsons,Trooper,666,posted',
    'Eichbaum,Steam Brew Wheat Pale Ale,posted',
    'Eichbaum,Hop Rider Wheat Pale Ale,posted',
    'Robinsons,Trooper Fear of the Dark,posted',
    'Edge,Pure Decadence 2020,posted',
    'Edge,Pure Decadence BA,posted',
  ].join('\n'));
  const { items, report } = matchKnown(entries, posts);
  const postsOf = (name) => items.find((i) => i.name === name).posts;
  assert.deepEqual(postsOf('Trooper, 666'), ['1'], 'not also the beer called "Trooper"');
  assert.deepEqual([postsOf('Steam Brew Wheat Pale Ale'), postsOf('Hop Rider Wheat Pale Ale')], [['3'], ['4']]);
  assert.deepEqual(postsOf('Trooper Fear of the Dark'), ['5']);
  assert.deepEqual(report.duplicates.map((d) => [d.entry.line, d.first]), [[2, 1]]);
  assert.deepEqual(report.shared.map((s) => [s.post.id, s.entries.map((e) => e.line)]), [['6', [6, 7]]]);
  assert.deepEqual(report.onlyInstagram.map((r) => r.post.id), ['2']);
});

test('rewriteKnownList sorts by brewery and beer, keeps comments on top and sets the given lines to posted', () => {
  const text = [
    'Zywiec,lager,missing',
    '# my list',
    'Ámbar,Export,posted',
    '',
    'Basqueland,Gran Norte,wip',
    'alhambra,Reserva 1925',
    'Ambar,Especial,missing',
    'Weird.Line,Missing',
    '',
  ].join('\r\n');
  assert.equal(rewriteKnownList(text, new Set([5, 6, 8])), [
    '# my list',
    'alhambra,Reserva 1925,posted',
    'Ambar,Especial,missing',
    'Ámbar,Export,posted',
    'Basqueland,Gran Norte,posted',
    'Weird.Line,posted',
    'Zywiec,lager,missing',
    '',
  ].join('\r\n'));
  assert.equal(rewriteKnownList('b,x,posted\na,y,wip'), 'a,y,wip\nb,x,posted', 'no final newline added');
});
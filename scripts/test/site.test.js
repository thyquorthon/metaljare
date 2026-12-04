import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  activeFilterCount, applyFilters, captionText, emptyState, facetCounts, label, monthLabel,
  filterKnown, prepare, ratingCounts, splitMentions, stateFromParams, stateToParams,
  filterPlaces, formatKm, minRatingCounts, placeFacetCounts, placeStateFromParams, placeStateToParams, preparePlaces, visitLabel,
} from '../../site/js/filters.js';
import { bucket, bucketLabels, summarize } from '../../site/js/geo-stats.js';

const post = (id, takenAt, beer, extra = {}) => ({
  id, takenAt, month: takenAt.slice(0, 7), caption: '', hashtags: [], media: [{ kind: 'image', src: `media/${id}.jpg` }],
  beer, ...extra,
});

const posts = prepare([
  post('1', '2026-07-22T17:00:00Z', { brewery: ['basqueland'], name: 'gran_norte', style: ['bitter'], abv: 4.6, rating: 6, country: 'spain', province: 'guipuzcoa' }, { hashtags: ['beer'] }),
  post('2', '2025-01-10T10:00:00Z', { brewery: ['st_bernardus'], name: 'christmas_ale', style: ['quadrupel'], abv: 10, rating: 8, country: 'belgium' }, { caption: 'Una cerveza de Navidad', hashtags: ['beer', 'xmas'] }),
  post('3', '2024-05-01T10:00:00Z', { brewery: ['edge', 'basqueland'], name: 'cadiz', style: ['imperial_stout', 'barrel_aged'], abv: 11, rating: 9, country: 'spain', province: 'barcelona' }),
]);

const ids = (list) => list.map((p) => p.id);
const withState = (changes) => ({ ...emptyState(), ...changes });

test('applyFilters combines facets (OR within, AND across), ranges and dates', () => {
  assert.deepEqual(ids(applyFilters(posts, emptyState())), ['1', '2', '3']);
  assert.deepEqual(ids(applyFilters(posts, withState({ country: ['spain', 'belgium'] }))), ['1', '2', '3']);
  assert.deepEqual(ids(applyFilters(posts, withState({ country: ['spain'], style: ['barrel_aged'] }))), ['3']);
  assert.deepEqual(ids(applyFilters(posts, withState({ brewery: ['basqueland'] }))), ['1', '3']);
  assert.deepEqual(ids(applyFilters(posts, withState({ ratingMin: 8, abvMax: 10 }))), ['2']);
  assert.deepEqual(ids(applyFilters(posts, withState({ from: '2025-01', to: '2025-12' }))), ['2']);
  assert.deepEqual(ids(applyFilters(posts, withState({ q: 'xmas' }))), [], 'hashtags are not searchable');
  assert.deepEqual(stateFromParams('?tag=xmas'), emptyState(), 'hashtag filter is not supported');
});

test('applyFilters text search is accent-insensitive and matches readable names', () => {
  assert.deepEqual(ids(applyFilters(posts, withState({ q: 'Gran Norte' }))), ['1']);
  assert.deepEqual(ids(applyFilters(posts, withState({ q: 'navidad' }))), ['2']);
  assert.deepEqual(ids(applyFilters(posts, withState({ q: 'cádiz' }))), ['3']);
  assert.deepEqual(ids(applyFilters(posts, withState({ q: 'bélgica' }))), ['2']);
  assert.deepEqual(ids(applyFilters(posts, withState({ q: 'stout spain' }))), ['3']);
});

test('applyFilters sorts by date, rating, ABV and name', () => {
  assert.deepEqual(ids(applyFilters(posts, withState({ sort: 'oldest' }))), ['3', '2', '1']);
  assert.deepEqual(ids(applyFilters(posts, withState({ sort: 'rating' }))), ['3', '2', '1']);
  assert.deepEqual(ids(applyFilters(posts, withState({ sort: 'abv' }))), ['3', '2', '1']);
  assert.deepEqual(ids(applyFilters(posts, withState({ sort: 'name' }))), ['3', '2', '1']);
});

test('facetCounts ignores the facet\'s own selection but applies the other filters', () => {
  const state = withState({ country: ['belgium'], ratingMin: 7 });
  assert.deepEqual(facetCounts(posts, state, 'country'), [['belgium', 1], ['spain', 1]]);
  assert.deepEqual(facetCounts(posts, state, 'brewery'), [['st_bernardus', 1]]);
});

test('state round-trips through the URL and ignores invalid values', () => {
  const state = withState({ q: 'stout', brewery: ['edge', 'basqueland'], from: '2024-01', abvMin: 5.5, ratingMax: 9, sort: 'rating' });
  assert.deepEqual(stateFromParams(stateToParams(state).toString()), state);
  assert.equal(stateToParams(emptyState()).toString(), '');
  assert.deepEqual(stateFromParams('?from=2024&abvMin=abc&sort=bogus&ratingMin='), emptyState());
  assert.equal(activeFilterCount(state), 6);
});

test('label turns slugs into display text', () => {
  assert.equal(label('imperial_stout'), 'Imperial Stout');
  assert.equal(label('hazy_ipa'), 'Hazy IPA');
  assert.equal(label('a_coruña'), 'A Coruña');
  assert.equal(label('spain', 'country'), 'España');
  assert.equal(label('czech_republic', 'country'), 'República Checa');
  assert.equal(label('malaga', 'province'), 'Málaga');
  assert.equal(label('malaga'), 'Malaga', 'province names only for province values');
  assert.equal(label('narnia', 'country'), 'Narnia');
  assert.equal(monthLabel('2026-07'), 'jul 2026');
});

test('captionText keeps the prose and drops the data row and hashtag lines', () => {
  const caption = 'Buena birra de @basquelandbrew 🍻\n\nSabor a pan.\n\n§basqueland §gran_norte §bitter §abv_4_6 §6jares §spain\n\n#beer #cerveza';
  assert.equal(captionText(caption), 'Buena birra de @basquelandbrew 🍻\n\nSabor a pan.');
  assert.equal(captionText('Muy rica! #edge + #lervig #x #abv_10 #7jares #spain'), 'Muy rica!');
  assert.deepEqual(splitMentions('Gracias @drunken.bros.'), [
    { type: 'text', value: 'Gracias ' },
    { type: 'mention', value: '@drunken.bros', user: 'drunken.bros' },
    { type: 'text', value: '.' },
  ]);
});

test('bucket maps beer counts to colour classes', () => {
  assert.deepEqual([0, 1, 2, 3, 9, 10, 24, 25, 49, 50, 99, 100, 451].map(bucket), [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
  assert.deepEqual(bucketLabels(), ['1–2', '3–9', '10–24', '25–49', '50–99', '100+']);
});

test('summarize groups posts by map id, merging slugs that share one and keeping unmapped slugs apart', () => {
  const geoPosts = [
    post('a', '2026-01-01T10:00:00Z', { brewery: ['x'], name: 'a', style: ['ipa'], abv: 6, rating: 6, country: 'nederland' }),
    post('b', '2026-02-01T10:00:00Z', { brewery: ['y'], name: 'b', style: ['ipa'], abv: 8, rating: 8, country: 'netherlands' }),
    post('c', '2026-03-01T10:00:00Z', { brewery: ['y'], name: 'c', style: ['stout'], abv: 7, rating: 8, country: 'netherlands' }),
    post('d', '2026-04-01T10:00:00Z', { brewery: ['z'], name: 'd', style: ['lager'], abv: 5, rating: 5, country: 'uk' }),
    post('e', '2026-05-01T10:00:00Z', { brewery: ['z'], name: 'e', style: ['lager'], abv: 5, rating: 5 }),
  ];
  const groups = summarize(geoPosts, (p) => p.beer.country, { nederland: 'nl', netherlands: 'nl' });
  assert.equal(groups.length, 2, 'posts without a country are skipped');
  const [nl, uk] = groups;
  assert.deepEqual([nl.id, nl.values, nl.count, nl.rating, nl.abv, nl.breweries], ['nl', ['nederland', 'netherlands'], 3, 22 / 3, 7, 2]);
  assert.deepEqual(nl.styles, [['ipa', 2], ['stout', 1]]);
  assert.equal(nl.best.id, 'c', 'best rated, newest first on ties');
  assert.deepEqual([uk.id, uk.values, uk.count], [null, ['uk'], 1]);
});

test('ratingCounts counts every rating value with the other filters but not the rating range', () => {
  const counts = new Map(ratingCounts(posts, withState({ country: ['spain'], ratingMin: 9, ratingMax: 9 })));
  assert.deepEqual([...counts.keys()], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual([counts.get(6), counts.get(8), counts.get(9)], [1, 0, 1], 'Belgium (8) filtered out, rating range ignored');
  const half = prepare([post('h', '2026-01-01T10:00:00Z', { brewery: ['x'], name: 'h', style: ['ipa'], abv: 5, rating: 7.5 })]);
  assert.deepEqual(ratingCounts(half, emptyState()).find(([v]) => v === 7.5), [7.5, 1], 'non-whole ratings get their own value');
});

test('filterKnown searches brewery and name (accents and underscores ignored) and filters by status', () => {
  const items = [
    { brewery: 'Basqueland', name: 'Gran Norte', status: 'posted' },
    { brewery: 'Cervecera Peninsula', name: 'Fármaco', status: 'wip' },
    { brewery: 'st_bernardus', name: 'abt_12', status: 'missing' },
  ];
  const names = (list) => list.map((i) => i.name);
  assert.deepEqual(names(filterKnown(items, { q: 'farmaco peninsula' })), ['Fármaco']);
  assert.deepEqual(names(filterKnown(items, { q: 'bernardus abt' })), ['abt_12']);
  assert.deepEqual(names(filterKnown(items, { status: 'wip' })), ['Fármaco']);
  assert.deepEqual(names(filterKnown(items, { q: 'gran', status: 'missing' })), []);
});

const places = () => preparePlaces([
  { id: 'tape', name: 'La Tape', types: ['cerveceria', 'restaurante'], country: 'spain', province: 'madrid', city: 'Madrid', lat: 40.42883, lng: -3.70586, rating: 4, visited: '2026-03', tags: ['terraza'] },
  { id: 'mara', name: 'Fábrica Maravillas', types: ['brewpub'], country: 'spain', province: 'madrid', city: 'Madrid', lat: 40.42272, lng: -3.70172, rating: 5 },
  { id: 'cab', name: 'BierCaB', types: ['cerveceria'], country: 'spain', province: 'barcelona', city: 'Barcelona', lat: 41.38623, lng: 2.15975, rating: 5, visited: '2026-11-28' },
  { id: 'delirium', name: 'Delirium Café', types: ['bar'], country: 'belgium', city: 'Bruselas', lat: 50.84848, lng: 4.35386, rating: 3 },
  { id: 'coruna', name: 'Sin mapa', types: ['bar'], country: 'spain', province: 'a_coruña', city: 'A Coruña', rating: 2 },
]);

test('place filters: text (accents ignored), types, city, minimum rating and sorting', () => {
  const all = places();
  const state = placeStateFromParams('');
  assert.deepEqual(ids(filterPlaces(all, state)), ['cab', 'mara', 'tape', 'delirium', 'coruna'], 'best rated first, then name');
  assert.deepEqual(ids(filterPlaces(all, { ...state, q: 'fabrica terraza' })), []);
  assert.deepEqual(ids(filterPlaces(all, { ...state, q: 'TERRAZA madrid' })), ['tape']);
  assert.deepEqual(ids(filterPlaces(all, { ...state, type: ['brewpub', 'bar'], min: 3 })), ['mara', 'delirium']);
  assert.deepEqual(ids(filterPlaces(all, { ...state, city: ['a_coruna'] })), ['coruna']);
  assert.deepEqual(ids(filterPlaces(all, { ...state, sort: 'visited' })), ['cab', 'tape', 'delirium', 'mara', 'coruna']);
  assert.deepEqual(placeFacetCounts(all, { ...state, country: ['spain'] }, 'city'), [['madrid', 2], ['a_coruna', 1], ['barcelona', 1]]);
  assert.deepEqual(minRatingCounts(all, { ...state, min: 5 }), [[1, 5], [2, 5], [3, 4], [4, 3], [5, 2]], 'counts ignore the minimum itself');
});

test('place filters: distance from a reference point, radius and map bounds', () => {
  const all = places();
  const ref = { lat: 40.4253, lng: -3.7038 }; // Madrid centre
  const near = { ...placeStateFromParams(''), near: true, sort: 'distance' };
  const sorted = filterPlaces(all, near, { ref });
  assert.deepEqual(ids(sorted), ['mara', 'tape', 'cab', 'delirium', 'coruna'], 'places without position last');
  assert.equal(formatKm(sorted[0]._km), '340 m');
  assert.deepEqual(ids(filterPlaces(all, { ...near, radius: 5 }, { ref })), ['mara', 'tape']);
  assert.deepEqual(ids(filterPlaces(all, { ...near, sort: 'distance' })), ['cab', 'mara', 'tape', 'delirium', 'coruna'], 'no reference: rating order');
  const bounds = { west: -4, south: 40, east: 3, north: 42 };
  assert.deepEqual(ids(filterPlaces(all, placeStateFromParams(''), { bounds })), ['cab', 'mara', 'tape']);
  const pacific = preparePlaces([{ id: 'fiji', name: 'Fiji', types: ['bar'], country: 'fiji', city: 'Suva', lat: -18, lng: -175, rating: 3 }]);
  assert.deepEqual(ids(filterPlaces(pacific, placeStateFromParams(''), { bounds: { west: 170, south: -30, east: 189, north: 0 } })), ['fiji'], 'view across 180°');
  assert.deepEqual(ids(filterPlaces(pacific, placeStateFromParams(''), { bounds: { west: -560, south: -30, east: -170, north: 0 } })), ['fiji'], 'whole world width');
});

test('place state round-trips through the URL without the visitor position', () => {
  const state = placeStateFromParams('?q=ipa&type=bar&type=shop&city=madrid&min=4&sort=distance&near=1&r=25&lat=40');
  assert.deepEqual(state, { q: 'ipa', type: ['bar'], country: [], city: ['madrid'], min: 4, sort: 'distance', near: true, radius: 25 });
  assert.equal(placeStateToParams(state).toString(), 'q=ipa&type=bar&city=madrid&min=4&sort=distance&near=1&r=25');
  assert.equal(placeStateFromParams('?min=9&r=3').min, 0);
  assert.equal(formatKm(1.234), '1,2 km');
  assert.equal(formatKm(35.4), '35 km');
  assert.equal(visitLabel('2026-11-28'), '28 nov 2026');
  assert.equal(visitLabel('2026-03'), 'mar 2026');
});

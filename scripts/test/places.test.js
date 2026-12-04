import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseBeerRow } from '../transform.js';
import {
  checkPlaces, formatPlacesText, linkPosts, parsePlacesText, positionFromMapsLink, readPlaces, resolvePositions, toSiteJson,
} from '../places.js';

const slugs = { country: new Set(['spain', 'belgium']), province: new Set(['madrid', 'barcelona']) };
const load = (text) => {
  const parsed = parsePlacesText(text);
  return { ...parsed, ...readPlaces(parsed.blocks, { slugs }) };
};

test('parseBeerRow takes §local_<id> out of the row wherever it is, without shifting fields', () => {
  const { beer, place, warnings } = parseBeerRow('§local_la_tape §basqueland §gran_norte §bitter §abv_4_6 §6jares §spain §madrid');
  assert.equal(place, 'la_tape');
  assert.deepEqual(beer, { brewery: ['basqueland'], name: 'gran_norte', style: ['bitter'], abv: 4.6, rating: 6, country: 'spain', province: 'madrid' });
  assert.deepEqual(warnings, []);
  assert.equal(parseBeerRow('§a §b §c §abv_5 §5jares §belgium §local_x §local_y').place, 'x');
  assert.equal(parseBeerRow('§a §b §c §abv_5 §5jares §belgium').place, undefined);
});

test('readPlaces validates blocks, accepts Spanish type labels and generates missing ids', () => {
  const { header, issues, places } = load([
    '# my places',
    '',
    'name: La Tapé',
    'type: Cervecería, restaurante',
    'country: spain',
    'province: madrid',
    'city: Madrid',
    'rating: 4',
    'description: Doce grifos',
    '  y buena cocina.',
    '',
    'id: bad id',
    'name: Shop',
    'type: tienda',
    'country: belgium',
    'city: Gent',
    'rating: 7',
    'colour: red',
  ].join('\n'));
  assert.deepEqual(header, ['# my places']);
  const [tape, shop] = places;
  assert.equal(tape.ok, true);
  assert.equal(tape.id, 'la_tape');
  assert.deepEqual(tape.updates, { id: 'la_tape' });
  assert.deepEqual(tape.types, ['cerveceria', 'restaurante']);
  assert.equal(tape.description, 'Doce grifos y buena cocina.', 'continuation line joined');
  assert.equal(shop.ok, false);
  assert.deepEqual(issues.filter((i) => i.error).map((i) => i.line), [12, 14, 17]);
  assert.match(issues.find((i) => !i.error).message, /unknown field "colour"/);
});

test('readPlaces never generates an id that is already written or generated, and keeps wrapped URLs', () => {
  const block = (name, city, extra = []) => [`name: ${name}`, 'type: bar', 'country: spain', 'province: madrid', `city: ${city}`, 'rating: 3', ...extra, ''];
  const { places, issues } = load([
    ...block('La Tape', 'Madrid'),
    ...block('BrewDog', 'Madrid', ['description: Ver la carta en', 'https://brewdog.com/carta']),
    ...block('BrewDog', 'Barcelona'),
    ...block('BrewDog', 'Barcelona'),
    ...block('Otra', 'Madrid', ['id: la_tape']),
  ].join('\n'));
  assert.deepEqual(places.map((p) => p.id), ['la_tape_madrid', 'brewdog', 'brewdog_barcelona', 'brewdog_2', 'la_tape']);
  assert.deepEqual(issues.filter((i) => i.error), []);
  assert.equal(places[1].description, 'Ver la carta en https://brewdog.com/carta');
  assert.deepEqual(positionFromMapsLink('https://www.google.com/maps/search/Bar+100%+craft/@40.4,-3.7,17z'), { lat: 40.4, lng: -3.7 }, 'a stray % does not throw');
});

test('positionFromMapsLink prefers the place pin, then a query, then the map centre', () => {
  const pin = 'https://www.google.com/maps/place/La+Tape/@40.4200000,-3.7100000,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d40.4265123!4d-3.7064789';
  assert.deepEqual(positionFromMapsLink(pin), { lat: 40.42651, lng: -3.70648 });
  assert.deepEqual(positionFromMapsLink('https://www.google.com/maps/search/?api=1&query=41.3879,2.16992'), { lat: 41.3879, lng: 2.16992 });
  assert.deepEqual(positionFromMapsLink('https://www.google.com/maps/@41.38,2.17,15z'), { lat: 41.38, lng: 2.17 });
  assert.equal(positionFromMapsLink('https://maps.app.goo.gl/AbC123'), null);
});

test('resolvePositions expands short links and falls back to the address, without throwing on errors', async () => {
  const { places } = load([
    'name: A', 'type: bar', 'country: spain', 'province: madrid', 'city: Madrid', 'rating: 3', 'maps: https://maps.app.goo.gl/short', '',
    'name: B', 'type: bar', 'country: spain', 'province: madrid', 'city: Madrid', 'rating: 3', 'address: Calle Mayor 1', '',
    'name: C', 'type: bar', 'country: spain', 'province: madrid', 'city: Madrid', 'rating: 3', 'address: Nowhere 9',
  ].join('\n'));
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (url.includes('goo.gl')) return { status: 302, headers: new Headers({ location: 'https://www.google.com/maps/place/A/data=!3d40.41!4d-3.70' }) };
    if (url.includes('Nowhere')) throw new Error('offline');
    return { ok: true, json: async () => [{ lat: '40.4168', lon: '-3.7038', display_name: 'Calle Mayor 1, Madrid' }] };
  };
  const { found, failed } = await resolvePositions(places, { fetchFn, isoOf: () => 'es' });
  assert.deepEqual(found.map((f) => [f.place.name, f.place.updates.position]), [['A', '40.41000, -3.70000'], ['B', '40.41680, -3.70380']]);
  assert.deepEqual(failed.map((f) => f.place.name), ['C']);
  assert.match(calls[1], /nominatim.*countrycodes=es/);
});

test('linkPosts links §local and "beers:" posts and updates the last visit only from tagged posts', () => {
  const { places } = load([
    'id: tape', 'name: La Tape', 'type: bar', 'country: spain', 'province: madrid', 'city: Madrid', 'rating: 4', 'visited: 2026-11',
    'beers: Basqueland,Gran Norte | Edge,Nope', '',
    'id: old', 'name: Old', 'type: bar', 'country: spain', 'province: madrid', 'city: Madrid', 'rating: 4', 'visited: 2027-01-05',
  ].join('\n'));
  const posts = [
    { id: '1', takenAt: '2026-11-28T23:30:00Z', place: 'tape', beer: { brewery: ['x'], name: 'y' } }, // 29 Nov in Madrid
    { id: '2', takenAt: '2026-12-02T10:00:00Z', beer: { brewery: ['basqueland'], name: 'gran_norte' } },
    { id: '3', takenAt: '2026-12-01T10:00:00Z', place: 'old', beer: { brewery: ['a'], name: 'b' } },
    { id: '4', takenAt: '2026-12-01T10:00:00Z', place: 'ghost', beer: { brewery: ['a'], name: 'b' } },
    { id: '5', takenAt: '2026-12-03T10:00:00Z', place: 'old', beer: { brewery: ['basqueland'], name: 'gran_norte' } },
  ];
  const links = linkPosts(places, posts, { timeZone: 'Europe/Madrid' });
  assert.deepEqual(places.map((p) => p.posts), [['2', '1'], ['5', '3']], 'a post tagged elsewhere is not taken by "beers:"');
  assert.deepEqual(links.visits.map((v) => [v.place.id, v.from, v.to]), [['tape', '2026-11', '2026-11-29']]);
  assert.equal(places[1].visited, '2027-01-05', 'a later hand-written date is kept');
  assert.deepEqual(links.unknownTags.map((p) => p.id), ['4']);
  assert.deepEqual(links.beersNotFound.map((b) => b.pair), ['Edge,Nope']);
});

test('formatPlacesText sorts by country, city and name, orders keys, applies updates and is stable', () => {
  const text = [
    '# header',
    '',
    'rating: 5', 'name: Zeta', 'type: bar', 'country: spain', 'province: madrid', 'city: Madrid', 'position: 40.4, -3.7',
    '',
    '# note about Abbey',
    'name: Abbey', 'type: taproom', 'country: belgium', 'city: Gent', 'rating: 3', 'extra: kept',
    '',
    'name: Alfa', 'type: bar', 'country: spain', 'province: barcelona', 'city: Málaga', 'rating: 4',
    '',
    'name: Beta', 'type: bar', 'country: spain', 'province: barcelona', 'city: malaga', 'rating: 4',
  ].join('\n');
  const { header, places } = load(text);
  const tidy = formatPlacesText(header, places);
  assert.equal(tidy, [
    '# header',
    '',
    '# note about Abbey', 'id: abbey', 'name: Abbey', 'type: taproom', 'country: belgium', 'city: Gent', 'rating: 3', 'extra: kept',
    '',
    'id: zeta', 'name: Zeta', 'type: bar', 'country: spain', 'province: madrid', 'city: Madrid', 'position: 40.40000, -3.70000', 'rating: 5',
    '',
    'id: alfa', 'name: Alfa', 'type: bar', 'country: spain', 'province: barcelona', 'city: Málaga', 'rating: 4',
    '',
    'id: beta', 'name: Beta', 'type: bar', 'country: spain', 'province: barcelona', 'city: malaga', 'rating: 4',
    '',
  ].join('\n'));
  const again = load(tidy);
  assert.equal(formatPlacesText(again.header, again.places), tidy, 'a second run changes nothing');

  const checks = checkPlaces(places);
  assert.match(checks.map((c) => c.message).join('\n'), /city written as "Málaga" and "malaga"/);
  const json = toSiteJson(places);
  assert.deepEqual(json.map((p) => [p.id, p.city]), [['abbey', 'Gent'], ['zeta', 'Madrid'], ['alfa', 'Málaga'], ['beta', 'Málaga']]);
  assert.deepEqual(json[1], { id: 'zeta', name: 'Zeta', types: ['bar'], country: 'spain', province: 'madrid', city: 'Madrid', lat: 40.4, lng: -3.7, rating: 5 });
});

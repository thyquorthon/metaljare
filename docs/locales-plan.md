# Plan — "Locales": where to drink beer

Status: **implemented** (2026-12-04; see [section 11](#11-implementation-notes) for the
differences from this plan). Revision 3 of the plan — updated with the owner's
decisions of 2026-12-04, see [section 10](#10-decisions-log). This document
describes what the feature does, how the data is stored and processed and how
the page works, so it can be built in small phases.

## 1. Goal and constraints

A new page, **`locales.html` ("Locales" in the nav)**, with a searchable list of
the places where MetalJare drinks beer — bars, cervecerías, taprooms, brewpubs,
breweries and restaurants — with his own rating in **beer jars (1–5)** and a
short note, shown as a list and on an interactive street map, with a "near me"
search.

Constraints:

- **No backend.** The site is static (GitHub Pages). Every map function —
  rendering, markers, clustering, filtering, distances, "near me", "only what is
  visible on the map" — runs **in the browser**. The Node build only prepares
  static JSON files.
- **Everything in local files** in the repository: the places list is a text
  file edited by hand, the map library and the map style are stored in the repo,
  caches are committed files. No Google Sheets, no accounts, no API keys.
- **Free only:** OpenFreeMap for the map, MapLibre GL JS (open source) to draw it,
  Google Maps only as plain links.
- No npm dependencies (as the rest of the project).

## 2. Data model

### 2.1 Fields

| Field | Required | Example | Notes |
| --- | --- | --- | --- |
| `id` | yes | `la_tape` | Short slug chosen once (lowercase, `a-z0-9_`), unique. Used in URLs (`?place=la_tape`) and to link Instagram posts ([section 3.4](#34-linking-instagram-posts-to-places)). The build proposes one from the name if it is missing. |
| `name` | yes | `La Tape` | Display name. |
| `type` | yes | `cerveceria, restaurante` | One or more of the [types](#22-types). |
| `country` | yes | `spain` | Same slugs as the beers (`config/flags.json`) → flag + Spanish label for free. |
| `province` | Spain only | `madrid` | Same slugs as `config/geo.json`; enables links to the Spain map / beers of that province. |
| `city` | yes | `Madrid` | Free text; grouped by its normalised form (accents/case ignored). |
| `address` | recommended | `Calle de San Bernardo 88, 28015 Madrid` | Shown on the card; can be used to find the position ([2.3](#23-position-how-it-is-stored)). |
| `position` | yes (can be filled by the build) | `40.42651, -3.70648` | See [2.3](#23-position-how-it-is-stored). |
| `maps` | optional | `https://maps.app.goo.gl/…` | Google Maps link; generated from name + address if missing. |
| `rating` | **yes** | `4` | Integer **1–5 beer jars**. Every place in the list has been visited — a rating means a visit — so there is no status field. A block without a valid rating is reported and left out of the site until it is rated. |
| `description` | recommended | `12 grifos rotativos, mucha IPA local.` | Short (≈ 280 characters max, checked by the build). |
| **Proposed extras** | | | |
| `tags` | optional | `terraza, comida, grifos rotativos` | Free tags, searchable, shown as small chips. |
| `taps` | optional | `12` | Number of taps. |
| `website` / `instagram` | optional | `latape.com` / `latapemadrid` | Links on the card (Instagram as `@handle`). |
| `visited` | optional, **updated by the build** | `2025-03` or `2026-11-28` | Last visit (`YYYY`, `YYYY-MM` or `YYYY-MM-DD`). The build sets it to the date of the newest post tagged `§local_<id>` when that is newer ([3.5](#35-last-visit-from-the-posts)). Written by hand only for visits without a post. Shown as "Última visita: 28 nov 2026" and used for sorting. |
| `beers` | optional | see [3.4](#34-linking-instagram-posts-to-places) | Beers drunk there, to link older posts without editing Instagram. |

Every place in the file is a visited place with a rating: there is no status,
no wish list and no "closed" state — a place that closes is deleted from the
file.

### 2.2 Types

Closed list — any other value is reported by the build and the place is left
out until fixed. The file accepts the slug or the Spanish label (accents and
case ignored):

| Slug | Label on the page | Meaning |
| --- | --- | --- |
| `bar` | Bar | General bar with good beer. |
| `cerveceria` | Cervecería | Bar specialised in beer (craft, Belgian…). |
| `taproom` | Taproom | A brewery's own bar. |
| `brewpub` | Brewpub | Brews and serves on site. |
| `fabrica` | Fábrica | Brewery that can be visited. |
| `restaurante` | Restaurante | Restaurant with a good beer list. |

A place can have several types (`taproom, fabrica`). Shops, supermarkets and
online shops are out of scope.

### 2.3 Position: how it is stored

- **Format:** WGS 84 decimal degrees, `latitude, longitude`, rounded to
  **5 decimals** (≈ 1 m). In the text file: `position: 40.42651, -3.70648` —
  exactly what Google Maps copies when you right-click a point and click the
  coordinates, so the easiest way to add one is copy & paste.
- **In the site data:** two numbers, `"lat": 40.42651, "lng": -3.70648`.
  (MapLibre and GeoJSON use the order *longitude, latitude*; the conversion is
  done in one place in the browser code.)
- **If `position` is missing, the build tries to fill it in** and writes it back
  into the file, in this order:
  1. **From the Google Maps link** — the pin of a place link (`!3d<lat>!4d<lng>`),
     otherwise the map centre (`@<lat>,<lng>,<zoom>z`). Short links
     (`maps.app.goo.gl/…`) are expanded by following the redirect (one plain
     HTTP request, no API).
  2. **From the address** with the free OpenStreetMap geocoder **Nominatim**
     (≤ 1 request/second, identifying User-Agent, [usage policy](https://operations.osmfoundation.org/policies/nominatim/)).
     Results are stored in the committed file `content/places.geocache.json`, so
     each address is looked up once and later builds work offline.
  3. Otherwise the place is reported and shown in the list without a map marker.

  Both lookups are conveniences of the local build only; pasting the position
  by hand always works, offline.
- Sanity checks: latitude −90…90, longitude −180…180, and a position more than
  ~50 km from the other places of the same city is reported (usually swapped
  numbers or a wrong link).

### 2.4 Google Maps link

Free "Maps URLs" (plain links, no key):

- If `maps` is missing, the card uses
  `https://www.google.com/maps/search/?api=1&query=<name>, <address>` — opens the
  place in Google Maps (the app on phones).
- Every card with a position also gets **"Cómo llegar"**:
  `https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>`.

## 3. Source file and build

### 3.1 The text file

A hand-edited, committed text file: **`content/places.txt`** (`content/` is the
committed home for hand-kept data; `beers_drinked.txt` should move there too
before the automated build). One block per place, `key: value` lines, a blank
line between places, `#` for comments. No quoting issues with commas, easy to
edit, readable diffs:

```text
id: la_tape
name: La Tape
type: cervecería, restaurante
country: spain
province: madrid
city: Madrid
address: Calle de San Bernardo 88, 28015 Madrid
maps: https://maps.app.goo.gl/AbCdEf123
rating: 4
tags: terraza, comida
taps: 12
description: 12 grifos rotativos y buena cocina.
visited: 2025-03
beers: Basqueland,Gran Norte | Edge,Pure Decadence

id: example_taproom
name: Example Taproom
type: taproom, fábrica
country: spain
province: barcelona
city: Barcelona
position: 41.38790, 2.16992
rating: 5
description: Fábrica con barra.
```

### 3.2 Build step — `scripts/places.js`

Runs at the end of `npm run build` (like the known beers list) and alone with
`npm run places`. Dependency-free Node:

1. **Parse** the blocks (line numbers kept for the report).
2. **Validate:** required fields; unique `id`; allowed `type`s; known
   `country`/`province` slugs; rating 1–5 (required); `visited` date format;
   description length; duplicates (same name + city, or positions < 20 m apart);
   city spelling variants (`config/aliases.json` gains a `city` section).
3. **Resolve positions** ([2.3](#23-position-how-it-is-stored)); network failures
   never break the build — the place is just reported. (Behind the corporate
   proxy, fetch needs `--use-system-ca`, as for the maps/flags scripts.)
4. **Link posts** ([3.4](#34-linking-instagram-posts-to-places)) and **update the
   last visit** from the `§local_<id>` posts ([3.5](#35-last-visit-from-the-posts)).
5. **Write back** `content/places.txt` sorted by country → city → name, with
   filled-in `position:`/`id:` lines, updated `visited:` dates and a normalised
   key order (backup `places.bak.txt`, only when it changes) — same behaviour as
   the beers list.
6. **Emit** `site/data/places.json` and `content/places.report.txt` (lines to
   fix, places left out (no rating / unknown type), positions found / not found,
   duplicates, suspicious positions, last visits updated, unknown place ids in
   captions, `beers:` entries without a post).

`site/data/places.json` item (compact, everything the browser needs):

```json
{
  "id": "la_tape", "name": "La Tape", "types": ["cerveceria", "restaurante"],
  "country": "spain", "province": "madrid", "city": "Madrid",
  "address": "Calle de San Bernardo 88, 28015 Madrid",
  "lat": 40.42651, "lng": -3.70648, "rating": 4,
  "tags": ["terraza", "comida"], "taps": 12, "visited": "2026-11-28",
  "description": "12 grifos rotativos y buena cocina.",
  "maps": "https://maps.app.goo.gl/AbCdEf123", "posts": ["18337507654268307"]
}
```

### 3.3 Map assets stored in the repo

`scripts/fetch-vendor.js` (`npm run vendor`, run once / on upgrades, like
`npm run maps`):

- Downloads a pinned **MapLibre GL JS** release (`dist.zip` from its GitHub
  releases — npm is not usable here) and keeps `maplibre-gl.js`, its worker,
  `maplibre-gl.css` and the licence in `site/vendor/maplibre/`, checked by
  SHA-256.
- Downloads OpenFreeMap's **`dark`** style and saves a tuned copy as
  `site/data/maps/locales-style.json`: colours adjusted to the site's palette,
  needless layers removed (e.g. other POIs that compete with our markers),
  Spanish labels first (`name:es`, falling back to `name`). The style keeps
  pointing to OpenFreeMap for tiles, fonts and icons.

So the only things the browser fetches from outside are the **map tiles, fonts
and icons from OpenFreeMap** — free, no key, no cookies, no limits. Hosting the
tiles ourselves (PMTiles) was considered and discarded: even a Spain extract is
far too large for GitHub Pages.

### 3.4 Linking Instagram posts to places

**Finding:** the Instagram export **does not include the location tagged on a
post** (checked in the 2026-12-01 export: no location/place field in
`posts_1.json`, the insights file or anywhere else; the only geographic data is
the photo GPS, which will **not** be used). Instagram's API is not available
for personal accounts and scraping post pages is not allowed, so the place must
come from data we write ourselves. Two complementary ways, both matched only
against places in `places.txt` (so only the six valid types can ever be linked):

1. **New posts — a place item in the caption's data row (decided):**
   `§local_<id>`, anywhere in the row, e.g.

   ```
   §basqueland §gran_norte §bitter §abv_4_6 §6jares §spain §guipuzcoa §local_la_tape
   ```

   Recognised by its prefix (like `…jares`), so it never shifts the other
   fields, and it is not counted as a hashtag. It is stored in the post as
   `place: "la_tape"`. An id that is not in `places.txt` (or whose place was left
   out) is listed in the problem report.
2. **Older posts — `beers:` in the place block:** `brewery,beer` pairs
   separated by `|`, matched with the same exact matcher as the known beers list
   (accents, case and punctuation ignored). Avoids editing hundreds of old
   captions.
3. **Future-proofing:** if a later export ever includes the tagged location, the
   extractor logs it; it could then be matched by name/position to `places.txt`.

Result: each place gets `posts` (its beers), and the transform adds
`place: "la_tape"` to those posts in `posts.json`.

### 3.5 Last visit from the posts

A post tagged `§local_<id>` is a visit on the day it was posted, so the build
keeps `visited` up to date by itself:

- For each place, take the newest published post with `§local_<id>` (from
  `site/data/posts.json`, so `npm run places` works on its own). Its date, in
  the site's time zone (`SITE_TZ`), as `YYYY-MM-DD`.
- If it is newer than the `visited:` value in the file (or there is none), the
  file is updated and the change is listed in the report ("La Tape: last visit
  2025-03 → 2026-11-28"). A later date written by hand (a visit without a post)
  is never overwritten. Partial dates compare by their first day (`2025-03` =
  2025-03-01), so `2025-03-15` from a post replaces `2025-03`.
- Posts linked only through `beers:` do **not** change the date: the photo may
  have been posted long after the visit, or the beer drunk elsewhere too.
- The card also shows how many posts were tagged there ("3 cervezas publicadas
  aquí").

## 4. The page — `locales.html`

### 4.1 Layout

- **Desktop (≥ 960 px):** filters bar on top; **list on the left (≈ 40 %)**,
  **map on the right** (sticky); list and map always show the same results.
- **Mobile:** search box + funnel button (same pattern as the beers page) and a
  segmented control **Lista | Mapa**; list by default. MapLibre and the style are
  loaded only when the map is first shown, so the list stays fast.
- **Nav:** Cervezas · Mapas · Lista · Locales. Four pills do not fit next to the
  logo at 360 px → on phones the pills get small icons with short labels (or
  the logo shortens to "MJB"); the nav stays on the left as on the other pages.
- **No WebGL** (rare old devices): the map area shows a short message; the list
  and all filters keep working.

### 4.2 Place card

Name · type badges · flag + city (province) · **rating as 5 beer jars** (filled /
empty jar icons, inline SVG; `aria-label="4 de 5 jarras"`) · "Última visita:
28 nov 2026" (when known) · distance ("a 1,2 km", only when a reference point is
set) · description · tags · buttons **Google Maps**, **Cómo llegar**, web /
Instagram, **Ver en el mapa** · the beers drunk there ("3 cervezas publicadas
aquí", small thumbnails → `./?post=<id>`).

On the beers page, the viewer of a linked post shows "📍 La Tape" → 
`locales.html?place=la_tape`.

### 4.3 Search, filters and sorting

Pure functions in `site/js/filters.js` (`filterPlaces`, `placeFacets`,
`distanceKm`), tested like the existing ones:

| Filter | UI | Behaviour |
| --- | --- | --- |
| Text | search box | Name, city, address, description, tags; accents/case ignored. |
| Type | chips with counts | Multi-select (OR) over the 6 types. |
| Country → city | searchable lists with flags (like the beers facets) | Cities are scoped to the selected countries. |
| Minimum rating | jar chips `Todas · 3+ · 4+ · 5` | `rating >= n`. |
| Near me | button + radius chips `1 · 5 · 25 · 100 km · Todo` | See [5.3](#53-cerca-de-mí). |
| Only what is visible on the map | toggle | List restricted to the current map view ("buscar en esta zona"). |

Sorting: best rated (default) · name · city · last visit (newest first; places
without a date last) · **distance** (default when a reference point is set).
Facet counts use the other filters, as on the beers page.

**URL state**: `?q=&type=bar,taproom&country=spain&city=madrid&min=4&sort=visited&place=<id>`.
The visitor's position is **never** put in the URL (shared links would leak it);
`near=1` only remembers that "near me" was on, and the browser asks again.

## 5. Map in the browser (MapLibre + OpenFreeMap)

### 5.1 What runs where

| Function | Where | How |
| --- | --- | --- |
| Draw the street map | Browser | MapLibre GL JS (WebGL) with the stored style; vector tiles from OpenFreeMap. |
| Markers + clustering | Browser | A GeoJSON source built from `places.json` with MapLibre's **built-in clustering** (`cluster: true`) — no plugin. Clusters show the count; markers are a jar symbol coloured by type with the rating. |
| Popups, select, fly to | Browser | `map.on('click', layer)`, `Popup`, `flyTo`/`fitBounds`. Selecting a card highlights its marker and vice versa. |
| Filters on the map | Browser | The same filtered list updates the GeoJSON source (`setData`). |
| "Buscar en esta zona" | Browser | `map.getBounds()` → filter the list on `moveend`. |
| "Cerca de mí" | Browser | Geolocation API / MapLibre `GeolocateControl` ([5.3](#53-cerca-de-mí)). |
| Distances | Browser | Haversine in `filters.js`. |
| Positions from links/addresses | Local build only | [2.3](#23-position-how-it-is-stored); the browser never geocodes. |

### 5.2 Style and attribution

The tuned dark style (`site/data/maps/locales-style.json`) matches the site's
colours. The attribution "OpenFreeMap © OpenMapTiles Data from OpenStreetMap"
stays visible on the map (required), and the footer credits MapLibre,
OpenFreeMap, OpenMapTiles and OpenStreetMap contributors (ODbL).

### 5.3 "Cerca de mí"

- Uses the browser's **Geolocation API** (built in, free) through MapLibre's
  `GeolocateControl` or a page button — only after the visitor taps it
  (permission prompt), low accuracy, 10 s timeout, 5 min cache. Requires HTTPS:
  GitHub Pages is HTTPS; `localhost` works for development.
- The position stays in the browser: distances are computed locally; nothing is
  sent anywhere or stored.
- Then: blue dot + accuracy circle, list sorted by distance, radius chips, map
  zoomed to the closest results (at least the 5 nearest even if outside the
  radius).
- **Fallbacks** when permission is denied or unavailable: long-press / right-click
  a point on the map → "Usar este punto como referencia", or pick one of the
  cities in the data (reference = centre of its places). No external geocoder in
  the browser.

## 6. Privacy and legal

- Places are public businesses; the only personal data are the opinions.
- The photos' GPS data is **not used** and stays out of the site (the copied
  images carry no EXIF either — checked).
- The visitor's location is never stored, sent or put in URLs.
- Map credits as in [5.2](#52-style-and-attribution); Nominatim credited in the
  report/README if used.

## 7. Implementation phases

| Phase | Deliverable | Size |
| --- | --- | --- |
| 1. Data | `content/places.txt` format, `scripts/places.js` (parse, validate, positions from Google links, write back + sort, report, `places.json`), `npm run places`, build integration, tests. | M |
| 2. List page | `locales.html` + `js/places.js`: cards with jars, text search, type/country/city/rating filters with counts, sorting, URL state, nav link + mobile nav. | M |
| 3. Map | `npm run vendor` (MapLibre + tuned OpenFreeMap dark style), map with clustered markers, list ↔ map sync, "buscar en esta zona", mobile Lista/Mapa toggle, lazy loading, no-WebGL fallback. | M |
| 4. Near me | Geolocation, distance sort, radius filter, map reference-point fallback. | S |
| 5. Posts ↔ places | `§local_<id>` in the data row (extract/transform + problem report), last visit updated from those posts (written back to `places.txt`), `beers:` matching, thumbnails and post count on the card, "📍" in the beer viewer. | M |
| 6. Geocoding | Nominatim at build time for places with an address only, committed cache, short-link expansion. | S |

Each phase is usable on its own; 1 + 2 already give a searchable list.

## 8. Testing

- Unit (`node --test`): block parser and report, type labels/slugs, Google Maps
  link coordinate extraction (pin vs centre), position rounding and range checks,
  write-back idempotence, `§local_` item parsing (does not shift fields),
  last-visit update (newer post wins, later hand-written date kept, partial
  dates, `beers:` links ignored), `beers:` matching, `filterPlaces`/facets/state
  round-trip, haversine.
- Browser: desktop and 360/390 px; filters ↔ map sync; clusters; geolocation
  allowed, denied and timed out (Playwright can emulate them); WebGL off; no
  horizontal scroll; attribution visible.

## 9. Remaining questions

None — all open points are decided (see below). Ready to start with phase 1.

## 10. Decisions log

2026-12-04 (owner):

- Page name **Locales**.
- Rating shown with **beer jars** (1–5).
- **No closed places.**
- **No status / wish list:** a place with a rating has been visited; the rating
  is required.
- Types limited to **bar, cervecería, taproom, brewpub, fábrica, restaurante**.
- Data in a **local text file**; everything kept in local files (the repo will
  go to GitHub).
- **Photo GPS not used.** Use the Instagram post's place when it matches a
  valid place → the export has no tagged location, so posts are linked through
  `§local_<id>` and `beers:` ([3.4](#34-linking-instagram-posts-to-places)).
- Caption item **`§local_<id>`** accepted.
- **Last visit updated from the `§local_<id>` posts**
  ([3.5](#35-last-visit-from-the-posts)).
- Map with **OpenFreeMap** (MapLibre GL JS), all mapping in the browser — no
  backend.

## 11. Implementation notes

What was built differs from the plan in these points (the README describes the
final behaviour):

- **No geocode cache file:** a position found from a link or an address is
  written straight into `content/places.txt`, so each place is looked up once and
  the file is the only source. `--offline` skips the lookups.
- **City spellings:** instead of a `city` section in `config/aliases.json`, cities
  are grouped by their accent/case-insensitive form; the most used spelling is
  shown and the variants are reported as a warning.
- **Unknown `§local_<id>`** ids are listed in `content/places.report.txt` (and in
  the build summary), not in the beer problem report, because only the places
  step knows the ids. Only published posts (`posts.json`) count for the last
  visit, so `npm run places` works on its own.
- **Markers** are circles coloured by rating with the number of jars inside
  (MapLibre symbol layers); the type is shown in the popup and on the card.
- **"Near me" fallback:** right-click / long-press on the map or *Usar el centro
  del mapa* (works on every device) instead of picking a city from a list.
- **Mobile nav:** icons only below 600 px on every page (names kept for screen
  readers and tooltips).
- **MapLibre 6** is published as ES modules only; the page imports
  `site/vendor/maplibre/maplibre-gl.mjs` dynamically and MapLibre finds its
  worker file next to it. The vendored style drops references to icons that the
  OpenFreeMap sprite does not have.
- **Files:** `scripts/places.js`, `scripts/fetch-vendor.js`, `content/places.txt`,
  `site/locales.html`, `site/js/places.js`, `site/js/places-map.js`,
  `site/vendor/maplibre/`, `site/data/maps/locales-style.json`,
  `site/data/places.json`; tests in `scripts/test/places.test.js` and
  `scripts/test/site.test.js`.

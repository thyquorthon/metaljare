# MJB — Instagram beer journal site

A plain, responsive static website built from the data of a personal Instagram
account. Instagram's official APIs no longer support personal accounts, so the
site is fed from Instagram's **"Download your information"** export (JSON
format). A Node.js pipeline reads the export ZIP, extracts posts and reels,
decodes the beer data written in each caption and produces small JSON files that
the HTML page loads and filters in the browser. Only **beer posts with ABV and
rating** are published, with their original photos copied next to the data.

```
Instagram export ZIP ─► extract ─► transform ─► publish filter ─► merge ─► site/data/posts.json
   (exports/*.zip)                                                        site/data/meta.json
                    └──────────────► media ──────────────────────────────► site/media/*.jpg
```

### What is published

A post is published only if its caption has a beer data row with both an **ABV**
and a **rating** (`Njares`). Everything else (posts without beer data, reels) is
left out of the site. Videos are never published: a carousel with a video keeps
only its photos. Posts left out because of a broken row still appear in the
problem report, so they can be fixed and published later.

> **Status:** the data pipeline (extract → transform → merge → media) and the
> website (beers, maps, known beers list and **Locales**) are done. Still to come:
> the scheduled GitHub Actions job + GitHub Pages deployment. The Locales design
> is documented in [docs/locales-plan.md](docs/locales-plan.md).

## Requirements

- Node.js **22 or newer**. The pipeline has no npm dependencies.

## Commands

| Command | What it does |
|---|---|
| `npm run build` | Processes the newest ZIP in `exports/` and updates `site/data/`. Skips a ZIP that was already processed (same name, size and date); a ZIP replaced under the same name is processed again. |
| `npm run build -- --force` | Reprocesses the ZIP even if it was already processed (use after editing `config/aliases.json` or the parser). |
| `npm run check` | Reads the newest export and prints the posts whose beer data row needs fixing. Writes nothing. |
| `npm test` | Runs the unit tests (`node:test`). |
| `npm run serve` | Serves `site/` at <http://localhost:8080> to preview the website (`PORT` env var to change the port). |
| `npm run flags` | Downloads missing flag images into `site/flags/` (see [Flags](#flags)). |
| `npm run maps` | Rebuilds the map shapes in `site/data/maps/` (see [Map data](#map-data)). |
| `npm run known` | Only re-matches the known beers list with the posts and re-sorts the list file (see [Known beers list](#known-beers-list)); use it after editing the list. `npm run build` also does it at the end of every run. |
| `npm run places` | Only checks and tidies the places list and rebuilds `site/data/places.json` (see [Places list](#places-list-locales)); use it after editing `content/places.txt`. `npm run build` also does it at the end of every run. |
| `npm run vendor` | Downloads MapLibre GL JS into `site/vendor/maplibre/` and the tuned OpenFreeMap style into `site/data/maps/locales-style.json` (see [Locales page](#locales-page)). Only needed to upgrade them. |

`npm run build` runs `node scripts/build.js`, which accepts these options:

| Option | Description |
|---|---|
| `--export <zip>` | Process this ZIP instead of the newest one in `exports/`. |
| `--out <dir>` | Output folder (default `site/data`). |
| `--force` | Reprocess an export that is already listed in `meta.json`. |
| `--prune` | Remove posts that are not in this export. Only use it with a **full-history** export; partial (date-range) exports would otherwise delete older posts. |
| `--check` | Only print the problem report; nothing is written. |
| `--no-media` | Update the JSON data only; skip copying photos (faster). |
| `--known <file>` | Known beers list to match (default `exports/beers_drinked.txt`; skipped if missing). |
| `--known-only` | Only match the known beers list (what `npm run known` does). |
| `--places <file>` | Places list (default `content/places.txt`; skipped if missing). |
| `--places-only` | Only process the places list (what `npm run places` does). |
| `--offline` | Do not look up missing place positions on the internet (Google Maps short links, OpenStreetMap). |

Environment variable `SITE_TZ` (default `Europe/Madrid`) sets the time zone used
to assign each post to a month and to print dates in the report.

Examples:

```powershell
npm run build -- --export exports\export-2026-12-01.zip --force
$env:SITE_TZ = 'UTC'; npm run build -- --force
```

## Getting a new export

The export is requested in Instagram and arrives by email as a ZIP. Meta renames
these menus from time to time, so the labels below may differ slightly in your
app (alternatives in brackets).

### Path in Instagram

**App:** Profile → **☰** (menu) → **Accounts Center** → **Your information and
permissions** → **Export your information** (*Download your information*) →
**Create export** (*Download or transfer information*).

**Web (instagram.com):** **More** → **Settings** → **Accounts Center** →
**Your information and permissions** → **Export your information** →
**Create export**.

### Options to choose

| Step | Choose | Why |
|---|---|---|
| Profile | Your Instagram account | Leave other accounts (e.g. Facebook) unselected. |
| Destination | **Export to device** | Not *Export to external service*. |
| Information | **Customise information** (*Specific types* / *Some of your information*) → only **Content** (*Posts* / *Media*), which includes posts and reels | Everything else (messages, likes, followers, logins…) is not used and is private. The first export of this project had everything and was ~1 GB; content only is much smaller. |
| Date range | **Custom**: from a few days before the previous export until today | New posts plus any caption you fixed in that period. To pick up fixes in older captions, include those dates (or use **All time**). |
| Format | **JSON** | **Required.** HTML exports cannot be read; the build stops with an error. |
| Media quality | **High** | The site shows the original files as they come in the export (never resized), so this is the quality visitors see. |
| Notifications | An email you can open | The download link is sent there. |

Then tap **Start export** (*Create files*).

### Download and import

1. Instagram emails you when the export is ready (minutes to ~48 h). The link is
   valid for about **4 days**; the file also appears in **Export your information
   → Available downloads**.
2. Download the ZIP into `exports/`, ideally named `export-YYYY-MM-DD.zip`.
3. Run `npm run check` to review beer rows that need fixing, then `npm run build`.
   New posts are added and existing ones updated; posts not in a partial
   (date-range) export are kept. Use `--prune` only with an **All time** export.

The raw ZIP contains personal data (DMs, locations, logins) and is excluded by
`.gitignore`. Only `site/` (data and media) is meant to be published.

## Beer data rows

Beer posts carry one line of data items in the caption. Newer posts use `§`,
older posts use `#`:

```
§basqueland §gran_norte §bitter §abv_4_6 §6jares §spain §guipuzcoa
#edge + #lervig #pure_decadence #russian_imperial_stout #abv_10_3 #7jares #spain #barcelona
```

| # | Item | Notes |
|---|---|---|
| 1 | Brewery | Several breweries are joined with `+` → stored as a list. |
| 2 | Beer name | |
| 3 | Style | Extra items before the ABV are extra styles (e.g. `#imperial_stout #barrel_aged`). With only brewery + name, the name is also used as the style. |
| 4 | ABV | `abv_4_9` → 4.9, `abv_10` → 10 (`abv7_6` is also accepted). |
| 5 | Rating | `0jares` … `10jares` (own scale). Recognised anywhere in the row; if it is not right after the ABV it is still stored, and the row is listed in the problem report. |
| 6 | Country | |
| 7 | Province | Only when the country is `spain`. |
| – | Place (optional) | `§local_<id>`, anywhere in the row: where the beer was drunk, an `id` of [`content/places.txt`](#places-list-locales). It never shifts the other items and is not a hashtag. |

How the row is found and read:

- A `§` line is always the data row. A `#` line is the data row only if it contains
  an `abv_…` or `…jares` item, so ordinary hashtag lines are ignored.
- A row split over two lines (`#brewery #name #style` / `#abv_X #Njares #country`)
  is joined.
- Text before the items on the same line is ignored.
- ABV and rating are recognised by their format, so a missing item does not
  shift the fields that follow.
- Items after the country (or the province, for Spain), e.g. `#christmasbeer`, are
  kept as normal hashtags. The data items themselves are not counted as hashtags.
- Values are stored lowercase as written (`imperial_stout`). The site shows
  underscores as spaces.

### Problem report

`npm run build` and `npm run check` end with a list of posts to fix by hand in
Instagram: date (in `SITE_TZ`), beer, brewery, problem and the original row.
Detected problems:

- missing name/style, ABV, rating or country
- malformed ABV (`#4_8`, `#12_8`) — the number is still used
- ABV above 20
- rating not right after the ABV (the value is still stored)
- a country that is mostly used as a province (missing `spain`?), or a province
  that is mostly used as a country

After fixing captions in Instagram, request an export covering those dates and
run `npm run build`.

### Fixing typos and variants: `config/aliases.json`

Maps a written value to the value to store, per field (`brewery`, `name`,
`style`, `country`, `province`):

```json
{ "style": { "pils": "pilsner", "paleale": "pale_ale" }, "country": { "belgiun": "belgium" } }
```

Keys are lowercase. After editing, run `npm run build -- --force`.

## Known beers list

`exports/beers_drinked.txt` is the hand-kept list of every beer drunk, posted or
not. One beer per line, comma separated:

```
brewery,beer name,status
Basqueland,Gran Norte,posted
St. Bernardus,Prior 8,missing
Edge,Pure Decadence,wip
```

- `status`: `posted` (on Instagram), `missing` (no post yet) or `wip` (photo
  ready, post still to do). Case does not matter.
- `Brewery.Beer,status` (a dot instead of the first comma) also works. Lines
  with more fields are read as collaborations (`brewery,brewery,beer,status`) or
  as names containing commas, whichever matches a post.

Every build matches the list with the published posts (brewery + name,
ignoring case, accents and punctuation, and tolerating small typos) and writes
`site/data/known.json` for the [list page](#list-page):

- A beer with a matching post is shown as **posted** with a link to it, even if
  the list says `missing`/`wip` — but only when brewery and name match exactly;
  a merely similar post is reported instead, so "Festbier" is not marked done by
  "Winter Festbier".
- A beer marked `posted` with no post on the website keeps its status (its post
  may lack ABV/rating, so it is not published).
- Published posts that are not in the list are added to the page as posted.

What to review is written to `exports/beers_drinked.report.txt` (the build
prints a one-line summary): lines to fix, duplicate lines, posts matched by
several lines, possible matches, beers marked posted but
not found, posts missing from the list, and matches found despite spelling
differences. When several posts are similar to one line, the one whose
collaborators and name appear in the line wins ("Trooper Fear of the Dark" →
the Trooper collaboration *Fear of the Dark*, not the beer *Trooper*). The list is in `exports/` (not
published); for an automated build it will need to move to a committed folder.

After matching, the build **rewrites the list file sorted** by brewery and beer
(same order as the list page; case and accents ignored), so new beers can simply
be added at the end:

- Lines marked `missing`/`wip` (or without status) that have an **exact** post
  match are set to `posted`; the report lists them under "Set to posted in the
  list file by this run". Similar-only matches are never changed.
- `#` comment lines go to the top; blank lines and spaces around a line are
  removed; the text of each line is otherwise kept as typed.
- The previous version is saved as `exports/beers_drinked.bak.txt` (only when
  the file changes). Line numbers in the report refer to the sorted file.

## Places list (Locales)

`content/places.txt` is the hand-kept list of the places where MetalJare drinks
beer, published on the [Locales page](#locales-page). It is committed (unlike
`exports/`). One block per place, `key: value` lines, a blank line between
places, `#` for comments; a line without `key:` continues the previous value:

```text
id: la_tape
name: La Tape
type: cervecería, restaurante
country: spain
province: madrid
city: Madrid
address: Calle de San Bernardo 88, 28015 Madrid
maps: https://maps.app.goo.gl/…
position: 40.42883, -3.70586
rating: 4
visited: 2026-03
tags: terraza, comida
taps: 12
website: latape.com
instagram: latapemadrid
description: 12 grifos rotativos y buena cocina.
beers: Basqueland,Gran Norte | Edge,Pure Decadence
```

| Key | Notes |
|---|---|
| `name`, `type`, `country`, `city`, `rating` | **Required.** A place with an error (missing field, unknown type, rating not 1–5) is reported and left out of the site until fixed. |
| `id` | Short `a-z0-9_` slug, unique; generated from the name if missing (adding the city or a number when that id is taken). Used in links (`locales.html?place=la_tape`) and in captions (`§local_la_tape`). |
| `type` | One or more of: bar, cervecería, taproom, brewpub, fábrica, restaurante (accents and case ignored). |
| `country` / `province` | Same slugs as the beer posts (`config/flags.json` / `config/geo.json`, after `config/aliases.json`). Spanish places should have a province. |
| `position` | `latitude, longitude` in decimal degrees, as Google Maps copies it (right-click on the map → click the numbers); stored with 5 decimals (≈ 1 m). |
| `visited` | Last visit: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Updated by the build from the posts. |
| `beers` | Older posts drunk there, `brewery,beer` pairs separated by `|`, written as in the post. |
| `maps`, `address`, `tags`, `taps`, `website`, `instagram`, `description` | Optional; the description should stay under 280 characters. |

Every build (and `npm run places`):

1. **Checks** the blocks and reports errors and warnings (unknown fields, duplicates
   by name or by position < 20 m, the same city written in two ways, a place more
   than 50 km away from the rest of its city…). The page shows the most used
   spelling of a city.
2. **Fills in missing positions**, written back into the file: from the Google
   Maps link (the place pin, a `query=lat,lng` or the map centre; short
   `maps.app.goo.gl` links are expanded by following their redirect), otherwise
   from the address with [Nominatim](https://nominatim.org) (OpenStreetMap; ≤ 1
   request per second). Lookups are done once — the result is saved in the file —
   and never break the build; `--offline` skips them. Check the positions found
   (they are listed in the report).
3. **Links posts**: posts whose data row has `§local_<id>` and the `beers:` pairs
   (exact brewery + name match, as in the known beers list). The **last visit**
   becomes the date of the newest `§local_<id>` post when it is newer than the
   `visited` value (a more precise date of the same month or year also replaces
   it); a later date written by hand is kept. `beers:` links never change it.
4. **Tidies the file**: blocks sorted by country → city → name, keys in a fixed
   order, comments kept with their block, and the previous version saved as
   `content/places.bak.txt` (only when the file changes). If a line cannot be
   read at all, the file is not rewritten until it is fixed.
5. Writes `site/data/places.json` and `content/places.report.txt` (both the
   backup and the report are git-ignored).

There is no status: every place in the list has been visited and rated; a place
that closes is simply deleted.

## Output data

`site/data/posts.json` — published posts (see [What is published](#what-is-published)), newest first:

```json
{
  "id": "18337507654268307",
  "type": "carousel",
  "takenAt": "2026-07-22T17:02:03.000Z",
  "month": "2026-07",
  "caption": "Bitter de estilo ingles de @basquelandbrew…",
  "hashtags": ["birra", "cerveza", "bitter", "beer"],
  "beer": {
    "brewery": ["basqueland"], "name": "gran_norte", "style": ["bitter"],
    "abv": 4.6, "rating": 6, "country": "spain", "province": "guipuzcoa"
  },
  "media": [{ "kind": "image", "src": "media/18337507654268307.jpg" }]
}
```

- `id`: Instagram media id of the first photo/video. It stays the same across
  exports, so re-importing updates posts instead of duplicating them.
- `type`: `image` (one photo) or `carousel` (several photos).
- `beer`: always present, with `abv` and `rating` always set; `brewery`, `name`,
  `style`, `country` and `province` may be missing if they were not in the caption.
- `media`: photos of the post, in order (several for a carousel); `src`
  is relative to `site/`. See [Media](#media).

`site/data/meta.json` — last update time, processed exports and filter facets:
counts per type, month, hashtag, brewery, style, country, province and rating,
plus the ABV range.

## Media

Photos are published **at their original size and quality**: they are copied
byte for byte from the export ZIP into `site/media/`, never resized or
re-encoded. The page fits them to the layout with HTML/CSS only. Only the photos
of published posts are copied (no videos).

- Instagram names many photos `.heic` or `.webp`, but in the export they are
  JPEG data, so every photo is saved as `<id>.jpg` and works in all browsers.
  The media step checks each file's real format and warns if one is not a JPEG
  (e.g. a true HEIC, which only Safari can show).
- Files already in `site/media/` are not copied again (ids never change), so
  imports after the first one are fast. Files no longer used by any published
  post are deleted; a post whose file is in neither this export nor
  `site/media/` is reported as missing.
- Current size: 837 photos, ~190 MB.

Display rules (no resizing, only HTML/CSS):

- Grid tiles: `<img loading="lazy" decoding="async">`, absolutely positioned in a
  square box with `object-fit: cover`, so full-size files are only downloaded
  when scrolled into view.
- Viewer: the photo fills its area with `object-fit: contain` (whole photo visible).

## Website

`site/` is a plain static site (HTML, CSS and JavaScript modules, no build step
and no libraries), in Spanish, dark theme. Preview it with `npm run serve` and
open <http://localhost:8080> (opening `index.html` directly does not work because
browsers block loading the JSON files from `file://`).

It has three pages, linked from the header: **Cervezas** (`index.html`, the search
page, which opens first), **Mapas** (`mapas.html`, see [Maps page](#maps-page))
and **Lista** (`lista.html`, see [List page](#list-page)).
On phones the header summary line is hidden (the same totals are shown below it).

All pages link to MetalJare on [Instagram](https://www.instagram.com/metaljare/)
and [YouTube](https://www.youtube.com/@MetalJare) (opening in a new tab): icon
buttons in the header on desktop, and icon + name buttons in the footer on every
screen size. The links are plain HTML in each page.

The section nav (Cervezas · Mapas · Lista · Locales) is always on the left, right
after the logo. On phones (< 600 px) it shows icons only (the names stay for
screen readers and as tooltips) so it fits next to the logo.

### Search page
- **Grid:** square photo cards. On the photo: ABV badge (top left), rating badge
  (🍺 N, top right) and number of photos for carousels. Below: beer name, brewery,
  style, and country/province with small flags. Cards are added 36 at a time
  while scrolling.
- **Search:** free text over name, brewery, style, country (also in Spanish),
  province and caption text; accent-insensitive, all words must match. Hashtags
  are not searched.
- **Filters:** only on the beer data: rating (jares) and ABV ranges, date range
  with year shortcuts, and searchable lists (with flags) for country, province,
  brewery and style. Several values in one list mean "any of them"; different
  filters are combined. Counts next to each option show how many beers it would
  give with the other filters applied.
- **Beers per jares:** the rating filter starts with a small column chart, one
  column per value 0–10, with the number of beers that got it (following the
  other filters, so it also works per country, style, year…). Click a column to
  show only that value (`?ratingMin=7&ratingMax=7`), click it again to clear,
  Shift + click to extend the range.
- **Order:** newest, oldest, best rated, strongest, name A–Z.
- **Layout:** on desktop (≥ 960 px) the filters are a sidebar and the order menu
  sits in the header. On smaller screens a funnel button next to the search box
  opens a slide-in panel with the order menu and all the filters.
- **Viewer:** click a card to see the photos (whole photo visible; carousel with
  arrows, dots and swipe), the 10-jar rating meter, specs and the caption (with
  @mentions linked to Instagram). Hashtags are not shown. Brewery, style, country
  and province are buttons that filter the grid. Keyboard: ←/→ next photo/post,
  Esc closes.
- **Shareable URLs:** filters, order and the open post are kept in the address
  (e.g. `?country=belgium&ratingMin=8&sort=rating&post=…`), so any view can be
  bookmarked or shared, and the browser Back button closes the viewer.

### Maps page

`mapas.html` shows the beers by place, with two tabs (`#mundo`, `#espana`):

- **Mundo:** world map coloured by the number of beers per country. The UK is
  drawn as England, Scotland, Wales and Northern Ireland, matching the tags; beers
  tagged only `#uk` appear in the ranking with `*` (no shape of their own). Zone
  shortcuts: Mundo, Europa, América, Asia.
- **España:** Spanish beers by province, with autonomous-community borders and
  the Canary Islands in an inset.
- **Colours:** 0, 1–2, 3–9, 10–24, 25–49, 50–99 and 100+ beers (legend under the
  map; thresholds in `site/js/geo-stats.js`). Very small places (Andorra,
  Singapore…) also get a dot so they can be seen and tapped.
- **Interaction:** hover shows flag, name and count (mouse); click or tap selects a
  place and shows its card: number of beers and share of the total, average
  rating and ABV, breweries, top styles and the best-rated beer. The card links to
  the search page filtered by that place (`./?country=belgium`,
  `./?country=spain&province=madrid`); Spain's card also opens the provinces map.
- **Zoom:** mouse wheel, double click, pinch, drag to move, and the + / − / ⟲
  buttons. On phones a one-finger swipe scrolls the page until the map is zoomed
  in, then it moves the map. On narrow phones the world map uses a taller frame
  and starts zoomed in to fill it ("Mundo" shows the whole world).
- **Ranking:** every place sorted by beers, with flag and bar (log scale);
  clicking a row selects it and zooms the map to it.

### Map data

The shapes are generated once with `npm run maps` and committed in
`site/data/maps/` (`world.json` about 380 KB, `spain.json` about 100 KB; less
when gzipped by the web server), so the page needs no map service:

- World: [Natural Earth](https://www.naturalearthdata.com) 1:50m countries
  (public domain), plus the UK nations from Natural Earth map units.
- Spain: [es-atlas](https://github.com/martgnz/es-atlas) provinces and
  autonomous communities, data © [Instituto Geográfico Nacional](https://www.ign.es)
  (CC BY 4.0, credited in the page footer).
- The script projects the shapes (Equal Earth for the world, Mercator for Spain)
  into small SVG paths, and adds the tables that link data slugs to shapes:
  countries by the ISO codes in `config/flags.json`, provinces by the INE codes in
  `config/geo.json` (all 52 provinces already listed).
- Sources are cached in `.work/maps/`; `npm run maps -- --force` downloads them
  again. The script prints any slug with no shape.

When a new country appears in the data, add it to `config/flags.json` and run
`npm run flags` and `npm run maps`. A new province only needs `config/geo.json`
if its slug is not one of the 52 listed (or add an alias in `config/aliases.json`).

### List page

`lista.html` is a plain list (no photos or ratings) of every known beer from the
[known beers list](#known-beers-list) plus the posts, sorted by brewery and name,
to check quickly whether a beer was already drunk and whether it has a post:

- Each row: status badge (**Publicada**, **WIP** = photo ready, **Sin
  publicar**), brewery and beer name, and a **Ver** link that opens the post on
  the search page (`Ver (2)` when there are several).
- Search box over brewery and name (accent-insensitive, all words must match).
- Status chips: Todas, Publicadas, Foto lista (WIP), Sin publicar, with counts
  for the current search.
- The address keeps the filters (`lista.html?q=basqueland&status=missing`).

### Locales page

`locales.html` lists the places of [`content/places.txt`](#places-list-locales)
with a street map. Everything runs in the browser (no backend):

- **Cards:** name, rating as 5 beer jars, types, flag + city, address,
  description, taps and tags, last visit, thumbnails of the beers posted there
  (→ the beer on the search page) and buttons *Google Maps* (the `maps` link, or
  a search for name + address), *Cómo llegar* (Google Maps directions to the
  position), web, Instagram and *Ver en el mapa*.
- **Search and filters:** text (name, city, address, description, tags, type,
  country; accents ignored), type chips, minimum rating (`2+`…`5` jars), country
  and city lists with counts (cities follow the selected countries). Sort by
  rating, last visit, name, city or distance. The address keeps the state
  (`?type=taproom&city=madrid&min=4&place=la_tape`).
- **Map:** [MapLibre GL JS](https://maplibre.org) drawing
  [OpenFreeMap](https://openfreemap.org) vector tiles (free, no key) with a
  dark style tuned to the site colours and Spanish place names. Markers are
  grouped into clusters, coloured by rating and show the number of jars; a
  click opens a popup with *Ver ficha* / *Cómo llegar*. *Solo lo visible en el
  mapa* limits the list to the current map view. On screens ≥ 1200 px the list
  and the map are side by side; on smaller screens a *Lista | Mapa* switch shows
  one of them, and the map code (≈ 1.7 MB) is only loaded when the map is first
  shown. Without WebGL the list keeps working and the map shows a message.
- **Cerca de mí:** asks the browser for the location (after a tap), then sorts
  by distance, shows the distance on each card, draws a blue dot and lets you
  limit the radius (1, 5, 25, 100 km). If the location is refused or unavailable,
  right-click / long-press on the map or *Usar el centro del mapa* sets the
  reference point. The position is never sent anywhere nor written in the
  address (`near=1` only asks again when the permission is already granted).
- On the search page, the viewer of a beer linked to a place shows
  *Local: 📍 La Tape* → `locales.html?place=la_tape`.

Map assets are stored in the repository (`npm run vendor`): the pinned MapLibre
release (checked by SHA-256, licence included) in `site/vendor/maplibre/`, and
the style in `site/data/maps/locales-style.json` (OpenFreeMap *dark* with the
site colours, unused sources and missing icons removed). Only the map tiles,
fonts and icons are loaded from OpenFreeMap at runtime; the attribution
(OpenFreeMap, OpenMapTiles, OpenStreetMap) is shown on the map and in the
footer.

### Flags

Small flag images are stored in `site/flags/` (about 120 KB), so the page does
not depend on other websites. `npm run flags` downloads the missing ones:

- Countries: 80 px PNGs from [flagcdn.com](https://flagcdn.com) (public-domain
  flags), by the ISO code in `config/flags.json` (`england` → `gb-eng`, …).
- Provinces: thumbnails of the Wikimedia Commons file named in
  `config/flags.json`. A Coruña, Castellón and Valencia have no provincial flag,
  so they use their autonomous community's flag (Galicia, Comunitat Valenciana).
- `site/flags/index.json` lists the available flags (the page shows no flag for
  values that have none) and `site/flags/credits.html` lists authors and
  licences, linked from the page footer (some province flags are CC BY-SA).

When a new country or province appears in the data, add it to
`config/flags.json` and run `npm run flags` (`-- --force` re-downloads all).

Captions are always inserted as text (never as HTML), so caption content cannot
inject markup into the page.

## Hosting

`site/` is plain static files: any web server can host it. The one requirement is
that the server sends **`.mjs` files with a JavaScript MIME type**. The map
library (`site/vendor/maplibre/maplibre-gl.mjs`) is an ES module, and its worker
(`maplibre-gl-worker.mjs`, a name fixed inside the library) is loaded as a module
too. Browsers refuse modules sent as `application/octet-stream`, and the map on
the Locales page then stays empty.

| Server | `.mjs` handled? | What to do |
| --- | --- | --- |
| `npm run serve` | yes | nothing |
| GitHub Pages | yes | nothing |
| Firebase Hosting | yes (`text/javascript`) | nothing; the header below is optional |
| nginx | **no**: its `mime.types` has no `mjs` entry, even in the latest version | add the setting below |

**nginx**: put `root` at the `server` level (not inside `location /`) and add the
`.mjs` location, then run `sudo nginx -t && sudo nginx -s reload` (on Windows:
`nginx -t` and `nginx -s reload` from the nginx folder):

```nginx
server {
    listen 80;
    root   /path/to/site;              # here, so the .mjs location inherits it

    location / {
        index index.html;
    }

    location ~* \.mjs$ {
        types { text/javascript mjs; }
    }
}
```

If `root` is only inside `location /`, the `.mjs` location falls back to nginx's
default folder and the map files return 404.

Do not add a bare `types { … }` line to the `server` block. A `types` block
replaces the whole inherited list, so `.html`, `.css` and the others would lose
their types. Adding it next to `include mime.types;` in the `http` block also
works, because there both lists are merged.

**Firebase Hosting** (optional, to make the type explicit), in `firebase.json`:

```json
{
  "hosting": {
    "public": "site",
    "headers": [
      { "source": "**/*.mjs",
        "headers": [{ "key": "Content-Type", "value": "text/javascript; charset=utf-8" }] }
    ]
  }
}
```

To check a server, run `curl -sI https://<host>/vendor/maplibre/maplibre-gl.mjs`. The
reply must show `Content-Type: text/javascript` (or `application/javascript`).

## Project layout

```
docs/                        plans of the features (locales-plan.md)
content/places.txt           hand-kept list of places for the Locales page (committed)
config/aliases.json          typo/variant fixes for beer values
config/flags.json            country → ISO code and province → Wikimedia file, for flags
config/geo.json              province → INE code, to place provinces on the Spain map
exports/                     export ZIPs (git-ignored)
scripts/build.js             command line entry point
scripts/extract/from-export.js  ZIP → raw posts (only posts_*.json and reels.json are read)
scripts/transform.js         raw posts → site posts, beer row parser, checks
scripts/merge.js             merge with existing data, facet counts
scripts/media.js             copies the original photos from the ZIP to site/media
scripts/serve.js             local preview server (npm run serve)
scripts/fetch-flags.js       downloads flag images and credits (npm run flags)
scripts/fetch-maps.js        builds the map shapes (npm run maps)
scripts/known.js             known beers list: parser, matching with posts, report
scripts/places.js            places list: parser, checks, positions, post links, tidy write-back, report
scripts/fetch-vendor.js      downloads MapLibre and the map style (npm run vendor)
scripts/lib/zip.js           dependency-free ZIP reader
scripts/lib/text.js          fixes Instagram's broken accents/emoji encoding
scripts/lib/geo.js           TopoJSON decoding, projections, SVG path encoding
scripts/test/                unit tests (pipeline, geometry and site logic)
site/index.html              the search page (main page)
site/mapas.html              the maps page
site/lista.html              the known beers list page
site/locales.html            the places page (list + street map + near me)
site/styles.css              styles (responsive, dark theme)
site/js/app.js               search page behaviour: grid, filters, viewer, URL state
site/js/maps.js              maps page behaviour: tabs, cards, ranking, links
site/js/map-view.js          interactive SVG map: colours, tooltip, pan and zoom
site/js/geo-stats.js         pure per-place statistics and colour classes (unit tested)
site/js/known.js             list page behaviour: search, status chips, rows
site/js/places.js            places page behaviour: cards, filters, near me, list ↔ map
site/js/places-map.js        MapLibre street map: clustered markers, popups, reference point
site/js/filters.js           pure filter/sort/label logic (unit tested)
site/js/dom.js               small DOM helpers shared by the pages
site/data/                   generated JSON consumed by the site (maps/ from npm run maps and npm run vendor, known.json, places.json)
site/vendor/maplibre/        MapLibre GL JS (BSD-3), stored so no CDN is needed
site/media/                  original photos (.jpg) of the published posts
site/flags/                  country/province flag images, index.json, credits.html
```

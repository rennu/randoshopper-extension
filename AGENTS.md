# Randoshopper – working notes

Chrome MV3 extensions that overlay shops/food/water/etc. along a route on a route-planner map.
Not a git repo. Two sibling extensions: `rwgps-extension\` (Ride with GPS) and `komoot-extension\` (Komoot).
Test data: `test-data\` (`payload-to-server.json` = request shape, `response-from-server.json` = GeoJSON reply, sample `.gpx`).

## Architecture (same in both extensions)
- `page.js` – runs in the page's MAIN world (`run_at: document_start`). Does everything: finds the map object, reads the route, builds the payload, draws markers/popups and the side panel. No extension APIs available here.
- `relay.js` – isolated-world bridge. Forwards `window.postMessage` `randoshopper-request` -> `chrome.runtime.sendMessage` and replies with `randoshopper-response`. Also exposes the logo URL to `page.js` via `document.documentElement.dataset.randoshopperLogo` (`logo.svg` is a web_accessible_resource; master copy in `icons\logo.svg`, copied into both extension folders).
- `background.js` – service worker. POSTs the payload to `https://randoshopper.sloth.fi/api/route` (host permission in `manifest.json`) and returns the JSON.
- Backend gets the simplified route; replies GeoJSON; `toItems()` in `page.js` filters features into categories.

## rwgps-extension\page.js layout (search the `// ----------` section comments)
- Top: `CATEGORIES` list (id, label, icon, color, `test(tags)`), the way to add/remove item types. Shelter exclusions in `SHELTER_EXCLUDED_TYPES`.
- geometry helpers: `simplify`, `dedupe`, `signature`.
- finding the map: RWGPS uses a Mapbox/MapLibre GL map. Captured by an `Object.prototype._listeners` setter hook and a `Function.prototype.bind` hook, with `scanForMap` as fallback.
- reading the route: `routeFromMap(map)` reads only `geojson` sources (route is a UUID-named GeoJSON source; layers `<uuid>_1_target/_casing/_paved/_unpaved/_unknown`). Basemap is vector (`rwgps:vector`) and must be ignored (an earlier bug picked `path_track_access_no_outer`). Falls back to `querySourceFeatures`, then to `networkRoute` sniffed from fetch/XHR JSON (`hookNetwork`).
- panel: injected into the right sidebar (`[class*="_PlannerSidebar_"]`, class names are hashed so match on the prefix; sample HTML in `test-data\rwgps-menu.html`) just before the `[class*="_aboveClearAll_"]` hr, i.e. above "Delete All" (falls back to appending at the end of the sidebar). `mountPanel()` in `tick()` re-attaches it after React re-renders and removes it outside the planner. Open by default.
- backend, markers, main loop `tick()` every 1500 ms.
- RWGPS **Google basemap mode**: RWGPS then keeps a styleless 0x0 Mapbox map (`getStyle()` undefined) and draws the route as `google.maps.Polyline`s. The Google map and polylines are captured via an `Object.prototype.__e3_` setter (`state.gmap`, `state.gpolys`). `pickMap()` (called from `tick()`) uses the Mapbox map when it has a style and nonzero size, else `googleShim()` (wraps the Google map with `project`/`on`/`getCanvasContainer` via an `OverlayView` projection). `googleRoute()` reads the polylines: each leg is drawn twice (casing + stroke), so dedupe and skip paths under 10 points; each leg is a separate segment. When switching basemaps RWGPS creates new Mapbox instances, so `capturedMap` is replaced whenever the old one is detached or zero-size (`capturedStale()`). `currentRoute()` falls back to `networkRoute`. Mapbox GeoJSON reads also use async `src.getData()` (cached in `geoDataCache`). Console: `randoshopper.debugRouteCandidates()`. Not implemented for the other sites.
- Planner URLs matched by `/routes/(new|<id>/edit)`.

- Komoot panel: same idea, mounted by `mountPanel()` into `#side-panel` (stable id; css-* classes are hashed), inside `side-panel > scroll container > wrapper` after the last section; sample HTML in `test-data\komoot-menu.html`. Only on `/plan`. Open by default.
- Combined extension (`randoshopper-extension\`, "Randoshopper"): one manifest with a MAIN-world content script per site (`komoot.js`, `rwgps.js`, `garmin.js`, `trailmap.js` are copies of the per-site `page.js` with the panel title changed) and shared `relay.js`/`background.js`. Re-copy from the per-site folders when they change (replace the `title.append("...shopper")` line with "Randoshopper").
- Trailmap panel (`trailmap-extension\`, "Trailshopper", copied from rwgps-extension, `https://web.trailmap.fi/*`): MapLibre GL map; panel is an accordion (copies the site's `.MuiAccordion-root` className) placed after the last accordion in `.MuiDrawer-paper`; that selector doubles as the "in planner" check. Route layer names are unverified (`routeFromMap` takes the longest geojson line source). Samples: `test-data\trailmap-*.html`.
- Garmin panel (`garmin-extension\`, "Garminshopper", copied from rwgps-extension): mounted by `mountPanel()` right after the "Course Options" section (`[class*="RoutingOptions_titleWithEdit"]`.parentElement); sample HTML in `test-data\garmin-connect-menu.html`. The panel only exists while that section exists, which doubles as the "in planner" check. The map is **Leaflet** (`test-data\garmin-connect-full.html`): captured via `Object.prototype._mapToAdd`/`_map` setters, with a React fiber fallback; markers use `latLngToContainerPoint`; `routeFromMap` chains connected polylines from `map.eachLayer`. Unverified on the live site.

## Workflow when changing something
1. Read the relevant section of `page.js` (use grep for the section comment, then view a range).
2. Edit with the edit tool (no PowerShell file writes).
3. Validate syntax: `node --check <ext>\page.js` (and relay/background if touched). It is browser-only code, so no unit tests.
4. Tell the user to reload the extension at `chrome://extensions` and reload the page; the user tests in the browser and reports back.
5. Keep the two extensions' behavior in sync when a change applies to both (popup close button, panel minimized, etc.).

## Debugging
Debug logging was removed. If route detection breaks again, temporarily add a `console.log` dump of `map.getStyle().layers` filtered to non-vector/raster sources (look for GeoJSON sources with line layers and check coordinate counts), then remove it after. Ignore console noise from the sites (Permissions-Policy warnings, Amplitude/Engagement `ERR_BLOCKED_BY_CLIENT`).

## User preferences
- Replies short (under ~100 words).
- Popups have an x button and close on map click.
- Panel minimized by default.

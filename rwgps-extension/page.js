(() => {
  if (window.__randoshopperLoaded) return;
  window.__randoshopperLoaded = true;

  const DEFAULT_PADDING = 1500;
  const SIMPLIFY_TOLERANCE_M = 25;
  const MAX_POINTS = 150;
  // The backend example payload lists coordinates as [lat, lon].
  const PAYLOAD_LAT_FIRST = true;

  const SHELTER_EXCLUDED_TYPES = new Set(["public_transport", "bus_stop", "lean_to_bus"]);
  const CATEGORIES = [
    { id: "beach", label: "Beaches", icon: "🏖️", color: "#f2c94c", test: (t) => t.natural === "beach" || t.leisure === "beach_resort" || t.leisure === "swimming_area" },
    { id: "bike", label: "Bike shops", icon: "🚲", color: "#2d9cdb", test: (t) => t.shop === "bicycle" },
    { id: "camp", label: "Camp sites", icon: "⛺", color: "#27ae60", test: (t) => t.tourism === "camp_site" },
    { id: "convenience", label: "Convenience stores", icon: "🏪", color: "#9b51e0", test: (t) => t.shop === "convenience" },
    { id: "water", label: "Drinking water", icon: "🚰", color: "#56ccf2", test: (t) => t.amenity === "drinking_water" || t.man_made === "water_tap" },
    { id: "fastfood", label: "Fast food", icon: "🍔", color: "#eb5757", test: (t) => t.amenity === "fast_food" },
    { id: "foodcourt", label: "Food courts", icon: "🍱", color: "#f2994a", test: (t) => t.amenity === "food_court" },
    { id: "fuel", label: "Fuel stations", icon: "⛽", color: "#4f4f4f", test: (t) => t.amenity === "fuel" },
    { id: "grave", label: "Grave yards", icon: "🪦", color: "#828282", test: (t) => t.amenity === "grave_yard" || t.landuse === "cemetery" },
    { id: "hotel", label: "Hotels", icon: "🏨", color: "#bb6bd9", test: (t) => t.tourism === "hotel" },
    { id: "icecream", label: "Ice cream", icon: "🍦", color: "#ff80ab", test: (t) => t.amenity === "ice_cream" || t.shop === "ice_cream" },
    { id: "kiosk", label: "Kiosks", icon: "🛒", color: "#e67e22", test: (t) => t.shop === "kiosk" },
    { id: "cafe", label: "Coffee shops", icon: "☕", color: "#8d6e63", test: (t) => t.amenity === "cafe" },
    { id: "pharmacy", label: "Pharmacies", icon: "💊", color: "#e74c3c", test: (t) => t.amenity === "pharmacy" },
    { id: "pub", label: "Pubs", icon: "🍺", color: "#d4a017", test: (t) => t.amenity === "pub" },
    { id: "restaurant", label: "Restaurants", icon: "🍽️", color: "#c0392b", test: (t) => t.amenity === "restaurant" },
    { id: "shelter", label: "Shelters", icon: "🛖", color: "#6d4c41", test: (t) => (t.amenity === "shelter" && !SHELTER_EXCLUDED_TYPES.has(t.shelter_type)) || t.tourism === "wilderness_hut" || t.tourism === "alpine_hut" },
    { id: "supermarket", label: "Supermarkets", icon: "🛍️", color: "#16a085", test: (t) => t.shop === "supermarket" },
    { id: "vending", label: "Vending machines", icon: "🥤", color: "#7f8c8d", test: (t) => t.amenity === "vending_machine" },
  ];

  const state = {
    map: null,
    route: null,
    routeSig: null,
    routeSource: null,
    networkRoute: null,
    items: [],
    hidden: false, searched: false,
    enabled: new Set(), // empty = no filtering
    padding: DEFAULT_PADDING,
    busy: false,
    auto: false,
    only24h: false,
    nameQuery: "",
    lastSearchedSig: null,
    debounce: null,
    debugLines: false,
    routeSegments: null,
  };
  window.randoshopper = state;

  // ---------- geometry helpers ----------
  function simplify(route) {
    const lat0 = route[0][1] * (Math.PI / 180);
    const kx = 111320 * Math.cos(lat0);
    const ky = 110540;
    const pts = route.map(([lon, lat]) => [lon * kx, lat * ky]);
    const dp = (tol) => {
      const keep = new Uint8Array(pts.length);
      keep[0] = keep[pts.length - 1] = 1;
      const stack = [[0, pts.length - 1]];
      while (stack.length) {
        const [a, b] = stack.pop();
        let maxD = 0, idx = -1;
        const [ax, ay] = pts[a], [bx, by] = pts[b];
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        for (let i = a + 1; i < b; i++) {
          let t = len2 ? ((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / len2 : 0;
          t = Math.max(0, Math.min(1, t));
          const d = Math.hypot(pts[i][0] - (ax + t * dx), pts[i][1] - (ay + t * dy));
          if (d > maxD) { maxD = d; idx = i; }
        }
        if (maxD > tol && idx > 0) {
          keep[idx] = 1;
          stack.push([a, idx], [idx, b]);
        }
      }
      return route.filter((_, i) => keep[i]);
    };
    let tol = SIMPLIFY_TOLERANCE_M;
    let out = dp(tol);
    while (out.length > MAX_POINTS) { tol *= 1.5; out = dp(tol); }
    return out;
  }

  function dedupe(route) {
    const out = [];
    for (const p of route) {
      const q = out[out.length - 1];
      if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p);
    }
    return out;
  }

  function signature(route) {
    const m = route[Math.floor(route.length / 2)];
    return [route.length, route[0], m, route[route.length - 1]].join("|");
  }

  // ---------- finding the map ----------
  const isMap = (o) =>
    o && typeof o === "object" && typeof o.project === "function" && typeof o.unproject === "function" &&
    typeof o.getStyle === "function" && typeof o.on === "function";

  function asMap(o) {
    if (!o || typeof o !== "object") return null;
    if (isMap(o)) return o;
    try {
      if (typeof o.getMap === "function") { const m = o.getMap(); if (isMap(m)) return m; }
      if (isMap(o.current)) return o.current;
      if (o.current && typeof o.current.getMap === "function") { const m = o.current.getMap(); if (isMap(m)) return m; }
      if (isMap(o._map)) return o._map;
      if (isMap(o.map)) return o.map;
    } catch (_) { /* ignore */ }
    return null;
  }

  function findMapInFiberTree(rootFiber) {
    const stack = [rootFiber];
    let visited = 0;
    while (stack.length && visited++ < 200000) {
      const f = stack.pop();
      if (!f) continue;
      const candidates = [f.stateNode, f.ref, f.memoizedProps && Object.values(f.memoizedProps)];
      const flat = [];
      for (const c of candidates) Array.isArray(c) ? flat.push(...c) : flat.push(c);
      let h = f.memoizedState;
      let guard = 0;
      while (h && typeof h === "object" && guard++ < 50) {
        flat.push(h.memoizedState);
        if (h.queue) flat.push(h.queue.lastRenderedState);
        h = h.next;
      }
      for (const c of flat) {
        const m = asMap(c);
        if (m) return m;
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    return null;
  }

  function isRealMap(m) {
    try {
      return isMap(m) && typeof m.getSource === "function" && typeof m.getCanvas === "function" &&
        typeof m.getContainer === "function" && m.getContainer() instanceof Element;
    } catch (_) { return false; }
  }

  const capturedStale = () => {
    try { const c = state.capturedMap && state.capturedMap.getContainer(); return !c || !c.isConnected || c.offsetWidth === 0; } catch (_) { return true; }
  };

  // Mapbox's Evented does `this._listeners = this._listeners || {}` in on(), so an
  // inherited setter sees every evented object, including the map itself.
  (function hookEventedCapture() {
    Object.defineProperty(Object.prototype, "_listeners", {
      configurable: true,
      get() { return undefined; },
      set(v) {
        Object.defineProperty(this, "_listeners", { value: v, writable: true, configurable: true, enumerable: true });
        try {
          if (this !== state.capturedMap && capturedStale() && isRealMap(this)) state.capturedMap = this;
        } catch (_) { /* ignore */ }
      },
    });
  })();

  // Google Maps mode: RWGPS keeps a styleless 0x0 Mapbox map and draws with google.maps instead.
  // Every MVCObject gets `__e3_` once a listener is added, so a prototype setter sees them all.
  state.gpolys = new Set();
  (function hookGoogleCapture() {
    Object.defineProperty(Object.prototype, "__e3_", {
      configurable: true,
      get() { return undefined; },
      set(v) {
        Object.defineProperty(this, "__e3_", { value: v, writable: true, configurable: true, enumerable: false });
        try {
          if (typeof this.getDiv === "function" && typeof this.getBounds === "function" && typeof this.getZoom === "function") state.gmap = this;
          else if (typeof this.getPath === "function" && typeof this.setPath === "function") state.gpolys.add(this);
        } catch (_) { /* ignore */ }
      },
    });
  })();

  // Mapbox GL binds its event handlers to the map instance in the constructor.
  (function hookMapCapture() {
    const origBind = Function.prototype.bind;
    Function.prototype.bind = function (thisArg, ...rest) {
      try {
        if (thisArg && typeof thisArg === "object" && thisArg !== state.capturedMap && capturedStale() && isRealMap(thisArg)) {
          state.capturedMap = thisArg;
        }
      } catch (_) { /* ignore */ }
      return origBind.call(this, thisArg, ...rest);
    };
  })();

  // Last resort: look for a map object on window, on the map DOM elements and one level below.
  function scanForMap() {
    const seenObjs = new Set();
    const check = (o) => {
      if (!o || (typeof o !== "object" && typeof o !== "function") || seenObjs.has(o)) return null;
      seenObjs.add(o);
      const m = asMap(o);
      return isRealMap(m) ? m : null;
    };
    const roots = [window, ...document.querySelectorAll(".mapboxgl-map, .maplibregl-map, canvas")];
    for (const root of roots) {
      let keys = [];
      try { keys = Object.getOwnPropertyNames(root); } catch (_) { /* ignore */ }
      for (const k of keys) {
        let v;
        try { v = root[k]; } catch (_) { continue; }
        let m = check(v);
        if (m) return m;
        if (v && typeof v === "object" && !(v instanceof Node)) {
          let sub = [];
          try { sub = Object.getOwnPropertyNames(v).slice(0, 80); } catch (_) { /* ignore */ }
          for (const s of sub) {
            try { m = check(v[s]); } catch (_) { continue; }
            if (m) return m;
          }
        }
      }
    }
    return null;
  }

  function findMap() {
    if (state.capturedMap) return state.capturedMap;
    if (document.querySelector(".mapboxgl-map, .maplibregl-map")) return scanForMap();
    return null;
  }

  // Google basemap mode: expose the google.maps.Map through the small subset of the Mapbox API we use.
  function googleShim(g) {
    if (state.gshim && state.gshim.g === g) return state.gshim;
    const ov = new google.maps.OverlayView();
    ov.onAdd = ov.draw = ov.onRemove = () => {};
    ov.setMap(g);
    const off = { x: -1e5, y: -1e5 };
    state.gshim = {
      g,
      isGoogle: true,
      getContainer: () => g.getDiv(),
      getCanvasContainer: () => g.getDiv(),
      project([lon, lat]) {
        try {
          const pr = ov.getProjection();
          const p = pr && pr.fromLatLngToContainerPixel(new google.maps.LatLng(lat, lon));
          return p ? { x: p.x, y: p.y } : off;
        } catch (_) { return off; }
      },
      on(ev, fn) {
        const evs = ev === "move" ? ["bounds_changed", "zoom_changed", "center_changed"] : ev === "resize" ? ["bounds_changed"] : [ev];
        evs.forEach((e) => g.addListener(e, fn));
      },
    };
    return state.gshim;
  }

  // The Google map is only used while the (styleless, 0x0) Mapbox map is not the visible one.
  function pickMap() {
    const mb = findMap();
    let mbOk = false;
    try { mbOk = !!(mb && mb.getStyle && mb.getStyle() && mb.getContainer().offsetWidth > 0); } catch (_) { /* ignore */ }
    if (mbOk) return mb;
    const g = state.gmap;
    try {
      if (g && window.google && google.maps && g.getDiv().isConnected && g.getDiv().offsetWidth > 0) return googleShim(g);
    } catch (_) { /* ignore */ }
    return mb;
  }

  // Each route leg is drawn as two identical polylines (casing + stroke); short ones are connector stubs.
  function googleRoute() {
    const seen = new Set();
    const segments = [];
    for (const p of state.gpolys) {
      try {
        if (!p.getMap() || p.get("visible") === false) continue;
        const path = p.getPath();
        const n = path.getLength();
        if (n < 10) continue;
        const pts = [];
        for (let i = 0; i < n; i++) { const ll = path.getAt(i); pts.push([ll.lng(), ll.lat()]); }
        const key = n + "|" + pts[0] + "|" + pts[n - 1];
        if (seen.has(key)) continue;
        seen.add(key);
        segments.push(pts);
      } catch (_) { /* ignore */ }
    }
    return segments.length ? { segments, layer: "google" } : null;
  }


  // ---------- reading the route ----------
  function lineCoords(geom, out) {
    if (!geom) return;
    if (geom.type === "LineString") out.push(...geom.coordinates);
    else if (geom.type === "MultiLineString") geom.coordinates.forEach((l) => out.push(...l));
    else if (geom.type === "GeometryCollection") geom.geometries.forEach((g) => lineCoords(g, out));
  }

  function geojsonLine(data, pred) {
    const out = [];
    if (!data || typeof data !== "object") return out;
    if (data.type === "FeatureCollection") data.features.forEach((f) => { if (!pred || pred(f)) lineCoords(f.geometry, out); });
    else if (data.type === "Feature") { if (!pred || pred(data)) lineCoords(data.geometry, out); }
    else lineCoords(data, out);
    return out.map((c) => [c[0], c[1]]);
  }

  // Like lineCoords(), but keeps each LineString part of a MultiLineString as its own
  // separate segment instead of concatenating them. A route's geometry can be split into
  // several genuinely disjoint pieces (e.g. an out-and-back with a gap, or ferry legs);
  // concatenating them end-to-end creates a fake straight "teleport" line between the end
  // of one piece and the start of the next, both visually (debug overlay) and in searches.
  function lineSegments(geom, out) {
    if (!geom) return;
    if (geom.type === "LineString") { if (geom.coordinates.length > 1) out.push(geom.coordinates.map((c) => [c[0], c[1]])); }
    else if (geom.type === "MultiLineString") geom.coordinates.forEach((l) => { if (l.length > 1) out.push(l.map((c) => [c[0], c[1]])); });
    else if (geom.type === "GeometryCollection") geom.geometries.forEach((g) => lineSegments(g, out));
  }
  function geojsonSegments(data, pred) {
    const out = [];
    if (!data || typeof data !== "object") return out;
    if (data.type === "FeatureCollection") data.features.forEach((f) => { if (!pred || pred(f)) lineSegments(f.geometry, out); });
    else if (data.type === "Feature") { if (!pred || pred(data)) lineSegments(data.geometry, out); }
    else lineSegments(data, out);
    return out;
  }

  // Minimal evaluator for mapbox/maplibre style layer filters (legacy array form and the
  // common subset of the expression form), so features hidden by a layer's `filter`
  // (e.g. "only show the selected route id out of several in one source") are excluded
  // even though the raw GeoJSON source still contains them.
  function filterFieldRef(props, operand) {
    if (Array.isArray(operand) && operand[0] === "get") return props[operand[1]];
    if (typeof operand === "string") return props[operand];
    return undefined;
  }
  function filterLiteral(operand) {
    if (Array.isArray(operand) && operand[0] === "literal") return operand[1];
    return operand;
  }
  function evalFilterExpr(expr, props) {
    if (!Array.isArray(expr) || !expr.length) return true;
    const op = expr[0];
    switch (op) {
      case "all": return expr.slice(1).every((e) => evalFilterExpr(e, props));
      case "any": return expr.slice(1).some((e) => evalFilterExpr(e, props));
      case "none": return expr.slice(1).every((e) => !evalFilterExpr(e, props));
      case "has": return Array.isArray(expr[1]) && expr[1][0] === "get" ? expr[1][1] in props : expr[1] in props;
      case "!has": return !evalFilterExpr(["has", expr[1]], props);
      case "==": return filterFieldRef(props, expr[1]) === filterLiteral(expr[2]);
      case "!=": return filterFieldRef(props, expr[1]) !== filterLiteral(expr[2]);
      case ">": return filterFieldRef(props, expr[1]) > filterLiteral(expr[2]);
      case ">=": return filterFieldRef(props, expr[1]) >= filterLiteral(expr[2]);
      case "<": return filterFieldRef(props, expr[1]) < filterLiteral(expr[2]);
      case "<=": return filterFieldRef(props, expr[1]) <= filterLiteral(expr[2]);
      case "in": {
        const v = filterFieldRef(props, expr[1]);
        const rest = expr.slice(2);
        const vals = rest.length === 1 && Array.isArray(rest[0]) && rest[0][0] === "literal" ? rest[0][1] : rest.map(filterLiteral);
        return Array.isArray(vals) && vals.includes(v);
      }
      case "!in": return !evalFilterExpr(["in", expr[1], ...expr.slice(2)], props);
      default: return true; // unrecognized operator: fail open rather than wrongly dropping real route points
    }
  }
  function layerFilterPredicate(map, layerId) {
    let filter;
    try { filter = map.getFilter(layerId); } catch (_) { filter = null; }
    if (!filter) return null;
    return (feature) => {
      try { return evalFilterExpr(filter, (feature && feature.properties) || {}); } catch (_) { return true; }
    };
  }

  const geoDataCache = {};
  // Console diagnostic: randoshopper.debugRouteCandidates()
  window.randoshopper.debugRouteCandidates = function () {
    const polys = [...state.gpolys].map((p) => {
      let len = -1, first, last, map = null;
      try { len = p.getPath().getLength(); first = p.getPath().getAt(0).toJSON(); last = p.getPath().getAt(len - 1).toJSON(); map = !!p.getMap(); } catch (_) { /* ignore */ }
      return { len, first, last, onMap: map };
    });
    console.log("[rs debug] google map:", state.gmap, "polylines:", polys.length);
    console.table(polys);
    const map = state.map;
    if (!map) { console.log("[rs debug] no map"); return; }
    if (!map.getStyle || !map.getStyle()) { console.log("[rs debug] map has no style", map); return; }
    const rows = [];
    for (const layer of map.getStyle().layers || []) {
      if (layer.type !== "line" || !layer.source) continue;
      const src = map.getSource(layer.source);
      if (!src || src.type !== "geojson") continue;
      let n = -1;
      try { n = map.querySourceFeatures(layer.source).length; } catch (_) { /* ignore */ }
      rows.push({ layer: layer.id, source: layer.source, hasData: !!src._data, cached: !!geoDataCache[layer.source], queryFeatures: n });
    }
    console.table(rows);
    console.log("routeFromMap:", routeFromMap(map), "map is current:", !!map.getStyle);
  };

  function routeFromMap(map) {
    let style;
    try { style = map.getStyle(); } catch (_) { return null; }
    if (!style) return null;
    const re = /route|track|plan|line/i;
    // RWGPS splits a route's geometry by surface type across several sibling layers
    // (`..._paved`/`_unpaved`/`_unknown`), each only a fragment of the full route.
    // Flattening a fragment's MultiLineString parts creates long straight "teleport"
    // lines between unrelated disjoint pieces, so these are never legitimate candidates
    // — the matching `..._target` layer already carries the complete, unsegmented route.
    const reSkip = /record|completed|highlight|hover|poi|label|arrow|cap|casing|outline|halo|heatmap|segment|waypoint|cue|_(paved|unpaved|unknown)$/i;
    let best = null;
    for (const layer of style.layers || []) {
      if (layer.type !== "line" || !layer.source) continue;
      if (reSkip.test(layer.id)) continue;
      const nameMatch = re.test(layer.id) || re.test(layer.source);
      const src = map.getSource(layer.source);
      if (!src || src.type !== "geojson") continue; // basemap vector layers are never the route
      let data = src._data;
      if (!data && typeof src.serialize === "function") data = src.serialize().data;
      const pred = layerFilterPredicate(map, layer.id);
      let segments = data && typeof data === "object" ? geojsonSegments(data, pred) : [];
      // Newer MapLibre keeps the GeoJSON in a worker: fetch it async and use the last resolved copy.
      if (!segments.length && typeof src.getData === "function") {
        try {
          const p = src.getData();
          if (p && typeof p.then === "function") p.then((d) => { geoDataCache[layer.source] = d; }).catch(() => {});
          else if (p) geoDataCache[layer.source] = p;
        } catch (_) { /* ignore */ }
        const cached = geoDataCache[layer.source];
        if (cached) segments = geojsonSegments(cached, pred);
      }
      if (!segments.length) {
        try {
          const feats = map.querySourceFeatures(layer.source);
          const out = [];
          feats.forEach((f) => { if (!pred || pred(f)) lineSegments(f.geometry, out); });
          segments = out;
        } catch (_) { /* ignore */ }
      }
      const total = segments.reduce((s, seg) => s + seg.length, 0);
      if (total > 1 && (!best || total > best.total)) {
        best = { segments, total, layer: layer.id };
      }
    }
    return best;
  }

  // Fallback: capture route geometry from the site's own API responses.
  function extractFromJson(root) {
    let best = [];
    const seen = new Set();
    const num = (v) => typeof v === "number" && isFinite(v);
    const visit = (o, depth) => {
      if (!o || typeof o !== "object" || depth > 12 || seen.has(o)) return;
      seen.add(o);
      if (Array.isArray(o)) {
        if (o.length > best.length && o.length > 1) {
          const f = o[0];
          let pts = null;
          if (f && num(f.lat) && (num(f.lng) || num(f.lon))) pts = o.map((p) => [p.lng ?? p.lon, p.lat]);
          else if (f && num(f.x) && num(f.y)) pts = o.map((p) => [p.x, p.y]);
          else if (f && f.location && num(f.location.lat) && num(f.location.lng)) pts = o.map((p) => [p.location.lng, p.location.lat]);
          else if (Array.isArray(f) && f.length >= 2 && num(f[0]) && num(f[1]) && o.every((p) => Array.isArray(p) && num(p[0]) && num(p[1]))) pts = o.map((p) => [p[0], p[1]]);
          if (pts && pts.every(([x, y]) => Math.abs(x) <= 180 && Math.abs(y) <= 90)) best = pts;
        }
        o.forEach((v) => visit(v, depth + 1));
      } else {
        if (o.type && (o.coordinates || o.features || o.geometry)) {
          const g = geojsonLine(o);
          if (g.length > best.length) best = g;
        }
        Object.values(o).forEach((v) => visit(v, depth + 1));
      }
    };
    visit(root, 0);
    return best;
  }

  function hookNetwork() {
    const handle = (url, text) => {
      const looksJson = !!text && (text[0] === "{" || text[0] === "[");
      const relevant = (/ridewithgps/.test(url) || url.startsWith("/")) && /rout|track|plan|direction|path/i.test(url);
      if (relevant && looksJson) {
        try {
          const pts = extractFromJson(JSON.parse(text));
          if (pts.length > 10) state.networkRoute = pts;
        } catch (_) { /* ignore */ }
      }
    };
    const origFetch = window.fetch;
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      try {
        const url = String(args[0]?.url || args[0]);
        p.then((r) => r.clone().text().then((t) => handle(url, t)).catch(() => {})).catch(() => {});
      } catch (_) { /* ignore */ }
      return p;
    };
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.addEventListener("load", () => {
        try { if (this.responseType === "" || this.responseType === "text") handle(String(url), this.responseText); } catch (_) { /* ignore */ }
      });
      return origOpen.call(this, method, url, ...rest);
    };
  }
  hookNetwork();

  function currentRoute() {
    if (state.map && state.map.isGoogle) {
      const g = googleRoute();
      if (g) return g;
    } else if (state.map) {
      const r = routeFromMap(state.map);
      if (r) return r;
    }
    if (state.networkRoute) return { segments: [state.networkRoute], layer: "network" };
    return null;
  }

  // ---------- backend ----------
  let reqId = 0;
  function callBackend(payload) {
    return new Promise((resolve, reject) => {
      const id = ++reqId;
      const timer = setTimeout(() => { window.removeEventListener("message", onMsg); reject(new Error("Timed out")); }, 60000);
      function onMsg(ev) {
        if (ev.source !== window || ev.data?.type !== "randoshopper-response" || ev.data.id !== id) return;
        clearTimeout(timer);
        window.removeEventListener("message", onMsg);
        ev.data.ok ? resolve(ev.data.data) : reject(new Error(ev.data.error));
      }
      window.addEventListener("message", onMsg);
      window.postMessage({ type: "randoshopper-request", id, payload }, "*");
    });
  }

  function centroid(geom) {
    if (geom.type === "Point") return geom.coordinates;
    let ring;
    if (geom.type === "MultiPolygon") ring = geom.coordinates[0][0];
    else if (geom.type === "Polygon") ring = geom.coordinates[0];
    else if (geom.type === "LineString") ring = geom.coordinates;
    else if (geom.type === "MultiPoint") ring = geom.coordinates;
    if (!ring || !ring.length) return null;
    let x = 0, y = 0;
    ring.forEach((c) => { x += c[0]; y += c[1]; });
    return [x / ring.length, y / ring.length];
  }

  function toItems(geojson) {
    const items = [];
    const seen = new Set();
    for (const f of geojson.features || []) {
      const tags = f.properties?.tags || {};
      const cat = CATEGORIES.find((c) => c.test(tags));
      if (!cat || !f.geometry) continue;
      const pos = centroid(f.geometry);
      if (!pos) continue;
      const key = `${f.properties?.osm_id}|${cat.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ cat, pos, tags, id: f.properties?.osm_id, geometry: f.geometry });
    }
    return items;
  }

  function mergeItems(itemArrays) {
    const merged = [];
    const seen = new Set();
    for (const items of itemArrays) {
      for (const item of items) {
        const key = `${item.id}|${item.cat.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }

  async function search() {
    if (state.busy) { state.rerun = true; return; }
    const r = currentRoute();
    if (!r) { return; }
    // The backend only accepts a single LineString per request (a MultiLineString request
    // returns 501), and a route's geometry can be split into genuinely disjoint pieces
    // (see lineSegments()). So each disjoint segment is searched with its own request and
    // the results are merged, instead of bridging them with a fake straight line.
    const segs = r.segments.map((seg) => dedupe(seg)).filter((seg) => seg.length >= 2);
    if (!segs.length) { return; }
    const flat = segs.flat();
    state.busy = true; setSpin(true);
    const sig = signature(flat);
    try {
      const results = await Promise.all(segs.map(async (seg) => {
        const simplified = simplify(seg).map(([lon, lat]) => [+(PAYLOAD_LAT_FIRST ? lat : lon).toFixed(6), +(PAYLOAD_LAT_FIRST ? lon : lat).toFixed(6)]);
        if (simplified.length < 2) return [];
        const payload = {
          route: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: simplified } },
          searchAreaPadding: state.padding,
        };
        try {
          const data = await callBackend(payload);
          return toItems(data);
        } catch (_) { return []; }
      }));
      state.items = mergeItems(results);
      state.lastSearchedSig = sig; state.searched = true; renderSearchArea();
      setStatus();
      renderMarkers();
      renderPanelCounts();
    } catch (_) { /* leave previous results */ } finally {
      state.busy = false; setSpin(false);
      if (state.rerun) { state.rerun = false; search(); }
    }
  }

  // ---------- markers ----------
  let overlay = null;
  let popup = null;
  let markerEls = [];

  function ensureOverlay() {
    if (!state.map) return false;
    const container = state.map.getCanvasContainer ? state.map.getCanvasContainer() : state.map.getContainer();
    if (overlay && overlay.parentNode === container) return true;
    overlay = document.createElement("div");
    overlay.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:5;";
    container.appendChild(overlay);
    state.map.on("move", positionMarkers);
    state.map.on("resize", positionMarkers);
    state.map.on("click", closePopup);
    return true;
  }

  function showPopup(item, el) {
    closePopup();
    const t = item.tags;
    popup = document.createElement("div");
    popup.style.cssText = "position:absolute;transform:translate(-50%,-130%);background:#fff;color:#222;padding:8px 10px;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.35);font:13px/1.35 sans-serif;width:max-content;min-width:200px;max-width:340px;pointer-events:auto;z-index:10;";
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    let html = `<b>${esc(t.name || item.cat.label)}</b><span data-close style="position:absolute;top:2px;right:6px;cursor:pointer;font-size:16px;line-height:1;color:#666;">×</span>`;
    if (t.name) html += `<div style="color:#666;margin-bottom:8px">${esc(item.cat.label)}</div>`;
    if (t.opening_hours) html += `<div><b>Opening hours:</b> ${esc(t.opening_hours)}</div>`;
    if (t["opening_hours:drive_through"]) html += `<div><b>Drive-through:</b> ${esc(t["opening_hours:drive_through"])}</div>`;
    if (t.phone) html += `<div><b>Phone:</b> ${esc(t.phone)}</div>`;
    let site = t.website || t["contact:website"] || t.url;
    if (site && !/^https?:\/\//i.test(site)) site = /^[\w-]+(\.[\w-]+)+/.test(site) ? "https://" + site : null;
    const links = [];
    if (site) links.push(`<a href="${esc(site)}" target="_blank" rel="noopener noreferrer">Website</a>`);
    const gmaps = `https://www.google.com/maps/search/?api=1&query=${item.pos[1]},${item.pos[0]}`;
    links.push(`<a href="${gmaps}" target="_blank" rel="noopener noreferrer">Google Maps</a>`);
        const osmType = { Point: "node", MultiPolygon: "way", Polygon: "way", LineString: "way" }[item.geometry?.type];
    if (item.id && osmType) links.push(`<a href="https://www.openstreetmap.org/${osmType}/${item.id}" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>`);
    html += `<div style="margin-top:8px"><b>More information</b></div><div class="rs-links" style="display:flex;flex-direction:column;gap:2px;">${links.join("")}</div>`;
    popup.innerHTML = html;
    popup.style.paddingRight = "22px";
    popup.querySelector("[data-close]").addEventListener("click", (e) => { e.stopPropagation(); closePopup(); });
    popup.addEventListener("click", (e) => e.stopPropagation());
    popup.addEventListener("mousedown", (e) => e.stopPropagation());
    popup.dataset.lon = item.pos[0];
    popup.dataset.lat = item.pos[1];
    overlay.appendChild(popup);
    positionMarkers();
  }

  function closePopup() {
    if (popup) { popup.remove(); popup = null; }
  }

  function renderMarkers() {
    if (!ensureOverlay()) return;
    closePopup();
    markerEls.forEach((m) => m.el.remove());
    markerEls = [];
    const frag = document.createDocumentFragment();
    for (const item of state.hidden ? [] : state.items) {
      if (state.enabled.size && !state.enabled.has(item.cat.id)) continue;
      if (state.nameQuery && !String(item.tags.name || "").toLowerCase().includes(state.nameQuery)) continue;
      if (state.only24h && !["opening_hours", "opening_hours:drive_through"].some((k) => String(item.tags[k] || "").trim() === "24/7")) continue;
      const el = document.createElement("div");
      el.textContent = item.cat.icon;
      el.title = item.tags.name ? `${item.tags.name} (${item.cat.label})` : item.cat.label;
      el.style.cssText = `position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:${item.cat.color};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;font-size:14px;line-height:1;cursor:pointer;pointer-events:auto;user-select:none;`;
      el.addEventListener("click", (e) => { e.stopPropagation(); showPopup(item, el); });
      el.addEventListener("mousedown", (e) => e.stopPropagation());
      frag.appendChild(el);
      markerEls.push({ el, item });
    }
    overlay.appendChild(frag);
    if (debugSvg && debugSvg.parentNode !== overlay) renderDebugLines();
    if (searchAreaSvg && searchAreaSvg.parentNode !== overlay) renderSearchArea();
    positionMarkers();
  }

  function positionMarkers() {
    if (!state.map || !overlay) return;
    for (const { el, item } of markerEls) {
      const p = state.map.project(item.pos);
      el.style.transform = `translate(${p.x}px,${p.y}px)`;
    }
    if (popup) {
      const p = state.map.project([+popup.dataset.lon, +popup.dataset.lat]);
      popup.style.left = "0";
      popup.style.top = "0";
      popup.style.transform = `translate(${p.x}px,${p.y}px) translate(-50%,-130%)`;
    }
    positionDebugLines();
    positionSearchArea();
  }

  // ---------- debug: show every candidate line layer the extension considers as the route ----------
  const DEBUG_LINE_COLORS = ["#e74c3c", "#2d9cdb", "#27ae60", "#f2994a", "#9b51e0", "#16a085", "#f2c94c", "#bb6bd9"];
  let debugSvg = null;
  let debugPolys = [];

  function collectAllLineCandidates(map) {
    let style;
    try { style = map.getStyle(); } catch (_) { return []; }
    if (!style) return [];
    const reSkip = /record|completed|highlight|hover|poi|label|arrow|cap|casing|outline|halo|heatmap|segment|waypoint|cue|_(paved|unpaved|unknown)$/i;
    const out = [];
    for (const layer of style.layers || []) {
      if (layer.type !== "line" || !layer.source) continue;
      if (reSkip.test(layer.id)) continue;
      const src = map.getSource(layer.source);
      if (!src || src.type !== "geojson") continue;
      let data = src._data;
      if (!data && typeof src.serialize === "function") data = src.serialize().data;
      const pred = layerFilterPredicate(map, layer.id);
      let segments = data && typeof data === "object" ? geojsonSegments(data, pred) : [];
      if (!segments.length) {
        try {
          const feats = map.querySourceFeatures(layer.source);
          const o = [];
          feats.forEach((f) => { if (!pred || pred(f)) lineSegments(f.geometry, o); });
          segments = o;
        } catch (_) { /* ignore */ }
      }
      const total = segments.reduce((s, seg) => s + seg.length, 0);
      if (total > 1) out.push({ segments, total, layer: layer.id, source: layer.source });
    }
    return out;
  }

  // Dumps enough info about a clicked debug line to write an exclude rule for it
  // (id/source patterns, visibility/opacity, filter, point count, endpoints, bbox).
  function describeDebugCandidate(map, c, seg, segIdx) {
    let visibility, opacity, filter;
    try { visibility = map.getLayoutProperty(c.layer, "visibility") ?? "visible"; } catch (_) { /* ignore */ }
    try { opacity = map.getPaintProperty(c.layer, "line-opacity"); } catch (_) { /* ignore */ }
    try { filter = map.getFilter(c.layer); } catch (_) { /* ignore */ }
    const lons = seg.map((p) => p[0]);
    const lats = seg.map((p) => p[1]);
    return {
      layer: c.layer,
      source: c.source,
      segment: `${segIdx + 1}/${c.segments.length}`,
      visibility,
      opacity,
      filter,
      points: seg.length,
      first: seg[0],
      last: seg[seg.length - 1],
      bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
    };
  }

  function renderDebugLines() {
    if (debugSvg) { debugSvg.remove(); debugSvg = null; }
    debugPolys = [];
    if (!state.debugLines || !state.map || !ensureOverlay()) return;
    const candidates = collectAllLineCandidates(state.map);
    debugSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    debugSvg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none;";
    overlay.appendChild(debugSvg);
    candidates.forEach((c, i) => {
      const color = DEBUG_LINE_COLORS[i % DEBUG_LINE_COLORS.length];
      c.segments.forEach((seg, segIdx) => {
        const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
        const halo = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
        halo.setAttribute("fill", "none");
        halo.setAttribute("stroke", "#ffffff");
        halo.setAttribute("stroke-width", "11");
        halo.setAttribute("stroke-opacity", "0.9");
        halo.setAttribute("stroke-linecap", "round");
        halo.setAttribute("stroke-linejoin", "round");
        halo.style.pointerEvents = "stroke";
        poly.setAttribute("fill", "none");
        poly.setAttribute("stroke", color);
        poly.setAttribute("stroke-width", "7");
        poly.setAttribute("stroke-opacity", "1");
        poly.setAttribute("stroke-linecap", "round");
        poly.setAttribute("stroke-linejoin", "round");
        poly.setAttribute("stroke-dasharray", "4,8");
        poly.style.cursor = "pointer";
        poly.style.pointerEvents = "stroke";
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = `${c.layer} (source: ${c.source}, segment ${segIdx + 1}/${c.segments.length}, ${seg.length} pts) — click to log details`;
        poly.appendChild(title);
        const onClick = (ev) => {
          ev.stopPropagation();
          const info = describeDebugCandidate(state.map, c, seg, segIdx);
          console.log("[randoshopper debug line]", JSON.stringify(info, null, 2));
        };
        poly.addEventListener("click", onClick);
        halo.addEventListener("click", onClick);
        debugSvg.appendChild(halo);
        debugSvg.appendChild(poly);
        debugPolys.push({ el: poly, halo, coords: seg });
      });
    });
    positionDebugLines();
  }

  function positionDebugLines() {
    if (!debugSvg || !state.map) return;
    for (const { el, halo, coords } of debugPolys) {
      const pts = coords.map((c) => { const p = state.map.project(c); return `${p.x},${p.y}`; }).join(" ");
      el.setAttribute("points", pts);
      halo.setAttribute("points", pts);
    }
  }

  // ---------- search area overlay: approximate buffer corridor around the route ----------
  let searchAreaSvg = null;
  let searchAreaPolys = []; // [{ el, ring }]

  // Converts route `segments` ([lon,lat] arrays) into proper buffered polygon rings using turf.js'
  // `buffer()` (backed by a JTS port), which offsets each line with rounded joins/caps and
  // resolves self-intersections - unlike a naive per-vertex normal offset, this stays a clean,
  // solid shape even at sharp turns/switchbacks. Buffering all segments together via a single
  // MultiLineString lets turf merge overlapping/nearby segment buffers into one polygon.
  function bufferToRings(segments, meters) {
    if (!window.turf || !segments || !segments.length || !(meters > 0)) return [];
    const valid = segments.filter((seg) => seg && seg.length >= 2);
    if (!valid.length) return [];
    try {
      const geom = valid.length === 1 ? turf.lineString(valid[0]) : turf.multiLineString(valid);
      const buffered = turf.buffer(geom, meters, { units: "meters", steps: 8 });
      if (!buffered || !buffered.geometry) return [];
      const g = buffered.geometry;
      if (g.type === "Polygon") return [g.coordinates[0]];
      if (g.type === "MultiPolygon") return g.coordinates.map((p) => p[0]);
    } catch (_) { /* ignore, e.g. degenerate geometry */ }
    return [];
  }

  function renderSearchArea() {
    if (searchAreaSvg) { searchAreaSvg.remove(); searchAreaSvg = null; }
    searchAreaPolys = [];
    if (!state.searched || !state.map || !ensureOverlay() || !state.routeSegments || !state.routeSegments.length) return;
    searchAreaSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    searchAreaSvg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none;";
    searchAreaSvg.style.display = state.hidden ? "none" : "";
    overlay.insertBefore(searchAreaSvg, overlay.firstChild);
    for (const ring of bufferToRings(state.routeSegments, state.padding)) {
      const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
      poly.setAttribute("fill", "#2d9cdb");
      poly.setAttribute("fill-opacity", "0.12");
      poly.setAttribute("stroke", "#2d9cdb");
      poly.setAttribute("stroke-width", "1.5");
      poly.setAttribute("stroke-opacity", "0.55");
      poly.setAttribute("stroke-dasharray", "6,6");
      searchAreaSvg.appendChild(poly);
      searchAreaPolys.push({ el: poly, ring });
    }
    positionSearchArea();
  }

  function positionSearchArea() {
    if (!searchAreaSvg || !state.map) return;
    for (const { el, ring } of searchAreaPolys) {
      const pts = ring.map((c) => { const p = state.map.project(c); return `${p.x},${p.y}`; }).join(" ");
      el.setAttribute("points", pts);
    }
  }

  // ---------- panel ----------
  let panel, statusEl, countsEls = {};
  let logoEl = null;
  function setSpin(on) {
    if (!document.getElementById("rs-spin-style")) {
      const st = document.createElement("style");
      st.id = "rs-spin-style";
      st.textContent = "@keyframes rs-spin{to{transform:rotate(360deg)}}";
      (document.head || document.documentElement).appendChild(st);
    }
    if (logoEl) logoEl.style.animation = on ? "rs-spin 1s linear infinite" : "";
  }

  function setStatus() { if (statusEl) statusEl.textContent = `${state.items.length} places found`; }

  function renderPanelCounts() {
    const counts = {};
    state.items.forEach((i) => { counts[i.cat.id] = (counts[i.cat.id] || 0) + 1; });
    CATEGORIES.forEach((c) => { if (countsEls[c.id]) countsEls[c.id].textContent = counts[c.id] || 0; });
  }

  function buildPanel() {
    if (panel || !document.body) return;
    panel = document.createElement("div");
    panel.style.cssText = "box-sizing:border-box;width:100%;padding:8px 0 12px;color:inherit;font-family:inherit;font-size:14px;line-height:1.4;";
    const header = document.createElement("div");
    header.style.cssText = "padding:4px 0;font-weight:500;font-size:14px;cursor:pointer;display:flex;justify-content:space-between;user-select:none;";
    const arrow = document.createElement("span");
    arrow.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" style="display:block;transition:transform .2s;transform:rotate(180deg)"><path d="M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z"></path></svg>';
    const title = document.createElement("span");
    title.style.cssText = "display:flex;align-items:center;gap:6px;";
    const logoUrl = document.documentElement.dataset.randoshopperLogo;
    if (logoUrl) {
      const img = document.createElement("img");
      logoEl = img; img.src = logoUrl; img.alt = ""; img.width = 22; img.height = 22;
      title.append(img);
    }
    title.append("Randoshopper");
    header.appendChild(title);
    header.appendChild(arrow);
    const body = document.createElement("div");
    body.style.cssText = "padding-top:6px;";
    header.addEventListener("click", () => {
      const hidden = body.style.display === "none";
      body.style.display = hidden ? "" : "none";
      arrow.firstElementChild.style.transform = hidden ? "rotate(180deg)" : "";
    });

    statusEl = document.createElement("div");
    statusEl.style.cssText = "color:inherit;opacity:.7;margin-bottom:6px;font-size:13px;";
    statusEl.textContent = "0 places found";

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px;align-items:center;margin-bottom:6px;flex-wrap:wrap;";
    const btn = document.createElement("button");
    btn.textContent = "Search route";
    btn.style.cssText = "box-sizing:border-box;height:40px;padding:0 16px;font:inherit;color:#333;background:#fff;border:1px solid #b5b5b5;border-radius:4px;cursor:pointer;";
    btn.addEventListener("click", () => { search(); });
    const pad = document.createElement("input");
    pad.type = "number"; pad.min = 100; pad.max = 10000; pad.step = 100; pad.value = state.padding;
    pad.title = "Search distance from route (m)";
    pad.style.cssText = "box-sizing:border-box;width:84px;height:40px;padding:0 12px;font:inherit;color:#333;background:#fff;border:1px solid #b5b5b5;border-radius:4px;";
    let padTimer;
    pad.addEventListener("input", () => {
      clearTimeout(padTimer);
      padTimer = setTimeout(() => {
        const v = Math.min(10000, Math.max(100, +pad.value || DEFAULT_PADDING));
        pad.value = v;
        if (v === state.padding) return;
        state.padding = v;
        state.items = []; state.searched = false;
        renderMarkers();
        renderSearchArea();
        renderPanelCounts();
        setStatus();
        search();
      }, 1000);
    });
    const m = document.createElement("span"); m.textContent = "m";
    const hideBtn = document.createElement("button");
    hideBtn.textContent = "Hide all";
    hideBtn.style.cssText = "box-sizing:border-box;height:40px;padding:0 16px;font:inherit;color:#333;background:#fff;border:1px solid #b5b5b5;border-radius:4px;cursor:pointer;";
    hideBtn.addEventListener("click", () => {
      state.hidden = !state.hidden;
      hideBtn.textContent = state.hidden ? "Show all" : "Hide all";
      renderMarkers();
      if (searchAreaSvg) searchAreaSvg.style.display = state.hidden ? "none" : "";
    });
    row.append(btn, hideBtn, pad, m);

    const row2 = document.createElement("div");
    row2.style.cssText = "margin-bottom:6px;";
    const auto = document.createElement("label");
    const autoCb = document.createElement("input");
    autoCb.type = "checkbox"; autoCb.checked = state.auto;
    autoCb.addEventListener("change", () => { state.auto = autoCb.checked; });
    auto.append(autoCb, " Auto-update when route changes");
    row2.append(auto);

    const debugRow = document.createElement("div");
    debugRow.style.cssText = "margin-bottom:6px;display:none;"; // hidden for now; functionality kept for later use
    const debugBtn = document.createElement("button");
    debugBtn.textContent = state.debugLines ? "Hide debug lines" : "Debug lines";
    debugBtn.title = "Toggle an overlay showing every line layer the extension considers as a possible route";
    debugBtn.style.cssText = "box-sizing:border-box;height:28px;padding:0 10px;font:inherit;font-size:12px;color:#666;background:#f5f5f5;border:1px solid #ccc;border-radius:4px;cursor:pointer;";
    debugBtn.addEventListener("click", () => {
      state.debugLines = !state.debugLines;
      debugBtn.textContent = state.debugLines ? "Hide debug lines" : "Debug lines";
      renderDebugLines();
    });
    debugRow.append(debugBtn);

    const filtersTitle = document.createElement("div");
    filtersTitle.textContent = "Filters";
    filtersTitle.style.cssText = "font-weight:500;font-size:14px;margin:8px 0 4px;";
    const list = document.createElement("div");
    CATEGORIES.forEach((c) => {
      const lab = document.createElement("label");
      lab.style.cssText = "display:flex;align-items:center;gap:4px;padding:1px 0;cursor:pointer;";
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.checked = false;
      cb.addEventListener("change", () => {
        cb.checked ? state.enabled.add(c.id) : state.enabled.delete(c.id);
        renderMarkers();
      });
      const ic = document.createElement("span");
      ic.textContent = c.icon; ic.style.cssText = "width:20px;text-align:center;";
      const nm = document.createElement("span"); nm.textContent = c.label; nm.style.flex = "1";
      const n = document.createElement("span"); n.textContent = "0"; n.style.color = "#888";
      countsEls[c.id] = n;
      lab.append(cb, ic, nm, n);
      list.appendChild(lab);
    });

    const open24 = document.createElement("label");
    const open24Cb = document.createElement("input");
    open24Cb.type = "checkbox"; open24Cb.checked = state.only24h;
    open24Cb.addEventListener("change", () => { state.only24h = open24Cb.checked; renderMarkers(); });
    const open24Txt = document.createElement("span"); open24Txt.textContent = "Open 24/7 only";
    open24.append(open24Cb, open24Txt);
    const firstLab = list.firstElementChild;
    if (firstLab) { open24.className = firstLab.className; open24.style.cssText = firstLab.style.cssText; }
    const nameBox = document.createElement("input");
    nameBox.type = "search";
    nameBox.placeholder = "Search by name";
    nameBox.className = pad.className;
    nameBox.style.cssText = pad.style.cssText;
    nameBox.style.width = "100%";
    nameBox.style.margin = "0 0 6px";
    const searchIcon = "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23666' stroke-width='2' stroke-linecap='round'><circle cx='11' cy='11' r='7'/><path d='M20 20l-4-4'/></svg>\")";
    nameBox.style.cssText += `;height:40px;border-radius:4px;border:1px solid #b5b5b5;padding:0 12px 0 40px;color:#333;background:${searchIcon} #fff no-repeat 12px center / 20px;`;
    let nameTimer;
    nameBox.addEventListener("input", () => {
      clearTimeout(nameTimer);
      nameTimer = setTimeout(() => { state.nameQuery = nameBox.value.trim().toLowerCase(); renderMarkers(); }, 250);
    });
    body.append(statusEl, row, row2, debugRow, filtersTitle, nameBox, open24, list);

    panel.append(header, body);
  }

  // Class names are hashed (e.g. _PlannerSidebar_1lgsb_153), so match on the stable prefix.
  function mountPanel(inPlanner) {
    const sidebar = inPlanner ? document.querySelector('[class*="_PlannerSidebar_"]') : null;
    if (!sidebar) {
      if (panel && panel.isConnected) panel.remove();
      return;
    }
    buildPanel();
    // Sit just above the "Delete All" block (anchored by its hashed-class prefix).
    const anchor = sidebar.querySelector('[class*="_aboveClearAll_"]');
    if (anchor) {
      if (panel.nextElementSibling !== anchor) anchor.parentNode.insertBefore(panel, anchor);
    } else if (panel.parentNode !== sidebar || sidebar.lastElementChild !== panel) {
      sidebar.appendChild(panel);
    }
  }

  // ---------- main loop ----------
  function clearResults() {
    clearTimeout(state.debounce);
    state.items = []; state.searched = false;
    state.networkRoute = null;
    state.routeSig = state.lastSearchedSig = null;
    state.routeSegments = null;
    renderMarkers();
    renderSearchArea();
    renderPanelCounts();
    setStatus();
  }

  function tick() {
    const inPlanner = /\/routes\/(new|[^/]+\/edit)(\/|$)/.test(location.pathname);
    mountPanel(inPlanner);
    const want = pickMap();
    if (want && want !== state.map) {
      if (overlay) { overlay.remove(); overlay = null; }
      state.map = want;
      ensureOverlay();
      renderMarkers();
      renderSearchArea();
    } else if (overlay && !overlay.isConnected) {
      overlay = null;
      ensureOverlay();
      renderMarkers();
    }
    if (!inPlanner) {
      if (state.items.length) clearResults();
      return;
    }
    const r = currentRoute();
    const segs = r ? r.segments.map((seg) => dedupe(seg)).filter((seg) => seg.length >= 2) : [];
    const flat = segs.flat();
    if (!r || flat.length < 2) {
      if (state.items.length || state.routeSig) clearResults();
      return;
    }
    const sig = signature(flat);
    if (sig !== state.routeSig) {
      state.routeSig = sig; state.searched = false;
      state.route = flat;
      state.routeSegments = segs;
      renderSearchArea();
      if (state.auto) {
        clearTimeout(state.debounce);
        state.debounce = setTimeout(() => { if (state.routeSig !== state.lastSearchedSig) search(); }, 1500);
      } else {
      }
    }
  }

  setInterval(tick, 1500);
})();

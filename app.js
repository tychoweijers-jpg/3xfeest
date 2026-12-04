"use strict";

const VALHALLA_URL = "https://valhalla1.openstreetmap.de";
const NH_BOUNDS = [[4.4, 52.15], [5.4, 53.2]];
const WARNING_DISTANCE_M = 50;
const EMPTY_FC = { type: "FeatureCollection", features: [] };
const STORAGE_KEY = "agriroute.custom-restrictions.v1";
const MAX_AVOID_ATTEMPTS = 6;
const AVOID_RADIUS_M = 90;
const MAX_AVOID_POLYGONS = 120;
const BOX_PAD_DEG = 0.35;
const VALHALLA_TIMEOUT_MS = 18000;
const BROUTER_URL = "https://brouter.de/brouter";
const BROUTER_PROFILE = "car-eco";
const BROUTER_TIMEOUT_MS = 25000;
const BROUTER_MAX_ATTEMPTS = 4;
const BROUTER_MAX_NOGOS = 60;
const ENDPOINT_MARGIN_M = AVOID_RADIUS_M + 10;

const state = {
  mode: "idle",
  points: { start: null, end: null },
  markers: { start: null, end: null },
  restrictions: [],
  custom: [],
};

const el = (id) => document.getElementById(id);

const map = new maplibregl.Map({
  container: "map",
  style: {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        maxzoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
    },
    layers: [{ id: "osm", type: "raster", source: "osm" }],
  },
  bounds: NH_BOUNDS,
  fitBoundsOptions: { padding: 24 },
  attributionControl: false,
});

map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

map.on("load", () => {
  map.addSource("route", { type: "geojson", data: EMPTY_FC });
  map.addLayer({
    id: "route-line",
    type: "line",
    source: "route",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#0b6bcb", "line-width": 5, "line-opacity": 0.9 },
  });

  map.addSource("restrictions", { type: "geojson", data: EMPTY_FC });
  map.addLayer({
    id: "restrictions-layer",
    type: "circle",
    source: "restrictions",
    paint: {
      "circle-radius": ["case", ["==", ["get", "kind"], "bridge"], 7, 5.5],
      "circle-color": [
        "match",
        ["get", "kind"],
        "bridge", "#d97706",
        "tunnel", "#7c3aed",
        "road", "#dc2626",
        "#64748b",
      ],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
      "circle-opacity": 0.95,
    },
  });

  map.on("click", "restrictions-layer", (event) => {
    const feature = event.features && event.features[0];
    if (!feature) return;
    new maplibregl.Popup({ maxWidth: "300px" })
      .setLngLat(feature.geometry.coordinates)
      .setHTML(popupHtml(feature.properties || {}))
      .addTo(map);
  });

  map.on("mouseenter", "restrictions-layer", () => {
    map.getCanvas().style.cursor = "pointer";
  });
  map.on("mouseleave", "restrictions-layer", () => {
    map.getCanvas().style.cursor = "";
  });

  loadRestrictions();
});

map.on("click", (event) => {
  const { lat, lng } = event.lngLat;
  const mode = state.mode;

  if (mode === "start" || mode === "end") {
    setPoint(mode, lat, lng);
    setMode("idle");
    setStatus(`${mode === "start" ? "Start" : "Eind"}punt gezet.`);
  } else if (mode === "new") {
    openModal(lat, lng);
    setMode("idle");
  }
});

function setPoint(which, lat, lon) {
  state.points[which] = { lat, lon };
  if (state.markers[which]) state.markers[which].remove();
  state.markers[which] = new maplibregl.Marker({
    color: which === "start" ? "#16a34a" : "#dc2626",
  })
    .setLngLat([lon, lat])
    .addTo(map);
  renderPoints();
}

function renderPoints() {
  const { start, end } = state.points;
  if (!start && !end) {
    el("points").textContent = "Nog geen punten gekozen.";
    return;
  }
  const fmt = (p) => (p ? `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}` : "—");
  el("points").innerHTML = `Start: ${fmt(start)}<br>Eind: ${fmt(end)}`;
}

function setMode(mode) {
  state.mode = mode;
  el("pick-start").classList.toggle("active", mode === "start");
  el("pick-end").classList.toggle("active", mode === "end");
  el("add-restriction").classList.toggle("active", mode === "new");

  if (mode === "start") setStatus("Klik op de kaart voor het startpunt.");
  else if (mode === "end") setStatus("Klik op de kaart voor het eindpunt.");
  else if (mode === "new") setStatus("Klik op de kaart op de plek van de beperking.");
}

function setStatus(text, kind) {
  const node = el("status");
  node.textContent = text || "";
  node.className = `status${kind ? " " + kind : ""}`;
}

function numberOrNull(id) {
  const raw = el(id).value.trim();
  if (raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function readVehicle() {
  return {
    height_m: numberOrNull("v-height"),
    width_m: numberOrNull("v-width"),
    length_m: numberOrNull("v-length"),
    weight_t: numberOrNull("v-weight"),
    axle_load_t: numberOrNull("v-axle-load"),
    axle_count: numberOrNull("v-axle-count"),
  };
}

function costingOptions(vehicle) {
  const mapKeys = {
    height_m: "height",
    width_m: "width",
    length_m: "length",
    weight_t: "weight",
    axle_load_t: "axle_load",
    axle_count: "axle_count",
  };
  const options = { use_highways: 0.0 };
  for (const [source, target] of Object.entries(mapKeys)) {
    if (vehicle[source] !== null) options[target] = vehicle[source];
  }
  return options;
}

function restrictionReasons(restriction, vehicle) {
  const reasons = [];
  for (const [dbKey, vehicleKey, label, unit] of CHECKS) {
    const limit = restriction[dbKey];
    const value = vehicle[vehicleKey];
    if (limit !== null && limit !== undefined && value !== null && value > limit) {
      reasons.push(
        `${label}: maximaal ${fmt(limit)} ${unit}, voertuig ${fmt(value)} ${unit}`
      );
    }
  }
  if (Number(restriction.agricultural_allowed) === 0) {
    reasons.push("Landbouwverkeer niet toegestaan");
  }
  return reasons;
}

function conflictsForRoute(coords, vehicle) {
  const warnings = [];
  for (const restriction of state.restrictions) {
    const distanceM = minDistanceToRouteM(
      Number(restriction.lat),
      Number(restriction.lon),
      coords
    );
    if (distanceM > WARNING_DISTANCE_M) continue;
    const reasons = restrictionReasons(restriction, vehicle);
    if (!reasons.length) continue;
    warnings.push({ ...restriction, distance_m: distanceM, reasons });
  }
  warnings.sort((a, b) => a.distance_m - b.distance_m);
  return warnings;
}

function avoidPolygon(restriction) {
  const lat = Number(restriction.lat);
  const lon = Number(restriction.lon);
  const dLat = AVOID_RADIUS_M / 111320;
  const dLon = AVOID_RADIUS_M / (111320 * Math.cos((lat * Math.PI) / 180));
  return [
    [lon - dLon, lat - dLat],
    [lon + dLon, lat - dLat],
    [lon + dLon, lat + dLat],
    [lon - dLon, lat + dLat],
  ];
}

function polygonKey(poly) {
  return `${poly[0][0]},${poly[0][1]}`;
}

function samePolygon(a, b) {
  return polygonKey(a) === polygonKey(b);
}

function routeBox() {
  const { start, end } = state.points;
  return {
    minLat: Math.min(start.lat, end.lat) - BOX_PAD_DEG,
    maxLat: Math.max(start.lat, end.lat) + BOX_PAD_DEG,
    minLon: Math.min(start.lon, end.lon) - BOX_PAD_DEG,
    maxLon: Math.max(start.lon, end.lon) + BOX_PAD_DEG,
  };
}

function inBox(restriction, box) {
  const lat = Number(restriction.lat);
  const lon = Number(restriction.lon);
  return (
    lat >= box.minLat && lat <= box.maxLat && lon >= box.minLon && lon <= box.maxLon
  );
}

function initialAvoidPolygons(vehicle) {
  const box = routeBox();
  return state.restrictions
    .filter((r) => inBox(r, box) && restrictionReasons(r, vehicle).length > 0)
    .slice(0, MAX_AVOID_POLYGONS)
    .map(avoidPolygon);
}

function nearRouteEndpoints(restriction) {
  const { start, end } = state.points;
  if (!start || !end) return false;
  const lat = Number(restriction.lat);
  const lon = Number(restriction.lon);
  return (
    haversineM(lat, lon, start.lat, start.lon) < ENDPOINT_MARGIN_M ||
    haversineM(lat, lon, end.lat, end.lon) < ENDPOINT_MARGIN_M
  );
}

async function fetchRouteWithFallback(avoidPolygons, vehicle, giveUp) {
  const candidates = [...avoidPolygons];
  let dropped = 0;

  while (true) {
    try {
      const data = await fetchRoute(candidates, vehicle);
      return { data, avoid: candidates, dropped };
    } catch (error) {
      if (!error.noPath || !candidates.length) throw error;
      giveUp.add(polygonKey(candidates.pop()));
      dropped += 1;
    }
  }
}

async function fetchRoute(avoidPolygons, vehicle) {
  const payload = {
    locations: [
      { lat: state.points.start.lat, lon: state.points.start.lon },
      { lat: state.points.end.lat, lon: state.points.end.lon },
    ],
    costing: "truck",
    costing_options: { truck: costingOptions(vehicle) },
    search_filter: { exclude_restricted: true },
    directions_options: { units: "kilometers" },
  };
  if (avoidPolygons.length) payload.exclude_polygons = avoidPolygons;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), VALHALLA_TIMEOUT_MS);

  try {
    const response = await fetch(`${VALHALLA_URL}/route`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Client-Id": "agriroute-noord-holland",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }

    if (!response.ok) {
      const error = new Error(data.error || `Valhalla fout ${response.status}`);
      error.status = response.status;
      error.noPath =
        response.status === 400 && /no path could be found/i.test(error.message);
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Valhalla reageert niet");
      timeoutError.network = true;
      throw timeoutError;
    }
    if (!error.status) error.network = true;
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchBrouterRoute(nogos = []) {
  const { start, end } = state.points;
  const lonlats = `${start.lon},${start.lat}|${end.lon},${end.lat}`;
  let url =
    `${BROUTER_URL}?lonlats=${encodeURIComponent(lonlats)}` +
    `&profile=${encodeURIComponent(BROUTER_PROFILE)}&alternativeidx=0&format=geojson`;

  if (nogos.length) {
    const param = nogos
      .map((nogo) => `${nogo.lon},${nogo.lat},${Math.round(nogo.radius)}`)
      .join("|");
    url += `&nogos=${encodeURIComponent(param)}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BROUTER_TIMEOUT_MS);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`BRouter fout ${response.status}`);
    const data = await response.json();
    const feature = data.features && data.features[0];
    const coordinates = feature && feature.geometry && feature.geometry.coordinates;
    if (!coordinates || coordinates.length < 2) {
      throw new Error("BRouter gaf geen route");
    }
    const properties = feature.properties || {};
    return {
      coordinates,
      distance_km: Number(properties["track-length"] || 0) / 1000,
      duration_min: Number(properties["total-time"] || 0) / 60,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function planBrouterFallback(valhallaReason) {
  const vehicle = readVehicle();
  const box = routeBox();
  const nogos = [];
  const used = new Set();
  let best = null;
  let appliedNogos = 0;

  for (let attempt = 0; attempt <= BROUTER_MAX_ATTEMPTS; attempt += 1) {
    let route;
    try {
      route = await fetchBrouterRoute(nogos);
    } catch (error) {
      if (!best) throw error;
      break;
    }

    best = route;
    appliedNogos = nogos.length;

    const conflicts = conflictsForRoute(route.coordinates, vehicle);
    if (!conflicts.length) break;

    const extra = conflicts
      .filter((conflict) => inBox(conflict, box))
      .filter((conflict) => !nearRouteEndpoints(conflict))
      .map((conflict) => ({
        key: `${conflict.lat},${conflict.lon}`,
        lat: Number(conflict.lat),
        lon: Number(conflict.lon),
        radius: AVOID_RADIUS_M,
      }))
      .filter((nogo) => !used.has(nogo.key))
      .slice(0, Math.max(0, BROUTER_MAX_NOGOS - nogos.length));

    if (!extra.length) break;
    extra.forEach((nogo) => {
      used.add(nogo.key);
      nogos.push(nogo);
    });
  }

  const conflicts = conflictsForRoute(best.coordinates, vehicle);
  drawRoute(best.coordinates);
  fitRoute(best.coordinates);
  renderWarnings(best.coordinates, vehicle);

  const avoided = appliedNogos
    ? ` — ${appliedNogos} verboden/te zwakke plek(ken) vermeden`
    : "";
  const rest = conflicts.length
    ? ` — let op: ${conflicts.length} conflict(en) nog aanwezig`
    : "";

  setStatus(
    `${valhallaReason} — noodroute via BRouter: ${best.distance_km.toFixed(1)} km, ± ${Math.round(best.duration_min)} min` +
      avoided +
      rest +
      ". Noodroute controleert bekende punten, niet alle borden.",
    conflicts.length ? "warn" : "ok"
  );
}

function parseRoute(data) {
  const trip = data.trip || {};
  const legs = trip.legs || [];
  if (!legs.length) throw new Error("Geen route ontvangen");
  const coordinates = [];
  for (const leg of legs) coordinates.push(...decodePolyline(leg.shape));
  const summary = trip.summary || {};
  return {
    coordinates,
    distance_km: Number(summary.length || 0),
    duration_min: Number(summary.time || 0) / 60,
  };
}

function decodePolyline(encoded, precision = 6) {
  const factor = 10 ** precision;
  const coords = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  while (index < encoded.length) {
    for (const isLon of [false, true]) {
      let shift = 0;
      let result = 0;
      while (true) {
        if (index >= encoded.length) throw new Error("Ongeldige polyline");
        const byte = encoded.charCodeAt(index) - 63;
        index += 1;
        result |= (byte & 0x1f) << shift;
        shift += 5;
        if (byte < 0x20) break;
      }
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (isLon) lon += delta;
      else lat += delta;
    }
    coords.push([lon / factor, lat / factor]);
  }
  return coords;
}

async function planRoute() {
  if (!state.points.start || !state.points.end) {
    setStatus("Kies eerst een start- en eindpunt.", "warn");
    return;
  }

  setStatus("Route berekenen en verboden wegen vermijden…");
  try {
    const vehicle = readVehicle();
    let avoid = initialAvoidPolygons(vehicle);
    const giveUp = new Set();
    let last = null;
    let warnings = [];
    let usedFallback = false;

    for (let attempt = 0; attempt < MAX_AVOID_ATTEMPTS; attempt += 1) {
      let result;
      try {
        result = await fetchRouteWithFallback(avoid, vehicle, giveUp);
      } catch (error) {
        if (last) break;
        throw error;
      }

      avoid = result.avoid;
      usedFallback = usedFallback || result.dropped > 0;
      last = parseRoute(result.data);
      warnings = conflictsForRoute(last.coordinates, vehicle);
      if (!warnings.length) break;

      const extra = warnings
        .filter((w) => inBox(w, routeBox()))
        .map(avoidPolygon)
        .filter((poly) => !giveUp.has(polygonKey(poly)))
        .filter((poly) => !avoid.some((existing) => samePolygon(existing, poly)))
        .slice(0, Math.max(0, MAX_AVOID_POLYGONS - avoid.length));

      if (!extra.length) break;
      avoid.push(...extra);
    }

    if (!last) throw new Error("Geen route gevonden");

    drawRoute(last.coordinates);
    fitRoute(last.coordinates);
    renderWarnings(last.coordinates, vehicle);

    const vermeden = avoid.length > 0 ? ` — ${avoid.length} verboden zone(s) vermeden` : "";
    const rest = warnings.length
      ? ` — let op: ${warnings.length} conflict(en) nog aanwezig`
      : "";
    const fallback = usedFallback ? " — niet alle verboden zones konden worden vermeden" : "";
    setStatus(
      `Route: ${last.distance_km.toFixed(1)} km, ± ${Math.round(last.duration_min)} min.` +
        vermeden + rest + fallback,
      warnings.length ? "warn" : "ok"
    );
  } catch (error) {
    const valhallaReason = error.network
      ? "Valhalla is niet bereikbaar"
      : "Valhalla vond geen veilige route";

    setStatus(`${valhallaReason}; noodroute proberen…`, "warn");

    try {
      await planBrouterFallback(valhallaReason);
    } catch (fallbackError) {
      setStatus(
        `Route mislukt: ${valhallaReason}. Fallback mislukt: ${fallbackError.message}`,
        "error"
      );
    }
  }
}

function drawRoute(coordinates) {
  const source = map.getSource("route");
  if (!source) return;
  source.setData({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "LineString", coordinates },
      },
    ],
  });
}

function fitRoute(coordinates) {
  if (!coordinates || coordinates.length < 2) return;
  const bounds = new maplibregl.LngLatBounds(coordinates[0], coordinates[0]);
  coordinates.forEach((coordinate) => bounds.extend(coordinate));
  map.fitBounds(bounds, { padding: 60, maxZoom: 14, duration: 700 });
}

function haversineM(lat1, lon1, lat2, lon2) {
  const r = 6371008.8;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dp / 2) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

function pointSegmentDistanceM(lat, lon, a, b) {
  const lat0 = (lat * Math.PI) / 180;
  const toXY = (lon_, lat_) => [
    ((lon_ - lon) * Math.PI) / 180 * Math.cos(lat0) * 6371008.8,
    ((lat_ - lat) * Math.PI) / 180 * 6371008.8,
  ];
  const [ax, ay] = toXY(a[0], a[1]);
  const [bx, by] = toXY(b[0], b[1]);
  const dx = bx - ax;
  const dy = by - ay;
  if (dx === 0 && dy === 0) return Math.hypot(ax, ay);
  const t = Math.max(0, Math.min(1, (-ax * dx - ay * dy) / (dx * dx + dy * dy)));
  return Math.hypot(-(ax + t * dx), -(ay + t * dy));
}

function minDistanceToRouteM(lat, lon, coords) {
  if (!coords.length) return Infinity;
  if (coords.length === 1) return haversineM(lat, lon, coords[0][1], coords[0][0]);
  let best = Infinity;
  for (let i = 0; i < coords.length - 1; i += 1) {
    best = Math.min(best, pointSegmentDistanceM(lat, lon, coords[i], coords[i + 1]));
    if (best === 0) break;
  }
  return best;
}

const CHECKS = [
  ["max_height_m", "height_m", "Te hoog", "m"],
  ["max_width_m", "width_m", "Te breed", "m"],
  ["max_length_m", "length_m", "Te lang", "m"],
  ["max_weight_t", "weight_t", "Te zwaar", "t"],
  ["max_axle_load_t", "axle_load_t", "Aslast te hoog", "t"],
];

function fmt(value) {
  return String(Number(value));
}

function renderWarnings(coordinates, vehicle) {
  const warnings = conflictsForRoute(coordinates, vehicle);
  el("warning-count").textContent = warnings.length;

  const list = el("warnings");
  if (!warnings.length) {
    list.innerHTML = `<li class="empty">Geen bekende conflicten langs deze route (${state.restrictions.length} beperkingen geladen).</li>`;
    return;
  }

  list.innerHTML = warnings
    .map(
      (warning) => `
      <li class="warning" data-lat="${warning.lat}" data-lon="${warning.lon}">
        <div class="warning-head">
          <strong>${esc(warning.name || "Onbekende locatie")}</strong>
          <span class="pill small">${Math.round(warning.distance_m)} m</span>
        </div>
        <ul>${warning.reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>
      </li>`
    )
    .join("");

  list.querySelectorAll(".warning").forEach((node) => {
    node.addEventListener("click", () => {
      map.flyTo({
        center: [Number(node.dataset.lon), Number(node.dataset.lat)],
        zoom: 15,
      });
    });
  });
}

async function loadRestrictions() {
  const source = map.getSource("restrictions");
  if (!source) return;

  state.custom = loadCustom();
  let imported = [];
  try {
    const response = await fetch("./restrictions.json");
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data)) imported = data;
      else if (Array.isArray(data.items)) imported = data.items;
    }
  } catch (error) {
    console.warn("restrictions.json niet geladen", error);
  }

  state.restrictions = [...imported, ...state.custom];
  el("restriction-count").textContent = state.restrictions.length;
  source.setData(toGeoJSON(state.restrictions));
}

function loadCustom() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveCustom(items) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

function toGeoJSON(items) {
  return {
    type: "FeatureCollection",
    features: items.map((item) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [Number(item.lon), Number(item.lat)] },
      properties: { ...item },
    })),
  };
}

const KIND_LABELS = {
  bridge: "Brug",
  tunnel: "Tunnel",
  road: "Weg",
  other: "Overig",
};

function popupHtml(properties) {
  const rows = [];
  const add = (label, value, unit) => {
    if (value !== null && value !== undefined && value !== "") rows.push(`${label}: ${value}${unit}`);
  };

  add("Max. hoogte", properties.max_height_m, " m");
  add("Max. breedte", properties.max_width_m, " m");
  add("Max. lengte", properties.max_length_m, " m");
  add("Max. gewicht", properties.max_weight_t, " t");
  add("Max. aslast", properties.max_axle_load_t, " t");

  if (Number(properties.agricultural_allowed) === 0) rows.push("Landbouwverkeer: niet toegestaan");
  else if (Number(properties.agricultural_allowed) === 1) rows.push("Landbouwverkeer: toegestaan");

  return `<strong>${esc(properties.name || "Onbekende locatie")}</strong>
    <div class="muted">${esc(KIND_LABELS[properties.kind] || properties.kind || "Overig")}</div>
    ${rows.length ? `<ul>${rows.map((row) => `<li>${esc(row)}</li>`).join("")}</ul>` : ""}`;
}

function openModal(lat, lon) {
  el("restriction-form").reset();
  el("r-lat").value = lat;
  el("r-lon").value = lon;
  el("r-coords").textContent = `Locatie: ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  el("r-source").value = "browser";
  el("modal").classList.remove("hidden");
  el("r-name").focus();
}

function closeModal() {
  el("modal").classList.add("hidden");
}

function saveRestriction(event) {
  event.preventDefault();

  state.custom.push({
    lat: Number(el("r-lat").value),
    lon: Number(el("r-lon").value),
    kind: el("r-kind").value,
    name: el("r-name").value.trim() || null,
    max_height_m: numberOrNull("r-height"),
    max_width_m: numberOrNull("r-width"),
    max_length_m: numberOrNull("r-length"),
    max_weight_t: numberOrNull("r-weight"),
    max_axle_load_t: numberOrNull("r-axle"),
    agricultural_allowed:
      el("r-agri").value === "" ? null : el("r-agri").value === "true" ? 1 : 0,
    source: el("r-source").value.trim() || "browser",
    notes: el("r-notes").value.trim() || null,
  });

  saveCustom(state.custom);
  closeModal();
  loadRestrictions();
  setStatus("Beperking opgeslagen in deze browser.", "ok");
}

function clearPoints() {
  ["start", "end"].forEach((which) => {
    if (state.markers[which]) {
      state.markers[which].remove();
      state.markers[which] = null;
    }
    state.points[which] = null;
  });
  const route = map.getSource("route");
  if (route) route.setData(EMPTY_FC);
  el("warnings").innerHTML = '<li class="empty">Nog geen route berekend.</li>';
  el("warning-count").textContent = "0";
  renderPoints();
  setStatus("");
}

function clearCustom() {
  state.custom = [];
  saveCustom([]);
  loadRestrictions();
  setStatus("Eigen beperkingen gewist.", "ok");
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    const map = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return map[character];
  });
}

el("pick-start").addEventListener("click", () =>
  setMode(state.mode === "start" ? "idle" : "start")
);
el("pick-end").addEventListener("click", () =>
  setMode(state.mode === "end" ? "idle" : "end")
);
el("plan").addEventListener("click", planRoute);
el("clear-points").addEventListener("click", clearPoints);
el("clear-custom").addEventListener("click", clearCustom);
el("add-restriction").addEventListener("click", () =>
  setMode(state.mode === "new" ? "idle" : "new")
);
el("modal-close").addEventListener("click", closeModal);
el("restriction-form").addEventListener("submit", saveRestriction);
el("modal").addEventListener("click", (event) => {
  if (event.target === el("modal")) closeModal();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeModal();
});

renderPoints();

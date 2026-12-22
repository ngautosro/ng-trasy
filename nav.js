// Výpočty pre navigáciu: vzdialenosti, trasa z OSRM, slovenské pokyny.
(function () {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;

  // a, b = {lat, lng}
  function dist(a, b) {
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // Najbližší bod na lomenej čiare. coords = [[lat,lng],...], cum = kumulatívne dĺžky.
  // Vráti {off: vzdialenosť od čiary, along: prejdená dĺžka po čiare, seg}
  function project(p, coords, cum) {
    let best = { off: Infinity, along: 0, seg: 0 };
    const kx = Math.cos(rad(p.lat)) * R * Math.PI / 180, ky = R * Math.PI / 180;
    for (let i = 0; i < coords.length - 1; i++) {
      const ax = (coords[i][1] - p.lng) * kx, ay = (coords[i][0] - p.lat) * ky;
      const bx = (coords[i + 1][1] - p.lng) * kx, by = (coords[i + 1][0] - p.lat) * ky;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const x = ax + t * dx, y = ay + t * dy;
      const off = Math.sqrt(x * x + y * y);
      if (off < best.off) best = { off, along: cum[i] + t * (cum[i + 1] - cum[i]), seg: i };
    }
    return best;
  }

  function cumulative(coords) {
    const cum = [0];
    for (let i = 1; i < coords.length; i++) {
      cum.push(cum[i - 1] + dist({ lat: coords[i - 1][0], lng: coords[i - 1][1] }, { lat: coords[i][0], lng: coords[i][1] }));
    }
    return cum;
  }

  const MOD = {
    left: "doľava", right: "doprava", "slight left": "mierne doľava", "slight right": "mierne doprava",
    "sharp left": "ostro doľava", "sharp right": "ostro doprava", straight: "rovno", uturn: "",
  };
  const SIDE = { left: "vľavo", "slight left": "vľavo", "sharp left": "vľavo", right: "vpravo", "slight right": "vpravo", "sharp right": "vpravo", straight: "rovno" };
  const ORD = ["", "prvým", "druhým", "tretím", "štvrtým", "piatym", "šiestym", "siedmym", "ôsmym"];

  // Slovenský pokyn pre manéver OSRM kroku.
  function instruction(step) {
    const m = step.maneuver || {};
    const type = m.type, mod = m.modifier;
    const dir = MOD[mod];
    if (mod === "uturn" && type !== "arrive") return "Otočte sa";
    switch (type) {
      case "arrive": return "Ste v cieli";
      case "depart": return "Vyrazte";
      case "roundabout": case "rotary":
        if (m.exit) return `Na kruhovom objazde vyjdite ${ORD[m.exit] || m.exit + "."} výjazdom`;
        return "Vojdite na kruhový objazd";
      case "roundabout turn": return `Na kruhovom objazde odbočte ${dir || ""}`.trim();
      case "exit roundabout": case "exit rotary": return "Vyjdite z kruhového objazdu";
      case "fork": return `Na rozdvojení sa držte ${SIDE[mod] || "rovno"}`;
      case "merge": return `Zaraďte sa ${SIDE[mod] || ""}`.trim();
      case "on ramp": return `Vojdite na nájazd ${SIDE[mod] || ""}`.trim();
      case "off ramp": return `Zíďte z cesty ${SIDE[mod] || ""}`.trim();
      case "end of road": return `Na konci cesty odbočte ${dir || ""}`.trim();
      case "new name": case "continue":
        if (!mod || mod === "straight") return "Pokračujte rovno";
        if (mod.startsWith("slight")) return `Pokračujte ${dir}`;
        return `Odbočte ${dir}`;
      case "turn": default:
        if (!mod || mod === "straight") return "Pokračujte rovno";
        return `Odbočte ${dir}`;
    }
  }

  // Ikona šípky pre typ manévru.
  function arrow(step) {
    const m = step.maneuver || {};
    if (m.type === "arrive") return "🏁";
    if (/roundabout|rotary/.test(m.type || "")) return "⟳";
    switch (m.modifier) {
      case "left": case "sharp left": return "⬅";
      case "slight left": return "↖";
      case "right": case "sharp right": return "➡";
      case "slight right": return "↗";
      case "uturn": return "↶";
      default: return "⬆";
    }
  }

  function fmtDist(m) {
    if (m == null || !isFinite(m)) return "";
    if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
    return `${(m / 1000).toFixed(m < 10000 ? 1 : 0).replace(".", ",")} km`;
  }
  // Pre hlas: "300 metrov", "1,5 kilometra"
  function sayDist(m) {
    if (m < 1000) {
      const v = m < 100 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50;
      return `${v} metrov`;
    }
    const km = Math.round(m / 100) / 10;
    if (km === 1) return "1 kilometer";
    if (Number.isInteger(km)) return km < 5 ? `${km} kilometre` : `${km} kilometrov`;
    return `${String(km).replace(".", ",")} kilometra`;
  }
  function fmtTime(sec) {
    const min = Math.round(sec / 60);
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${min % 60} min`;
  }

  // Trasa po cestách z OSRM: z bodu a do bodu b (a voliteľne cez ďalšie).
  async function fetchRoute(points, signal) {
    const base = (window.NG_CONFIG.osrmUrl || "").replace(/\/$/, "");
    const coords = points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
    const url = `${base}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true`;
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error("Server trás odpovedal chybou " + res.status);
    const data = await res.json();
    if (data.code !== "Ok" || !data.routes || !data.routes.length) throw new Error("Trasu sa nepodarilo nájsť");
    return parseRoute(data.routes[0]);
  }

  function parseRoute(r) {
    const coords = r.geometry.coordinates.map((c) => [c[1], c[0]]);
    const cum = cumulative(coords);
    const total = cum[cum.length - 1] || 0;
    const steps = [];
    for (const leg of r.legs) for (const s of leg.steps) steps.push(s);
    // poloha manévru na čiare -> vzdialenosť od začiatku
    let lastAlong = 0;
    for (const s of steps) {
      const loc = s.maneuver.location; // [lng, lat]
      const pr = project({ lat: loc[1], lng: loc[0] }, coords, cum);
      s.at = Math.max(lastAlong, pr.along);
      lastAlong = s.at;
      s.text = instruction(s);
      s.icon = arrow(s);
    }
    return { coords, cum, total, steps, duration: r.duration, distance: r.distance };
  }

  // Ďalší manéver podľa prejdenej vzdialenosti
  function nextStep(route, along) {
    for (let i = 0; i < route.steps.length; i++) {
      const s = route.steps[i];
      if (s.maneuver.type === "depart") continue;
      if (s.at > along + 5) return { index: i, step: s, distance: s.at - along };
    }
    const last = route.steps[route.steps.length - 1];
    return { index: route.steps.length - 1, step: last, distance: Math.max(0, route.total - along) };
  }

  window.Nav = { dist, project, cumulative, instruction, arrow, fmtDist, sayDist, fmtTime, fetchRoute, parseRoute, nextStep };
})();

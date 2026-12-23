// NG Trasy – hlavná logika appky
(function () {
  "use strict";
  const CFG = window.NG_CONFIG;
  const $app = document.getElementById("app");
  const RUN_KEY = "ngtrasy.run.v1";
  const SEL_KEY = "ngtrasy.sel.";
  const SET_KEY = "ngtrasy.settings.v1";

  // ---------- pomocné ----------
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const lowerFirst = (s) => s ? s[0].toLowerCase() + s.slice(1) : s;
  const settings = Object.assign({ arriveRadius: CFG.arriveRadius || 50, voice: true }, JSON.parse(localStorage.getItem(SET_KEY) || "{}"));
  const saveSettings = () => localStorage.setItem(SET_KEY, JSON.stringify(settings));

  let toastTimer;
  function toast(msg, ms = 3500) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.classList.remove("hidden");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add("hidden"), ms);
  }

  function modal({ title, html = "", buttons = [{ label: "OK", value: true, cls: "primary" }], onOpen }) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "modal-wrap";
      wrap.innerHTML = `<div class="modal"><h3>${esc(title)}</h3><div class="modal-body">${html}</div>
        <div class="modal-buttons">${buttons.map((b, i) => `<button class="btn ${b.cls || ""}" data-i="${i}">${esc(b.label)}</button>`).join("")}</div></div>`;
      document.body.appendChild(wrap);
      const close = (v) => { wrap.remove(); resolve(v); };
      wrap.querySelectorAll("[data-i]").forEach((el) => el.addEventListener("click", () => {
        const b = buttons[+el.dataset.i];
        close(typeof b.value === "function" ? b.value(wrap) : b.value);
      }));
      wrap.addEventListener("click", (e) => { if (e.target === wrap) close(null); });
      if (onOpen) onOpen(wrap);
    });
  }
  const confirmBox = (title, text, okLabel = "Zmazať") => modal({
    title, html: `<p>${esc(text)}</p>`,
    buttons: [{ label: "Zrušiť", value: false }, { label: okLabel, value: true, cls: "danger" }],
  });
  async function promptBox(title, value = "", placeholder = "") {
    return modal({
      title,
      html: `<input class="input" id="pb" value="${esc(value)}" placeholder="${esc(placeholder)}">`,
      buttons: [{ label: "Zrušiť", value: null }, { label: "Uložiť", cls: "primary", value: (w) => w.querySelector("#pb").value.trim() || null }],
      onOpen: (w) => { const i = w.querySelector("#pb"); i.focus(); i.select(); i.addEventListener("keydown", (e) => { if (e.key === "Enter") w.querySelectorAll("[data-i]")[1].click(); }); },
    });
  }

  function fmtAddr(a, fallback) {
    if (!a) return fallback || "";
    const street = [a.road || a.pedestrian || a.footway || a.square || a.hamlet, a.house_number].filter(Boolean).join(" ");
    const town = a.city || a.town || a.village || a.municipality || a.suburb || "";
    const s = [street, town].filter(Boolean).join(", ");
    return s || fallback || "";
  }

  async function geocode(q) {
    const u = new URL(CFG.nominatimUrl + "/search");
    u.search = new URLSearchParams({ format: "jsonv2", q, countrycodes: "sk,cz", limit: "8", addressdetails: "1", "accept-language": "sk", viewbox: CFG.searchViewbox, bounded: "0" });
    const r = await fetch(u); if (!r.ok) throw new Error("Vyhľadávanie nefunguje (" + r.status + ")");
    return (await r.json()).map((x) => ({ lat: +x.lat, lng: +x.lon, name: x.name || "", address: fmtAddr(x.address, x.display_name), full: x.display_name }));
  }
  async function reverse(lat, lng) {
    const u = new URL(CFG.nominatimUrl + "/reverse");
    u.search = new URLSearchParams({ format: "jsonv2", lat, lon: lng, zoom: "18", addressdetails: "1", "accept-language": "sk" });
    const r = await fetch(u); if (!r.ok) return "";
    const x = await r.json(); return fmtAddr(x.address, x.display_name);
  }

  function tiles(map) { L.tileLayer(CFG.tileUrl, { maxZoom: 19, attribution: CFG.tileAttribution }).addTo(map); }
  function numIcon(n, cls = "") { return L.divIcon({ className: "num-marker " + cls, html: `<span>${esc(n)}</span>`, iconSize: [30, 30], iconAnchor: [15, 15] }); }

  // ---------- smerovanie ----------
  let cleanup = []; // funkcie na upratanie pri zmene obrazovky
  function go(hash) { if (location.hash !== hash) location.hash = hash; else render(); }
  function render() {
    cleanup.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
    cleanup = [];
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    const [view, a, b] = parts;
    if (gated(view)) return viewCode();
    if (view === "r" && a) return viewRoute(a);
    if (view === "e" && a) return viewEditRoute(a);
    if (view === "s" && a && b) return viewEditStop(a, b);
    if (view === "nav") return viewNav();
    if (view === "settings") return viewSettings();
    if (view === "info") return viewInfo();
    return viewHome();
  }
  window.addEventListener("hashchange", render);
  // Bez firemného kódu sa trasy neukážu. Rozbehnutý rozvoz sa však nepreruší, kód si appka vypýta po ňom.
  function gated(view) {
    const run = view === "nav" && loadRun();
    return Store.needCode && !(run && Store.get(run.routeId));
  }
  Store.onChange(() => {
    const v = location.hash.replace(/^#\/?/, "").split("/")[0];
    const shown = !!document.getElementById("code");
    if (gated(v)) { if (!shown && v !== "s") render(); return; } // rozpísanú zastávku nezahodiť
    if (shown) return render();
    if (v === "" || v === "r") render();
    else if (v === "e" && !(document.activeElement && document.activeElement.tagName === "INPUT")) render();
    updateSyncBadge();
  });

  // Stavy pripojenia: odznak v hornej lište a vysvetlivky v nastaveniach.
  const SYNC_STATES = {
    local: { cls: "warn", t: "Len v tomto telefóne", info: "Trasy sú uložené iba v tomto telefóne, ostatní ich nevidia." },
    online: { cls: "ok", t: "Zdieľané ✓", info: "Všetko funguje. Trasy sú spoločné a každú zmenu hneď uvidia aj ostatní." },
    connecting: { cls: "warn", t: "Pripájam…", info: "Appka sa práve pripája, zvyčajne to trvá pár sekúnd. Trasy môžeš upravovať, zmeny sa odošlú po pripojení." },
    offline: { cls: "warn", t: "Offline – uloží sa neskôr", info: "Telefón nemá internet. Vidíš naposledy uložené trasy a tvoje zmeny sa odošlú, keď sa internet vráti." },
    error: { cls: "err", t: "Chyba pripojenia", info: "Appka sa nevie pripojiť k spoločným trasám. Tvoje zmeny ostanú uložené v tomto telefóne a odošlú sa po pripojení. Skontroluj internet, appku zavri a znova otvor." },
  };
  const syncKey = () => Store.mode === "local" ? "local" : Store.status;
  function syncText() { return SYNC_STATES[syncKey()] || { cls: "", t: "" }; }
  function updateSyncBadge() {
    document.querySelectorAll("[data-sync]").forEach((row) => row.classList.toggle("cur", row.dataset.sync === syncKey()));
    const el = document.getElementById("sync"); if (!el) return;
    const s = syncText(); el.className = "badge " + s.cls; el.textContent = s.t;
  }

  // ---------- FIREMNÝ KÓD ----------
  const CODE_ERRORS = {
    wrong: "Tento kód nie je správny. Skús ho zadať znova.",
    many: "Príliš veľa pokusov. Počkaj pár minút a skús to znova.",
    offline: "Nedá sa pripojiť. Skontroluj internet a skús to znova.",
    denied: "Kód je správny, ale databáza appku nepustila. Treba skontrolovať pravidlá vo Firebase.",
    error: "Kód sa nepodarilo overiť. Skús to o chvíľu znova.",
  };
  function viewCode() {
    $app.innerHTML = `
      <header class="bar"><img class="logo" src="icons/logo-white.png" alt="NG Auto" width="91" height="28"><h1>NG Trasy</h1></header>
      <main class="page"><form class="card code-form" id="code-form">
        <label class="field" for="code"><b>Zadaj firemný kód</b></label>
        <p class="muted">Stačí raz, telefón si ho zapamätá. Kód ti dá vedúci.</p>
        <input class="input" id="code" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go">
        <p class="code-err" id="code-err" role="alert"></p>
        <button class="btn primary big wide" id="code-ok">Pokračovať</button>
      </form></main>`;
    const $ = (q) => $app.querySelector(q);
    $("#code-form").onsubmit = async (e) => {
      e.preventDefault();
      const code = $("#code").value.replace(/\s+/g, "");
      if (!code) return $("#code").focus();
      const btn = $("#code-ok"), err = $("#code-err");
      btn.disabled = true; btn.textContent = "Overujem…"; err.textContent = "";
      const result = await Store.login(code);
      if (result === "ok") return toast("Kód je správny, telefón si ho zapamätal");
      btn.disabled = false; btn.textContent = "Pokračovať"; err.textContent = CODE_ERRORS[result];
    };
  }

  // ---------- HOME ----------
  function viewHome() {
    const routes = Store.list();
    const run = loadRun();
    const runRoute = run && Store.get(run.routeId);
    $app.innerHTML = `
      <header class="bar home"><img class="logo" src="icons/logo-white.png" alt="NG Auto" width="91" height="28"><h1>NG Trasy</h1><span id="sync" class="badge"></span><span class="bar-btns"><button class="icon-btn" id="info" title="Informácie" aria-label="Informácie"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6M12 7v.01"/></svg></button><button class="icon-btn" id="settings" title="Nastavenia" aria-label="Nastavenia">⚙</button></span></header>
      <main class="page">
        ${runRoute ? `<button class="btn primary big wide" id="resume">▶ Pokračovať v rozvoze ${esc(runRoute.name)} (${run.idx + 1}/${run.stopIds.length})</button>` : ""}
        <h2 class="section">Trasy</h2>
        <div class="list">
          ${routes.length ? routes.map((r) => `
            <button class="route-card" data-id="${esc(r.id)}">
              <span class="route-name">${esc(r.name)}</span>
              <span class="muted">${r.stops.length} ${r.stops.length === 1 ? "zastávka" : r.stops.length >= 2 && r.stops.length <= 4 ? "zastávky" : "zastávok"}</span>
            </button>`).join("") : `<p class="empty">Zatiaľ tu nie je žiadna trasa. Vytvor prvú tlačidlom dole.</p>`}
        </div>
        <button class="btn wide" id="add">+ Nová trasa</button>
      </main>`;
    updateSyncBadge();
    $app.querySelectorAll(".route-card").forEach((el) => el.addEventListener("click", () => go("#/r/" + el.dataset.id)));
    $app.querySelector("#settings").onclick = () => go("#/settings");
    $app.querySelector("#info").onclick = () => go("#/info");
    $app.querySelector("#add").onclick = async () => {
      const name = await promptBox("Nová trasa", "", "napr. TN1");
      if (!name) return;
      const id = uid();
      await Store.save({ id, name, stops: [] });
      go("#/e/" + id);
    };
    const res = $app.querySelector("#resume"); if (res) res.onclick = () => go("#/nav");
  }

  // ---------- DETAIL TRASY (výber zastávok na dnes) ----------
  function viewRoute(id) {
    const r = Store.get(id);
    if (!r) { $app.innerHTML = `<header class="bar"><button class="icon-btn" onclick="history.back()">←</button><h1>Trasa</h1></header><main class="page"><p class="empty">Trasa sa nenašla (možno sa ešte načítava).</p></main>`; return; }
    let sel;
    try { sel = new Set(JSON.parse(localStorage.getItem(SEL_KEY + id))); } catch { sel = null; }
    if (!sel || !(sel instanceof Set) || !sel.size) sel = new Set(r.stops.map((s) => s.id));
    // nové zastávky, ktoré ešte nikto neodškrtol, nech sú zapnuté
    const known = new Set(JSON.parse(localStorage.getItem(SEL_KEY + id + ".known") || "[]"));
    r.stops.forEach((s) => { if (!known.has(s.id)) sel.add(s.id); });
    const persist = () => {
      localStorage.setItem(SEL_KEY + id, JSON.stringify([...sel]));
      localStorage.setItem(SEL_KEY + id + ".known", JSON.stringify(r.stops.map((s) => s.id)));
    };
    persist();

    $app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back">←</button><h1>${esc(r.name)}</h1><button class="btn small" id="edit">✎ Upraviť</button></header>
      <main class="page with-footer">
        <div id="mini" class="mini-map"></div>
        <div class="row between"><h2 class="section">Ktoré zastávky ideš dnes?</h2></div>
        <div class="row gap"><button class="btn small" id="all">Všetky</button><button class="btn small" id="none">Žiadne</button></div>
        <div class="list" id="stops">
          ${r.stops.length ? r.stops.map((s, i) => `
            <label class="stop-row check">
              <input type="checkbox" data-id="${esc(s.id)}" ${sel.has(s.id) ? "checked" : ""}>
              <span class="num">${i + 1}</span>
              <span class="stop-text"><b>${esc(s.name || "Bez názvu")}</b><small>${esc(s.address || "")}</small>${s.note ? `<small class="note">📝 ${esc(s.note)}</small>` : ""}</span>
            </label>`).join("") : `<p class="empty">Trasa nemá žiadne zastávky. Pridaj ich cez „Upraviť“.</p>`}
        </div>
      </main>
      <footer class="footer"><button class="btn primary big wide" id="start">▶ Štart</button></footer>`;
    const startBtn = $app.querySelector("#start");
    const upd = () => { const n = r.stops.filter((s) => sel.has(s.id)).length; startBtn.textContent = `▶ Štart (${n} ${n === 1 ? "zastávka" : n >= 2 && n <= 4 ? "zastávky" : "zastávok"})`; startBtn.disabled = !n; };
    upd();
    $app.querySelector("#back").onclick = () => go("#/");
    $app.querySelector("#edit").onclick = () => go("#/e/" + id);
    $app.querySelectorAll("#stops input").forEach((cb) => cb.addEventListener("change", () => {
      cb.checked ? sel.add(cb.dataset.id) : sel.delete(cb.dataset.id); persist(); upd(); drawMini();
    }));
    $app.querySelector("#all").onclick = () => { r.stops.forEach((s) => sel.add(s.id)); persist(); render(); };
    $app.querySelector("#none").onclick = () => { sel.clear(); localStorage.setItem(SEL_KEY + id, "[]"); localStorage.setItem(SEL_KEY + id + ".known", JSON.stringify(r.stops.map((s) => s.id))); $app.querySelectorAll("#stops input").forEach((c) => (c.checked = false)); upd(); drawMini(); };
    startBtn.onclick = () => {
      const stopIds = r.stops.filter((s) => sel.has(s.id)).map((s) => s.id);
      if (!stopIds.length) return;
      saveRun({ routeId: id, stopIds, idx: 0, done: [], startedAt: Date.now() });
      go("#/nav");
    };

    // malá mapa so zastávkami
    const map = L.map("mini", { zoomControl: false, attributionControl: false });
    tiles(map);
    const layer = L.layerGroup().addTo(map);
    function drawMini() {
      layer.clearLayers();
      const pts = [];
      r.stops.forEach((s, i) => {
        if (s.lat == null) return;
        const on = sel.has(s.id);
        L.marker([s.lat, s.lng], { icon: numIcon(i + 1, on ? "" : "off") }).addTo(layer);
        if (on) pts.push([s.lat, s.lng]);
      });
      if (pts.length > 1) L.polyline(pts, { color: "#218340", weight: 3, dashArray: "6 6", opacity: 0.7 }).addTo(layer);
      return pts;
    }
    const pts = drawMini();
    const all = r.stops.filter((s) => s.lat != null).map((s) => [s.lat, s.lng]);
    if (all.length) map.fitBounds(all.length > 1 ? all : [all[0], all[0]], { padding: [30, 30], maxZoom: 15 });
    else map.setView(CFG.defaultCenter, 12);
    void pts;
    cleanup.push(() => map.remove());
  }

  // ---------- ÚPRAVA TRASY ----------
  function viewEditRoute(id) {
    const r = Store.get(id);
    if (!r) return go("#/");
    $app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back">←</button><h1>Upraviť trasu</h1></header>
      <main class="page">
        <label class="field">Názov trasy<input class="input" id="name" value="${esc(r.name)}"></label>
        <h2 class="section">Zastávky v poradí jazdy</h2>
        <div class="list">
          ${r.stops.map((s, i) => `
            <div class="stop-row">
              <span class="num">${i + 1}</span>
              <span class="stop-text" data-edit="${esc(s.id)}"><b>${esc(s.name || "Bez názvu")}</b><small>${esc(s.address || "")}</small>${s.note ? `<small class="note">📝 ${esc(s.note)}</small>` : ""}${s.lat == null ? `<small class="err-text">⚠ chýba poloha na mape</small>` : ""}</span>
              <span class="actions">
                <button class="icon-btn sm" data-up="${i}" ${i === 0 ? "disabled" : ""}>▲</button>
                <button class="icon-btn sm" data-down="${i}" ${i === r.stops.length - 1 ? "disabled" : ""}>▼</button>
                <button class="icon-btn sm" data-edit="${esc(s.id)}">✎</button>
                <button class="icon-btn sm danger" data-del="${esc(s.id)}">🗑</button>
              </span>
            </div>`).join("") || `<p class="empty">Zatiaľ žiadne zastávky.</p>`}
        </div>
        <button class="btn primary wide" id="add">+ Pridať zastávku</button>
        <button class="btn danger-outline wide" id="delroute">Zmazať celú trasu</button>
      </main>`;
    const back = () => go("#/r/" + id);
    $app.querySelector("#back").onclick = back;
    const nameEl = $app.querySelector("#name");
    nameEl.addEventListener("change", async () => { const v = nameEl.value.trim(); if (v && v !== r.name) { r.name = v; await Store.save(r); toast("Názov uložený"); } });
    const move = async (i, d) => { const s = r.stops.splice(i, 1)[0]; r.stops.splice(i + d, 0, s); await Store.save(r); };
    $app.querySelectorAll("[data-up]").forEach((b) => (b.onclick = () => move(+b.dataset.up, -1)));
    $app.querySelectorAll("[data-down]").forEach((b) => (b.onclick = () => move(+b.dataset.down, 1)));
    $app.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => go(`#/s/${id}/${b.dataset.edit}`)));
    $app.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
      const s = r.stops.find((x) => x.id === b.dataset.del);
      if (await confirmBox("Zmazať zastávku?", `${s.name || "Zastávka"} sa odstráni z trasy ${r.name}.`)) {
        r.stops = r.stops.filter((x) => x.id !== s.id); await Store.save(r); toast("Zastávka zmazaná");
      }
    }));
    $app.querySelector("#add").onclick = () => go(`#/s/${id}/new`);
    $app.querySelector("#delroute").onclick = async () => {
      if (await confirmBox("Zmazať trasu?", `Trasa ${r.name} a všetky jej zastávky (${r.stops.length}) sa zmažú pre všetkých.`)) {
        await Store.remove(id); go("#/");
      }
    };
  }

  // ---------- ÚPRAVA ZASTÁVKY (adresa alebo klik na mapu) ----------
  function viewEditStop(routeId, stopId) {
    const r = Store.get(routeId);
    if (!r) return go("#/");
    const isNew = stopId === "new";
    const orig = isNew ? null : r.stops.find((s) => s.id === stopId);
    if (!isNew && !orig) return go("#/e/" + routeId);
    const d = Object.assign({ id: uid(), name: "", address: "", note: "", lat: null, lng: null }, orig || {});

    $app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back">←</button><h1>${isNew ? "Nová zastávka" : "Upraviť zastávku"}</h1></header>
      <main class="page stop-edit">
        <div class="search">
          <input class="input" id="q" placeholder="Hľadať adresu alebo firmu…" enterkeyhint="search">
          <button class="btn primary" id="find">Hľadať</button>
        </div>
        <div id="results" class="results hidden"></div>
        <div class="map-wrap">
          <div id="emap" class="edit-map"></div>
          <button class="fab" id="here" title="Moja poloha">◎</button>
          <div class="map-hint">Ťukni na mapu tam, kde presne je miesto vykládky. Špendlík sa dá aj potiahnuť.</div>
        </div>
        <label class="field">Názov / firma<input class="input" id="name" value="${esc(d.name)}" placeholder="napr. Autoservis Novák"></label>
        <label class="field">Adresa<input class="input" id="addr" value="${esc(d.address)}" placeholder="Ulica číslo, mesto"></label>
        <label class="field">Poznámka pre vodiča<textarea class="input" id="note" rows="3" placeholder="napr. brána býva zatvorená, zvoniť pri sklade">${esc(d.note)}</textarea></label>
        <div class="row gap"><button class="btn wide" id="cancel">Zrušiť</button><button class="btn primary wide" id="save">Uložiť</button></div>
      </main>`;
    const $ = (s) => $app.querySelector(s);
    const back = () => history.length > 1 ? history.back() : go("#/e/" + routeId);
    $("#back").onclick = back; $("#cancel").onclick = back;

    const map = L.map("emap"); tiles(map);
    cleanup.push(() => map.remove());
    // ostatné zastávky trasy pre orientáciu
    r.stops.forEach((s, i) => { if (s.id !== d.id && s.lat != null) L.marker([s.lat, s.lng], { icon: numIcon(i + 1, "off"), interactive: false }).addTo(map); });
    let marker = null;
    function place(lat, lng, pan = true) {
      d.lat = +lat.toFixed(7); d.lng = +lng.toFixed(7);
      if (!marker) {
        marker = L.marker([d.lat, d.lng], { draggable: true, icon: numIcon("★", "target") }).addTo(map);
        marker.on("dragend", () => { const p = marker.getLatLng(); place(p.lat, p.lng, false); fillAddress(); });
      } else marker.setLatLng([d.lat, d.lng]);
      if (pan) map.setView([d.lat, d.lng], Math.max(map.getZoom() || 0, 17));
    }
    async function fillAddress() {
      const a = $("#addr");
      if (a.value.trim() && a.dataset.auto !== "1") return; // ručne zadanú adresu neprepisuj
      try { const t = await reverse(d.lat, d.lng); if (t) { a.value = t; a.dataset.auto = "1"; } } catch { /* offline */ }
    }
    $("#addr").addEventListener("input", (e) => { e.target.dataset.auto = "0"; });
    if (d.lat != null) place(d.lat, d.lng);
    else {
      const pts = r.stops.filter((s) => s.lat != null).map((s) => [s.lat, s.lng]);
      if (pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 15 }); else map.setView(CFG.defaultCenter, 13);
    }
    map.on("click", (e) => { place(e.latlng.lat, e.latlng.lng, false); fillAddress(); });

    $("#here").onclick = () => {
      if (!navigator.geolocation) return toast("Telefón nepodporuje polohu");
      toast("Zisťujem polohu…");
      navigator.geolocation.getCurrentPosition((p) => { place(p.coords.latitude, p.coords.longitude); fillAddress(); },
        () => toast("Polohu sa nepodarilo zistiť. Zapni GPS."), { enableHighAccuracy: true, timeout: 15000 });
    };

    const results = $("#results");
    async function doSearch() {
      const q = $("#q").value.trim(); if (!q) return;
      results.classList.remove("hidden"); results.innerHTML = `<div class="muted pad">Hľadám…</div>`;
      try {
        const list = await geocode(q);
        if (!list.length) { results.innerHTML = `<div class="muted pad">Nič som nenašiel. Skús inak, alebo ťukni priamo na mapu.</div>`; return; }
        results.innerHTML = list.map((x, i) => `<button class="result" data-i="${i}"><b>${esc(x.name || x.address)}</b><small>${esc(x.full)}</small></button>`).join("");
        results.querySelectorAll(".result").forEach((b) => (b.onclick = () => {
          const x = list[+b.dataset.i];
          place(x.lat, x.lng);
          if (!$("#addr").value.trim() || $("#addr").dataset.auto === "1") { $("#addr").value = x.address; $("#addr").dataset.auto = "0"; }
          if (!$("#name").value.trim() && x.name && x.name !== x.address) $("#name").value = x.name;
          results.classList.add("hidden");
          toast("Skontroluj špendlík a prípadne ho posuň na presné miesto");
        }));
      } catch (e) { results.innerHTML = `<div class="muted pad">${esc(e.message)}</div>`; }
    }
    $("#find").onclick = doSearch;
    $("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doSearch(); } });

    $("#save").onclick = async () => {
      d.name = $("#name").value.trim(); d.address = $("#addr").value.trim(); d.note = $("#note").value.trim();
      if (d.lat == null) return toast("Najprv vyhľadaj adresu alebo ťukni na mapu, kde je zastávka.");
      if (!d.name) d.name = d.address || "Zastávka";
      const cur = Store.get(routeId); // čerstvá verzia
      const i = cur.stops.findIndex((s) => s.id === d.id);
      if (i >= 0) cur.stops[i] = d; else cur.stops.push(d);
      await Store.save(cur);
      toast("Zastávka uložená");
      back();
    };
  }

  // ---------- ROZVOZ / NAVIGÁCIA ----------
  function loadRun() { try { return JSON.parse(localStorage.getItem(RUN_KEY)); } catch { return null; } }
  function saveRun(run) { if (run) localStorage.setItem(RUN_KEY, JSON.stringify(run)); else localStorage.removeItem(RUN_KEY); }

  let voices = [];
  function pickVoice() {
    voices = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
    return voices.find((v) => /^sk/i.test(v.lang)) || voices.find((v) => /^cs/i.test(v.lang)) || null;
  }
  if (window.speechSynthesis) speechSynthesis.onvoiceschanged = pickVoice;
  function speak(text, interrupt = false) {
    if (!settings.voice || !window.speechSynthesis) return;
    if (interrupt) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "sk-SK"; const v = pickVoice(); if (v) u.voice = v;
    u.rate = 1.0;
    try { speechSynthesis.speak(u); } catch (e) { console.warn(e); }
  }

  function viewNav() {
    document.body.classList.add("navmode");
    cleanup.push(() => document.body.classList.remove("navmode"));
    const run = loadRun();
    const route = run && Store.get(run.routeId);
    if (!run) return go("#/");
    if (!route) {
      // trasu naozaj niekto zmazal
      if (Store.mode === "local" || Store.status === "online") { saveRun(null); return go("#/"); }
      // trasy sa ešte len načítavajú: rozvoz nerušiť, počkať na ne
      $app.innerHTML = `<header class="bar"><button class="icon-btn" id="back">←</button><h1>Rozvoz</h1></header>
        <main class="page"><p class="empty">Načítavam rozvoz…</p></main>`;
      $app.querySelector("#back").onclick = () => go("#/");
      cleanup.push(Store.onChange(render));
      return;
    }
    const stopById = (id) => route.stops.find((s) => s.id === id);
    run.stopIds = run.stopIds.filter((id) => stopById(id)); // zmazané zastávky preskoč
    if (run.idx >= run.stopIds.length) return finished();

    $app.innerHTML = `
      <div class="nav">
        <div id="nmap" class="nav-map"></div>
        <div class="nav-top" id="banner">
          <div class="arrow" id="b-icon">⌛</div>
          <div class="b-text"><div class="b-dist" id="b-dist"></div><div class="b-instr" id="b-instr">Čakám na GPS…</div><div class="b-street" id="b-street"></div></div>
        </div>
        <div class="nav-tools">
          <button class="fab" id="end" title="Ukončiť">✕</button>
          <button class="fab" id="voice" title="Hlas">${settings.voice ? "🔊" : "🔇"}</button>
          <button class="fab hidden" id="recenter" title="Na moju polohu">◎</button>
        </div>
        <div class="nav-panel">
          <button class="progress" id="prog"></button>
          <div class="stop-title" id="s-name"></div>
          <div class="muted" id="s-addr"></div>
          <div class="note-box hidden" id="s-note"></div>
          <div class="eta" id="s-eta"></div>
          <div class="row gap">
            <button class="btn" id="prev">◀</button>
            <button class="btn" id="gmaps">Google Maps</button>
            <button class="btn primary grow" id="next">Hotovo ▶</button>
          </div>
          <div class="list run-list hidden" id="runlist"></div>
        </div>
      </div>`;
    const $ = (s) => $app.querySelector(s);

    const map = L.map("nmap", { zoomControl: false });
    tiles(map);
    map.setView(CFG.defaultCenter, 13);
    const stopsLayer = L.layerGroup().addTo(map);
    let line = null, lineDone = null, me = null, accCircle = null;
    let geom = null, fetching = false, fetchCtl = null, lastRouteAt = 0, offCount = 0;
    let fix = null, following = true, announced = {}, watchId = null, wake = null, alive = true;

    map.on("dragstart", () => { following = false; $("#recenter").classList.remove("hidden"); });
    $("#recenter").onclick = () => { following = true; $("#recenter").classList.add("hidden"); if (fix) map.setView([fix.lat, fix.lng], 17); };

    const target = () => stopById(run.stopIds[run.idx]);

    function drawStops() {
      stopsLayer.clearLayers();
      run.stopIds.forEach((id, i) => {
        const s = stopById(id); if (!s || s.lat == null) return;
        const cls = i < run.idx ? "done" : i === run.idx ? "current" : "";
        L.marker([s.lat, s.lng], { icon: numIcon(i + 1, cls), zIndexOffset: i === run.idx ? 1000 : 0 }).addTo(stopsLayer);
      });
    }

    function showStop() {
      const s = target();
      $("#prog").textContent = `Zastávka ${run.idx + 1} z ${run.stopIds.length} ▾`;
      $("#s-name").textContent = s.name || "Zastávka";
      $("#s-addr").textContent = s.address || "";
      const n = $("#s-note"); n.textContent = s.note ? "📝 " + s.note : ""; n.classList.toggle("hidden", !s.note);
      $("#s-eta").textContent = "";
      $("#prev").disabled = run.idx === 0;
      $("#next").textContent = run.idx === run.stopIds.length - 1 ? "Hotovo ✓" : "Hotovo ▶";
      drawStops();
      renderRunList();
    }

    function renderRunList() {
      const el = $("#runlist");
      el.innerHTML = run.stopIds.map((id, i) => {
        const s = stopById(id);
        const st = run.done.includes(id) ? "✓" : i === run.idx ? "➜" : "";
        return `<button class="stop-row run-item ${i === run.idx ? "cur" : ""}" data-i="${i}"><span class="num">${i + 1}</span><span class="stop-text"><b>${esc(s.name)}</b><small>${esc(s.address || "")}</small></span><span>${st}</span></button>`;
      }).join("");
      el.querySelectorAll(".run-item").forEach((b) => (b.onclick = () => { setIdx(+b.dataset.i, "jump"); el.classList.add("hidden"); }));
    }
    $("#prog").onclick = () => $("#runlist").classList.toggle("hidden");

    function setIdx(i, reason) {
      if (i >= run.stopIds.length) { saveRun(run); return finished(); }
      run.idx = Math.max(0, i); saveRun(run);
      geom = null; announced = {}; offCount = 0;
      if (line) { map.removeLayer(line); line = null; }
      if (lineDone) { map.removeLayer(lineDone); lineDone = null; }
      showStop();
      const s = target();
      if (reason !== "init") speak(`Ďalšia zastávka: ${s.name}.` + (s.note ? ` Poznámka: ${s.note}` : ""), true);
      if (fix) computeRoute(); else setBanner("⌛", "", "Čakám na GPS…", "");
      if (fix && s.lat != null) {
        following = true; $("#recenter").classList.add("hidden");
        map.fitBounds([[fix.lat, fix.lng], [s.lat, s.lng]], { paddingTopLeft: [40, 140], paddingBottomRight: [70, 40], maxZoom: 17 });
      }
    }

    function arrived(manual) {
      const s = target();
      if (!run.done.includes(s.id)) run.done.push(s.id);
      const nextS = stopById(run.stopIds[run.idx + 1]);
      if (!manual) {
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        toast(`✓ Na mieste: ${s.name}` + (nextS ? `\nĎalej: ${nextS.name}` : ""), 6000);
        speak(`Ste na mieste. ${s.name}.`, true);
      }
      setIdx(run.idx + 1, manual ? "manual" : "auto");
    }

    function setBanner(icon, dist, instr, street) {
      $("#b-icon").textContent = icon; $("#b-dist").textContent = dist; $("#b-instr").textContent = instr; $("#b-street").textContent = street || "";
    }

    async function computeRoute() {
      const s = target();
      if (!fix || !s || s.lat == null || fetching) return;
      fetching = true; lastRouteAt = Date.now();
      if (fetchCtl) fetchCtl.abort(); fetchCtl = new AbortController();
      try {
        const g = await Nav.fetchRoute([fix, { lat: s.lat, lng: s.lng }], fetchCtl.signal);
        if (!alive || target() !== s) return;
        geom = g; announced = {}; offCount = 0;
        if (line) map.removeLayer(line);
        if (lineDone) { map.removeLayer(lineDone); lineDone = null; }
        line = L.polyline(g.coords, { color: "#218340", weight: 7, opacity: 0.85 }).addTo(map);
        update();
      } catch (e) {
        if (e.name === "AbortError") return;
        console.warn(e);
        geom = null;
        const d = Nav.dist(fix, s);
        setBanner("🧭", Nav.fmtDist(d), "Trasu sa nepodarilo načítať", "Smer: rovná čiara k zastávke. Skúsim znova…");
        if (line) map.removeLayer(line);
        line = L.polyline([[fix.lat, fix.lng], [s.lat, s.lng]], { color: "#d8341d", weight: 4, dashArray: "8 8" }).addTo(map);
      } finally { fetching = false; }
    }

    function update() {
      const s = target(); if (!fix || !s) return;
      const dStop = s.lat != null ? Nav.dist(fix, s) : Infinity;
      // príchod na zastávku
      if (dStop <= settings.arriveRadius && fix.acc <= Math.max(60, settings.arriveRadius * 1.5)) return arrived(false);

      if (!geom) {
        if (!fetching && Date.now() - lastRouteAt > 8000) computeRoute();
        if (s.lat != null) $("#s-eta").textContent = `${Nav.fmtDist(dStop)} vzdušnou čiarou`;
        return;
      }
      const pr = Nav.project(fix, geom.coords, geom.cum);
      // mimo trasy -> prepočítať
      if (pr.off > 35 + Math.min(fix.acc, 40)) offCount++; else offCount = 0;
      if (offCount >= 3 && Date.now() - lastRouteAt > 6000) { offCount = 0; toast("Prepočítavam trasu…", 2000); computeRoute(); }

      // prejdená časť trasy šedou
      const passed = geom.coords.slice(0, pr.seg + 1).concat([[fix.lat, fix.lng]]);
      if (lineDone) lineDone.setLatLngs(passed); else lineDone = L.polyline(passed, { color: "#8d938f", weight: 7, opacity: 0.9 }).addTo(map);

      const remain = Math.max(0, geom.total - pr.along);
      const remainSec = geom.total ? geom.duration * (remain / geom.total) : 0;
      $("#s-eta").textContent = `${Nav.fmtDist(remain)} · ${Nav.fmtTime(remainSec)} · príchod ${new Date(Date.now() + remainSec * 1000).toLocaleTimeString("sk-SK", { hour: "2-digit", minute: "2-digit" })}`;

      const nx = Nav.nextStep(geom, pr.along);
      const st = nx.step;
      const isArrive = st.maneuver.type === "arrive";
      setBanner(st.icon, Nav.fmtDist(nx.distance), isArrive ? `Cieľ: ${s.name}` : st.text, isArrive ? (s.address || "") : (st.name || st.ref || ""));

      // hlasové pokyny
      const spd = fix.speed || 0;
      const far = spd > 20 ? 800 : spd > 12 ? 400 : 200;
      const near = spd > 20 ? 150 : spd > 12 ? 80 : 40;
      const key = nx.index;
      const a = announced[key] || (announced[key] = {});
      if (nx.distance <= near && !a.near) {
        a.near = a.far = true;
        if (!isArrive) speak(`Teraz ${lowerFirst(st.text)}`);
      } else if (nx.distance <= far && nx.distance > near * 1.5 && !a.far) {
        a.far = true;
        speak(isArrive ? `O ${Nav.sayDist(nx.distance)} ste na mieste: ${s.name}` : `O ${Nav.sayDist(nx.distance)} ${lowerFirst(st.text)}`);
      }
    }

    function onPos(p) {
      if (!alive) return;
      const first = !fix;
      fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy || 999, speed: p.coords.speed, heading: p.coords.heading };
      const ll = [fix.lat, fix.lng];
      const rot = fix.heading != null && !isNaN(fix.heading) && (fix.speed || 0) > 1 ? fix.heading : null;
      const icon = L.divIcon({ className: "me-marker", html: rot != null ? `<svg class="me-arrow" viewBox="0 0 36 36" style="transform:rotate(${rot}deg)"><path d="M18 3 L31 32 L18 25 L5 32 Z" fill="#218340" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg>` : `<div class="me-dot"></div>`, iconSize: [36, 36], iconAnchor: [18, 18] });
      if (!me) { me = L.marker(ll, { icon, zIndexOffset: 2000, interactive: false }).addTo(map); accCircle = L.circle(ll, { radius: fix.acc, color: "#218340", weight: 0, fillOpacity: 0.12 }).addTo(map); }
      else { me.setLatLng(ll); me.setIcon(icon); accCircle.setLatLng(ll); accCircle.setRadius(fix.acc); }
      if (first) {
        const s = target();
        if (s && s.lat != null) map.fitBounds([ll, [s.lat, s.lng]], { paddingTopLeft: [40, 140], paddingBottomRight: [70, 40], maxZoom: 17 });
        computeRoute();
      } else if (following) map.setView(ll, Math.max(map.getZoom(), 16), { animate: true });
      update();
    }
    function onPosErr(e) {
      const msg = e.code === 1 ? "Appka nemá povolenie na polohu. Povoľ ju v nastaveniach prehliadača." : "Nedarí sa zistiť polohu. Je zapnuté GPS?";
      setBanner("⚠", "", msg, "");
    }

    if (navigator.geolocation) watchId = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    else onPosErr({ code: 2 });

    async function keepAwake() { try { if ("wakeLock" in navigator && document.visibilityState === "visible") wake = await navigator.wakeLock.request("screen"); } catch { /* nevadí */ } }
    keepAwake();
    const onVis = () => { if (document.visibilityState === "visible") keepAwake(); };
    document.addEventListener("visibilitychange", onVis);
    const retry = setInterval(() => { if (!geom && fix && !fetching) computeRoute(); }, 15000);

    cleanup.push(() => {
      alive = false;
      if (watchId != null) navigator.geolocation.clearWatch(watchId);
      if (fetchCtl) fetchCtl.abort();
      clearInterval(retry);
      document.removeEventListener("visibilitychange", onVis);
      if (wake) wake.release().catch(() => {});
      if (window.speechSynthesis) speechSynthesis.cancel();
      map.remove();
    });

    $("#end").onclick = async () => {
      const r = await modal({ title: "Ukončiť rozvoz?", html: `<p>Hotových ${run.done.length} z ${run.stopIds.length} zastávok.</p>`,
        buttons: [{ label: "Pokračovať", value: null }, { label: "Prerušiť (pokračovať neskôr)", value: "pause" }, { label: "Ukončiť", value: "end", cls: "danger" }] });
      if (r === "pause") go("#/");
      if (r === "end") { saveRun(null); go("#/r/" + run.routeId); }
    };
    $("#voice").onclick = () => { settings.voice = !settings.voice; saveSettings(); $("#voice").textContent = settings.voice ? "🔊" : "🔇"; if (settings.voice) speak("Hlas zapnutý", true); else speechSynthesis.cancel(); };
    $("#next").onclick = () => arrived(true);
    $("#prev").onclick = () => setIdx(run.idx - 1, "manual");
    $("#gmaps").onclick = () => {
      const s = target(); if (!s || s.lat == null) return;
      window.open(`https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}&travelmode=driving`, "_blank");
    };

    showStop();
    setIdx(run.idx, "init");
    const s0 = target();
    speak(`Rozvoz ${route.name}. Prvá zastávka: ${s0.name}.` + (s0.note ? ` Poznámka: ${s0.note}` : ""));

    function finished() {
      cleanup.forEach((f) => { try { f(); } catch { /* */ } }); cleanup = [];
      const r2 = loadRun();
      saveRun(null);
      speak("Rozvoz je hotový. Dobrá práca!", true);
      $app.innerHTML = `<main class="page center"><div class="done-big">✅</div><h1>Rozvoz hotový</h1>
        <p class="muted">${esc(route.name)} · ${r2 ? r2.done.length : ""} zastávok</p>
        <button class="btn primary big wide" id="home">Domov</button></main>`;
      $app.querySelector("#home").onclick = () => go("#/");
    }
  }

  // ---------- NASTAVENIA ----------
  function viewSettings() {
    $app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back">←</button><h1>Nastavenia</h1></header>
      <main class="page">
        <div class="card"><b>Ukladanie trás</b><p><span id="sync" class="badge"></span></p>
          ${Store.mode === "local" ? `<p class="muted">Trasy sú zatiaľ uložené len v tomto telefóne. Po zapojení online úložiska ich uvidia všetci.</p>` : ""}</div>
        <label class="field">Za koľko metrov od zastávky sa berie, že si na mieste
          <input class="input" id="radius" type="number" min="15" max="300" step="5" value="${settings.arriveRadius}"></label>
        <div class="card"><b>Hlasová navigácia</b>
          <p class="muted">Ak hlas nehovorí po slovensky, v telefóne otvor Nastavenia → Systém → Jazyk a vstup → Prevod textu na reč a stiahni slovenčinu.</p>
          <button class="btn" id="test">▶ Vyskúšať hlas</button></div>
        <div class="card"><b>Záloha</b>
          <div class="row gap"><button class="btn" id="exp">Stiahnuť zálohu</button><label class="btn">Nahrať zálohu<input type="file" id="imp" accept=".json,application/json" hidden></label></div></div>
      </main>`;
    updateSyncBadge();
    const $ = (q) => $app.querySelector(q);
    $("#back").onclick = () => go("#/");
    $("#radius").onchange = (e) => { const v = Math.max(15, Math.min(300, +e.target.value || 50)); settings.arriveRadius = v; saveSettings(); toast("Uložené"); };
    $("#test").onclick = () => { const v = settings.voice; settings.voice = true; speak("O 200 metrov odbočte doprava.", true); settings.voice = v; };
    $("#exp").onclick = () => {
      const blob = new Blob([Store.exportJSON()], { type: "application/json" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
      a.download = `ng-trasy-${new Date().toISOString().slice(0, 10)}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    };
    $("#imp").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { const n = await Store.importJSON(await f.text()); toast(`Nahraných ${n} trás`); }
      catch (err) { toast("Chyba: " + err.message); }
    };
  }

  // ---------- INFORMÁCIE ----------
  function viewInfo() {
    // kým sú trasy zdieľané, stav „Len v tomto telefóne“ nastať nemôže (a naopak)
    const states = Object.keys(SYNC_STATES).filter((k) => (k === "local") === (Store.mode === "local"));
    $app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back">←</button><h1>Informácie</h1></header>
      <main class="page">
        <div class="card"><b>Stavy pripojenia</b>
          <p class="muted">Čo znamená stav pripojenia, ktorý vidíš hore na úvodnej obrazovke:</p>
          ${states.map((k) => `
            <div class="sync-row" data-sync="${k}">
              <div class="row gap"><span class="badge ${SYNC_STATES[k].cls}">${esc(SYNC_STATES[k].t)}</span><b class="now">práve teraz</b></div>
              <p>${esc(SYNC_STATES[k].info)}</p>
            </div>`).join("")}</div>
        <p class="muted small">NG Trasy v1.0 · mapy © OpenStreetMap · trasy OSRM<br><span class="author">Vyrobil Denis Tobias Gulis</span></p>
      </main>`;
    updateSyncBadge();
    $app.querySelector("#back").onclick = () => go("#/");
  }

  // ---------- štart ----------
  Store.init(); // hneď načíta trasy uložené v telefóne, až potom sa kreslí obrazovka
  render();
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();

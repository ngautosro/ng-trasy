// Úložisko trás: lokálne (localStorage) alebo zdieľané (Firebase Firestore).
(function () {
  const LS_KEY = "ngtrasy.routes.v1";
  const PEND_KEY = "ngtrasy.pending.v1";
  const listeners = new Set();
  let routes = {}; // id -> route
  let mode = "local"; // "local" | "cloud"
  let status = "local"; // local | connecting | online | offline | error
  let fsCol = null;

  function emit() { [...listeners].forEach((fn) => { try { fn(); } catch (e) { console.error(e); } }); }

  function loadLocal() {
    try { routes = JSON.parse(localStorage.getItem(LS_KEY) || "{}") || {}; } catch { routes = {}; }
  }
  function saveLocal() { localStorage.setItem(LS_KEY, JSON.stringify(routes)); }

  // Zmeny urobené bez spojenia čakajú v telefóne, kým sa neozve server (aj po zavretí appky).
  // id -> { at: čas zmeny, route: trasa alebo null, keď bola zmazaná }
  const sending = new Set(); // zmeny odoslané v tomto spustení, čakajú na potvrdenie
  function loadPending() {
    try { return JSON.parse(localStorage.getItem(PEND_KEY) || "{}") || {}; } catch { return {}; }
  }
  function setPending(id, change) {
    const p = loadPending();
    if (change) p[id] = change; else delete p[id];
    localStorage.setItem(PEND_KEY, JSON.stringify(p));
  }
  function writeCloud(id, route) {
    if (!route) return fsCol.doc(id).delete();
    const { id: _, ...data } = route;
    return fsCol.doc(id).set(data);
  }
  // Doplní čakajúce zmeny do trás zo servera. Keď tú istú trasu medzitým
  // zmenil niekto iný, platí novšia zmena. fromServer = môžu sa odoslať.
  function applyPending(next, fromServer) {
    for (const [id, change] of Object.entries(loadPending())) {
      const remote = next[id];
      if (remote && (remote.updatedAt || 0) > change.at) {
        if (fromServer) setPending(id, null);
        continue;
      }
      if (change.route) next[id] = change.route; else delete next[id];
      const key = id + ":" + change.at;
      if (!fromServer || sending.has(key)) continue;
      sending.add(key);
      writeCloud(id, change.route).then(() => {
        const cur = loadPending()[id];
        if (cur && cur.at === change.at) setPending(id, null);
      }).catch((e) => { console.error(e); status = "error"; emit(); }); // ostáva čakať na ďalšie otvorenie
    }
  }

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = src; s.onload = res; s.onerror = () => rej(new Error("Nepodarilo sa načítať " + src));
      document.head.appendChild(s);
    });
  }

  async function initCloud(cfg) {
    mode = "cloud"; status = "connecting"; emit();
    const v = "10.14.1";
    await loadScript(`https://www.gstatic.com/firebasejs/${v}/firebase-app-compat.js`);
    await loadScript(`https://www.gstatic.com/firebasejs/${v}/firebase-auth-compat.js`);
    await loadScript(`https://www.gstatic.com/firebasejs/${v}/firebase-firestore-compat.js`);
    firebase.initializeApp(cfg);
    const db = firebase.firestore();
    try { await db.enablePersistence({ synchronizeTabs: true }); } catch (e) { console.warn("persistence", e); }
    await firebase.auth().signInAnonymously();
    fsCol = db.collection("routes");
    fsCol.onSnapshot({ includeMetadataChanges: true }, (snap) => {
      // prázdna odpoveď bez spojenia neznamená, že trasy niekto zmazal
      if (snap.metadata.fromCache && snap.empty && Object.keys(routes).length) { status = "offline"; emit(); return; }
      const next = {};
      snap.forEach((d) => { next[d.id] = Object.assign({}, d.data(), { id: d.id }); });
      applyPending(next, !snap.metadata.fromCache);
      routes = next;
      saveLocal(); // záloha pre prípad výpadku
      status = snap.metadata.fromCache ? "offline" : "online";
      emit();
    }, (err) => { console.error(err); status = "error"; emit(); });
  }

  async function commit(id, route, at) {
    const direct = mode === "cloud" && status === "online";
    if (mode === "cloud") setPending(id, direct ? null : { at, route });
    saveLocal(); emit();
    if (direct) await writeCloud(id, route);
  }

  const Store = {
    async init() {
      loadLocal();
      const cfg = window.NG_CONFIG && window.NG_CONFIG.firebase;
      if (cfg) {
        try { await initCloud(cfg); }
        catch (e) { console.error(e); status = "error"; emit(); }
      } else { emit(); }
    },
    get mode() { return mode; },
    get status() { return status; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    list() {
      return Object.values(routes).sort((a, b) => (a.name || "").localeCompare(b.name || "", "sk", { numeric: true }));
    },
    get(id) { return routes[id] || null; },
    async save(route) {
      route = JSON.parse(JSON.stringify(route));
      route.updatedAt = Date.now();
      routes[route.id] = route;
      await commit(route.id, route, route.updatedAt);
    },
    async remove(id) {
      delete routes[id];
      await commit(id, null, Date.now());
    },
    exportJSON() { return JSON.stringify({ app: "ngtrasy", version: 1, routes: Store.list() }, null, 2); },
    async importJSON(text) {
      const data = JSON.parse(text);
      const list = Array.isArray(data) ? data : data.routes;
      if (!Array.isArray(list)) throw new Error("Súbor neobsahuje trasy.");
      for (const r of list) {
        if (!r || !r.id || !Array.isArray(r.stops)) continue;
        await Store.save(r);
      }
      return list.length;
    },
  };

  window.Store = Store;
})();

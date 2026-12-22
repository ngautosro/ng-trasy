// Úložisko trás: lokálne (localStorage) alebo zdieľané (Firebase Firestore).
(function () {
  const LS_KEY = "ngtrasy.routes.v1";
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
      routes = next;
      saveLocal(); // záloha pre prípad výpadku
      status = snap.metadata.fromCache ? "offline" : "online";
      emit();
    }, (err) => { console.error(err); status = "error"; emit(); });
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
      saveLocal(); emit();
      if (fsCol) { const { id, ...data } = route; await fsCol.doc(id).set(data); }
    },
    async remove(id) {
      delete routes[id];
      saveLocal(); emit();
      if (fsCol) await fsCol.doc(id).delete();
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

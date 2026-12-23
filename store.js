// Úložisko trás: lokálne (localStorage) alebo zdieľané (Firebase Firestore).
(function () {
  const LS_KEY = "ngtrasy.routes.v1";
  const PEND_KEY = "ngtrasy.pending.v1";
  const listeners = new Set();
  let routes = {}; // id -> route
  let mode = "local"; // "local" | "cloud"
  let status = "local"; // local | connecting | online | offline | error | code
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
  // Zmena čaká v telefóne, kým ju server nepotvrdí.
  async function send(id, change) {
    sending.add(id + ":" + change.at);
    try {
      await writeCloud(id, change.route);
      const cur = loadPending()[id];
      if (cur && cur.at === change.at) setPending(id, null);
    } catch (e) { failed(e); } // ostáva čakať na ďalšie otvorenie alebo na zadanie kódu
  }

  // Firemný kód: je to heslo spoločného účtu vo Firebase, v appke ani na GitHube nie je.
  // Appka si ho pýta, až keď ju databáza bez neho odmietne. Prihlásenie si telefón pamätá.
  const CODE_KEY = "ngtrasy.needcode.v1";
  function setNeedCode(on) { if (on) localStorage.setItem(CODE_KEY, "1"); else localStorage.removeItem(CODE_KEY); }
  const isDenied = (e) => ["permission-denied", "unauthenticated", "auth/operation-not-allowed", "auth/admin-restricted-operation"].includes(e && e.code);
  function failed(e) {
    console.error(e);
    if (isDenied(e)) { setNeedCode(true); status = "code"; } else status = "error";
    emit();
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
      send(id, change);
    }
  }

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = src; s.onload = res; s.onerror = () => rej(new Error("Nepodarilo sa načítať " + src));
      document.head.appendChild(s);
    });
  }

  let prepared = null;
  function prepare(cfg) {
    if (!prepared) prepared = loadFirebase(cfg).catch((e) => { prepared = null; throw e; });
    return prepared;
  }
  async function loadFirebase(cfg) {
    const v = "10.14.1";
    await loadScript(`https://www.gstatic.com/firebasejs/${v}/firebase-app-compat.js`);
    await loadScript(`https://www.gstatic.com/firebasejs/${v}/firebase-auth-compat.js`);
    await loadScript(`https://www.gstatic.com/firebasejs/${v}/firebase-firestore-compat.js`);
    firebase.initializeApp(cfg);
    const db = firebase.firestore();
    try { await db.enablePersistence({ synchronizeTabs: true }); } catch (e) { console.warn("persistence", e); }
    fsCol = db.collection("routes");
    // počkať, kým sa načíta prihlásenie zapamätané v telefóne
    await new Promise((res) => { const off = firebase.auth().onAuthStateChanged(() => { off(); res(); }); });
  }

  async function initCloud(cfg) {
    mode = "cloud"; status = "connecting"; emit();
    await prepare(cfg);
    if (!firebase.auth().currentUser) await firebase.auth().signInAnonymously();
    subscribe().catch(() => {}); // chybu už spracoval failed()
  }

  // Sleduje trasy na serveri. Skončí, keď server prvýkrát odpovie alebo odmietne.
  let unsubscribe = null;
  function subscribe() {
    if (unsubscribe) unsubscribe();
    sending.clear(); // odmietnuté zmeny sa po zadaní kódu odošlú znova
    return new Promise((res, rej) => {
      unsubscribe = fsCol.onSnapshot({ includeMetadataChanges: true }, (snap) => {
        // prázdna odpoveď bez spojenia neznamená, že trasy niekto zmazal
        if (snap.metadata.fromCache && snap.empty && Object.keys(routes).length) { status = "offline"; emit(); return; }
        const next = {};
        snap.forEach((d) => { next[d.id] = Object.assign({}, d.data(), { id: d.id }); });
        applyPending(next, !snap.metadata.fromCache);
        routes = next;
        saveLocal(); // záloha pre prípad výpadku
        status = snap.metadata.fromCache ? "offline" : "online";
        if (status === "online") { setNeedCode(false); res(); }
        emit();
      }, (e) => { failed(e); rej(e); });
    });
  }

  async function commit(id, route, at) {
    const direct = mode === "cloud" && status === "online";
    if (mode === "cloud") setPending(id, { at, route });
    saveLocal(); emit();
    if (direct) await send(id, { at, route });
  }

  const Store = {
    async init() {
      loadLocal();
      const cfg = window.NG_CONFIG && window.NG_CONFIG.firebase;
      if (cfg) {
        try { await initCloud(cfg); }
        catch (e) { failed(e); }
      } else { emit(); }
    },
    get mode() { return mode; },
    get status() { return status; },
    get needCode() { return mode === "cloud" && !!localStorage.getItem(CODE_KEY); },
    // Overí firemný kód. Vráti "ok", "wrong", "many", "offline", "denied" alebo "error".
    async login(code) {
      const cfg = window.NG_CONFIG;
      try {
        await prepare(cfg.firebase);
        await firebase.auth().signInWithEmailAndPassword(cfg.accountEmail, code);
      } catch (e) {
        console.error(e);
        const c = e && e.code;
        if (["auth/invalid-credential", "auth/invalid-login-credentials", "auth/wrong-password", "auth/user-not-found"].includes(c)) return "wrong";
        if (c === "auth/too-many-requests") return "many";
        return !c || c === "auth/network-request-failed" ? "offline" : "error";
      }
      try { await Promise.race([subscribe(), new Promise((r) => setTimeout(r, 10000))]); }
      catch (e) { return isDenied(e) ? "denied" : "error"; }
      setNeedCode(false); // kód sedí, aj keď sa trasy ešte len načítavajú
      emit();
      return "ok";
    },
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

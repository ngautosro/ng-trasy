// Verzie appky v telefóne (mapy a trasy idú vždy z internetu).
// Pri každom otvorení sa overí, či je na internete novšia verzia. Tá sa vždy stiahne celá
// do vlastnej cache a až potom sa použije, takže sa súbory z dvoch verzií nikdy nezmiešajú.
// Keď sa internet do WAIT_MS neozve, otvorí sa uložená verzia. Otvorená appka sa nemení.
const WAIT_MS = 3000;
const DEPLOY_MS = 15 * 60 * 1000; // tak dlho po zverejnení môže server vracať aj staré súbory
const PREFIX = "ngtrasy-app-";
const META = "ngtrasy-meta";
const SHELL = ["index.html", "styles.css", "config.js", "store.js", "nav.js", "app.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png",
  "icons/logo-maskable-192.png", "icons/logo-maskable-512.png", "icons/logo-apple-180.png", "icons/logo-white.png",
  "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css"];
const abs = (f) => new URL(f, self.registration.scope).href;
const SHELL_URLS = new Set(SHELL.map(abs));

// "current" = verzia, ktorá sa používa; "next" = stiahnutá, čaká na ďalšie otvorenie
async function getMeta(key) {
  const r = await (await caches.open(META)).match(abs("__" + key));
  const name = r && await r.text();
  return name && await caches.has(name) ? name : null;
}
async function setMeta(key, name) {
  const m = await caches.open(META);
  if (name) await m.put(abs("__" + key), new Response(name)); else await m.delete(abs("__" + key));
}

async function sameAs(name, responses) {
  if (!name) return false;
  const c = await caches.open(name);
  const old = await Promise.all(SHELL.map((f) => c.match(abs(f))));
  return responses.every((r, i) => old[i] && r.headers.get("etag") && r.headers.get("etag") === old[i].headers.get("etag"));
}

// Práve prebieha zverejňovanie a server vrátil časť súborov starých a časť nových?
function halfDeployed(responses) {
  const times = responses.map((r) => Date.parse(r.headers.get("last-modified"))).filter((t) => !isNaN(t));
  const newest = Math.max(...times);
  return times.length > 1 && Math.min(...times) !== newest && Date.now() - newest < DEPLOY_MS;
}

// Prehliadač si súbory nesmie pamätať sám, inak by k novej stránke použil starý skript.
function uncached(r) {
  const headers = new Headers(r.headers);
  headers.set("cache-control", "no-store");
  return new Response(r.body, { status: r.status, headers });
}

// Overí najnovšiu verziu a vráti názov cache, v ktorej je celá.
async function download() {
  // no-cache = vždy sa opýtaj servera; čo sa nezmenilo, sa znova nesťahuje
  const responses = await Promise.all(SHELL.map(async (f) => {
    const r = await fetch(abs(f), { cache: "no-cache" });
    if (!r.ok) throw new Error(f + ": " + r.status);
    return r;
  }));
  if (halfDeployed(responses)) throw new Error("Nová verzia sa ešte len zverejňuje.");
  for (const key of ["current", "next"]) {
    const name = await getMeta(key);
    if (await sameAs(name, responses)) return name;
  }
  const name = PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const c = await caches.open(name);
  try { await Promise.all(SHELL.map((f, i) => c.put(abs(f), uncached(responses[i])))); }
  catch (e) { await caches.delete(name); throw e; }
  await setMeta("next", name);
  return name;
}
let running = null;
function refresh() {
  if (!running) running = download().finally(() => { running = null; });
  return running;
}

async function use(name) {
  if (name !== await getMeta("current")) await setMeta("current", name);
  if (name === await getMeta("next")) await setMeta("next", null);
}
async function cleanup() {
  const keep = [META, await getMeta("current"), await getMeta("next")];
  for (const k of await caches.keys()) if (k.startsWith("ngtrasy-") && !keep.includes(k)) await caches.delete(k);
}

async function openApp(request, check) {
  const saved = await getMeta("next") || await getMeta("current");
  const latest = check.catch(() => null);
  const name = saved
    ? await Promise.race([latest, new Promise((r) => setTimeout(r, WAIT_MS, null))]) || saved
    : await latest;
  if (!name) return fetch(request);
  await use(name);
  return (await (await caches.open(name)).match(abs("index.html"))) || fetch(request);
}

async function fromVersion(request) {
  const name = await getMeta("current");
  const hit = name && await (await caches.open(name)).match(request, { ignoreSearch: true });
  return hit || fetch(request);
}

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    if (!await getMeta("current")) await use(await refresh());
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", (e) => e.waitUntil(cleanup()));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = e.request.url.split(/[?#]/)[0];
  if (e.request.mode === "navigate" && (url === abs("./") || url === abs("index.html"))) {
    const check = refresh();
    const page = openApp(e.request, check);
    e.respondWith(page);
    // pomalé sťahovanie sa dokončí na pozadí a použije sa pri ďalšom otvorení
    e.waitUntil(Promise.allSettled([page, check]).then(cleanup));
  } else if (SHELL_URLS.has(url)) e.respondWith(fromVersion(e.request));
});

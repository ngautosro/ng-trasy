// Nastavenia appky NG Trasy.
// Keď je firebase null, trasy sa ukladajú len v tomto telefóne (režim na skúšanie).
// Po vytvorení projektu vo Firebase sem vlož jeho konfiguráciu (firebaseConfig),
// a trasy budú zdieľané medzi všetkými telefónmi.
window.NG_CONFIG = {
  firebase: {
    apiKey: "AIzaSyCUgOYclVzJqJbZ-a2zb6EkJrY80Tq43iM",
    authDomain: "ng-trasy.firebaseapp.com",
    projectId: "ng-trasy",
    storageBucket: "ng-trasy.firebasestorage.app",
    messagingSenderId: "236056373198",
    appId: "1:236056373198:web:afa812c21305ecbbe7ad9f"
  },

  // Spoločný účet vo Firebase, ktorým sa appka prihlási po zadaní firemného kódu.
  // Kód je heslo tohto účtu a nastavuje sa len vo Firebase. NIKDY ho nepíš sem, súbor je verejný.
  accountEmail: "vodici@ng-trasy.firebaseapp.com",

  // Server, ktorý počíta trasu po cestách (bezplatný verejný OSRM server).
  osrmUrl: "https://router.project-osrm.org",
  // Vyhľadávanie adries (OpenStreetMap Nominatim).
  nominatimUrl: "https://nominatim.openstreetmap.org",
  // Okolie Trenčína, aby vyhľadávanie uprednostnilo blízke adresy (západ, sever, východ, juh).
  searchViewbox: "17.55,49.15,18.55,48.65",
  // Mapové podklady.
  tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  tileAttribution: "&copy; OpenStreetMap",
  // Stred mapy, keď ešte nie je poloha (Trenčín).
  defaultCenter: [48.8945, 18.0444],
  // O koľko metrov od zastávky sa berie, že si na mieste (dá sa zmeniť v appke).
  arriveRadius: 50
};

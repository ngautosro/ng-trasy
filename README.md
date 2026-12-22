# NG Trasy – navigácia rozvozových trás

Webová appka pre Android (Chrome → „Pridať na plochu“). Mapy OpenStreetMap, trasa po cestách z OSRM, hľadanie adries cez Nominatim.

## Zdieľanie trás medzi telefónmi (Firebase, zadarmo)
1. Choď na https://console.firebase.google.com a prihlás sa Google účtom → **Pridať projekt** (napr. `ng-trasy`), Google Analytics môžeš vypnúť.
2. V projekte: **Build → Firestore Database → Create database** → lokalita `eur3 (europe-west)` → **production mode**.
3. **Build → Authentication → Get started → Sign-in method → Anonymous → Enable**.
4. Vo Firestore → záložka **Rules** vlož a daj Publish:
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{db}/documents {
       match /routes/{id} { allow read, write: if request.auth != null; }
     }
   }
   ```
5. **Project settings (ozubené koliesko) → Your apps → ikonka `</>` (Web)** → zaregistruj appku → skopíruj objekt `firebaseConfig` a vlož ho do `config.js` namiesto `firebase: null`.

## Hosting
Appka musí bežať cez https (kvôli GPS). Stačí ľubovoľný statický hosting: GitHub Pages, Netlify, Firebase Hosting.

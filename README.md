# NG Trasy – navigácia rozvozových trás

Webová appka pre Android (Chrome → „Pridať na plochu“). Mapy OpenStreetMap, trasa po cestách z OSRM, hľadanie adries cez Nominatim.

## Zdieľanie trás medzi telefónmi (Firebase, zadarmo)
1. Choď na https://console.firebase.google.com a prihlás sa Google účtom → **Pridať projekt** (napr. `ng-trasy`), Google Analytics môžeš vypnúť.
2. V projekte: **Build → Firestore Database → Create database** → lokalita `eur3 (europe-west)` → **production mode**.
3. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable** a potom **Users → Add user**: e-mail `vodici@ng-trasy.firebaseapp.com` (musí sedieť s `accountEmail` v `config.js`), heslo = firemný kód. Kód nikdy nepíš do tohto repozitára, je verejný.
4. Vo Firestore → záložka **Rules** vlož a daj Publish:
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{db}/documents {
       match /routes/{id} { allow read, write: if request.auth.token.email == 'vodici@ng-trasy.firebaseapp.com'; }
     }
   }
   ```
5. **Project settings (ozubené koliesko) → Your apps → ikonka `</>` (Web)** → zaregistruj appku → skopíruj objekt `firebaseConfig` a vlož ho do `config.js` namiesto `firebase: null`.

### Firemný kód
Vodič ho zadá raz a telefón si ho pamätá. Zmena kódu: **Authentication → Users** → účet `vodici@…` zmazať a pridať znova s rovnakým e-mailom a novým heslom. Telefóny si do hodiny vypýtajú nový kód.

Kým sú v databáze staré pravidlá (`request.auth != null`), appka si kód nepýta a funguje cez prihlásenie **Anonymous**.

## Hosting
Appka musí bežať cez https (kvôli GPS). Stačí ľubovoľný statický hosting: GitHub Pages, Netlify, Firebase Hosting.

Appka beží na https://trasy.ngauto.sk/ cez GitHub Pages. Doména: DNS záznam `CNAME trasy -> ngautosro.github.io` a súbor `CNAME` v tomto repozitári (nemazať, inak adresa prestane fungovať). Stará adresa https://ngautosro.github.io/ng-trasy/ presmeruje na novú.

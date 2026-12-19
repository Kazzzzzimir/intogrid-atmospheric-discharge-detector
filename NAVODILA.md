# Strela – navodila

Aplikacija izmeri oddaljenost udara strele iz časa med **bliskom** (kamera) in **gromom** (mikrofon):
razdalja = Δt × hitrost zvoka (331,3 + 0,606·T m/s, pri 15 °C 340 m/s, približno 3 s na km).

## Zagon na iPhonu brez računalnika (EAS Update)

Aplikacija je objavljena na Expo strežniku (projekt `@kazzzzzimir/strela`, kanal `production`),
zato ne potrebuje računalnika ali Wi-Fi.

- V **Expo Go** jo odpreš s povezavo (ostane enaka tudi ob novih različicah):
  `exp://u.expo.dev/d67e7917-cdf1-47ec-a658-5e476c7fdfba?channel-name=production&runtime-version=exposdk%3A58.0.0`
  ali s QR kodo na nadzorni plošči Expo (Projects → strela → Updates → zadnja posodobitev → Preview).
- Prvi zagon potrebuje internet (tudi mobilne podatke). Nato je aplikacija shranjena v Expo Go
  (»Recently opened«) in **deluje brez interneta**: vse meritve in izračuni tečejo v telefonu.
- Novo različico objaviš z:

  ```powershell
  cd C:\dev\strela
  $env:EAS_NO_VCS='1'; npx eas-cli@latest update --branch production --environment production --message "opis" --platform all
  ```

## Zagon za razvoj (isti Wi-Fi)

```powershell
cd C:\dev\strela
npx expo start
```

QR kodo skeniraj s kamero iPhona (odpre se v Expo Go). Če se ne poveže: `npx expo start --tunnel`.

## Uporaba

1. Telefon postavi tako, da **miruje** (npr. naslonjen na okno), z zadnjo kamero proti nebu, kjer se bliska.
2. Meritev se začne sama ob odprtju aplikacije (dovoli dostop do kamere in mikrofona); čez zaslon se pokaže
   **varnostno opozorilo** za ravnanje med nevihto (zapreš ga z »Razumem«, znova ga odpreš s povezavo
   »⚠ Varnost med nevihto« na dnu). **Ustavi**/**Začni** meritev ustavi ali znova zažene. Zaslon ostane prižgan.
   - Zgoraj levo v grafu je slika kamere, ob njej stanje senzorjev (● = deluje).
3. Ob blisku zaslon za trenutek posvetli, napis pa kaže »Blisk zaznan – čakam na grom …« in sproti
   narašča razdalja (Δt). Ko se zasliši grom, se izpiše izmerjena razdalja in shrani v **Dnevnik**.
4. Ročna gumba: **⚡ Blisk** in **🔊 Grom** delujeta kot štoparica, npr. če kamera ne vidi bliska
   (podnevi, za oblaki) ali je preveč vetra za samodejno zaznavo groma.

Na grafu (zadnjih 15 s): rumeno je svetloba (prag črtkano), vijolično odklon magnetnega polja,
modro glasnost v pasu 20–250 Hz, rdeča črtkana črta je prag groma (bleda = tekoči prag, polna = prag,
zamrznjen ob blisku), navpične črte so zaznani blisk (rumeno) in grom (zeleno).

Na dnu okna z razdaljo so trenutna temperatura, vlaga, zračni tlak (na morski gladini) in rosišče (Open-Meteo,
ob vsaki osvežitvi temperature).

Zgoraj desno: **☀/☾** preklopi dnevno/nočno temo, **SL/EN** jezik (oboje se zapomni).

**Nastavitve**: temperatura zraka **AVTO/ROČNO** (AVTO: trenutna temperatura z Open-Meteo za približno
lokacijo, osveži se vsakih 30 min; brez interneta ostane zadnja vrednost), prag bliska (manj = občutljiveje),
del slike, ki mora posvetliti (⅛, ¼, ½ – večje = manj lažnih zaznav od posameznih luči), prag groma
(dB nad šumom pred bliskom), samodejni grom, magnetometer (eksperimentalno).

### Strela, ognjemet, samodejno

Pod gumbi izbereš, kaj se zaznava:
- **⚡ Strela** – kot doslej: blisk v vsaj delu slike (nastavitev), grom v pasu 20–250 Hz, čakanje do 90 s.
- **🎆 Ognjemet** – razcvet je v sliki majhen (dovolj so ~3 polja), sme svetiti do 4 s in zrasti v ~0,25 s;
  pok je kratek (30 ms) v pasu 300–4000 Hz, čaka se do 12 s (~4 km). Na grafu je ta pas oranžen.
- **Samodejno** – zaznava oboje in vsak dogodek razvrsti: Δt nad 7 s je vedno strela; sicer šteje
  trajanje bliska (ognjemet ≥ 0,7 s), velikost v sliki (ognjemet ≤ 20 %, osvetljen oblak ≥ 40 %) in pas,
  v katerem je bil zaznan zvok. Razvrstitev je ocena; ob velikem ognjemetu, ko poka več izstrelkov hkrati,
  so dogodki pogosto označeni ⚠ (dvoumno).

V dnevniku je ob vsakem dogodku ⚡ ali 🎆.

### Smer in zemljevid

Kamera ve, **kje v sliki** je posvetlilo (težišče polj, ki so se najbolj posvetlila), kompas in merilnik
pospeška pa, **kam gleda telefon** (azimut in nagib; vrstica »Kompas: …« ob kameri). Iz obojega in razdalje
aplikacija izračuna smer bliska (npr. »223° JZ ±19°«) in ga nariše na **zemljevidu**:
- **izsek** = smer ± negotovost × razdalja ± napaka. Negotovost je vsota napake kompasa (iOS jo sporoči, sicer
  10°), velikosti polja mreže in raztrosa posvetlitve. Če je posvetlil večji del slike (oblak), je izsek širok.
- **obroč** = smer ni znana (ročni blisk ⚡, telefon ni bil obrnjen proti blisku, kompas ni deloval).
- Rumeno strela, roza ognjemet; zadnji dogodek je poudarjen. **+/−** povečava.

Karta **Zemljevid – današnji dogodki** je pod grafom (tap, da se odpre); vsak dogodek ima svoj zemljevid
tudi v oknu dogodka. Podlaga je OpenStreetMap (potrebuje internet, ogledane ploščice telefon predpomni);
brez interneta ali z izklopljeno nastavitvijo **Zemljevid iz interneta** ostane kompasna roža s krogi razdalje.
Položaj telefona se shrani le v telefonu ob dogodku.

Za dobro smer: telefon **pokonci** (ne leže), kamera proti nevihti/ognjemetu, stran od železa (ograja,
avto, zvočnik), med meritvijo naj miruje. Če kompas kaže »⚠ moten«, je smer manj zanesljiva.
Kompas po potrebi umeri z gibom v obliki osmice.

### Širokokotna kamera in zatemnitev

- **Širokokotna kamera** (privzeto vklopljena): aplikacija poišče ultra širokokotni objektiv (na iPhonu
  »Back Ultra Wide Camera«) – vidno polje pokonci ~90° namesto ~50°. Kateri objektiv teče, piše ob kameri.
  Če ga telefon ne ponudi spletnemu pogledu, ostane glavna kamera.
- **Zatemnitev kamere**: kjer telefon dovoli (Android Chrome), se osvetlitev zmanjša za do 2 EV. iPhone tega
  ne dovoli – tam piše »programska zatemnitev«: vsako polje ima svojo osnovno svetlost (odšteje se), polja,
  ki so prenasičena (svetla luč, > 235 od 255), pa se izločijo, ker se ne morejo več posvetliti (število piše
  ob kameri).
- **Sprednja kamera hkrati z zadnjo ni mogoča** – v Expo Go/spletnem pogledu teče le ena kamera naenkrat,
  izmenjevanje pa bi zgrešilo bliske.

### Dnevnik in arhiv

Vsak dan se začne nov **Dnevnik** (samo današnji dogodki; ✕ odstrani dogodek iz dnevnika). **Arhiv** trajno
hrani vse dogodke, razvrščene po dnevih. Tap na dogodek odpre okno z razdaljo, zamikom, hitrostjo zvoka in
**oscilogramom** (svetloba, magnetno polje, zvok od 2 s pred bliskom do 3 s po gromu, s pragovi) ter
povečavo začetka groma. Oscilogrami so shranjeni v datotekah v telefonu.

### Magnetometer (eksperimentalno)

Beleži odklon magnetnega polja (vektor, vse tri osi) od drsečega povprečja. Ob vsakem blisku se zapiše
največji odklon od 0,2 s pred do 0,3 s po blisku in šum pred bliskom; če je odklon > 4× šum, je dogodek označen z ⚡B.
Telefonski magnetometer (~100 Hz) zazna strelo realno le na razdalji do nekaj sto metrov – meritev je poskusna.

### Okoliška svetila (avtomobili, ulične luči, okna)

Aplikacija sama zavrže svetlobo, ki ni podobna blisku:
- **počasen dvig** – žarometi in luči z zatemnitvijo naraščajo več sličic, blisk v eni;
- **ne ugasne** – blisk ugasne v manj kot 1,5 s, prižgana luč ostane prižgana.

Zaznan blisk je zato najprej »na preizkusu« (»Blisk? Preverjam, ali ugasne …«); čas za razdaljo se kljub
temu šteje od trenutka bliska. Zavrnjeni bliski so na grafu sivi črtkani, ob kameri je število zavrnjenih.

**Maska** (gumb ▦ Maska ob kameri): predogled se poveča in razdeli na 8×6 polj. Tapni polja, ki naj se ne
upoštevajo (cesta, okna, svetilke) – rdeča so izključena. **Predlagaj** samodejno označi polja, ki se pogosto
spreminjajo (utripanje), in polja, kjer je bila že zavrnjena lokalna luč (npr. po prvem mimovozečem avtu).
Maska ostane shranjena.

Najbolj pomaga, če kamero usmeriš nad obzorje, da ceste in oken sploh ni v kadru.

## Kako deluje

- **Blisk**: kamera teče v vgrajenem WebView (Expo Go nima dostopa do sličic kamere). Slika se zmanjša
  na mrežo 8×6 polj; blisk je nenaden porast svetlosti v vsaj četrtini polj. Ponovni udari istega bliska
  v 1 s se štejejo kot en blisk.
- **Grom**: mikrofon (surovi vzorci, `useAudioStream`) → pasovni filter 20–250 Hz → glasnost na 10 ms.
  Šum se izmeri 4 s pred bliskom. Grom je začetek dviga vsaj 10 dB nad šumom, ki traja vsaj 120 ms
  (kratki poki se prezrejo). Če grom ne pride v 90 s (~30 km), se zapiše »grom ni bil zaznan«.
- Več bliskov zapored: grom se pripiše najstarejšemu čakajočemu blisku, rezultat je označen ⚠ (dvoumno).

## Omejitve

- Razdalja velja do **najbližjega dela kanala** strele, ne nujno do mesta udara v tla. Natančnost ~±100–300 m.
- Grom se sliši do ~15–25 km; dlje meritev ni mogoča.
- Podnevi kamera bliska pogosto ne zazna (samodejna osvetlitev) – uporabi ⚡.
- Veter, dež na mikrofonu in promet lahko sprožijo lažen grom – zvišaj prag ali izklopi samodejni grom.
- Ko je aplikacija v ozadju ali je zaslon zaklenjen, ne meri.
- Smer: kompas v telefonu se zmoti za 5–15° (ob železu več); na 5 km je to 0,5–1,3 km bočno. Vidni kot
  objektiva je privzet (ultra 13 mm, glavni 26 mm ekvivalent), ne izmerjen za vsak telefon.
- Če kamera vidi le osvetljen oblak, ne kanala, je smer groba (smer oblaka, ne udara).

## Za razvijalce

- Zaznava: `src/detector.ts`, kamera (HTML za WebView): `src/cameraHtml.ts`, simulacija: `src/sim.ts`, zaslon: `App.tsx`,
  shranjevanje dogodkov: `src/events.ts`, prevodi: `src/i18n.ts`, temperatura: `src/temperature.ts`,
  usmeritev (kompas, nagib, vidni kot): `src/orientation.ts`, zemljevid: `src/map.tsx`
- Simulacija smeri in ognjemeta: `__strela.setPos(46.17, 14.31)`, `__strela.aim(200, 10)` (kamera proti 200°,
  nagib 10°), `__strela.sim.strikeRight(3)` (blisk v desni polovici slike), `__strela.sim.fireworks(1.5, 5)`
- Simulacija z magnetnim odklonom: `__strela.sim.strike(2, 1.5)` (grom čez 2 s, odklon 1,5 µT)
- Preizkus zaznave: `node scripts/test-detector.ts`
- Ikone: `node scripts/make-icons.mjs`
- Preverjanje tipov in lint: `npx tsc --noEmit`, `npx expo lint`
- Spletni predogled: `npx expo start --web`. Brez kamere in mikrofona v konzoli:
  `__strela.sim.start()`, `__strela.sim.strike(3)` (blisk zdaj, grom čez 3 s → 1,02 km),
  `__strela.sim.headlights()`, `__strela.sim.lamp()`, `__strela.sim.flicker()` (svetila, ki morajo biti zavrnjena),
  `__strela.sim.stop()`
- Prejšnja spletna različica (PWA) je v mapi `pwa/` (`node pwa/serve.js 8090`).

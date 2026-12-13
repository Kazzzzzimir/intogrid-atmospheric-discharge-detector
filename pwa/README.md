# ⚡ Strela

PWA, ki iz časa med bliskom (kamera) in gromom (mikrofon) izračuna oddaljenost udara strele.

**Odpri:** https://kazzzzzimir.github.io/intogrid-atmospheric-discharge-detector/

- Blisk: nenaden skok svetlosti v mreži 8×6 polj kamere.
- Grom: začetek trajnega dviga glasnosti (20–250 Hz) nad šumom pred bliskom.
- Razdalja = Δt · (331,3 + 0,606·T) m/s.
- Ročna gumba ⚡ / 🔊 delujeta kot štoparica.

Lokalni razvoj: `node serve.js 8090` → http://localhost:8090

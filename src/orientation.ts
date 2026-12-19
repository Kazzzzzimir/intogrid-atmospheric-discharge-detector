/*
 * Usmeritev telefona iz merilnika pospeška (gravitacija) in magnetometra (kompas) ter smer bliska.
 * Brez odvisnosti od React Native (preizkus v Node).
 *
 * Koordinate naprave (pokončno): x desno, y gor, z iz zaslona proti uporabniku.
 * Zadnja kamera gleda v −z; desno v sliki = +x, gor v sliki = +y.
 * Vzhod E = B × gor, sever N = gor × E (B = magnetno polje); smer žarka r: atan2(r·E, r·N).
 *
 * Predznak merilnika pospeška se med platformami razlikuje (iOS poroča smer težnosti, Android
 * reakcijo), zato se določi sam: telefon se drži pokonci (zaslon proti uporabniku), torej mora
 * »gor« v povprečju kazati v +y.
 */
export type Vec = [number, number, number];
export type Pose = { t: number; up: Vec; east: Vec; north: Vec; ok: boolean };
export type Aim = { bearing: number; elev: number };
export type Lens = 'ultra' | 'main';

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec): Vec => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const DEG = 180 / Math.PI;

/** zgodovina usmeritev: toliko ms (blisk čaka na grom do 90 s) */
const HIST_MS = 100000;

export class OrientationTracker {
  /** up = sign · pospešek */
  sign: 1 | -1;
  /** predznak je potrjen iz meritev */
  signSure = false;
  private acc: Vec | null = null;
  private mag: Vec | null = null;
  private yMean = 0;
  private accDev = 0;
  private hist: Pose[] = [];

  constructor(defaultSign: 1 | -1) {
    this.sign = defaultSign;
  }

  /** merilnik pospeška (v g ali m/s², vseeno) */
  accel(x: number, y: number, z: number) {
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return;
    const l = Math.hypot(x, y, z);
    if (!(l > 0)) return;
    const a = this.acc;
    this.acc = a ? [a[0] + 0.3 * (x - a[0]), a[1] + 0.3 * (y - a[1]), a[2] + 0.3 * (z - a[2])] : [x, y, z];
    this.yMean += 0.02 * (y / l - this.yMean);
    if (this.yMean > 0.4) { this.sign = 1; this.signSure = true; }
    else if (this.yMean < -0.4) { this.sign = -1; this.signSure = true; }
    // gibanje: |a| odstopa od povprečja
    const al = Math.hypot(...this.acc);
    this.accDev += 0.2 * (Math.abs(l - al) / al - this.accDev);
  }

  /** kalibriran magnetometer, µT */
  magnet(x: number, y: number, z: number) {
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return;
    const m = this.mag;
    this.mag = m ? [m[0] + 0.3 * (x - m[0]), m[1] + 0.3 * (y - m[1]), m[2] + 0.3 * (z - m[2])] : [x, y, z];
  }

  /** trenutna usmeritev (in zapis v zgodovino) */
  sample(t: number): Pose | null {
    if (!this.acc || !this.mag) return null;
    const p = poseFrom(t, this.acc, this.sign, this.mag);
    if (!p) return null;
    const bl = Math.hypot(...this.mag);
    // Zemljino polje je 25–65 µT; drugače je blizu železo/magnet; telefon se ne sme tresti
    p.ok = bl > 20 && bl < 75 && this.accDev < 0.08;
    this.hist.push(p);
    while (this.hist.length && this.hist[0].t < t - HIST_MS) this.hist.shift();
    return p;
  }

  /** usmeritev ob času t (najbližji zapis znotraj 1 s) */
  at(t: number): Pose | null {
    let best: Pose | null = null;
    for (const p of this.hist) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    return best && Math.abs(best.t - t) <= 1000 ? best : null;
  }

  reset() {
    this.hist = [];
    this.acc = null;
    this.mag = null;
  }

  /** za simulacijo (splet): telefon obrnjen proti azimutu, nagnjen za elev ° */
  fake(t: number, azimuth: number, elev = 10) {
    const p = poseLooking(t, azimuth, elev);
    this.hist.push(p);
    while (this.hist.length && this.hist[0].t < t - HIST_MS) this.hist.shift();
    return p;
  }
}

export function poseFrom(t: number, acc: Vec, sign: 1 | -1, mag: Vec): Pose | null {
  const up = norm([acc[0] * sign, acc[1] * sign, acc[2] * sign]);
  const e = cross(mag, up);
  if (Math.hypot(...e) < 1e-6) return null;
  const east = norm(e);
  const north = norm(cross(up, east));
  return { t, up, east, north, ok: true };
}

/**
 * usmeritev pokončnega telefona, katerega zadnja kamera gleda proti azimutu (° od severa) z nagibom elev
 * (za preizkuse in simulacijo); vektorji sveta izraženi v koordinatah naprave
 */
export function poseLooking(t: number, azimuth: number, elev: number): Pose {
  // v napravi: kamera = −z, gor naprave = +y. Svet: kamera k = (sin az cos el, cos az cos el, sin el) v (E, N, U)
  const az = azimuth / DEG, el = elev / DEG;
  const k: Vec = [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
  // gor naprave v svetu: pravokotno na k, v navpični ravnini
  const yW: Vec = [-Math.sin(az) * Math.sin(el), -Math.cos(az) * Math.sin(el), Math.cos(el)];
  const xW = cross(yW, k.map(v => -v) as Vec); // x = y × z, z = −k
  // vrstice matrike svet→naprava: komponente E, N, U v napravi
  const zW: Vec = [-k[0], -k[1], -k[2]];
  const east: Vec = [xW[0], yW[0], zW[0]];
  const north: Vec = [xW[1], yW[1], zW[1]];
  const up: Vec = [xW[2], yW[2], zW[2]];
  return { t, up, east, north, ok: true };
}

/** vidni kot (°) vodoravno in navpično za sliko z razmerjem h/w; 35-mm ekvivalent: ultra 13 mm, glavna 26 mm */
export function fovFor(lens: Lens, aspect: number): { h: number; v: number } {
  const f = lens === 'ultra' ? 13 : 26;
  // senzor 4:3 → 34,6 × 26 mm (ekvivalent); slika je izrez iz njega
  const long = 34.6, short = 26;
  const portrait = aspect >= 1;
  const r = portrait ? aspect : 1 / aspect; // dolga/kratka stranica slike
  let wShort = short, wLong = short * r;
  if (wLong > long) { wLong = long; wShort = long / r; }
  const w = portrait ? wShort : wLong, h = portrait ? wLong : wShort;
  return { h: 2 * Math.atan(w / 2 / f) * DEG, v: 2 * Math.atan(h / 2 / f) * DEG };
}

/** žarek skozi točko slike (u desno, v gor, −1…1) v koordinatah naprave */
export function cameraRay(u: number, v: number, fov: { h: number; v: number }): Vec {
  return norm([u * Math.tan(fov.h / 2 / DEG), v * Math.tan(fov.v / 2 / DEG), -1]);
}

/** azimut (° od geografskega severa) in višina (°) žarka; decl = magnetna deklinacija (° vzhodno) */
export function aimOf(p: Pose, ray: Vec, decl = 0): Aim | null {
  const e = dot(ray, p.east), n = dot(ray, p.north), u = dot(ray, p.up);
  // skoraj navpično navzgor/navzdol: azimut ni določen
  if (Math.hypot(e, n) < 0.2) return null;
  const b = (Math.atan2(e, n) * DEG + decl + 720) % 360;
  return { bearing: b, elev: Math.asin(Math.max(-1, Math.min(1, u))) * DEG };
}

const DIRS = { sl: ['S', 'SV', 'V', 'JV', 'J', 'JZ', 'Z', 'SZ'], en: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] };
/** 245 → »JZ« */
export const compassName = (b: number, lang: 'sl' | 'en') => DIRS[lang][Math.round((((b % 360) + 360) % 360) / 45) % 8];

/** točka na razdalji d (m) v smeri b (°) od lat/lon (dovolj natančno do ~50 km) */
export function offsetLatLon(lat: number, lon: number, b: number, d: number): [number, number] {
  const R = 6371000;
  const dn = (d * Math.cos(b / DEG)) / R, de = (d * Math.sin(b / DEG)) / (R * Math.cos(lat / DEG));
  return [lat + dn * DEG, lon + de * DEG];
}

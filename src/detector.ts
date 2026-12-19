/*
 * Zaznava bliska (svetlost kamere) in groma (glasnost mikrofona) ter izračun razdalje.
 * Brez odvisnosti od React Native, da se da preizkusiti v Node (scripts/test-detector.ts).
 * Vsi časi so v ms epohe (Date.now / performance.timeOrigin + t).
 *
 * Ločevanje bliska od okoliških svetil:
 *  - delež slike: posvetliti se mora vsaj cfg.areaFrac aktivnih polj (povprečje zgornjega deleža porastov),
 *  - hiter dvig: večina porasta mora nastati v zadnjih 2 sličicah (žarometi naraščajo počasi),
 *  - ugasnitev: blisk je najprej »na preizkusu«; potrdi se, ko svetloba v DECAY_MS pade nazaj,
 *    sicer se zavrže (prižgana luč ostane prižgana). Čas za razdaljo se šteje od dviga.
 *  - maska: polja v cfg.mask se ne upoštevajo (cesta, okna, ulične luči).
 */

export const GRID_CELLS = 48; // 8 × 6
const GRID_COLS = 8;
const GRID_ROWS = 6;

/** strela, ognjemet ali samodejno (oboje, nato razvrsti) */
export type Mode = 'lightning' | 'fireworks' | 'auto';
export type Kind = 'lightning' | 'fireworks';
/** pas, v katerem je bil zaznan zvok: nizek 20–250 Hz (grom) ali širok 300–4000 Hz (pok) */
export type Band = 'low' | 'hi';

type ModeParams = {
  /** največji delež polj (ognjemet je v sliki majhen) */
  areaMax: number;
  decayMs: number;
  slowMs: number;
  /** dvig se meri čez toliko sličic */
  riseFrames: number;
  maxWaitMs: number;
  low: boolean;
  hi: boolean;
};
const MODE_PARAMS: Record<Mode, ModeParams> = {
  lightning: { areaMax: 1, decayMs: 1500, slowMs: 300, riseFrames: 2, maxWaitMs: 90000, low: true, hi: false },
  // razcvet ognjemeta: zraste v ~0,1–0,3 s, sveti 1–3 s; pok največ ~12 s (≈4 km)
  fireworks: { areaMax: 1 / 16, decayMs: 4000, slowMs: 500, riseFrames: 8, maxWaitMs: 12000, low: false, hi: true },
  auto: { areaMax: 1 / 16, decayMs: 4000, slowMs: 500, riseFrames: 8, maxWaitMs: 90000, low: true, hi: true },
};
export const modeParams = (m: Mode | undefined) => MODE_PARAMS[m ?? 'lightning'] ?? MODE_PARAMS.lightning;
/** polja s tako svetlo osnovo so prenasičena (luč) in se ne morejo več posvetliti – izločena */
export const SATURATED = 235;

/** smer bliska v sliki: u desno, v gor (−1…1 od središča), su/sv raztros, lit delež posvetljenih polj */
export type FlashDir = { u: number; v: number; su: number; sv: number; lit: number };

/** težišče posvetlitve: polja z vsaj polovico največjega porasta, utežena s porastom */
export function flashDirection(inc: ArrayLike<number>, active: number[]): FlashDir | null {
  let max = 0;
  for (const i of active) if (inc[i] > max) max = inc[i];
  if (!(max > 0) || !active.length) return null;
  let w = 0, su = 0, sv = 0, suu = 0, svv = 0, n = 0;
  for (const i of active) {
    const x = inc[i];
    if (x < 0.5 * max) continue;
    const u = (((i % GRID_COLS) + 0.5) / GRID_COLS) * 2 - 1;
    const v = 1 - ((Math.floor(i / GRID_COLS) + 0.5) / GRID_ROWS) * 2;
    w += x; su += x * u; sv += x * v; suu += x * u * u; svv += x * v * v; n++;
  }
  const mu = su / w, mv = sv / w;
  const r3 = (z: number) => Math.round(z * 1000) / 1000;
  return {
    u: r3(mu), v: r3(mv),
    su: r3(Math.sqrt(Math.max(0, suu / w - mu * mu))), sv: r3(Math.sqrt(Math.max(0, svv / w - mv * mv))),
    lit: r3(n / active.length),
  };
}

/**
 * samodejna razvrstitev strela / ognjemet:
 * ognjemet je blizu (Δt pod ~7 s), sveti dlje (razcvet 1–3 s) in zajame malo slike;
 * strela je daleč, kratka in pogosto osvetli velik del neba (oblak)
 */
export function classify(f: { dt: number; flashMs?: number; lit?: number; band?: Band }): Kind {
  if (f.dt > 7) return 'lightning';
  let s = 0;
  if (f.flashMs !== undefined) s += f.flashMs >= 700 ? 2 : f.flashMs < 300 ? -1 : 0;
  if (f.lit !== undefined) s += f.lit <= 0.2 ? 1 : f.lit >= 0.4 ? -2 : 0;
  if (f.band === 'hi') s += 1;
  else if (f.band === 'low') s -= 1;
  return s > 0 ? 'fireworks' : 'lightning';
}

export type DetectorConfig = {
  /** prag bliska: porast svetlosti (0–255) v zgornjem deležu polj */
  flashThr: number;
  /** prag groma: dB nad šumom pred bliskom */
  thunderDb: number;
  /** temperatura zraka za hitrost zvoka, °C */
  tempC: number;
  /** samodejno zaznavanje groma (sicer le gumb) */
  autoThunder: boolean;
  /** kolikšen del (nemaskiranih) polj se mora posvetliti: 1/8, 1/4, 1/2 */
  areaFrac: number;
  /** indeksi polj, ki se ne upoštevajo */
  mask: number[];
  /** strela / ognjemet / samodejno */
  mode: Mode;
};

export const AREA_STEPS = [0.125, 0.25, 0.5];

export const DEFAULT_CONFIG: DetectorConfig = {
  flashThr: 10, thunderDb: 10, tempC: 15, autoThunder: true, areaFrac: 0.25, mask: [], mode: 'lightning',
};

/** dolžina zgodovine za graf, ms */
export const HIST_MS = 15000;
/** dlje kot toliko groma ne čakamo (~30 km), ms (način strela) */
export const MAX_WAIT_MS = 90000;
/** ponovni udari istega bliska znotraj tega časa so en blisk, ms */
export const FLASH_GROUP_MS = 1000;
/** najkrajši Δt (≈50 m), izloči zamik med senzorjema, ms */
export const MIN_DELAY_MS = 150;
/** blisk mora v tem času ugasniti, ms (način strela) */
export const DECAY_MS = 1500;
/** ugasnil = porast pade pod ta delež vrha */
const DECAY_FRAC = 0.35;
/** vsaj ta delež vrha mora nastati v enem skoku (čez riseFrames sličic) */
const RISE_FRAC = 0.6;
/** grom mora trajati vsaj toliko 10-ms blokov */
const ONSET_BLOCKS = 12;
/** pok ognjemeta: dovolj je toliko blokov (30 ms) */
const BANG_BLOCKS = 3;
/** spomin prejšnjih sličic (za dvig čez več sličic) */
const PREV_FRAMES = 8;
/** sličice pred začetkom zaznave (osnovna linija) */
const WARMUP_FRAMES = 20;
/** spomin aktivnosti polj ~7 s pri 30 fps */
const ACTIVITY_ALPHA = 0.005;

export const soundSpeed = (tempC: number) => 331.3 + 0.606 * tempC;

export type Measurement = {
  /** čas bliska, ms epohe */
  at: number;
  dt: number;
  dist: number;
  v: number;
  manual: boolean;
  ambiguous: boolean;
  none?: false;
  /** strela ali ognjemet */
  kind: Kind;
  /** kje v sliki je posvetlilo (samo samodejni blisk) */
  dir?: FlashDir;
  /** trajanje bliska do ugasnitve, ms (samo samodejni blisk) */
  flashMs?: number;
  /** pas zvoka, v katerem je bil zaznan grom/pok (samo samodejno) */
  band?: Band;
};
export type Missed = { at: number; manual: boolean; none: true; kind: Kind; dir?: FlashDir; flashMs?: number };
export type LogEntry = Measurement | Missed;

export type RejectReason = 'slow' | 'steady';
export type Mark = { t: number; type: 'flash' | 'thunder' | 'rejected' };

/** oscilogram dogodka; časi v s glede na blisk */
export type Trace = {
  /** svetloba: [t, porast nad osnovo] */
  lum: [number, number][];
  /** zvok 20–250 Hz: [t, dB] (zmanjšano, vrhovi ohranjeni) */
  aud: [number, number][];
  /** zvok okoli začetka groma v polni ločljivosti (10 ms) */
  onset: [number, number][];
  thunderT: number | null;
  /** šum pred bliskom, dB */
  floor: number | null;
  flashThr: number;
  thunderDb: number;
  /** magnetometer (eksperimentalno): [t, odklon |B| od drsečega povprečja, µT]; prazno, če ni senzorja */
  mag: [number, number][];
  /** največji |odklon| od −0,2 do +0,3 s okoli bliska, µT */
  magPeak: number | null;
  /** šum magnetometra pred bliskom (RMS od −2 do −0,2 s), µT */
  magNoise: number | null;
  /** zvok 300–4000 Hz (pok ognjemeta): [t, dB]; prazno v načinu strela (starejši zapisi ga nimajo) */
  audHi?: [number, number][];
  /** pas, iz katerega je »onset« (privzeto nizek) */
  onsetBand?: Band;
  /** šum pred bliskom v širokem pasu, dB */
  floorHi?: number | null;
};
/** oscilogram: koliko pred bliskom in po gromu, ms */
export const TRACE_PRE_MS = 2000;
export const TRACE_POST_MS = 3000;
/** okno okoli začetka groma v polni ločljivosti, ms (na vsako stran) */
export const ONSET_WIN_MS = 1500;
const TRACE_MAX_LUM = 400;
const TRACE_MAX_AUD = 800;
const TRACE_MAX_MAG = 600;
/** časovna konstanta drsečega povprečja |B|, ms */
const MAG_BASE_MS = 2000;

type Rec = {
  at: number;
  lum: [number, number][];
  aud: [number, number][];
  audHi: [number, number][];
  mag: [number, number][];
  until: number;
  thunderT: number | null;
  band: Band;
  floor: number;
  floorHi: number;
  flashThr: number;
  thunderDb: number;
};

/** zmanjša število točk na največ max, v vsakem predalu ohrani največjo vrednost */
function decimate(pts: [number, number][], max: number, abs = false): [number, number][] {
  if (pts.length <= max) return pts;
  const out: [number, number][] = [];
  const step = pts.length / max;
  const val = abs ? (p: [number, number]) => Math.abs(p[1]) : (p: [number, number]) => p[1];
  for (let i = 0; i < max; i++) {
    const a = Math.floor(i * step), b = Math.max(a + 1, Math.floor((i + 1) * step));
    let best = pts[a];
    for (let j = a + 1; j < b && j < pts.length; j++) if (val(pts[j]) > val(best)) best = pts[j];
    out.push(best);
  }
  return out;
}

type Pending = {
  t: number;
  manual: boolean;
  floor: number;
  floorHi: number;
  /** potrjen (ugasnil ali ročen) */
  confirmed: boolean;
  dir?: FlashDir;
  flashMs?: number;
  /** rezultat, če je grom prišel pred potrditvijo */
  result?: Measurement;
  /** samodejni blisk na preizkusu */
  probe?: Probe;
  mark: Mark;
  rec: Rec;
};
type Probe = {
  /** polja, ki so se posvetlila */
  cells: number[];
  /** osnovna linija pred bliskom (za ugasnitev in vrh) */
  pre: Float32Array;
  peak: number;
  jump: number;
  /** največji porast vsakega polja (za smer) */
  inc: Float32Array;
};
type Candidate = { t0: number; base: number; n: number; above: number };
type AudPt = { t: number; db: number; hi?: number };

export function percentile(arr: number[], p: number): number {
  if (!arr.length) return NaN;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * a.length))];
}

function pushHist<T extends { t: number }>(arr: T[], item: T) {
  arr.push(item);
  while (arr.length && arr[0].t < item.t - HIST_MS) arr.shift();
}

export class StrikeDetector {
  cfg: DetectorConfig;
  lum: { t: number; s: number }[] = [];
  /** db = 20–250 Hz, hi = 300–4000 Hz (če je podan) */
  aud: AudPt[] = [];
  /** magnetometer: odklon |B| od drsečega povprečja, µT */
  mag: { t: number; b: number }[] = [];
  marks: Mark[] = [];
  pending: Pending[] = [];
  scoreNoise = 2;
  lastFlashAt = -1e15;
  /** števci zavrnjenih bliskov */
  rejects: Record<RejectReason, number> = { slow: 0, steady: 0 };
  lastReject: { t: number; why: RejectReason } | null = null;
  /** povprečna sprememba svetlosti polja med sličicama (za predlog maske) */
  activity: Float32Array = new Float32Array(GRID_CELLS);
  /** kolikokrat je bilo polje del zavrnjene lokalne luči (za predlog maske) */
  rejectHits: Float32Array = new Float32Array(GRID_CELLS);
  /** število prenasičenih (izločenih) polj v zadnji sličici */
  saturated = 0;
  onResult: ((e: LogEntry) => void) | null = null;
  /** oscilogram dogodka (at = čas bliska kot v LogEntry), pride TRACE_POST_MS po gromu */
  onTrace: ((at: number, trace: Trace) => void) | null = null;

  private recs: Rec[] = [];
  private magBase: [number, number, number] | null = null;
  private magLastT = 0;
  private cellEma: Float32Array | null = null;
  private prev: Float32Array[] = [];
  private frames = 0;
  private lastBright = -1e15;
  private cand: Candidate | null = null;
  private candHi: Candidate | null = null;
  private maskRef: number[] | null = null;
  private active: number[] = [];

  constructor(cfg: DetectorConfig = DEFAULT_CONFIG) {
    this.cfg = { ...cfg };
  }

  private get P() {
    return modeParams(this.cfg.mode);
  }

  /** ob ponovnem zagonu senzorjev */
  resetSensors() {
    this.cellEma = null;
    this.prev = [];
    this.frames = 0;
    this.scoreNoise = 2;
    this.cand = null;
    this.candHi = null;
    this.lum = [];
    this.aud = [];
    this.mag = [];
    this.magBase = null;
    this.activity = new Float32Array(GRID_CELLS);
    this.rejectHits = new Float32Array(GRID_CELLS);
    this.rejects = { slow: 0, steady: 0 };
    this.lastReject = null;
    this.saturated = 0;
  }

  get frameCount() {
    return this.frames;
  }

  flashThreshold() {
    return Math.max(this.cfg.flashThr, 5 * this.scoreNoise);
  }

  /** najstarejši blisk, ki še čaka na grom */
  waiting(): Pending | undefined {
    return this.pending.find(p => !p.result);
  }

  /** pas, katerega prag se riše na grafu: ognjemet = širok, sicer nizek */
  get lineBand(): Band {
    return this.cfg.mode === 'fireworks' ? 'hi' : 'low';
  }

  /**
   * prag groma za graf: med čakanjem na grom zamrznjen na šum pred bliskom (waiting = true),
   * sicer tekoči prag (šum zadnjih 4 s + prag), da je viden ves čas
   */
  thunderLine(): { db: number; waiting: boolean } | null {
    const hi = this.lineBand === 'hi';
    const p = this.waiting();
    const pf = p ? (hi ? p.floorHi : p.floor) : NaN;
    if (p && isFinite(pf)) return { db: pf + this.cfg.thunderDb, waiting: true };
    const last = this.aud.length ? this.aud[this.aud.length - 1].t : 0;
    const vals = this.aud.filter(a => a.t > last - 4000).map(a => (hi ? a.hi ?? NaN : a.db)).filter(isFinite);
    const floor = percentile(vals, 0.3);
    return isFinite(floor) ? { db: floor + this.cfg.thunderDb, waiting: false } : null;
  }

  /** predlog maske: polja, ki se pogosto spreminjajo, in polja zavrnjenih lokalnih luči (po vsaj 3 s kamere) */
  suggestMask(): number[] {
    if (this.frames < 90) return [];
    const a = Array.from(this.activity);
    const lim = Math.max(0.5, 3 * percentile(a, 0.5));
    return a.flatMap((v, i) => (v > lim || this.rejectHits[i] > 0 ? [i] : []));
  }

  /** sličica pred riseFrames sličicami */
  private riseRef(): Float32Array {
    return this.prev[Math.max(0, this.prev.length - this.P.riseFrames)];
  }

  // ---------- kamera ----------
  /** cells: povprečna svetlost (0–255) polj mreže 8×6 */
  frame(t: number, cells: ArrayLike<number>) {
    this.frames++;
    const n = cells.length;
    if (!this.cellEma || this.cellEma.length !== n) {
      this.cellEma = Float32Array.from(cells);
      this.prev = [Float32Array.from(cells)];
      this.activity = new Float32Array(n);
      return;
    }
    if (this.cfg.mask !== this.maskRef || this.active.length === 0) {
      const m = new Set(this.cfg.mask);
      this.active = Array.from({ length: n }, (_, i) => i).filter(i => !m.has(i));
      this.maskRef = this.cfg.mask;
    }
    const last = this.prev[this.prev.length - 1];
    for (let i = 0; i < n; i++) this.activity[i] += ACTIVITY_ALPHA * (Math.abs(cells[i] - last[i]) - this.activity[i]);

    this.checkDecay(t, cells);

    let score = 0;
    const top: number[] = [];
    const ema = this.cellEma;
    // »programska zatemnitev«: prenasičena polja (močne luči) se ne morejo posvetliti – izloči jih
    const usable = this.active.filter(i => ema[i] < SATURATED);
    this.saturated = this.active.length - usable.length;
    if (usable.length) {
      const order = usable.sort((a, b) => (cells[b] - ema[b]) - (cells[a] - ema[a]));
      const frac = Math.min(this.cfg.areaFrac, this.P.areaMax);
      const k = Math.max(1, Math.round(this.active.length * frac));
      const kk = Math.min(k, order.length);
      for (let j = 0; j < kk; j++) {
        top.push(order[j]);
        score += cells[order[j]] - ema[order[j]];
      }
      score /= kk;
    }
    pushHist(this.lum, { t, s: score });
    for (const r of this.recs) if (t <= r.until) r.lum.push([t, score]);
    this.tickRecs(t);

    if (this.frames > WARMUP_FRAMES && top.length && score > this.flashThreshold()) {
      if (t - this.lastBright > FLASH_GROUP_MS) {
        const ref = this.riseRef();
        let jump = 0;
        for (const i of top) jump += cells[i] - ref[i];
        jump /= top.length;
        const pre = Float32Array.from(ema);
        const inc = new Float32Array(n);
        for (let i = 0; i < n; i++) inc[i] = cells[i] - pre[i];
        this.addFlash(t, false, { cells: top, pre, peak: score, jump, inc });
      }
      this.lastBright = t;
    } else {
      this.scoreNoise += 0.02 * (Math.abs(score) - this.scoreNoise);
    }

    for (let i = 0; i < n; i++) ema[i] += 0.08 * (cells[i] - ema[i]);
    this.prev.push(Float32Array.from(cells));
    if (this.prev.length > PREV_FRAMES) this.prev.shift();
  }

  /** ročni blisk (gumb) – takoj potrjen */
  flash(t: number, manual: boolean) {
    this.addFlash(t, manual, null);
  }

  private floorOf(t: number, hi: boolean) {
    const before = this.aud.filter(a => a.t > t - 4000 && a.t <= t).map(a => (hi ? a.hi ?? NaN : a.db)).filter(isFinite);
    return percentile(before, 0.3);
  }

  private addFlash(t: number, manual: boolean, probe: Probe | null) {
    const mark: Mark = { t, type: 'flash' };
    const floor = this.floorOf(t, false);
    const floorHi = this.floorOf(t, true);
    const rec: Rec = {
      at: t, until: Infinity, thunderT: null, band: 'low', floor, floorHi,
      flashThr: this.flashThreshold(), thunderDb: this.cfg.thunderDb,
      lum: this.lum.filter(l => l.t >= t - TRACE_PRE_MS).map(l => [l.t, l.s]),
      aud: this.aud.filter(a => a.t >= t - TRACE_PRE_MS).map(a => [a.t, a.db]),
      audHi: this.aud.filter(a => a.t >= t - TRACE_PRE_MS && a.hi !== undefined).map(a => [a.t, a.hi!]),
      mag: this.mag.filter(a => a.t >= t - TRACE_PRE_MS).map(a => [a.t, a.b]),
    };
    this.recs.push(rec);
    this.pending.push({ t, manual, floor, floorHi, confirmed: !probe, mark, probe: probe ?? undefined, rec });
    this.cand = null;
    this.candHi = null;
    this.marks.push(mark);
    this.lastFlashAt = t;
  }

  private checkDecay(t: number, cells: ArrayLike<number>) {
    const P = this.P;
    for (const p of [...this.pending]) {
      const pr = p.probe;
      if (p.confirmed || !pr) continue;
      const ref2 = this.riseRef();
      let cur = 0, jump = 0;
      for (const i of pr.cells) {
        cur += cells[i] - pr.pre[i];
        jump += cells[i] - ref2[i];
      }
      cur /= pr.cells.length;
      jump /= pr.cells.length;
      for (let i = 0; i < pr.inc.length; i++) {
        const d = cells[i] - pr.pre[i];
        if (d > pr.inc[i]) pr.inc[i] = d;
      }
      // največji skok v oknu: blisk čez mejo sličic ali svetlejši ponovni udar
      if (t - p.t <= P.slowMs) pr.jump = Math.max(pr.jump, jump);
      pr.peak = Math.max(pr.peak, cur);
      const fast = pr.jump >= RISE_FRAC * pr.peak;
      if (!fast && t - p.t >= P.slowMs) this.drop(p, 'slow', t, cells, cur);
      else if (cur <= DECAY_FRAC * pr.peak && fast) {
        p.confirmed = true;
        p.flashMs = Math.round(t - p.t);
        p.dir = flashDirection(pr.inc, this.active.filter(i => pr.pre[i] < SATURATED)) ?? undefined;
        if (p.result) this.finish(p, this.withFlash(p, p.result));
      } else if (t - p.t > P.decayMs) this.drop(p, 'steady', t, cells, cur);
    }
  }

  /** doda podatke bliska (smer, trajanje) in razvrsti strela/ognjemet */
  private withFlash(p: Pending, r: Measurement): Measurement {
    const out: Measurement = { ...r, dir: p.dir, flashMs: p.flashMs };
    out.kind = this.kindOf(r.dt, p, r.band);
    return out;
  }

  private kindOf(dt: number, p: Pending, band?: Band): Kind {
    const mode = this.cfg.mode ?? 'lightning';
    if (mode !== 'auto') return mode;
    if (p.manual || !p.probe) return dt <= 3 ? 'fireworks' : 'lightning';
    return classify({ dt, flashMs: p.flashMs, lit: p.dir?.lit, band });
  }

  private drop(p: Pending, why: RejectReason, t: number, cells: ArrayLike<number>, cur: number) {
    const i = this.pending.indexOf(p);
    if (i >= 0) this.pending.splice(i, 1);
    p.mark.type = 'rejected';
    this.recs = this.recs.filter(r => r !== p.rec); // zavrnjen blisk se ne shrani
    this.cand = null;
    this.candHi = null;
    this.reject(why, t);
    // lokalna luč (večina slike se ni spremenila) → njena polja so kandidati za masko
    const pr = p.probe;
    if (pr && cur > 0) {
      const d = this.active.map(j => cells[j] - pr.pre[j]);
      if (percentile(d, 0.5) < 0.3 * cur) {
        for (const j of pr.cells) if (cells[j] - pr.pre[j] > 0.5 * cur) this.rejectHits[j]++;
      }
    }
  }

  private reject(why: RejectReason, t: number) {
    this.rejects[why]++;
    this.lastReject = { t, why };
  }

  private finish(p: Pending, r: Measurement) {
    const i = this.pending.indexOf(p);
    if (i >= 0) this.pending.splice(i, 1);
    this.onResult?.(r);
  }

  // ---------- magnetometer (eksperimentalno) ----------
  /**
   * en vzorec magnetometra (µT); shrani se velikost odklona vektorja B od drsečega povprečja (~2 s)
   * po vseh treh oseh – tako je zaznan tudi odklon pravokotno na Zemljino polje (ta |B| skoraj ne spremeni)
   */
  magnetic(t: number, x: number, y: number, z: number) {
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return;
    const base = this.magBase;
    if (base === null || t - this.magLastT > 1000) {
      this.magBase = [x, y, z];
    } else {
      const k = 1 - Math.exp(-(t - this.magLastT) / MAG_BASE_MS);
      base[0] += k * (x - base[0]);
      base[1] += k * (y - base[1]);
      base[2] += k * (z - base[2]);
    }
    this.magLastT = t;
    const bb = this.magBase!;
    const b = Math.hypot(x - bb[0], y - bb[1], z - bb[2]);
    pushHist(this.mag, { t, b });
    for (const r of this.recs) if (t <= r.until) r.mag.push([t, b]);
  }

  // ---------- mikrofon ----------
  /**
   * en 10-ms blok: t = sredina bloka, db = 20·log10(RMS) v pasu 20–250 Hz (grom),
   * hi = isto v pasu 300–4000 Hz (pok ognjemeta; neobvezno)
   */
  audio(t: number, db: number, hi?: number) {
    const pt: AudPt = hi === undefined || !isFinite(hi) ? { t, db } : { t, db, hi };
    pushHist(this.aud, pt);
    for (const r of this.recs) {
      if (t > r.until) continue;
      r.aud.push([t, db]);
      if (pt.hi !== undefined) r.audHi.push([t, pt.hi]);
    }
    this.expire(t);
    const p = this.waiting();
    if (!this.cfg.autoThunder || !p) {
      this.cand = null;
      this.candHi = null;
      return;
    }
    if (t < p.t + MIN_DELAY_MS) return;
    const P = this.P;
    if (P.low && this.step(t, db, p.floor, false)) return;
    if (P.hi && pt.hi !== undefined) this.step(t, pt.hi, p.floorHi, true);
  }

  /** iskanje začetka groma (nizek pas) ali poka (širok pas); vrne true ob zaznavi */
  private step(t: number, db: number, floor: number, hi: boolean): boolean {
    const thr = this.cfg.thunderDb;
    const blocks = hi ? BANG_BLOCKS : ONSET_BLOCKS;
    let c = hi ? this.candHi : this.cand;
    const set = (v: Candidate | null) => { if (hi) this.candHi = v; else this.cand = v; };
    if (!c) {
      // osnova = višja od: šum pred bliskom, 20. percentil zadnjih 1,5 s
      // (med bobnenjem prejšnjega groma tako zahtevamo nov skok)
      const recent = this.aud.filter(a => a.t > t - 1500 && a.t < t - 50).map(a => (hi ? a.hi ?? NaN : a.db)).filter(isFinite);
      const base = Math.max(isFinite(floor) ? floor : -Infinity, percentile(recent, 0.2));
      if (isFinite(base) && db > base + thr) set({ t0: t, base, n: 0, above: 0 });
      return false;
    }
    c.n++;
    if (db > c.base + thr * 0.75) c.above++;
    if (c.n >= blocks) {
      const ok = c.above / c.n >= (hi ? 0.66 : 0.75);
      const t0 = c.t0;
      set(null);
      if (ok) return this.thunder(t0, false, hi ? 'hi' : 'low');
    }
    return false;
  }

  /** grom za najstarejši čakajoči blisk; vrne false, če ga ni */
  thunder(t: number, manual: boolean, band?: Band): boolean {
    const p = this.waiting();
    if (!p) return false;
    const dt = (t - p.t) / 1000;
    const v = soundSpeed(this.cfg.tempC);
    const ambiguous = this.pending.some(q => q !== p && !q.result && q.t < t);
    this.marks.push({ t, type: 'thunder' });
    this.cand = null;
    this.candHi = null;
    p.rec.thunderT = t;
    p.rec.band = band ?? (this.cfg.mode === 'fireworks' ? 'hi' : 'low');
    p.rec.until = t + TRACE_POST_MS;
    const r: Measurement = {
      at: p.t, dt, dist: dt * v, v, manual: manual || p.manual, ambiguous, kind: 'lightning',
      ...(band ? { band } : {}),
    };
    if (p.confirmed) this.finish(p, this.withFlash(p, r));
    else p.result = r; // izpis po potrditvi bliska
    return true;
  }

  /** bliski brez groma po največjem času čakanja */
  expire(now: number) {
    const maxWait = this.P.maxWaitMs;
    for (const p of [...this.pending]) {
      if (now - p.t <= maxWait) continue;
      if (!p.confirmed) {
        // kamera ustavljena med preizkusom – zavrzi brez zapisa
        this.pending.splice(this.pending.indexOf(p), 1);
        this.recs = this.recs.filter(r => r !== p.rec);
      } else if (!p.result) {
        this.pending.splice(this.pending.indexOf(p), 1);
        this.cand = null;
        this.candHi = null;
        const mode = this.cfg.mode ?? 'lightning';
        this.onResult?.({
          at: p.t, manual: p.manual, none: true, kind: mode === 'fireworks' ? 'fireworks' : 'lightning',
          dir: p.dir, flashMs: p.flashMs,
        });
        p.rec.until = now;
      }
    }
    this.marks = this.marks.filter(m => m.t > now - HIST_MS);
    this.tickRecs(now);
  }

  /** zaključi oscilograme, katerih okno je mimo (kliče se tudi iz osveževanja zaslona) */
  private tickRecs(now: number) {
    for (const r of [...this.recs]) if (now > r.until) this.finishRec(r);
  }

  private finishRec(r: Rec) {
    this.recs = this.recs.filter(x => x !== r);
    const rel = (t: number) => Math.round((t - r.at) / 10) / 100;
    const r1 = (v: number) => Math.round(v * 10) / 10;
    const src = r.band === 'hi' && r.audHi.length ? r.audHi : r.aud;
    const onset = r.thunderT === null ? [] : src
      .filter(([t]) => Math.abs(t - r.thunderT!) <= ONSET_WIN_MS)
      .map(([t, db]): [number, number] => [Math.round(t - r.at) / 1000, r1(db)]);
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    const near = r.mag.filter(([t]) => t >= r.at - 200 && t <= r.at + 300).map(([, b]) => Math.abs(b));
    const pre = r.mag.filter(([t]) => t >= r.at - 2000 && t < r.at - 200).map(([, b]) => b * b);
    const magPeak = near.length ? r3(Math.max(...near)) : null;
    const magNoise = pre.length ? r3(Math.sqrt(pre.reduce((s, v) => s + v, 0) / pre.length)) : null;
    this.onTrace?.(r.at, {
      lum: decimate(r.lum, TRACE_MAX_LUM).map(([t, v]) => [rel(t), r1(v)]),
      aud: decimate(r.aud, TRACE_MAX_AUD).map(([t, v]) => [rel(t), r1(v)]),
      onset,
      thunderT: r.thunderT === null ? null : Math.round(r.thunderT - r.at) / 1000,
      floor: isFinite(r.floor) ? r1(r.floor) : null,
      flashThr: r1(r.flashThr),
      thunderDb: r.thunderDb,
      mag: decimate(r.mag, TRACE_MAX_MAG, true).map(([t, v]) => [rel(t), r3(v)]),
      magPeak,
      magNoise,
      audHi: decimate(r.audHi, TRACE_MAX_AUD).map(([t, v]) => [rel(t), r1(v)]),
      onsetBand: r.band,
      floorHi: isFinite(r.floorHi) ? r1(r.floorHi) : null,
    });
  }
}

// ---------- obdelava zvoka ----------

type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number; x1: number; x2: number; y1: number; y2: number };

function biquad(type: 'lowpass' | 'highpass', f: number, fs: number): Biquad {
  const w0 = (2 * Math.PI * f) / fs, cos = Math.cos(w0), alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  const b = type === 'lowpass' ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2] : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  return { b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}

function step(f: Biquad, x: number): number {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
  return y;
}

/**
 * pasovna filtra 20–250 Hz (grom) in 300–4000 Hz (pok ognjemeta) ter RMS na bloke po 10 ms;
 * časi v sekundah od začetka toka
 */
export class BandRms {
  readonly sampleRate: number;
  private block: number;
  private hp: Biquad;
  private lp: Biquad;
  private hp2: Biquad;
  private lp2: Biquad;
  private n = 0;
  private sum = 0;
  private sumHi = 0;
  private total = 0;

  constructor(sampleRate: number, blockMs = 10) {
    this.sampleRate = sampleRate;
    this.block = Math.max(1, Math.round((sampleRate * blockMs) / 1000));
    this.hp = biquad('highpass', 20, sampleRate);
    this.lp = biquad('lowpass', 250, sampleRate);
    this.hp2 = biquad('highpass', 300, sampleRate);
    this.lp2 = biquad('lowpass', Math.min(4000, sampleRate * 0.45), sampleRate);
  }

  /** skupni čas vseh obdelanih vzorcev, s */
  get seconds() {
    return this.total / this.sampleRate;
  }

  push(data: Float32Array, stride = 1): { sec: number; rms: number; rmsHi: number }[] {
    const out: { sec: number; rms: number; rmsHi: number }[] = [];
    for (let i = 0; i < data.length; i += stride) {
      const y = step(this.lp, step(this.hp, data[i]));
      const h = step(this.lp2, step(this.hp2, data[i]));
      this.sum += y * y;
      this.sumHi += h * h;
      this.total++;
      if (++this.n >= this.block) {
        out.push({
          sec: (this.total - this.n / 2) / this.sampleRate,
          rms: Math.sqrt(this.sum / this.n), rmsHi: Math.sqrt(this.sumHi / this.n),
        });
        this.n = 0;
        this.sum = 0;
        this.sumHi = 0;
      }
    }
    return out;
  }
}

/**
 * Preslikava časa zvočnega toka (s od začetka) v ms epohe.
 * Zamik = minimum (zdaj − čas konca bufferja) v zadnjih ~300 bufferjih → najmanjša zakasnitev dostave.
 */
export class ClockMap {
  private offs: number[] = [];
  reset() {
    this.offs = [];
  }
  update(endSec: number, nowMs: number): number {
    this.offs.push(nowMs - endSec * 1000);
    if (this.offs.length > 300) this.offs.shift();
    return Math.min(...this.offs);
  }
}

export function fmtDist(m: number): string {
  if (!isFinite(m)) return '– km';
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 2 : 1).replace('.', ',')} km`;
}

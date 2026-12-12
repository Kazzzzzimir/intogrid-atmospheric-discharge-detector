/*
 * Zaznava bliska (svetlost kamere) in groma (glasnost mikrofona) ter izračun razdalje.
 * Brez odvisnosti od React Native, da se da preizkusiti v Node (scripts/test-detector.ts).
 * Vsi časi so v ms epohe (Date.now / performance.timeOrigin + t).
 */

export type DetectorConfig = {
  /** prag bliska: porast svetlosti (0–255) v zgornji četrtini celic */
  flashThr: number;
  /** prag groma: dB nad šumom pred bliskom */
  thunderDb: number;
  /** temperatura zraka za hitrost zvoka, °C */
  tempC: number;
  /** samodejno zaznavanje groma (sicer le gumb) */
  autoThunder: boolean;
};

export const DEFAULT_CONFIG: DetectorConfig = { flashThr: 10, thunderDb: 10, tempC: 15, autoThunder: true };

/** dolžina zgodovine za graf, ms */
export const HIST_MS = 15000;
/** dlje kot toliko groma ne čakamo (~30 km), ms */
export const MAX_WAIT_MS = 90000;
/** ponovni udari istega bliska znotraj tega časa so en blisk, ms */
export const FLASH_GROUP_MS = 1000;
/** najkrajši Δt (≈50 m), izloči zamik med senzorjema, ms */
export const MIN_DELAY_MS = 150;
/** grom mora trajati vsaj toliko 10-ms blokov */
const ONSET_BLOCKS = 12;
/** frames before flash detection starts (baseline warm-up) */
const WARMUP_FRAMES = 20;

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
};
export type Missed = { at: number; manual: boolean; none: true };
export type LogEntry = Measurement | Missed;

type Pending = { t: number; manual: boolean; floor: number };
type Candidate = { t0: number; base: number; n: number; above: number };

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
  aud: { t: number; db: number }[] = [];
  marks: { t: number; type: 'flash' | 'thunder' }[] = [];
  pending: Pending[] = [];
  scoreNoise = 2;
  lastFlashAt = -1e15;
  onResult: ((e: LogEntry) => void) | null = null;
  private cellEma: Float32Array | null = null;
  private frames = 0;
  private lastBright = -1e15;
  private cand: Candidate | null = null;

  constructor(cfg: DetectorConfig = DEFAULT_CONFIG) {
    this.cfg = { ...cfg };
  }

  /** ob ponovnem zagonu senzorjev */
  resetSensors() {
    this.cellEma = null;
    this.frames = 0;
    this.scoreNoise = 2;
    this.cand = null;
    this.lum = [];
    this.aud = [];
  }

  flashThreshold() {
    return Math.max(this.cfg.flashThr, 5 * this.scoreNoise);
  }

  /** prag groma za najstarejši čakajoči blisk (za graf) */
  thunderLine(): number | null {
    const p = this.pending[0];
    return p && isFinite(p.floor) ? p.floor + this.cfg.thunderDb : null;
  }

  // ---------- kamera ----------
  /** cells: povprečna svetlost (0–255) celic mreže, npr. 8×6 */
  frame(t: number, cells: ArrayLike<number>) {
    this.frames++;
    const n = cells.length;
    if (!this.cellEma || this.cellEma.length !== n) {
      this.cellEma = Float32Array.from(cells);
      return;
    }
    // ocena = povprečje zgornje četrtine porastov → zazna tudi blisk v delu slike
    const deltas: number[] = new Array(n);
    for (let i = 0; i < n; i++) deltas[i] = cells[i] - this.cellEma[i];
    deltas.sort((a, b) => b - a);
    const k = Math.max(1, Math.round(n / 4));
    let score = 0;
    for (let i = 0; i < k; i++) score += deltas[i];
    score /= k;
    for (let i = 0; i < n; i++) this.cellEma[i] += 0.08 * (cells[i] - this.cellEma[i]);

    pushHist(this.lum, { t, s: score });
    if (this.frames > WARMUP_FRAMES && score > this.flashThreshold()) {
      if (t - this.lastBright > FLASH_GROUP_MS) this.flash(t, false);
      this.lastBright = t;
    } else {
      this.scoreNoise += 0.02 * (Math.abs(score) - this.scoreNoise);
    }
  }

  flash(t: number, manual: boolean) {
    const before = this.aud.filter(a => a.t > t - 4000 && a.t <= t).map(a => a.db);
    this.pending.push({ t, manual, floor: percentile(before, 0.3) });
    this.cand = null;
    this.marks.push({ t, type: 'flash' });
    this.lastFlashAt = t;
  }

  // ---------- mikrofon ----------
  /** en 10-ms blok: t = sredina bloka, db = 20·log10(RMS) v pasu 20–250 Hz */
  audio(t: number, db: number) {
    pushHist(this.aud, { t, db });
    this.expire(t);
    if (!this.cfg.autoThunder || !this.pending.length) {
      this.cand = null;
      return;
    }
    const p = this.pending[0];
    if (t < p.t + MIN_DELAY_MS) return;
    const thr = this.cfg.thunderDb;

    if (!this.cand) {
      // osnova = višja od: šum pred bliskom, 20. percentil zadnjih 1,5 s
      // (med bobnenjem prejšnjega groma tako zahtevamo nov skok)
      const recent = this.aud.filter(a => a.t > t - 1500 && a.t < t - 50).map(a => a.db);
      const base = Math.max(isFinite(p.floor) ? p.floor : -Infinity, percentile(recent, 0.2));
      if (isFinite(base) && db > base + thr) this.cand = { t0: t, base, n: 0, above: 0 };
    } else {
      this.cand.n++;
      if (db > this.cand.base + thr * 0.75) this.cand.above++;
      if (this.cand.n >= ONSET_BLOCKS) {
        if (this.cand.above / this.cand.n >= 0.75) this.thunder(this.cand.t0, false);
        this.cand = null;
      }
    }
  }

  /** zaključi najstarejši čakajoči blisk; vrne false, če ga ni */
  thunder(t: number, manual: boolean): boolean {
    const p = this.pending.shift();
    if (!p) return false;
    const dt = (t - p.t) / 1000;
    const v = soundSpeed(this.cfg.tempC);
    const ambiguous = this.pending.some(q => q.t < t);
    this.marks.push({ t, type: 'thunder' });
    this.cand = null;
    this.onResult?.({ at: p.t, dt, dist: dt * v, v, manual: manual || p.manual, ambiguous });
    return true;
  }

  /** bliski brez groma po MAX_WAIT_MS */
  expire(now: number) {
    while (this.pending.length && now - this.pending[0].t > MAX_WAIT_MS) {
      const p = this.pending.shift()!;
      this.cand = null;
      this.onResult?.({ at: p.t, manual: p.manual, none: true });
    }
    this.marks = this.marks.filter(m => m.t > now - HIST_MS);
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

/** pasovni filter 20–250 Hz in RMS na bloke po 10 ms; časi v sekundah od začetka toka */
export class BandRms {
  readonly sampleRate: number;
  private block: number;
  private hp: Biquad;
  private lp: Biquad;
  private n = 0;
  private sum = 0;
  private total = 0;

  constructor(sampleRate: number, blockMs = 10) {
    this.sampleRate = sampleRate;
    this.block = Math.max(1, Math.round((sampleRate * blockMs) / 1000));
    this.hp = biquad('highpass', 20, sampleRate);
    this.lp = biquad('lowpass', 250, sampleRate);
  }

  /** skupni čas vseh obdelanih vzorcev, s */
  get seconds() {
    return this.total / this.sampleRate;
  }

  push(data: Float32Array, stride = 1): { sec: number; rms: number }[] {
    const out: { sec: number; rms: number }[] = [];
    for (let i = 0; i < data.length; i += stride) {
      const y = step(this.lp, step(this.hp, data[i]));
      this.sum += y * y;
      this.total++;
      if (++this.n >= this.block) {
        out.push({ sec: (this.total - this.n / 2) / this.sampleRate, rms: Math.sqrt(this.sum / this.n) });
        this.n = 0;
        this.sum = 0;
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

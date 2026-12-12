// Preizkus zaznave:  node scripts/test-detector.ts
import {
  BandRms, StrikeDetector, DEFAULT_CONFIG, MAX_WAIT_MS,
  type DetectorConfig, type LogEntry, type Measurement, type Trace,
} from '../src/detector.ts';

let fails = 0;
function check(name: string, ok: boolean, info = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${info ? ' – ' + info : ''}`);
  if (!ok) fails++;
}
const rnd = () => Math.random();
const FRAME = 1000 / 30;
const quiet = () => -60 + rnd() * 4;
const loudAfter = (ms0: number) => (ms: number) => (ms >= ms0 ? -30 + rnd() * 3 : quiet());

/** simulacija: sličice po cellsAt(frame) (30 fps), zvok po dbAt(ms) na 10 ms */
function run(opts: { totalMs: number; cellsAt: (f: number) => number[]; dbAt: (ms: number) => number; cfg?: Partial<DetectorConfig> }) {
  const det = new StrikeDetector({ ...DEFAULT_CONFIG, ...opts.cfg });
  const out: LogEntry[] = [];
  det.onResult = e => out.push(e);
  const t0 = 1_700_000_000_000;
  let frame = 0;
  for (let ms = 0; ms < opts.totalMs; ms += 10) {
    while (frame * FRAME <= ms) {
      det.frame(t0 + frame * FRAME, opts.cellsAt(frame));
      frame++;
    }
    det.audio(t0 + ms, opts.dbAt(ms));
  }
  return { det, out, msOf: (m: Measurement) => m.at - t0 };
}
/** mreža 48 polj: ozadje 20 + šum, plus(i, f) doda svetlost polju i v sličici f */
const grid = (plus: (i: number, f: number) => number) => (f: number) =>
  Array.from({ length: 48 }, (_, i) => 20 + rnd() * 2 + plus(i, f));
const flashAt = (frames: number[], amp = 120, cells = (_i: number) => true) =>
  grid((i, f) => (frames.includes(f) && cells(i) ? amp : 0));

// ---------- osnovno ----------
{
  const { out } = run({ totalMs: 10000, cellsAt: flashAt([60, 61]), dbAt: ms => (ms < 7000 ? quiet() : -28 - (ms - 7000) * 0.003 + rnd() * 4) });
  const m = out[0] as Measurement;
  check('osnovna meritev 5 s', out.length === 1 && !m.none && Math.abs(m.dist - 1702) < 5, m && `${m.dist?.toFixed(0)} m`);
}
{
  const { out } = run({ totalMs: 6000, cellsAt: flashAt([60]), dbAt: ms => (ms >= 3000 && ms < 3050 ? -25 : ms >= 4100 ? -30 + rnd() * 3 : quiet()) });
  const m = out[0] as Measurement;
  check('kratek pok prezrt', out.length === 1 && Math.abs(m.dt - 2.1) < 0.02, m && `Δt ${m.dt?.toFixed(2)} s`);
}
{
  const { det } = run({ totalMs: 3000, cellsAt: flashAt([40, 41, 49, 50]), dbAt: quiet });
  check('ponovni udari združeni', det.pending.length === 1, `${det.pending.length} čakajočih`);
}
{
  const det = new StrikeDetector(DEFAULT_CONFIG);
  const out: LogEntry[] = [];
  det.onResult = e => out.push(e);
  for (let ms = 0; ms < 2000; ms += 10) det.audio(ms, quiet());
  det.flash(1000, true);
  for (let ms = 2000; ms < MAX_WAIT_MS + 3000; ms += 10) det.audio(ms, quiet());
  check('brez groma → zapis', out.length === 1 && out[0].none === true);
}
{
  const det = new StrikeDetector(DEFAULT_CONFIG);
  const out: LogEntry[] = [];
  det.onResult = e => out.push(e);
  for (let ms = 0; ms < 2000; ms += 10) det.audio(ms, quiet());
  det.flash(2000, false);
  det.flash(3500, false);
  for (let ms = 2000; ms < 8000; ms += 10) det.audio(ms, ms >= 6000 ? -30 + rnd() * 3 : quiet());
  const m = out[0] as Measurement;
  check('dvoumnost', out.length >= 1 && m.ambiguous && Math.abs(m.dt - 4) < 0.02, m && `Δt ${m.dt?.toFixed(2)} s`);
}

// ---------- okoliška svetila ----------
{
  // žarometi: polja 0–15 v 600 ms (18 sličic) zrastejo za 120 in ostanejo; nato hrup
  const { det, out } = run({
    totalMs: 6000, dbAt: loudAfter(3000),
    cellsAt: grid((i, f) => (i < 16 && f >= 60 ? Math.min(1, (f - 60) / 18) * 120 : 0)),
  });
  check('žarometi (počasen dvig) zavrnjeni', out.length === 0 && det.rejects.slow + det.rejects.steady >= 1 && det.pending.length === 0,
    `počasen ${det.rejects.slow}, ne ugasne ${det.rejects.steady}, rezultatov ${out.length}`);
  const sug = det.suggestMask();
  check('predlog maske vsebuje polja žarometov', sug.length > 0 && sug.every(i => i < 16), `[${sug.join(', ')}]`);
}
{
  // luč se prižge v hipu in ostane prižgana; 3 s kasneje hrup
  const { det, out } = run({
    totalMs: 6000, dbAt: loudAfter(3000),
    cellsAt: grid((_i, f) => (f >= 60 ? 60 : 0)),
  });
  check('prižgana luč (ne ugasne) zavrnjena', out.length === 0 && det.rejects.steady === 1, `ne ugasne ${det.rejects.steady}, rezultatov ${out.length}`);
  check('luč čez celo sliko ne predlaga maske', det.suggestMask().length === 0, `[${det.suggestMask().join(', ')}]`);
}
{
  // avto, ki zapelje mimo: polja 0–11 svetla 0,8 s, dvig v 6 sličicah
  const { det, out } = run({
    totalMs: 4000, dbAt: quiet,
    cellsAt: grid((i, f) => (i < 12 && f >= 60 && f < 84 ? Math.min(1, (f - 60) / 6) * 100 : 0)),
  });
  check('mimovozeči avto zavrnjen', out.length === 0 && det.pending.length === 0 && det.rejects.slow === 1, `počasen ${det.rejects.slow}`);
}
{
  // blisk samo v maskiranih poljih 0–11
  const { det } = run({
    totalMs: 3000, dbAt: quiet, cfg: { mask: Array.from({ length: 12 }, (_, i) => i) },
    cellsAt: flashAt([60, 61], 150, i => i < 12),
  });
  check('maska: blisk v maskiranih poljih prezrt', det.pending.length === 0 && det.marks.length === 0);
}
{
  // delež slike: +40 v 4 poljih → pri ¼ zaznan, pri ½ ne
  const a = run({ totalMs: 3000, dbAt: quiet, cellsAt: flashAt([60], 40, i => i < 4), cfg: { areaFrac: 0.25 } });
  const b = run({ totalMs: 3000, dbAt: quiet, cellsAt: flashAt([60], 40, i => i < 4), cfg: { areaFrac: 0.5 } });
  check('delež slike ¼ / ½', a.det.pending.length === 1 && b.det.pending.length === 0, `¼: ${a.det.pending.length}, ½: ${b.det.pending.length}`);
}

// ---------- strele, ki morajo ostati ----------
{
  // blizu: nebo sveti 0,6 s, grom že po 0,3 s → rezultat po potrditvi, Δt 0,3 s
  const { out } = run({ totalMs: 3000, dbAt: loudAfter(2300), cellsAt: flashAt(Array.from({ length: 18 }, (_, k) => 60 + k)) });
  const m = out[0] as Measurement;
  check('bližnji udar (grom pred potrditvijo)', out.length === 1 && Math.abs(m.dt - 0.3) < 0.02, m && `Δt ${m.dt?.toFixed(2)} s, ${m.dist?.toFixed(0)} m`);
}
{
  // dvojni udar brez temne vrzeli: +30, po 200 ms +120, nato temno
  const { det } = run({
    totalMs: 3000, dbAt: quiet,
    cellsAt: grid((_i, f) => (f >= 60 && f < 66 ? 30 : f >= 66 && f < 69 ? 120 : 0)),
  });
  check('dvojni udar (drugi svetlejši) potrjen', det.pending.length === 1 && det.pending[0].confirmed && det.rejects.slow === 0,
    `potrjen ${det.pending[0]?.confirmed}, počasen ${det.rejects.slow}`);
}
{
  // predlog maske: polji 5 in 6 utripata
  const { det } = run({ totalMs: 6000, dbAt: quiet, cellsAt: grid((i, f) => ((i === 5 || i === 6) && f % 2 ? 15 : 0)) });
  const sug = det.suggestMask();
  check('predlog maske najde utripajoči polji', sug.length === 2 && sug.includes(5) && sug.includes(6), `[${sug.join(', ')}]`);
}

// ---------- oscilogram ----------
{
  const det = new StrikeDetector(DEFAULT_CONFIG);
  const traces: { at: number; tr: Trace }[] = [];
  det.onTrace = (at, tr) => traces.push({ at, tr });
  const t0 = 1_700_000_000_000;
  let frame = 0;
  const cellsAt = flashAt([90, 91]); // blisk pri 3 s
  for (let ms = 0; ms < 12000; ms += 10) {
    while (frame * FRAME <= ms) { det.frame(t0 + frame * FRAME, cellsAt(frame)); frame++; }
    det.audio(t0 + ms, ms >= 7000 ? -30 + rnd() * 3 : quiet()); // grom 4 s po blisku
  }
  const tr = traces[0]?.tr;
  const lumPeak = tr ? tr.lum.reduce((b, p) => (p[1] > b[1] ? p : b)) : null;
  check('oscilogram: en zapis po gromu + 3 s', traces.length === 1);
  check('oscilogram: čas groma 4 s, vrh svetlobe pri 0 s',
    !!tr && Math.abs((tr.thunderT ?? 0) - 4) < 0.02 && !!lumPeak && Math.abs(lumPeak[0]) < 0.05,
    tr ? `grom ${tr.thunderT} s, vrh ${lumPeak?.[0]} s` : '');
  check('oscilogram: od −2 s do grom + 3 s',
    !!tr && tr.aud[0][0] <= -1.95 && tr.aud[tr.aud.length - 1][0] >= 6.95 && tr.aud.length <= 800,
    tr ? `${tr.aud[0][0]} … ${tr.aud[tr.aud.length - 1][0]} s, ${tr.aud.length} točk` : '');
  check('oscilogram: začetek groma v polni ločljivosti ±1,5 s',
    !!tr && tr.onset.length >= 290 && Math.abs(tr.onset[0][0] - 2.5) < 0.02, tr ? `${tr.onset.length} točk od ${tr.onset[0]?.[0]} s` : '');
}
{
  // zavrnjena luč ne sme ustvariti oscilograma
  const det = new StrikeDetector(DEFAULT_CONFIG);
  let n = 0;
  det.onTrace = () => n++;
  const cellsAt = grid((_i, f) => (f >= 60 ? 60 : 0));
  let frame = 0;
  for (let ms = 0; ms < 8000; ms += 10) {
    while (frame * FRAME <= ms) { det.frame(frame * FRAME, cellsAt(frame)); frame++; }
    det.audio(ms, loudAfter(4000)(ms));
  }
  check('zavrnjena luč brez oscilograma', n === 0 && det.rejects.steady === 1);
}
{
  // tekoči prag groma je viden tudi brez bliska
  const det = new StrikeDetector(DEFAULT_CONFIG);
  for (let ms = 0; ms < 5000; ms += 10) det.audio(ms, -60 + rnd() * 4);
  const tl = det.thunderLine();
  check('prag groma viden brez bliska', !!tl && !tl.waiting && Math.abs(tl.db - (-58.8 + 10)) < 1.5, tl ? `${tl.db.toFixed(1)} dB` : 'ni');
}

{
  // magnetometer: odklon 2 µT ob blisku → magPeak ≈ 2, šum majhen
  const det = new StrikeDetector({ ...DEFAULT_CONFIG, autoThunder: true });
  let got: Trace | null = null;
  det.onTrace = (_at, tr) => { got = tr; };
  for (let ms = 0; ms < 9000; ms += 10) {
    const spike = ms >= 4000 && ms < 4100 ? 2 : 0;
    det.magnetic(ms, 20 + (rnd() - 0.5) * 0.2, spike, 44 + (rnd() - 0.5) * 0.2);
    det.audio(ms, ms >= 5000 && ms < 7000 ? -25 : -60 + rnd() * 4);
    if (ms === 4000) det.flash(ms, true);
    det.expire(ms);
  }
  const tr = got as Trace | null;
  check('magnetometer: magPeak zazna odklon', !!tr && tr.magPeak !== null && tr.magPeak > 1 && (tr.magNoise ?? 9) < 0.3,
    tr ? `peak ${tr.magPeak?.toFixed(2)} šum ${tr.magNoise?.toFixed(3)}` : 'ni oscilograma');
}

// ---------- filter ----------
{
  const sr = 48000;
  const sine = (f: number) => Float32Array.from({ length: sr }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * i) / sr));
  const level = (f: number) => {
    const b = new BandRms(sr).push(sine(f)).slice(20);
    return 20 * Math.log10(b.reduce((s, x) => s + x.rms, 0) / b.length);
  };
  const l100 = level(100), l2k = level(2000);
  check('filter 100 Hz ≈ −9 dB', Math.abs(l100 - -9.03) < 1, `${l100.toFixed(1)} dB`);
  check('filter 2 kHz dušen > 30 dB', l100 - l2k > 30, `${(l100 - l2k).toFixed(1)} dB`);
}

console.log(fails ? `\n${fails} napak` : '\nVse OK');
process.exit(fails ? 1 : 0);

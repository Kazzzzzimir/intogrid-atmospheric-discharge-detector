// Preizkus zaznave:  node scripts/test-detector.ts
import { BandRms, StrikeDetector, DEFAULT_CONFIG, MAX_WAIT_MS, type LogEntry, type Measurement } from '../src/detector.ts';

let fails = 0;
function check(name: string, ok: boolean, info = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${info ? ' – ' + info : ''}`);
  if (!ok) fails++;
}
const rnd = () => Math.random();

/** simulacija: šum, blisk ob flashMs, zvok po funkciji dbAt(ms) */
function run(opts: { totalMs: number; flashFrames: number[]; dbAt: (ms: number) => number }) {
  const det = new StrikeDetector(DEFAULT_CONFIG);
  const out: LogEntry[] = [];
  det.onResult = e => out.push(e);
  const t0 = 1_700_000_000_000;
  let frame = 0;
  for (let ms = 0; ms < opts.totalMs; ms += 10) {
    while (frame * (1000 / 30) <= ms) {
      const bright = opts.flashFrames.includes(frame);
      det.frame(t0 + frame * (1000 / 30), Array.from({ length: 48 }, () => (bright ? 140 : 20) + rnd() * 2));
      frame++;
    }
    det.audio(t0 + ms, opts.dbAt(ms));
  }
  return { det, out };
}
const quiet = () => -60 + rnd() * 4;

// 1) grom 5 s po blisku pri 15 °C → 1702 m
{
  const { out } = run({ totalMs: 10000, flashFrames: [60, 61], dbAt: ms => (ms < 7000 ? quiet() : -28 - (ms - 7000) * 0.003 + rnd() * 4) });
  const m = out[0] as Measurement;
  check('osnovna meritev 5 s', out.length === 1 && !m.none && Math.abs(m.dist - 1702) < 5, m && `${m.dist?.toFixed(0)} m`);
}

// 2) kratek pok 50 ms ne sme sprožiti; pravi grom 2,1 s po blisku
{
  const { out } = run({
    totalMs: 6000, flashFrames: [60],
    dbAt: ms => (ms >= 3000 && ms < 3050 ? -25 : ms >= 4100 ? -30 + rnd() * 3 : quiet()),
  });
  const m = out[0] as Measurement;
  check('kratek pok prezrt', out.length === 1 && Math.abs(m.dt - 2.1) < 0.02, m && `Δt ${m.dt?.toFixed(2)} s`);
}

// 3) ponovni udari (300 ms narazen) = en blisk
{
  const { det } = run({ totalMs: 3000, flashFrames: [40, 41, 49, 50], dbAt: quiet });
  check('ponovni udari združeni', det.pending.length === 1, `${det.pending.length} čakajočih`);
}

// 4) brez groma → po MAX_WAIT_MS zapis »ni groma«
{
  const det = new StrikeDetector(DEFAULT_CONFIG);
  const out: LogEntry[] = [];
  det.onResult = e => out.push(e);
  for (let ms = 0; ms < 2000; ms += 10) det.audio(ms, quiet());
  det.flash(1000, true);
  for (let ms = 2000; ms < MAX_WAIT_MS + 3000; ms += 10) det.audio(ms, quiet());
  check('brez groma → zapis', out.length === 1 && out[0].none === true);
}

// 5) dva bliska, grom → prvi dobi rezultat, označen kot dvoumen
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

// 6) pasovni filter: 100 Hz prepusti, 2 kHz duši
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

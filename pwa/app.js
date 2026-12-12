'use strict';
/*
 * Strela – razdalja udara strele iz časovne razlike blisk → grom.
 *  - Kamera: povprečna svetlost v mreži 8×6 celic; blisk = nenaden skok nad osnovno linijo.
 *  - Mikrofon: RMS v pasu 20–250 Hz na 10 ms (AudioWorklet); grom = začetek trajnega
 *    dviga glasnosti nad šumom, izmerjenim tik pred bliskom.
 *  - razdalja = Δt · v,  v = 331,3 + 0,606·T  [m/s]
 */
const $ = id => document.getElementById(id);

// ---------------- nastavitve ----------------
const cfg = Object.assign(
  { tempC: 15, flashThr: 10, thunderDb: 10, lockExposure: false, autoThunder: true },
  JSON.parse(localStorage.getItem('strela-cfg') || '{}')
);
const saveCfg = () => localStorage.setItem('strela-cfg', JSON.stringify(cfg));
const soundSpeed = () => 331.3 + 0.606 * cfg.tempC;

// ---------------- stanje ----------------
const HIST_MS = 15000;          // dolžina grafa
const MAX_WAIT_MS = 90000;      // ~30 km; dlje groma ne slišiš
const FLASH_GROUP_MS = 1000;    // ponovni udari istega bliska
const MIN_DELAY_MS = 150;       // najkrajši Δt (≈50 m), izloči zamik med senzorjema

const S = {
  running: false, stream: null, audioCtx: null, wakeLock: null,
  lum: [], aud: [], marks: [],
  cellEma: null, scoreNoise: 2, frames: 0, lastFlashT: -1e9,
  pending: [],                  // bliski, ki čakajo na grom
  cand: null,                   // kandidat za začetek groma
  offs: [],                     // vzorci zamika audio ura → performance.now
  last: null,                   // zadnji izmerjeni rezultat
  log: JSON.parse(localStorage.getItem('strela-log') || '[]'),
};

// ---------------- pomožne ----------------
function percentile(arr, p) {
  if (!arr.length) return NaN;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * a.length))];
}
function pushHist(arr, item) {
  arr.push(item);
  while (arr.length && arr[0].t < item.t - HIST_MS) arr.shift();
}
function fmtDist(m) {
  if (!isFinite(m)) return '– km';
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
}
const fmtClock = ms => new Date(ms).toLocaleTimeString('sl-SI');
const perfToEpoch = t => Date.now() - (performance.now() - t);

// ---------------- KAMERA / BLISK ----------------
const GW = 8, GH = 6, SW = 32, SH = 24;
const small = document.createElement('canvas');
small.width = SW; small.height = SH;
const sctx = small.getContext('2d', { willReadFrequently: true });
const video = $('video');

function processFrame(t) {
  if (video.readyState < 2) return;
  sctx.drawImage(video, 0, 0, SW, SH);
  const d = sctx.getImageData(0, 0, SW, SH).data;
  const cells = new Float32Array(GW * GH);
  const per = (SW / GW) * (SH / GH);
  for (let y = 0; y < SH; y++) {
    for (let x = 0; x < SW; x++) {
      const i = (y * SW + x) * 4;
      const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      cells[((y / (SH / GH)) | 0) * GW + ((x / (SW / GW)) | 0)] += l / per;
    }
  }
  onCells(t, cells);
}

function onCells(t, cells) {
  S.frames++;
  if (!S.cellEma || S.cellEma.length !== cells.length) { S.cellEma = Float32Array.from(cells); return; }
  // Ocena = povprečje zgornje četrtine porastov po celicah -> zazna tudi blisk v delu slike.
  const deltas = Array.from(cells, (v, i) => v - S.cellEma[i]).sort((a, b) => b - a);
  const k = Math.max(1, Math.round(cells.length / 4));
  let score = 0;
  for (let i = 0; i < k; i++) score += deltas[i];
  score /= k;
  for (let i = 0; i < cells.length; i++) S.cellEma[i] += 0.08 * (cells[i] - S.cellEma[i]);

  pushHist(S.lum, { t, s: score });
  const thr = Math.max(cfg.flashThr, 5 * S.scoreNoise);
  if (S.frames > 20 && score > thr) {
    if (t - S.lastFlashT > FLASH_GROUP_MS) registerFlash(t, false);
    S.lastFlashT = t;
  } else {
    S.scoreNoise += 0.02 * (Math.abs(score) - S.scoreNoise);
  }
}

function registerFlash(t, manual) {
  const before = S.aud.filter(a => a.t > t - 4000 && a.t <= t).map(a => a.db);
  S.pending.push({ t, manual, floor: percentile(before, 0.3) });
  S.cand = null;
  S.marks.push({ t, type: 'flash' });
  const r = $('distance').parentElement;
  r.classList.remove('flash'); void r.offsetWidth; r.classList.add('flash');
}

// ---------------- MIKROFON / GROM ----------------
const WORKLET = `
class RmsProc extends AudioWorkletProcessor {
  constructor() { super(); this.n = 0; this.sum = 0; this.block = Math.round(sampleRate * 0.01); }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i] * ch[i];
      if (++this.n >= this.block) {
        this.port.postMessage({ t: currentTime + (i + 1) / sampleRate - this.n / sampleRate / 2,
                                rms: Math.sqrt(this.sum / this.n) });
        this.n = 0; this.sum = 0;
      }
    }
    return true;
  }
}
registerProcessor('rms-proc', RmsProc);`;

function audioToPerf(audioT) {
  // Zamik audio ura -> performance.now: minimum zadnjih ~3 s (najmanjša zakasnitev sporočila).
  const est = performance.now() - audioT * 1000;
  S.offs.push(est);
  if (S.offs.length > 300) S.offs.shift();
  return audioT * 1000 + Math.min(...S.offs);
}

function onAudio(t, db) {
  pushHist(S.aud, { t, db });

  while (S.pending.length && t - S.pending[0].t > MAX_WAIT_MS) {
    const p = S.pending.shift();
    addLog({ at: perfToEpoch(p.t), none: true, manual: p.manual });
    S.cand = null;
  }
  if (!cfg.autoThunder || !S.pending.length) { S.cand = null; return; }

  const p = S.pending[0];
  if (t < p.t + MIN_DELAY_MS) return;
  const thr = cfg.thunderDb;

  if (!S.cand) {
    // osnova = višja od: šum pred bliskom, 20. percentil zadnjih 1,5 s
    // (tako med bobnenjem prejšnjega groma zahtevamo nov skok)
    const recent = S.aud.filter(a => a.t > t - 1500 && a.t < t - 50).map(a => a.db);
    const base = Math.max(isFinite(p.floor) ? p.floor : -Infinity, percentile(recent, 0.2));
    if (isFinite(base) && db > base + thr) S.cand = { t0: t, base, n: 0, above: 0 };
  } else {
    S.cand.n++;
    if (db > S.cand.base + thr * 0.75) S.cand.above++;
    if (S.cand.n >= 12) {                        // ≥120 ms trajanja
      if (S.cand.above / S.cand.n >= 0.75) resolveThunder(S.cand.t0, false);
      S.cand = null;
    }
  }
}

function resolveThunder(t, manual) {
  const p = S.pending.shift();
  if (!p) return false;
  const dt = (t - p.t) / 1000, v = soundSpeed();
  const ambiguous = S.pending.some(q => q.t < t);
  S.marks.push({ t, type: 'thunder' });
  S.last = { dt, dist: dt * v, v, manual: manual || p.manual, ambiguous };
  addLog({ at: perfToEpoch(p.t), ...S.last });
  S.cand = null;
  return true;
}

// ---------------- START / STOP ----------------
async function start() {
  const audioC = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
  const videoC = { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60 } };
  let note = '';
  try {
    S.stream = await navigator.mediaDevices.getUserMedia({ video: videoC, audio: audioC });
  } catch (e) {
    try {
      S.stream = await navigator.mediaDevices.getUserMedia({ audio: audioC });
      note = 'Kamera ni na voljo – blisk označi z gumbom ⚡.';
    } catch (e2) {
      alert('Ni dostopa do kamere/mikrofona: ' + e2.message +
            '\nStran mora teči prek HTTPS (ali localhost) in dovoliti moraš dostop.');
      return;
    }
  }
  S.running = true;
  S.frames = 0; S.cellEma = null; S.offs = [];

  // kamera
  if (S.stream.getVideoTracks().length) {
    video.srcObject = S.stream;
    await video.play().catch(() => {});
    applyExposure();
    if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
      const onVF = (now, meta) => {
        if (!S.running) return;
        const ct = meta.captureTime;
        processFrame(ct && Math.abs(ct - now) < 1000 ? ct : now);
        video.requestVideoFrameCallback(onVF);
      };
      video.requestVideoFrameCallback(onVF);
    } else {
      const loop = () => { if (!S.running) return; processFrame(performance.now()); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    }
  }

  // mikrofon
  const ctx = S.audioCtx = new AudioContext({ latencyHint: 'interactive' });
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })));
  const src = ctx.createMediaStreamSource(S.stream);
  const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 20 });
  const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 250 });
  const node = new AudioWorkletNode(ctx, 'rms-proc');
  const mute = new GainNode(ctx, { gain: 0 });
  src.connect(hp).connect(lp).connect(node).connect(mute).connect(ctx.destination);
  node.port.onmessage = e => onAudio(audioToPerf(e.data.t), 20 * Math.log10(e.data.rms + 1e-9));
  await ctx.resume();

  wake();
  $('startBtn').textContent = '■ Ustavi';
  $('startBtn').classList.add('stop');
  if (note) $('readoutSub').textContent = note;
}

function stop() {
  S.running = false;
  S.stream?.getTracks().forEach(t => t.stop());
  S.stream = null;
  S.audioCtx?.close();
  S.audioCtx = null;
  video.srcObject = null;
  S.wakeLock?.release().catch(() => {});
  S.wakeLock = null;
  $('startBtn').textContent = '▶ Začni';
  $('startBtn').classList.remove('stop');
}

async function applyExposure() {
  const track = S.stream?.getVideoTracks()[0];
  if (!track?.getCapabilities) return;
  const modes = track.getCapabilities().exposureMode;
  if (!modes) { if (cfg.lockExposure) $('readoutSub').textContent = 'Ta naprava ne podpira zaklepanja osvetlitve.'; return; }
  const mode = cfg.lockExposure ? (modes.includes('manual') ? 'manual' : null) : 'continuous';
  if (mode) try { await track.applyConstraints({ advanced: [{ exposureMode: mode }] }); } catch {}
}

async function wake() {
  try { S.wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (S.running && document.visibilityState === 'visible') wake();
});

// ---------------- DNEVNIK ----------------
function addLog(e) {
  S.log.unshift(e);
  S.log.length = Math.min(S.log.length, 200);
  localStorage.setItem('strela-log', JSON.stringify(S.log));
  renderLog();
}
function renderLog() {
  $('logList').innerHTML = S.log.map(e => {
    const how = e.manual ? 'ročno' : 'samodejno';
    if (e.none) return `<li><span>${fmtClock(e.at)}</span><span class="none">grom ni bil zaznan</span><span class="m">${how}</span></li>`;
    return `<li><span>${fmtClock(e.at)}</span>
      <span class="d">${fmtDist(e.dist)}</span>
      <span class="m">Δt ${e.dt.toFixed(1)} s · ${how}${e.ambiguous ? ' · ⚠ dvoumno' : ''}</span></li>`;
  }).join('') || '<li><span class="none">Še ni meritev.</span></li>';
}

// ---------------- PRIKAZ ----------------
const chart = $('chart');
const cctx = chart.getContext('2d');

function drawChart(now) {
  const dpr = window.devicePixelRatio || 1;
  const W = chart.clientWidth, H = chart.clientHeight;
  if (chart.width !== Math.round(W * dpr)) { chart.width = Math.round(W * dpr); chart.height = Math.round(H * dpr); }
  cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cctx.clearRect(0, 0, W, H);
  const x = t => W - ((now - t) / HIST_MS) * W;

  // časovna mreža
  cctx.strokeStyle = '#222b47'; cctx.fillStyle = '#5b6585'; cctx.font = '10px system-ui';
  for (let s = 0; s <= 15; s += 5) {
    const xx = W - (s / 15) * W;
    cctx.beginPath(); cctx.moveTo(xx, 0); cctx.lineTo(xx, H); cctx.stroke();
    cctx.fillText(`-${s}s`, Math.min(xx + 2, W - 22), H - 3);
  }

  // svetloba (zgornja polovica)
  const lumTop = 4, lumH = H * 0.42;
  const lumMax = Math.max(cfg.flashThr * 2, ...S.lum.map(l => l.s), 10);
  const ly = s => lumTop + lumH - (Math.max(s, 0) / lumMax) * lumH;
  cctx.setLineDash([4, 4]); cctx.strokeStyle = '#ffd23f66';
  cctx.beginPath(); cctx.moveTo(0, ly(Math.max(cfg.flashThr, 5 * S.scoreNoise))); cctx.lineTo(W, ly(Math.max(cfg.flashThr, 5 * S.scoreNoise))); cctx.stroke();
  cctx.setLineDash([]);
  line(S.lum, l => [x(l.t), ly(l.s)], '#ffd23f');

  // zvok (spodnja polovica, samodejno merilo)
  const audTop = H * 0.5, audH = H * 0.45;
  const dbs = S.aud.map(a => a.db);
  const lo = dbs.length ? Math.min(...dbs) - 3 : -80, hi = dbs.length ? Math.max(...dbs, lo + 30) + 3 : -20;
  const ay = db => audTop + audH - ((db - lo) / (hi - lo)) * audH;
  line(S.aud, a => [x(a.t), ay(a.db)], '#4fa3ff');
  cctx.fillStyle = '#5b6585';
  cctx.fillText(`${hi.toFixed(0)} dB`, 2, audTop + 10);
  cctx.fillText(`${lo.toFixed(0)} dB`, 2, audTop + audH - 2);
  const p = S.pending[0];
  if (p && isFinite(p.floor) && cfg.autoThunder) {
    const yy = ay(p.floor + cfg.thunderDb);
    cctx.setLineDash([4, 4]); cctx.strokeStyle = '#ff5d5d';
    cctx.beginPath(); cctx.moveTo(x(p.t), yy); cctx.lineTo(W, yy); cctx.stroke(); cctx.setLineDash([]);
  }

  // oznake
  S.marks = S.marks.filter(m => m.t > now - HIST_MS);
  for (const m of S.marks) {
    cctx.strokeStyle = m.type === 'flash' ? '#ffd23f' : '#45d483';
    cctx.lineWidth = 2;
    cctx.beginPath(); cctx.moveTo(x(m.t), 0); cctx.lineTo(x(m.t), H); cctx.stroke();
    cctx.lineWidth = 1;
  }
}
function line(arr, fn, color) {
  if (arr.length < 2) return;
  cctx.strokeStyle = color; cctx.lineWidth = 1.5; cctx.beginPath();
  arr.forEach((a, i) => { const [px, py] = fn(a); i ? cctx.lineTo(px, py) : cctx.moveTo(px, py); });
  cctx.stroke(); cctx.lineWidth = 1;
}

function uiLoop() {
  const now = performance.now();
  const p = S.pending[0];
  const st = $('status');
  if (p) {
    const dt = (now - p.t) / 1000;
    $('readoutLabel').textContent = 'Blisk zaznan – čakam na grom…';
    $('distance').textContent = fmtDist(dt * soundSpeed());
    $('readoutSub').textContent = `Δt ${dt.toFixed(1)} s${S.pending.length > 1 ? ` · v čakanju ${S.pending.length} bliski` : ''}`;
    st.textContent = 'čaka grom'; st.className = 'pill wait';
  } else {
    if (S.last) {
      $('readoutLabel').textContent = 'Zadnja razdalja';
      $('distance').textContent = fmtDist(S.last.dist);
      $('readoutSub').textContent = `Δt ${S.last.dt.toFixed(1)} s · v = ${S.last.v.toFixed(0)} m/s · ${S.last.manual ? 'ročno' : 'samodejno'}${S.last.ambiguous ? ' · ⚠ dvoumno' : ''}`;
    }
    st.textContent = S.running ? 'posluša' : 'ustavljeno';
    st.className = 'pill' + (S.running ? ' on' : '');
  }
  drawChart(now);
  requestAnimationFrame(uiLoop);
}

// ---------------- UI dogodki ----------------
function bindRange(id, key, valId, after) {
  const el = $(id);
  el.value = cfg[key];
  const upd = () => { cfg[key] = +el.value; $(valId).textContent = el.value; saveCfg(); after?.(); };
  el.addEventListener('input', upd); upd();
}
const updV = () => { $('vVal').textContent = soundSpeed().toFixed(0); };
bindRange('temp', 'tempC', 'tempVal', updV);
bindRange('flashThr', 'flashThr', 'flashThrVal');
bindRange('thunderThr', 'thunderDb', 'thunderThrVal');
for (const [id, key, after] of [['lockExposure', 'lockExposure', applyExposure], ['autoThunder', 'autoThunder']]) {
  $(id).checked = cfg[key];
  $(id).addEventListener('change', () => { cfg[key] = $(id).checked; saveCfg(); after?.(); });
}

$('startBtn').addEventListener('click', () => (S.running ? stop() : start()));
$('flashBtn').addEventListener('click', () => registerFlash(performance.now(), true));
$('thunderBtn').addEventListener('click', () => {
  if (!resolveThunder(performance.now(), true)) $('readoutSub').textContent = 'Najprej označi blisk (⚡).';
});
$('clearLog').addEventListener('click', () => {
  if (!confirm('Izbrišem vse meritve iz dnevnika?')) return;
  S.log = []; localStorage.removeItem('strela-log'); renderLog();
});
$('tempFetch').addEventListener('click', () => {
  if (!navigator.geolocation) return alert('Lokacija ni na voljo.');
  $('tempFetch').textContent = '⏳ Pridobivam…';
  navigator.geolocation.getCurrentPosition(async pos => {
    try {
      const { latitude: la, longitude: lo } = pos.coords;
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la.toFixed(2)}&longitude=${lo.toFixed(2)}&current=temperature_2m`);
      const t = Math.round((await r.json()).current.temperature_2m);
      $('temp').value = t; $('temp').dispatchEvent(new Event('input'));
      $('tempFetch').textContent = `📍 Temperatura: ${t} °C (osveži)`;
    } catch (e) {
      $('tempFetch').textContent = '📍 Napaka – poskusi znova';
    }
  }, () => { $('tempFetch').textContent = '📍 Lokacija zavrnjena'; });
});

renderLog();
requestAnimationFrame(uiLoop);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// za testiranje v konzoli (simulacija)
window.__strela = { S, cfg, onCells, onAudio, registerFlash, resolveThunder };

import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Image, PermissionsAndroid, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useKeepAwake } from 'expo-keep-awake';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Svg, { Line, Polyline, Text as SvgText } from 'react-native-svg';
import { WebView } from 'react-native-webview';
import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioStream, type AudioStreamBuffer } from 'expo-audio';
import {
  AREA_STEPS, BandRms, ClockMap, DEFAULT_CONFIG, HIST_MS, StrikeDetector, fmtDist, soundSpeed,
  type DetectorConfig, type LogEntry, type Measurement, type RejectReason,
} from './src/detector';
import { CAMERA_HTML, GRID_H, GRID_W } from './src/cameraHtml';
import { Sim } from './src/sim';

const APP_VERSION = '1.0.0';
/** logotip Intogrid (tema je vedno temna → bel napis); razmerje 8,68 : 1 kot v ostalih aplikacijah */
const LOGO = require('./assets/intogrid-logo-white.png');
const LOGO_W = 170;
const CFG_KEY = 'strela-cfg';
const LOG_KEY = 'strela-log';
const MAX_LOG = 200;
/** osveževanje zaslona, ms */
const UI_MS = 100;
/** poudarek zaslona ob blisku, ms */
const FLASH_HL_MS = 700;
/** obvestilo o zavrnjenem blisku ostane vidno, ms */
const REJECT_SHOW_MS = 4000;
const REJECT_TEXT: Record<RejectReason, string> = {
  slow: 'svetloba je naraščala počasi (žarometi?)',
  steady: 'luč je ostala prižgana',
};
const AREA_LABEL: Record<number, string> = { 0.125: '⅛', 0.25: '¼', 0.5: '½' };
/** predogled kamere, širina v pt */
const CAM_W = 112;

const C = {
  bg: '#0b0d10',
  card: '#15181d',
  border: '#262b33',
  text: '#e8eaed',
  dim: '#8a929c',
  grid: '#2a3038',
  accent: '#ffd24a',
  audio: '#4fa3ff',
  thunder: '#4cd964',
  alarm: '#ff5a52',
  btn: '#262b33',
  primary: '#2f6fff',
  stop: '#8a2b2b',
  okBg: '#12301c',
  waitBg: '#3a3312',
};

type CamState = { state: 'off' | 'starting' | 'on' | 'error'; msg?: string };

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Main />
    </SafeAreaProvider>
  );
}

function KeepAwake() {
  useKeepAwake();
  return null;
}

function Main() {
  const det = useRef(new StrikeDetector(DEFAULT_CONFIG)).current;
  const sim = useRef(new Sim(det)).current;
  const band = useRef<BandRms | null>(null);
  const clock = useRef(new ClockMap()).current;
  const webMicStop = useRef<(() => void) | null>(null);

  const [cfg, setCfg] = useState<DetectorConfig>(DEFAULT_CONFIG);
  const [running, setRunning] = useState(false);
  const [cam, setCam] = useState<CamState>({ state: 'off' });
  const [micErr, setMicErr] = useState<string | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [last, setLast] = useState<Measurement | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [, setTick] = useState(0);
  /** višina/širina slike kamere */
  const [aspect, setAspect] = useState(0.75);
  const [editMask, setEditMask] = useState(false);
  const [maskMsg, setMaskMsg] = useState<string | null>(null);
  const [cardW, setCardW] = useState(320);

  // ---------- shranjevanje ----------
  useEffect(() => {
    (async () => {
      try {
        const c = await AsyncStorage.getItem(CFG_KEY);
        if (c) setCfg({ ...DEFAULT_CONFIG, ...JSON.parse(c) });
        const l = await AsyncStorage.getItem(LOG_KEY);
        if (l) setLog(JSON.parse(l));
      } catch {}
    })();
  }, []);
  useEffect(() => {
    det.cfg = { ...cfg };
    AsyncStorage.setItem(CFG_KEY, JSON.stringify(cfg)).catch(() => {});
  }, [cfg, det]);

  det.onResult = e => {
    setLog(l => {
      const n = [e, ...l].slice(0, MAX_LOG);
      AsyncStorage.setItem(LOG_KEY, JSON.stringify(n)).catch(() => {});
      return n;
    });
    if (!e.none) setLast(e);
  };

  // ---------- osveževanje zaslona ----------
  useEffect(() => {
    const id = setInterval(() => {
      det.expire(Date.now());
      setTick(x => x + 1);
    }, UI_MS);
    return () => clearInterval(id);
  }, [det]);

  // simulacija za konzolo (spletni predogled)
  useEffect(() => {
    (globalThis as any).__strela = { det, sim };
  }, [det, sim]);

  // ---------- mikrofon ----------
  const handlePcm = useCallback((data: Float32Array, sampleRate: number, channels: number) => {
    if (!band.current || band.current.sampleRate !== sampleRate) {
      band.current = new BandRms(sampleRate);
      clock.reset();
    }
    const blocks = band.current.push(data, Math.max(1, channels));
    const off = clock.update(band.current.seconds, Date.now());
    for (const b of blocks) det.audio(off + b.sec * 1000, 20 * Math.log10(b.rms + 1e-9));
  }, [clock, det]);

  const { stream } = useAudioStream({
    sampleRate: 48000,
    channels: 1,
    encoding: 'float32',
    onBuffer: (b: AudioStreamBuffer) => handlePcm(new Float32Array(b.data), b.sampleRate, b.channels),
  });

  // ---------- kamera ----------
  const onCamMsg = useCallback((raw: string) => {
    let m: any;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'frame') det.frame(m.t, m.c);
    else if (m.type === 'size' && m.w > 0 && m.h > 0) setAspect(m.h / m.w);
    else if (m.type === 'ready') setCam({ state: 'on' });
    else if (m.type === 'error') setCam({ state: 'error', msg: m.message });
  }, [det]);

  // ---------- start / stop ----------
  const start = async () => {
    det.resetSensors();
    band.current = null;
    clock.reset();
    setMicErr(null);
    if (Platform.OS === 'android') {
      try { await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA); } catch {}
    }
    try {
      if (Platform.OS === 'web' || !stream) {
        webMicStop.current = await startWebMic(handlePcm);
      } else {
        const perm = await requestRecordingPermissionsAsync();
        if (!perm.granted) throw new Error('dostop do mikrofona ni dovoljen');
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await stream.start();
      }
    } catch (e: any) {
      setMicErr(String(e?.message ?? e));
    }
    setCam({ state: 'starting' });
    setRunning(true);
  };

  const stop = () => {
    try { stream?.stop(); } catch {}
    webMicStop.current?.();
    webMicStop.current = null;
    if (Platform.OS !== 'web') setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    setCam({ state: 'off' });
    setRunning(false);
  };

  const clearLog = () => {
    setLog([]);
    AsyncStorage.removeItem(LOG_KEY).catch(() => {});
  };

  // ---------- maska ----------
  const toggleCell = (i: number) =>
    setCfg(c => ({ ...c, mask: c.mask.includes(i) ? c.mask.filter(x => x !== i) : [...c.mask, i].sort((a, b) => a - b) }));
  const suggestMask = () => {
    const sug = det.suggestMask();
    if (!running || det.frameCount < 90) setMaskMsg('Kamera mora teči vsaj 3 s.');
    else if (!sug.length) setMaskMsg('Ni polj, ki bi se pogosto spreminjala.');
    else {
      setCfg(c => ({ ...c, mask: Array.from(new Set([...c.mask, ...sug])).sort((a, b) => a - b) }));
      setMaskMsg(`Dodanih ${sug.filter(i => !cfg.mask.includes(i)).length} polj, ki se spreminjajo.`);
    }
  };

  // ---------- prikaz ----------
  const now = Date.now();
  const p = det.waiting();
  const nWaiting = det.pending.filter(q => !q.result).length;
  const v = soundSpeed(cfg.tempC);
  const rej = det.lastReject && now - det.lastReject.t < REJECT_SHOW_MS ? det.lastReject : null;
  let label = 'Zadnja razdalja', big = '– km', sub = 'Tapni »Začni« in usmeri kamero v nebo.';
  if (p) {
    const dt = (now - p.t) / 1000;
    label = p.confirmed ? 'Blisk zaznan – čakam na grom …' : 'Blisk? Preverjam, ali ugasne …';
    big = fmtDist(dt * v);
    sub = `Δt ${dt.toFixed(1).replace('.', ',')} s${nWaiting > 1 ? ` · v čakanju ${nWaiting} bliski` : ''}`;
  } else if (last) {
    big = fmtDist(last.dist);
    sub = `Δt ${last.dt.toFixed(1).replace('.', ',')} s · v = ${last.v.toFixed(0)} m/s · ${last.manual ? 'ročno' : 'samodejno'}${last.ambiguous ? ' · ⚠ dvoumno' : ''}`;
  }
  if (!p && rej) sub = `Zavrnjeno – ${REJECT_TEXT[rej.why]}`;
  const nRej = det.rejects.slow + det.rejects.steady;
  const camW = editMask ? Math.max(CAM_W, cardW - 26) : CAM_W;
  const camH = editMask ? Math.min(camW * aspect, 460) : clamp(CAM_W * aspect, 60, 150);
  const flashHl = now - det.lastFlashAt < FLASH_HL_MS;
  const status = p ? 'čaka grom' : running ? 'posluša' : 'ustavljeno';

  return (
    <SafeAreaView style={s.root} edges={['top', 'left', 'right']}>
      {running && <KeepAwake />}
      <ScrollView contentContainerStyle={s.scroll}>
        <View style={s.header}>
          <View>
            <Image source={LOGO} style={s.logo} resizeMode="contain" accessibilityLabel="Intogrid" />
            <Text style={s.h1}>⚡ Strela</Text>
          </View>
          <Text style={[s.pill, p ? s.pillWait : running ? s.pillOn : null]}>{status}</Text>
        </View>

        <View style={[s.card, s.readout, flashHl && s.readoutFlash]}>
          <Text style={[s.dim, flashHl && s.dark]}>{label}</Text>
          <Text style={[s.big, flashHl && s.dark]}>{big}</Text>
          <Text style={[s.dim, s.center, flashHl && s.dark]}>{sub}</Text>
        </View>

        <View style={s.row}>
          <Btn style={[s.btnMain, running ? s.btnStop : s.btnStart]} onPress={running ? stop : start}
            label={running ? '■ Ustavi' : '▶ Začni'} />
          <Btn style={s.btnSmall} onPress={() => det.flash(Date.now(), true)} label="⚡ Blisk" />
          <Btn style={s.btnSmall} onPress={() => { if (!det.thunder(Date.now(), true)) setMicErr(null); }} label="🔊 Grom" />
        </View>

        <View style={s.card} onLayout={e => setCardW(e.nativeEvent.layout.width)}>
          <View style={[s.camRow, editMask && s.camCol]}>
            <View style={[s.camBox, { width: camW, height: camH }]}>
              {running ? <CameraFeed onMessage={onCamMsg} /> : <Text style={[s.dim, s.small, s.center]}>kamera izklopljena</Text>}
              <MaskGrid mask={cfg.mask} editable={editMask} onToggle={toggleCell} />
            </View>
            {editMask ? (
              <View>
                <Text style={[s.dim, s.small, s.maskHelp]}>
                  Tapni polja, ki naj se ne upoštevajo (cesta, okna, svetilke). Rdeča = izključeno.
                  {maskMsg ? `\n${maskMsg}` : ''}
                </Text>
                <View style={s.row}>
                  <Btn style={s.btnSmall} onPress={suggestMask} label="Predlagaj" />
                  <Btn style={s.btnSmall} onPress={() => { setCfg(c => ({ ...c, mask: [] })); setMaskMsg(null); }} label="Počisti" />
                  <Btn style={[s.btnSmall, s.btnStart]} onPress={() => { setEditMask(false); setMaskMsg(null); }} label="Končano" />
                </View>
              </View>
            ) : (
              <View style={s.flex}>
                <SensorLine ok={cam.state === 'on'} text={camText(cam)} />
                <SensorLine ok={running && !micErr} text={!running ? 'Mikrofon: izklopljen' : micErr ? `Mikrofon: ${micErr}` : 'Mikrofon: posluša'} />
                <Text style={[s.dim, s.small]}>Grom ≈ 3 s na km · v = {v.toFixed(0)} m/s pri {cfg.tempC} °C</Text>
                {nRej > 0 && (
                  <Text style={[s.dim, s.small]}>Zavrnjenih svetil: {nRej} (počasnih {det.rejects.slow}, prižganih {det.rejects.steady})</Text>
                )}
                <Btn style={[s.btnTiny, s.maskBtn]} onPress={() => setEditMask(true)}
                  label={`▦ Maska${cfg.mask.length ? ` (${cfg.mask.length})` : ''}`} />
              </View>
            )}
          </View>
          <Chart det={det} now={now} cfg={cfg} />
          <View style={s.legend}>
            <Text style={[s.small, { color: C.accent }]}>━ svetloba</Text>
            <Text style={[s.small, { color: C.audio }]}>━ zvok 20–250 Hz</Text>
            <Text style={[s.small, { color: C.alarm }]}>┅ prag groma</Text>
            <Text style={[s.small, { color: C.thunder }]}>│ grom</Text>
          </View>
        </View>

        <Pressable style={s.card} onPress={() => setShowSettings(x => !x)}>
          <Text style={s.dim}>{showSettings ? '▾' : '▸'} Nastavitve</Text>
        </Pressable>
        {showSettings && (
          <View style={[s.card, s.settings]}>
            <Stepper label="Temperatura zraka" value={`${cfg.tempC} °C`} sub={`hitrost zvoka ${v.toFixed(0)} m/s`}
              onChange={d => setCfg(c => ({ ...c, tempC: clamp(c.tempC + d, -20, 45) }))} />
            <Stepper label="Prag bliska" value={`${cfg.flashThr}`} sub="manjše = občutljivejše"
              onChange={d => setCfg(c => ({ ...c, flashThr: clamp(c.flashThr + d, 3, 40) }))} />
            <Stepper label="Del slike, ki mora posvetliti" value={AREA_LABEL[cfg.areaFrac] ?? `${cfg.areaFrac}`}
              sub="večje = manj lažnih zaznav od posameznih luči"
              onChange={d => setCfg(c => {
                const i = clamp(AREA_STEPS.indexOf(c.areaFrac) + d, 0, AREA_STEPS.length - 1);
                return { ...c, areaFrac: AREA_STEPS[i < 0 ? 1 : i] };
              })} />
            <Stepper label="Prag groma" value={`${cfg.thunderDb} dB`} sub="nad šumom pred bliskom"
              onChange={d => setCfg(c => ({ ...c, thunderDb: clamp(c.thunderDb + d, 4, 25) }))} />
            <View style={s.stepRow}>
              <View style={s.flex}>
                <Text style={s.text}>Samodejni grom</Text>
                <Text style={[s.dim, s.small]}>izklopi pri močnem vetru ali dežju in uporabi gumb 🔊</Text>
              </View>
              <Switch value={cfg.autoThunder} onValueChange={x => setCfg(c => ({ ...c, autoThunder: x }))} />
            </View>
          </View>
        )}

        <View style={s.card}>
          <View style={s.logHead}>
            <Text style={s.h2}>Dnevnik</Text>
            {log.length > 0 && <Btn style={s.btnTiny} onPress={clearLog} label="Počisti" />}
          </View>
          <LogList log={log} />
        </View>

        <Text style={[s.dim, s.small, s.hint]}>
          Telefon naj miruje, npr. naslonjen na okno, z zadnjo kamero proti nebu. Zaslon ostane prižgan.
          Aplikacija ne predvaja zvokov, da ne moti mikrofona. Razdalja velja do najbližjega dela
          kanala strele. Grom se sliši do ~20 km. Deluje brez interneta.
          {'\n'}Strela {APP_VERSION}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

// ---------------- komponente ----------------

function CameraFeed({ onMessage }: { onMessage: (s: string) => void }) {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const h = (e: MessageEvent) => { if (typeof e.data === 'string') onMessage(e.data); };
    window.addEventListener('message', h);
    return () => window.removeEventListener('message', h);
  }, [onMessage]);

  if (Platform.OS === 'web') {
    return React.createElement('iframe', {
      srcDoc: CAMERA_HTML, allow: 'camera', title: 'kamera',
      style: { border: 0, width: '100%', height: '100%' },
    });
  }
  return (
    <WebView
      source={{ html: CAMERA_HTML, baseUrl: 'https://localhost' }}
      originWhitelist={['*']}
      javaScriptEnabled
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      mediaCapturePermissionGrantType="grant"
      scrollEnabled={false}
      onMessage={e => onMessage(e.nativeEvent.data)}
      style={s.webview}
    />
  );
}

/** mreža 8×6 čez predogled kamere; izključena polja rdeče */
function MaskGrid({ mask, editable, onToggle }: { mask: number[]; editable: boolean; onToggle: (i: number) => void }) {
  if (!editable && !mask.length) return null;
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: editable ? 'auto' : 'none' }]}>
      {Array.from({ length: GRID_H }, (_, r) => (
        <View key={r} style={s.maskRow}>
          {Array.from({ length: GRID_W }, (_, c) => {
            const i = r * GRID_W + c;
            return (
              <Pressable key={c} disabled={!editable} onPress={() => onToggle(i)}
                style={[s.maskCell, editable && s.maskCellEdit, mask.includes(i) && s.maskOn]} />
            );
          })}
        </View>
      ))}
    </View>
  );
}

function camText(cam: CamState) {
  switch (cam.state) {
    case 'on': return 'Kamera: zaznava bliska teče';
    case 'starting': return 'Kamera: zaganjam …';
    case 'error': return `Kamera: ${cam.msg ?? 'napaka'} – uporabi ⚡`;
    default: return 'Kamera: izklopljena';
  }
}

function SensorLine({ ok, text }: { ok: boolean; text: string }) {
  return (
    <Text style={[s.small, { color: ok ? C.thunder : C.dim, marginBottom: 4 }]}>{ok ? '● ' : '○ '}{text}</Text>
  );
}

function Btn({ label, onPress, style }: { label: string; onPress: () => void; style?: any }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.btn, style, pressed && s.pressed]}>
      <Text style={s.btnText}>{label}</Text>
    </Pressable>
  );
}

function Stepper({ label, value, sub, onChange }: { label: string; value: string; sub: string; onChange: (d: number) => void }) {
  return (
    <View style={s.stepRow}>
      <View style={s.flex}>
        <Text style={s.text}>{label}</Text>
        <Text style={[s.dim, s.small]}>{sub}</Text>
      </View>
      <Btn style={s.stepBtn} onPress={() => onChange(-1)} label="−" />
      <Text style={[s.text, s.stepVal]}>{value}</Text>
      <Btn style={s.stepBtn} onPress={() => onChange(1)} label="+" />
    </View>
  );
}

const LogList = memo(function LogList({ log }: { log: LogEntry[] }) {
  if (!log.length) return <Text style={[s.dim, s.logEmpty]}>Še ni meritev.</Text>;
  return (
    <View>
      {log.map((e, i) => (
        <View key={`${e.at}-${i}`} style={s.logRow}>
          <Text style={[s.dim, s.logTime]}>{new Date(e.at).toLocaleTimeString('sl-SI')}</Text>
          {e.none ? (
            <Text style={[s.dim, s.flex]}>grom ni bil zaznan</Text>
          ) : (
            <Text style={[s.text, s.logDist, s.flex]}>{fmtDist(e.dist)}</Text>
          )}
          <Text style={[s.dim, s.small]}>
            {e.none ? '' : `Δt ${e.dt.toFixed(1).replace('.', ',')} s · `}{e.manual ? 'ročno' : 'samodejno'}{!e.none && e.ambiguous ? ' · ⚠' : ''}
          </Text>
        </View>
      ))}
    </View>
  );
});

function Chart({ det, now, cfg }: { det: StrikeDetector; now: number; cfg: DetectorConfig }) {
  const [W, setW] = useState(300);
  const H = 200;
  const x = (t: number) => W - ((now - t) / HIST_MS) * W;

  // svetloba – zgornji del
  const lumTop = 4, lumH = H * 0.4;
  let lumMax = Math.max(cfg.flashThr * 2, 10);
  for (const l of det.lum) if (l.s > lumMax) lumMax = l.s;
  const ly = (v: number) => lumTop + lumH - (Math.max(v, 0) / lumMax) * lumH;
  const lumPts = det.lum.map(l => `${x(l.t).toFixed(1)},${ly(l.s).toFixed(1)}`).join(' ');

  // zvok – spodnji del, samodejno merilo, največ ena točka na piksel
  const audTop = H * 0.5, audH = H * 0.42;
  let lo = Infinity, hi = -Infinity;
  for (const a of det.aud) { if (a.db < lo) lo = a.db; if (a.db > hi) hi = a.db; }
  if (!isFinite(lo)) { lo = -80; hi = -20; }
  lo -= 3; hi = Math.max(hi, lo + 30) + 3;
  const ay = (db: number) => audTop + audH - ((db - lo) / (hi - lo)) * audH;
  const stride = Math.max(1, Math.ceil(det.aud.length / W));
  const audPts: string[] = [];
  for (let i = 0; i < det.aud.length; i += stride) {
    let m = det.aud[i];
    for (let j = i + 1; j < Math.min(i + stride, det.aud.length); j++) if (det.aud[j].db > m.db) m = det.aud[j];
    audPts.push(`${x(m.t).toFixed(1)},${ay(m.db).toFixed(1)}`);
  }

  const p = det.waiting();
  const tl = det.thunderLine();
  const ft = ly(det.flashThreshold());

  return (
    <View onLayout={e => setW(Math.max(100, e.nativeEvent.layout.width))}>
      <Svg width={W} height={H}>
        {[0, 5, 10, 15].map(sec => {
          const xx = W - (sec / 15) * W;
          return (
            <React.Fragment key={sec}>
              <Line x1={xx} y1={0} x2={xx} y2={H} stroke={C.grid} strokeWidth={1} />
              <SvgText x={Math.min(xx + 3, W - 26)} y={H - 3} fill={C.dim} fontSize={10}>{`-${sec} s`}</SvgText>
            </React.Fragment>
          );
        })}
        <Line x1={0} y1={ft} x2={W} y2={ft} stroke={C.accent} strokeOpacity={0.4} strokeDasharray="4 4" />
        {det.lum.length > 1 && <Polyline points={lumPts} fill="none" stroke={C.accent} strokeWidth={1.5} />}
        {audPts.length > 1 && <Polyline points={audPts.join(' ')} fill="none" stroke={C.audio} strokeWidth={1.5} />}
        <SvgText x={3} y={audTop + 10} fill={C.dim} fontSize={10}>{`${hi.toFixed(0)} dB`}</SvgText>
        <SvgText x={3} y={audTop + audH - 2} fill={C.dim} fontSize={10}>{`${lo.toFixed(0)} dB`}</SvgText>
        {p && tl !== null && cfg.autoThunder && (
          <Line x1={Math.max(0, x(p.t))} y1={ay(tl)} x2={W} y2={ay(tl)} stroke={C.alarm} strokeDasharray="4 4" />
        )}
        {det.marks.map((m, i) => (
          <Line key={i} x1={x(m.t)} y1={0} x2={x(m.t)} y2={H - 14}
            stroke={m.type === 'flash' ? C.accent : m.type === 'thunder' ? C.thunder : C.dim}
            strokeDasharray={m.type === 'rejected' ? '3 3' : undefined} strokeWidth={2} />
        ))}
      </Svg>
    </View>
  );
}

// ---------------- splet: mikrofon prek getUserMedia ----------------

async function startWebMic(onData: (d: Float32Array, sr: number, ch: number) => void): Promise<() => void> {
  const g = globalThis as any;
  if (!g.navigator?.mediaDevices?.getUserMedia) throw new Error('mikrofon ni na voljo');
  const ms = await g.navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const ctx = new g.AudioContext();
  const src = ctx.createMediaStreamSource(ms);
  const proc = ctx.createScriptProcessor(2048, 1, 1);
  proc.onaudioprocess = (e: any) => onData(new Float32Array(e.inputBuffer.getChannelData(0)), ctx.sampleRate, 1);
  src.connect(proc);
  proc.connect(ctx.destination); // izhod ostane tih (ne pišemo vanj)
  await ctx.resume();
  return () => {
    proc.disconnect();
    src.disconnect();
    ms.getTracks().forEach((t: any) => t.stop());
    ctx.close();
  };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  scroll: { padding: 12, paddingBottom: 40, maxWidth: 720, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, gap: 8 },
  logo: { width: LOGO_W, height: LOGO_W / 8.68, marginBottom: 6 },
  h1: { color: C.text, fontSize: 20, fontWeight: '700' },
  h2: { color: C.text, fontSize: 16, fontWeight: '600' },
  pill: { color: C.dim, backgroundColor: C.card, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 99, fontSize: 12, overflow: 'hidden' },
  pillOn: { color: C.thunder, backgroundColor: C.okBg },
  pillWait: { color: C.accent, backgroundColor: C.waitBg },
  card: { backgroundColor: C.card, borderRadius: 14, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: C.border },
  readout: { alignItems: 'center', paddingVertical: 18 },
  readoutFlash: { backgroundColor: '#fff3c4' },
  big: { color: C.text, fontSize: 52, fontWeight: '700', fontVariant: ['tabular-nums'], marginVertical: 2 },
  dark: { color: '#111' },
  text: { color: C.text, fontSize: 15 },
  dim: { color: C.dim, fontSize: 14 },
  small: { fontSize: 12 },
  center: { textAlign: 'center' },
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  btn: { backgroundColor: C.btn, borderRadius: 10, paddingVertical: 14, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center' },
  btnText: { color: C.text, fontSize: 16, fontWeight: '600' },
  btnMain: { flex: 2 },
  btnStart: { backgroundColor: C.primary },
  btnStop: { backgroundColor: C.stop },
  btnSmall: { flex: 1 },
  btnTiny: { paddingVertical: 6, paddingHorizontal: 10 },
  pressed: { opacity: 0.7 },
  camRow: { flexDirection: 'row', gap: 10, marginBottom: 8 },
  camCol: { flexDirection: 'column' },
  camBox: { borderRadius: 8, overflow: 'hidden', backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  webview: { flex: 1, alignSelf: 'stretch', backgroundColor: '#000' },
  maskRow: { flex: 1, flexDirection: 'row' },
  maskCell: { flex: 1 },
  maskCellEdit: { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.35)' },
  maskOn: { backgroundColor: 'rgba(255,60,50,0.45)' },
  maskHelp: { marginVertical: 8, lineHeight: 17 },
  maskBtn: { alignSelf: 'flex-start', marginTop: 6 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 4 },
  settings: { gap: 14 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepBtn: { width: 44, paddingVertical: 8 },
  stepVal: { minWidth: 64, textAlign: 'center', fontWeight: '600' },
  logHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  logEmpty: { paddingVertical: 6 },
  logRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, borderTopWidth: 1, borderTopColor: C.border },
  logTime: { fontVariant: ['tabular-nums'], fontSize: 13 },
  logDist: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  hint: { marginTop: 6, lineHeight: 18 },
});

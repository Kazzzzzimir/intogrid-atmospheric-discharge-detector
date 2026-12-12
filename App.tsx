import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Appearance, Image, Modal, PermissionsAndroid, Platform, Pressable, ScrollView, StyleSheet, Switch, Text,
  useWindowDimensions, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useKeepAwake } from 'expo-keep-awake';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Svg, { Line, Polyline, Text as SvgText } from 'react-native-svg';
import { WebView } from 'react-native-webview';
import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioStream, type AudioStreamBuffer } from 'expo-audio';
import { MagnetometerUncalibrated } from 'expo-sensors';
import {
  AREA_STEPS, BandRms, ClockMap, DEFAULT_CONFIG, HIST_MS, StrikeDetector, soundSpeed,
  type DetectorConfig, type Measurement, type Trace,
} from './src/detector';
import { CAMERA_HTML, GRID_H, GRID_W } from './src/cameraHtml';
import { AUTO_TEMP_KEY, AUTO_TEMP_REFRESH_MS, AUTO_TEMP_STALE_MS, fetchAutoTemp, fmtAge, fmtTemp, type AutoTemp } from './src/temperature';
import { dayKey, loadIndex, readTrace, recKey, saveIndex, writeTrace, type StrikeRecord } from './src/events';
import { deviceLang, I18nContext, isTKey, makeI18n, useI18n, type I18n, type Lang } from './src/i18n';
import { Sim } from './src/sim';
import { PagerBar, recordWindowStyle, SwipePages } from './src/swipe';

const APP_VERSION = '1.0.0';
const CFG_KEY = 'strela-cfg';
const THEME_KEY = 'theme';
const LANG_KEY = 'lang';
/** osveževanje zaslona, ms */
const UI_MS = 100;
/** poudarek zaslona ob blisku, ms */
const FLASH_HL_MS = 700;
/** obvestilo o zavrnjenem blisku ostane vidno, ms */
const REJECT_SHOW_MS = 4000;
const AREA_LABEL: Record<number, string> = { 0.125: '⅛', 0.25: '¼', 0.5: '½' };
/** predogled kamere, širina v pt */
const CAM_W = 112;
/** arhiv: toliko vrstic naenkrat */
const ARCHIVE_PAGE = 100;
/** logotip Intogrid, razmerje 8,68 : 1 kot v ostalih aplikacijah */
const LOGO_W = 170;
const LOGO = {
  dark: require('./assets/intogrid-logo-white.png'),
  light: require('./assets/intogrid-logo-dark.png'),
};

type Theme = 'dark' | 'light';
const DARK = {
  bg: '#0b0d10',
  card: '#15181d',
  border: '#262b33',
  text: '#e8eaed',
  dim: '#8a929c',
  grid: '#2a3038',
  accent: '#ffd24a',
  audio: '#4fa3ff',
  mag: '#c38bff',
  thunder: '#4cd964',
  alarm: '#ff5a52',
  btn: '#262b33',
  primary: '#2f6fff',
  stop: '#8a2b2b',
  okBg: '#12301c',
  waitBg: '#3a3312',
  segBg: '#0f1215',
  segOn: '#3a414b',
  flashBg: '#fff3c4',
};
type Palette = typeof DARK;
const LIGHT: Palette = {
  bg: '#f2f3f5',
  card: '#ffffff',
  border: '#d8dce2',
  text: '#15181d',
  dim: '#5f6773',
  grid: '#e2e5ea',
  accent: '#c99700',
  audio: '#1f6feb',
  mag: '#8a3ffc',
  thunder: '#1f9d48',
  alarm: '#c8322b',
  btn: '#e4e7ec',
  primary: '#2f6fff',
  stop: '#c8322b',
  okBg: '#e3f5e8',
  waitBg: '#fff4cc',
  segBg: '#e9ebef',
  segOn: '#ffffff',
  flashBg: '#fff3c4',
};
/** Trenutna paleta (zamenja se ob preklopu teme, nato se slogi zgradijo znova). */
const C: Palette = { ...DARK };

type CamState = { state: 'off' | 'starting' | 'on' | 'error'; msg?: string };
/** nastavitve zaslona: detektor + način temperature (tempC je ročna vrednost) + magnetometer */
type AppConfig = DetectorConfig & { tempAuto: boolean; magOn: boolean };
const DEFAULT_APP_CONFIG: AppConfig = { ...DEFAULT_CONFIG, tempAuto: true, magOn: true };

export default function App() {
  const [theme, setThemeState] = useState<Theme>(Appearance.getColorScheme() === 'light' ? 'light' : 'dark');
  const [lang, setLangState] = useState<Lang>(deviceLang());
  // paleta in slogi se zamenjata pred izrisom
  Object.assign(C, theme === 'light' ? LIGHT : DARK);
  s = useMemo(() => makeStyles(), [theme]);

  useEffect(() => {
    AsyncStorage.getItem(THEME_KEY).then(v => { if (v === 'dark' || v === 'light') setThemeState(v); }).catch(() => {});
    AsyncStorage.getItem(LANG_KEY).then(v => { if (v === 'sl' || v === 'en') setLangState(v); }).catch(() => {});
  }, []);
  const setTheme = (th: Theme) => {
    setThemeState(th);
    AsyncStorage.setItem(THEME_KEY, th).catch(() => {});
  };
  const setLang = (l: Lang) => {
    setLangState(l);
    AsyncStorage.setItem(LANG_KEY, l).catch(() => {});
  };
  const i18n = useMemo(() => makeI18n(lang), [lang]);

  return (
    <SafeAreaProvider>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <I18nContext.Provider value={i18n}>
        <Main theme={theme} setTheme={setTheme} setLang={setLang} />
      </I18nContext.Provider>
    </SafeAreaProvider>
  );
}

function KeepAwake() {
  useKeepAwake();
  return null;
}

function Main({ theme, setTheme, setLang }: { theme: Theme; setTheme: (t: Theme) => void; setLang: (l: Lang) => void }) {
  const i18n = useI18n();
  const { lang, t, fmt } = i18n;
  const det = useRef(new StrikeDetector(DEFAULT_CONFIG)).current;
  const sim = useRef(new Sim(det)).current;
  const band = useRef<BandRms | null>(null);
  const clock = useRef(new ClockMap()).current;
  const webMicStop = useRef<(() => void) | null>(null);
  const { width: winW } = useWindowDimensions();

  const [cfg, setCfg] = useState<AppConfig>(DEFAULT_APP_CONFIG);
  const [loaded, setLoaded] = useState(false);
  /** zadnja samodejno pridobljena temperatura (shranjena, deluje tudi brez interneta) */
  const [autoTemp, setAutoTemp] = useState<AutoTemp | null>(null);
  const [tempBusy, setTempBusy] = useState(false);
  const [tempErr, setTempErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [cam, setCam] = useState<CamState>({ state: 'off' });
  /** varnostno opozorilo ob vsakem zagonu (meritev medtem že teče) */
  const [showSafety, setShowSafety] = useState(true);
  const [micErr, setMicErr] = useState<string | null>(null);
  const [magState, setMagState] = useState<'off' | 'on' | 'none'>('off');
  const [records, setRecords] = useState<StrikeRecord[]>([]);
  const [last, setLast] = useState<Measurement | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [listTab, setListTab] = useState<'log' | 'archive'>('log');
  const [archiveLimit, setArchiveLimit] = useState(ARCHIVE_PAGE);
  const [openRec, setOpenRec] = useState<StrikeRecord | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [, setTick] = useState(0);
  /** višina/širina slike kamere */
  const [aspect, setAspect] = useState(0.75);
  const [editMask, setEditMask] = useState(false);
  const [maskMsg, setMaskMsg] = useState<string | null>(null);
  const [cardW, setCardW] = useState(320);

  const tr = (msg: string | null) => (msg && isTKey(msg) ? t(msg) : msg ?? '');
  // stalne funkcije (useCallback), da se okno dogodka ob osveževanju zaslona (100 ms) ne izriše znova
  const fmtD = useCallback((m: number | undefined) =>
    m === undefined || !isFinite(m) ? '– km' : m < 1000 ? `${Math.round(m / 10) * 10} m` : `${fmt(m / 1000, m < 10000 ? 2 : 1)} km`, [fmt]);
  const locale = lang === 'sl' ? 'sl-SI' : 'en-GB';
  const clockStr = useCallback((ms: number) => new Date(ms).toLocaleTimeString(locale), [locale]);
  const dayStr = useCallback((ms: number) =>
    new Date(ms).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' }), [locale]);
  const closeRec = useCallback(() => setOpenRec(null), []);

  // ---------- shranjevanje ----------
  useEffect(() => {
    (async () => {
      try {
        const c = await AsyncStorage.getItem(CFG_KEY);
        if (c) setCfg({ ...DEFAULT_APP_CONFIG, ...JSON.parse(c) });
        const a = await AsyncStorage.getItem(AUTO_TEMP_KEY);
        if (a) setAutoTemp(JSON.parse(a));
        setRecords(await loadIndex());
      } catch {}
      setLoaded(true);
    })();
  }, []);
  useEffect(() => {
    if (loaded) saveIndex(records);
  }, [records, loaded]);

  // temperatura za izračun: samodejna (če je podatek), sicer ročna
  const useAuto = cfg.tempAuto && autoTemp !== null;
  const tempC = useAuto ? Math.round(autoTemp.c * 10) / 10 : cfg.tempC;

  useEffect(() => {
    det.cfg = { ...cfg, tempC };
    if (loaded) AsyncStorage.setItem(CFG_KEY, JSON.stringify(cfg)).catch(() => {});
  }, [cfg, tempC, det, loaded]);

  const refreshTemp = useCallback(async () => {
    setTempBusy(true);
    try {
      const a = await fetchAutoTemp();
      setAutoTemp(a);
      setTempErr(null);
      AsyncStorage.setItem(AUTO_TEMP_KEY, JSON.stringify(a)).catch(() => {});
    } catch (e: any) {
      setTempErr(String(e?.message ?? e));
    } finally {
      setTempBusy(false);
    }
  }, []);

  // samodejno: ob odprtju, ob vklopu AVTO in nato vsakih 30 min
  const autoTempAt = autoTemp?.at ?? 0;
  const wxUpgraded = useRef(false);
  useEffect(() => {
    if (!loaded || !cfg.tempAuto) return;
    // osveži tudi, če shranjeni podatek še nima vlage/tlaka (prejšnja različica)
    const upgrade = autoTemp !== null && autoTemp.rh === undefined && !wxUpgraded.current;
    if (upgrade) wxUpgraded.current = true;
    if (Date.now() - autoTempAt > AUTO_TEMP_REFRESH_MS || upgrade) refreshTemp();
    const id = setInterval(refreshTemp, AUTO_TEMP_REFRESH_MS);
    return () => clearInterval(id);
  }, [loaded, cfg.tempAuto, autoTempAt, refreshTemp]);

  // ---------- dogodki: dnevnik in arhiv ----------
  det.onResult = e => {
    const rec: StrikeRecord = {
      key: recKey(e.at), at: e.at, day: dayKey(e.at), tempC, tempAuto: useAuto, manual: e.manual,
      flashThr: cfg.flashThr, thunderDb: cfg.thunderDb, areaFrac: cfg.areaFrac,
      ...(e.none ? { none: true } : { dt: e.dt, dist: e.dist, v: e.v, ambiguous: e.ambiguous }),
    };
    setRecords(rs => [rec, ...rs.filter(r => r.key !== rec.key)]);
    if (!e.none) setLast(e);
  };
  det.onTrace = (at, trace) => {
    const key = recKey(at);
    writeTrace(key, trace)
      .then(() => setRecords(rs => rs.map(r => (r.key === key ? { ...r, hasTrace: true, magPeak: trace.magPeak, magNoise: trace.magNoise } : r))))
      .catch(() => {});
  };
  const hideRec = (key: string) => setRecords(rs => rs.map(r => (r.key === key ? { ...r, hidden: true } : r)));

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

  // ---------- magnetometer (eksperimentalno) ----------
  useEffect(() => {
    if (!running || !cfg.magOn) { setMagState('off'); return; }
    if (Platform.OS === 'web') { setMagState('none'); return; }
    let sub: { remove: () => void } | null = null;
    let cancelled = false;
    const offs: number[] = [];
    MagnetometerUncalibrated.isAvailableAsync().then(ok => {
      if (cancelled) return;
      if (!ok) { setMagState('none'); return; }
      // kot v Zemeljskem stiku: iOS čim hitreje (~100 Hz), Android 5 ms
      MagnetometerUncalibrated.setUpdateInterval(Platform.OS === 'ios' ? 0.001 : 5);
      sub = MagnetometerUncalibrated.addListener(m => {
        // čas senzorja (s) → ms epohe: najmanjši zamik zadnjih 200 vzorcev
        offs.push(Date.now() - m.timestamp * 1000);
        if (offs.length > 200) offs.shift();
        det.magnetic(m.timestamp * 1000 + Math.min(...offs), m.x, m.y, m.z);
      });
      setMagState('on');
    }).catch(() => setMagState('none'));
    return () => { cancelled = true; sub?.remove(); };
  }, [running, cfg.magOn, det]);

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
        if (!perm.granted) throw new Error('micDenied');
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

  // meritev se začne sama ob zagonu aplikacije (ko so nastavitve naložene)
  const startRef = useRef(start);
  startRef.current = start;
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!loaded || autoStarted.current) return;
    autoStarted.current = true;
    startRef.current();
  }, [loaded]);

  // ---------- maska ----------
  const toggleCell = (i: number) =>
    setCfg(c => ({ ...c, mask: c.mask.includes(i) ? c.mask.filter(x => x !== i) : [...c.mask, i].sort((a, b) => a - b) }));
  const suggestMask = () => {
    const sug = det.suggestMask();
    if (!running || det.frameCount < 90) setMaskMsg(t('maskNeedCam'));
    else if (!sug.length) setMaskMsg(t('maskNone'));
    else {
      setCfg(c => ({ ...c, mask: Array.from(new Set([...c.mask, ...sug])).sort((a, b) => a - b) }));
      setMaskMsg(t('maskAdded', { n: sug.filter(i => !cfg.mask.includes(i)).length }));
    }
  };

  // ---------- prikaz ----------
  const now = Date.now();
  const today = dayKey(now);
  const p = det.waiting();
  const nWaiting = det.pending.filter(q => !q.result).length;
  const v = soundSpeed(tempC);
  let tempSub: string;
  if (!cfg.tempAuto) tempSub = t('tempManualSet');
  else if (autoTemp) {
    const age = now - autoTemp.at;
    tempSub = t('tempOpenMeteo', { age: fmtAge(age, i18n) }) + (age > AUTO_TEMP_STALE_MS ? t('tempStale') : '') + (tempErr ? ` · ${tr(tempErr)}` : '');
  } else tempSub = tempBusy ? t('fetching') : t('tempNone', { err: tempErr ? ` (${tr(tempErr)})` : '', t: fmtTemp(cfg.tempC, i18n) });
  const rej = det.lastReject && now - det.lastReject.t < REJECT_SHOW_MS ? det.lastReject : null;
  let label = t('lastDist'), big = '– km', sub = notice ?? t(running ? 'aimHint' : 'startHint');
  if (p) {
    const dt = (now - p.t) / 1000;
    label = p.confirmed ? t('flashWaiting') : t('flashProbe');
    big = fmtD(dt * v);
    sub = `Δt ${fmt(dt, 1)} s${nWaiting > 1 ? t('nWaiting', { n: nWaiting }) : ''}`;
  } else if (last) {
    big = fmtD(last.dist);
    sub = t('resultSub', { dt: fmt(last.dt, 1), v: last.v.toFixed(0), how: last.manual ? t('howManual') : t('howAuto') })
      + (last.ambiguous ? ` · ${t('ambiguousShort')}` : '');
  }
  if (!p && rej) sub = t('rejected', { why: t(rej.why === 'slow' ? 'rejSlow' : 'rejSteady') });
  const nRej = det.rejects.slow + det.rejects.steady;
  const camW = editMask ? Math.max(CAM_W, cardW - 26) : CAM_W;
  const camH = editMask ? Math.min(camW * aspect, 460) : clamp(CAM_W * aspect, 60, 150);
  const flashHl = now - det.lastFlashAt < FLASH_HL_MS;
  const status = p ? t('stWaiting') : running ? t('stListening') : t('stIdle');
  const camText =
    cam.state === 'on' ? t('camOn') : cam.state === 'starting' ? t('camStarting')
      : cam.state === 'error' ? t('camError', { msg: cam.msg ?? '?' }) : t('camIdle');
  const micText = !running ? t('micIdle') : micErr ? t('micError', { msg: tr(micErr) }) : t('micOn');
  const magText = magState === 'on' ? t('magOn') : magState === 'none' ? t('magNone') : t('magIdle');

  const todayRecs = useMemo(() => records.filter(r => r.day === today && !r.hidden), [records, today]);
  const listRecs = useMemo(() => (listTab === 'log' ? todayRecs : records.slice(0, archiveLimit)), [listTab, todayRecs, records, archiveLimit]);
  const howText = (r: StrikeRecord) => (r.manual ? t('howManual') : t('howAuto'));

  return (
    <SafeAreaView style={s.root} edges={['top', 'left', 'right']}>
      {running && <KeepAwake />}
      <ScrollView contentContainerStyle={s.scroll}>
        <View style={s.headRow}>
          <Image source={LOGO[theme]} style={s.logo} resizeMode="contain" accessibilityLabel="Intogrid" />
          <View style={s.headBtns}>
            <Pressable onPress={() => setTheme(theme === 'dark' ? 'light' : 'dark')} style={s.headBtn} accessibilityLabel={t('theme')}>
              <Text style={s.headBtnText}>{theme === 'dark' ? '☀' : '☾'}</Text>
            </Pressable>
            <Seg value={lang} onChange={setLang} options={[['sl', 'SL'], ['en', 'EN']]} />
          </View>
        </View>
        <View style={s.titleRow}>
          <Text style={s.h1}>⚡ {t('title')}</Text>
          <Text style={[s.pill, p ? s.pillWait : running ? s.pillOn : null]}>{status}</Text>
        </View>

        <View style={[s.card, s.readout, flashHl && s.readoutFlash]}>
          <Text style={[s.dim, flashHl && s.dark]}>{label}</Text>
          <Text style={[s.big, flashHl && s.dark]}>{big}</Text>
          <Text style={[s.dim, s.center, flashHl && s.dark]}>{sub}</Text>
          {autoTemp && (
            <View style={s.wxRow}>
              {([
                ['wxTemp', fmtTemp(autoTemp.c, i18n)],
                ['wxRh', autoTemp.rh !== undefined ? `${Math.round(autoTemp.rh)} %` : '–'],
                ['wxP', autoTemp.p !== undefined ? `${Math.round(autoTemp.p)} hPa` : '–'],
                ['wxDew', autoTemp.dew !== undefined ? fmtTemp(autoTemp.dew, i18n) : '–'],
              ] as const).map(([k, val]) => (
                <View key={k} style={s.wxCell}>
                  <Text style={[s.wxLabel, flashHl && s.dark]}>{t(k)}</Text>
                  <Text style={[s.wxVal, flashHl && s.dark]}>{val}</Text>
                </View>
              ))}
            </View>
          )}
        </View>

        <View style={s.row}>
          <Btn style={[s.btnMain, running ? s.btnStop : s.btnStart]} strong onPress={running ? stop : start}
            label={running ? t('stop') : t('start')} />
          <Btn style={s.btnSmall} onPress={() => { det.flash(Date.now(), true); setNotice(null); }} label={t('flashBtn')} />
          <Btn style={s.btnSmall} onPress={() => setNotice(det.thunder(Date.now(), true) ? null : t('needFlash'))} label={t('thunderBtn')} />
        </View>

        <View style={s.card} onLayout={e => setCardW(e.nativeEvent.layout.width)}>
          <View style={[s.camRow, editMask && s.camCol]}>
            <View style={[s.camBox, { width: camW, height: camH }]}>
              {running ? <CameraFeed onMessage={onCamMsg} /> : <Text style={[s.dimFixed, s.small, s.center]}>{t('camOffBox')}</Text>}
              <MaskGrid mask={cfg.mask} editable={editMask} onToggle={toggleCell} />
            </View>
            {editMask ? (
              <View>
                <Text style={[s.dim, s.small, s.maskHelp]}>
                  {t('maskHelp')}
                  {maskMsg ? `\n${maskMsg}` : ''}
                </Text>
                <View style={s.row}>
                  <Btn style={s.btnSmall} onPress={suggestMask} label={t('maskSuggest')} />
                  <Btn style={s.btnSmall} onPress={() => { setCfg(c => ({ ...c, mask: [] })); setMaskMsg(null); }} label={t('maskClear')} />
                  <Btn style={[s.btnSmall, s.btnStart]} strong onPress={() => { setEditMask(false); setMaskMsg(null); }} label={t('done')} />
                </View>
              </View>
            ) : (
              <View style={s.flex}>
                <SensorLine ok={cam.state === 'on'} text={camText} />
                <SensorLine ok={running && !micErr} text={micText} />
                {cfg.magOn && <SensorLine ok={magState === 'on'} text={magText} />}
                <Text style={[s.dim, s.small]}>
                  {t('soundInfo', { v: v.toFixed(0), t: fmtTemp(tempC, i18n), src: useAuto ? t('srcAuto') : t('srcMan') })}
                </Text>
                {nRej > 0 && <Text style={[s.dim, s.small]}>{t('rejCount', { n: nRej, s: det.rejects.slow, p: det.rejects.steady })}</Text>}
                <Btn style={[s.btnTiny, s.maskBtn]} onPress={() => setEditMask(true)}
                  label={`${t('mask')}${cfg.mask.length ? ` (${cfg.mask.length})` : ''}`} />
              </View>
            )}
          </View>
          <LiveChart det={det} now={now} cfg={cfg} showMag={cfg.magOn} />
          <View style={s.legend}>
            <Text style={[s.small, { color: C.accent }]}>{t('legLight')}</Text>
            <Text style={[s.small, { color: C.audio }]}>{t('legSound')}</Text>
            <Text style={[s.small, { color: C.alarm }]}>{t('legThr')}</Text>
            <Text style={[s.small, { color: C.thunder }]}>{t('legThunder')}</Text>
            {cfg.magOn && <Text style={[s.small, { color: C.mag }]}>{t('legMag')}</Text>}
          </View>
        </View>

        <Pressable style={s.card} onPress={() => setShowSettings(x => !x)}>
          <Text style={s.dim}>{showSettings ? '▾' : '▸'} {t('settings')}</Text>
        </Pressable>
        {showSettings && (
          <View style={[s.card, s.settings]}>
            <View style={s.stepRow}>
              <View style={s.flex}>
                <Text style={s.text}>{t('temp')}</Text>
                <Text style={[s.dim, s.small]}>{t('tempSpeed', { t: fmtTemp(tempC, i18n), v: v.toFixed(0) })}</Text>
              </View>
              <Seg value={cfg.tempAuto ? 'auto' : 'man'} onChange={x => setCfg(c => ({ ...c, tempAuto: x === 'auto' }))}
                options={[['auto', t('auto')], ['man', t('man')]]} />
            </View>
            {cfg.tempAuto ? (
              <View style={s.stepRow}>
                <View style={s.flex}>
                  <Text style={s.text}>{autoTemp ? fmtTemp(autoTemp.c, i18n) : '–'}</Text>
                  <Text style={[s.dim, s.small]}>{tempSub}</Text>
                </View>
                <Btn style={s.btnTiny} onPress={refreshTemp} label={tempBusy ? '…' : t('refresh')} />
              </View>
            ) : (
              <Stepper label={t('tempManual')} value={fmtTemp(cfg.tempC, i18n)} sub={t('tempManualSub')}
                onChange={d => setCfg(c => ({ ...c, tempC: clamp(c.tempC + d, -20, 45) }))} />
            )}
            <Stepper label={t('flashThr')} value={`${cfg.flashThr}`} sub={t('flashThrSub')}
              onChange={d => setCfg(c => ({ ...c, flashThr: clamp(c.flashThr + d, 3, 40) }))} />
            <Stepper label={t('area')} value={AREA_LABEL[cfg.areaFrac] ?? `${cfg.areaFrac}`} sub={t('areaSub')}
              onChange={d => setCfg(c => {
                const i = clamp(AREA_STEPS.indexOf(c.areaFrac) + d, 0, AREA_STEPS.length - 1);
                return { ...c, areaFrac: AREA_STEPS[i < 0 ? 1 : i] };
              })} />
            <Stepper label={t('thunderThr')} value={`${cfg.thunderDb} dB`} sub={t('thunderThrSub')}
              onChange={d => setCfg(c => ({ ...c, thunderDb: clamp(c.thunderDb + d, 4, 25) }))} />
            <SwitchRow label={t('autoThunder')} sub={t('autoThunderSub')} value={cfg.autoThunder}
              onChange={x => setCfg(c => ({ ...c, autoThunder: x }))} />
            <SwitchRow label={t('magSetting')} sub={t('magSettingSub')} value={cfg.magOn}
              onChange={x => setCfg(c => ({ ...c, magOn: x }))} />
          </View>
        )}

        <View style={s.card}>
          <View style={s.logHead}>
            <Seg value={listTab} onChange={setListTab}
              options={[['log', `${t('log')} (${todayRecs.length})`], ['archive', `${t('archive')} (${records.length})`]]} />
            {listTab === 'log' && todayRecs.length > 0 && (
              <Btn style={s.btnTiny} onPress={() => setRecords(rs => rs.map(r => (r.day === today ? { ...r, hidden: true } : r)))} label={t('clearToday')} />
            )}
          </View>
          {listRecs.length === 0 && <Text style={[s.dim, s.logEmpty]}>{t(listTab === 'log' ? 'logEmpty' : 'archiveEmpty')}</Text>}
          {listRecs.map((r, i) => {
            const newDay = listTab === 'archive' && (i === 0 || listRecs[i - 1].day !== r.day);
            return (
              <React.Fragment key={r.key}>
                {newDay && <Text style={s.dayHead}>{dayStr(r.at)}</Text>}
                <Pressable onPress={() => setOpenRec(r)} style={({ pressed }) => [s.logRow, pressed && s.pressed]}>
                  <Text style={[s.dim, s.logTime]}>{clockStr(r.at)}</Text>
                  <View style={s.flex}>
                    {r.none ? <Text style={s.dim}>{t('noThunder')}</Text> : <Text style={[s.text, s.logDist]}>{fmtD(r.dist)}</Text>}
                    <Text style={[s.dim, s.small]}>
                      {r.none ? '' : `Δt ${fmt(r.dt ?? 0, 1)} s · `}{howText(r)}{r.ambiguous ? ' · ⚠' : ''}
                      {r.magPeak != null && r.magNoise != null && r.magPeak > 4 * r.magNoise ? ' · ⚡B' : ''}
                      {listTab === 'archive' && r.hidden ? ` · ${t('removed')}` : ''}
                    </Text>
                  </View>
                  {r.hasTrace && <Text style={[s.dim, s.small]}>〰</Text>}
                  {listTab === 'log' && (
                    <Pressable onPress={() => hideRec(r.key)} hitSlop={10} style={s.delBtn} accessibilityLabel={t('removeFromLog')}>
                      <Text style={s.delText}>✕</Text>
                    </Pressable>
                  )}
                </Pressable>
              </React.Fragment>
            );
          })}
          {listTab === 'archive' && records.length > archiveLimit && (
            <Btn style={[s.btnTiny, s.moreBtn]} onPress={() => setArchiveLimit(n => n + ARCHIVE_PAGE)} label={t('more')} />
          )}
        </View>

        <Pressable onPress={() => setShowSafety(true)} style={({ pressed }) => [s.safetyLink, pressed && s.pressed]}>
          <Text style={s.safetyLinkText}>{t('safetyTitle')}</Text>
        </Pressable>
        <Text style={[s.dim, s.small, s.hint]}>
          {t('hint')}
          {'\n'}{t('version', { v: APP_VERSION })}
        </Text>
      </ScrollView>

      <Modal visible={showSafety} transparent animationType="fade" onRequestClose={() => setShowSafety(false)}
        supportedOrientations={['portrait', 'landscape']}>
        <View style={s.modalBack}>
          <View style={s.modalCard}>
            <ScrollView>
              <Text style={[s.h2, { color: C.alarm }]}>{t('safetyTitle')}</Text>
              {(['safety1', 'safety2', 'safety3', 'safety4', 'safety5'] as const).map(k => (
                <Text key={k} style={[s.text, s.safetyItem]}>• {t(k)}</Text>
              ))}
              <Text style={[s.dim, s.small, s.safetyItem]}>{t('safetyNote')}</Text>
              <View style={s.mt} />
              <Btn style={s.btnStart} strong onPress={() => setShowSafety(false)} label={t('safetyOk')} />
            </ScrollView>
          </View>
        </View>
      </Modal>

      <EventModal rec={openRec} records={records} list={listRecs} onClose={closeRec} onOpen={setOpenRec}
        fmtD={fmtD} clockStr={clockStr} dayStr={dayStr} />
    </SafeAreaView>
  );
}

// ---------------- okno dogodka z oscilogramom ----------------

type EventProps = {
  records: StrikeRecord[]; onClose: () => void; onOpen: (r: StrikeRecord) => void;
  fmtD: (m?: number) => string; clockStr: (ms: number) => string; dayStr: (ms: number) => string;
};

const EventModal = React.memo(function EventModal({ rec, list, ...rest }: EventProps & { rec: StrikeRecord | null; list: StrikeRecord[] }) {
  const { t } = useI18n();
  const { height: winH } = useWindowDimensions();
  if (!rec) return null;
  // listanje s potegom levo/desno po zapisih v vrstnem redu seznama (poteg levo = naslednji);
  // dogodek, ki ga v seznamu ni (npr. odprt med »drugimi dogodki«), se prikaže sam
  const idx = list.findIndex(r => r.key === rec.key);
  const pages = idx >= 0 ? list : [rec];

  return (
    <Modal visible transparent animationType="fade" onRequestClose={rest.onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={[s.modalBack, { padding: 16 }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={rest.onClose} />
        {/* okno je vedno enako veliko (skupno vsem Intogrid aplikacijam); »Zapri« je vedno spodaj */}
        <View style={[s.modalCard, recordWindowStyle(winH)]}>
          <SwipePages
            key={idx >= 0 ? 'list' : rec.key}
            items={pages}
            index={Math.max(idx, 0)}
            onIndex={i => rest.onOpen(pages[i])}
            keyOf={r => r.key}
            renderPage={(r, i, pageW) => (
              <EventPage {...rest} rec={r} width={pageW} index={idx >= 0 ? i : -1} count={pages.length}
                onPrev={idx >= 0 && i > 0 ? () => rest.onOpen(pages[i - 1]) : undefined}
                onNext={idx >= 0 && i < pages.length - 1 ? () => rest.onOpen(pages[i + 1]) : undefined} />
            )}
          />
          <View style={s.mt} />
          <Btn onPress={rest.onClose} label={t('close')} />
        </View>
      </View>
    </Modal>
  );
});

/** ena stran okna dogodka; oscilogram naloži sama */
function EventPage({ rec, records, onOpen, width, fmtD, clockStr, dayStr, index, count, onPrev, onNext }: EventProps & {
  rec: StrikeRecord; width: number; index: number; count: number; onPrev?: () => void; onNext?: () => void;
}) {
  const i18n = useI18n();
  const { t, fmt } = i18n;
  const [trace, setTrace] = useState<Trace | null | 'loading'>(rec.hasTrace ? 'loading' : null);
  const { key, hasTrace } = rec;
  useEffect(() => {
    if (!hasTrace) return;
    let alive = true;
    readTrace(key).then(v => { if (alive) setTrace(v); });
    return () => { alive = false; };
  }, [key, hasTrace]);

  const tr = trace && trace !== 'loading' ? trace : null;
  const tEnd = tr ? Math.max(...tr.aud.map(a => a[0]), 0) : (rec.dt ?? 0) + 3;
  const others = records.filter(r => r.key !== rec.key && (r.at - rec.at) / 1000 >= -2 && (r.at - rec.at) / 1000 <= tEnd);

  return (
          // brez navpičnega odboja: stran se premika le levo-desno
          <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator bounces={false} alwaysBounceVertical={false} overScrollMode="never">
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={s.h2}>{rec.none ? t('eventNone') : t('eventTitle')}</Text>
              <PagerBar index={index} count={count} onPrev={onPrev} onNext={onNext} color={C.text} dim={C.dim} />
            </View>
            <Text style={[s.dim, s.small]}>{dayStr(rec.at)} · {clockStr(rec.at)}</Text>
            {!rec.none && (
              <View style={s.metrics}>
                <Metric label={t('distance')} value={fmtD(rec.dist)} big />
                <Metric label={t('delay')} value={`${fmt(rec.dt ?? 0, 2)} s`} />
                <Metric label={t('speed')} value={`${(rec.v ?? 0).toFixed(0)} m/s`}
                  sub={`${fmtTemp(rec.tempC, i18n)} (${rec.tempAuto ? t('srcAuto') : t('srcMan')})`} />
                <Metric label={t('method')} value={rec.manual ? t('howManual') : t('howAuto')} />
              </View>
            )}
            {rec.ambiguous && <Text style={s.warn}>{t('ambiguousNote')}</Text>}

            {trace === 'loading' && <Text style={[s.dim, s.mt]}>{t('loading')}</Text>}
            {!rec.hasTrace && <Text style={[s.dim, s.small, s.mt]}>{t('noTrace')}</Text>}
            {tr && (
              <>
                <Text style={s.section}>{t('overview')}</Text>
                <TracePlot tr={tr} width={width} height={220} />
                {tr.thunderT !== null && tr.onset.length > 1 && (
                  <>
                    <Text style={s.section}>{t('onsetZoom')}</Text>
                    <OnsetPlot tr={tr} width={width} height={120} />
                  </>
                )}
                <Text style={[s.dim, s.small, s.mt]}>
                  {tr.magPeak != null && tr.magNoise != null
                    ? t('magResult', { p: fmt(tr.magPeak, 2), n: fmt(tr.magNoise, 2) })
                    : t('magNoData')}
                </Text>
              </>
            )}

            {others.length > 0 && (
              <>
                <Text style={s.section}>{t('otherEvents')}</Text>
                {others.map(r => (
                  <Pressable key={r.key} onPress={() => onOpen(r)} style={({ pressed }) => [s.logRow, pressed && s.pressed]}>
                    <Text style={[s.dim, s.logTime]}>{clockStr(r.at)}</Text>
                    <Text style={[s.text, s.flex]}>{r.none ? t('noThunder') : fmtD(r.dist)}</Text>
                  </Pressable>
                ))}
              </>
            )}
            <View style={{ height: 8 }} />
          </ScrollView>
  );
}

function Metric({ label, value, sub, big }: { label: string; value: string; sub?: string; big?: boolean }) {
  return (
    <View style={s.metric}>
      <Text style={[s.dim, s.small]}>{label}</Text>
      <Text style={[s.text, big ? s.metricBig : s.metricVal]}>{value}</Text>
      {sub ? <Text style={[s.dim, s.small]}>{sub}</Text> : null}
    </View>
  );
}

/** celoten dogodek: svetloba (zgoraj), magnetometer (sredina), zvok (spodaj); 0 s = blisk */
function TracePlot({ tr, width: W, height: H }: { tr: Trace; width: number; height: number }) {
  const { fmt } = useI18n();
  const t0 = Math.min(tr.aud[0]?.[0] ?? -2, tr.lum[0]?.[0] ?? -2);
  const t1 = Math.max(tr.aud[tr.aud.length - 1]?.[0] ?? 1, tr.lum[tr.lum.length - 1]?.[0] ?? 1, (tr.thunderT ?? 0) + 0.5);
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const hasMag = tr.mag.length > 1;
  const bands = hasMag ? { lum: [4, 0.28], mag: [0.33, 0.16], aud: [0.53, 0.38] } : { lum: [4, 0.36], mag: [0, 0], aud: [0.44, 0.47] };

  const lumTop = bands.lum[0], lumH = H * bands.lum[1];
  const lumMax = Math.max(tr.flashThr * 1.5, ...tr.lum.map(l => l[1]), 5);
  const ly = (v: number) => lumTop + lumH - (Math.max(v, 0) / lumMax) * lumH;

  const audTop = H * bands.aud[0], audH = H * bands.aud[1];
  const thr = tr.floor !== null ? tr.floor + tr.thunderDb : null;
  let lo = Math.min(...tr.aud.map(a => a[1])), hi = Math.max(...tr.aud.map(a => a[1]), thr ?? -Infinity);
  if (!isFinite(lo)) { lo = -80; hi = -20; }
  lo -= 3; hi = Math.max(hi, lo + 30) + 3;
  const ay = (db: number) => audTop + audH - ((db - lo) / (hi - lo)) * audH;

  const magTop = H * bands.mag[0], magH = H * bands.mag[1];
  const mMax = Math.max(0.5, ...tr.mag.map(m => Math.abs(m[1])));
  const my = (b: number) => magTop + magH - (Math.abs(b) / mMax) * magH;

  const pts = (arr: [number, number][], fy: (v: number) => number) => arr.map(([t, v]) => `${x(t).toFixed(1)},${fy(v).toFixed(1)}`).join(' ');
  const ticks: number[] = [];
  const step = t1 - t0 > 30 ? 10 : t1 - t0 > 12 ? 5 : 1;
  for (let k = Math.ceil(t0 / step) * step; k <= t1; k += step) ticks.push(k);

  return (
    <Svg width={W} height={H}>
      {ticks.map(k => (
        <React.Fragment key={k}>
          <Line x1={x(k)} y1={0} x2={x(k)} y2={H} stroke={C.grid} strokeWidth={1} />
          <SvgText x={Math.min(x(k) + 2, W - 24)} y={H - 2} fill={C.dim} fontSize={10}>{`${k} s`}</SvgText>
        </React.Fragment>
      ))}
      <Line x1={0} y1={ly(tr.flashThr)} x2={W} y2={ly(tr.flashThr)} stroke={C.accent} strokeOpacity={0.4} strokeDasharray="4 4" />
      {tr.lum.length > 1 && <Polyline points={pts(tr.lum, ly)} fill="none" stroke={C.accent} strokeWidth={1.5} />}
      {hasMag && (
        <>
          <Line x1={0} y1={my(0)} x2={W} y2={my(0)} stroke={C.grid} strokeWidth={1} />
          <Polyline points={pts(tr.mag, my)} fill="none" stroke={C.mag} strokeWidth={1.2} />
          <SvgText x={3} y={magTop + 9} fill={C.dim} fontSize={9}>{`${fmt(mMax, 2)} µT`}</SvgText>
        </>
      )}
      {tr.aud.length > 1 && <Polyline points={pts(tr.aud, ay)} fill="none" stroke={C.audio} strokeWidth={1.2} />}
      <SvgText x={3} y={audTop + 10} fill={C.dim} fontSize={10}>{`${hi.toFixed(0)} dB`}</SvgText>
      <SvgText x={3} y={audTop + audH - 2} fill={C.dim} fontSize={10}>{`${lo.toFixed(0)} dB`}</SvgText>
      {thr !== null && <Line x1={x(0)} y1={ay(thr)} x2={W} y2={ay(thr)} stroke={C.alarm} strokeDasharray="4 4" />}
      <Line x1={x(0)} y1={0} x2={x(0)} y2={H - 12} stroke={C.accent} strokeWidth={2} />
      {tr.thunderT !== null && <Line x1={x(tr.thunderT)} y1={0} x2={x(tr.thunderT)} y2={H - 12} stroke={C.thunder} strokeWidth={2} />}
    </Svg>
  );
}

/** začetek groma v polni ločljivosti (10 ms) s pragom */
function OnsetPlot({ tr, width: W, height: H }: { tr: Trace; width: number; height: number }) {
  const { fmt } = useI18n();
  const on = tr.onset;
  const tc = tr.thunderT ?? 0;
  const t0 = on[0][0], t1 = on[on.length - 1][0];
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const thr = tr.floor !== null ? tr.floor + tr.thunderDb : null;
  let lo = Math.min(...on.map(a => a[1])), hi = Math.max(...on.map(a => a[1]), thr ?? -Infinity);
  lo -= 3; hi = Math.max(hi, lo + 20) + 3;
  const ay = (db: number) => 4 + (H - 20) - ((db - lo) / (hi - lo)) * (H - 20);
  return (
    <Svg width={W} height={H}>
      {[-1, 0, 1].map(k => (
        <React.Fragment key={k}>
          <Line x1={x(tc + k)} y1={0} x2={x(tc + k)} y2={H} stroke={C.grid} strokeWidth={1} />
          <SvgText x={Math.min(x(tc + k) + 2, W - 40)} y={H - 2} fill={C.dim} fontSize={10}>{`${fmt(tc + k, 2)} s`}</SvgText>
        </React.Fragment>
      ))}
      <Polyline points={on.map(([t, v]) => `${x(t).toFixed(1)},${ay(v).toFixed(1)}`).join(' ')} fill="none" stroke={C.audio} strokeWidth={1.2} />
      {thr !== null && <Line x1={0} y1={ay(thr)} x2={W} y2={ay(thr)} stroke={C.alarm} strokeDasharray="4 4" />}
      <Line x1={x(tc)} y1={0} x2={x(tc)} y2={H - 12} stroke={C.thunder} strokeWidth={2} />
      <SvgText x={3} y={12} fill={C.dim} fontSize={10}>{`${hi.toFixed(0)} dB`}</SvgText>
    </Svg>
  );
}

// ---------------- živi graf ----------------

function LiveChart({ det, now, cfg, showMag }: { det: StrikeDetector; now: number; cfg: DetectorConfig; showMag: boolean }) {
  const { fmt } = useI18n();
  const [W, setW] = useState(300);
  const H = showMag ? 230 : 200;
  const x = (t: number) => W - ((now - t) / HIST_MS) * W;
  const bands = showMag ? { lum: [4, 0.3], mag: [0.34, 0.14], aud: [0.52, 0.4] } : { lum: [4, 0.4], mag: [0, 0], aud: [0.5, 0.42] };

  // svetloba
  const lumTop = bands.lum[0], lumH = H * bands.lum[1];
  let lumMax = Math.max(cfg.flashThr * 2, 10);
  for (const l of det.lum) if (l.s > lumMax) lumMax = l.s;
  const ly = (v: number) => lumTop + lumH - (Math.max(v, 0) / lumMax) * lumH;
  const lumPts = det.lum.map(l => `${x(l.t).toFixed(1)},${ly(l.s).toFixed(1)}`).join(' ');

  // magnetometer (eksperimentalno): velikost odklona vektorja B, merilo 0…max
  const magTop = H * bands.mag[0], magH = H * bands.mag[1];
  let mMax = 0.5;
  for (const m of det.mag) if (Math.abs(m.b) > mMax) mMax = Math.abs(m.b);
  const my = (b: number) => magTop + magH - (Math.abs(b) / mMax) * magH;
  const mStride = Math.max(1, Math.ceil(det.mag.length / W));
  const magPts: string[] = [];
  for (let i = 0; i < det.mag.length; i += mStride) {
    let m = det.mag[i];
    for (let j = i + 1; j < Math.min(i + mStride, det.mag.length); j++) if (Math.abs(det.mag[j].b) > Math.abs(m.b)) m = det.mag[j];
    magPts.push(`${x(m.t).toFixed(1)},${my(m.b).toFixed(1)}`);
  }

  // zvok – samodejno merilo, največ ena točka na piksel
  const audTop = H * bands.aud[0], audH = H * bands.aud[1];
  const tl = det.thunderLine();
  let lo = Infinity, hi = -Infinity;
  for (const a of det.aud) { if (a.db < lo) lo = a.db; if (a.db > hi) hi = a.db; }
  if (!isFinite(lo)) { lo = -80; hi = -20; }
  if (tl) hi = Math.max(hi, tl.db); // prag naj bo vedno na grafu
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
  const ft = ly(det.flashThreshold());

  return (
    <View onLayout={e => setW(Math.max(100, e.nativeEvent.layout.width))}>
      <Svg width={W} height={H}>
        {[0, 5, 10, 15].map(sec => {
          const xx = W - (sec / 15) * W;
          return (
            <React.Fragment key={sec}>
              <Line x1={xx} y1={0} x2={xx} y2={H} stroke={C.grid} strokeWidth={1} />
              <SvgText x={Math.min(xx + 3, W - 26)} y={H - 3} fill={C.dim} fontSize={10}>{sec ? `-${sec} s` : '0 s'}</SvgText>
            </React.Fragment>
          );
        })}
        <Line x1={0} y1={ft} x2={W} y2={ft} stroke={C.accent} strokeOpacity={0.4} strokeDasharray="4 4" />
        {det.lum.length > 1 && <Polyline points={lumPts} fill="none" stroke={C.accent} strokeWidth={1.5} />}
        {showMag && (
          <>
            <Line x1={0} y1={my(0)} x2={W} y2={my(0)} stroke={C.grid} strokeWidth={1} />
            {magPts.length > 1 && <Polyline points={magPts.join(' ')} fill="none" stroke={C.mag} strokeWidth={1.2} />}
            <SvgText x={3} y={magTop + 9} fill={C.dim} fontSize={9}>{`${fmt(mMax, 2)} µT`}</SvgText>
          </>
        )}
        {audPts.length > 1 && <Polyline points={audPts.join(' ')} fill="none" stroke={C.audio} strokeWidth={1.5} />}
        <SvgText x={3} y={audTop + 10} fill={C.dim} fontSize={10}>{`${hi.toFixed(0)} dB`}</SvgText>
        <SvgText x={3} y={audTop + audH - 2} fill={C.dim} fontSize={10}>{`${lo.toFixed(0)} dB`}</SvgText>
        {tl && cfg.autoThunder && (
          // tekoči prag (bledo) ali zamrznjen prag od bliska naprej (polno)
          <Line x1={p && tl.waiting ? Math.max(0, x(p.t)) : 0} y1={ay(tl.db)} x2={W} y2={ay(tl.db)}
            stroke={C.alarm} strokeOpacity={tl.waiting ? 1 : 0.5} strokeWidth={tl.waiting ? 1.5 : 1} strokeDasharray="4 4" />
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
      srcDoc: CAMERA_HTML, allow: 'camera', title: 'camera',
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

function SensorLine({ ok, text }: { ok: boolean; text: string }) {
  return <Text style={[s.small, { color: ok ? C.thunder : C.dim, marginBottom: 4 }]}>{ok ? '● ' : '○ '}{text}</Text>;
}

function Btn({ label, onPress, style, strong }: { label: string; onPress: () => void; style?: any; strong?: boolean }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.btn, style, pressed && s.pressed]}>
      <Text style={[s.btnText, strong && s.btnTextStrong]}>{label}</Text>
    </Pressable>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <View style={s.seg}>
      {options.map(([k, label]) => (
        <Pressable key={k} onPress={() => onChange(k)} style={[s.segItem, value === k && s.segOn]}>
          <Text style={[s.segText, value === k && s.segTextOn]}>{label}</Text>
        </Pressable>
      ))}
    </View>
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

function SwitchRow({ label, sub, value, onChange }: { label: string; sub: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={s.stepRow}>
      <View style={s.flex}>
        <Text style={s.text}>{label}</Text>
        <Text style={[s.dim, s.small]}>{sub}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} />
    </View>
  );
}

// ---------------- splet: mikrofon prek getUserMedia ----------------

async function startWebMic(onData: (d: Float32Array, sr: number, ch: number) => void): Promise<() => void> {
  const g = globalThis as any;
  if (!g.navigator?.mediaDevices?.getUserMedia) throw new Error('micNone');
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
    ms.getTracks().forEach((tr: any) => tr.stop());
    ctx.close();
  };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export type { I18n };

const makeStyles = () => StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  scroll: { padding: 12, paddingBottom: 40, maxWidth: 720, width: '100%', alignSelf: 'center' },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, gap: 8 },
  headBtns: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headBtn: { width: 36, height: 32, borderRadius: 8, backgroundColor: C.btn, alignItems: 'center', justifyContent: 'center' },
  headBtnText: { color: C.text, fontSize: 15 },
  logo: { width: LOGO_W, height: LOGO_W / 8.68 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  h1: { color: C.text, fontSize: 20, fontWeight: '700' },
  h2: { color: C.text, fontSize: 18, fontWeight: '700' },
  pill: { color: C.dim, backgroundColor: C.card, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 99, fontSize: 12, overflow: 'hidden' },
  pillOn: { color: C.thunder, backgroundColor: C.okBg },
  pillWait: { color: C.accent, backgroundColor: C.waitBg },
  card: { backgroundColor: C.card, borderRadius: 14, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: C.border },
  readout: { alignItems: 'center', paddingTop: 18, paddingBottom: 10 },
  readoutFlash: { backgroundColor: C.flashBg },
  big: { color: C.text, fontSize: 52, fontWeight: '700', fontVariant: ['tabular-nums'], marginVertical: 2 },
  wxRow: { flexDirection: 'row', alignSelf: 'stretch', marginTop: 14, paddingTop: 8, borderTopWidth: 1, borderTopColor: C.border },
  wxCell: { flex: 1, alignItems: 'center' },
  wxLabel: { color: C.dim, fontSize: 11 },
  wxVal: { color: C.text, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  dark: { color: '#111' },
  text: { color: C.text, fontSize: 15 },
  dim: { color: C.dim, fontSize: 14 },
  dimFixed: { color: '#8a929c' },
  small: { fontSize: 12 },
  center: { textAlign: 'center' },
  flex: { flex: 1 },
  mt: { marginTop: 12 },
  row: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  btn: { backgroundColor: C.btn, borderRadius: 10, paddingVertical: 14, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center' },
  btnText: { color: C.text, fontSize: 16, fontWeight: '600' },
  btnTextStrong: { color: '#ffffff' },
  btnMain: { flex: 2 },
  btnStart: { backgroundColor: C.primary },
  btnStop: { backgroundColor: C.stop },
  btnSmall: { flex: 1 },
  btnTiny: { paddingVertical: 6, paddingHorizontal: 10 },
  moreBtn: { alignSelf: 'center', marginTop: 8 },
  pressed: { opacity: 0.6 },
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
  seg: { flexDirection: 'row', backgroundColor: C.segBg, borderRadius: 8, padding: 2, flexShrink: 1 },
  segItem: { paddingVertical: 7, paddingHorizontal: 10, borderRadius: 6 },
  segOn: { backgroundColor: C.segOn },
  segText: { color: C.dim, fontSize: 13, fontWeight: '600' },
  segTextOn: { color: C.text },
  stepBtn: { width: 44, paddingVertical: 8 },
  stepVal: { minWidth: 64, textAlign: 'center', fontWeight: '600' },
  logHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 },
  logEmpty: { paddingVertical: 6 },
  logRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, borderTopWidth: 1, borderTopColor: C.border },
  logTime: { fontVariant: ['tabular-nums'], fontSize: 13 },
  logDist: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  dayHead: { color: C.text, fontWeight: '700', fontSize: 13, marginTop: 12, marginBottom: 2 },
  delBtn: { paddingHorizontal: 6, paddingVertical: 2 },
  delText: { color: C.dim, fontSize: 16 },
  hint: { marginTop: 6, lineHeight: 18 },
  safetyLink: { alignSelf: 'flex-start', paddingVertical: 6 },
  safetyLinkText: { color: C.alarm, fontSize: 14, fontWeight: '600' },
  safetyItem: { marginTop: 10, lineHeight: 21 },
  modalBack: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  modalCard: { backgroundColor: C.card, borderRadius: 16, padding: 16, maxHeight: '92%', width: '100%', maxWidth: 560, borderWidth: 1, borderColor: C.border },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 12 },
  metric: { minWidth: 90 },
  metricVal: { fontSize: 17, fontWeight: '600', fontVariant: ['tabular-nums'] },
  metricBig: { fontSize: 26, fontWeight: '700', fontVariant: ['tabular-nums'] },
  section: { color: C.text, fontWeight: '700', fontSize: 14, marginTop: 14, marginBottom: 6 },
  warn: { color: C.alarm, marginTop: 10, fontSize: 13 },
});
let s = makeStyles();

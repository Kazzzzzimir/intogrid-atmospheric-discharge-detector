/*
 * Samodejna temperatura zraka iz javnih podatkov: Open-Meteo (brezplačno, brez ključa, ves svet),
 * trenutna temperatura, vlaga, tlak (na morski gladini) in rosišče za približno lokacijo telefona.
 * Lokacija se zaokroži na 0,01° (~1 km), drugih podatkov se ne pošilja.
 * Brez interneta aplikacija uporabi zadnjo shranjeno vrednost (AUTO_TEMP_KEY).
 * Napake so ključi prevodov (errLocation, errOffline, errTimeout, errNoData).
 */
import * as Location from 'expo-location';
import type { I18n } from './i18n';

/** c = temperatura °C, rh = relativna vlaga %, p = zračni tlak na morski gladini hPa, dew = rosišče °C */
export type AutoTemp = { c: number; at: number; lat: number; lon: number; rh?: number; p?: number; dew?: number };

export const AUTO_TEMP_KEY = 'strela-autotemp';
/** osveži samodejno vsakih toliko, ms */
export const AUTO_TEMP_REFRESH_MS = 30 * 60 * 1000;
/** starejša vrednost je označena kot zastarela, ms */
export const AUTO_TEMP_STALE_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 10000;

const round2 = (x: number) => Math.round(x * 100) / 100;

export async function fetchAutoTemp(): Promise<AutoTemp> {
  const perm = await Location.requestForegroundPermissionsAsync();
  if (!perm.granted) throw new Error('errLocation');
  let pos = await Location.getLastKnownPositionAsync({ maxAge: 60 * 60 * 1000 }).catch(() => null);
  if (!pos) pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low });
  const lat = round2(pos.coords.latitude), lon = round2(pos.coords.longitude);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,pressure_msl,dew_point_2m`,
      { signal: ctrl.signal },
    );
    if (!r.ok) throw new Error(`Open-Meteo ${r.status}`);
    const cur = (await r.json())?.current;
    const c = cur?.temperature_2m;
    const num = (x: unknown) => (typeof x === 'number' && isFinite(x) ? x : undefined);
    if (typeof c !== 'number' || !isFinite(c)) throw new Error('errNoData');
    return { c, at: Date.now(), lat, lon, rh: num(cur.relative_humidity_2m), p: num(cur.pressure_msl), dew: num(cur.dew_point_2m) };
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('errTimeout');
    if (e instanceof TypeError) throw new Error('errOffline');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function fmtAge(ms: number, { t }: I18n): string {
  const min = Math.round(ms / 60000);
  if (min < 1) return t('ageNow');
  if (min < 60) return t('ageMin', { n: min });
  const h = Math.round(min / 60);
  if (h < 48) return t('ageH', { n: h });
  return t('ageD', { n: Math.round(h / 24) });
}

export const fmtTemp = (c: number, { fmt }: I18n) => `${fmt(Math.round(c * 10) / 10, 1)} °C`;

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import type { Trace } from './detector';

/**
 * Shranjeni dogodki (udari strele) – trajno, kot arhiv v Zemeljskem stiku in Magnetnem toku.
 *
 * - kazalo (povzetek vseh dogodkov) je v AsyncStorage,
 * - oscilogram vsakega dogodka je v svoji datoteki (Dokumenti/strela/<key>.json),
 *   zato tudi tisoče dogodkov ne upočasni aplikacije.
 * »Dnevnik« prikaže dogodke današnjega dne (vsak dan začne nov dnevnik), »Arhiv« vse.
 * Na spletu (samo za razvoj) so oscilogrami v AsyncStorage.
 */
export interface StrikeRecord {
  key: string;
  /** čas bliska, ms epohe */
  at: number;
  /** lokalni dan YYYY-MM-DD */
  day: string;
  none?: boolean;
  dt?: number;
  dist?: number;
  v?: number;
  tempC: number;
  tempAuto: boolean;
  manual: boolean;
  ambiguous?: boolean;
  flashThr: number;
  thunderDb: number;
  areaFrac: number;
  hasTrace?: boolean;
  /** največji odklon magnetometra ob blisku in šum pred njim, µT */
  magPeak?: number | null;
  magNoise?: number | null;
  /** odstranjen iz dnevnika (v arhivu ostane) */
  hidden?: boolean;
  /** strela (privzeto, tudi starejši zapisi) ali ognjemet */
  kind?: 'lightning' | 'fireworks';
  /** smer bliska: azimut od geografskega severa (°), ± polovica kota negotovosti, višina nad obzorjem (°) */
  bearing?: number;
  bearingHalf?: number;
  elev?: number;
  /** kompas morda moten (železo v bližini, gibanje) */
  bearingWarn?: boolean;
  /** položaj opazovalca (samo na telefonu, ne pošilja se nikamor) */
  lat?: number;
  lon?: number;
  /** delež posvetljene slike in trajanje bliska, ms */
  lit?: number;
  flashMs?: number;
  /** objektiv: ultra širokokotni ali glavni */
  lens?: 'ultra' | 'main';
}

const INDEX_KEY = 'strela.index.v1';
const OLD_LOG_KEY = 'strela-log';
const WEB = Platform.OS === 'web';

export const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const recKey = (at: number) => String(Math.round(at));

function dir(): Directory {
  const d = new Directory(Paths.document, 'strela');
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
  return d;
}
const fileOf = (key: string) => new File(dir(), `${key}.json`);

export async function loadIndex(): Promise<StrikeRecord[]> {
  let list: StrikeRecord[] = [];
  try {
    const v = await AsyncStorage.getItem(INDEX_KEY);
    const arr = v ? JSON.parse(v) : [];
    if (Array.isArray(arr)) list = arr;
  } catch {}
  // prenos iz prejšnje različice (dnevnik brez oscilogramov)
  try {
    const old = await AsyncStorage.getItem(OLD_LOG_KEY);
    if (old) {
      const have = new Set(list.map(r => r.key));
      for (const e of JSON.parse(old) as any[]) {
        const key = recKey(e.at);
        if (have.has(key)) continue;
        list.push({
          key, at: e.at, day: dayKey(e.at), none: e.none, dt: e.dt, dist: e.dist, v: e.v,
          tempC: e.v ? (e.v - 331.3) / 0.606 : 15, tempAuto: false, manual: !!e.manual, ambiguous: e.ambiguous,
          flashThr: 10, thunderDb: 10, areaFrac: 0.25,
        });
      }
      list.sort((a, b) => b.at - a.at);
      await saveIndex(list);
      await AsyncStorage.removeItem(OLD_LOG_KEY);
    }
  } catch {}
  return list;
}

export async function saveIndex(list: StrikeRecord[]) {
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(list)).catch(() => {});
}

export async function writeTrace(key: string, tr: Trace) {
  const json = JSON.stringify(tr);
  if (WEB) await AsyncStorage.setItem(`strela.trace.${key}`, json);
  else await fileOf(key).write(json);
}

export async function readTrace(key: string): Promise<Trace | null> {
  try {
    let json: string | null;
    if (WEB) json = await AsyncStorage.getItem(`strela.trace.${key}`);
    else {
      const f = fileOf(key);
      json = f.exists ? await f.text() : null;
    }
    return json ? (JSON.parse(json) as Trace) : null;
  } catch {
    return null;
  }
}

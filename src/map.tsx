/*
 * Zemljevid dogodkov: ploščice OpenStreetMap (potrebujejo internet, telefon jih predpomni)
 * in čez njih SVG: krogi razdalje, sever, opazovalec in izseki (smer × razdalja) za vsak dogodek.
 * Brez interneta ali brez ploščic ostane kompasna roža s krogi – deluje povsem brez povezave.
 * Dogodek brez smeri (ročni blisk, telefon obrnjen drugam) je obroč: udar je nekje na tej razdalji.
 */
import React, { useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';

export type MapEvent = {
  key: string;
  dist: number;
  /** ± napaka razdalje, m */
  distErr: number;
  /** smer (° od severa) in polovica kota negotovosti; brez = obroč */
  bearing?: number;
  half?: number;
  color: string;
  hl?: boolean;
};

type Colors = { bg: string; grid: string; text: string; dim: string; btn: string; you: string };

const TILE = 256;
const DEG = Math.PI / 180;
const STEPS = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];

const worldX = (lon: number, z: number) => ((lon + 180) / 360) * TILE * 2 ** z;
const worldY = (lat: number, z: number) => {
  const s = Math.sin(lat * DEG);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z;
};

export function EventMap({ lat, lon, events, width: W, height: H, tiles, colors, labels }: {
  lat?: number; lon?: number; events: MapEvent[]; width: number; height: number; tiles: boolean; colors: Colors;
  labels: { north: string; noPos: string; attribution: string };
}) {
  const [zd, setZd] = useState(0);
  const hasPos = lat !== undefined && lon !== undefined && isFinite(lat) && isFinite(lon);
  const la = hasPos ? lat! : 46;
  const cosLat = Math.cos(la * DEG);
  const R = Math.max(400, ...events.map(e => e.dist + e.distErr));
  const half = Math.min(W, H) / 2 - 6;
  // metri na piksel pri ploščicah zoom z: 156543·cos(lat)/2^z
  const z0 = Math.floor(Math.log2((156543.03 * cosLat * half) / (R * 1.08)));
  const z = Math.max(3, Math.min(18, z0 + zd));
  const mpp = (156543.03 * cosLat) / 2 ** z;
  const cx = W / 2, cy = H / 2;
  const px = (b: number, d: number): [number, number] => [cx + (d * Math.sin(b * DEG)) / mpp, cy - (d * Math.cos(b * DEG)) / mpp];

  // ploščice
  const tileEls: React.ReactNode[] = [];
  if (tiles && hasPos) {
    const wx = worldX(lon!, z), wy = worldY(lat!, z), n = 2 ** z;
    const x0 = Math.floor((wx - W / 2) / TILE), x1 = Math.floor((wx + W / 2) / TILE);
    const y0 = Math.floor((wy - H / 2) / TILE), y1 = Math.floor((wy + H / 2) / TILE);
    for (let ty = Math.max(0, y0); ty <= Math.min(n - 1, y1); ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const xx = ((tx % n) + n) % n;
        tileEls.push(
          <Image key={`${z}/${tx}/${ty}`} source={{ uri: `https://tile.openstreetmap.org/${z}/${xx}/${ty}.png` }}
            style={{ position: 'absolute', left: tx * TILE - wx + W / 2, top: ty * TILE - wy + H / 2, width: TILE, height: TILE }} />,
        );
      }
    }
  }

  // krogi razdalje: korak, da so vidni 2–5 krogi
  const maxR = Math.hypot(W, H) / 2 * mpp;
  const step = STEPS.find(s => maxR / s <= 5) ?? 50000;
  const rings: number[] = [];
  for (let d = step; d <= maxR; d += step) rings.push(d);
  const fmtR = (d: number) => (d >= 1000 ? `${d / 1000} km` : `${d} m`);

  const sector = (e: MapEvent) => {
    const r0 = Math.max(0, e.dist - e.distErr), r1 = e.dist + e.distErr;
    const h = Math.min(e.half ?? 180, 179);
    const a0 = e.bearing! - h, a1 = e.bearing! + h;
    const pts: string[] = [];
    const n = Math.max(4, Math.ceil((a1 - a0) / 3));
    for (let i = 0; i <= n; i++) pts.push(px(a0 + ((a1 - a0) * i) / n, r1).map(v => v.toFixed(1)).join(','));
    for (let i = n; i >= 0; i--) pts.push(px(a0 + ((a1 - a0) * i) / n, r0).map(v => v.toFixed(1)).join(','));
    return `M${pts.join(' L')} Z`;
  };

  const ink = tiles && hasPos ? '#1a1d22' : colors.text;
  return (
    <View style={{ width: W, height: H, overflow: 'hidden', borderRadius: 10, backgroundColor: colors.bg }}>
      {tileEls}
      <Svg width={W} height={H} style={{ position: 'absolute', left: 0, top: 0 }}>
        {rings.map(d => (
          <G key={d}>
            <Circle cx={cx} cy={cy} r={d / mpp} stroke={tiles && hasPos ? 'rgba(20,24,30,0.35)' : colors.grid} strokeWidth={1} fill="none" />
            {cx + d / mpp + 34 < W && <SvgText x={cx + d / mpp + 3} y={cy - 4} fill={ink} fontSize={10} opacity={0.8}>{fmtR(d)}</SvgText>}
          </G>
        ))}
        <Line x1={cx} y1={8} x2={cx} y2={H - 8} stroke={tiles && hasPos ? 'rgba(20,24,30,0.25)' : colors.grid} strokeWidth={1} />
        <Line x1={8} y1={cy} x2={W - 8} y2={cy} stroke={tiles && hasPos ? 'rgba(20,24,30,0.25)' : colors.grid} strokeWidth={1} />
        <SvgText x={cx + 4} y={16} fill={ink} fontSize={12} fontWeight="700">{labels.north}</SvgText>
        {events.map(e => (e.bearing === undefined ? (
          <Circle key={e.key} cx={cx} cy={cy} r={e.dist / mpp} stroke={e.color} strokeOpacity={e.hl ? 0.55 : 0.3}
            strokeWidth={Math.max(2, (2 * e.distErr) / mpp)} fill="none" />
        ) : (
          <G key={e.key}>
            <Path d={sector(e)} fill={e.color} fillOpacity={e.hl ? 0.55 : 0.3}
              stroke={tiles && hasPos ? '#1a1d22' : e.color} strokeOpacity={tiles && hasPos ? 0.75 : 1} strokeWidth={e.hl ? 1.5 : 1} />
            {(() => { const [x, y] = px(e.bearing!, e.dist); return <Circle cx={x} cy={y} r={e.hl ? 4 : 3} fill={e.color} stroke="#000" strokeWidth={0.5} />; })()}
          </G>
        )))}
        <Circle cx={cx} cy={cy} r={5} fill={colors.you} stroke="#fff" strokeWidth={2} />
      </Svg>
      <View style={{ position: 'absolute', right: 6, top: 6, gap: 6 }}>
        {(['+', '−'] as const).map(k => (
          <Pressable key={k} onPress={() => setZd(d => d + (k === '+' ? 1 : -1))}
            style={({ pressed }) => ({ width: 32, height: 32, borderRadius: 8, backgroundColor: colors.btn, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 0.92 })}>
            <Text style={{ color: colors.text, fontSize: 18, fontWeight: '700' }}>{k}</Text>
          </Pressable>
        ))}
      </View>
      {!hasPos && (
        <Text style={{ position: 'absolute', left: 8, bottom: 6, color: colors.dim, fontSize: 11 }}>{labels.noPos}</Text>
      )}
      {tiles && hasPos && (
        <Text style={{ position: 'absolute', right: 4, bottom: 2, color: '#333', fontSize: 9, backgroundColor: 'rgba(255,255,255,0.7)', paddingHorizontal: 3 }}>
          {labels.attribution}
        </Text>
      )}
    </View>
  );
}

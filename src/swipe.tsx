import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, Text, View, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from 'react-native';

// Skupno vsem Intogrid aplikacijam (enaka datoteka v vseh): okno shranjenega zapisa z listanjem.

/** react-native-web pozna userSelect, tipi RN pa ne */
const NO_SELECT = { userSelect: 'none' } as unknown as ViewStyle;

/**
 * Velikost okna shranjenega zapisa – vedno enaka, ne glede na vsebino, in enaka v vseh aplikacijah.
 * Daljša vsebina se pomika znotraj okna, gumb »Zapri« je vedno spodaj na istem mestu.
 */
export function recordWindowStyle(winH: number): ViewStyle {
  return { height: Math.min(winH * 0.85, 760), maxHeight: '100%', maxWidth: 560, width: '100%', alignSelf: 'center', padding: 16, borderRadius: 16 };
}

/**
 * Listanje po shranjenih zapisih s potegom levo/desno.
 * Uporablja izvorno vodoravno listanje po straneh (kot pri fotografijah), zato telefon sam loči
 * vodoravni poteg od navpičnega: okno se premika le levo-desno, navpično drsenje vsebine strani ostane.
 * Poteg levo = naslednji zapis v seznamu, poteg desno = prejšnji. Zapolni ves razpoložljivi prostor.
 */
export function SwipePages<T>({ items, index, onIndex, keyOf, renderPage }: {
  items: T[];
  index: number;
  onIndex: (i: number) => void;
  keyOf: (item: T) => string;
  /** w = širina strani (za širino grafov) */
  renderPage: (item: T, i: number, w: number) => React.ReactNode;
}) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const { w, h } = size;
  const ref = useRef<FlatList<T>>(null);
  const shown = useRef(index);
  const boxRef = useRef<any>(null);

  // zapis zamenjan od zunaj (puščica, »drugi dogodki«) → odlistaj nanj
  useEffect(() => {
    if (w > 0 && index !== shown.current) {
      shown.current = index;
      ref.current?.scrollToIndex({ index, animated: true });
    }
  }, [index, w]);

  // splet: brskalnik z miško vodoravnega seznama ne vleče sam (le dotik/sledilna ploščica),
  // zato poteg z miško dodamo posebej: vleci levo/desno, ob spustu se poravna na stran
  const count = items.length;
  useEffect(() => {
    if (Platform.OS !== 'web' || !w) return;
    // vodoravni drsni element seznama poiščemo v DOM pod ovojem (na spletu je View element DOM)
    const box = boxRef.current as unknown as HTMLElement | null;
    const el = box && Array.from(box.querySelectorAll('div')).find(d => {
      const ox = getComputedStyle(d).overflowX;
      return (ox === 'auto' || ox === 'scroll') && d.scrollWidth > d.clientWidth;
    });
    if (!el) return;
    let drag = false, moved = false, startX = 0, startLeft = 0;
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      drag = true; moved = false; startX = e.clientX; startLeft = el.scrollLeft;
      el.style.scrollSnapType = 'none';
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - startX;
      if (Math.abs(dx) > 6) moved = true;
      if (moved) { el.scrollLeft = startLeft - dx; e.preventDefault(); }
    };
    const up = (e: PointerEvent) => {
      if (!drag) return;
      drag = false;
      const dx = e.clientX - startX;
      let i = Math.round(startLeft / w);
      if (dx < -w * 0.15) i++;
      else if (dx > w * 0.15) i--;
      i = Math.max(0, Math.min(count - 1, i));
      // kratka animacija do strani (scrollTo 'smooth' ni zanesljiv), na koncu točen položaj in znova poravnava
      const from = el.scrollLeft, to = i * w, t0 = performance.now();
      const step = () => {
        const k = Math.min(1, (performance.now() - t0) / 200);
        el.scrollLeft = from + (to - from) * (1 - (1 - k) ** 3);
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
      setTimeout(() => { el.scrollLeft = to; el.style.scrollSnapType = ''; }, 260);
      // po vlečenju ne sproži klika na gumb pod miško
      if (moved) {
        const kill = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
        el.addEventListener('click', kill, true);
        setTimeout(() => el.removeEventListener('click', kill, true), 0);
      }
    };
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [w, h, count]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!w) return;
    const x = e.nativeEvent.contentOffset.x;
    const i = Math.round(x / w);
    // stran velja za izbrano, ko se listanje ustavi na njej
    if (Math.abs(x - i * w) < 1 && i !== shown.current && i >= 0 && i < items.length) {
      shown.current = i;
      onIndex(i);
    }
  };

  return (
    <View
      ref={boxRef}
      onLayout={(e) => setSize({ w: Math.round(e.nativeEvent.layout.width), h: Math.floor(e.nativeEvent.layout.height) })}
      style={[{ flex: 1 }, Platform.OS === 'web' ? NO_SELECT : null]}
    >
      {w > 0 && h > 0 && (
        <FlatList
          ref={ref}
          style={{ height: h }}
          horizontal
          pagingEnabled
          directionalLockEnabled
          showsHorizontalScrollIndicator={false}
          data={items}
          keyExtractor={keyOf}
          initialScrollIndex={index}
          getItemLayout={(_, i) => ({ length: w, offset: w * i, index: i })}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          windowSize={3}
          scrollEventThrottle={16}
          onScroll={onScroll}
          onMomentumScrollEnd={onScroll}
          renderItem={({ item, index: i }) => <View style={{ width: w, height: h }}>{renderPage(item, i, w)}</View>}
        />
      )}
    </View>
  );
}

/** »‹ 3 / 12 ›« – položaj v seznamu in puščici za listanje brez potega. */
export function PagerBar({ index, count, onPrev, onNext, color, dim }: {
  index: number; count: number; onPrev?: () => void; onNext?: () => void; color: string; dim: string;
}) {
  if (count < 2 || index < 0) return null;
  const arrow = (label: string, fn: (() => void) | undefined, a11y: string) => (
    <Pressable onPress={fn} disabled={!fn} hitSlop={10} accessibilityLabel={a11y} style={{ paddingHorizontal: 10, paddingVertical: 2 }}>
      <Text style={{ fontSize: 22, color: fn ? color : dim, opacity: fn ? 1 : 0.35 }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      {arrow('‹', onPrev, 'prev')}
      <Text style={{ color: dim, fontSize: 13, minWidth: 48, textAlign: 'center' }}>{`${index + 1} / ${count}`}</Text>
      {arrow('›', onNext, 'next')}
    </View>
  );
}

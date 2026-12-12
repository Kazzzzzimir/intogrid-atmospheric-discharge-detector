import React, { useEffect, useRef, useState } from 'react';
import { Animated, PanResponder, Platform, Pressable, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';

const NATIVE = Platform.OS !== 'web';
/** react-native-web pozna userSelect, tipi RN pa ne */
const NO_SELECT = { userSelect: 'none' } as unknown as ViewStyle;

/**
 * Listanje po shranjenih zapisih s potegom levo/desno.
 * Kartica sledi prstu samo vodoravno (gor-dol se ne premika); dovolj dolg ali hiter poteg odpre
 * naslednji (poteg levo) oz. prejšnji (poteg desno) zapis. Navpično drsenje vsebine ostane, kot je.
 */
export function SwipePager({ onPrev, onNext, style, children }: {
  onPrev?: () => void;
  onNext?: () => void;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const cb = useRef({ onPrev, onNext, width });
  useEffect(() => { cb.current = { onPrev, onNext, width }; }, [onPrev, onNext, width]);

  // vrednost in odzivnik nastaneta enkrat; cb.current se bere šele ob dotiku, ne med izrisom
  // eslint-disable-next-line react-hooks/refs
  const [{ dx, handlers }] = useState(() => {
    const v = new Animated.Value(0);
    const pr = PanResponder.create({
      // prevzame le izrazito vodoravne poteze, navpične ostanejo drsniku vsebine
      onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => {
        const can = g.dx < 0 ? cb.current.onNext : cb.current.onPrev;
        v.setValue(can ? g.dx : g.dx * 0.2); // na koncu seznama le rahlo popusti
      },
      onPanResponderRelease: (_, g) => {
        const w = cb.current.width;
        const fn = g.dx < 0 ? cb.current.onNext : cb.current.onPrev;
        if (fn && (Math.abs(g.dx) > w * 0.2 || Math.abs(g.vx) > 0.4)) {
          const dir = g.dx < 0 ? -1 : 1;
          Animated.timing(v, { toValue: dir * w, duration: 120, useNativeDriver: NATIVE }).start(() => {
            fn();
            v.setValue(-dir * w);
            Animated.timing(v, { toValue: 0, duration: 160, useNativeDriver: NATIVE }).start();
          });
        } else {
          Animated.spring(v, { toValue: 0, useNativeDriver: NATIVE }).start();
        }
      },
      onPanResponderTerminate: () => Animated.spring(v, { toValue: 0, useNativeDriver: NATIVE }).start(),
    });
    return { dx: v, handlers: pr.panHandlers };
  });

  return (
    // na spletu (PWA) poteg z miško sicer označuje besedilo
    <Animated.View {...handlers} style={[style, NATIVE ? null : NO_SELECT, { transform: [{ translateX: dx }] }]}>
      {children}
    </Animated.View>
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

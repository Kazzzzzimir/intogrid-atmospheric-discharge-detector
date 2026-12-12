/*
 * Simulacija kamere in mikrofona za spletni predogled (brskalnik nima kamere/mikrofona ali neba).
 * V konzoli:
 *   __strela.sim.strike(3)    blisk zdaj, grom čez 3 s
 *   __strela.sim.headlights() žarometi: polja 0–15 počasi posvetlijo in ostanejo 2 s
 *   __strela.sim.lamp()       luč se v hipu prižge in ostane 4 s
 *   __strela.sim.flicker()    polji 5 in 6 utripata 6 s (za »Predlagaj« masko)
 *   __strela.sim.stop()
 */
import type { StrikeDetector } from './detector';

type Effect = { from: number; to: number; add: (i: number, t: number) => number };

export class Sim {
  private det: StrikeDetector;
  private timer: ReturnType<typeof setInterval> | null = null;
  private last = 0;
  private effects: Effect[] = [];
  private thunderAt = Infinity;
  private thunderEnd = 0;
  private magAt = Infinity;
  private magAmp = 0;

  constructor(det: StrikeDetector) {
    this.det = det;
  }

  get running() {
    return this.timer !== null;
  }

  start() {
    if (this.timer) return;
    this.last = Date.now();
    this.timer = setInterval(() => {
      const now = Date.now();
      for (let t = this.last; t < now; t += 10) {
        this.det.audio(t, this.db(t));
        // magnetometer: Zemljino polje ~48 µT + šum 0,1 µT; ob simuliranem udaru kratek odklon
        const spike = t >= this.magAt && t < this.magAt + 150 ? this.magAmp * Math.exp(-(t - this.magAt) / 50) : 0;
        this.det.magnetic(t, 20 + (Math.random() - 0.5) * 0.3, spike, 44 + (Math.random() - 0.5) * 0.3);
      }
      this.last = now;
      this.effects = this.effects.filter(e => e.to > now - 1000);
      const cells = Array.from({ length: 48 }, (_, i) => {
        let v = 20 + Math.random() * 2;
        for (const e of this.effects) if (now >= e.from && now < e.to) v += e.add(i, now - e.from);
        return v;
      });
      this.det.frame(now, cells);
    }, 33);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private effect(ms: number, add: Effect['add']) {
    this.start();
    const now = Date.now();
    this.effects.push({ from: now, to: now + ms, add });
  }

  /** blisk zdaj, grom po delaySec; magAmp = odklon magnetometra (µT), npr. 2 za bližnji udar */
  strike(delaySec = 3, magAmp = 0) {
    this.effect(70, () => 120);
    const now = Date.now();
    this.thunderAt = now + delaySec * 1000;
    this.thunderEnd = this.thunderAt + 3000;
    this.magAt = now;
    this.magAmp = magAmp;
  }

  headlights() {
    this.effect(2600, (i, dt) => (i < 16 ? Math.min(1, dt / 600) * 120 : 0));
  }

  lamp() {
    this.effect(4000, () => 60);
  }

  flicker() {
    this.effect(6000, (i, dt) => ((i === 5 || i === 6) && Math.floor(dt / 33) % 2 ? 15 : 0));
  }

  private db(t: number) {
    if (t >= this.thunderAt && t < this.thunderEnd) return -28 - (t - this.thunderAt) * 0.004 + Math.random() * 3;
    return -60 + Math.random() * 4;
  }
}

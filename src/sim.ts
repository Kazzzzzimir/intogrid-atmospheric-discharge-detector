/*
 * Simulacija kamere in mikrofona za spletni predogled (brskalnik nima kamere/mikrofona ali neba).
 * V konzoli:  __strela.sim.start();  __strela.sim.strike(3)  → blisk zdaj, grom čez 3 s;  __strela.sim.stop()
 */
import type { StrikeDetector } from './detector';

export class Sim {
  private det: StrikeDetector;
  private timer: ReturnType<typeof setInterval> | null = null;
  private last = 0;
  private flashUntil = 0;
  private thunderAt = Infinity;
  private thunderEnd = 0;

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
      for (let t = this.last; t < now; t += 10) this.det.audio(t, this.db(t));
      this.last = now;
      const bright = now < this.flashUntil;
      this.det.frame(now, Array.from({ length: 48 }, () => (bright ? 140 : 20) + Math.random() * 2));
    }, 33);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** blisk zdaj, grom po delaySec */
  strike(delaySec = 3) {
    this.start();
    const now = Date.now();
    this.flashUntil = now + 70;
    this.thunderAt = now + delaySec * 1000;
    this.thunderEnd = this.thunderAt + 3000;
  }

  private db(t: number) {
    if (t >= this.thunderAt && t < this.thunderEnd) return -28 - (t - this.thunderAt) * 0.004 + Math.random() * 3;
    return -60 + Math.random() * 4;
  }
}

// Supply / demand zones by the candle-identity rules:
//   base = 1-3 small-body candles; leg-out = an explosive candle whose body is >= 3x the average base body
//   (and >= 1 ATR), closing clearly away from the base. Zone = base wick extreme (outer) to base body edge (inner).
//   RBR/DBR = demand, DBD/RBD = supply. Fresh = price has not come back into it; a close through it = broken.
//   Grade: A = >= 4x and fresh; B = >= 3x fresh, or >= 4x with one retest; C = retested more. Broken zones are dropped.
import { atr as atrFn } from './indicators.js';

const body = (b) => Math.abs(b.c - b.o);

export function findZones(bars, { lookback = 300, maxZones = 6 } = {}) {
  const atr = atrFn(bars, 14);
  const start = Math.max(15, bars.length - lookback);
  const zones = [];
  for (let j = start; j < bars.length - 1; j++) {
    const leg = bars[j];
    const a = atr[j];
    if (!(a > 0) || body(leg) < a) continue;
    for (let nb = 1; nb <= 3; nb++) {
      const base = bars.slice(j - nb, j);
      if (base.length < nb) break;
      const avgBase = base.reduce((s, b) => s + body(b), 0) / nb;
      if (base.some((b) => body(b) > 0.5 * a)) continue;
      const ratio = body(leg) / Math.max(avgBase, a * 0.05);
      if (ratio < 3) continue;
      const up = leg.c > leg.o;
      const baseHi = Math.max(...base.map((b) => b.h));
      const baseLo = Math.min(...base.map((b) => b.l));
      const bodyTop = Math.max(...base.map((b) => Math.max(b.o, b.c)));
      const bodyBot = Math.min(...base.map((b) => Math.min(b.o, b.c)));
      if (up ? leg.c <= baseHi : leg.c >= baseLo) continue; // must close away from the base
      const before = bars[j - nb - 1];
      const legIn = before && before.c > before.o ? 'R' : 'D';
      const z = up
        ? { kind: 'demand', lo: baseLo, hi: bodyTop, pattern: `${legIn}BR` }
        : { kind: 'supply', lo: bodyBot, hi: baseHi, pattern: `${legIn}BD` };
      Object.assign(z, { from: j - nb, legOut: j, ratio: +ratio.toFixed(1) });
      // freshness after the leg-out
      let touches = 0, inZone = false, broken = false;
      for (let k = j + 1; k < bars.length; k++) {
        const b = bars[k];
        const touching = z.kind === 'demand' ? b.l <= z.hi : b.h >= z.lo;
        if (touching && !inZone) touches++;
        inZone = touching;
        if (z.kind === 'demand' ? b.c < z.lo : b.c > z.hi) { broken = true; break; }
      }
      if (broken) break;
      z.touches = touches;
      z.status = touches === 0 ? 'fresh' : touches === 1 ? 'retested once' : `retested ${touches}x`;
      z.grade = ratio >= 4 && touches === 0 ? 'A' : (ratio >= 3 && touches === 0) || (ratio >= 4 && touches === 1) ? 'B' : 'C';
      zones.push(z);
      break; // smallest base that qualifies
    }
  }
  // drop zones overlapping a newer one of the same kind, keep the most recent
  const out = [];
  for (const z of zones.reverse()) {
    if (out.some((o) => o.kind === z.kind && o.lo <= z.hi && z.lo <= o.hi)) continue;
    out.push(z);
    if (out.length >= maxZones) break;
  }
  return out;
}

// The best zone that supports a trade at `price` in direction `side` (demand for buys, supply for sells).
export function zoneFor(zones, side, price, near) {
  const kind = side === 'BUY' ? 'demand' : 'supply';
  const hits = zones.filter((z) => z.kind === kind && price >= z.lo - near && price <= z.hi + near);
  hits.sort((a, b) => a.grade.localeCompare(b.grade));
  return hits[0] || null;
}

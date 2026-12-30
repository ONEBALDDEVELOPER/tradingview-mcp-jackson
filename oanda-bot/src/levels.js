// Daily support / resistance levels.
//   Minor levels: daily swing highs/lows on candle BODIES, swing length 3 (same swings as the ICC models).
//   Major levels: daily swing highs/lows on WICKS with 15 bars each side, and a break counts as volume-confirmed when
//   the 5/10 EMA volume oscillator is above 20 on the breaking candle. Both ideas come from LuxAlgo's
//   "Support and Resistance Levels with Breaks" (CC BY-NC-SA 4.0, https://www.tradingview.com/u/LuxAlgo/), ported for personal use.
// Swing points closer than `tol` x daily ATR are merged into one level. A level that formed as a high and is now below
// price (or a low now above price) has FLIPPED: old resistance turned support, or old support turned resistance.
import { atr as atrFn, pivotHigh, pivotLow } from './indicators.js';

function ema(arr, len) {
  const k = 2 / (len + 1);
  const out = new Array(arr.length).fill(NaN);
  let prev = NaN;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (!Number.isFinite(v)) { out[i] = prev; continue; }
    prev = Number.isFinite(prev) ? v * k + prev * (1 - k) : v;
    out[i] = prev;
  }
  return out;
}

export function dailyLevels(bars, { minorL = 3, majorL = 15, tol = 0.3, volThresh = 20 } = {}) {
  if (!bars || bars.length < 40) return { levels: [], atr: NaN };
  const A = atrFn(bars, 14);
  const a = A[A.length - 1];
  const last = bars[bars.length - 1].c;
  const hiB = bars.map((b) => Math.max(b.o, b.c)), loB = bars.map((b) => Math.min(b.o, b.c));
  const hiW = bars.map((b) => b.h), loW = bars.map((b) => b.l);
  const vol = bars.map((b) => (Number.isFinite(b.v) ? b.v : NaN));
  const e5 = ema(vol, 5), e10 = ema(vol, 10);
  const osc = e5.map((s, i) => (e10[i] > 0 ? (100 * (s - e10[i])) / e10[i] : NaN));

  const pts = [];
  for (let i = 0; i < bars.length; i++) {
    const ph = pivotHigh(hiB, i, minorL), pl = pivotLow(loB, i, minorL);
    if (!isNaN(ph)) pts.push({ p: ph, i: i - minorL, side: 'high', major: false });
    if (!isNaN(pl)) pts.push({ p: pl, i: i - minorL, side: 'low', major: false });
    const PH = pivotHigh(hiW, i, majorL), PL = pivotLow(loW, i, majorL);
    if (!isNaN(PH)) pts.push({ p: PH, i: i - majorL, side: 'high', major: true });
    if (!isNaN(PL)) pts.push({ p: PL, i: i - majorL, side: 'low', major: true });
  }
  pts.sort((x, y) => x.p - y.p);

  // merge neighbours into levels
  const groups = [];
  for (const q of pts) {
    const g = groups[groups.length - 1];
    if (g && q.p - g.hi <= tol * a && q.p - g.lo <= 2 * tol * a) { g.pts.push(q); g.hi = q.p; } // cap the band at ~0.6 ATR
    else groups.push({ lo: q.p, hi: q.p, pts: [q] });
  }

  const levels = groups.map((g) => {
    const latest = g.pts.reduce((m, q) => (q.i > m.i ? q : m));
    const price = latest.p;
    const firstI = Math.min(...g.pts.map((q) => q.i));
    // crosses of the level on a CLOSE since it first formed, and whether the latest cross had volume behind it
    let crosses = 0, lastCross = -1, side = Math.sign(bars[firstI].c - price) || 1;
    for (let k = firstI + 1; k < bars.length; k++) {
      const s = Math.sign(bars[k].c - price);
      if (s !== 0 && s !== side) { crosses++; side = s; lastCross = k; }
    }
    const role = last >= price ? 'support' : 'resistance';
    const hadHigh = g.pts.some((q) => q.side === 'high'), hadLow = g.pts.some((q) => q.side === 'low');
    const flipped = (role === 'support' && hadHigh) || (role === 'resistance' && hadLow);
    const volBreak = lastCross >= 0 && osc[lastCross] > volThresh;
    const touches = g.pts.filter((q, k, arr) => arr.findIndex((r) => Math.abs(r.i - q.i) <= 1) === k).length;
    const major = g.pts.some((q) => q.major);
    const recent = bars.length - 1 - latest.i <= 30; // the latest swings matter even with one touch
    const strength = touches + (major ? 2 : 0) + (hadHigh && hadLow ? 1 : 0) + (recent ? 1 : 0) - (crosses > 3 ? 2 : 0);
    const tags = [recent && touches === 1 && !major ? 'recent swing' : null, major ? 'major' : null, flipped ? 'flip' : null, touches > 1 ? `${touches}x` : null, flipped && volBreak ? 'vol break' : null].filter(Boolean);
    return {
      price, lo: g.lo, hi: g.hi, role, flipped, major, touches, crosses, volBreak, strength,
      formedT: bars[latest.i].t, tags,
      label: `${role === 'support' ? 'Support' : 'Resistance'}${flipped ? (role === 'support' ? ' (old res)' : ' (old sup)') : ''}`,
    };
  });
  return { levels, atr: a, last };
}

// The level nearest to any of `prices`, within tol x daily ATR.
export function levelNear(dl, prices, tol = 0.3) {
  let best = null;
  for (const lv of dl.levels) {
    for (const p of prices) {
      if (!Number.isFinite(p)) continue;
      const d = Math.abs(lv.price - p);
      if (d <= tol * dl.atr && (!best || d < best.d || (d === best.d && lv.strength > best.lv.strength))) best = { lv, d };
    }
  }
  return best?.lv || null;
}

// The nearest level strictly between entry and target (an obstacle on the way to the target).
export function levelInTheWay(dl, side, entry, target) {
  const lo = Math.min(entry, target), hi = Math.max(entry, target);
  const inside = dl.levels.filter((lv) => lv.price > lo && lv.price < hi && lv.strength >= 2);
  inside.sort((x, y) => Math.abs(x.price - entry) - Math.abs(y.price - entry));
  return inside[0] || null;
}

// Levels worth drawing: the strongest few on each side of price, closest first.
export function levelsToDraw(dl, max = 6) {
  const pick = (role) => dl.levels.filter((l) => l.role === role && l.strength >= 2)
    .sort((x, y) => Math.abs(x.price - dl.last) - Math.abs(y.price - dl.last)).slice(0, max / 2);
  return [...pick('resistance'), ...pick('support')];
}

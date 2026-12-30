// Higher-timeframe structure.
// The model is nested: each timeframe trades inside the one above it (its PARENT):
//   Daily -> 4H,  4H -> 1H,  1H -> 15m.
// The parent gives the direction and the levels. A reversal on the child should form AT a parent level (the parent's
// pullback running into resistance / support) and turn back WITH the parent's trend. A breakthrough on the child should
// trade in the parent's trend direction. Everything is void once the parent CLOSES beyond its protected swing
// (the LH of a downtrend, the HL of an uptrend).
import { pivotHigh, pivotLow, atr as atrFn } from './indicators.js';

export const PARENT = { '15m': '1h', '1h': '4h', '4h': '1d' };
// every timeframe above, nearest first (the parent rules apply to the first; the rest are context)
export const HTF = { '15m': ['1h', '4h', '1d'], '1h': ['4h', '1d'], '4h': ['1d'] };

// Structure from the last two swing highs and lows (body pivots), plus the protected swing and whether it broke.
export function structureBias(bars, L = 5) {
  const hiB = bars.map((b) => Math.max(b.o, b.c));
  const loB = bars.map((b) => Math.min(b.o, b.c));
  const highs = [], lows = [];
  for (let i = 0; i < bars.length; i++) {
    const ph = pivotHigh(hiB, i, L);
    const pl = pivotLow(loB, i, L);
    if (!isNaN(ph)) highs.push({ p: ph, w: bars[i - L].h, i: i - L });
    if (!isNaN(pl)) lows.push({ p: pl, w: bars[i - L].l, i: i - L });
  }
  if (highs.length < 2 || lows.length < 2) return { bias: 'unclear', text: 'not enough swings' };
  const [h1, h2] = highs.slice(-2);
  const [l1, l2] = lows.slice(-2);
  const hh = h2.p > h1.p, hl = l2.p > l1.p;
  const last = bars[bars.length - 1].c;
  let bias = 'mixed';
  if (hh && hl) bias = 'bullish';
  else if (!hh && !hl) bias = 'bearish';
  // a close beyond the last swing overrides a stale read
  if (last > h2.w && hl) bias = 'bullish';
  if (last < l2.w && !hh) bias = 'bearish';
  // the swing that protects the trend: a close beyond its wick ends the trend
  let protectedLevel = NaN, broken = false;
  if (bias === 'bearish') { protectedLevel = h2.w; broken = last > protectedLevel; }
  if (bias === 'bullish') { protectedLevel = l2.w; broken = last < protectedLevel; }
  const A = atrFn(bars, 14);
  const text = `${hh ? 'HH' : 'LH'} + ${hl ? 'HL' : 'LL'}`;
  return {
    bias, text, protected: protectedLevel, broken, last,
    lastHigh: h2.w, lastLow: l2.w, atr: A[A.length - 1],
    // closing time of the newest bar this read used (so callers can tell when it changes)
    t: bars[bars.length - 1].t,
  };
}

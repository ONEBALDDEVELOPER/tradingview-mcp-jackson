// Higher-timeframe structure bias from the last two swing highs and lows (body pivots, swing length 5).
import { pivotHigh, pivotLow } from './indicators.js';

export function structureBias(bars, L = 5) {
  const hiB = bars.map((b) => Math.max(b.o, b.c));
  const loB = bars.map((b) => Math.min(b.o, b.c));
  const highs = [], lows = [];
  for (let i = 0; i < bars.length; i++) {
    const ph = pivotHigh(hiB, i, L);
    const pl = pivotLow(loB, i, L);
    if (!isNaN(ph)) highs.push(ph);
    if (!isNaN(pl)) lows.push(pl);
  }
  if (highs.length < 2 || lows.length < 2) return { bias: 'unclear', text: 'not enough swings' };
  const [h1, h2] = highs.slice(-2);
  const [l1, l2] = lows.slice(-2);
  const hh = h2 > h1, hl = l2 > l1;
  const last = bars[bars.length - 1].c;
  let bias = 'mixed';
  if (hh && hl) bias = 'bullish';
  else if (!hh && !hl) bias = 'bearish';
  // a close beyond the last swing overrides a stale read
  if (last > h2 && hl) bias = 'bullish';
  if (last < l2 && !hh) bias = 'bearish';
  const text = `${hh ? 'HH' : 'LH'} + ${hl ? 'HL' : 'LL'}`;
  return { bias, text };
}

export const HTF = { '15m': ['1h', '4h'], '1h': ['4h'], '4h': ['1d'] };

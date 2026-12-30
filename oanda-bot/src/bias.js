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
  // the leg price is in now: up from the last swing low, or down from the last swing high
  const upLeg = l2.i > h2.i;
  const from = upLeg ? l2.i : h2.i;
  let legHigh = -Infinity, legLow = Infinity;
  for (let k = from; k < bars.length; k++) { legHigh = Math.max(legHigh, bars[k].h); legLow = Math.min(legLow, bars[k].l); }
  return {
    bias, text, protected: protectedLevel, broken, last,
    lastHigh: h2.w, lastLow: l2.w, atr: A[A.length - 1],
    leg: upLeg ? 'up' : 'down', legHigh, legLow,
    // closing time of the newest bar this read used (so callers can tell when it changes)
    t: bars[bars.length - 1].t,
  };
}

// Where a setup sits in the parent's swings.
//   main:      the trade goes with the parent's trend (the bigger leg); false = a pullback leg; null = no clear trend
//   withLeg:   the trade goes with the parent's CURRENT leg. A parent pullback is a real trend one timeframe down,
//              so a breakthrough riding it is valid (aim for the parent swing it runs into)
//   atExtreme: the setup is at a turn of the parent's swings: it tests the parent's last swing on its side
//              (a sell at the last swing high, a buy at the last swing low), or it is at the end of the current
//              parent leg AND that leg has travelled at least minRun parent ATRs (a short wiggle is not a swing)
//   run:       how far the current parent leg has travelled, in parent ATRs
//   void:      main-leg trade whose parent trend has broken (a close beyond its protected swing)
//   roomLevel: on a pullback leg, the parent swing the pullback runs into (its LH when buying a downtrend, its HL when selling an uptrend)
export const MIN_RUN_ATR = Number(process.env.ICC_MIN_RUN ?? 2);
export function legContext(pb, side, ext, tol = 0.3, minRun = MIN_RUN_ATR) {
  if (!pb || !Number.isFinite(pb.atr)) return null;
  const want = side === 'BUY' ? 'bullish' : 'bearish';
  const main = pb.bias === want ? true : pb.bias === 'bullish' || pb.bias === 'bearish' ? false : null;
  const withLeg = side === 'BUY' ? pb.leg === 'up' : pb.leg === 'down';
  const t = tol * pb.atr;
  const run = (pb.leg === 'up' ? pb.legHigh - pb.lastLow : pb.lastHigh - pb.legLow) / pb.atr;
  let atExtreme = false;
  if (Number.isFinite(ext)) {
    const tests = Math.abs(ext - (side === 'SELL' ? pb.lastHigh : pb.lastLow)) <= t;
    if (side === 'SELL') atExtreme = tests || (pb.leg === 'up' && ext >= pb.legHigh - t && run >= minRun);
    else atExtreme = tests || (pb.leg === 'down' && ext <= pb.legLow + t && run >= minRun);
  }
  // the looser test the 15m alert filter keeps using (it kept more of the profitable 15m reversals in the backtest)
  let nearLegEnd = false;
  if (Number.isFinite(ext)) {
    if (side === 'SELL') nearLegEnd = pb.leg === 'up' ? ext >= pb.legHigh - t : ext >= pb.lastHigh - t;
    else nearLegEnd = pb.leg === 'down' ? ext <= pb.legLow + t : ext <= pb.lastLow + t;
  }
  const roomLevel = main === false ? (side === 'BUY' ? pb.lastHigh : pb.lastLow) : NaN;
  return { main, withLeg, atExtreme, nearLegEnd, run, void: main === true && pb.broken, roomLevel };
}

// May a breakthrough be taken? On the parent's main leg, or riding the parent's current pullback leg while there is
// still at least minRoomR of room before the parent swing it runs into (or once that swing has broken).
export function breakthroughOk(lg, pb, ev, minRoomR = 1) {
  if (!lg || lg.void) return false;
  if (lg.main === true) return true;
  if (!lg.withLeg) return false;
  if (lg.main === false && pb.broken) return true;
  const risk = Math.abs(ev.entry - ev.stop), lvl = lg.roomLevel;
  if (!(risk > 0) || !Number.isFinite(lvl)) return true;
  return (ev.side === 'BUY' ? lvl - ev.entry : ev.entry - lvl) / risk >= minRoomR;
}

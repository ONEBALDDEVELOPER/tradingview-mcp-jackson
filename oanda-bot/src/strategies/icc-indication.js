// Port of scripts/icc-indication-level.pine (ICC Indication-Level Tracker), the reversal model.
//   SELL: HH -> HL -> LH (failed HH, warning). The HL is the INDICATION LEVEL. A candle CLOSE below it = CHoCH.
//         The correction sweeps the LH. Entry = sell stop at the level once price is back above it.
//         Stop = beyond the highest correction high + buffer. Target = rr x the stop distance.
//         A close above the protected high, or too many bars since the CHoCH, cancels the setup.
//         Optional break-even (beAtR > 0): once the trade has gone beAtR x the stop distance in profit, the stop moves
//         to the entry (from the next candle). A break-even stop-out does not re-arm the setup.
//   BUY: exact mirror. Each side runs in "sell space": buy series are negated, real price = sgn * space price.
import { atr as atrFn, pivotHigh, pivotLow, addPivot, swingLenFor } from '../indicators.js';

function makeSide(sgn) {
  return {
    sgn, pv: [], st: 0, lvl: NaN, lhP: NaN, protP: NaN, cBar: NaN, eBar: NaN, swept: false,
    maxHi: NaN, pending: false, pStop: NaN, tgt: NaN, projStop: NaN, projTgt: NaN, prevPend: false,
    lvlI: NaN, protI: NaN, lhI: NaN, warnI: NaN, chochI: NaN, sweepI: NaN, swings: [],
  };
}

function spaceSeries(bars, sgn) {
  const n = bars.length;
  const hi = new Array(n), lo = new Array(n), op = new Array(n), cl = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    if (sgn > 0) { hi[i] = b.h; lo[i] = b.l; op[i] = b.o; cl[i] = b.c; }
    else { hi[i] = -b.l; lo[i] = -b.h; op[i] = -b.o; cl[i] = -b.c; }
  }
  return { hi, lo, op, cl };
}

// One bar of one side. Mirrors f_icc() line for line (drawing code removed).
function step(S, x, i, L, atrV, p, enable, allowNew) {
  const { hi, lo, op, cl } = x;
  const ev = [];
  let fillNow = false;

  const pivHi = p.pivSrc === 'Body' ? x.bodyHi : hi;
  const pivLo = p.pivSrc === 'Body' ? x.bodyLo : lo;
  const ph = pivotHigh(pivHi, i, L);
  const pl = pivotLow(pivLo, i, L);

  if (enable && S.st === 2 && S.pending && lo[i] <= S.lvl && (!p.fillOnClose || cl[i] <= S.lvl)) {
    S.st = 4; fillNow = true; S.eBar = i;
    if (p.stopIncEntry && hi[i] > S.maxHi) {
      S.maxHi = hi[i];
      const sNew = S.maxHi + p.stopBuf * atrV;
      if (sNew > S.pStop) { S.pStop = sNew; S.tgt = S.lvl - p.rr * (S.pStop - S.lvl); }
    }
    S.be = false; S.risk0 = S.pStop - S.lvl;
    ev.push('entry');
  }
  S.pending = false;

  const c = i - L;
  const bodyHiP = c >= 0 ? Math.max(op[c], cl[c]) : NaN;
  const bodyLoP = c >= 0 ? Math.min(op[c], cl[c]) : NaN;
  const lowFirst = !isNaN(ph) && !isNaN(pl) && cl[c] >= op[c];
  if (lowFirst) addPivot(S.pv, -1, pl, c, { b: bodyLoP });

  if (!isNaN(ph)) {
    const b = addPivot(S.pv, 1, ph, c, { b: bodyHiP });
    const pv = S.pv;
    if (enable && allowNew && S.st < 2 && b >= 5 &&
        pv[b - 5].typ === 1 && pv[b - 4].typ === -1 && pv[b - 3].typ === 1 && pv[b - 2].typ === -1 && pv[b - 1].typ === 1) {
      const h0 = pv[b - 5].p, l1 = pv[b - 4].p, h1 = pv[b - 3].p, l2 = pv[b - 2].p, h2 = pv[b - 1].p;
      let l1Held = true;
      for (let j = pv[b - 4].i; j <= pv[b - 2].i; j++) if (cl[j] < l1) l1Held = false;
      const hlOk = l2 > l1 - p.eqTol * atrV || l1Held;
      if (h1 > h0 - p.eqTol * atrV && hlOk && h2 < h1 + p.eqTol * atrV) {
        const protC = Math.max(h1, h2);
        const lvlC = p.lvlSrc === 'Body edge' ? pv[b - 2].b : l2;
        let brk = -1;
        let dead = false;
        for (let k = L - 1; k >= 0; k--) {
          if (cl[i - k] > protC) dead = true;
          else if (brk < 0 && !dead && cl[i - k] < lvlC - p.chochBuf * atrV) brk = k;
        }
        if (!dead) {
          S.st = 1; ev.push('warning');
          S.projStop = NaN; S.projTgt = NaN;
          S.lvl = lvlC; S.lhP = h2; S.protP = protC;
          S.lvlI = pv[b - 2].i; S.protI = pv[b - 3].i; S.lhI = pv[b - 1].i; S.warnI = i;
          S.chochI = NaN; S.sweepI = NaN;
          S.swings = pv.slice(b - 5).map((q) => ({ i: q.i, p: q.p, typ: q.typ }));
          if (brk >= 0) {
            S.st = 2; ev.push('choch');
            S.cBar = i - brk; S.chochI = i - brk;
            S.maxHi = hi[i - brk]; S.swept = false;
            for (let j = brk; j >= 0; j--) {
              S.maxHi = Math.max(S.maxHi, hi[i - j]);
              if (j < brk && !S.swept && hi[i - j] > S.lhP) { S.swept = true; S.sweepI = i - j; }
            }
          }
        }
      }
    }
  }

  if (!isNaN(pl) && !lowFirst) addPivot(S.pv, -1, pl, c, { b: bodyLoP });

  if (S.st === 4 && !fillNow) {
    const hitSl = hi[i] >= S.pStop;
    const hitTp = lo[i] <= S.tgt;
    const timeUp = p.holdBars > 0 && i - S.eBar >= p.holdBars;
    if (hitSl || hitTp || timeUp) {
      ev.push(hitSl ? 'stop' : hitTp ? 'target' : 'time_exit');
      S.exit = { stop: S.pStop, target: S.tgt, entryBar: S.eBar };
      const rearmNow = p.rearm && hitSl && !S.be && cl[i] <= S.protP && i - S.cBar <= p.expireBars;
      if (rearmNow) {
        S.st = 2; S.maxHi = Math.max(S.maxHi, hi[i]); S.projStop = NaN; S.projTgt = NaN;
        ev.push('rearmed');
      } else S.st = 0;
    } else if (p.beAtR > 0 && !S.be && S.lvl - lo[i] >= p.beAtR * S.risk0) {
      S.pStop = S.lvl; S.be = true; S.beAt = p.beAtR; ev.push('breakeven');
    }
  } else if (S.st === 1) {
    if (cl[i] > S.protP) { S.st = 0; ev.push('invalidated'); }
    else if (cl[i] < S.lvl - p.chochBuf * atrV) {
      S.st = 2; ev.push('choch'); S.cBar = i; S.chochI = i; S.maxHi = hi[i]; S.swept = false;
    }
  } else if (S.st === 2) {
    if (cl[i] > S.protP || i - S.cBar > p.expireBars) {
      ev.push(cl[i] > S.protP ? 'invalidated' : 'expired');
      S.st = 0;
    } else {
      if (hi[i] > S.lhP && !S.swept) { S.swept = true; S.sweepI = i; ev.push('sweep'); }
      S.maxHi = Math.max(S.maxHi, hi[i]);
      const stopS = S.maxHi + p.stopBuf * atrV;
      const rS = stopS - S.lvl;
      const tgtS = S.lvl - p.rr * rS;
      S.projStop = stopS; S.projTgt = tgtS;
      if ((!p.requireSweep || S.swept) && cl[i] > S.lvl && rS > 0) {
        S.pending = true; S.pStop = stopS; S.tgt = tgtS;
      }
    }
  }

  if (S.pending && !S.prevPend) ev.push('armed');
  S.prevPend = S.pending;
  return ev;
}

function snapshot(S) {
  const s = S.sgn;
  const inTrade = S.st === 4;
  return {
    side: s > 0 ? 'SELL' : 'BUY',
    stage: S.st,
    stageName: ['idle', 'warning', S.pending ? 'armed' : 'correcting', '', 'in trade'][S.st],
    level: s * S.lvl,
    liquidity: s * S.lhP,
    protected: s * S.protP,
    entry: s * S.lvl,
    stop: s * (inTrade || S.pending ? S.pStop : S.projStop),
    target: s * (inTrade || S.pending ? S.tgt : S.projTgt),
    swept: S.swept,
    be: Boolean(S.be), beAt: S.beAt,
    idx: { level: S.lvlI, protected: S.protI, liquidity: S.lhI, warning: S.warnI, choch: S.chochI, sweep: S.sweepI, entry: S.eBar },
    swings: S.swings.map((q) => ({ i: q.i, p: s * q.p, isHigh: (q.typ === 1) === (s > 0) })),
  };
}

// Runs the model over all bars. Returns every event (with the setup as it stood on that bar) and the final state.
export function runIndication(bars, tf, params) {
  const L = swingLenFor(tf, params);
  const atrArr = atrFn(bars, 14);
  const xs = [1, -1].map((sgn) => {
    const x = spaceSeries(bars, sgn);
    x.bodyHi = x.op.map((o, i) => Math.max(o, x.cl[i]));
    x.bodyLo = x.op.map((o, i) => Math.min(o, x.cl[i]));
    return x;
  });
  const sell = makeSide(1);
  const buy = makeSide(-1);
  const events = [];
  for (let i = 0; i < bars.length; i++) {
    const stSPrev = sell.st, stBPrev = buy.st;
    const evS = step(sell, xs[0], i, L, atrArr[i], params, params.trackSell, !(params.blockOpp && stBPrev > 0));
    const evB = step(buy, xs[1], i, L, atrArr[i], params, params.trackBuy, !(params.blockOpp && stSPrev > 0));
    for (const [S, evs] of [[sell, evS], [buy, evB]]) {
      for (const type of evs) {
        const e = { strategy: 'indication', bar: i, t: bars[i].t, type, atr: atrArr[i], ...snapshot(S) };
        if (['stop', 'target', 'time_exit', 'rearmed'].includes(type) && S.exit) {
          e.stop = S.sgn * S.exit.stop; e.target = S.sgn * S.exit.target; e.idx = { ...e.idx, entry: S.exit.entryBar };
        }
        events.push(e);
      }
    }
  }
  return { events, state: [snapshot(sell), snapshot(buy)], swingLen: L };
}

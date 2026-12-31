// Port of scripts/icc-continuation-level.pine (ICC Continuation Tracker), the trend model.
//   BUY : uptrend (HH + HL). A candle CLOSE above the last swing high = INDICATION (new HH). That high = the line.
//         Entry "On the break" (default): at the breaking candle's close. "On the retest of the line": limit at the line.
//         Stop = below the protected HL's wick (+ buffer). Target = rr x the stop distance.
//         Invalid on a close below the protected HL, or after expireBars.
//         Optional break-even (beAtR > 0): once the trade has gone beAtR x the stop distance in profit, the stop moves
//         to the entry (from the next candle).
//   SELL: mirror. Buy side uses real prices ("up space"), sell side uses negated prices. Real = sgn * space.
import { atr as atrFn, pivotHigh, pivotLow, addPivot, swingLenFor } from '../indicators.js';

function makeSide(sgn) {
  return {
    sgn, pv: [], st: 0, lvl: NaN, protP: NaN, protW: NaN, bBar: NaN, eBar: NaN, minLo: NaN,
    stopS: NaN, entP: NaN, tgtS: NaN, lastUsedL: -1, refI: NaN, protI: NaN, swings: [],
  };
}

function spaceSeries(bars, sgn, pivSrc) {
  const n = bars.length;
  const x = { hiS: [], loS: [], op: [], cl: [], hiW: [], loW: [] };
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const hiP = pivSrc === 'Body' ? Math.max(b.o, b.c) : b.h;
    const loP = pivSrc === 'Body' ? Math.min(b.o, b.c) : b.l;
    if (sgn > 0) {
      x.hiS[i] = hiP; x.loS[i] = loP; x.op[i] = b.o; x.cl[i] = b.c; x.hiW[i] = b.h; x.loW[i] = b.l;
    } else {
      x.hiS[i] = -loP; x.loS[i] = -hiP; x.op[i] = -b.o; x.cl[i] = -b.c; x.hiW[i] = -b.l; x.loW[i] = -b.h;
    }
  }
  return x;
}

// One bar of one side. Mirrors f_ct() (drawing code removed).
function step(S, x, i, L, atrRaw, p, enable, allowNew) {
  const { hiS, loS, op, cl, hiW, loW } = x;
  const ev = [];
  const atrv = isNaN(atrRaw) ? 0 : atrRaw;

  const ph = pivotHigh(hiS, i, L);
  const pl = pivotLow(loS, i, L);
  const c = i - L;
  const lowFirst = !isNaN(ph) && !isNaN(pl) && cl[c] >= op[c];
  if (lowFirst) addPivot(S.pv, -1, pl, c, { w: loW[c] });
  if (!isNaN(ph)) addPivot(S.pv, 1, ph, c, { w: hiW[c] });
  if (!isNaN(pl) && !lowFirst) addPivot(S.pv, -1, pl, c, { w: loW[c] });

  if (!enable) S.st = 0;
  const look = enable && (S.st === 0 || (p.replaceOld && (S.st === 1 || S.st === 2)));
  if (look) {
    const pv = S.pv;
    const n = pv.length;
    let iL = -1;
    if (n >= 1) iL = pv[n - 1].typ === -1 ? n - 1 : (n >= 2 ? n - 2 : -1);
    if (allowNew && iL >= 3 && atrv > 0) {
      const l1 = pv[iL].p, l1i = pv[iL].i, h1 = pv[iL - 1].p, h1i = pv[iL - 1].i;
      const l0 = pv[iL - 2].p, h0 = pv[iL - 3].p;
      let ref = h1, refI = h1i;
      if (iL + 1 < n && pv[iL + 1].p > ref) { ref = pv[iL + 1].p; refI = pv[iL + 1].i; }
      const trendOk = !p.needTrend || (h1 > h0 && l1 > l0);
      const fresh = i - refI <= p.maxAge && l1i > S.lastUsedL;
      const structOk = trendOk && l1 > l0 && fresh && i > l1i + L;
      // LINE: the structure is in place and the line exists, but price hasn't closed through it yet.
      // Fires once per line (again only if the line moves to a new swing). Not in the Pine script, which draws the line at the break.
      if (structOk && S.st === 0 && cl[i] > l1 && !(cl[i] > ref + p.brkBuf * atrv)) {
        const key = `${refI}|${ref}|${l1i}`;
        if (S.lineKey !== key) {
          S.lineKey = key;
          S.lvl = ref; S.protP = l1; S.protW = pv[iL].w; S.refI = refI; S.protI = l1i;
          S.stopS = NaN; S.tgtS = NaN; S.entP = NaN;
          S.swings = pv.slice(Math.max(0, iL - 3)).map((q) => ({ i: q.i, p: q.p, typ: q.typ }));
          S.plannedStop = S.protW - p.stopBuf * atrv;
          ev.push('line');
        }
      }
      if (structOk && cl[i] > ref + p.brkBuf * atrv && cl[i] > l1) {
        if (S.st > 0) ev.push('replaced');
        S.st = 1; ev.push('indication');
        S.lvl = ref; S.protP = l1; S.protW = pv[iL].w; S.bBar = i; S.eBar = NaN;
        S.minLo = loW[i]; S.lastUsedL = l1i; S.stopS = NaN; S.tgtS = NaN; S.entP = NaN;
        S.refI = refI; S.protI = l1i;
        S.swings = pv.slice(Math.max(0, iL - 3)).map((q) => ({ i: q.i, p: q.p, typ: q.typ }));
        if (p.entryMode === 'On the break') {
          const sB = S.protW - p.stopBuf * atrv;
          const rB = cl[i] - sB;
          const okB = rB >= p.minRiskAtr * atrv && (p.maxRiskAtr === 0 || rB <= p.maxRiskAtr * atrv);
          if (okB) {
            S.st = 3; ev.push('entry');
            S.eBar = i; S.entP = cl[i]; S.stopS = sB; S.tgtS = cl[i] + p.rr * rB; S.be = false; S.risk0 = rB;
          } else { S.st = 0; ev.push('skipped'); }
        }
      }
    }
  }

  if ((S.st === 1 || S.st === 2) && S.bBar !== i) {
    S.minLo = Math.min(S.minLo, loW[i]);
    const touched = i > S.bBar && loW[i] <= S.lvl;
    if (touched) {
      const sS = p.stopMode === 'Protected HL/LH'
        ? S.protW - p.stopBuf * atrv
        : Math.min(S.minLo, S.lvl - p.minRiskAtr * atrv) - p.stopBuf * atrv;
      const rS = S.lvl - sS;
      const riskOk = rS >= p.minRiskAtr * atrv && (p.maxRiskAtr === 0 || rS <= p.maxRiskAtr * atrv);
      if (riskOk) {
        S.st = 3; ev.push('entry');
        S.eBar = i; S.entP = S.lvl; S.stopS = sS; S.tgtS = S.lvl + p.rr * rS; S.be = false; S.risk0 = rS;
        if (loW[i] <= S.stopS) { ev.push('stop'); S.st = 0; }
      } else { ev.push('skipped'); S.st = 0; }
    } else if (cl[i] < S.protP) { ev.push('invalidated'); S.st = 0; }
    else if (i - S.bBar > p.expireBars) { ev.push('expired'); S.st = 0; }
    else if (S.st === 1 && loW[i] <= S.lvl + p.armDist * atrv) { S.st = 2; ev.push('armed'); }
  } else if (S.st === 3) {
    let ex = null;
    if (i > S.eBar) {
      if (loW[i] <= S.stopS) ex = 'stop';
      else if (hiW[i] >= S.tgtS) ex = 'target';
      else if (p.holdBars > 0 && i - S.eBar >= p.holdBars) ex = 'time_exit';
    }
    if (ex) { ev.push(ex); S.st = 0; }
    else if (i > S.eBar && p.beAtR > 0 && !S.be && hiW[i] - S.entP >= p.beAtR * S.risk0) {
      S.stopS = S.entP; S.be = true; S.beAt = p.beAtR; ev.push('breakeven');
    }
  }
  return ev;
}

function snapshot(S) {
  const s = S.sgn;
  return {
    side: s > 0 ? 'BUY' : 'SELL',
    stage: S.st,
    stageName: ['idle', 'broken, waiting for correction', 'armed', 'in trade'][S.st],
    level: s * S.lvl,
    protected: s * S.protP,
    protectedWick: s * S.protW,
    entry: s * (isNaN(S.entP) ? S.lvl : S.entP),
    stop: s * S.stopS,
    target: s * S.tgtS,
    be: Boolean(S.be), beAt: S.beAt,
    idx: { level: S.refI, protected: S.protI, indication: S.bBar, entry: S.eBar },
    swings: S.swings.map((q) => ({ i: q.i, p: s * q.p, isHigh: (q.typ === 1) === (s > 0) })),
  };
}

export function runContinuation(bars, tf, params) {
  const L = swingLenFor(tf, params);
  const atrArr = atrFn(bars, 14);
  const xb = spaceSeries(bars, 1, params.pivSrc);
  const xs = spaceSeries(bars, -1, params.pivSrc);
  const buy = makeSide(1);
  const sell = makeSide(-1);
  const events = [];
  for (let i = 0; i < bars.length; i++) {
    const stBp = buy.st, stSp = sell.st;
    const evB = step(buy, xb, i, L, atrArr[i], params, params.trackBuy, !(params.blockOpp && stSp > 0));
    const evS = step(sell, xs, i, L, atrArr[i], params, params.trackSell, !(params.blockOpp && stBp > 0));
    for (const [S, evs] of [[buy, evB], [sell, evS]]) {
      for (const type of evs) {
        const e = { strategy: 'continuation', bar: i, t: bars[i].t, type, atr: atrArr[i], ...snapshot(S) };
        if (type === 'line') {
          e.idx = { ...e.idx, indication: NaN, entry: NaN };
          e.entry = e.level; e.stop = S.sgn * S.plannedStop; e.target = NaN;
        }
        events.push(e);
      }
    }
  }
  return { events, state: [snapshot(buy), snapshot(sell)], swingLen: L };
}

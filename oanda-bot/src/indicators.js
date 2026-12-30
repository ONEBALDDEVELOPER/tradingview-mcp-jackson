// Pine-compatible helpers. NaN stands in for Pine's na: comparisons with NaN are false, as in Pine.

// ta.atr(len): RMA of true range, seeded with the SMA of the first `len` values.
export function atr(bars, len = 14) {
  const out = new Array(bars.length).fill(NaN);
  let rma = NaN;
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const tr = i === 0 ? b.h - b.l
      : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c));
    if (i < len) {
      sum += tr;
      if (i === len - 1) { rma = sum / len; out[i] = rma; }
    } else {
      rma = (rma * (len - 1) + tr) / len;
      out[i] = rma;
    }
  }
  return out;
}

// ta.pivothigh(src, L, L) evaluated on bar i: returns src[i-L] if it is a pivot, else NaN.
// Ties: a bar to the LEFT equal to the centre cancels it, a bar to the RIGHT equal to it does not
// (so of two equal highs the older one is the pivot). Checked against TradingView in phase 2.
export function pivotHigh(src, i, L) {
  const c = i - L;
  if (c - L < 0) return NaN;
  const v = src[c];
  for (let k = 1; k <= L; k++) {
    if (!(src[c - k] < v)) return NaN;
    if (src[c + k] > v) return NaN;
  }
  return v;
}

export function pivotLow(src, i, L) {
  const c = i - L;
  if (c - L < 0) return NaN;
  const v = src[c];
  for (let k = 1; k <= L; k++) {
    if (!(src[c - k] > v)) return NaN;
    if (src[c + k] < v) return NaN;
  }
  return v;
}

export function tfSeconds(tf) {
  return { '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }[tf];
}

// Auto swing length as in both Pine scripts: <= 1H uses swingLtf, above uses swingHtf.
export function swingLenFor(tf, p) {
  return tfSeconds(tf) <= 3600 ? p.swingLtf : p.swingHtf;
}

// Alternating pivot list (high/low), keeping only the more extreme of two same-type pivots in a row.
export function addPivot(list, typ, p, idx, extra, max = 12) {
  const n = list.length;
  if (n > 0 && list[n - 1].typ === typ) {
    if (typ === 1 ? p > list[n - 1].p : p < list[n - 1].p) {
      Object.assign(list[n - 1], { p, i: idx }, extra);
    }
  } else {
    list.push({ typ, p, i: idx, ...extra });
    if (list.length > max) list.shift();
  }
  return list.length;
}

// VWAP/MVWAP/EMA crossover, ported from the user's TradingView script (Pine v3).
//   vwap  = session VWAP of hlc3 (resets each trading day, 17:00 New York, like TradingView's OANDA symbols)
//   VWAP  = ema(vwap, vwapLength)      MVWAP = ema(vwap, mvwapLength)
//   Long  = ema(close, 7) >= MVWAP and ema(close, 25) >= MVWAP and VWAP >= MVWAP   ("Buy"; Short = not Long)
//   With RSI(14): "Enter Here" = Long and 51 < RSI < 65, "Risky" = Long and RSI > 65, "WAIT" (for a dip) = Long and RSI < 51
// The script's Buy is `Crossup and rsi(close,14)`: in Pine v3 a non-zero number counts as true, so Buy = Crossup.
// Its cloud (Senkou A/B) is display only and not used by any signal, so it is not ported.

export const VWAP_DEFAULTS = { vwapLength: 21, ema1: 7, ema2: 25, rsiLimit: 65, rsiMin: 51, mvwapLength: 21 };

// Pine's ema: seeded with the first value
function ema(src, len) {
  const a = 2 / (len + 1), out = new Array(src.length).fill(NaN);
  let v = NaN;
  for (let i = 0; i < src.length; i++) {
    if (!Number.isFinite(src[i])) { out[i] = v; continue; }
    v = Number.isFinite(v) ? a * src[i] + (1 - a) * v : src[i];
    out[i] = v;
  }
  return out;
}

// Pine's rsi(close, len): RMA of gains and losses, each seeded with the SMA of the first len values
function rsi(close, len = 14) {
  const out = new Array(close.length).fill(NaN);
  let up = 0, dn = 0;
  for (let i = 1; i < close.length; i++) {
    const ch = close[i] - close[i - 1], u = Math.max(ch, 0), d = Math.max(-ch, 0);
    if (i <= len) { up += u; dn += d; if (i === len) { up /= len; dn /= len; } else continue; }
    else { up = (up * (len - 1) + u) / len; dn = (dn * (len - 1) + d) / len; }
    out[i] = dn === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / dn);
  }
  return out;
}

// trading day of a bar: the New York date after shifting 17:00 to midnight
const nyDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const sessionKey = (t) => nyDay.format(new Date((t + 7 * 3600) * 1000));

export function vwapCross(bars, p = {}) {
  const o = { ...VWAP_DEFAULTS, ...p };
  const n = bars.length, raw = new Array(n).fill(NaN);
  let key = null, pv = 0, vol = 0;
  for (let i = 0; i < n; i++) {
    const b = bars[i], k = sessionKey(b.t), v = Number.isFinite(b.v) ? b.v : 0;
    if (k !== key) { key = k; pv = 0; vol = 0; }
    pv += ((b.h + b.l + b.c) / 3) * v; vol += v;
    raw[i] = vol > 0 ? pv / vol : (b.h + b.l + b.c) / 3;
  }
  const close = bars.map((b) => b.c);
  const cv = ema(raw, o.vwapLength), mv = ema(raw, o.mvwapLength);
  const e1 = ema(close, o.ema1), e2 = ema(close, o.ema2), r = rsi(close, 14);
  const at = (i) => {
    if (i < 0 || i >= n) return null;
    const long = e1[i] >= mv[i] && e2[i] >= mv[i] && cv[i] >= mv[i];
    const prevLong = i > 0 && e1[i - 1] >= mv[i - 1] && e2[i - 1] >= mv[i - 1] && cv[i - 1] >= mv[i - 1];
    const grade = !long ? 'short' : r[i] > o.rsiLimit ? 'risky' : r[i] < o.rsiMin ? 'wait' : 'enter';
    // bars since the state last flipped (the script's Long / Short triangles)
    let age = 0;
    for (let k = i; k > 0; k--) {
      const lk = e1[k] >= mv[k] && e2[k] >= mv[k] && cv[k] >= mv[k], lk1 = e1[k - 1] >= mv[k - 1] && e2[k - 1] >= mv[k - 1] && cv[k - 1] >= mv[k - 1];
      if (lk !== lk1) break;
      age++;
    }
    return { long, flip: long !== prevLong, grade, age, rsi: r[i], ema1: e1[i], ema2: e2[i], vwap: cv[i], mvwap: mv[i], opts: o };
  };
  return { at, last: () => at(n - 1) };
}

// The checklist line for an ICC setup
export function vwapLine(vc, side, fmt = (x) => x.toFixed(2)) {
  if (!vc || !Number.isFinite(vc.mvwap) || !Number.isFinite(vc.rsi)) return null;
  const o = vc.opts, r = vc.rsi.toFixed(0);
  const state = vc.long ? `Long (EMA ${o.ema1} & ${o.ema2} above MVWAP ${fmt(vc.mvwap)})` : `Short (EMA ${o.ema1}/${o.ema2} not both above MVWAP ${fmt(vc.mvwap)})`;
  const since = vc.age === 0 ? ', flipped this candle' : `, ${vc.age} candle${vc.age === 1 ? '' : 's'} ago`;
  if (side === 'BUY') {
    if (!vc.long) return { ok: null, text: `VWAP cross: ${state}${since}: against the buy` };
    if (vc.grade === 'enter') return { ok: true, text: `VWAP cross: ${state}${since}, RSI ${r} = Enter Here` };
    if (vc.grade === 'risky') return { ok: null, text: `VWAP cross: ${state}${since}, but RSI ${r} > ${o.rsiLimit} = Risky` };
    return { ok: null, text: `VWAP cross: ${state}${since}, but RSI ${r} < ${o.rsiMin} = Wait for the dip` };
  }
  return vc.long
    ? { ok: null, text: `VWAP cross: ${state}${since}: against the sell` }
    : { ok: true, text: `VWAP cross: ${state}${since}, agrees with the sell` };
}

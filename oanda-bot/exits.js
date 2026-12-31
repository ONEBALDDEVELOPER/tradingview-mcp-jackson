// Exit-method backtest: same entries as the strategies, different ways out.
//   A  fixed 3R            stop or 3R target
//   B  fixed 8R            stop or 8R target
//   C  BE at 2R + trail    at +2R the stop moves to entry; from then on, each new confirmed swing (HL in a buy,
//                          LH in a sell) beyond the stop moves it just past that swing
//   D  half at 3R + trail  half the position closes at 3R and the stop moves to entry; the rest trails like C
// Stops and targets fill intrabar. If a candle touches both, the stop counts first (the cautious reading).
// Results are in R after spread (default 0.35 for gold), per strategy and timeframe.
//   BEn                    break-even only: at +nR the stop moves to entry; target = the configured rr (no trail)
//   node exits.js [INSTRUMENT] [--spread 0.35] [--bars 3000] [--tf 4h] [--be 1,2,3] [--only BE]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const DIR = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(DIR, '.env'), quiet: true });
const { getCandles } = await import('./src/feeds/index.js');
const { runIndication } = await import('./src/strategies/icc-indication.js');
const { runContinuation } = await import('./src/strategies/icc-continuation.js');
const { atr, pivotHigh, pivotLow, swingLenFor } = await import('./src/indicators.js');
const { paramsFor } = await import('./src/params.js');

const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? Number(args[args.indexOf(k) + 1]) : d);
const SPREAD = opt('--spread', 0.35);
const NBARS = opt('--bars', 3000);
const name = args.find((a, i) => !a.startsWith('--') && !['--spread', '--bars', '--targets', '--tf', '--be', '--only'].includes(args[i - 1])) || 'XAUUSD';
const inst = cfg.instruments.find((i) => i.name === name);
if (!inst) throw new Error(`Unknown instrument ${name}`);

// Exit simulation in "buy space": sell trades are mirrored (prices negated) so one routine handles both.
function simulate(bars, A, i0, entry, stop, side, L, method, rr = 8) {
  const s = side === 'BUY' ? 1 : -1;
  const H = (k) => (s > 0 ? bars[k].h : -bars[k].l);
  const Lo = (k) => (s > 0 ? bars[k].l : -bars[k].h);
  const C = (k) => s * bars[k].c;
  const lowSrc = bars.map((b) => (s > 0 ? b.l : -b.h));
  const e = s * entry, st0 = s * stop;
  const risk = e - st0;
  if (!(risk > 0)) return null;
  let sl = st0, trailing = false, half = 0; // half = R banked by the first half (method D)
  const beAt = /^BE[\d.]+$/.test(method) ? Number(method.slice(2)) : NaN;
  const fixedR = method === 'A' ? 3 : method === 'B' ? 8 : /^R\d+$/.test(method) ? Number(method.slice(1)) : method === 'CFG' || Number.isFinite(beAt) ? rr : NaN;
  const tgt = Number.isFinite(fixedR) ? e + fixedR * risk : NaN;
  for (let k = i0 + 1; k < bars.length; k++) {
    // 1. stop first
    if (Lo(k) <= sl) {
      const r = (sl - e) / risk;
      return method === 'D' && half ? { R: half + 0.5 * r, k } : { R: method === 'D' ? r : r, k };
    }
    // 2. fixed targets
    if (Number.isFinite(tgt) && H(k) >= tgt) return { R: (tgt - e) / risk, k };
    // 3. breakeven / partial
    if (Number.isFinite(beAt) && sl < e && H(k) >= e + beAt * risk) sl = e;
    if (method === 'C' && !trailing && H(k) >= e + 2 * risk) { sl = Math.max(sl, e); trailing = true; }
    if (method === 'D' && !half && H(k) >= e + 3 * risk) { half = 1.5; sl = Math.max(sl, e); trailing = true; }
    // 4. structure trail: a swing low confirmed on this bar (pivot at k - L), above the stop, after the entry
    if (trailing && k - L > i0) {
      const pl = pivotLow(lowSrc, k, L);
      if (!isNaN(pl) && pl - 0.1 * A[k] > sl) sl = pl - 0.1 * A[k];
    }
  }
  // still open at the end of the data: mark at the last close
  const r = (C(bars.length - 1) - e) / risk;
  return { R: method === 'D' && half ? half + 0.5 * r : r, k: bars.length - 1, open: true };
}

const STRATS = [
  ['ICC Reversal', 'indication', runIndication],
  ['ICC Breakthrough', 'continuation', runContinuation],
];
// --targets 4,5,6 adds fixed targets; --tf 1h limits the timeframes
const extra = args.includes('--targets') ? args[args.indexOf('--targets') + 1].split(',').map(Number) : [];
const METHODS = { A: 'Fixed 3R', B: 'Fixed 8R', C: 'BE at 2R, then trail', D: 'Half at 3R, trail rest' };
for (const r of extra) METHODS['R' + r] = `Fixed ${r}R`;
// --be 1,2,3: break-even at that R with the configured target; --only BE drops the other methods
const beList = args.includes('--be') ? args[args.indexOf('--be') + 1].split(',').map(Number) : [];
if (beList.length) METHODS.CFG = 'Configured (no BE)';
for (const r of beList) METHODS['BE' + r] = `BE at ${r}R, cfg target`;
if (args.includes('--only')) for (const k of Object.keys(METHODS)) if (!k.startsWith(args[args.indexOf('--only') + 1]) && k !== 'CFG') delete METHODS[k];
const TFS = args.includes('--tf') ? args[args.indexOf('--tf') + 1].split(',') : ['15m', '1h', '4h'];
const out = [];
const say = (x = '') => { out.push(x); console.log(x); };
say(`Exit methods · ${inst.name} · ${NBARS} candles per timeframe · R after ${SPREAD} spread · ${new Date().toISOString().slice(0, 16)} UTC`);
const totals = {};
for (const tf of TFS) {
  const bars = await getCandles(inst, tf, NBARS);
  const A = atr(bars, 14);
  const d = (t) => new Date(t * 1000).toISOString().slice(0, 10);
  for (const [label, key, run] of STRATS) {
    const p = paramsFor(cfg, key, tf, inst);
    const L = swingLenFor(tf, p);
    const entries = run(bars, tf, p).events.filter((e) => e.type === 'entry');
    say();
    say(`${tf.toUpperCase()} · ${label} · ${entries.length} entries · ${entries.length ? d(entries[0].t) + ' to ' + d(entries.at(-1).t) : ''}`);
    for (const [m, mName] of Object.entries(METHODS)) {
      const R = [];
      let bars_in = 0, open = 0;
      for (const e of entries) {
        const r = simulate(bars, A, e.bar, e.entry, e.stop, e.side, L, m, p.rr);
        if (r?.open) open++;
        if (!r) continue;
        const risk = Math.abs(e.entry - e.stop);
        R.push(r.R - SPREAD / risk);
        bars_in += r.k - e.bar;
      }
      const n = R.length, tot = R.reduce((a, b) => a + b, 0), win = R.filter((x) => x > 0).length;
      let eq = 0, peak = 0, dd = 0;
      for (const x of R) { eq += x; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
      const big = R.filter((x) => x >= 5).length;
      const h = Math.floor(n / 2), h1 = R.slice(0, h).reduce((a, b) => a + b, 0), h2 = R.slice(h).reduce((a, b) => a + b, 0);
      const be = R.filter((x) => Math.abs(x) < 0.15).length;
      say(`  ${mName.padEnd(24)} total ${((tot >= 0 ? '+' : '') + tot.toFixed(1) + 'R').padStart(7)}  avg ${((tot / n >= 0 ? '+' : '') + (tot / n).toFixed(2)).padStart(5)}R  win ${String(Math.round((100 * win) / n)).padStart(3)}%  5R+ ${String(big).padStart(2)}  worst drawdown ${dd.toFixed(1).padStart(5)}R  avg ${(bars_in / n).toFixed(0).padStart(3)} candles in trade  halves ${h1.toFixed(1)} / ${h2.toFixed(1)}R  ~0R exits ${be}${open ? `  open ${open}` : ''}`);
      totals[`${label}|${m}`] ??= { n: 0, tot: 0 };
      totals[`${label}|${m}`].n += n; totals[`${label}|${m}`].tot += tot;
    }
  }
}
say();
say('All timeframes together:');
for (const [label] of STRATS) for (const [m, mName] of Object.entries(METHODS)) {
  const t = totals[`${label}|${m}`];
  say(`  ${label.padEnd(17)} ${mName.padEnd(24)} ${String(t.n).padStart(4)} trades  total ${((t.tot >= 0 ? '+' : '') + t.tot.toFixed(1) + 'R').padStart(7)}  avg ${(t.tot / t.n).toFixed(2)}R`);
}
fs.mkdirSync(path.join(DIR, 'data'), { recursive: true });
fs.writeFileSync(path.join(DIR, 'data', `exits-${inst.name}.txt`), out.join('\n') + '\n');

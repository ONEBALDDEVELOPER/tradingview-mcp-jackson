// Study of the ICC Reversal's failed HH / failed LL (the "warning" stage) over history: how many were found on each
// market and timeframe, what area the failed swing formed in, and how the setups that came from each area turned out.
// Areas are judged only from candles that had closed when the failed swing was confirmed (no look-ahead):
//   Supply / Demand   a supply zone (failed HH) or demand zone (failed LL) on the same timeframe (src/zones.js rules)
//   POI               the same, on the parent timeframe (15m -> 1H, 1H -> 4H, 4H -> daily)
//   FVG               an unfilled fair value gap on the same or the parent timeframe: bearish gap for a failed HH,
//                     bullish gap for a failed LL (3-candle gap, at least 0.1 ATR, not yet traded through)
//   Resistance / Support   a daily S/R level (src/levels.js) at the failed swing
// The failed-swing zone runs from the failed swing (LH / HL) to the protected swing (HH / LL), widened by 0.25 ATR.
// Results are in R before spread, counting every trade each setup produced (re-arms included).
//   node study-failed.js [INSTRUMENT ...] [--bars 5000]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const DIR = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(DIR, '.env'), quiet: true });
const { getCandles } = await import('./src/feeds/index.js');
const { runIndication } = await import('./src/strategies/icc-indication.js');
const { paramsFor } = await import('./src/params.js');
const { findZones } = await import('./src/zones.js');
const { dailyLevels } = await import('./src/levels.js');
const { structureBias, PARENT } = await import('./src/bias.js');
const { atr: atrFn, tfSeconds } = await import('./src/indicators.js');

const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const args = process.argv.slice(2);
const NB = args.includes('--bars') ? Number(args[args.indexOf('--bars') + 1]) : 5000;
const names = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--bars');
const insts = cfg.instruments.filter((i) => !names.length || names.includes(i.name));
const PAR = { ...PARENT, '4h': '1d' };

// candles that had closed by time T
const closedBy = (arr, tf, T) => {
  const s = tfSeconds(tf);
  let hi = arr.length;
  while (hi > 0 && arr[hi - 1].t + s > T) hi--;
  return arr.slice(0, hi);
};

// unfilled fair value gaps in the last `lookback` candles
function fvgs(bars, lookback = 300) {
  const A = atrFn(bars, 14);
  const out = [];
  for (let k = Math.max(2, bars.length - lookback); k < bars.length; k++) {
    const a = A[k], b0 = bars[k - 2], b2 = bars[k];
    if (!(a > 0)) continue;
    let g = null;
    if (b2.l - b0.h >= 0.1 * a) g = { kind: 'bull', lo: b0.h, hi: b2.l, k };
    if (b0.l - b2.h >= 0.1 * a) g = { kind: 'bear', lo: b2.h, hi: b0.l, k };
    if (!g) continue;
    let filled = false;
    for (let j = k + 1; j < bars.length; j++) {
      if (g.kind === 'bull' ? bars[j].l <= g.lo : bars[j].h >= g.hi) { filled = true; break; }
    }
    if (!filled) out.push(g);
  }
  return out;
}

const overlaps = (a, lo, hi) => a.lo <= hi && lo <= a.hi;
const AREAS = ['Supply/Demand', 'POI (parent zone)', 'FVG', 'Daily S/R', 'None of these'];

const lines = [];
const say = (x = '') => { lines.push(x); console.log(x); };
say(`Failed HH / LL study · ${new Date().toISOString().slice(0, 16)} UTC · up to ${NB} candles per timeframe · R before spread`);
const grand = {};

for (const inst of insts) {
  const need = [...new Set([...cfg.timeframes, ...cfg.timeframes.map((t) => PAR[t]), '1d'])];
  const C = {};
  for (const tf of need) C[tf] = await getCandles(inst, tf, tf === '1d' ? 2000 : NB);
  for (const tf of cfg.timeframes) {
    const bars = C[tf], sec = tfSeconds(tf), A = atrFn(bars, 14);
    const p = paramsFor(cfg, 'indication', tf, inst);
    const ev = runIndication(bars, tf, p).events;
    // trades, attributed to their setup (the indication level's bar)
    const tradesBy = new Map();
    let open = null;
    for (const e of ev) {
      if (e.type === 'entry') { open = e; continue; }
      if (!open || e.side !== open.side || !['stop', 'target', 'time_exit'].includes(e.type)) continue;
      const risk = Math.abs(open.entry - open.stop);
      const px = e.type === 'stop' ? e.stop : e.type === 'target' ? e.target : bars[e.bar].c;
      const R = risk > 0 ? ((open.side === 'BUY' ? 1 : -1) * (px - open.entry)) / risk : 0;
      const key = `${open.side}|${open.idx?.level}`;
      if (!tradesBy.has(key)) tradesBy.set(key, []);
      tradesBy.get(key).push(R);
      open = null;
    }
    const seen = new Set();
    const rows = [];
    for (const w of ev.filter((e) => e.type === 'warning')) {
      const key = `${w.side}|${w.idx?.level}`;
      if (seen.has(key)) continue; // the same setup warned again
      seen.add(key);
      const i = w.bar, T = bars[i].t + sec, a = A[i];
      if (!(a > 0) || i < 100) continue;
      const sell = w.side === 'SELL';
      const lo = Math.min(w.liquidity, w.protected) - 0.25 * a, hi = Math.max(w.liquidity, w.protected) + 0.25 * a;
      const past = bars.slice(0, i + 1);
      const want = sell ? 'supply' : 'demand';
      const tags = new Set();
      if (findZones(past).some((z) => z.kind === want && overlaps(z, lo, hi))) tags.add('Supply/Demand');
      const pBars = closedBy(C[PAR[tf]], PAR[tf], T);
      if (pBars.length > 60 && findZones(pBars).some((z) => z.kind === want && overlaps(z, lo, hi))) tags.add('POI (parent zone)');
      const gk = sell ? 'bear' : 'bull';
      if (fvgs(past).some((g) => g.kind === gk && overlaps(g, lo, hi)) || (pBars.length > 60 && fvgs(pBars).some((g) => g.kind === gk && overlaps(g, lo, hi)))) tags.add('FVG');
      const dBars = closedBy(C['1d'], '1d', T);
      if (dailyLevels(dBars).levels.some((l) => l.price >= lo && l.price <= hi)) tags.add('Daily S/R');
      if (!tags.size) tags.add('None of these');
      const db = dBars.length > 60 ? structureBias(dBars) : null;
      // everything the setup did after the warning (a CHoCH can come on the same candle)
      const later = ev.filter((e) => e !== w && e.t >= w.t && e.type !== 'warning' && e.side === w.side && e.idx?.level === w.idx?.level).map((e) => e.type);
      const R = tradesBy.get(key) || [];
      rows.push({
        sell, tags, choch: later.includes('choch'), sweep: later.includes('sweep'), armed: later.includes('armed'), entered: R.length > 0, R,
        wins: R.filter((x) => x > 0.15).length, flat: R.filter((x) => Math.abs(x) <= 0.15).length, losses: R.filter((x) => x < -0.15).length,
        withDaily: db && (sell ? db.bias === 'bearish' : db.bias === 'bullish'),
      });
    }
    const muted = inst.mute?.indication?.includes(tf);
    const from = new Date(bars[0].t * 1000).toISOString().slice(0, 10);
    say();
    say(`${inst.name} ${tf.toUpperCase()}${muted ? ' (alerts muted)' : ''} · ${from} to now · ${rows.length} failed swings: ${rows.filter((r) => r.sell).length} failed HH, ${rows.filter((r) => !r.sell).length} failed LL`);
    const stat = (rs) => {
      const tr = rs.flatMap((r) => r.R), tot = tr.reduce((x, y) => x + y, 0), win = tr.filter((x) => x > 0).length;
      return `${String(rs.length).padStart(4)} setups · CHoCH ${String(Math.round((100 * rs.filter((r) => r.choch).length) / (rs.length || 1))).padStart(3)}% · ${String(tr.length).padStart(3)} trades · win ${String(Math.round((100 * win) / (tr.length || 1))).padStart(3)}% · ${((tot >= 0 ? '+' : '') + tot.toFixed(1)).padStart(6)}R · ${tr.length ? ((tot / tr.length >= 0 ? '+' : '') + (tot / tr.length).toFixed(2)) : '   - '}R/trade`;
    };
    for (const ar of AREAS) {
      const rs = rows.filter((r) => r.tags.has(ar));
      if (rs.length) say(`  ${ar.padEnd(18)} ${stat(rs)}`);
    }
    const wd = rows.filter((r) => r.withDaily), ad = rows.filter((r) => r.withDaily === false);
    say(`  ${'with daily trend'.padEnd(18)} ${stat(wd)}`);
    say(`  ${'against daily'.padEnd(18)} ${stat(ad)}`);
    // the funnel: failed swing -> CHoCH -> sweep -> armed -> entry -> result
    for (const [lab, rs] of [['failed HH (sells)', rows.filter((r) => r.sell)], ['failed LL (buys) ', rows.filter((r) => !r.sell)]]) {
      const n = rs.length, pc = (k) => `${rs.filter((r) => r[k]).length} (${Math.round((100 * rs.filter((r) => r[k]).length) / (n || 1))}%)`;
      const tr = rs.flatMap((r) => r.R), tot = tr.reduce((x, y) => x + y, 0);
      const w = rs.reduce((a, r) => a + r.wins, 0), l = rs.reduce((a, r) => a + r.losses, 0), z = rs.reduce((a, r) => a + r.flat, 0);
      say(`  funnel ${lab} ${String(n).padStart(3)} → CHoCH ${pc('choch')} → sweep ${pc('sweep')} → armed ${pc('armed')} → traded ${pc('entered')} · ${tr.length} trades: ${w} won, ${l} lost${z ? `, ${z} flat` : ''} · ${(tot >= 0 ? '+' : '') + tot.toFixed(1)}R`);
      const F = (grand[`funnel|${tf}|${lab}`] ??= { n: 0, choch: 0, sweep: 0, armed: 0, entered: 0, tr: 0, w: 0, l: 0, tot: 0 });
      F.n += n; for (const k of ['choch', 'sweep', 'armed', 'entered']) F[k] += rs.filter((r) => r[k]).length;
      F.tr += tr.length; F.w += w; F.l += l; F.tot += tot;
    }
    for (const r of rows) {
      for (const ar of [...r.tags, 'ALL']) {
        const g = (grand[`${tf}|${ar}`] ??= { n: 0, tr: [] });
        g.n++; g.tr.push(...r.R);
      }
    }
  }
}
say();
say('Funnel, all markets together:');
for (const tf of cfg.timeframes) for (const lab of ['failed HH (sells)', 'failed LL (buys) ']) {
  const F = grand[`funnel|${tf}|${lab}`];
  if (!F) continue;
  const pc = (x) => `${x} (${Math.round((100 * x) / (F.n || 1))}%)`;
  say(`  ${tf.toUpperCase().padEnd(4)} ${lab} ${String(F.n).padStart(3)} → CHoCH ${pc(F.choch)} → sweep ${pc(F.sweep)} → armed ${pc(F.armed)} → traded ${pc(F.entered)} · ${F.tr} trades: ${F.w} won, ${F.l} lost · ${(F.tot >= 0 ? '+' : '') + F.tot.toFixed(1)}R`);
}
say();
say('All markets together, by timeframe and area:');
for (const tf of cfg.timeframes) for (const ar of ['ALL', ...AREAS]) {
  const g = grand[`${tf}|${ar}`];
  if (!g) continue;
  const tot = g.tr.reduce((x, y) => x + y, 0);
  say(`  ${tf.toUpperCase().padEnd(4)} ${ar.padEnd(18)} ${String(g.n).padStart(4)} setups · ${String(g.tr.length).padStart(3)} trades · win ${String(Math.round((100 * g.tr.filter((x) => x > 0).length) / (g.tr.length || 1))).padStart(3)}% · ${((tot >= 0 ? '+' : '') + tot.toFixed(1)).padStart(6)}R`);
}
fs.writeFileSync(path.join(DIR, 'data', 'failed-study.txt'), lines.join('\n') + '\n');
console.log('\nSaved data/failed-study.txt');

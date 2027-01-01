// Checklist backtest: replays both strategies on history and grades every trade with the same rule checklist the
// alerts use, built only from what was known when the trade entered (no look-ahead):
//   higher-timeframe structure from HTF candles that had CLOSED by then, zones and daily S/R from earlier candles,
//   the other strategy's state at that bar.
// Then compares "take every trade" with "take only trades the checklist passes", and shows each rule's effect.
//   node backtest.js                 all instruments in config.json, 15m / 1h / 4h
//   node backtest.js XAUUSD 1h       one instrument and timeframe
//   node backtest.js --bars 3000     candles per timeframe (default 3000; max 5000)
//   node backtest.js --set strategies.indication.rr=3   try a setting without editing config.json
// Results are in R (risk multiples) and do not include spread or slippage.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const DIR = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(DIR, '.env'), quiet: true });

const { getCandles } = await import('./src/feeds/index.js');
const { runIndication } = await import('./src/strategies/icc-indication.js');
const { runContinuation } = await import('./src/strategies/icc-continuation.js');
const { findZones } = await import('./src/zones.js');
const { dailyLevels } = await import('./src/levels.js');
const { structureBias, HTF, PARENT, legContext, breakthroughOk } = await import('./src/bias.js');
const { buildChecklist } = await import('./src/analysis.js');
const { tfSeconds } = await import('./src/indicators.js');
const { paramsFor } = await import('./src/params.js');
const { vwapCross } = await import('./src/vwapcross.js');

const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const args0 = process.argv.slice(2);
// --set strategies.indication.rr=3 : try a setting without editing config.json (repeatable)
const sets = [];
const args = [];
for (let i = 0; i < args0.length; i++) {
  if (args0[i] === '--set') { sets.push(args0[++i]); continue; }
  args.push(args0[i]);
}
for (const kv of sets) {
  const [k, v] = kv.split('=');
  const keys = k.split('.');
  let o = cfg;
  for (const x of keys.slice(0, -1)) o = o[x];
  o[keys.at(-1)] = isNaN(Number(v)) ? (v === 'true' ? true : v === 'false' ? false : v) : Number(v);
}
const barsArg = args.indexOf('--bars');
const NBARS = barsArg >= 0 ? Number(args[barsArg + 1]) : 3000;
const pos = args.filter((a, i) => !a.startsWith('--') && (barsArg < 0 || i !== barsArg + 1));
const instruments = pos[0] ? cfg.instruments.filter((i) => i.name === pos[0]) : cfg.instruments;
const tfs = pos[1] ? [pos[1]] : ['15m', '1h', '4h'];
const STRAT = {
  indication: { name: 'ICC Reversal', run: runIndication },
  continuation: { name: 'ICC Breakthrough', run: runContinuation },
};

// candles that had closed by time T (bar open time + its length <= T)
const closedBy = (arr, tf, T) => {
  const s = tfSeconds(tf);
  let hi = arr.length;
  while (hi > 0 && arr[hi - 1].t + s > T) hi--;
  return arr.slice(0, hi);
};

// Rules that decide the verdict, grouped so each one's effect can be measured on its own.
const RULES = [
  ['Main leg (with parent)', (l) => /^Main leg|^Pullback leg|^New leg|^Against the|no clear main leg|^Plan void/.test(l.text)],
  ['Confirmed by parent', (l) => /^Confirmed|^Early/.test(l.text)],
  ['At a parent swing turn', (l) => /^At a .* swing turn|^Mid-leg on the/.test(l.text)],
  ['At a parent level', (l) => /^Formed at|^Not at a/.test(l.text)],
  ['Higher layers agree', (l) => /agrees \(|structure broken|^1D (mixed|bullish|bearish|unclear)|^4H (mixed|bullish|bearish|unclear)/.test(l.text) && !/leg/.test(l.text)],
  ['Zone at level', (l) => /zone/.test(l.text)],
  ['Path to target clear', (l) => /in the way|between entry and target/.test(l.text)],
  ['Not chasing', (l) => /ATR from the level|ATR (below|above) the level/.test(l.text)],
  ['Swept liquidity', (l) => /swept/i.test(l.text)],
  ['VWAP cross agrees', (l) => /^VWAP cross/.test(l.text)],
  ['No conflict', (l) => /Conflict/.test(l.text)],
];

const fmtR = (x) => (x >= 0 ? '+' : '') + x.toFixed(1);
function stats(trades) {
  const n = trades.length;
  const tot = trades.reduce((a, t) => a + t.R, 0);
  const wins = trades.filter((t) => t.R > 0).length;
  // worst run of losses in R, to show how deep the swings get
  let peak = 0, eq = 0, dd = 0;
  for (const t of trades) { eq += t.R; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
  return { n, tot, avg: n ? tot / n : 0, win: n ? (100 * wins) / n : 0, dd };
}
const row = (label, s) => `  ${label.padEnd(34)} ${String(s.n).padStart(4)} trades  win ${s.win.toFixed(0).padStart(3)}%  total ${fmtR(s.tot).padStart(6)}R  avg ${fmtR(s.avg).padStart(5)}R  worst drawdown ${s.dd.toFixed(1)}R`;

const all = [];
for (const inst of instruments) {
  const need = [...new Set([...tfs, ...tfs.flatMap((t) => HTF[t] || []), '1d'])];
  const candles = {};
  for (const tf of need) candles[tf] = await getCandles(inst, tf, tf === '1d' ? 2000 : NBARS);
  for (const tf of tfs) {
    const bars = candles[tf];
    const sec = tfSeconds(tf);
    const res = {};
    for (const [k, s] of Object.entries(STRAT)) res[k] = s.run(bars, tf, paramsFor(cfg, k, tf, inst));
    const vc = vwapCross(bars, cfg.vwapCross);
    for (const [k, s] of Object.entries(STRAT)) {
      const otherKey = k === 'indication' ? 'continuation' : 'indication';
      let open = null;
      for (const e of res[k].events) {
        if (e.type === 'entry') { open = e; continue; }
        if (!open || e.side !== open.side || !['stop', 'target', 'time_exit'].includes(e.type)) continue;
        const sg = open.side === 'BUY' ? 1 : -1;
        const risk = Math.abs(open.entry - open.stop);
        const px = e.type === 'stop' ? e.stop : e.type === 'target' ? e.target : bars[e.bar].c;
        const R = risk > 0 ? (sg * (px - open.entry)) / risk : 0;

        // What was known when the entry candle closed
        const i = open.bar;
        const T = bars[i].t + sec;
        const htfBias = {};
        for (const h of HTF[tf] || []) {
          const hb = closedBy(candles[h], h, T);
          if (hb.length > 30) htfBias[h] = structureBias(hb);
        }
        const past = bars.slice(0, i + 1);
        const zones = findZones(past);
        const daily = dailyLevels(closedBy(candles['1d'], '1d', T));
        const parentTf = PARENT[tf];
        const parentLevels = dailyLevels(closedBy(candles[parentTf], parentTf, T));
        const oRes = STRAT[otherKey].run(past, tf, paramsFor(cfg, otherKey, tf, inst));
        const oAct = oRes.state.find((x) => x.stage > 0);
        const other = oAct && { ...oAct, strategyName: STRAT[otherKey].name };
        const cl = buildChecklist(open, {
          tf, inst, htfBias, zones, lastClose: bars[i].c, cfg: cfg.checklist, params: paramsFor(cfg, k, tf, inst), other,
          fmt: (p) => (Number.isFinite(p) ? p.toFixed(2) : '-'), tfSec: sec, daily, parentTf, parentLevels, vwap: vc.at(i),
        });
        // the instrument-validation line is about the rule book's scope, not the market: ignore it here
        const lines = cl.lines.filter((l) => !/not yet validated/.test(l.text));
        const rule = {};
        for (const [name, m] of RULES) {
          const ls = lines.filter(m);
          if (ls.length) rule[name] = ls.some((l) => l.ok === 'info') ? (ls.some((l) => l.pass ?? l.swept) ? 'pass' : 'caution')
            : ls.every((l) => l.ok === true) ? 'pass' : ls.some((l) => l.ok === false) ? 'fail' : 'caution';
        }
        rule['No conflict'] ??= 'pass'; // the checklist only adds a line when there IS a conflict
        all.push({
          inst: inst.name, tf, strat: k, side: open.side, t: open.t, R, exit: e.type, rule,
          leg: (() => { const pb = htfBias[parentTf]; const ext = k === 'indication' ? (open.side === 'SELL' ? Math.max(open.liquidity, open.protected) : Math.min(open.liquidity, open.protected)) : open.protected;
            const lg = legContext(pb, open.side, ext); return lg && { main: lg.main, withLeg: lg.withLeg, void: lg.void, turn: lg.atExtreme, ok: breakthroughOk(lg, pb, open) }; })(),
          fails: lines.filter((l) => l.ok === false).length,
          cautions: lines.filter((l) => l.ok === null).length,
        });
        open = null;
      }
    }
  }
}

const out = [];
const say = (s = '') => { out.push(s); console.log(s); };
const span = (ts) => {
  const d = (x) => new Date(x * 1000).toISOString().slice(0, 10);
  return ts.length ? `${d(Math.min(...ts))} to ${d(Math.max(...ts))}` : '';
};
say(`Checklist backtest · ${new Date().toISOString().slice(0, 16)} UTC · ${NBARS} candles per timeframe · R before spread${sets.length ? ' · ' + sets.join(', ') : ''}`);
for (const inst of instruments) for (const tf of tfs) for (const k of Object.keys(STRAT)) {
  const T = all.filter((t) => t.inst === inst.name && t.tf === tf && t.strat === k);
  if (!T.length) continue;
  say();
  say(`${inst.name} ${tf.toUpperCase()} · ${STRAT[k].name} · ${span(T.map((t) => t.t))}`);
  say(row('Every trade', stats(T)));
  say(row('Checklist passes (no ❌)', stats(T.filter((t) => t.fails === 0))));
  say(row('Checklist fails (any ❌)', stats(T.filter((t) => t.fails > 0))));
  say(row('Clean pass (no ❌, max 1 ⚠️)', stats(T.filter((t) => t.fails === 0 && t.cautions <= 1))));
}

// Each rule on its own, across everything: does passing it improve the average trade?
say();
say('Each rule on its own (all instruments and timeframes together):');
for (const k of Object.keys(STRAT)) {
  say(` ${STRAT[k].name}`);
  const T = all.filter((t) => t.strat === k);
  for (const [name] of RULES) {
    const p = T.filter((t) => t.rule[name] === 'pass'), f = T.filter((t) => t.rule[name] && t.rule[name] !== 'pass');
    if (!p.length && !f.length) continue;
    const sp = stats(p), sf = stats(f);
    say(`  ${name.padEnd(24)} pass: ${String(sp.n).padStart(3)} trades avg ${fmtR(sp.avg).padStart(5)}R   not: ${String(sf.n).padStart(3)} trades avg ${fmtR(sf.avg).padStart(5)}R`);
  }
}

fs.mkdirSync(path.join(DIR, 'data'), { recursive: true });
fs.writeFileSync(path.join(DIR, 'data', 'backtest.txt'), out.join('\n') + '\n');
fs.writeFileSync(path.join(DIR, 'data', 'backtest-trades.json'), JSON.stringify(all, null, 1));
console.log(`\nSaved data/backtest.txt and data/backtest-trades.json (${all.length} trades)`);

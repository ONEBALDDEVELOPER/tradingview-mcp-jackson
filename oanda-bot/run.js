#!/usr/bin/env node
// ICC signal bot, phase 1: alerts only.
//   node run.js                 run forever, checking after every 15-minute candle close
//   node run.js --once          one check, then exit
//   node run.js --cron          one check for a scheduler (GitHub Actions): no repeated startup message
//   node run.js --dry-run       print alerts and save charts to data/charts/ instead of sending
//   node run.js --scan          print the current stage of every instrument/timeframe
//   node run.js --history XAUUSD 1h [--chart]   list every signal in the loaded bars (for checking against TradingView)
//   node run.js --test-telegram send a sample chart to Telegram (or list chat ids if TELEGRAM_CHAT_ID is missing)
//   node run.js --ask "whats the update?"   print the reply the bot would send to that Telegram question
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCandles, feedFor, getPrice } from './src/feeds/index.js';
import { oandaConfigured, listInstruments } from './src/feeds/oanda.js';
import { runIndication } from './src/strategies/icc-indication.js';
import { runContinuation } from './src/strategies/icc-continuation.js';
import { findZones } from './src/zones.js';
import { paramsFor } from './src/params.js';
import { vwapCross } from './src/vwapcross.js';
import { dailySwing } from './src/dailyswing.js';
import { dailyLevels, levelsToDraw } from './src/levels.js';
import { structureBias, HTF, PARENT, legContext } from './src/bias.js';
import { buildChecklist, renderChecklist } from './src/analysis.js';
import { renderChart, decimalsFor } from './src/chart.js';
import { positionSize } from './src/risk.js';
import { tfSeconds } from './src/indicators.js';
import * as tg from './src/telegram.js';
import { writeCommentary, commentaryEnabled } from './src/commentary.js';
import { briefingPart } from './src/reports.js';
import { answer, COMMANDS, needsLongBars, parseQuestion, sessionClosePost } from './src/chat.js';
import { sessionList, SESSION_DEFAULTS } from './src/sessions.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(DIR, '.env'), quiet: true });
const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const DATA = path.join(DIR, 'data');
const STATE_FILE = path.join(DATA, 'state.json');
const LOG_FILE = path.join(DATA, 'signals.jsonl');
const CHART_DIR = path.join(DATA, 'charts');
fs.mkdirSync(CHART_DIR, { recursive: true });

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const DRY = has('--dry-run') || !tg.telegramConfigured();

const STRAT_NAME = { indication: 'ICC Reversal', continuation: 'ICC Breakthrough' };
const SHORT = { indication: 'reversal', continuation: 'breakthrough' };

const TEXT = {
  indication: {
    warning: (e, f) => `Failed ${e.side === 'SELL' ? 'HH' : 'LL'} (warning only). Watch the indication level ${f(e.level)}: a candle CLOSE ${e.side === 'SELL' ? 'below' : 'above'} it = CHoCH.`,
    choch: (e, f) => `CHoCH. Closed ${e.side === 'SELL' ? 'below' : 'above'} ${f(e.level)}. Wait for the correction back to the level (a sweep of ${f(e.liquidity)} is not needed).`,
    sweep: (e, f) => `Liquidity at ${f(e.liquidity)} swept. Watch for price back at the indication level ${f(e.level)}.`,
    armed: (e, f) => `ARMED. ${e.side === 'SELL' ? 'Sell' : 'Buy'} stop at ${f(e.level)}; entry needs a candle CLOSE through it.`,
    entry: (e, f) => `ENTRY. Price closed through the indication level ${f(e.level)}.`,
    invalidated: (e, f) => `INVALIDATED. Closed ${e.side === 'SELL' ? 'above' : 'below'} the protected level ${f(e.protected)}.`,
    expired: () => `EXPIRED. Too many bars since the CHoCH.`,
    stop: (e, f) => (e.be ? `Break-even STOP hit at ${f(e.stop)} (0R, before spread).` : `STOP hit at ${f(e.stop)}.`),
    breakeven: (e, f) => `Stop moved to BREAK-EVEN at ${f(e.stop)} (the entry): the trade reached +${e.beAt}R. Target ${f(e.target)} unchanged; it can no longer lose.`,
    rearmed: (e, f) => `Structure intact (no close beyond ${f(e.protected)}): setup RE-ARMED, waiting for price back at ${f(e.level)}.`,
    target: (e, f) => `TARGET hit at ${f(e.target)}.`,
    time_exit: () => `Time exit (max bars in trade).`,
  },
  continuation: {
    line: (e, f) => `Breakthrough line drawn at ${f(e.level)} (the ${e.side === 'SELL' ? 'swing low under the LH' : 'swing high above the HL'}). Watch for a candle CLOSE ${e.side === 'SELL' ? 'below' : 'above'} it = indication. A wick through it is a sweep, not a break. Invalid on a close ${e.side === 'SELL' ? 'above' : 'below'} ${f(e.protected)}.`,
    indication: (e, f) => `Indication. Closed ${e.side === 'BUY' ? 'above' : 'below'} the swing = new ${e.side === 'BUY' ? 'HH' : 'LL'} at ${f(e.level)}. Invalid on a close ${e.side === 'BUY' ? 'below' : 'above'} ${f(e.protected)}.`,
    armed: (e, f) => `ARMED. Price is correcting toward the line ${f(e.level)}.`,
    entry: (e, f) => `ENTRY at ${f(e.entry)}.`,
    invalidated: (e, f) => `INVALIDATED. Closed ${e.side === 'BUY' ? 'below' : 'above'} the protected level ${f(e.protected)}.`,
    expired: () => `EXPIRED. Too many bars since the break.`,
    stop: (e, f) => (e.be ? `Break-even STOP hit at ${f(e.stop)} (0R, before spread).` : `STOP hit at ${f(e.stop)}.`),
    breakeven: (e, f) => `Stop moved to BREAK-EVEN at ${f(e.stop)} (the entry): the trade reached +${e.beAt}R. Target ${f(e.target)} unchanged; it can no longer lose.`,
    target: (e, f) => `TARGET hit at ${f(e.target)}.`,
    time_exit: () => `Time exit (max bars in trade).`,
    skipped: () => `Skipped: stop distance outside the min/max risk.`,
    replaced: () => `Replaced by a fresher break.`,
  },
};

// ---------- state ----------
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { lastBar: {}, sent: [] }; }
}
function saveState(s) {
  s.sent = s.sent.slice(-3000);
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1));
}
const log = (obj) => fs.appendFileSync(LOG_FILE, JSON.stringify(obj) + '\n');

// ---------- analysis of one series ----------
function analyse(bars, tf, inst) {
  return {
    ind: runIndication(bars, tf, paramsFor(cfg, 'indication', tf, inst)),
    cont: runContinuation(bars, tf, paramsFor(cfg, 'continuation', tf, inst)),
    zones: findZones(bars),
  };
}

const utc = (t) => new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

async function buildAlert(inst, tf, bars, ev, a, htfBias, usdJpy, candles) {
  const daily = dailyLevels(candles['1d']);
  const parentTf = PARENT[tf];
  const parentLevels = candles[parentTf] ? dailyLevels(candles[parentTf]) : null;
  const f = (p) => (Number.isFinite(p) ? p.toFixed(decimalsFor(bars[bars.length - 1].c)) : '-');
  const params = paramsFor(cfg, ev.strategy, tf, inst);
  const otherRes = ev.strategy === 'indication' ? a.cont : a.ind;
  const otherActive = otherRes.state.find((s) => s.stage > 0);
  const other = otherActive && { ...otherActive, strategyName: STRAT_NAME[ev.strategy === 'indication' ? 'continuation' : 'indication'] };
  const cl = buildChecklist(ev, {
    tf, inst, htfBias, zones: a.zones, lastClose: bars[ev.bar].c, cfg: cfg.checklist, params, other, fmt: f, tfSec: tfSeconds(tf), daily, parentTf, parentLevels,
    vwap: cfg.vwapCross?.enabled === false ? null : vwapCross(bars, cfg.vwapCross).at(ev.bar),
  });

  const name = inst.label || inst.name;
  const dot = ev.side === 'BUY' ? '🟢' : '🔴';
  const stage = (TEXT[ev.strategy][ev.type] || (() => ev.type))(ev, f);
  // reversal entries the checklist marks WAIT are flagged SKIP, without a position size. Backtest 2027-01-01
  // (5000 candles, alerted markets): skipping them kept +138.9R over 111 trades vs +127.9R over 198, worst run -6R vs -20R
  const skip = ev.strategy === 'indication' && ev.type === 'entry' && cl.lines.some((l) => l.ok === false);
  const lines = [
    `${dot} <b>${ev.side} · ${tg.html(name)} ${tf.toUpperCase()}</b> · ${STRAT_NAME[ev.strategy]}`,
    ...(skip ? [`⛔ <b>SKIP</b> (checklist WAIT: ${cl.lines.filter((l) => l.ok === false).length} rule(s) fail, see ❌ below)`] : []),
    tg.html(stage),
  ];
  if (ev.type === 'warning') {
    lines.push(`Level <b>${f(ev.level)}</b> · liquidity ${f(ev.liquidity)} · invalid ${ev.side === 'SELL' ? 'above' : 'below'} <b>${f(ev.protected)}</b> · now ${f(bars[bars.length - 1].c)}`);
  }
  if (ev.type === 'line' && Number.isFinite(ev.stop)) {
    lines.push(`Line <b>${f(ev.level)}</b> · planned SL <b>${f(ev.stop)}</b> (beyond the protected ${ev.side === 'SELL' ? 'LH' : 'HL'}) · now ${f(bars[bars.length - 1].c)}`);
  }
  const tradeStages = ['armed', 'entry', 'choch', 'indication', 'rearmed'];
  if (tradeStages.includes(ev.type) && Number.isFinite(ev.stop) && Number.isFinite(ev.target)) {
    lines.push(`Entry <b>${f(ev.entry)}</b> · SL <b>${f(ev.stop)}</b> · TP <b>${f(ev.target)}</b> (${params.rr}R)${ev.type === 'choch' ? ' (planned)' : ''}`);
    const sz = skip ? null : await positionSize(inst, feedFor(inst), ev.entry, ev.stop, cfg, usdJpy);
    if (sz && Number.isFinite(sz.units)) {
      const lots = sz.lots != null ? `${sz.lots.toFixed(2)} lots (${Math.round(sz.units)} units)` : `${sz.units.toFixed(2)} units`;
      lines.push(`Size: ${lots} · risk ${sz.riskAmt.toFixed(0)} ${sz.currency} (${cfg.risk.riskPercent}%${sz.source === 'config' ? ', config balance' : ''})`);
    } else if (sz?.note) lines.push(`Size: ${tg.html(sz.note)}`);
  }
  const setupStages = ['line', 'warning', 'choch', 'sweep', 'armed', 'entry', 'indication', 'rearmed'];
  // the daily swing: the frame every lower-timeframe setup sits in
  const ds = setupStages.includes(ev.type) && candles['1d']?.length ? dailySwing(structureBias(candles['1d']), bars[bars.length - 1].c, f) : null;
  if (ds) lines.push('', `📅 ${tg.html(ds.text)}`, `<i>${tg.html(ds.lean)}</i>`);
  if (setupStages.includes(ev.type)) lines.push('', `<i>${tg.html(cl.verdict)}</i>`, tg.html(renderChecklist(cl)));
  lines.push('', `Bar close ${utc(ev.t + tfSeconds(tf))}`);
  let png = null;
  if (cfg.notify.photo.includes(ev.type)) {
    png = renderChart({
      bars, ev, zones: a.zones, daily: levelsToDraw(daily),
      title: `${name} · ${tf.toUpperCase()} · ${ev.side} ${ev.type.toUpperCase()}`,
      subtitle: `${STRAT_NAME[ev.strategy]} · ${feedFor(inst).feed.toUpperCase()} ${feedFor(inst).symbol} · ${utc(ev.t)}`,
    }).png;
  }

  if (png && commentaryEnabled(cfg) && cfg.commentary?.stages?.includes(ev.type)) {
    const facts = {
      instrument: name, timeframe: tf, strategy: STRAT_NAME[ev.strategy], side: ev.side, stage: ev.type,
      stageText: stage, barCloseUtc: utc(ev.t + tfSeconds(tf)), lastClose: f(bars[bars.length - 1].c),
      level: f(ev.level), protectedLevel: f(ev.protected), liquidity: ev.liquidity != null ? f(ev.liquidity) : undefined,
      liquiditySwept: ev.swept, entry: f(ev.entry), stop: f(ev.stop), target: f(ev.target), rr: params.rr,
      atr: f(ev.atr), higherTimeframes: htfBias, zone: cl.zone || 'none at the level',
      checklistVerdict: cl.verdict, checklist: cl.lines.map((l) => `${l.ok === true ? 'PASS' : l.ok === false ? 'FAIL' : l.ok === 'info' ? 'INFO' : 'CAUTION'}: ${l.text}`),
      instrumentValidated: Boolean(inst.validated),
      dailyLevelsNearPrice: levelsToDraw(daily).map((l) => `${l.label} ${f(l.price)}${l.tags.length ? ' (' + l.tags.join(', ') + ')' : ''}`),
    };
    const take = await writeCommentary(png, facts, cfg);
    if (take) lines.splice(lines.length - 2, 0, '', `🧠 <b>Claude</b>\n${tg.html(take)}`);
  }
  const caption = lines.join('\n');
  return { caption, png, checklist: cl, skip };
}

async function deliver(alert, fileTag) {
  if (DRY) {
    console.log('\n' + alert.caption.replace(/<[^>]+>/g, ''));
    if (alert.png) {
      const p = path.join(CHART_DIR, `${fileTag}.png`);
      fs.writeFileSync(p, alert.png);
      console.log(`[chart] ${p}`);
    }
    return;
  }
  if (alert.png) await tg.sendPhoto(alert.png, alert.caption);
  else await tg.sendMessage(alert.caption);
  await tg.toChannel(alert.caption, alert.png);
}

// ---------- one check of everything ----------
const barsFor = (tf) => cfg.barsToLoadByTf?.[tf] ?? cfg.barsToLoad;

async function fetchAll(inst, tfs) {
  const out = {};
  for (const tf of tfs) out[tf] = await getCandles(inst, tf, barsFor(tf));
  return out;
}

function htfBiasFor(tf, candles) {
  const b = {};
  for (const h of HTF[tf] || []) if (candles[h]?.length) b[h] = structureBias(candles[h]);
  return b;
}

// One line per active setup. A trade shows its real entry, stop, target and how it stands now, and says so when
// the bot never alerted it (it opened before the bot started, or its timeframe or strategy was muted or filtered).
function setupLine(inst, tf, bars, s, state) {
  const f = (p) => p.toFixed(decimalsFor(bars[bars.length - 1].c));
  const head = `${s.side === 'BUY' ? '🟢' : '🔴'} ${inst.label || inst.name} ${tf}: ${SHORT[s.strat]} ${s.side} ${s.stageName}`;
  if (s.stageName !== 'in trade' || !Number.isFinite(s.entry) || !Number.isFinite(s.stop)) return `${head} @ ${f(s.level)}`;
  const eb = bars[s.idx?.entry];
  const px = bars[bars.length - 1].c;
  const risk = Math.abs(s.entry - s.stop);
  const r = risk > 0 ? (s.side === 'SELL' ? s.entry - px : px - s.entry) / risk : NaN;
  const since = eb ? ` since ${new Date(eb.t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` : '';
  const entryId = eb && `${inst.name}|${tf}|${s.strat}|${s.side}|entry|${eb.t}`;
  const alerted = eb && state?.sent?.includes(entryId);
  const skipped = eb && state?.skipped?.includes(entryId);
  return `${head}${skipped ? ' (⛔ skipped)' : ''}${since} · entry ${f(s.entry)} · SL ${f(s.stop)} · TP ${f(s.target)}${Number.isFinite(r) ? ` · now ${r >= 0 ? '+' : ''}${r.toFixed(1)}R` : ''}${alerted ? '' : ' · no entry alert was sent'}`;
}

// A setup is identified by its level's bar. Once one of its stages was alerted, all later stages follow.
const START_STAGES = ['line', 'warning', 'choch', 'sweep', 'armed', 'entry', 'indication', 'rearmed'];
function passesHtfFilter(state, key, tf, ev, htfBias) {
  state.setups ??= [];
  const setupId = `${key}|${ev.strategy}|${ev.side}|${ev.idx?.level}`;
  const known = state.setups.includes(setupId);
  let pass = known;
  if (!known && START_STAGES.includes(ev.type)) {
    // reversals: near the end of the parent's current leg; breakthroughs: only on the parent's main leg; never once void.
    // (The checklist uses the stricter swing-turn test and allows pullback-leg breakthroughs; as filters those cost
    // profit in the gold backtest of 2026-12-30, so the alert filter keeps the looser rules.)
    const pb = htfBias[PARENT[tf]];
    const rev = ev.strategy === 'indication';
    const ext = rev ? (ev.side === 'SELL' ? Math.max(ev.liquidity, ev.protected) : Math.min(ev.liquidity, ev.protected)) : ev.protected;
    const lg = legContext(pb, ev.side, ext);
    pass = !cfg.notify.htfFilter?.[tf] || Boolean(lg && !lg.void && (rev ? lg.nearLegEnd : lg.main === true));
  }
  // a trade the bot never alerted (it opened before the bot started): still send its exit, with a note
  if (!known && !cfg.notify.htfFilter?.[tf] && ['stop', 'target', 'time_exit', 'breakeven'].includes(ev.type)) return true;
  if (pass && !known) { state.setups.push(setupId); state.setups = state.setups.slice(-500); }
  return pass;
}

async function cycle(state, { first = false } = {}) {
  const tfs = cfg.timeframes;
  const needed = [...new Set([...tfs, ...tfs.flatMap((t) => HTF[t] || []), '1d'])];
  const summary = [];
  let usdJpy = NaN;
  const all = {};
  state.failSince ??= {};
  state.failWarned ??= {};
  delete state.fails; // older count-based version
  const nowS = Math.floor(Date.now() / 1000);
  for (const inst of cfg.instruments) {
    try {
      all[inst.name] = await fetchAll(inst, needed);
      if (state.failWarned[inst.name] && !DRY) await tg.sendMessage(`✅ ${tg.html(inst.name)} data is back.`).catch(() => {});
      delete state.failSince[inst.name];
      delete state.failWarned[inst.name];
    } catch (e) {
      console.error(`[${inst.name}] data error: ${e.message}`);
      state.failSince[inst.name] ??= nowS;
      // tell the user once, after an hour of failures, so a silent bot never looks like a quiet market
      if (!state.failWarned[inst.name] && nowS - state.failSince[inst.name] >= 3600 && !DRY) {
        state.failWarned[inst.name] = true;
        await tg.sendMessage(`⚠️ <b>${tg.html(inst.name)}</b>: no data for the last hour.\n${tg.html(e.message)}`).catch(() => {});
      }
    }
  }
  const uj = all.USDJPY?.['15m'];
  if (uj?.length) usdJpy = uj[uj.length - 1].c;

  for (const inst of cfg.instruments) {
    const candles = all[inst.name];
    if (!candles) continue;
    for (const tf of tfs) {
      const bars = candles[tf];
      if (!bars || bars.length < 60) continue;
      const key = `${inst.name}|${tf}`;
      const a = analyse(bars, tf, inst);
      const lastT = bars[bars.length - 1].t;
      const prev = state.lastBar[key];
      for (const s of [...a.ind.state.map((x) => ({ ...x, strat: 'indication' })), ...a.cont.state.map((x) => ({ ...x, strat: 'continuation' }))]) {
        if (s.stage > 0) summary.push(setupLine(inst, tf, bars, s, state));
      }
      if (prev === undefined || first) {
        state.lastBar[key] = prev ?? lastT; // first sight of this series: don't replay history
        if (prev === undefined) continue;
      }
      const fresh = [...a.ind.events, ...a.cont.events].filter((e) => e.t > state.lastBar[key]);
      let ok = true;
      for (const ev of fresh) {
        const id = `${key}|${ev.strategy}|${ev.side}|${ev.type}|${ev.t}`;
        // per-instrument mute: e.g. "mute": { "continuation": ["15m"] } stops that strategy's alerts on that timeframe
        const muted = inst.mute?.[ev.strategy]?.includes(tf);
        const wanted = !muted && cfg.notify[ev.strategy].includes(ev.type) && cfg.notify.send.includes(ev.type);
        log({ at: new Date().toISOString(), inst: inst.name, tf, ...ev, swings: undefined, wanted });
        if (!wanted || state.sent.includes(id)) continue;
        const htfBias = htfBiasFor(tf, candles);
        if (!passesHtfFilter(state, key, tf, ev, htfBias)) { console.log(`[filtered] ${id} (not at a parent swing / not the parent's main leg)`); continue; }
        try {
          const alert = await buildAlert(inst, tf, bars, ev, a, htfBias, usdJpy, candles);
          // an exit of a trade whose entry you never got (opened before the bot started, or muted then): say so
          const eb = bars[ev.idx?.entry];
          const entryId = eb && `${key}|${ev.strategy}|${ev.side}|entry|${eb.t}`;
          if (['stop', 'target', 'time_exit', 'breakeven'].includes(ev.type) && eb && !state.sent.includes(entryId)) {
            alert.caption = alert.caption.replace('\n', `\n<i>No entry alert was sent for this trade (entry ${utc(eb.t)}).</i>\n`);
          } else if (['stop', 'target', 'time_exit', 'breakeven'].includes(ev.type) && state.skipped?.includes(entryId)) {
            // the entry alert said SKIP: its result is for reference only
            alert.caption = alert.caption.replace('\n', `\n⛔ <i>Skipped trade: its entry (${utc(eb.t)}) was marked SKIP. Result for reference only.</i>\n`);
          }
          await deliver(alert, `${inst.name}_${tf}_${ev.strategy}_${ev.side}_${ev.type}_${ev.t}`);
          state.sent.push(id);
          if (alert.skip) { state.skipped = [...(state.skipped || []), id].slice(-300); }
          console.log(`[sent] ${id}`);
        } catch (e) {
          ok = false;
          console.error(`[${id}] send failed: ${e.message}`);
        }
      }
      if (ok) state.lastBar[key] = lastT;
    }
    if (cfg.notify.planVoid !== false && !first) await planVoid(state, inst, candles);
  }
  if (cfg.notify.dailyBriefing !== false) await dailyBriefing(state, all, summary, first);
  saveState(state);
  return { summary, all };
}

// Once per market per day, after the daily candle closes: the daily swing, the lean for the lower timeframes,
// the 4H structure, the nearest daily levels and the setups active now.
async function dailyBriefing(state, all, summary, first) {
  state.briefed ??= {};
  const parts = [];
  for (const inst of cfg.instruments) {
    const d = all[inst.name]?.['1d'];
    if (!d?.length) continue;
    const lastD = d[d.length - 1].t;
    if (state.briefed[inst.name] === lastD) continue;
    const seen = state.briefed[inst.name] !== undefined;
    state.briefed[inst.name] = lastD;
    if (first || !seen) continue; // first sight: remember the day, brief from the next close
    const part = briefingPart(inst, all[inst.name], summary, NaN, `daily close ${new Date((lastD + 86400) * 1000).toISOString().slice(0, 10)}`);
    if (part) parts.push(part);
  }
  if (!parts.length) return;
  const text = `🗓 <b>Daily briefing</b>\n\n${parts.join('\n\n')}`;
  if (DRY) console.log('\n' + text.replace(/<[^>]+>/g, ''));
  else {
    await tg.sendMessage(text).then(() => console.log('[briefing] sent')).catch((e) => console.error('briefing failed:', e.message));
    await tg.toChannel(text);
  }
}

// A parent timeframe closing beyond its protected swing ends every plan below it in that direction.
async function planVoid(state, inst, candles) {
  for (const p of [...new Set(cfg.timeframes.map((t) => PARENT[t]).filter(Boolean))]) {
    const bars = candles[p];
    if (!bars || bars.length < 60) continue;
    const b = structureBias(bars);
    if (!b.broken) continue;
    const prevClose = bars[bars.length - 2].c;
    const brokeNow = b.bias === 'bearish' ? prevClose <= b.protected : prevClose >= b.protected;
    const id = `${inst.name}|${p}|void|${b.t}`;
    if (!brokeNow || state.sent.includes(id)) continue;
    const kids = cfg.timeframes.filter((t) => PARENT[t] === p).map((t) => t.toUpperCase()).join(' / ');
    const f = (x) => x.toFixed(decimalsFor(bars[bars.length - 1].c));
    const dn = b.bias === 'bearish';
    const msg = [
      `⛔ <b>${tg.html(inst.label || inst.name)} ${p.toUpperCase()}: plan void</b>`,
      `${p.toUpperCase()} closed ${dn ? 'above its LH' : 'below its HL'} <b>${f(b.protected)}</b> (close ${f(b.last)}). The ${p.toUpperCase()} ${dn ? 'downtrend' : 'uptrend'} is broken.`,
      `${kids} ${dn ? 'sell' : 'buy'} setups no longer have the ${p.toUpperCase()} behind them. Wait for new ${p.toUpperCase()} structure.`,
      '', `Bar close ${utc(b.t + tfSeconds(p))}`,
    ].join('\n');
    if (DRY) console.log(`[dry-run] ${msg.replace(/<[^>]+>/g, '')}`);
    else { await tg.sendMessage(msg); await tg.toChannel(msg); }
    state.sent.push(id);
    log({ at: new Date().toISOString(), inst: inst.name, tf: p, type: 'plan_void', side: dn ? 'SELL' : 'BUY', level: b.protected, t: b.t });
    console.log(`[sent] ${id}`);
  }
}

// ---------- questions sent to the bot ----------
async function chatContext(all, summary, questions, longBars = needsLongBars(questions)) {
  const prices = {}, bars15Long = {};
  for (const inst of cfg.instruments) {
    prices[inst.name] = await getPrice(inst, all[inst.name]?.['15m']?.at(-1)?.c);
    // about 3 weeks of 15m candles, for each session's usual size
    if (longBars) bars15Long[inst.name] = await getCandles(inst, '15m', 2000).catch(() => all[inst.name]?.['15m']);
  }
  return { cfg, all, summary, prices, bars15Long, stamp: utc(Math.floor(Date.now() / 1000)) };
}

async function handleChat(state, all, summary) {
  if (DRY) return;
  try {
    if (state.commandsSet !== 1) { await tg.setCommands(COMMANDS); state.commandsSet = 1; }
    const updates = await tg.getUpdates(state.tgOffset);
    if (!updates.length) return;
    state.tgOffset = updates.at(-1).update_id + 1;
    // the bot was added to (or removed from) a channel or group: tell you its id, privately (never in the public log)
    for (const u of updates.filter((x) => x.my_chat_member && x.my_chat_member.chat?.type !== 'private')) {
      const m = u.my_chat_member, st = m.new_chat_member?.status;
      const on = String(m.chat.id) === String(process.env.TELEGRAM_CHANNEL_ID);
      const title = tg.html(m.chat.title || m.chat.type);
      const text = st === 'administrator'
        ? `📣 I'm now an admin of <b>${title}</b>.${on ? ' It is already the alerts channel.' : `\nTo copy alerts there, set the GitHub secret TELEGRAM_CHANNEL_ID to <code>${m.chat.id}</code>.`}`
        : `📣 My status in <b>${title}</b> is now: ${tg.html(st)}.${st === 'member' ? ' Make me an admin with "Post messages" so I can post alerts.' : ''}`;
      await tg.sendMessage(text).catch((e) => console.error('[chat] notice failed:', e.message));
      console.log(`[chat] added/changed in a ${m.chat.type} (${st})`);
    }
    const mine = updates.filter((u) => u.message?.text && String(u.message.chat?.id) === String(process.env.TELEGRAM_CHAT_ID));
    const others = updates.filter((u) => u.message).length - mine.length;
    if (others > 0) console.log(`[chat] ignored ${others} message(s) from other chats`);
    if (!mine.length) return;
    const ctx = await chatContext(all, summary, mine.map((u) => u.message.text));
    for (const u of mine) {
      const age = Math.floor(Date.now() / 1000) - u.message.date;
      const replies = answer(u.message.text, ctx);
      if (age > 600 && replies.length) replies[0] = `<i>You asked at ${utc(u.message.date)}.</i>\n` + replies[0];
      for (const r of replies) await tg.sendLong(r);
      const q = parseQuestion(u.message.text);
      const shareable = !q.intents.some((k) => k === 'help' || k === 'unknown');
      if (q.share && shareable) {
        if (tg.channelConfigured()) {
          for (const r of replies) await tg.toChannel(r.replace(/^<i>You asked at [^<]*<\/i>\n/, ''), null, true);
          await tg.sendMessage('📣 Shared to the channel.');
        } else await tg.sendMessage('No channel is set up (TELEGRAM_CHANNEL_ID), so nothing was shared.');
      }
      console.log(`[chat] answered "${u.message.text.slice(0, 40)}" with ${replies.length} message(s)${q.share && shareable ? ', shared' : ''}`);
    }
  } catch (e) {
    console.error('[chat] failed:', e.message);
  } finally {
    saveState(state);
  }
}

// One-off reminders from config.json ("reminders": [{ id, at, text }]), sent once to the private chat only,
// on the first run after `at` (skipped if more than 7 days late, so a lost state cache can't resend old ones).
async function sendReminders(state) {
  const now = Date.now() / 1000;
  state.remindersSent ??= {};
  for (const r of cfg.reminders || []) {
    const at = Date.parse(r.at) / 1000;
    if (!r.id || !Number.isFinite(at) || now < at || now - at > 7 * 86400 || state.remindersSent[r.id]) continue;
    const text = `⏰ <b>Reminder</b>\n${r.text}`;
    if (DRY) { console.log('\n' + text.replace(/<[^>]+>/g, '')); continue; }
    await tg.sendMessage(text);
    state.remindersSent[r.id] = Math.round(now);
    saveState(state);
    console.log(`[reminder] sent ${r.id}`);
  }
}

// After Asia, London and New York each close: that session's review, posted to the channel.
async function sessionCloseReviews(state, all, summary) {
  if (DRY || !tg.channelConfigured() || cfg.notify.sessionReviews === false) return;
  state.sessionPosted ??= {};
  const bars = all[cfg.instruments[0].name]?.['15m'];
  if (!bars?.length) return;
  const nowT = bars.at(-1).t + 900; // the close of the newest completed 15m candle
  const list = sessionList(bars, cfg.sessions || SESSION_DEFAULTS, 3);
  let ctx = null;
  for (const def of cfg.sessions || SESSION_DEFAULTS) {
    const last = [...list].reverse().find((o) => o.name === def.name && o.end <= nowT);
    if (!last || state.sessionPosted[def.name] === last.end) continue;
    const seen = state.sessionPosted[def.name] !== undefined;
    state.sessionPosted[def.name] = last.end;
    if (!seen || nowT - last.end > 3 * 3600) continue; // first sight or long ago: remember it, post from the next close
    ctx ??= await chatContext(all, summary, [], true);
    await tg.toChannel(sessionClosePost(def.name, ctx), null, true);
    console.log(`[channel] posted the ${def.name} session review`);
  }
  saveState(state);
}

// the active-setup lines, as the check builds them (for --ask)
function activeSummary(all) {
  const out = [];
  const state = loadState();
  for (const inst of cfg.instruments) {
    for (const tf of cfg.timeframes) {
      const bars = all[inst.name]?.[tf];
      if (!bars || bars.length < 60) continue;
      const a = analyse(bars, tf, inst);
      for (const s of [...a.ind.state.map((x) => ({ ...x, strat: 'indication' })), ...a.cont.state.map((x) => ({ ...x, strat: 'continuation' }))]) {
        if (s.stage > 0) out.push(setupLine(inst, tf, bars, s, state));
      }
    }
  }
  return out;
}

async function ask(question) {
  const tfs = cfg.timeframes;
  const needed = [...new Set([...tfs, ...tfs.flatMap((t) => HTF[t] || []), '1d'])];
  const all = {};
  for (const inst of cfg.instruments) all[inst.name] = await fetchAll(inst, needed);
  const replies = answer(question, await chatContext(all, activeSummary(all), [question]));
  for (const r of replies) console.log('\n' + r.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
}

// ---------- CLI modes ----------
async function scan() {
  for (const inst of cfg.instruments) {
    for (const tf of cfg.timeframes) {
      try {
        const bars = await getCandles(inst, tf, barsFor(tf));
        const a = analyse(bars, tf, inst);
        const d = decimalsFor(bars[bars.length - 1].c);
        const st = [...a.ind.state.map((s) => ['IND', s]), ...a.cont.state.map((s) => ['CONT', s])]
          .filter(([, s]) => s.stage > 0)
          .map(([k, s]) => `${k} ${s.side} ${s.stageName} @ ${s.level.toFixed(d)}`);
        console.log(`${(inst.label || inst.name).padEnd(26)} ${tf.padEnd(4)} last ${bars[bars.length - 1].c.toFixed(d).padStart(12)}  ${st.join(' | ') || '-'}`);
      } catch (e) { console.log(`${inst.name} ${tf}: ${e.message}`); }
    }
  }
}

async function history(name, tf) {
  const inst = cfg.instruments.find((i) => i.name.toLowerCase() === String(name).toLowerCase());
  if (!inst) throw new Error(`Unknown instrument ${name}. Use one of: ${cfg.instruments.map((i) => i.name).join(', ')}`);
  const bars = await getCandles(inst, tf, barsFor(tf));
  const a = analyse(bars, tf, inst);
  const d = decimalsFor(bars[bars.length - 1].c);
  const f = (p) => (Number.isFinite(p) ? p.toFixed(d) : '-');
  const evs = [...a.ind.events, ...a.cont.events].sort((x, y) => x.t - y.t);
  console.log(`${inst.name} ${tf}: ${bars.length} bars from ${utc(bars[0].t)} to ${utc(bars[bars.length - 1].t)} (swing ${a.ind.swingLen}/${a.cont.swingLen})`);
  for (const e of evs) {
    console.log(`${utc(e.t)}  ${e.strategy.padEnd(12)} ${e.side.padEnd(4)} ${e.type.padEnd(11)} lvl ${f(e.level)}  prot ${f(e.protected)}  SL ${f(e.stop)}  TP ${f(e.target)}`);
  }
  if (has('--chart')) {
    const last = [...evs].reverse().find((e) => cfg.notify.photo.includes(e.type));
    if (last) {
      const candles = await fetchAll(inst, [...new Set([tf, ...(HTF[tf] || []), '1d'])]);
      const alert = await buildAlert(inst, tf, bars, last, a, htfBiasFor(tf, candles), NaN, candles);
      const p = path.join(CHART_DIR, `history_${inst.name}_${tf}.png`);
      fs.writeFileSync(p, alert.png);
      console.log('\n' + alert.caption.replace(/<[^>]+>/g, ''));
      console.log(`[chart] ${p}`);
    }
  }
}

async function testTelegram() {
  if (!process.env.TELEGRAM_BOT_TOKEN) throw new Error('Set TELEGRAM_BOT_TOKEN in oanda-bot/.env first');
  if (!process.env.TELEGRAM_CHAT_ID) {
    const chats = await tg.findChatId();
    if (!chats.length) console.log('No chats yet. Open your bot in Telegram, press Start / send it any message, then run this again.');
    for (const c of chats) console.log(`TELEGRAM_CHAT_ID=${c.id}   (${c.name})`);
    return;
  }
  const inst = cfg.instruments[0];
  const tf = '1h';
  const bars = await getCandles(inst, tf, barsFor(tf));
  const a = analyse(bars, tf, inst);
  const evs = [...a.ind.events, ...a.cont.events].filter((e) => cfg.notify.photo.includes(e.type)).sort((x, y) => x.t - y.t);
  const ev = evs[evs.length - 1];
  if (!ev) { await tg.sendMessage('✅ ICC bot connected (no recent setup to draw).'); return; }
  const candles = await fetchAll(inst, [...new Set([tf, ...(HTF[tf] || []), '1d'])]);
  const alert = await buildAlert(inst, tf, bars, ev, a, htfBiasFor(tf, candles), NaN, candles);
  await tg.sendPhoto(alert.png, '🧪 <b>TEST</b> (latest historical signal)\n' + alert.caption);
  console.log('Sent a test alert to Telegram.');
  if (tg.channelConfigured()) {
    await tg.toChannel('🧪 <b>TEST</b> (latest historical signal; alerts in this channel leave out the position size)\n' + alert.caption, alert.png);
    console.log('Sent a test alert to the channel.');
  } else console.log('No TELEGRAM_CHANNEL_ID set: nothing sent to a channel.');
}

async function checkSetup() {
  const notes = [];
  if (!oandaConfigured()) notes.push('OANDA not configured: instruments on the OANDA feed will fail (set FEED_OVERRIDE=deriv to test on Deriv data).');
  else {
    try {
      const avail = new Set(await listInstruments());
      for (const i of cfg.instruments) {
        const f = feedFor(i);
        if (f.feed === 'oanda' && !avail.has(f.symbol)) notes.push(`${i.name}: ${f.symbol} is not tradable on this OANDA account. Set "feed": "deriv" for it in config.json.`);
      }
    } catch (e) { notes.push(`OANDA check failed: ${e.message}`); }
  }
  if (DRY) notes.push('Telegram not configured (or --dry-run): alerts print here and charts save to data/charts/.');
  for (const n of notes) console.warn('[setup] ' + n);
}

function msUntilNextCheck() {
  const period = 900 * 1000; // every 15-minute close covers 15m, 1h and 4h closes
  const delay = 20 * 1000;   // give the broker a moment to finalise the candle
  const now = Date.now();
  return Math.ceil((now - delay) / period) * period + delay - now || period;
}

async function main() {
  if (has('--scan')) return scan();
  if (has('--history')) { const i = args.indexOf('--history'); return history(args[i + 1] || 'XAUUSD', args[i + 2] || '1h'); }
  if (has('--test-telegram')) return testTelegram();
  if (has('--ask')) return ask(args[args.indexOf('--ask') + 1] || 'help');

  await checkSetup();
  const state = loadState();
  const firstEver = Object.keys(state.lastBar).length === 0;
  const { summary, all } = await cycle(state, { first: firstEver });
  // one line per run, so the GitHub log shows the bot really checked the market
  console.log(`[check] ${new Date().toISOString()} ${cfg.instruments.map((i) => i.name).join(', ')} · ${cfg.timeframes.join('/')} · ${firstEver ? 'first run (history not replayed)' : 'ok'} · ${summary.length} active setup(s)${DRY ? ' · TELEGRAM NOT CONFIGURED' : ''}`);
  // --cron (GitHub Actions, every 15 min): only the very first run sends the startup summary
  if (cfg.notify.startupSummary && (!has('--cron') || firstEver)) {
    const text = `🤖 <b>ICC bot started</b> (phase 1, alerts only)\n${cfg.instruments.length} instruments · ${cfg.timeframes.join(', ')}\n\n<b>Active setups now</b>\n${summary.length ? tg.html(summary.join('\n')) : 'none'}`;
    if (DRY) console.log('\n' + text.replace(/<[^>]+>/g, ''));
    else await tg.sendMessage(text).then((m) => console.log(`[startup] sent to Telegram (message ${m?.message_id})`)).catch((e) => console.error('startup message failed:', e.message));
  }
  // answer any questions sent to the bot since the last run, and post any session that just closed
  await handleChat(state, all, summary);
  await sessionCloseReviews(state, all, summary).catch((e) => console.error('[channel] session review failed:', e.message));
  await sendReminders(state).catch((e) => console.error('[reminder] failed:', e.message));
  if (has('--once') || has('--cron')) return;
  const loop = async () => {
    try { const r = await cycle(state); await handleChat(state, r.all, r.summary); await sessionCloseReviews(state, r.all, r.summary); await sendReminders(state); } catch (e) { console.error('cycle error:', e); }
    setTimeout(loop, msUntilNextCheck());
  };
  const wait = msUntilNextCheck();
  console.log(`Watching. Next check in ${Math.round(wait / 1000)}s (every 15 min, 20s after the close).`);
  setTimeout(loop, wait);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });

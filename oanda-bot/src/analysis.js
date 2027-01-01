// Rule checklist for a signal. Each line is { ok: true | false | null (warning), text }.
import { zoneFor } from './zones.js';
import { levelNear, levelInTheWay } from './levels.js';
import { legContext } from './bias.js';
import { vwapLine } from './vwapcross.js';

function nyMinutes(tSec) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(new Date(tSec * 1000));
  const get = (k) => parts.find((p) => p.type === k)?.value;
  return { min: Number(get('hour')) * 60 + Number(get('minute')), weekday: get('weekday') };
}

export function buildChecklist(ev, ctx) {
  const { tf, inst, htfBias, zones, lastClose, cfg, params, other } = ctx;
  const lines = [];
  const want = ev.side === 'BUY' ? 'bullish' : 'bearish';
  const a = ev.atr;
  const fmt = ctx.fmt;

  // 1. The parent timeframe (one above) sets the direction and the level; the ones above it are context.
  //    Every parent swing leg (low -> high and high -> low) starts with a reversal on this timeframe, so a reversal
  //    belongs at a turn of the parent's swings, in either direction. The parent's trend only says which legs are the
  //    main ones (with the trend) and which are pullbacks (shorter: aim for the parent swing they run into).
  //    A main-leg trade is void once the parent closes beyond its protected swing.
  const htfs = Object.keys(htfBias);
  const pTf = ctx.parentTf || htfs[0];
  const pb = htfBias[pTf];
  const T = (x) => x.toUpperCase();
  const rev = ev.strategy === 'indication';
  if (pb) {
    const ext = rev ? (ev.side === 'SELL' ? Math.max(ev.liquidity, ev.protected) : Math.min(ev.liquidity, ev.protected)) : ev.protected;
    const lg = legContext(pb, ev.side, ext) || { main: null, atExtreme: false, void: false, roomLevel: NaN };
    const trend = pb.bias === 'bearish' ? 'downtrend' : 'uptrend';
    const legFrom = lines.length;
    // which leg of the parent this trade rides
    if (lg.void) {
      lines.push({ ok: false, text: `Plan void: ${T(pTf)} closed ${pb.bias === 'bearish' ? 'above its LH' : 'below its HL'} ${fmt(pb.protected)}` });
    } else if (lg.main === true) {
      lines.push({ ok: true, text: `Main leg: with the ${T(pTf)} ${trend} (${pb.text}); void beyond ${fmt(pb.protected)}` });
    } else if (lg.main === false && pb.broken) {
      lines.push({ ok: true, text: `New leg: the ${T(pTf)} ${trend} has broken in this direction` });
    } else if (lg.main === false && !rev && !lg.withLeg) {
      lines.push({ ok: false, text: `Against the ${T(pTf)} ${trend} and its current ${pb.leg}-leg: no leg to ride` });
    } else if (lg.main === false) {
      const lvl = lg.roomLevel;
      const risk = Math.abs(ev.entry - ev.stop);
      const before = Number.isFinite(ev.target) && Number.isFinite(lvl) && (ev.side === 'BUY' ? lvl < ev.target && lvl > ev.entry : lvl > ev.target && lvl < ev.entry);
      const where = `${T(pTf)} ${ev.side === 'BUY' ? 'LH' : 'HL'} ${fmt(lvl)}`;
      if (before && risk > 0) lines.push({ ok: null, text: `Pullback leg against the ${T(pTf)} ${trend}: ${where} at ${(Math.abs(lvl - ev.entry) / risk).toFixed(1)}R, before the target` });
      else lines.push({ ok: true, text: `Pullback leg against the ${T(pTf)} ${trend}: aim for the ${where}` });
    } else {
      lines.push({ ok: null, text: `${T(pTf)} structure ${pb.bias} (${pb.text}): no clear main leg` });
    }
    // Early vs confirmed: the lower timeframe turns first; the parent confirms only when it closes beyond its
    // protected swing. Until then a move against the parent is early evidence, not a confirmed turn.
    if (!lg.void) {
      const up = ev.side === 'BUY';
      const conf = up ? pb.lastHigh : pb.lastLow;
      const closeWord = `a ${T(pTf)} close ${up ? 'above its LH' : 'below its HL'} ${fmt(conf)}`;
      if (lg.main === true) lines.push({ ok: true, text: `Confirmed: the ${T(pTf)} trend already points this way` });
      else if (lg.main === false && pb.broken) lines.push({ ok: true, text: `Confirmed: ${T(pTf)} closed ${up ? 'above its LH' : 'below its HL'} ${fmt(pb.protected)}, the ${T(pTf)} has turned` });
      else if (lg.main === false) lines.push({ ok: null, text: `Early: ${T(pTf)} still ${pb.bias}. Confirmation = ${closeWord}` });
      else lines.push({ ok: null, text: `Early: ${T(pTf)} has no clear trend. Confirmation = ${closeWord}` });
    }
    // main/pullback leg and confirmed/early are information on both strategies (backtest 2027-01-01, all markets:
    // pullback-leg reversals +91.9R over 169 trades vs +15.9R over 87 on the main leg; breakthroughs +54.9R over 352
    // vs +37.7R over 480). Plan void and, for breakthroughs, "against the parent's leg" (-12.2R over 129) still fail
    for (let k = legFrom; k < lines.length; k++) if (lines[k].ok !== false) lines[k] = { ok: 'info', pass: lines[k].ok === true, text: lines[k].text };
    if (rev) {
      // a reversal belongs at a turn of the parent's swings
      const top = ev.side === 'SELL';
      lines.push(lg.atExtreme
        ? { ok: true, text: `At a ${T(pTf)} swing turn: ${Math.abs(ext - (top ? pb.lastHigh : pb.lastLow)) <= 0.3 * pb.atr ? `tests the ${T(pTf)} swing ${top ? 'high' : 'low'} ${fmt(top ? pb.lastHigh : pb.lastLow)}` : `end of a ${lg.run.toFixed(1)} ATR ${T(pTf)} ${pb.leg}-leg`}` }
        // a fail: mid-leg reversals lost on every timeframe (backtest 2027-01-01: 66 trades, 12% win, -28.5R)
        : { ok: false, text: `Mid-leg on the ${T(pTf)}: not at a ${T(pTf)} swing ${top ? 'high' : 'low'} (${T(pTf)} leg only ${Number.isFinite(lg.run) ? lg.run.toFixed(1) : '?'} ATR)` });
      const pl = ctx.parentLevels && levelNear(ctx.parentLevels, [ext, ev.liquidity, ev.protected], 0.3);
      const wantRole = top ? 'resistance' : 'support';
      if (pl && (pl.role === wantRole || pl.flipped)) {
        lines.push({ ok: true, text: `Formed at ${T(pTf)} ${pl.label.toLowerCase()} ${fmt(pl.price)}${pl.tags.length ? ` (${pl.tags.join(', ')})` : ''}` });
      } else {
        lines.push({ ok: null, text: `Not at a ${T(pTf)} ${wantRole} level` });
      }
    }
  }
  for (const h of htfs.filter((x) => x !== pTf)) {
    const b = htfBias[h];
    if (b.bias === want && !b.broken) lines.push({ ok: true, text: `${T(h)} agrees (${b.text})` });
    else lines.push({ ok: null, text: `${T(h)} ${b.broken ? 'structure broken' : b.bias} (${b.text})` });
  }

  // 2. Trigger confirmed on a candle close
  if (ev.strategy === 'indication') {
    const choch = ev.stage >= 2 || ev.type === 'choch';
    lines.push(choch
      ? { ok: true, text: 'CHoCH confirmed on a candle close' }
      : { ok: null, text: `Not a CHoCH yet: needs a candle close ${ev.side === 'SELL' ? 'below' : 'above'} the level` });
    // information only: in the backtest of 2027-01-01 trades that swept first did worse (66 trades -6.3R vs 223 +73.3R)
    lines.push({ ok: 'info', swept: Boolean(ev.swept), text: ev.swept ? `Liquidity at ${fmt(ev.liquidity)} swept` : `Liquidity at ${fmt(ev.liquidity)} not swept (not needed)` });
  } else {
    lines.push(ev.type === 'line'
      ? { ok: null, text: `Not broken yet: needs a candle close ${ev.side === 'BUY' ? 'above' : 'below'} the line` }
      : { ok: true, text: `Close beyond the swing = new ${ev.side === 'BUY' ? 'HH' : 'LL'} (indication)` });
  }

  // 3. Zone
  const z = zoneFor(zones, ev.side, ev.level, cfg.zoneNearAtr * a);
  lines.push(z
    ? { ok: z.grade === 'C' ? null : true, text: `In ${z.grade}-grade ${z.kind} zone ${fmt(z.lo)}-${fmt(z.hi)} (${z.pattern}, ${z.ratio}x, ${z.status})` }
    : { ok: null, text: `No fresh ${ev.side === 'BUY' ? 'demand' : 'supply'} zone at the level` });

  // 3b. Daily S/R in the way of the target
  const dl = ctx.daily;
  if (dl && dl.levels.length) {
    if (Number.isFinite(ev.entry) && Number.isFinite(ev.stop) && Number.isFinite(ev.target) && !['warning', 'line'].includes(ev.type)) {
      const block = levelInTheWay(dl, ev.side, ev.entry, ev.target);
      const risk = Math.abs(ev.entry - ev.stop);
      if (block && risk > 0) {
        const r = Math.abs(block.price - ev.entry) / risk;
        lines.push({ ok: null, text: `Daily ${block.role} ${fmt(block.price)} in the way at ${r.toFixed(1)}R${block.major ? ' (major)' : ''}` });
      } else {
        lines.push({ ok: true, text: 'No daily S/R between entry and target' });
      }
    }
  }

  // 4. R:R
  lines.push({ ok: params.rr >= 3, text: `Target ${params.rr}R (rule floor 1:3); aim for the next swing` });

  // 5. Chasing
  // (not on the early heads-ups: before the break, price is meant to be away from the level)
  if (!['warning', 'line'].includes(ev.type) && Number.isFinite(lastClose) && Number.isFinite(ev.level) && a > 0) {
    // chasing = price already gone past the level in the trade's direction; on the other side it is still waiting
    const past = (ev.side === 'BUY' ? lastClose - ev.level : ev.level - lastClose) / a;
    const dist = Math.abs(past);
    if (past < 0) lines.push({ ok: true, text: `Price ${dist.toFixed(1)} ATR ${ev.side === 'BUY' ? 'below' : 'above'} the level: not chasing (waiting for the close through it)` });
    else if (ev.strategy === 'indication') {
      // reversals: information only. Backtest 2027-01-01 (all markets): entries that closed more than 0.5 ATR past
      // the level made +93.2R over 105 trades, the rest +7.6R over 158; the stop order fills at the level anyway
      const near = dist <= cfg.chaseAtr;
      lines.push({ ok: 'info', pass: near, text: near ? `Price ${dist.toFixed(1)} ATR from the level`
        : `Price ${dist.toFixed(1)} ATR from the level (a strong close; the stop order fills at the level)` });
    } else {
      const ok = dist <= cfg.chaseAtr;
      lines.push({ ok, text: ok ? `Price ${dist.toFixed(1)} ATR from the level: not chasing`
        : `Price ${dist.toFixed(1)} ATR from the level: don't chase, wait for the retest` });
    }
  }

  // 6. Session (first minutes of the New York open)
  const ny = nyMinutes(ev.t + ctx.tfSec);
  const open = 9 * 60 + 30;
  const blocked = ny.min >= open && ny.min < open + cfg.nyOpenBlockMinutes;
  if (blocked) lines.push({ ok: false, text: `Inside the first ${cfg.nyOpenBlockMinutes} min of the NY open` });

  // 7. Scope
  if (!inst.validated) lines.push({ ok: null, text: 'Instrument not yet validated (rules.json scope is XAUUSD)' });

  // VWAP/MVWAP/EMA crossover (the user's TradingView script) at the alert's candle
  const vl = ctx.vwap && vwapLine(ctx.vwap, ev.side, fmt);
  if (vl) lines.push(vl);

  // 8. Conflict with the other strategy
  if (other && other.stage > 0 && other.side !== ev.side) {
    // a fail on reversals; information on breakthroughs (backtest 2027-01-01: +0.08R a trade with a conflict vs +0.09R without)
    lines.push({ ok: rev ? false : 'info', pass: false, text: `Conflict: ${other.strategyName} has an active ${other.side} setup (${other.stageName})` });
  }

  const fails = lines.filter((l) => l.ok === false).length;
  const warns = lines.filter((l) => l.ok === null).length;
  const verdict = fails === 0 ? (warns === 0 ? 'Rules OK' : `Rules OK, ${warns} caution(s)`) : `WAIT: ${fails} rule(s) fail`;
  return { lines, verdict, zone: z };
}

export function renderChecklist(cl) {
  const icon = (ok) => (ok === true ? '✅' : ok === false ? '❌' : ok === 'info' ? 'ℹ️' : '⚠️');
  return cl.lines.map((l) => `${icon(l.ok)} ${l.text}`).join('\n');
}

// Rule checklist for a signal. Each line is { ok: true | false | null (warning), text }.
import { zoneFor } from './zones.js';
import { levelNear, levelInTheWay } from './levels.js';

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

  // 1. Higher-timeframe alignment
  for (const [htf, b] of Object.entries(htfBias)) {
    const ok = b.bias === want ? true : b.bias === 'bullish' || b.bias === 'bearish' ? false : null;
    lines.push({ ok, text: `${htf.toUpperCase()} structure ${b.bias} (${b.text})` });
  }
  if (tf === '15m') lines.push({ ok: null, text: '15m refines only: trade it only if 1H and 4H agree' });

  // 2. Trigger confirmed on a candle close
  if (ev.strategy === 'indication') {
    const choch = ev.stage >= 2 || ev.type === 'choch';
    lines.push(choch
      ? { ok: true, text: 'CHoCH confirmed on a candle close' }
      : { ok: null, text: `Not a CHoCH yet: needs a candle close ${ev.side === 'SELL' ? 'below' : 'above'} the level` });
    lines.push({ ok: ev.swept ? true : null, text: ev.swept ? 'Liquidity swept' : `Liquidity at ${fmt(ev.liquidity)} not swept yet` });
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

  // 3b. Daily S/R behind the swing that makes the setup, and daily S/R in the way of the target
  const dl = ctx.daily;
  if (dl && dl.levels.length) {
    const key = ev.strategy === 'indication' ? [ev.liquidity, ev.protected, ev.level] : [ev.protected, ev.level];
    const lv = levelNear(dl, key, 0.3);
    const wantRole = ev.side === 'SELL' ? 'resistance' : 'support';
    if (lv) {
      const desc = `daily ${lv.label.toLowerCase()} ${fmt(lv.price)}${lv.tags.length ? ` (${lv.tags.join(', ')})` : ''}`;
      lines.push(lv.role === wantRole || lv.flipped
        ? { ok: true, text: `Swing formed at ${desc}` }
        : { ok: null, text: `Near ${desc}, but on the wrong side for a ${ev.side.toLowerCase()}` });
    } else {
      lines.push({ ok: null, text: 'No daily S/R behind this swing' });
    }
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
    const dist = Math.abs(lastClose - ev.level) / a;
    const ok = dist <= cfg.chaseAtr;
    lines.push({ ok, text: ok ? `Price ${dist.toFixed(1)} ATR from the level: not chasing`
      : `Price ${dist.toFixed(1)} ATR from the level: don't chase, wait for the retest` });
  }

  // 6. Session (first minutes of the New York open)
  const ny = nyMinutes(ev.t + ctx.tfSec);
  const open = 9 * 60 + 30;
  const blocked = ny.min >= open && ny.min < open + cfg.nyOpenBlockMinutes;
  if (blocked) lines.push({ ok: false, text: `Inside the first ${cfg.nyOpenBlockMinutes} min of the NY open` });

  // 7. Scope
  if (!inst.validated) lines.push({ ok: null, text: 'Instrument not yet validated (rules.json scope is XAUUSD)' });

  // 8. Conflict with the other strategy
  if (other && other.stage > 0 && other.side !== ev.side) {
    lines.push({ ok: false, text: `Conflict: ${other.strategyName} has an active ${other.side} setup (${other.stageName})` });
  }

  const fails = lines.filter((l) => l.ok === false).length;
  const warns = lines.filter((l) => l.ok === null).length;
  const verdict = fails === 0 ? (warns === 0 ? 'Rules OK' : `Rules OK, ${warns} caution(s)`) : `WAIT: ${fails} rule(s) fail`;
  return { lines, verdict, zone: z };
}

export function renderChecklist(cl) {
  const icon = (ok) => (ok === true ? '✅' : ok === false ? '❌' : '⚠️');
  return cl.lines.map((l) => `${icon(l.ok)} ${l.text}`).join('\n');
}

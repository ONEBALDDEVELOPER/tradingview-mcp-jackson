// Plain-language reports about one market, shared by the daily briefing and the replies to Telegram questions.
// Each returns Telegram HTML.
import { structureBias } from './bias.js';
import { dailySwing } from './dailyswing.js';
import { dailyLevels } from './levels.js';
import { vwapCross } from './vwapcross.js';
import { decimalsFor } from './chart.js';
import { sessionReview } from './sessions.js';
import { html } from './telegram.js';

export const SHORT = { indication: 'reversal', continuation: 'breakthrough' };
const fmtFor = (px) => (p) => (Number.isFinite(p) ? p.toFixed(decimalsFor(px)) : '-');

// the active-setup lines for one market, without its muted strategy/timeframes
export function setupsFor(inst, summary) {
  const name = inst.label || inst.name;
  const muted = (x) => Object.entries(inst.mute || {}).some(([k, tfs]) => Array.isArray(tfs) && tfs.some((t) => x.includes(` ${name} ${t}: ${SHORT[k]} `)));
  return summary.filter((x) => x.includes(` ${name} `) && !muted(x));
}

// one line on a timeframe's structure
export function structLine(tf, b, f, price) {
  const T = tf.toUpperCase();
  if (!b || b.bias === 'unclear') return `${T}: not enough swings yet`;
  if (b.bias === 'mixed') return `${T}: mixed (${b.text}), in a${b.leg === 'up' ? 'n up' : ' down'}-leg`;
  const down = b.bias === 'bearish';
  const trend = down ? 'downtrend' : 'uptrend';
  if (b.broken) return `${T}: ${trend} broken (closed ${down ? 'above its LH' : 'below its HL'} ${f(b.protected)})`;
  const main = down ? b.leg === 'down' : b.leg === 'up';
  const past = Number.isFinite(price) && (down ? price > b.protected : price < b.protected);
  return `${T}: ${trend} (${b.text}), ${main ? 'main' : 'pullback'} ${b.leg}-leg; ends on a close ${down ? 'above' : 'below'} ${f(b.protected)}${past ? ` (price is ${down ? 'above' : 'below'} it now: watch this candle's close)` : ''}`;
}

const VWAP_WORD = { enter: 'Long, Enter Here', risky: 'Long, Risky (RSI high)', wait: 'Long, wait for the dip', short: 'Short' };

// the nearest daily level above and below price
function nearestLevels(d, px, f) {
  const lv = dailyLevels(d).levels;
  const above = lv.filter((l) => l.price > px).sort((a, b) => a.price - b.price)[0];
  const below = lv.filter((l) => l.price < px).sort((a, b) => b.price - a.price)[0];
  // by where price is now: a level above is resistance (an old support if price fell through it), and the reverse
  const tag = (l, up) => `${up ? (l.role === 'support' ? 'resistance, old support' : 'resistance') : (l.role === 'resistance' ? 'support, old resistance' : 'support')}${l.major ? ', major' : ''}`;
  return [above && `above ${f(above.price)} (${tag(above, true)})`, below && `below ${f(below.price)} (${tag(below, false)})`].filter(Boolean).join(' · ');
}

// The daily briefing for one market (also the reply to "daily").
export function briefingPart(inst, candles, summary, price, heading) {
  const d = candles?.['1d'];
  if (!d?.length) return null;
  const name = inst.label || inst.name;
  const px = Number.isFinite(price) ? price : (candles['15m'] || d).at(-1).c;
  const f = fmtFor(px);
  const ds = dailySwing(structureBias(d), px, f);
  if (!ds) return null;
  const h4 = candles['4h']?.length ? structLine('4h', structureBias(candles['4h']), f, px) : null;
  const lvTxt = nearestLevels(d, px, f);
  const act = setupsFor(inst, summary);
  return [
    `<b>${html(name)}</b> · ${heading}`,
    `📅 ${html(ds.text)}`,
    `<i>${html(ds.lean)}</i>`,
    h4 && html(h4),
    lvTxt && `Nearest daily levels: ${html(lvTxt)}`,
    `Active setups: ${act.length ? '\n' + html(act.join('\n')) : 'none'}`,
  ].filter(Boolean).join('\n');
}

// "What's the update?": price and today's change, the daily swing, each timeframe's structure, the VWAP cross, setups.
export function updatePart(inst, candles, summary, price, cfg) {
  const d = candles?.['1d'];
  if (!d?.length) return `<b>${html(inst.label || inst.name)}</b>: no data right now.`;
  const name = inst.label || inst.name;
  const px = Number.isFinite(price) ? price : (candles['15m'] || d).at(-1).c;
  const f = fmtFor(px);
  const chg = px - d.at(-1).c;
  const lines = [`<b>${html(name)}</b> · ${f(px)} (${chg >= 0 ? '+' : ''}${f(chg)}, ${chg >= 0 ? '+' : ''}${(100 * chg / d.at(-1).c).toFixed(2)}% today)`];
  const ds = dailySwing(structureBias(d), px, f);
  if (ds) lines.push(`📅 ${html(ds.text)}`, `<i>${html(ds.lean)}</i>`);
  for (const tf of ['4h', '1h', '15m']) if (candles[tf]?.length) lines.push(html(structLine(tf, structureBias(candles[tf]), f, px)));
  if (cfg.vwapCross?.enabled !== false) {
    const v = ['15m', '1h', '4h'].filter((tf) => candles[tf]?.length > 60).map((tf) => `${tf.toUpperCase()} ${VWAP_WORD[vwapCross(candles[tf], cfg.vwapCross).last()?.grade] || '-'}`);
    if (v.length) lines.push(`VWAP cross: ${html(v.join(' · '))}`);
  }
  const lvTxt = nearestLevels(d, px, f);
  if (lvTxt) lines.push(`Nearest daily levels: ${html(lvTxt)}`);
  const act = setupsFor(inst, summary);
  lines.push(`Active setups: ${act.length ? '\n' + html(act.join('\n')) : 'none'}`);
  return lines.join('\n');
}

// "Review the sessions": the latest Asia, London and New York sessions.
export function sessionsPart(inst, bars15, daily, price, defs, only = null) {
  const name = inst.label || inst.name;
  if (!bars15?.length) return `<b>${html(name)}</b>: no data right now.`;
  const f = fmtFor(bars15.at(-1).c);
  const rev = sessionReview(bars15, daily, price, f, defs).filter((s) => !only || s.name === only);
  if (!rev.length) return `<b>${html(name)}</b>: no session data yet.`;
  const out = [`<b>${html(name)}</b>`];
  for (const s of rev) {
    const size = Number.isFinite(s.avg) ? ` (${s.range > s.avg * 1.3 ? 'bigger than' : s.range < s.avg * 0.7 ? 'smaller than' : 'about'} its usual ${f(s.avg)})` : '';
    const dir = s.dir === 'flat' ? `${s.done ? 'closed' : 'is'} near its open` : `${s.done ? 'closed' : 'is'} ${s.dir} ${f(Math.abs(s.move))}`;
    out.push([
      `${s.done ? '✅' : '⏳'} <b>${s.name}</b> ${s.from}–${s.to} UTC${s.done ? '' : ' (in progress)'}`,
      `High ${f(s.hi)} · low ${f(s.lo)} · range ${f(s.range)}${size} · ${dir}`,
      s.took.length ? html(s.took.join('; ')) : s.insideAll ? 'Stayed inside the session before it: no highs or lows taken' : 'Took no session or previous-day highs or lows',
    ].join('\n'));
  }
  return out.join('\n');
}

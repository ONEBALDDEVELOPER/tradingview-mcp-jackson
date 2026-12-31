// Trading sessions (Asia, London, New York) from 15m candles: each session's high, low, range and direction,
// and which highs or lows it took from the session before it and from the previous day.
// Session hours are in each city's own time, so summer time is handled.

export const SESSION_DEFAULTS = [
  { name: 'Asia', tz: 'Asia/Tokyo', start: '09:00', end: '18:00' },
  { name: 'London', tz: 'Europe/London', start: '08:00', end: '17:00' },
  { name: 'New York', tz: 'America/New_York', start: '08:00', end: '17:00' },
];

// minutes to add to UTC to get local time in tz, at that moment
function tzOffsetMin(tz, ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
  return Math.round((asUtc - Math.floor(ms / 60000) * 60000) / 60000);
}

// unix seconds of local date (y, m, d) at hh:mm in tz
function localToUtc(tz, y, m, d, hhmm) {
  const [hh, mm] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, m, d, hh, mm);
  let t = guess - tzOffsetMin(tz, guess) * 60000;
  t = guess - tzOffsetMin(tz, t) * 60000; // second pass in case the guess crossed a clock change
  return t / 1000;
}

function localDate(tz, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month - 1, d: +p.day, wd: p.weekday };
}

// every session occurrence in the bars, oldest first: { name, start, end, bars[] }
export function sessionList(bars, defs = SESSION_DEFAULTS, days = 20) {
  if (!bars?.length) return [];
  const nowMs = (bars.at(-1).t + 900) * 1000;
  const out = [];
  for (const s of defs) {
    for (let k = days; k >= 0; k--) {
      const ld = localDate(s.tz, nowMs - k * 86400000);
      if (ld.wd === 'Sat' || ld.wd === 'Sun') continue;
      const start = localToUtc(s.tz, ld.y, ld.m, ld.d, s.start);
      let end = localToUtc(s.tz, ld.y, ld.m, ld.d, s.end);
      if (end <= start) end += 86400;
      const sb = bars.filter((b) => b.t >= start && b.t < end);
      if (sb.length) out.push({ name: s.name, start, end, bars: sb });
    }
  }
  // the same session can be found twice when two look-back days map to one local date
  const seen = new Set();
  return out.sort((a, b) => a.start - b.start).filter((o) => { const k = `${o.name}|${o.start}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

const hiOf = (bs) => Math.max(...bs.map((b) => b.h));
const loOf = (bs) => Math.min(...bs.map((b) => b.l));
const hm = (t) => new Date(t * 1000).toISOString().slice(11, 16);

// The latest Asia, London and New York sessions, in order, each compared with the session before it and the previous day.
// bars15 = 15m candles (2 weeks or more for the average ranges), daily = daily candles, price = latest price.
export function sessionReview(bars15, daily, price, fmt, defs = SESSION_DEFAULTS) {
  const all = sessionList(bars15, defs);
  if (!all.length) return [];
  const nowT = bars15.at(-1).t + 900;
  const latest = defs.map((d) => [...all].reverse().find((o) => o.name === d.name)).filter(Boolean).sort((a, b) => a.start - b.start);
  return latest.map((s) => {
    const done = nowT >= s.end;
    const hi = hiOf(s.bars), lo = loOf(s.bars), open = s.bars[0].o;
    const close = done ? s.bars.at(-1).c : (Number.isFinite(price) ? price : s.bars.at(-1).c);
    const range = hi - lo;
    const past = all.filter((o) => o.name === s.name && o.start < s.start && o.end <= nowT).slice(-10);
    const avg = past.length ? past.reduce((a, o) => a + (hiOf(o.bars) - loOf(o.bars)), 0) / past.length : NaN;
    // the session before this one, using only its candles from before this session started
    const prev = [...all].reverse().find((o) => o.start < s.start && o.name !== s.name);
    const prevBars = prev ? prev.bars.filter((b) => b.t < s.start) : [];
    const day = [...(daily || [])].reverse().find((d) => d.t + 86400 <= s.start + 60);
    const took = [], usedLevels = new Set();
    const check = (label, level, up) => {
      // the previous day's high or low is often the same price as the last session's: name it once
      if (!Number.isFinite(level) || usedLevels.has(`${up}|${fmt(level)}`)) return;
      usedLevels.add(`${up}|${fmt(level)}`);
      if (up && hi > level) took.push(close < level ? `swept ${label} ${fmt(level)} and is back below it (liquidity grab)` : `broke above ${label} ${fmt(level)}`);
      if (!up && lo < level) took.push(close > level ? `swept ${label} ${fmt(level)} and is back above it (liquidity grab)` : `broke below ${label} ${fmt(level)}`);
    };
    if (prevBars.length) { check(`the ${prev.name} high`, hiOf(prevBars), true); check(`the ${prev.name} low`, loOf(prevBars), false); }
    if (day) { check('the previous day high', day.h, true); check('the previous day low', day.l, false); }
    const move = close - open;
    const dir = Math.abs(move) < range * 0.2 ? 'flat' : move > 0 ? 'up' : 'down';
    return {
      name: s.name, done, from: hm(s.start), to: hm(s.end), hi, lo, range, avg, move, dir, took,
      insideAll: prevBars.length > 0 && hi <= hiOf(prevBars) && lo >= loOf(prevBars),
    };
  });
}

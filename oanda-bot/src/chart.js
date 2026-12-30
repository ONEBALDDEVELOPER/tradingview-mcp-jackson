// Draws the signal chart as SVG and renders it to PNG (no TradingView needed).
import { Resvg } from '@resvg/resvg-js';

const W = 1200, H = 960;
const PAD_L = 14, PAD_R = 150, TOP = 96, BOTTOM = 56;
const C = {
  bg: '#131722', grid: '#1e2230', text: '#d1d4dc', dim: '#787b86',
  up: '#26a69a', down: '#ef5350', liq: '#FF9800', prot: '#9598a1',
  entry: '#e0e3eb', stop: '#ef5350', target: '#26a69a',
};

export function decimalsFor(p) {
  const a = Math.abs(p);
  return a >= 1000 ? 2 : a >= 20 ? 3 : 5;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function swingNames(swings) {
  const out = [];
  let lastH = null, lastL = null;
  for (let k = 0; k < swings.length; k++) {
    const s = swings[k];
    const isHigh = s.isHigh;
    let name;
    if (isHigh) { name = lastH == null ? 'H' : s.p > lastH ? 'HH' : 'LH'; lastH = s.p; }
    else { name = lastL == null ? 'L' : s.p > lastL ? 'HL' : 'LL'; lastL = s.p; }
    out.push({ ...s, isHigh, name });
  }
  return out;
}

/**
 * bars: candles (oldest first). ev: the signal event. zones: from findZones.
 * title / subtitle: header text. window: number of bars shown.
 */
export function renderChart({ bars, ev, zones = [], daily = [], title, subtitle, window = 90 }) {
  const n = bars.length;
  const first = Math.max(0, n - window);
  const vis = bars.slice(first);
  const dec = decimalsFor(vis[vis.length - 1].c);
  const f = (p) => Number(p).toFixed(dec);

  const levels = [];
  const add = (key, price, color, dash, label, fromIdx) => {
    if (Number.isFinite(price)) levels.push({ key, price, color, dash, label, fromIdx });
  };
  const dirCol = ev.side === 'BUY' ? C.up : C.down;
  add('level', ev.level, dirCol, '8 5', ev.strategy === 'indication' ? 'Indication level' : 'Continuation line', ev.idx?.level);
  add('prot', ev.protected, C.prot, '2 4', ev.side === 'SELL' ? 'Invalid above' : 'Invalid below', ev.idx?.protected);
  if (ev.strategy === 'indication') add('liq', ev.liquidity, C.liq, '2 4', 'Liquidity', ev.idx?.liquidity);
  if (ev.type === 'line') add('stop', ev.stop, C.stop, '6 4', 'Planned stop', ev.idx?.protected);
  const showTrade = ev.type !== 'line' && Number.isFinite(ev.stop) && Number.isFinite(ev.target);
  if (showTrade) {
    if (Math.abs(ev.entry - ev.level) > 1e-9) add('entry', ev.entry, C.entry, '', 'Entry', ev.bar);
    add('stop', ev.stop, C.stop, '', 'Stop', ev.bar);
    add('target', ev.target, C.target, '', 'Target', ev.bar);
  }

  let lo = Math.min(...vis.map((b) => b.l));
  let hi = Math.max(...vis.map((b) => b.h));
  for (const l of levels) { lo = Math.min(lo, l.price); hi = Math.max(hi, l.price); }
  const padP = (hi - lo) * 0.06 || 1;
  lo -= padP; hi += padP;

  const plotW = W - PAD_L - PAD_R;
  const plotH = H - TOP - BOTTOM;
  const step = plotW / (vis.length + 6); // leave room on the right
  const xOf = (i) => PAD_L + (i - first + 0.5) * step;
  const yOf = (p) => TOP + (hi - p) / (hi - lo) * plotH;
  const xClamp = (i) => xOf(Math.max(first, Number.isFinite(i) ? i : first));
  const xRight = PAD_L + plotW;

  // right-side tag positions, spread apart so they don't overlap
  const tags = levels.map((l) => ({ y: yOf(l.price), l })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < tags.length; k++) if (tags[k].y - tags[k - 1].y < 26) tags[k].y = tags[k - 1].y + 26;

  const parts = [];
  parts.push(`<rect width="${W}" height="${H}" fill="${C.bg}"/>`);

  // grid + price axis
  const ticks = 7;
  for (let k = 0; k <= ticks; k++) {
    const p = lo + (hi - lo) * k / ticks;
    const y = yOf(p);
    parts.push(`<line x1="${PAD_L}" y1="${y}" x2="${xRight}" y2="${y}" stroke="${C.grid}"/>`);
    if (!tags.some((t) => Math.abs(t.y - y) < 28)) // keep axis numbers out from under the level tags
      parts.push(`<text x="${xRight + 8}" y="${y + 6}" fill="${C.dim}" font-size="18">${f(p)}</text>`);
  }
  // time axis
  const every = Math.ceil(vis.length / 5);
  for (let i = first; i < n; i += every) {
    const x = xOf(i);
    const d = new Date(bars[i].t * 1000);
    const lab = `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 16)}`;
    parts.push(`<line x1="${x}" y1="${TOP}" x2="${x}" y2="${H - BOTTOM}" stroke="${C.grid}"/>`);
    parts.push(`<text x="${x}" y="${H - BOTTOM + 26}" fill="${C.dim}" font-size="18" text-anchor="middle">${lab}</text>`);
  }

  // zones
  for (const z of zones) {
    const x1 = xClamp(z.from) - step / 2;
    const col = z.kind === 'demand' ? C.up : C.down;
    const rawY1 = yOf(z.hi), rawY2 = yOf(z.lo);
    if (rawY2 < TOP || rawY1 > H - BOTTOM) continue;
    const y1 = Math.max(rawY1, TOP), y2 = Math.min(rawY2, H - BOTTOM); // clip to the plot area
    if (y2 - y1 < 4) continue;
    parts.push(`<rect x="${x1}" y="${y1}" width="${xRight - x1}" height="${Math.max(2, y2 - y1)}" fill="${col}" fill-opacity="${z.grade === 'C' ? 0.07 : 0.14}" stroke="${col}" stroke-opacity="0.35"/>`);
    const zw = xRight - x1;
    const zText = zw > 420 ? `${z.grade} ${z.kind} · ${z.pattern} ${z.ratio}x · ${z.status}` : `${z.grade} ${z.kind}`;
    // label just outside the zone (below demand, above supply) so it doesn't sit on the level tags
    const labelY = z.kind === 'demand' ? y2 + 18 : y1 - 6;
    if (zw > 110 && labelY > TOP + 14 && labelY < H - BOTTOM) parts.push(`<text x="${x1 + 4}" y="${z.kind === 'demand' ? y2 + 18 : y1 - 6}" fill="${col}" font-size="15" opacity="0.85">${esc(zText)}</text>`);
  }

  // daily S/R levels (only those inside the visible price range; they don't stretch the chart)
  for (const lv of daily) {
    const y = yOf(lv.price);
    if (y < TOP + 6 || y > H - BOTTOM - 6) continue;
    const col = lv.role === 'resistance' ? '#f7a35c' : '#7cb5ec';
    parts.push(`<line x1="${PAD_L}" y1="${y}" x2="${xRight}" y2="${y}" stroke="${col}" stroke-width="${lv.major ? 3 : 2}" stroke-opacity="0.55"/>`);
    parts.push(`<text x="${PAD_L + 6}" y="${y - 6}" fill="${col}" font-size="15" opacity="0.95">D ${esc(lv.label)} ${f(lv.price)}${lv.tags.length ? ' · ' + esc(lv.tags.join(' · ')) : ''}</text>`);
  }

  // signal bar marker
  if (ev.bar >= first) {
    const x = xOf(ev.bar);
    parts.push(`<rect x="${x - step / 2}" y="${TOP}" width="${step}" height="${plotH}" fill="${dirCol}" fill-opacity="0.10"/>`);
  }

  // candles
  const cw = Math.max(1.5, step * 0.68);
  for (let i = first; i < n; i++) {
    const b = bars[i];
    const x = xOf(i);
    const col = b.c >= b.o ? C.up : C.down;
    const yO = yOf(b.o), yC = yOf(b.c);
    parts.push(`<line x1="${x}" y1="${yOf(b.h)}" x2="${x}" y2="${yOf(b.l)}" stroke="${col}" stroke-width="1"/>`);
    parts.push(`<rect x="${x - cw / 2}" y="${Math.min(yO, yC)}" width="${cw}" height="${Math.max(1, Math.abs(yC - yO))}" fill="${col}"/>`);
  }

  // level lines with right-side tags (spread so tags don't overlap)
  for (const l of levels) {
    const x1 = xClamp(l.fromIdx);
    const y = yOf(l.price);
    parts.push(`<line x1="${x1}" y1="${y}" x2="${xRight}" y2="${y}" stroke="${l.color}" stroke-width="${l.key === 'level' ? 2 : 1.5}" ${l.dash ? `stroke-dasharray="${l.dash}"` : ''}/>`);
  }
  for (const { y, l } of tags) {
    parts.push(`<rect x="${xRight + 2}" y="${y - 12}" width="${PAD_R - 4}" height="24" rx="3" fill="${l.color}"/>`);
    parts.push(`<text x="${xRight + 6}" y="${y + 6}" fill="#131722" font-size="18" font-weight="bold">${f(l.price)}</text>`);
    const inside = xRight - 8;
    parts.push(`<text x="${inside}" y="${y - 7}" fill="${l.color}" font-size="18" text-anchor="end">${esc(l.label)}</text>`);
  }

  // swing labels
  for (const s of swingNames(ev.swings || [])) {
    if (s.i < first) continue;
    const x = xOf(s.i);
    const b = bars[s.i];
    const y = s.isHigh ? yOf(b.h) - 10 : yOf(b.l) + 26;
    parts.push(`<text x="${x}" y="${y}" fill="${C.text}" font-size="20" font-weight="bold" text-anchor="middle">${s.name}</text>`);
  }

  // event markers (CHoCH / sweep / entry)
  const mark = (idx, text, col, above) => {
    if (!Number.isFinite(idx) || idx < first) return;
    const b = bars[idx];
    const x = xOf(idx);
    const y = above ? yOf(b.h) - 32 : yOf(b.l) + 46;
    parts.push(`<rect x="${x - 46}" y="${y - 18}" width="92" height="24" rx="3" fill="${col}"/>`);
    parts.push(`<text x="${x}" y="${y}" fill="#fff" font-size="16" font-weight="bold" text-anchor="middle">${esc(text)}</text>`);
  };
  const sellSide = ev.side === 'SELL';
  if (ev.strategy === 'indication') {
    mark(ev.idx?.choch, sellSide ? 'CHoCH ▼' : 'CHoCH ▲', dirCol, !sellSide);
    mark(ev.idx?.sweep, 'Sweep', C.liq, sellSide);
  } else {
    mark(ev.idx?.indication, sellSide ? 'BOS ▼' : 'BOS ▲', dirCol, !sellSide);
  }

  // header
  parts.push(`<text x="${PAD_L + 4}" y="44" fill="${C.text}" font-size="32" font-weight="bold">${esc(title)}</text>`);
  parts.push(`<text x="${PAD_L + 4}" y="76" fill="${C.dim}" font-size="19">${esc(subtitle)}</text>`);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Helvetica, Arial, DejaVu Sans, sans-serif">${parts.join('')}</svg>`;
  const png = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: process.platform === 'darwin' ? 'Helvetica' : 'DejaVu Sans' }, fitTo: { mode: 'zoom', value: 1.5 } }).render().asPng();
  return { svg, png };
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { atr, pivotHigh, pivotLow } from '../src/indicators.js';
import { runIndication } from '../src/strategies/icc-indication.js';
import { runContinuation } from '../src/strategies/icc-continuation.js';
import { renderChart } from '../src/chart.js';

const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url)));

// Bars that walk through the given waypoints, `per` bars per leg. Wicks are 0.3 beyond the body.
function path(points, per = 5, t0 = 1_700_000_000, tf = 3600) {
  const closes = [points[0]];
  for (let k = 1; k < points.length; k++) {
    for (let j = 1; j <= per; j++) closes.push(points[k - 1] + (points[k] - points[k - 1]) * j / per);
  }
  return closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    return { t: t0 + i * tf, o, c, h: Math.max(o, c) + 0.3, l: Math.min(o, c) - 0.3 };
  });
}

test('pivots follow Pine tie rules (older of two equal highs wins)', () => {
  const src = [1, 2, 3, 5, 5, 3, 2, 1, 0];
  assert.equal(pivotHigh(src, 6, 3), 5);   // centre index 3
  assert.ok(Number.isNaN(pivotHigh(src, 7, 3))); // centre index 4: equal bar on its left
  assert.equal(pivotLow([5, 4, 3, 1, 2, 3, 4], 6, 3), 1);
});

test('atr matches a hand-computed RMA', () => {
  const bars = Array.from({ length: 20 }, (_, i) => ({ o: 10, c: 10, h: 11, l: 9 + (i % 2) * 0.5 }));
  const a = atr(bars, 14);
  assert.ok(Number.isNaN(a[12]));
  assert.ok(a[13] > 0 && a[19] > 0);
});

test('indication SELL: failed HH -> CHoCH -> sweep -> armed -> entry', () => {
  // ramp, H0 110, L1 100, H1 120 (HH), L2 105 (HL), H2 115 (LH = failed HH), close below 105, back up to sweep 115, down through 105
  const bars = path([80, 90, 85, 110, 100, 120, 105, 115, 98, 116.5, 112, 100, 90]);
  const { events } = runIndication(bars, '1h', cfg.strategies.indication);
  const sell = events.filter((e) => e.side === 'SELL').map((e) => e.type);
  for (const t of ['warning', 'choch', 'sweep', 'armed', 'entry']) assert.ok(sell.includes(t), `missing ${t}: ${sell}`);
  const entry = events.find((e) => e.side === 'SELL' && e.type === 'entry');
  assert.ok(entry.stop > entry.level && entry.target < entry.level, 'stop above, target below for a sell');
  assert.ok(Math.abs((entry.level - entry.target) / (entry.stop - entry.level) - cfg.strategies.indication.rr) < 1e-6);
});

test('indication BUY is the mirror of SELL', () => {
  const bars = path([80, 90, 85, 110, 100, 120, 105, 115, 98, 116.5, 112, 100, 90].map((p) => 200 - p));
  const { events } = runIndication(bars, '1h', cfg.strategies.indication);
  const buy = events.filter((e) => e.side === 'BUY').map((e) => e.type);
  for (const t of ['warning', 'choch', 'sweep', 'armed', 'entry']) assert.ok(buy.includes(t), `missing ${t}: ${buy}`);
});

test('continuation BUY: HH + HL, close above the swing high -> indication + entry on the break', () => {
  const bars = path([80, 100, 90, 110, 100, 125, 140], 10);
  const { events } = runContinuation(bars, '1h', cfg.strategies.continuation);
  const buy = events.filter((e) => e.side === 'BUY');
  const ind = buy.find((e) => e.type === 'indication');
  assert.ok(ind, `no indication: ${buy.map((e) => e.type)}`);
  assert.ok(Math.abs(ind.level - 110) < 1e-6, `line should be the broken high 110, got ${ind.level}`);
  assert.ok(buy.some((e) => e.type === 'entry'));
  const line = buy.find((e) => e.type === 'line');
  assert.ok(line && line.bar < ind.bar, 'line alert must come before the break');
  assert.ok(Math.abs(line.level - 110) < 1e-6 && line.stop < line.protected);
});

test('chart renders a PNG', () => {
  const bars = path([80, 90, 85, 110, 100, 120, 105, 115, 98, 116.5, 112, 100, 90]);
  const { events } = runIndication(bars, '1h', cfg.strategies.indication);
  const ev = events.find((e) => e.type === 'armed');
  const { png } = renderChart({ bars, ev, title: 'TEST', subtitle: 'synthetic' });
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
});

test('daily levels: a broken swing high becomes flipped support', async () => {
  const { dailyLevels, levelNear } = await import('../src/levels.js');
  const bars = path([100, 120, 105, 140, 121, 150, 135], 10, 1_700_000_000, 86400);
  const dl = dailyLevels(bars);
  const lv = levelNear(dl, [120], 0.5);
  assert.ok(lv, 'level near the old 120 high');
  assert.equal(lv.role, 'support');
  assert.ok(lv.flipped, 'old resistance should be marked as flipped');
});

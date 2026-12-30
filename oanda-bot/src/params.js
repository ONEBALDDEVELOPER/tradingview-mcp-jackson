// Strategy settings for one instrument and timeframe.
// config.json -> strategies.<key> holds the defaults. An instrument can override any of them in
// instruments[].overrides.<key>. A setting named <name>ByTf (e.g. rrByTf: { "15m": 8, "1h": 3 }) replaces <name>
// on the timeframes it lists.
export function paramsFor(cfg, key, tf, inst) {
  const p = { ...cfg.strategies[key], ...(inst?.overrides?.[key] || {}) };
  for (const [k, v] of Object.entries(p)) {
    if (!k.endsWith('ByTf') || !v || typeof v !== 'object') continue;
    if (v[tf] !== undefined) p[k.slice(0, -4)] = v[tf];
  }
  return p;
}

// Deriv public WebSocket (no account needed). Used for Volatility 15 (1s) and as a free test feed.
const URL = process.env.DERIV_WS_URL || 'wss://api.derivws.com/trading/v1/options/ws/public';
const GRAN = { '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };

export async function getCandles(symbol, tf, count) {
  const granularity = GRAN[tf];
  if (!granularity) throw new Error(`Unsupported timeframe ${tf}`);
  const raw = await request({
    ticks_history: symbol, style: 'candles', granularity,
    count: Math.min(count + 1, 5000), end: 'latest',
  });
  const now = Date.now() / 1000;
  return raw.candles
    .filter((k) => k.epoch + granularity <= now) // drop the bar still forming
    .map((k) => ({ t: k.epoch, o: +k.open, h: +k.high, l: +k.low, c: +k.close }));
}

function request(msg, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const timer = setTimeout(() => { ws.close(); reject(new Error(`Deriv timeout (${msg.ticks_history})`)); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ ...msg, req_id: 1 }));
    ws.onerror = () => { clearTimeout(timer); reject(new Error(`Deriv connection failed (${URL})`)); };
    ws.onmessage = (m) => {
      clearTimeout(timer);
      const d = JSON.parse(m.data);
      ws.close();
      if (d.error) reject(new Error(`Deriv ${msg.ticks_history}: ${d.error.message}`));
      else resolve(d);
    };
  });
}

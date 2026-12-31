// OANDA v20 REST: candles, account summary, home-currency conversion.
const GRAN = { '15m': 'M15', '1h': 'H1', '4h': 'H4', '1d': 'D' };

function host() {
  return (process.env.OANDA_ENV || 'practice') === 'live'
    ? 'https://api-fxtrade.oanda.com'
    : 'https://api-fxpractice.oanda.com';
}

export function oandaConfigured() {
  return Boolean(process.env.OANDA_API_TOKEN && process.env.OANDA_ACCOUNT_ID);
}

async function get(path) {
  const token = process.env.OANDA_API_TOKEN;
  if (!token) throw new Error('OANDA_API_TOKEN is not set in .env');
  const res = await fetch(host() + path, {
    headers: { Authorization: `Bearer ${token}`, 'Accept-Datetime-Format': 'UNIX' },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OANDA ${res.status} ${path}: ${body.errorMessage || res.statusText}`);
  return body;
}

// Returns completed candles only, oldest first: { t (unix sec), o, h, l, c }
export async function getCandles(instrument, tf, count) {
  const g = GRAN[tf];
  if (!g) throw new Error(`Unsupported timeframe ${tf}`);
  const n = Math.min(count + 1, 5000);
  const data = await get(`/v3/instruments/${instrument}/candles?granularity=${g}&count=${n}&price=M`);
  return data.candles
    .filter((k) => k.complete)
    .map((k) => ({
      t: Math.round(Number(k.time)),
      o: Number(k.mid.o), h: Number(k.mid.h), l: Number(k.mid.l), c: Number(k.mid.c), v: Number(k.volume),
    }));
}

export async function getAccount() {
  const id = process.env.OANDA_ACCOUNT_ID;
  const { account } = await get(`/v3/accounts/${id}/summary`);
  return { balance: Number(account.NAV ?? account.balance), currency: account.currency };
}

export async function listInstruments() {
  const id = process.env.OANDA_ACCOUNT_ID;
  const { instruments } = await get(`/v3/accounts/${id}/instruments`);
  return instruments.map((i) => i.name);
}

// Value in account currency of a 1.0 price move on 1 unit (= quote -> home conversion).
export async function quoteToHome(instrument) {
  const id = process.env.OANDA_ACCOUNT_ID;
  const quote = instrument.split('_').pop();
  const data = await get(`/v3/accounts/${id}/pricing?instruments=${instrument}&includeHomeConversions=true`);
  const hc = (data.homeConversions || []).find((h) => h.currency === quote);
  if (hc) return Number(hc.accountLoss);
  const p = data.prices?.[0]?.quoteHomeConversionFactors;
  if (p) return Number(p.negativeUnits);
  return 1;
}

// Latest mid price (the forming candle's price, not the last completed close).
export async function getPrice(instrument) {
  const id = process.env.OANDA_ACCOUNT_ID;
  const data = await get(`/v3/accounts/${id}/pricing?instruments=${instrument}`);
  const p = data.prices?.[0];
  const bid = Number(p?.closeoutBid ?? p?.bids?.[0]?.price), ask = Number(p?.closeoutAsk ?? p?.asks?.[0]?.price);
  return Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : NaN;
}

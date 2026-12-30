// Position size from the risk % and the stop distance.
import { oanda } from './feeds/index.js';
import { oandaConfigured } from './feeds/oanda.js';

let accountCache = null;

export async function accountInfo(cfg) {
  if (oandaConfigured()) {
    try {
      if (!accountCache || Date.now() - accountCache.at > 10 * 60 * 1000) {
        accountCache = { at: Date.now(), ...(await oanda.getAccount()), source: 'OANDA' };
      }
      return accountCache;
    } catch (e) {
      console.warn('[risk] account lookup failed, using config balance:', e.message);
    }
  }
  return { balance: cfg.risk.accountBalance, currency: cfg.risk.accountCurrency, source: 'config' };
}

const quoteOf = (inst) => inst.quote || (inst.name.endsWith('JPY') ? 'JPY' : 'USD');

// usdJpy: latest USDJPY price, used to convert JPY-quoted pairs when OANDA can't do it for us.
export async function positionSize(inst, feed, entry, stop, cfg, usdJpy) {
  const acct = await accountInfo(cfg);
  const riskAmt = acct.balance * cfg.risk.riskPercent / 100;
  const dist = Math.abs(entry - stop);
  if (!(dist > 0)) return null;
  const quote = quoteOf(inst);
  let perUnit = null; // account-currency value of a 1.0 price move on 1 unit
  if (feed.feed === 'oanda' && oandaConfigured()) {
    try { perUnit = await oanda.quoteToHome(feed.symbol); } catch { perUnit = null; }
  }
  // Deriv instruments with an OANDA account: borrow OANDA's conversion via a pair with the same quote currency.
  const PROXY = { USD: 'EUR_USD', JPY: 'USD_JPY', GBP: 'EUR_GBP' };
  if (perUnit == null && quote !== acct.currency && oandaConfigured() && PROXY[quote]) {
    try { perUnit = await oanda.quoteToHome(PROXY[quote]); } catch { perUnit = null; }
  }
  if (perUnit == null) {
    if (quote === acct.currency) perUnit = 1;
    else if (quote === 'JPY' && acct.currency === 'USD' && usdJpy > 0) perUnit = 1 / usdJpy;
    else return { riskAmt, currency: acct.currency, units: NaN, note: `no ${quote}->${acct.currency} rate` };
  }
  const units = riskAmt / (dist * perUnit) / (inst.contractSize ?? 1);
  const out = { riskAmt, currency: acct.currency, units, source: acct.source };
  const isFx = /^[A-Z]{6}$/.test(inst.name) && !/^(XAU|XAG|BTC|ETH)/.test(inst.name);
  if (isFx) out.lots = units / 100000;
  else if (inst.name.startsWith('XAU')) out.lots = units / 100;
  else if (inst.contractSize) out.lots = units; // Deriv synthetics: units are already lots
  return out;
}

import * as oanda from './oanda.js';
import * as deriv from './deriv.js';

export function feedFor(inst) {
  const override = process.env.FEED_OVERRIDE;
  if (override === 'deriv' && inst.deriv) return { feed: 'deriv', symbol: inst.deriv };
  if (inst.feed === 'oanda' && inst.oanda) return { feed: 'oanda', symbol: inst.oanda };
  return { feed: 'deriv', symbol: inst.deriv };
}

export async function getCandles(inst, tf, count) {
  const { feed, symbol } = feedFor(inst);
  return feed === 'oanda' ? oanda.getCandles(symbol, tf, count) : deriv.getCandles(symbol, tf, count);
}

export { oanda };

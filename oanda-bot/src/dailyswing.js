// The daily swing in plain words: trend, which leg price is in, where it is inside that leg, the level that ends the
// trend, and which way the lower timeframes should lean. Used in every setup alert and in the daily briefing.
// pb = structureBias(daily candles), price = the latest price.

export function dailySwing(pb, price, fmt = (x) => x.toFixed(2)) {
  if (!pb || pb.bias === 'unclear' || !Number.isFinite(pb.atr)) return null;
  const A = pb.atr, px = Number.isFinite(price) ? price : pb.last;
  const atrs = (d) => `${(Math.abs(d) / A).toFixed(1)} daily ATR`;
  const H = pb.lastHigh, L = pb.lastLow;
  // name the swings as the structure has them (an uptrend from a close above a LH still has a LH as its last high)
  const hN = pb.text?.startsWith('HH') ? 'HH' : 'LH', lN = pb.text?.endsWith('HL') ? 'HL' : 'LL';
  let trend, leg, where, ends, lean;

  if (pb.bias === 'bearish' || pb.bias === 'bullish') {
    const down = pb.bias === 'bearish';
    trend = `${down ? 'downtrend' : 'uptrend'} (${hN} ${fmt(H)}, ${lN} ${fmt(L)}${(down ? px > L : px < H) ? '' : `, price beyond the last ${down ? 'low' : 'high'}`})`;
    const main = down ? pb.leg === 'down' : pb.leg === 'up';
    if (pb.broken) {
      leg = down ? `closed above its LH ${fmt(pb.protected)}: the downtrend is broken` : `closed below its HL ${fmt(pb.protected)}: the uptrend is broken`;
      where = `price ${fmt(px)}`;
      ends = down ? `a new HL above ${fmt(L)} then a close above the new high confirms the turn up` : `a new LH below ${fmt(H)} then a close below the new low confirms the turn down`;
      lean = down ? 'buys are early-turn trades; sells only from a fresh LH' : 'sells are early-turn trades; buys only from a fresh HL';
    } else if (main) {
      leg = `in its main ${down ? 'down' : 'up'}-leg`;
      const ext = down ? pb.legLow : pb.legHigh;
      const beyond = down ? px < L : px > H;
      where = `price ${fmt(px)}, ${atrs(px - pb.protected)} ${down ? 'below the LH' : 'above the HL'}${beyond ? `, already past the last ${down ? 'LL' : 'HH'} (new ${down ? 'low' : 'high'} ${fmt(ext)})` : ''}`;
      ends = down ? `downtrend ends on a daily close above ${fmt(pb.protected)}` : `uptrend ends on a daily close below ${fmt(pb.protected)}`;
      lean = down
        ? 'lean: SELLS (with the daily main leg); buys only as quick pullback trades at daily support'
        : 'lean: BUYS (with the daily main leg); sells only as quick pullback trades at daily resistance';
    } else {
      leg = `in a pullback ${down ? 'up' : 'down'}-leg`;
      // how far the pullback has come back towards the protected swing
      const start = down ? pb.legLow : pb.legHigh;
      const span = pb.protected - start;
      const pct = span !== 0 ? Math.max(0, Math.min(1.5, (px - start) / span)) * 100 : NaN;
      where = `price ${fmt(px)}, ${Number.isFinite(pct) ? `${pct.toFixed(0)}% of the way back to the ${down ? 'LH' : 'HL'} ${fmt(pb.protected)}` : ''} (${atrs(pb.protected - px)} away)`;
      ends = down ? `downtrend ends on a daily close above ${fmt(pb.protected)}` : `uptrend ends on a daily close below ${fmt(pb.protected)}`;
      lean = down
        ? `lean: buys are PULLBACK trades (aim for ${fmt(pb.protected)}, not 8R); the best sells come near ${fmt(pb.protected)}, at the daily swing turn`
        : `lean: sells are PULLBACK trades (aim for ${fmt(pb.protected)}, not 8R); the best buys come near ${fmt(pb.protected)}, at the daily swing turn`;
    }
  } else {
    trend = `no clear trend (${hN} ${fmt(H)}, ${lN} ${fmt(L)})`;
    leg = `current leg ${pb.leg}`;
    where = `price ${fmt(px)}`;
    ends = `a close above ${fmt(H)} or below ${fmt(L)} gives it a direction`;
    lean = 'lean: none; both sides are pullback-sized trades between the range edges';
  }
  return { text: `Daily: ${trend}, ${leg}. ${where[0].toUpperCase() + where.slice(1)}. ${ends[0].toUpperCase() + ends.slice(1)}.`, lean: lean[0].toUpperCase() + lean.slice(1) + '.' };
}

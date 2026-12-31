// Replies to questions sent to the bot in Telegram. The bot runs every 5 minutes, so it answers on its next run.
// Only messages from TELEGRAM_CHAT_ID are answered; anyone else is ignored.
import { briefingPart, updatePart, sessionsPart, setupsFor } from './reports.js';
import { html } from './telegram.js';

export const COMMANDS = [
  { command: 'update', description: 'Price, daily swing, structure, VWAP cross and setups' },
  { command: 'daily', description: 'The daily briefing, now' },
  { command: 'sessions', description: 'Asia, London and New York session review' },
  { command: 'setups', description: 'Setups being tracked now' },
  { command: 'help', description: 'What you can ask' },
];

const INTENTS = [
  ['update', /\/update|\bupdate|\bstatus|what'?s (happening|going on)|\bnow\b|\boverview/],
  ['daily', /\/daily|\bdaily\b|\breport|\bbriefing|\bbias\b/],
  ['sessions', /\/sessions?|\bsessions?\b|\basia|\blondon|new york|\bny\b|\breview/],
  ['setups', /\/setups?|\bsetups?\b|\btrades?\b|\bsignals?\b|\balerts?\b/],
  ['help', /\/help|\/start|\bhelp\b|\bcommands?\b|what can you/],
];
// "share", "post it", "send to the channel": the reply is copied to the read-only channel too
const SHARE = /\bshare\b|\bpost\b|\bchannel\b|\bbroadcast\b/;
const MARKETS = [
  ['XAUUSD', /\bgold\b|\bxau/],
  ['NAS100', /\bnas|\bnasdaq|\bnq\b|\bndx/],
  ['US30', /\bus ?30|\bdow\b|\bdji|\bym\b/],
];

// what was asked: which reports, for which markets (none named = all)
export function parseQuestion(text) {
  const t = ` ${String(text || '').toLowerCase().replace(/@\w+/g, '')} `;
  const intents = INTENTS.filter(([, re]) => re.test(t)).map(([k]) => k);
  const markets = MARKETS.filter(([, re]) => re.test(t)).map(([k]) => k);
  return { intents: intents.length ? [...new Set(intents)] : ['unknown'], markets, share: SHARE.test(t) };
}

const HELP = [
  'Ask me in plain words, or tap a command:',
  '/update: price, daily swing, 4H/1H/15m structure, VWAP cross and setups',
  '/daily: the daily briefing, now',
  '/sessions: today\'s Asia, London and New York sessions',
  '/setups: setups being tracked now',
  '',
  'Add a market to ask about one only, e.g. "gold update", "nasdaq sessions", "us30 daily".',
  'Add "share" to copy the reply to the channel, e.g. "/update share" (position sizes are never shared).',
  'I check every 5 minutes, so the answer can take up to 5 minutes.',
].join('\n');

// The review of one session that has just closed, for every market (posted to the channel automatically).
export function sessionClosePost(name, ctx) {
  const parts = ctx.cfg.instruments.map((i) => sessionsPart(i, ctx.bars15Long[i.name], ctx.all[i.name]?.['1d'], ctx.prices[i.name], ctx.cfg.sessions, name));
  return `🕒 <b>${html(name)} session closed</b> · ${ctx.stamp}\n\n${parts.join('\n\n')}`;
}

// ctx = { cfg, all (candles per market), summary (active setups), prices, bars15Long, stamp }
export function answer(text, ctx) {
  const { intents, markets } = parseQuestion(text);
  const insts = ctx.cfg.instruments.filter((i) => !markets.length || markets.includes(i.name));
  const out = [];
  for (const k of intents) {
    if (k === 'help') out.push(`🤖 <b>ICC bot</b>\n${html(HELP)}`);
    if (k === 'unknown') out.push(`🤖 I didn't catch that.\n${html(HELP)}`);
    if (k === 'update') out.push(`📊 <b>Update</b> · ${ctx.stamp}\n\n` + insts.map((i) => updatePart(i, ctx.all[i.name], ctx.summary, ctx.prices[i.name], ctx.cfg)).join('\n\n'));
    if (k === 'daily') {
      const parts = insts.map((i) => briefingPart(i, ctx.all[i.name], ctx.summary, ctx.prices[i.name], 'now')).filter(Boolean);
      out.push(`🗓 <b>Daily report</b> · ${ctx.stamp}\n\n${parts.join('\n\n') || 'No daily data right now.'}`);
    }
    if (k === 'sessions') {
      out.push(`🕒 <b>Sessions review</b> · ${ctx.stamp}\n\n` + insts.map((i) => sessionsPart(i, ctx.bars15Long[i.name], ctx.all[i.name]?.['1d'], ctx.prices[i.name], ctx.cfg.sessions)).join('\n\n'));
    }
    if (k === 'setups') {
      const lines = insts.flatMap((i) => setupsFor(i, ctx.summary));
      out.push(`🎯 <b>Setups being tracked</b> · ${ctx.stamp}\n${lines.length ? html(lines.join('\n')) : 'None right now.'}`);
    }
  }
  return out;
}

// what the reports need beyond the alert check: live prices and 3 weeks of 15m candles (for the usual session sizes)
export function needsLongBars(questions) {
  return questions.some((q) => parseQuestion(q).intents.includes('sessions'));
}

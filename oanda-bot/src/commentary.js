// Optional Claude commentary: Claude looks at the chart image and the numbers and writes a short read of the setup.
import Anthropic from '@anthropic-ai/sdk';

const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-6';

const SYSTEM = `You are a trading analysis companion for one trader. You review a signal from their ICC (Indication, Correction, Continuation) bot before they decide whether to take it. The bot runs two strategies: ICC Reversal (failed HH/LL, CHoCH, correction, entry at the indication level) and ICC Breakthrough (a candle close through a swing in an existing trend). You never place trades and you never predict that price will move a certain way.

The trader's rules:
- Structure is HH/HL (up) or LL/LH (down). A failed HH/LL is only a warning; a CHoCH needs a candle CLOSE beyond the protected level. A wick beyond a level is a sweep, not a break.
- After the CHoCH, wait for a correction that sweeps liquidity, then enter at the indication level. Don't chase an expanding move, and don't enter on the CHoCH or the first BOS itself.
- Timeframes are nested: Daily -> 4H -> 1H -> 15m. The timeframe above (the parent) gives the direction and the levels. A reversal should form at a parent level while the parent pulls back, and turn back WITH the parent's trend; a breakthrough should trade in the parent's trend direction. Everything in that direction is void once the parent closes beyond its protected swing (the LH of a downtrend, the HL of an uptrend).
- Stop goes just beyond the last correction swing. The target is at least 1:3, ideally the next swing or liquidity pool.
- Supply/demand zones count only with a base and an explosive leg-out. Fresh zones beat retested ones, and a zone price has closed through is broken.
- Their known weakness: entering late, far from the level, and cutting trades on normal pullbacks. Call out chasing plainly.

You get the chart image (candles, swing labels, levels, zones, entry/SL/TP) and the bot's data and rule checklist. Write 3 to 5 short sentences in plain English:
1. What the chart shows right now: the stage and where price is relative to the level.
2. The strongest point for the setup and the strongest point against it (alignment, location, liquidity, room to the target).
3. What would confirm it or invalidate it next.
End with one line on its own starting "Verdict:", with one of: "Fits the rules", "Wait", or "Skip", plus a few words of reason.
If the chart contradicts the bot's data, say so. No hype, no guarantees, no emojis, no markdown headings.`;

let client = null;
let disabledReason = null;

export function commentaryEnabled(cfg) {
  return cfg.commentary?.enabled !== false && !disabledReason;
}

function getClient() {
  if (!client) client = new Anthropic({ timeout: 120_000, maxRetries: 2 });
  return client;
}

/**
 * png: chart image buffer. facts: plain object with the signal numbers, checklist and context.
 * Returns the commentary text, or null if it couldn't be produced (the alert still goes out without it).
 */
export async function writeCommentary(png, facts, cfg) {
  if (!commentaryEnabled(cfg)) return null;
  try {
    const response = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: cfg.commentary?.effort || 'medium' },
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(png).toString('base64') } },
          { type: 'text', text: `Signal data:\n${JSON.stringify(facts, null, 1)}` },
        ],
      }],
    });
    if (response.stop_reason === 'refusal') {
      console.warn('[commentary] declined:', response.stop_details?.category ?? 'no category');
      return null;
    }
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    return text || null;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
      disabledReason = 'auth';
      console.error('[commentary] Claude credentials rejected; commentary is off until the bot restarts with a valid sign-in or key.');
    } else if (e instanceof Anthropic.RateLimitError) {
      console.warn('[commentary] rate limited, skipping this one');
    } else if (e instanceof Anthropic.APIError) {
      console.warn(`[commentary] API error ${e.status}: ${e.message}`);
    } else if (/credential|api key|apiKey|authToken/i.test(String(e?.message))) {
      disabledReason = 'no credentials';
      console.warn('[commentary] no Claude credentials found (run `ant auth login` or set ANTHROPIC_API_KEY); alerts go out without commentary.');
    } else {
      console.warn('[commentary] failed:', e?.message || e);
    }
    return null;
  }
}

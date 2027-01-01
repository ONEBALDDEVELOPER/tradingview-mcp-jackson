# ICC signal bot (phase 1: alerts only)

Pulls candles, runs your two ICC models, and sends each stage to Telegram with a chart image and a rule checklist.
It never places trades in phase 1.

```
OANDA (or Deriv) candles → ICC Reversal + ICC Breakthrough → checklist + chart PNG → Telegram
```

- **Instruments:** XAUUSD, NAS100 and US30 (1H only) (OANDA). To add more, put them back in `instruments` in `config.json`; Deriv symbols are supported for markets OANDA does not list
- **Timeframes:** 15m, 1H, 4H. The bot runs every 5 minutes; alerts come after each 15-minute close, and the runs in between answer your questions.
- **Strategies:** **ICC Reversal** (port of `scripts/icc-indication-level.pine`, key `indication` in `config.json`) and **ICC Breakthrough** (port of `scripts/icc-continuation-level.pine`, key `continuation`), with the settings from your TradingView chart
- **SKIP on reversal entries:** an ICC Reversal ENTRY alert whose checklist has a ❌ (WAIT) starts with "⛔ SKIP" and has no position size. In the backtest of 2027-01-01 (5000 candles, alerted markets) skipping them kept +138.9R over 111 trades vs +127.9R over 198, with a worst losing run of -6R instead of -20R. Breakthrough entries are unchanged.
- **Break-even stop (gold 4H only):** once a trade is +2R (reversal) or +4R (breakthrough), the stop moves to the entry and Telegram says so. Set per timeframe with `beAtRByTf` in an instrument's `overrides`; test levels with `node exits.js XAUUSD --tf 4h --be 2,4` and, more realistically, `node backtest.js XAUUSD 4h --set instruments.0.overrides.continuation.beAtRByTf.4h=4`
- **Nested timeframes:** each timeframe trades inside the one above it (Daily → 4H → 1H → 15m). A reversal should form at a level of the timeframe above and turn back with its trend; a breakthrough should trade in its trend. When the timeframe above closes beyond its protected swing (its LH in a downtrend, its HL in an uptrend), the bot sends a ⛔ *plan void* message

## Setup

```bash
cd oanda-bot
npm install
cp .env.example .env      # then fill it in
```

1. **Telegram:** message @BotFather, send `/newbot`, and put the token in `TELEGRAM_BOT_TOKEN`. Open your new bot, press Start, then run
   `npm run test-telegram`. It prints your `TELEGRAM_CHAT_ID`. Put that in `.env` and run it again: you should get a test chart.
2. **OANDA:** open a practice account, generate an API token (Manage API Access), and set `OANDA_API_TOKEN` and `OANDA_ACCOUNT_ID`.
   On startup the bot warns you about any instrument your OANDA account can't trade (BTC depends on your region). For those, set `"feed": "deriv"` in `config.json`.
3. **No OANDA yet?** Put `FEED_OVERRIDE=deriv` in `.env` and every instrument uses Deriv's free public feed. Deriv's NAS100/US30 are its OTC prices, so expect small differences from OANDA.
4. **Claude commentary (optional):** `ant auth login`, or put `ANTHROPIC_API_KEY=` in `.env`. See *Claude commentary* below.

## Run

| Command | What it does |
|---|---|
| `npm start` | Runs forever. Sends a startup summary of active setups, then alerts on each new stage. |
| `npm run once` | Does one check, then exits |
| `node run.js --dry-run` | Prints the alerts and saves charts to `data/charts/` instead of sending them |
| `npm run scan` | Shows the current stage for every instrument and timeframe |
| `node run.js --history XAUUSD 1h --chart` | Lists every signal in the loaded bars and draws the latest one (use this for the phase 2 comparison with TradingView) |
| `npm test` | Runs the strategy tests |

The first run only records where each chart is, so it doesn't flood you with old signals. After that, every new stage is sent once (tracked in `data/state.json`), and every signal is logged to `data/signals.jsonl`.

## What gets sent

Settings live in `config.json → notify`:
- `send`: which stages alert you (default: warning, line, choch, armed, entry, indication, rearmed, invalidated, stop, target)
- `photo`: which of those come with a chart image (warning, line, choch, armed, entry, indication). `warning` = reversal heads-up (failed HH/LL, level known), `line` = breakthrough heads-up (line exists, not broken yet)
- `htfFilter`: when on (the default for 15m), a 15m setup is only sent if the 1H and 4H structure agree with its direction (your "15m only refines" rule). Once a setup has been sent, its follow-ups (stop/target/invalidated) are always sent.

Each setup alert includes entry, SL, TP, a position size for your risk % (from your OANDA balance, or `config.json → risk` without one), and the checklist:
higher-timeframe structure, CHoCH on a close, liquidity sweep, supply/demand zone grade, 1:3 floor, a chasing check (price more than 0.5 ATR from the level), NY-open window, instrument scope (rules.json is validated for XAUUSD only), and conflicts with the other strategy.

## Daily support / resistance

Every chart shows the nearest daily S/R levels (up to 3 above and 3 below price), and every setup alert gets two checklist lines:
- whether the swing that makes the setup formed at a daily level (✅ *Swing formed at daily resistance (old sup) 3875.64 (major, flip, 2x)*), or ⚠️ when it didn't
- whether a daily level sits between entry and target (⚠️ *Daily support 3538.30 in the way at 0.8R*)

The levels come from daily swing highs and lows. Minor levels use candle bodies with swing length 3. Major levels use wicks with 15 bars each side, and on OANDA a break is marked "vol break" when tick volume confirms it. Both are adapted from LuxAlgo's "Support and Resistance Levels with Breaks" (CC BY-NC-SA 4.0, personal use). Swings within 0.3 daily ATR merge into one level. A level that formed as a high and now sits below price (or a low now above price) is marked **flip**.

## Claude commentary

For chart alerts (choch, armed, entry, indication), Claude (`claude-opus-5-6`, effort `medium`) looks at the chart image and the numbers and writes 3 to 5 sentences: what the chart shows, the strongest point for and against the setup, what would confirm or kill it, and a `Verdict:` line (Fits the rules / Wait / Skip). Settings are in `config.json → commentary`.

Credentials: `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`.
Without credentials, alerts still go out, just without the commentary. Cost is roughly $0.03–0.05 per commented alert. If a request is declined, the server-side fallback (`fallbacks: "default"`) retries it on another model.

## Running 24/7 on a server (alerts while your Mac is off)

Any small Linux server works (Ubuntu 22.04/24.04 with 1 GB RAM is plenty), for example a Hetzner CX22 or a DigitalOcean basic droplet.
1. Create the server with your SSH key added.
2. On a server, Claude commentary needs a key: add `ANTHROPIC_API_KEY=...` to `.env` (an `ant auth login` on your Mac doesn't carry over).
3. From this folder on your Mac: `./deploy/deploy.sh ubuntu@SERVER_IP` (Oracle Cloud, free) or `root@SERVER_IP` (DigitalOcean, Hetzner). The first run installs Node 22, the fonts and a systemd service (auto-start on boot, restart on crash). Later runs push code changes.
4. Logs: `ssh root@SERVER_IP journalctl -u icc-bot -f`. Stop: `ssh root@SERVER_IP systemctl stop icc-bot`.

Run the bot in one place only (server *or* Mac), or every alert arrives twice. If an instrument gets no data for an hour, the bot sends a ⚠️ Telegram message, and a ✅ message when the data comes back.

## Ask the bot (Telegram)

Send the bot a message and it replies on its next run (within 5 minutes). It answers only your `TELEGRAM_CHAT_ID`.

| Ask | Reply |
|---|---|
| `/update`, "whats the update?" | Price and today's change, the daily swing and lean, 4H/1H/15m structure, VWAP cross, nearest daily levels, setups |
| `/daily`, "daily report" | The daily briefing, now |
| `/sessions`, "review the sessions" | The latest Asia, London and New York sessions: high, low, range against its usual size, direction, and which session or previous-day highs and lows it swept or broke |
| `/setups`, "any trades?" | The setups being tracked now |
| `/help` | What you can ask |

Add a market to ask about one only: "gold update", "nasdaq sessions", "us30 daily". Several questions in one
message get several replies. Session hours (in each city's own time, so summer time is handled) are Asia 09:00–18:00
Tokyo, London 08:00–17:00 London and New York 08:00–17:00 New York; change them with a `sessions` list in
`config.json` (`[{ "name", "tz", "start", "end" }]`). To try a question without Telegram:
`node run.js --ask "whats the update?"`.

## Read-only channel (for friends)

To let others read the alerts without being able to ask the bot anything or see your account size:

1. Telegram: **New Channel**, make it private, and invite your friends.
2. Channel settings, **Administrators**, add your bot, with only **Post messages** on.
3. Within 5 minutes the bot messages you privately with the channel's id. Put it in the GitHub secret
   `TELEGRAM_CHANNEL_ID` (and in `.env` if you run the bot on your Mac).

Alerts, plan-void messages and the daily briefing are then copied to the channel, **without the Size line**.
After Asia, London and New York each close, the bot also posts that session's review there (`notify.sessionReviews`).
Replies to questions only go to your own chat, unless you add **share** ("/update share", "gold sessions share"):
then the reply is copied to the channel too. The bot posts only to the channel in that secret, so adding it to
any other channel does nothing.

## Free 5-minute timer (cron-job.org)

GitHub's own schedule can be slow to start, or never start, on some accounts. cron-job.org (free) can press the
workflow's "Run workflow" button every 5 minutes instead. Running twice is harmless: the bot never sends the
same alert twice.

1. GitHub token (only you see it, never paste it in a chat): GitHub, Settings, Developer settings, Personal access
   tokens, **Fine-grained tokens**, Generate new token. Repository access: **Only select repositories**,
   `icc-signal-bot`. Permissions, Repository: **Actions: Read and write** (nothing else). Copy the token.
2. cron-job.org: sign up, **Create cronjob**.
   - URL: `https://api.github.com/repos/ONEBALDDEVELOPER/icc-signal-bot/actions/workflows/icc-bot.yml/dispatches`
   - Schedule: Custom, minutes `2,7,12,17,22,27,32,37,42,47,52,57`, every hour, every day (every 5 minutes, 2 minutes after each 5)
   - Advanced: method **POST**; body `{"ref":"main"}`; headers
     `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`,
     `X-GitHub-Api-Version: 2022-11-28`, `Content-Type: application/json`, `User-Agent: icc-signal-bot`
   - Save, then **Test run**: GitHub answers `204 No Content` and a new run appears under Actions.
3. When the token expires, generate a new one and paste it into the cronjob's Authorization header.

## Known differences from TradingView (check these in phase 2)
- Pivot ties: when two bars are equal, the older one counts as the swing. This is the common reading of `ta.pivothigh`, but it needs confirming against the chart.
- Warm-up: the bot replays the last 500 bars (2,000 on the 4H, about a year: `barsToLoadByTf` in `config.json`), while TradingView uses the full history. Long-lived setups near the start of that window can differ. A stop or target alert for a trade whose entry was never alerted says so.
- OANDA candles are mid prices, aligned to 17:00 New York, the same as TradingView's OANDA feed.
- Breakthrough entry defaults to **"On the break"**, as your Pine indicator does. Set `"entryMode": "On the retest of the line"` to wait for the retest instead.

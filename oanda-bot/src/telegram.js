// Telegram Bot API: text and photo messages (HTML captions).
const api = (method) => `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`;

export function telegramConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

export const html = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

async function call(method, body, attempts = 3) {
  for (let k = 1; ; k++) {
    let res;
    try {
      res = await fetch(api(method), body instanceof FormData
        ? { method: 'POST', body }
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    } catch (e) {
      // network blip (e.g. ECONNRESET): wait and retry
      if (k >= attempts) throw new Error(`Telegram ${method}: ${e.cause?.code || e.message}`);
      await new Promise((r) => setTimeout(r, 2000 * k));
      continue;
    }
    const data = await res.json().catch(() => ({}));
    if (data.ok) return data.result;
    const wait = data.parameters?.retry_after;
    if ((res.status === 429 || res.status >= 500) && k < attempts) {
      await new Promise((r) => setTimeout(r, (wait ? wait * 1000 : 2000 * k)));
      continue;
    }
    throw new Error(`Telegram ${method}: ${data.description || res.status}`);
  }
}

export async function sendMessage(text) {
  return call('sendMessage', { chat_id: process.env.TELEGRAM_CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true });
}

export async function sendPhoto(png, caption) {
  // Telegram captions max 1024 characters: send the overflow as a follow-up message.
  let cap = caption, rest = '';
  if (cap.length > 1000) {
    const cut = cap.lastIndexOf('\n', 1000);
    rest = cap.slice(cut + 1);
    cap = cap.slice(0, cut);
  }
  const fd = new FormData();
  fd.append('chat_id', process.env.TELEGRAM_CHAT_ID);
  fd.append('caption', cap);
  fd.append('parse_mode', 'HTML');
  fd.append('photo', new Blob([png], { type: 'image/png' }), 'chart.png');
  const r = await call('sendPhoto', fd);
  if (rest) await sendMessage(rest);
  return r;
}

// Long text: Telegram allows 4096 characters a message, so split at blank lines.
export async function sendLong(text) {
  const parts = [];
  let cur = '';
  for (const block of text.split('\n\n')) {
    if (cur && (cur.length + block.length + 2) > 3900) { parts.push(cur); cur = block; } else cur = cur ? cur + '\n\n' + block : block;
  }
  if (cur) parts.push(cur);
  for (const p of parts) await sendMessage(p);
}

// New messages sent to the bot since `offset` (and confirms the older ones to Telegram, so they come only once).
export async function getUpdates(offset) {
  return call('getUpdates', { offset, timeout: 0, allowed_updates: ['message'] });
}

// The menu Telegram shows when you type "/".
export async function setCommands(commands) {
  return call('setMyCommands', { commands });
}

// Finds the chat id of whoever last messaged the bot (setup helper).
export async function findChatId() {
  const updates = await call('getUpdates', {});
  const chats = new Map();
  for (const u of updates) {
    const chat = u.message?.chat || u.channel_post?.chat;
    if (chat) chats.set(chat.id, chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username);
  }
  return [...chats.entries()].map(([id, name]) => ({ id, name }));
}

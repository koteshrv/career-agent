// Admin alerts. Each channel is one HTTPS POST and is enabled by setting its
// environment variables; set both to receive both. Read at call time so a
// channel can be configured without touching the rest of the config.
//   DISCORD_WEBHOOK_URL                     - a channel webhook (treat as a secret)
//   TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID   - a bot and the chat it posts to

type Log = { warn: (obj: object, msg: string) => void };

const TIMEOUT_MS = 5_000;
const MAX_LENGTH = 1_900; // Discord rejects content over 2,000 characters

async function post(url: string, body: object): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** Sends `text` to every configured channel. Never throws: an alert that cannot be delivered is logged, not propagated. */
export async function notifyAdmins(text: string, log: Log): Promise<void> {
  const message = text.slice(0, MAX_LENGTH);
  const { DISCORD_WEBHOOK_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID } = process.env;
  const sends: [string, Promise<void>][] = [];

  if (DISCORD_WEBHOOK_URL) {
    // The text contains reporter-supplied details; allowed_mentions stops an
    // "@everyone" in them from pinging the channel.
    sends.push(['discord', post(DISCORD_WEBHOOK_URL, { content: message, allowed_mentions: { parse: [] } })]);
  }
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    // No parse_mode: the text is sent as plain text, so nothing in it is interpreted as markup.
    sends.push([
      'telegram',
      post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        chat_id: TELEGRAM_CHAT_ID,
        text: message,
        disable_web_page_preview: true,
      }),
    ]);
  }

  const results = await Promise.allSettled(sends.map(([, promise]) => promise));
  results.forEach((result, i) => {
    // Only the channel name and reason are logged: both URLs embed a secret.
    if (result.status === 'rejected') {
      log.warn({ channel: sends[i][0], reason: String(result.reason?.message ?? result.reason) }, 'Admin alert not delivered');
    }
  });
}

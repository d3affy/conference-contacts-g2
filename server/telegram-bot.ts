import type { Pool } from 'pg';
import { safeEqual } from './auth-telegram.ts';
import { transaction } from './db.ts';
import { problem } from './input.ts';
import type { BeforehiConfig } from './config.ts';

type Update = {
  update_id?: number;
  message?: { text?: string; chat?: { id?: number; type?: string }; from?: { id?: number; is_bot?: boolean } };
};
const numericId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export async function sendBotMessage(config: BeforehiConfig, chatId: number, text: string, button?: { text: string; url: string }) {
  if (!config.botToken) throw Error('Bot unavailable.');
  const response = await (config.fetcher ?? fetch)('https://api.telegram.org/bot' + config.botToken + '/sendMessage', {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000), redirect: 'error',
    body: JSON.stringify({
      chat_id: chatId, text,
      reply_markup: button ? { inline_keyboard: [[{ text: button.text, web_app: { url: button.url } }]] } : undefined,
      link_preview_options: { is_disabled: true },
    }),
  });
  if (!response.ok) throw Object.assign(Error('Telegram rejected message.'), { rejected: response.status < 500 && response.status !== 429 });
  const data = await response.json() as { ok?: boolean; result?: { message_id?: number } };
  if (!data.ok || !numericId(data.result?.message_id)) throw Error('Telegram returned no receipt.');
  return data.result!.message_id!;
}

export async function receiveUpdate(db: Pool, config: BeforehiConfig, header: unknown, body: unknown) {
  if (!config.webhookSecret || !config.botToken || !config.origin?.startsWith('https://')) throw problem(503, 'Bot webhook not configured.');
  if (typeof header !== 'string' || !safeEqual(Buffer.from(header), Buffer.from(config.webhookSecret))) {
    throw problem(401, 'Webhook authorization required.');
  }
  const update = body as Update | null;
  const message = update?.message;
  const userId = message?.from?.id;
  const chatId = message?.chat?.id;
  if (!numericId(update?.update_id) || !numericId(userId) || chatId !== userId || message?.chat?.type !== 'private' ||
      message.from?.is_bot || typeof message.text !== 'string' || !/^\/start(?:@[a-z0-9_]+)?(?:\s|$)/i.test(message.text)) return;
  const fresh = await transaction(db, async c => {
    const inserted = await c.query('INSERT INTO telegram_updates(id) VALUES($1) ON CONFLICT DO NOTHING', [update.update_id]);
    if (!inserted.rowCount) return false;
    await c.query("DELETE FROM telegram_updates WHERE created_at<now()-interval '7 days'");
    await c.query(`INSERT INTO telegram_chats(user_id,chat_id) VALUES($1,$2) ON CONFLICT(user_id)
      DO UPDATE SET chat_id=EXCLUDED.chat_id`, [userId, chatId]);
    return true;
  });
  if (fresh) await sendBotMessage(config, chatId, 'BeforeHi helps you decide who to meet and what to ask.', {
    text: 'Open BeforeHi', url: config.origin.replace(/\/$/, '') + '/mini.html',
  });
}

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { digest, transaction } from './db.ts';
import { problem } from './input.ts';

const proofLifetimeSeconds = 300;
export const newToken = () => randomBytes(32).toString('base64url');
export const safeEqual = (left: Buffer, right: Buffer) => left.length === right.length && timingSafeEqual(left, right);

export function verifyInitData(raw: string, botToken: string, now = Date.now()) {
  const params = new URLSearchParams(raw);
  const keys = new Set(params.keys());
  if (keys.size !== params.size || !/^[a-f0-9]{64}$/i.test(params.get('hash') ?? '')) throw problem(401, 'Invalid Telegram authorization.');
  const hash = params.get('hash')!.toLowerCase();
  params.delete('hash');
  params.sort();
  const check = [...params].map(([key, value]) => key + '=' + value).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  if (!safeEqual(Buffer.from(hash, 'hex'), createHmac('sha256', secret).update(check).digest())) throw problem(401, 'Invalid Telegram authorization.');
  const issued = Number(params.get('auth_date'));
  const present = Math.floor(now / 1000);
  if (!Number.isSafeInteger(issued) || issued > present + 30 || issued <= present - proofLifetimeSeconds) {
    throw problem(401, 'Reopen BeforeHi from Telegram to sign in.');
  }
  let user: {id?: unknown};
  try { user = JSON.parse(params.get('user') ?? 'null'); } catch { throw problem(401, 'Invalid Telegram authorization.'); }
  if (typeof user?.id !== 'number' || !Number.isSafeInteger(user.id) || user.id < 1) throw problem(401, 'Invalid Telegram authorization.');
  return { hash, userId: user.id, expiresAt: new Date((issued + proofLifetimeSeconds) * 1000) };
}

export async function telegramSession(db: Pool, initData: string, botToken: string) {
  const { hash, userId, expiresAt } = verifyInitData(initData, botToken);
  const token = newToken();
  const accountId = await transaction(db, async client => {
    await client.query('DELETE FROM telegram_proofs WHERE expires_at <= now()');
    await client.query('DELETE FROM telegram_sessions WHERE expires_at <= now()');
    const proof = await client.query('INSERT INTO telegram_proofs VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING hash', [hash, expiresAt]);
    if (!proof.rowCount) throw problem(401, 'Reopen BeforeHi from Telegram to sign in.');
    const account = await client.query<{id: string}>(`INSERT INTO accounts(id,telegram_user_id) VALUES($1,$2)
      ON CONFLICT(telegram_user_id) DO UPDATE SET telegram_user_id=EXCLUDED.telegram_user_id RETURNING id`, [randomUUID(), userId]);
    const id = account.rows[0].id;
    await client.query("INSERT INTO telegram_sessions VALUES($1,$2,now()+interval '12 hours')", [digest(token), id]);
    return id;
  });
  return { token, account_id: accountId };
}

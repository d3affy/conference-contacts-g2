import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { digest, transaction } from './db.ts';
import { bearer, problem } from './input.ts';

export type Principal = {
  account: string;
  channel: 'telegram' | 'glasses';
  sessionHash: string;
  installation?: string;
};

export async function installationAccount(client: PoolClient, installation: string) {
  let linked = await client.query<{account_id: string}>('SELECT account_id FROM account_installations WHERE installation_id=$1', [installation]);
  if (linked.rowCount) return linked.rows[0].account_id;
  await client.query('SELECT id FROM installations WHERE id=$1 FOR UPDATE', [installation]);
  linked = await client.query<{account_id: string}>('SELECT account_id FROM account_installations WHERE installation_id=$1', [installation]);
  if (linked.rowCount) return linked.rows[0].account_id;
  const id = randomUUID();
  await client.query('INSERT INTO accounts(id) VALUES($1)', [id]);
  await client.query('INSERT INTO account_installations VALUES($1,$2)', [installation, id]);
  return id;
}

export async function authenticate(db: Pool, authorization: string | undefined): Promise<Principal> {
  const token = bearer.exec(authorization ?? '')?.[1];
  if (!token) throw problem(401, 'Session required.');
  const sessionHash = digest(token);
  const found = await db.query<{account_id: string | null; installation_id: string | null}>(`
    SELECT account_id,NULL::uuid AS installation_id FROM telegram_sessions WHERE token_hash=$1 AND expires_at>now()
    UNION ALL
    SELECT ai.account_id,i.id FROM installations i LEFT JOIN account_installations ai ON ai.installation_id=i.id WHERE i.token_hash=$1
    LIMIT 1`, [sessionHash]);
  const row = found.rows[0];
  if (!row) throw problem(401, 'Session expired.');
  if (!row.installation_id) return { account: row.account_id!, channel: 'telegram', sessionHash };
  const installation = row.installation_id;
  const account = row.account_id ?? await transaction(db, client => installationAccount(client, installation));
  return { account, channel: 'glasses', sessionHash, installation };
}

export function telegramOnly(principal: Principal) {
  if (principal.channel !== 'telegram') throw problem(403, 'Open BeforeHi from your Telegram account.');
}

export async function lockPrincipal(client: PoolClient, p: Principal) {
  if (p.installation) {
    const mapping = await client.query('SELECT 1 FROM account_installations WHERE installation_id=$1 AND account_id=$2 FOR UPDATE',
      [p.installation, p.account]);
    if (!mapping.rowCount) throw problem(409, 'Device link changed. Refresh BeforeHi.');
  }
  await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [p.account]);
}

export async function receipt<T>(client: PoolClient, owner: string, action: string, key: string, input: unknown, apply: () => Promise<T>) {
  const bodyHash = digest(JSON.stringify(input));
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([owner, action, key])]);
  const previous = (await client.query<{body_hash: string; result: T}>(
    'SELECT body_hash,result FROM request_receipts WHERE owner=$1 AND action=$2 AND key=$3', [owner, action, key],
  )).rows[0];
  if (previous) {
    if (previous.body_hash !== bodyHash) throw problem(409, 'Request key already used.');
    return previous.result;
  }
  const result = await apply();
  await client.query('INSERT INTO request_receipts(owner,action,key,body_hash,result) VALUES($1,$2,$3,$4,$5)',
    [owner, action, key, bodyHash, result]);
  return result;
}

import type { Pool } from 'pg';
import type { Principal } from './accounts.ts';
import { transaction } from './db.ts';
import { problem } from './input.ts';
import { issueRestartToken } from './auth-telegram.ts';

export async function deleteAccount(db: Pool, principal: Principal, botToken?: string) {
  const owner = principal.account;
  return transaction(db, async client => {
    // Pairing also locks installations before their account. Keep an unlink from
    // transferring a device between the ownership check and deletion.
    await client.query(`SELECT i.id FROM installations i JOIN account_installations ai ON ai.installation_id=i.id
      WHERE ai.account_id=$1 ORDER BY i.id FOR UPDATE OF i,ai`, [owner]);
    const { rows: [account] } = await client.query<{telegram_user_id: string | null}>(`
      SELECT a.telegram_user_id FROM accounts a WHERE a.id=$1 AND EXISTS (
        SELECT 1 FROM telegram_sessions s WHERE s.account_id=a.id AND s.token_hash=$2 AND s.expires_at>now()
        UNION ALL SELECT 1 FROM installations i JOIN account_installations ai ON ai.installation_id=i.id
          WHERE ai.account_id=a.id AND i.id=$3 AND i.token_hash=$2)
      FOR UPDATE OF a`, [owner, principal.sessionHash,principal.installation??null]);
    if (!account) throw problem(401, 'Session expired.');

    const { rows } = await client.query<{installation_id: string}>(
      'SELECT installation_id FROM account_installations WHERE account_id=$1 FOR UPDATE', [owner]);
    const devices = rows.map(row => row.installation_id);
    const scopes = [owner, ...devices];
    await client.query('DELETE FROM usage_buckets WHERE string_to_array(key,\':\') && $1::text[]', [scopes]);
    await client.query('DELETE FROM telegram_chats WHERE user_id=$1', [account.telegram_user_id]);
    await client.query('DELETE FROM claims WHERE scope_key=$1 OR starts_with(scope_key,$2)', ['owner:'+owner, 'owner:'+owner+':']);
    await client.query('DELETE FROM pairings WHERE proposed_account_id=$1 OR accepted_account_id=$1', [owner]);

    // These original-schema references restrict account deletion. Their children
    // (turns, notes, roster, meetings, job results and evidence) cascade via FKs.
    for (const table of ['request_receipts','source_observations','bookmarks','threads','briefs','work_jobs','connections']) {
      await client.query('DELETE FROM '+table+' WHERE owner=$1', [owner]);
    }
    if (devices.length) {
      await client.query('DELETE FROM contacts WHERE owner=ANY($1::uuid[])', [devices]);
      await client.query('DELETE FROM searches WHERE owner=ANY($1::uuid[])', [devices]);
      await client.query('DELETE FROM installations WHERE id=ANY($1::uuid[])', [devices]);
    }
    // Deleting sessions removes their OAuth states. The remaining private data
    // (sources, profile memory, personal Briefs and GitHub credentials) cascades.
    await client.query('DELETE FROM telegram_sessions WHERE account_id=$1', [owner]);
    await client.query('DELETE FROM oauth_states WHERE owner=$1', [owner]);
    await client.query('DELETE FROM accounts WHERE id=$1', [owner]);
    return principal.channel==='telegram' && account.telegram_user_id && botToken
      ? { restart_token: issueRestartToken(account.telegram_user_id, botToken) } : { deleted: true };
  });
}

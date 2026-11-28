import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { transaction } from './db.ts';
import type { Principal } from './accounts.ts';
import { telegramOnly } from './accounts.ts';
import { problem } from './input.ts';

type Pairing = {
  id: string;
  installation_id: string;
  proposed_account_id: string | null;
  accepted_account_id: string | null;
  transfer_revision: string | null;
  acknowledged_phone: boolean;
  acknowledged_glasses: boolean;
  cancelled: boolean;
  expired: boolean;
};

const codeHash = (code: string, secret: string) => createHmac('sha256', secret).update(code).digest('hex');
const linkTicketMac = (id: string, secret: string) => createHmac('sha256', secret)
  .update('beforehi:pairing-link:v1:', 'utf8').update(id, 'utf8').digest().subarray(0, 16).toString('base64url');
const linkTicket = (id: string, secret: string) => {
  const compact = id.replaceAll('-', '');
  return compact + '_' + linkTicketMac(compact, secret);
};

function linkTicketId(ticket: string, secret: string) {
  if (!/^[0-9a-f]{32}_[A-Za-z0-9_-]{22}$/.test(ticket)) throw problem(400, 'Link ticket is malformed.');
  const compact=ticket.slice(0,32),mac=ticket.slice(33);
  const expected = linkTicketMac(compact, secret);
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) throw problem(400, 'Link ticket is malformed.');
  return compact.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function manualCode(id:string,secret:string) {
  const bytes=createHmac('sha256',secret).update('beforehi:manual-link:v1:'+id).digest();
  return String(bytes.readUIntBE(0,6)%100_000_000).padStart(8,'0');
}

export async function startPairing(db: Pool, principal: Principal, secret: string, resume=false) {
  if (!principal.installation) throw problem(403, 'Start linking on your glasses.');
  return transaction(db, async c => {
    await c.query('SELECT id FROM installations WHERE id=$1 FOR UPDATE', [principal.installation]);
    await c.query("DELETE FROM pairings WHERE expires_at<now()-interval '1 day'");
    if(resume) {
      const {rows:[active]}=await c.query(`SELECT id,code_hash,expires_at,proposed_account_id FROM pairings
        WHERE installation_id=$1 AND NOT cancelled AND accepted_account_id IS NULL AND expires_at>now()
        ORDER BY expires_at DESC LIMIT 1 FOR UPDATE`,[principal.installation]);
      if(active) {
        const code=manualCode(active.id,secret);
        return {pairing_id:active.id,link_token:linkTicket(active.id,secret),expires_at:active.expires_at,
          code:codeHash(code,secret)===active.code_hash?code:undefined,
          ...(active.proposed_account_id?{status:'legacy_selection_required',snapshot:await transferSnapshot(c,principal.account)}:{})};
      }
    }
    await c.query('UPDATE pairings SET cancelled=true WHERE installation_id=$1 AND accepted_account_id IS NULL', [principal.installation]);
    for (let i = 0; i < 5; i++) {
      const id = randomUUID();
      const code=manualCode(id,secret);
      const row = await c.query(`INSERT INTO pairings(id,installation_id,code_hash,expires_at)
        VALUES($1,$2,$3,now()+interval '5 minutes') ON CONFLICT DO NOTHING RETURNING id,expires_at`,
      [id, principal.installation, codeHash(code, secret)]);
      if (row.rowCount) return { pairing_id: row.rows[0].id, code, link_token: linkTicket(id, secret), expires_at: row.rows[0].expires_at };
    }
    throw problem(503, 'Try creating another link code.');
  });
}

async function readPairing(c: PoolClient, property: 'id' | 'code_hash', value: string) {
  // All mutating paths lock the installation before locking its pairing.
  const found = await c.query<{installation_id: string}>('SELECT installation_id FROM pairings WHERE ' + property + '=$1', [value]);
  if (!found.rowCount) throw problem(404, 'Link code unavailable.');
  await c.query('SELECT id FROM installations WHERE id=$1 FOR UPDATE', [found.rows[0].installation_id]);
  const r = await c.query<Pairing>('SELECT *,expires_at<=now() AS expired FROM pairings WHERE ' + property + '=$1 FOR UPDATE', [value]);
  if (!r.rowCount || r.rows[0].cancelled) throw problem(404, 'Link code unavailable.');
  return r.rows[0];
}

async function currentAccount(c: PoolClient, installation: string) {
  const r = await c.query<{id: string; telegram_user_id: string | null}>(`SELECT a.id,a.telegram_user_id FROM account_installations ai
    JOIN accounts a ON a.id=ai.account_id WHERE ai.installation_id=$1 FOR UPDATE OF ai,a`, [installation]);
  return r.rows[0];
}

async function transferSnapshot(c: PoolClient, account: string) {
  const r = await c.query<{briefs: number; bookmarks: number; conversations: number; jobs: number; personal: number; busy: boolean; revision: string}>(`
    SELECT (SELECT count(*)::int FROM briefs WHERE owner=$1) AS briefs,
           (SELECT count(*)::int FROM bookmarks WHERE owner=$1) AS bookmarks,
           (SELECT count(*)::int FROM threads WHERE owner=$1) AS conversations,
           (SELECT count(*)::int FROM work_jobs WHERE owner=$1) AS jobs,
           ((SELECT count(*)::int FROM topic_personal WHERE owner=$1 AND version>0) +
            (SELECT count(*)::int FROM chat_preferences WHERE owner=$1 AND (about<>'' OR goal<>''))) AS personal,
           EXISTS(SELECT 1 FROM work_jobs WHERE owner=$1 AND state IN ('queued','running','waiting_input')) AS busy,
           md5(CONCAT(
             (SELECT md5(jsonb_build_array(about,goal)::text) FROM chat_preferences WHERE owner=$1),
             (SELECT string_agg(CONCAT(id,version),',' ORDER BY id) FROM bookmarks WHERE owner=$1),
             (SELECT string_agg(id::text,',' ORDER BY id) FROM threads WHERE owner=$1),
             (SELECT string_agg(id::text,',' ORDER BY id) FROM briefs WHERE owner=$1),
             (SELECT string_agg(CONCAT(id,state),',' ORDER BY id) FROM work_jobs WHERE owner=$1),
             (SELECT string_agg(CONCAT(topic_kind,topic_key,version),',' ORDER BY topic_kind,topic_key) FROM topic_personal WHERE owner=$1))) AS revision`, [account]);
  return r.rows[0];
}

async function bind(c: PoolClient, pair: Pairing, account: string) {
  await c.query('UPDATE account_installations SET account_id=$2 WHERE installation_id=$1', [pair.installation_id, account]);
  await c.query('UPDATE pairings SET accepted_account_id=$2 WHERE id=$1', [pair.id, account]);
  return { pairing_id: pair.id, status: 'linked' as const };
}

export async function confirmPairing(db: Pool, principal: Principal, credential: string, secret: string, kind: 'code' | 'link_token' = 'code') {
  telegramOnly(principal);
  const property = kind === 'link_token' ? 'id' : 'code_hash';
  const lookup = kind === 'link_token' ? linkTicketId(credential, secret) : codeHash(credential, secret);
  if (kind === 'code' && !/^\d{8}$/.test(credential)) throw problem(400, 'Enter the eight-digit code from your glasses.');
  return transaction(db, async c => {
    const pair = await readPairing(c, property, lookup);
    if (pair.accepted_account_id === principal.account) return { pairing_id: pair.id, status: 'linked' as const };
    if (pair.accepted_account_id || (pair.proposed_account_id && pair.proposed_account_id !== principal.account)) {
      throw problem(409, 'This link belongs to another account.');
    }
    if (pair.expired) throw problem(410, 'Link code expired.');
    const current = await currentAccount(c, pair.installation_id);
    if (current.id === principal.account) return bind(c, pair, principal.account);
    if (current.telegram_user_id) throw problem(409, 'Unlink this installation from its current owner first.');
    const snapshot = await transferSnapshot(c, current.id);
    if (snapshot.briefs || snapshot.bookmarks || snapshot.conversations || snapshot.jobs || snapshot.personal) {
      await c.query(`UPDATE pairings SET proposed_account_id=$2,transfer_revision=$3,
        acknowledged_phone=acknowledged_phone AND transfer_revision=$3,
        acknowledged_glasses=acknowledged_glasses AND transfer_revision=$3 WHERE id=$1`,
      [pair.id, principal.account, snapshot.revision]);
      return { pairing_id: pair.id, status: 'legacy_selection_required' as const, snapshot };
    }
    return bind(c, pair, principal.account);
  });
}

export async function pairingStatus(db: Pool, principal: Principal, id: string) {
  const r = await db.query<Pairing>(`SELECT *,expires_at<=now() AS expired FROM pairings
    WHERE id=$1 AND (installation_id=$2 OR proposed_account_id=$3 OR accepted_account_id=$3)`,
  [id, principal.installation ?? null, principal.channel === 'telegram' ? principal.account : null]);
  const pair = r.rows[0];
  if (!pair || pair.cancelled) throw problem(404, 'Link code unavailable.');
  const status = pair.accepted_account_id ? 'linked' : pair.expired ? 'expired'
    : pair.proposed_account_id ? 'legacy_selection_required' : 'pending';
  if (status !== 'legacy_selection_required') return { pairing_id: id, status };
  return transaction(db, async c => {
    const current = await currentAccount(c, pair.installation_id);
    return { pairing_id: id, status, snapshot: await transferSnapshot(c, current.id) };
  });
}

export async function chooseTransfer(db: Pool, principal: Principal, id: string, choice: unknown, revision: unknown) {
  if (choice !== 'transfer_all' && choice !== 'keep_separate') throw problem(400, 'Choose how to link your devices.');
  return transaction(db, async c => {
    const pair = await readPairing(c, 'id', id);
    if (!pair.proposed_account_id || (principal.channel === 'glasses'
      ? principal.installation !== pair.installation_id : principal.account !== pair.proposed_account_id)) throw problem(404, 'Link code unavailable.');
    if (pair.accepted_account_id) return { pairing_id: id, status: 'linked' as const };
    if (pair.expired) throw problem(410, 'Link code expired.');
    if (choice === 'keep_separate') {
      await c.query('UPDATE pairings SET cancelled=true WHERE id=$1', [id]);
      return { pairing_id: id, status: 'cancelled' as const };
    }
    const current = await currentAccount(c, pair.installation_id);
    if (current.telegram_user_id) throw problem(409, 'This installation is already linked.');
    const snapshot = await transferSnapshot(c, current.id);
    if (snapshot.busy || snapshot.revision !== revision || snapshot.revision !== pair.transfer_revision) {
      await c.query(`UPDATE pairings SET transfer_revision=$2,acknowledged_phone=false,acknowledged_glasses=false WHERE id=$1`, [id, snapshot.revision]);
      return { pairing_id: id, status: 'legacy_selection_required' as const, snapshot };
    }
    const phone = principal.channel === 'telegram' || pair.acknowledged_phone;
    const glasses = principal.channel === 'glasses' || pair.acknowledged_glasses;
    await c.query('UPDATE pairings SET acknowledged_phone=$2,acknowledged_glasses=$3 WHERE id=$1', [id, phone, glasses]);
    if (!phone || !glasses) return { pairing_id: id, status: 'waiting_for_other_device' as const };
    await c.query(`INSERT INTO chat_preferences(owner,about,goal,about_updated_at,goal_updated_at)
      SELECT $2,about,goal,about_updated_at,goal_updated_at FROM chat_preferences WHERE owner=$1
      ON CONFLICT(owner) DO UPDATE SET about=COALESCE(NULLIF(chat_preferences.about,''),excluded.about),
        goal=COALESCE(NULLIF(chat_preferences.goal,''),excluded.goal),
        about_updated_at=CASE WHEN chat_preferences.about='' AND excluded.about<>'' THEN excluded.about_updated_at ELSE chat_preferences.about_updated_at END,
        goal_updated_at=CASE WHEN chat_preferences.goal='' AND excluded.goal<>'' THEN excluded.goal_updated_at ELSE chat_preferences.goal_updated_at END`,[current.id,pair.proposed_account_id]);
    await c.query('DELETE FROM chat_preferences WHERE owner=$1',[current.id]);
    await c.query(`DELETE FROM topic_threads old USING topic_threads canonical
      WHERE old.owner=$1 AND canonical.owner=$2 AND old.topic_kind=canonical.topic_kind AND old.topic_key=canonical.topic_key`,
    [current.id,pair.proposed_account_id]);
    await c.query(`UPDATE bookmarks canonical SET pinned=canonical.pinned OR old.pinned,
      upcoming=canonical.upcoming OR old.upcoming,version=canonical.version+1
      FROM bookmarks old WHERE old.owner=$1 AND canonical.owner=$2 AND old.event_id=canonical.event_id`,
    [current.id,pair.proposed_account_id]);
    await c.query(`DELETE FROM bookmarks old USING bookmarks canonical
      WHERE old.owner=$1 AND canonical.owner=$2 AND old.event_id=canonical.event_id`,
    [current.id,pair.proposed_account_id]);
    await c.query(`INSERT INTO topic_personal(owner,topic_kind,topic_key,version,marked,conversation)
      SELECT $2,topic_kind,topic_key,version,marked,conversation FROM topic_personal WHERE owner=$1
      ON CONFLICT(owner,topic_kind,topic_key) DO UPDATE SET
        version=GREATEST(topic_personal.version,EXCLUDED.version)+1,
        marked=topic_personal.marked OR EXCLUDED.marked,
        conversation=COALESCE(topic_personal.conversation,EXCLUDED.conversation)`,
    [current.id,pair.proposed_account_id]);
    await c.query('UPDATE topic_notes SET owner=$2 WHERE owner=$1',[current.id,pair.proposed_account_id]);
    await c.query('DELETE FROM topic_personal WHERE owner=$1',[current.id]);
    for (const table of ['connections','meetings','briefs','threads','topic_threads','bookmarks','work_jobs'] as const) {
      await c.query('UPDATE ' + table + ' SET owner=$2 WHERE owner=$1', [current.id, pair.proposed_account_id]);
    }
    await c.query('UPDATE accounts SET bookmark_revision=bookmark_revision+1 WHERE id=$1', [pair.proposed_account_id]);
    return bind(c, pair, pair.proposed_account_id);
  });
}

export async function unlinkInstallation(db: Pool, p: Principal) {
  if (!p.installation) throw problem(403, 'Unlink from your glasses.');
  return transaction(db, async c => {
    await c.query('SELECT id FROM installations WHERE id=$1 FOR UPDATE', [p.installation]);
    const current = await currentAccount(c, p.installation!);
    if (!current.telegram_user_id) return;
    const next = randomUUID();
    await c.query('INSERT INTO accounts(id) VALUES($1)', [next]);
    await c.query('UPDATE account_installations SET account_id=$2 WHERE installation_id=$1', [p.installation, next]);
    await c.query('UPDATE pairings SET cancelled=true WHERE installation_id=$1', [p.installation]);
  });
}

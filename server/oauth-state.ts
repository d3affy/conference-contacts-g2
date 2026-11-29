import type { Pool, PoolClient } from 'pg';
import { lockPrincipal, type Principal } from './accounts.ts';
import { digest, transaction } from './db.ts';
import { problem } from './input.ts';

export type OAuthProvider = 'calendar'|'github'|'github_private'|'luma_account';
export type OAuthAuthorization = {owner:string;verifier:string;session_hash:string|null;installation_hash:string|null;github_login:string|null;stay_on_calendar:boolean};

export async function saveOAuthState(db:Pool,p:Principal,provider:OAuthProvider,state:string,verifier:string,login?:string,stayOnCalendar=false) {
  await transaction(db,async c=>{
    await lockPrincipal(c,p);
    await c.query(`DELETE FROM oauth_states WHERE expires_at<=now() OR
      (COALESCE(session_hash,installation_hash)=$1 AND provider=$2)`,[p.sessionHash,provider]);
    await c.query(`INSERT INTO oauth_states(hash,owner,session_hash,installation_hash,verifier,expires_at,provider,github_login,stay_on_calendar)
      VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes',$6,$7,$8)`,[digest(state),p.account,
      p.installation?null:p.sessionHash,p.installation?p.sessionHash:null,verifier,provider,login??null,stayOnCalendar]);
  });
}

export async function consumeOAuthState(db:Pool,provider:OAuthProvider,state:string) {
  const {rows:[record]}=await db.query<OAuthAuthorization>(`DELETE FROM oauth_states o
    WHERE o.hash=$1 AND o.provider=$2 AND o.expires_at>now() AND (
      EXISTS(SELECT 1 FROM telegram_sessions s WHERE s.token_hash=o.session_hash AND s.account_id=o.owner AND s.expires_at>now()) OR
      EXISTS(SELECT 1 FROM installations i JOIN account_installations ai ON ai.installation_id=i.id
        WHERE i.token_hash=o.installation_hash AND ai.account_id=o.owner))
    RETURNING owner,verifier,session_hash,installation_hash,github_login,stay_on_calendar`,[digest(state),provider]);
  if(!record)throw problem(400,'Authorization expired. Try connecting again.');
  return record;
}

// The user can unlink, pair or delete the account during the provider's network round trip.
export async function lockOAuthOwner(c:PoolClient,record:OAuthAuthorization) {
  if(record.installation_hash) {
    const {rowCount}=await c.query(`SELECT 1 FROM installations i JOIN account_installations ai ON ai.installation_id=i.id
      WHERE i.token_hash=$1 AND ai.account_id=$2 FOR UPDATE OF i,ai`,[record.installation_hash,record.owner]);
    if(!rowCount)throw problem(400,'Installation changed. Try connecting again.');
  }
  await c.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[record.owner]);
  if(record.session_hash && !(await c.query(`SELECT 1 FROM telegram_sessions
    WHERE token_hash=$1 AND account_id=$2 AND expires_at>now() FOR SHARE`,[record.session_hash,record.owner])).rowCount)
    throw problem(400,'Session expired. Try connecting again.');
}

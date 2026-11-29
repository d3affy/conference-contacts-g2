import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { BeforehiConfig } from './config.ts';
import { lockPrincipal, type Principal } from './accounts.ts';
import { newToken } from './auth-telegram.ts';
import { saveOAuthState, consumeOAuthState, lockOAuthOwner } from './oauth-state.ts';
import { transaction } from './db.ts';
import { problem } from './input.ts';
import { seal, unseal } from './secret-box.ts';

const resource = 'https://mcp.luma.com';
const issuer = 'https://api.luma.com';

function endpoints(config: BeforehiConfig) {
  if (!config.origin || !config.encryptionKey) throw problem(503, 'Luma connection is unavailable.');
  const origin = new URL(config.origin);
  if (origin.protocol !== 'https:' || origin.username || origin.password) {
    throw problem(503, 'Connecting Luma requires a public HTTPS address.');
  }
  return {
    client_id: new URL('/api/v1/connections/luma/client.json', origin).href,
    redirect_uri: new URL('/api/v1/connections/luma/callback', origin).href,
  };
}

export function lumaClientMetadata(config: BeforehiConfig) {
  const { client_id, redirect_uri } = endpoints(config);
  return { client_id, client_name: 'BeforeHi', redirect_uris: [redirect_uri],
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
}

export async function startLuma(db: Pool, p: Principal, config: BeforehiConfig, fromSettings=false) {
  const client = endpoints(config);
  const state = newToken(), verifier = newToken();
  await saveOAuthState(db, p, 'luma_account', state, verifier,undefined,!fromSettings);
  const url = new URL('https://luma.com/oauth/consent');
  url.search = new URLSearchParams({ ...client, credential_type: 'personal', response_type: 'code', state, resource,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }).toString();
  return { authorization_url: url.href };
}

type Credential = { access: string; refresh: string; expires: number };

async function exchange(config: BeforehiConfig, params: Record<string,string>, previousRefresh?: string): Promise<Credential | null> {
  const response = await (config.fetcher ?? fetch)(issuer+'/oauth/token', { method:'POST', redirect:'error',
    signal:AbortSignal.timeout(9500), headers:{Accept:'application/json'},
    body:new URLSearchParams({...params, client_id:endpoints(config).client_id, resource}) });
  const data = await response.json() as { access_token?:string; refresh_token?:string; expires_in?:number; token_type?:string; error?:string };
  if (!response.ok && data.error === 'invalid_grant') return null;
  const refresh = data.refresh_token ?? previousRefresh;
  if (!response.ok || !data.access_token || !refresh || (data.token_type && data.token_type.toLowerCase() !== 'bearer')) {
    throw problem(502, 'Luma could not authorize calendar access. Try again.');
  }
  const lifetime = Number(data.expires_in ?? 3600);
  return {access:data.access_token, refresh, expires:Date.now()+1000*(Number.isFinite(lifetime)?Math.max(0,lifetime):0)};
}

async function queueSync(c: PoolClient, owner: string, id: string) {
  await c.query(`INSERT INTO work_jobs (id,owner,connection_id,kind,input_key,input)
    VALUES ($1,$2,$3::uuid,'calendar',$3::uuid::text,'{}')
    ON CONFLICT(owner,kind,input_key) DO UPDATE SET state='queued',run_after=now(),stage='Queued',attempts=0,
    result=NULL,lease=NULL,lease_until=NULL WHERE work_jobs.state<>'running'`,[randomUUID(),owner,id]);
}

export async function finishLuma(db: Pool, config: BeforehiConfig, query: {state?:string;code?:string;error?:string;iss?:string}) {
  if (!query.state || !/^[A-Za-z0-9_-]{43}$/.test(query.state) || (query.iss && query.iss!==issuer)) throw problem(400,'Invalid Luma authorization.');
  const state = await consumeOAuthState(db,'luma_account',query.state);
  const back={telegram:Boolean(state.session_hash),startParam:state.stay_on_calendar?'onboarding':'settings_sources'};
  if (query.error) return {connected:false,...back};
  if (typeof query.code!=='string' || !query.code || query.code.length>2048) throw problem(400,'Luma authorization is incomplete.');
  const creds = await exchange(config,{grant_type:'authorization_code',code:query.code,code_verifier:state.verifier,redirect_uri:endpoints(config).redirect_uri});
  if (!creds) throw problem(400,'Luma authorization expired. Try connecting again.');
  await transaction(db,async c=>{
    await lockOAuthOwner(c,state);
    if ((await c.query("SELECT 1 FROM connections WHERE owner=$1 AND provider='luma_account' AND active",[state.owner])).rowCount) {
      throw problem(409,'A Luma account is already connected.');
    }
    const id = randomUUID();
    await c.query("INSERT INTO connections(id,owner,provider,credential) VALUES($1,$2,'luma_account',$3)",
      [id,state.owner,seal(JSON.stringify(creds),state.owner+':'+id,config.encryptionKey)]);
    await queueSync(c,state.owner,id);
  });
  return {connected:true,...back};
}

export async function requestLumaSync(db: Pool,p: Principal,id:string) {
  return transaction(db,async c=>{
    await lockPrincipal(c,p);
    const active=await c.query("SELECT 1 FROM connections WHERE id=$1 AND owner=$2 AND provider='luma_account' AND active FOR UPDATE",[id,p.account]);
    if (!active.rowCount) throw problem(404,'Luma connection not found.');
    await queueSync(c,p.account,id);
    return {sync_status:'syncing'};
  });
}

type Grant = {id:string;owner:string;revision:string};
export async function lumaAccessToken(db:Pool,config:BeforehiConfig,grant:Grant,rejectedAccess?:string) {
  return transaction(db,async c=>{
    // Serialize rotation before exchanging a single-use refresh token. Recheck the
    // grant after acquiring the lock, including after a disconnect or account transfer.
    const {rows:[row]}=await c.query<{credential:string}>(`SELECT credential FROM connections
      WHERE id=$1 AND owner=$2 AND revision=$3 AND provider='luma_account' AND active FOR UPDATE`,[grant.id,grant.owner,grant.revision]);
    if (!row) return null;
    const aad=grant.owner+':'+grant.id;
    const creds=JSON.parse(unseal(row.credential,aad,config.encryptionKey,config.previousEncryptionKey)) as Credential;
    if (creds.expires>Date.now()+30_000 && creds.access!==rejectedAccess) return creds.access;
    const fresh=await exchange(config,{grant_type:'refresh_token',refresh_token:creds.refresh},creds.refresh);
    if (!fresh) return null;
    await c.query('UPDATE connections SET credential=$2 WHERE id=$1',[grant.id,seal(JSON.stringify(fresh),aad,config.encryptionKey)]);
    return fresh.access;
  });
}

export async function revokeLumaCredential(config:BeforehiConfig, grant:{owner:string;id:string;credential:string}) {
  const creds=JSON.parse(unseal(grant.credential,grant.owner+':'+grant.id,config.encryptionKey,config.previousEncryptionKey)) as Credential;
  await (config.fetcher ?? fetch)(issuer+'/oauth/revoke',{method:'POST',redirect:'error',signal:AbortSignal.timeout(9500),
    body:new URLSearchParams({token:creds.refresh,token_type_hint:'refresh_token',client_id:endpoints(config).client_id})});
}

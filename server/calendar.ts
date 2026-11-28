import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { newToken } from './auth-telegram.ts';
import { lockPrincipal, telegramOnly } from './accounts.ts';
import type { Principal } from './accounts.ts';
import { digest, transaction } from './db.ts';
import { problem } from './input.ts';
import type { BeforehiConfig } from './config.ts';
import { lumaUrl } from './luma.ts';
import { grantActive, redactedAnswer } from './personal.ts';
import { seal, unseal } from './secret-box.ts';

export const calendarScope = 'https://www.googleapis.com/auth/calendar.events.readonly';
const day = 86_400_000;
const exchangeUrl = 'https://oauth2.googleapis.com/token';
type CalendarEvent = {
  id?: string; status?: string; summary?: string;
  start?: {date?: string; dateTime?: string}; end?: {date?: string; dateTime?: string};
  attendees?: {displayName?: string; self?: boolean; resource?: boolean; responseStatus?: string}[];
  source?: {url?: string};
};
type GooglePage = {items?: CalendarEvent[]; nextPageToken?: string; nextSyncToken?: string};
type GoogleTokens = {scope?: string; access_token?: string; refresh_token?: string; error?: string};
type GoogleCursor = {sync?: string; page?: string; mode?: 'delta' | 'window'; base?: string};
export type GoogleConnection = {id: string; owner: string; credential: string; cursor: string | null; revision: string};
export type Meeting = {
  externalId: string; title: string; start: string; end: string;
  subject?: string; organization?: string; eventUrl?: string;
};

function settings(config: BeforehiConfig) {
  try {
    if (!config.googleClientId || !config.googleClientSecret || !config.googleRedirectUri || !config.encryptionKey) throw Error();
    const callback = new URL(config.googleRedirectUri);
    const loopback = ['127.0.0.1','localhost','[::1]'].includes(callback.hostname);
    if (callback.pathname !== '/api/v1/calendar/callback' || callback.search || callback.hash || callback.username || callback.password ||
        (callback.protocol !== 'https:' && !(callback.protocol === 'http:' && loopback)) ||
        (config.origin && !loopback && callback.origin !== new URL(config.origin).origin)) throw Error();
    return { client_id: config.googleClientId, client_secret: config.googleClientSecret, redirect_uri: callback.href };
  } catch { throw problem(503, 'Calendar connection is unavailable. You can continue without it.'); }
}

function providerFetch(config: BeforehiConfig, url: string | URL, options: RequestInit = {}) {
  return (config.fetcher ?? fetch)(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(9500) });
}

export async function startCalendar(db: Pool, p: Principal, config: BeforehiConfig) {
  telegramOnly(p);
  const { client_id, redirect_uri } = settings(config);
  const state = newToken();
  const verifier = newToken();
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  await transaction(db, async c => {
    await lockPrincipal(c,p);
    await c.query("DELETE FROM oauth_states WHERE expires_at<=now() OR (session_hash=$1 AND provider='calendar')", [p.sessionHash]);
    await c.query("INSERT INTO oauth_states(hash,owner,session_hash,verifier,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes')",
      [digest(state), p.account, p.sessionHash, verifier]);
  });
  const authorize = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authorize.search = new URLSearchParams({ client_id, redirect_uri, response_type: 'code', scope: calendarScope, state,
    access_type: 'offline', prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256' }).toString();
  return { authorization_url: authorize.href };
}

export async function finishCalendar(db: Pool, config: BeforehiConfig, query: { state?: string; code?: string; error?: string }) {
  const conf = settings(config);
  if (typeof query.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(query.state)) throw problem(400, 'Calendar authorization expired. Try connecting again.');
  const state = (await db.query<{owner: string; verifier: string; session_hash: string}>(`DELETE FROM oauth_states o
    USING telegram_sessions s WHERE o.hash=$1 AND o.provider='calendar' AND o.expires_at>now()
      AND s.token_hash=o.session_hash AND s.expires_at>now()
    RETURNING o.owner,o.verifier,o.session_hash`, [digest(query.state)])).rows[0];
  if (!state) throw problem(400, 'Calendar authorization expired. Try connecting again.');
  if (query.error) return false;
  if (typeof query.code !== 'string' || query.code.length > 2048 || !query.code) throw problem(400, 'Calendar authorization is incomplete.');
  const tokenResponse = await providerFetch(config, exchangeUrl, { method: 'POST', body: new URLSearchParams({
    ...conf, code: query.code, code_verifier: state.verifier, grant_type: 'authorization_code',
  }) });
  if (!tokenResponse.ok) throw problem(400, 'Google rejected the calendar authorization. Check the registered callback and try again.');
  const data = await tokenResponse.json() as GoogleTokens;
  if (!data.refresh_token || (data.scope && !data.scope.split(' ').includes(calendarScope))) throw problem(400, 'Calendar read access was not granted.');
  const refreshToken = data.refresh_token;
  await transaction(db, async c => {
    await c.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [state.owner]);
    if (!(await c.query('SELECT 1 FROM telegram_sessions WHERE token_hash=$1 AND expires_at>now()', [state.session_hash])).rowCount) {
      throw problem(400, 'Telegram session expired. Try connecting again.');
    }
    const previous = (await c.query<{id: string}>("SELECT id FROM connections WHERE owner=$1 AND provider='google_calendar' AND active FOR UPDATE", [state.owner])).rows[0];
    const id = previous?.id ?? randomUUID();
    const credential = seal(refreshToken, state.owner + ':' + id, config.encryptionKey);
    if (previous) {
      await c.query(`UPDATE connections SET credential=$2,cursor=NULL,coverage='pending',revision=revision+1,synced_at=NULL WHERE id=$1`, [id, credential]);
      await c.query('DELETE FROM meetings WHERE connection_id=$1', [id]);
      await c.query('UPDATE briefs SET title=$2,subject=\'\',answer=$3 WHERE connection_id=$1', [id, 'Source changed', redactedAnswer('reconnect')]);
    } else {
      await c.query("INSERT INTO connections(id,owner,provider,credential) VALUES($1,$2,'google_calendar',$3)", [id, state.owner, credential]);
    }
    await c.query("UPDATE accounts SET onboarding_step='profile' WHERE id=$1 AND onboarding_step='calendar'",[state.owner]);
    await c.query(`INSERT INTO work_jobs(id,owner,connection_id,kind,input_key,input)
      VALUES($1,$2,$3::uuid,'calendar',$3::uuid::text,'{}') ON CONFLICT(owner,kind,input_key) DO UPDATE SET
      state='queued',stage='Queued',run_after=now(),attempts=0,lease=NULL,lease_until=NULL,result=NULL`, [randomUUID(), state.owner, id]);
  });
  return true;
}

export async function listConnections(db: Pool, owner: string) {
  const { rows } = await db.query(`SELECT c.id,c.provider,c.coverage,c.synced_at,luma.url AS luma_url FROM connections c
    LEFT JOIN LATERAL (SELECT j.input->>'eventUrl' AS url FROM work_jobs j
      WHERE c.provider='luma' AND j.owner=c.owner AND j.connection_id=c.id AND j.kind='event' AND j.input ? 'eventUrl'
      ORDER BY j.created_at DESC LIMIT 1) luma ON true
    WHERE c.owner=$1 AND ${grantActive} ORDER BY c.created_at DESC,c.id LIMIT 100`, [owner]);
  return { items: rows };
}

export async function listMeetings(db: Pool, owner: string) {
  const { rows } = await db.query(`SELECT m.id,m.title,m.starts_at,m.ends_at,m.subject,m.organization,m.event_url,c.coverage,c.provider
    FROM meetings m JOIN connections c ON c.id=m.connection_id AND c.owner=m.owner
    WHERE m.owner=$1 AND ${grantActive} AND m.starts_at>=now()-interval '2 hours' AND m.starts_at<now()+interval '30 days'
    ORDER BY m.starts_at,m.id LIMIT 30`, [owner]);
  return { items: rows };
}

export async function clearGrant(c: PoolClient, owner: string, id: string) {
  await c.query("UPDATE connections SET active=false,credential=NULL,cursor=NULL,coverage='revoked',revision=revision+1 WHERE owner=$1 AND id=$2", [owner, id]);
  await c.query('DELETE FROM meetings WHERE connection_id=$1 AND owner=$2', [id, owner]);
  await c.query('DELETE FROM source_observations WHERE connection_id=$1 AND owner=$2', [id, owner]);
  await c.query('DELETE FROM private_roster WHERE connection_id=$1 AND owner=$2', [id, owner]);
  await c.query(`UPDATE work_jobs SET state='cancelled',stage='Source disconnected',lease=NULL,lease_until=NULL,result=NULL,input='{}'
    WHERE connection_id=$1 AND owner=$2`, [id, owner]);
  await c.query(`UPDATE briefs SET subject='',title='Source no longer available',answer=jsonb_set($3,'{answer_id}',to_jsonb(id::text))
    WHERE connection_id=$1 AND owner=$2`, [id, owner, redactedAnswer('revoked')]);
  await c.query(`UPDATE threads SET subject='' WHERE owner=$2 AND brief_id IN (SELECT id FROM briefs WHERE connection_id=$1 AND owner=$2)`, [id, owner]);
}

export async function disconnect(db: Pool, p: Principal, id: string, config: BeforehiConfig) {
  telegramOnly(p);
  const credential = await transaction(db, async c => {
    await lockPrincipal(c, p);
    const r = await c.query<{credential: string | null; provider: string}>(`SELECT credential,provider FROM connections c
      WHERE c.id=$1 AND c.owner=$2 AND c.active FOR UPDATE`, [id, p.account]);
    if (!r.rowCount) throw problem(404, 'Connection not found.');
    await clearGrant(c, p.account, id);
    return r.rows[0].provider === 'google_calendar' ? r.rows[0].credential : null;
  });
  if (credential) {
    try {
      const token = unseal(credential, p.account + ':' + id, config.encryptionKey, config.previousEncryptionKey);
      await providerFetch(config, 'https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token }) });
    } catch { /* The local permission and encrypted credential are already revoked. */ }
  }
}

function meetingDate(value: {date?: string; dateTime?: string} | undefined) {
  return typeof value?.dateTime === 'string' ? Date.parse(value.dateTime)
    : typeof value?.date === 'string' ? Date.parse(value.date + 'T00:00:00Z') : NaN;
}

export function calendarMeeting(event: CalendarEvent, now: number): Meeting | undefined {
  const start = meetingDate(event.start);
  const end = meetingDate(event.end);
  if (typeof event.id !== 'string' || event.id.length > 1024 || event.status === 'cancelled' || !Number.isFinite(start) ||
      start < now - 30 * day || start >= now + 30 * day) return;
  const title = typeof event.summary === 'string' && event.summary.trim() ? event.summary.trim().slice(0, 250) : 'Calendar meeting';
  const label = /\b(?:meeting|intro|chat|call|coffee|sync)\s+with\s+([^|@]+?)(?:\s+(?:from|at)\s+([^|@]+))?$/iu.exec(title);
  const attendee = event.attendees?.find(row => !row.self && !row.resource && row.responseStatus !== 'declined' &&
    typeof row.displayName === 'string' && !row.displayName.includes('@'));
  const subject = (attendee?.displayName ?? label?.[1])?.trim().slice(0, 120);
  const organization = label?.[2]?.trim().slice(0, 120);
  return { externalId: event.id, title, start: new Date(start).toISOString(), end: new Date(end >= start ? end : start).toISOString(),
    subject, organization, eventUrl: lumaUrl(event.source?.url ?? title.match(/https:\/\/\S+/)?.[0] ?? '') };
}

export type CalendarStep = {
  status: 'revoked' | 'reset' | 'page' | 'done';
  cursor?: GoogleCursor;
  upserts?: Meeting[];
  removals?: string[];
};

export async function fetchCalendarPage(connection: GoogleConnection, config: BeforehiConfig, now = Date.now()): Promise<CalendarStep> {
  const { client_id, client_secret } = settings(config);
  const refresh = unseal(connection.credential, connection.owner + ':' + connection.id, config.encryptionKey, config.previousEncryptionKey);
  const exchanged = await providerFetch(config, exchangeUrl, { method: 'POST', body: new URLSearchParams({
    client_id, client_secret, refresh_token: refresh, grant_type: 'refresh_token',
  }) });
  const tokens = await exchanged.json() as GoogleTokens;
  if (tokens.error === 'invalid_grant') return { status: 'revoked' };
  if (!exchanged.ok || !tokens.access_token) throw Error('Calendar provider unavailable.');
  const cursor: GoogleCursor = connection.cursor ? JSON.parse(connection.cursor) : {};
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
  url.search = new URLSearchParams({ singleEvents: 'true', showDeleted: 'true', maxResults: '250',
    fields: 'nextPageToken,nextSyncToken,items(id,status,summary,start,end,attendees(displayName,self,resource,responseStatus),source(url))',
  }).toString();
  if (cursor.page) url.searchParams.set('pageToken', cursor.page);
  if (cursor.mode === 'window') {
    const base = Date.parse(cursor.base ?? new Date(now).toISOString());
    url.searchParams.set('timeMin', new Date(base - 30 * day).toISOString());
    url.searchParams.set('timeMax', new Date(base + 30 * day).toISOString());
  } else if (cursor.sync) url.searchParams.set('syncToken', cursor.sync);
  const response = await providerFetch(config, url, { headers: { Authorization: 'Bearer ' + tokens.access_token } });
  if (response.status === 410) return { status: 'reset', cursor: {} };
  if (response.status === 401) return { status: 'revoked' };
  if (!response.ok) throw Error('Calendar provider unavailable.');
  const page = await response.json() as GooglePage;
  if (!Array.isArray(page.items) || page.items.length > 250 || (page.nextPageToken && page.nextPageToken === cursor.page)) throw Error('Invalid calendar page.');
  const upserts: Meeting[] = [];
  const removals: string[] = [];
  for (const item of page.items) {
    if (!item?.id || typeof item.id !== 'string' || item.id.length > 1024) continue;
    const row = calendarMeeting(item, now);
    if (row) upserts.push(row);
    else removals.push(item.id);
  }
  if (page.nextPageToken) return { status: 'page', cursor: { ...cursor, page: page.nextPageToken }, upserts, removals };
  if (cursor.mode === 'window') return { status: 'done', cursor: { sync: cursor.sync }, upserts, removals };
  if (!page.nextSyncToken) throw Error('Calendar sync token missing.');
  return { status: 'page', cursor: { mode: 'window', sync: page.nextSyncToken, base: new Date(now).toISOString() }, upserts, removals };
}

export async function writeMeetings(c: PoolClient, owner: string, connection: string, meetings: Meeting[], removed: string[] = []) {
  if (removed.length) await c.query('DELETE FROM meetings WHERE owner=$1 AND connection_id=$2 AND external_id=ANY($3)', [owner, connection, removed]);
  if (!meetings.length) return;
  await c.query(`INSERT INTO meetings(id,owner,connection_id,external_id,title,starts_at,ends_at,subject,organization,event_url)
    SELECT id,$1,$2,"externalId",title,start::timestamptz,"end"::timestamptz,subject,organization,"eventUrl"
    FROM jsonb_to_recordset($3) AS x(id uuid,"externalId" text,title text,start text,"end" text,subject text,organization text,"eventUrl" text)
    ON CONFLICT(connection_id,external_id) DO UPDATE SET title=EXCLUDED.title,starts_at=EXCLUDED.starts_at,ends_at=EXCLUDED.ends_at,
    subject=EXCLUDED.subject,organization=EXCLUDED.organization,event_url=EXCLUDED.event_url`,
  [owner, connection, JSON.stringify([...new Map(meetings.map(m => [m.externalId, m])).values()].map(m => ({id: randomUUID(), ...m})))]);
}

import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { lockPrincipal, receipt } from './accounts.ts';
import type { Principal } from './accounts.ts';
import { transaction } from './db.ts';
import { idField, problem } from './input.ts';
import type { ChatReply,Followup,FollowupIntent } from './chat-followups.ts';
import { eventPageUrl } from './event-links.ts';
import type { EventInfo } from './types.ts';
import type { ChatFocus } from './chat-context.ts';
import { firstChatTitle } from './chat-title.ts';

type Queryable = Pool | PoolClient;
export type Evidence = { id: string; claim_id: string; url: string; label: string; observed_at: string; excerpt?: string };
export type ProgrammeItem = { title:string; subtitle?:string; detail?:string; url?:string; brief_id?:string;
  organization?:string; excerpt?:string; conversation?:string };
export type Answer = {
  answer_id: string; outcome: 'supported' | 'partial' | 'ambiguous' | 'unavailable';
  hud: string; detail: string; as_of?: string; missing: string[]; evidence: Evidence[];
  candidates?: { id: string; name: string; role: string; organization: string; attendance?: string; url?:string }[];
  people?: { brief_id:string; name:string; role:string; organization:string; url?:string }[];
  facts?: {text:string;evidence_id:string;kind:string;date?:string}[];
  conversation?:string;
  why?:string;
  reply?:ChatReply[];
  followups?:Followup[];
  covered?:FollowupIntent[];
  intent?:FollowupIntent;
  contact?: { url: string; label: string };
  recommendations?: { meetings:ProgrammeItem[]; talks:ProgrammeItem[] };
  event?:EventInfo;
  events?:Array<EventInfo & {brief_id:string;why?:string}>;
  event_links?:Array<{url:string;label:string}>;
  event_choices?:EventInfo[];
  upcoming_choices?:import('./chat-upcoming.ts').UpcomingChoices;
  focus?:ChatFocus;
  topic_context?: {kind:'person'|'talk'; source?:string; biography_language?:'en'|'ru'};
};
export type Brief = { id: string; subject: string; title: string; answer: Answer; created_at: Date; thread_id?:string };

export const grantActive = '(c.active AND (c.expires_at IS NULL OR c.expires_at>now()))';

export function redactedAnswer(id: string): Answer {
  return { answer_id: id, outcome: 'unavailable', hud: 'Source no longer available',
    detail: 'The source permission ended. Connect the source again to prepare a new brief.',
    missing: ['source_permission'], evidence: [] };
}

export async function briefView(db: Queryable, owner: string, id: string): Promise<Brief> {
  const data = await db.query<Brief & {visible: boolean}>(`SELECT b.id,b.subject,b.title,b.answer,b.created_at,
    (SELECT u.thread_id FROM turns u JOIN threads th ON th.id=u.thread_id AND th.owner=b.owner
      WHERE u.brief_id=b.id ORDER BY u.created_at DESC LIMIT 1) AS thread_id,
    (b.connection_id IS NULL OR (c.owner=b.owner AND ${grantActive})) AS visible
    FROM briefs b LEFT JOIN connections c ON c.id=b.connection_id WHERE b.owner=$1 AND b.id=$2`, [owner, id]);
  const row = data.rows[0];
  if (!row) throw problem(404, 'Brief not found.');
  if (!row.visible) return { id, subject: '', title: 'Source no longer available', created_at: row.created_at, answer: redactedAnswer(id) };
  const { visible: _, ...brief } = row;
  if (!brief.answer.evidence.length) return brief;
  const ids = brief.answer.evidence.map(e => e.id).filter(id => /^[\da-f-]{36}$/i.test(id));
  const verified = await db.query<{id: string}>(`SELECT e.id FROM claim_evidence e JOIN source_observations s ON s.id=e.observation_id
    LEFT JOIN connections c ON c.id=s.connection_id WHERE e.id=ANY($2::uuid[]) AND s.usable
    AND (s.owner IS NULL OR s.owner=$1) AND (s.connection_id IS NULL OR (c.owner=$1 AND ${grantActive}))`, [owner, ids]);
  if (verified.rows.length === brief.answer.evidence.length) return brief;
  return { ...brief, subject: '', title: 'Evidence changed', answer: {
    ...redactedAnswer(id), outcome: 'partial', hud: 'Evidence changed',
    detail: 'Some evidence can no longer be verified. Ask again to refresh this brief.', missing: ['evidence'],
  } };
}

export async function threadBrief(db:Queryable,owner:string,thread:string,preferred?:string) {
  const bound=preferred?await briefView(db,owner,preferred):undefined;
  if(bound&&(bound.answer.outcome!=='partial'||bound.answer.topic_context?.kind==='talk'))return bound;
  const {rows:[{id}={}]}=await db.query<{id:string}>(`
    SELECT candidate.id FROM (
      SELECT b.id,0 AS priority,b.created_at FROM threads h JOIN briefs b ON b.id=h.brief_id AND b.owner=h.owner
        WHERE h.id=$2 AND h.owner=$1 AND NOT EXISTS(SELECT 1 FROM turns t WHERE t.thread_id=h.id AND t.brief_id=b.id)
      UNION ALL
      SELECT b.id,1,t.created_at FROM threads h JOIN turns t ON t.thread_id=h.id JOIN briefs b ON b.id=t.brief_id AND b.owner=h.owner
        WHERE h.id=$2 AND h.owner=$1 AND b.answer->>'outcome'='supported'
          AND COALESCE(b.answer->>'intent','') NOT IN ('conversation','intro','fit')
          AND ($3='' OR lower(b.subject)=$3 OR lower(split_part(b.subject,' | ',1))=$3)
      UNION ALL
      SELECT b.id,2,b.created_at FROM threads h JOIN briefs b ON b.id=h.brief_id AND b.owner=h.owner WHERE h.id=$2 AND h.owner=$1
    ) candidate ORDER BY candidate.priority,candidate.created_at,candidate.id LIMIT 1`,[owner,thread,bound?.subject.toLowerCase() ?? '']);
  const selected=id?await briefView(db,owner,id):undefined;
  return selected?.answer.outcome==='supported'?selected:bound ?? selected;
}

type Cursor = { at: string; id: string; pinned?: boolean; revision?: string };
export function pageLimit(value: unknown) {
  if (value === undefined) return 15;
  const count = typeof value === 'string' && /^\d{1,2}$/.test(value) ? Number(value) : 0;
  if (count < 1 || count > 50) throw problem(400, 'Invalid page size.');
  return count;
}

function decodeCursor(value: unknown): Cursor | undefined {
  if (value === undefined) return;
  try {
    if (typeof value !== 'string' || value.length > 500 || !/^[\w-]+$/.test(value)) throw Error();
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Cursor;
    idField(cursor.id);
    if (typeof cursor.at !== 'string' || !/^\d{4}-\d{2}-\d{2}[ T][0-9:.+-]+(?:Z)?$/.test(cursor.at) || !Number.isFinite(Date.parse(cursor.at))) throw Error();
    return cursor;
  } catch { throw problem(400, 'Invalid page cursor.'); }
}
const encodeCursor = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString('base64url');

export async function saveBookmark(db: Pool, p: Principal, brief: string, key: string) {
  return transaction(db, async c => {
    await lockPrincipal(c, p);
    return receipt(c, p.account, 'save', key, { brief_id: brief }, async () => {
      const accessible = await c.query<{event_id:string|null}>(`SELECT COALESCE(b.answer->'event'->>'id',(
          SELECT e.id FROM work_jobs j JOIN events e ON e.id=COALESCE(j.result->>'event_id',j.input->'chat'->'context'->>'event_id')
          WHERE j.owner=b.owner AND j.result->>'brief_id'=b.id::text AND j.state IN ('done','partial')
            AND (j.kind='event' OR j.input ? 'topic_overview') AND e.info->>'url' ~ '^https://(luma[.]com|lu[.]ma)/'
          ORDER BY j.created_at DESC LIMIT 1
        )) AS event_id FROM briefs b LEFT JOIN connections c ON c.id=b.connection_id
        WHERE b.owner=$1 AND b.id=$2 AND (b.connection_id IS NULL OR (c.owner=$1 AND ${grantActive}))`, [p.account, brief]);
      if (!accessible.rowCount) throw problem(404, 'Brief not found.');
      const {event_id:event}=accessible.rows[0];
      const inserted = await c.query(`INSERT INTO bookmarks(id,owner,brief_id,event_id) VALUES($1,$2,$3,$4)
        ON CONFLICT DO NOTHING RETURNING id,saved_at`, [randomUUID(), p.account, brief,event]);
      if (inserted.rowCount) await c.query('UPDATE accounts SET bookmark_revision=bookmark_revision+1 WHERE id=$1', [p.account]);
      const row = inserted.rows[0] ?? (await c.query(`SELECT id,saved_at FROM bookmarks WHERE owner=$1 AND (brief_id=$2 OR event_id=$3)
        ORDER BY (brief_id=$2) DESC LIMIT 1`, [p.account, brief,event])).rows[0];
      return { bookmark_id: row.id as string, saved_at: (row.saved_at as Date).toISOString() };
    });
  });
}

export async function listBookmarks(db: Pool, owner: string, limit: number, value: unknown) {
  const cursor = decodeCursor(value);
  return transaction(db, async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const revision = (await c.query<{bookmark_revision: string}>('SELECT bookmark_revision FROM accounts WHERE id=$1', [owner])).rows[0].bookmark_revision;
    if (cursor && cursor.revision !== revision) throw problem(409, 'Saved briefs changed. Reload the first page.');
    if (cursor && typeof cursor.pinned !== 'boolean') throw problem(400, 'Invalid page cursor.');
    const r = await c.query(`SELECT b.id,b.brief_id,b.pinned,b.upcoming,b.version,b.saved_at,b.saved_at::text AS precise_at,e.info AS event
      FROM bookmarks b LEFT JOIN events e ON e.id=b.event_id
      WHERE b.owner=$1 AND ($2::timestamptz IS NULL OR (b.pinned,b.saved_at,b.id)<($3::boolean,$2::timestamptz,$4::uuid))
      ORDER BY b.pinned DESC,b.saved_at DESC,b.id DESC LIMIT $5`, [owner, cursor?.at, cursor?.pinned, cursor?.id, limit + 1]);
    const rows = r.rows.slice(0, limit);
    const items = [];
    for (const { precise_at, event, ...row } of rows) {
      const brief=await briefView(c,owner,row.brief_id);
      items.push({...row,brief,event:brief.answer.outcome==='unavailable'||brief.answer.missing.includes('evidence')?undefined:event ?? undefined});
    }
    const events=cursor?undefined:(await c.query(`SELECT id,brief_id,event_id,upcoming,pinned,version
      FROM bookmarks WHERE owner=$1 AND event_id IS NOT NULL`,[owner])).rows;
    const last = rows.at(-1);
    return { items,events,next_cursor: r.rows.length > limit ? encodeCursor({ id: last.id, at: last.precise_at, pinned: last.pinned, revision }) : null };
  });
}

export function bookmarkVersion(value: unknown) {
  if (typeof value !== 'string') throw problem(428, 'Bookmark version required.');
  const match = /^"(\d{1,9})"$/.exec(value);
  if (!match) throw problem(400, 'Invalid bookmark version.');
  return Number(match[1]);
}

export async function updateBookmark(db: Pool, p: Principal, id: string, change:{pinned?:boolean;upcoming?:boolean}, version: number) {
  return transaction(db, async c => {
    await lockPrincipal(c, p);
    const found = await c.query<{id:string;version:number;pinned:boolean;upcoming:boolean;event:EventInfo|null;visible:boolean}>(
      `SELECT b.id,b.version,b.pinned,b.upcoming,e.info AS event,(r.connection_id IS NULL OR (c.owner=$1 AND ${grantActive})) AS visible
      FROM bookmarks b JOIN briefs r ON r.id=b.brief_id AND r.owner=b.owner
      LEFT JOIN events e ON e.id=b.event_id LEFT JOIN connections c ON c.id=r.connection_id
      WHERE b.owner=$1 AND b.id=$2 FOR UPDATE OF b`, [p.account, id]);
    const bookmark = found.rows[0];
    if (!bookmark) throw problem(404, 'Saved brief not found.');
    if (bookmark.version !== version) throw problem(412, 'Saved brief changed. Refresh and try again.');
    const pinned=change.pinned ?? bookmark.pinned;
    const upcoming=change.upcoming ?? bookmark.upcoming;
    if (bookmark.pinned===pinned && bookmark.upcoming===upcoming)return {id,pinned,upcoming,version};
    if (upcoming&&!bookmark.upcoming&&(!bookmark.visible||!eventPageUrl(bookmark.event?.url ?? '')||
      !(Date.parse(bookmark.event?.start ?? '')>=Date.now())))throw problem(409,'Only a verified future event can be added to Upcoming.');
    const updated = await c.query(`UPDATE bookmarks SET pinned=$3,upcoming=$4,version=version+1
      WHERE owner=$1 AND id=$2 RETURNING id,pinned,upcoming,version`, [p.account,id,pinned,upcoming]);
    await c.query('UPDATE accounts SET bookmark_revision=bookmark_revision+1 WHERE id=$1', [p.account]);
    return updated.rows[0];
  });
}

export async function deleteBookmark(db: Pool, p: Principal, id: string) {
  await transaction(db, async c => {
    await lockPrincipal(c, p);
    const r = await c.query('DELETE FROM bookmarks WHERE owner=$1 AND id=$2', [p.account, id]);
    if (!r.rowCount) throw problem(404, 'Saved brief not found.');
    await c.query('UPDATE accounts SET bookmark_revision=bookmark_revision+1 WHERE id=$1', [p.account]);
  });
}

export async function listHistory(db: Pool, owner: string, limit: number, value: unknown, thread?: string) {
  const cursor = decodeCursor(value);
  const rows = await db.query(`SELECT t.id,t.thread_id,t.brief_id,t.question,t.channel,t.created_at,t.created_at::text AS precise_at
    FROM turns t JOIN threads h ON h.id=t.thread_id WHERE h.owner=$1 AND ($2::uuid IS NULL OR h.id=$2)
    AND ($3::timestamptz IS NULL OR (t.created_at,t.id)<($3::timestamptz,$4::uuid))
    ORDER BY t.created_at DESC,t.id DESC LIMIT $5`, [owner, thread ?? null, cursor?.at, cursor?.id, limit + 1]);
  const items = await Promise.all(rows.rows.slice(0, limit).map(async ({ precise_at, ...row }) => ({ ...row, brief: await briefView(db, owner, row.brief_id) })));
  const last = rows.rows[limit - 1];
  return { items, next_cursor: rows.rows.length > limit ? encodeCursor({ id: last.id, at: last.precise_at }) : null };
}

export async function listChatHistory(db:Pool,owner:string,limit:number,value:unknown) {
  const cursor=decodeCursor(value);
  const {rows}=await db.query<{id:string;thread_id:string;brief_id:string;question:string;channel:string;created_at:Date;
    precise_at:string;thread_title:string|null;first_question:string;topic_kind:string|null;anchor:string|null}>(`
    SELECT latest.*,latest.created_at::text AS precise_at,h.title AS thread_title,x.topic_kind,
      COALESCE(x.context->>'brief_id',h.brief_id::text) AS anchor,
      (SELECT question FROM turns WHERE thread_id=h.id ORDER BY created_at,id LIMIT 1) AS first_question
    FROM threads h
    JOIN LATERAL (
      SELECT id,thread_id,brief_id,question,channel,created_at
      FROM turns WHERE thread_id=h.id ORDER BY created_at DESC,id DESC LIMIT 1
    ) latest ON true
    LEFT JOIN topic_threads x ON x.owner=h.owner AND x.thread_id=h.id
    WHERE h.owner=$1 AND ($2::timestamptz IS NULL OR (latest.created_at,latest.id)<($2::timestamptz,$3::uuid))
    ORDER BY latest.created_at DESC,latest.id DESC LIMIT $4`,[owner,cursor?.at,cursor?.id,limit+1]);
  const items=await Promise.all(rows.slice(0,limit).map(async ({precise_at,thread_title,first_question,anchor,brief_id,...row})=>{
    const brief=await threadBrief(db,owner,row.thread_id,anchor ?? undefined) ?? await briefView(db,owner,brief_id);
    const title=thread_title || (row.topic_kind||brief.subject?brief.title:firstChatTitle(first_question));
    return {...row,latest_brief_id:brief_id,title,brief};
  }));
  const last=rows[limit-1];
  return {items,next_cursor:rows.length>limit?encodeCursor({id:last.id,at:last.precise_at}):null};
}

export async function removeHistory(db: Pool, p: Principal, thread?: string) {
  await transaction(db, async c => {
    await lockPrincipal(c, p);
    if(thread&&!(await c.query('SELECT 1 FROM threads WHERE owner=$1 AND id=$2',[p.account,thread])).rowCount)
      throw problem(404,'Conversation not found.');
    await c.query("DELETE FROM work_jobs WHERE owner=$1 AND kind='brief' AND input ? 'chat' AND ($2::text IS NULL OR input->>'thread_id'=$2)",[p.account,thread ?? null]);
    await c.query('DELETE FROM threads WHERE owner=$1 AND ($2::uuid IS NULL OR id=$2)',[p.account,thread ?? null]);
    await c.query("DELETE FROM request_receipts WHERE owner=$1 AND action='chat' AND ($2::text IS NULL OR result->>'thread_id'=$2)",[p.account,thread ?? null]);
  });
}

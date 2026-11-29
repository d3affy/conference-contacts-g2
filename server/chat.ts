import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Pool,PoolClient } from 'pg';
import { lockPrincipal,receipt } from './accounts.ts';
import type { Principal } from './accounts.ts';
import { digest, transaction } from './db.ts';
import { field,fields,idField,problem } from './input.ts';
import { splitLookup } from './identity.ts';
import { briefView,grantActive,threadBrief } from './personal.ts';
import { firstChatTitle } from './chat-title.ts';
import { validTimezone } from './chat-context.ts';
import { readChatAttachments,type ChatAttachment } from './chat-attachments.ts';
import type { TopicProposal } from './topic-chat.ts';
import { readTopicPersonal,type TopicEdit } from './topic-personal.ts';
import { listProjectExclusions, visibleSource } from './project-exclusions.ts';
import type { Source } from './profile-sources.ts';

export type RuntimePreference = 'default'|'responses'|'codex';
type Queryable = Pool|PoolClient;
type Preferences = { about:string; goal:string; runtime:RuntimePreference; source_about?:string };
export type ChatContext = { event_id?:string; brief_id?:string; meeting_id?:string; event_url?:string };
export type ChatInput = { message:string; context:ChatContext; runtime:RuntimePreference; name_chat?:boolean; timezone?:string; attachments?:ChatAttachment[] };

export function runtimeStatus() {
  const socket=process.env.BEFOREHI_CODEX_SOCKET;
  return {
    responses:Boolean(process.env.OPENAI_API_KEY),
    codex:Boolean(socket?.startsWith('/run/beforehi-agent/') && existsSync(socket)),
    default:process.env.BEFOREHI_RESEARCH_RUNTIME==='responses'?'responses':'codex',
  } as const;
}

export async function readPreferences(db:Queryable,owner:string) {
  const [{rows:[row]},exclusions]=await Promise.all([
    db.query<Preferences>(`SELECT COALESCE(p.about,'') AS about,COALESCE(p.goal,'') AS goal,COALESCE(p.runtime,'default') AS runtime,
      COALESCE((SELECT left(string_agg(summary,' ' ORDER BY created_at,id),320) FROM profile_sources
        WHERE owner=a.id AND provider IN ('github','website','linkedin') AND summary<>''),'') AS source_about
      FROM accounts a LEFT JOIN chat_preferences p ON p.owner=a.id WHERE a.id=$1`,[owner]),
    listProjectExclusions(db,owner),
  ]);
  let source_about=row?.source_about??'';
  if(exclusions.length) {
    const {rows}=await db.query<Pick<Source,'provider'|'url'|'summary'|'projects'>>(`SELECT provider,url,summary,projects
      FROM profile_sources WHERE owner=$1 AND provider IN ('github','website','linkedin') AND summary<>'' ORDER BY created_at,id`,[owner]);
    source_about=rows.map(source=>visibleSource(source,exclusions).summary).filter(Boolean).join(' ').slice(0,320);
  }
  return {...(row ?? {about:'',goal:'',runtime:'default' as const}),source_about,available:runtimeStatus()};
}

export async function savePreferences(db:Pool,p:Principal,value:unknown) {
  const body=fields(value);
  const valueOrEmpty=(v:unknown,label:string) => typeof v==='string' && !v.trim() ? '' : field(v,320,label);
  return transaction(db,async c=>{
    await lockPrincipal(c,p);
    const old=await readPreferences(c,p.account);
    const about=body.about===undefined?old.about:valueOrEmpty(body.about,'profile');
    const goal=body.goal===undefined?old.goal:valueOrEmpty(body.goal,'goal');
    const runtime=body.runtime ?? old.runtime;
    if (runtime!=='default'&&runtime!=='responses'&&runtime!=='codex') throw problem(400,'Invalid research mode.');
    if (!about&&!goal&&runtime==='default') await c.query('DELETE FROM chat_preferences WHERE owner=$1',[p.account]);
    else await c.query(`INSERT INTO chat_preferences(owner,about,goal,runtime) VALUES($1,$2,$3,$4)
      ON CONFLICT(owner) DO UPDATE SET about=excluded.about,goal=excluded.goal,runtime=excluded.runtime,
        goal_updated_at=CASE WHEN chat_preferences.goal IS DISTINCT FROM excluded.goal THEN now() ELSE chat_preferences.goal_updated_at END,
        about_updated_at=CASE WHEN chat_preferences.about IS DISTINCT FROM excluded.about THEN now() ELSE chat_preferences.about_updated_at END`,[p.account,about,goal,runtime]);
    const changed=['goal','about'].filter(key=>key==='goal'?goal!==old.goal:about!==old.about);
    if(body.about!==undefined)await c.query(`UPDATE source_descriptions SET status='manual',description='',private_ids='{}',
      revision=gen_random_uuid() WHERE owner=$1`,[p.account]);
    if(changed.length)await c.query('DELETE FROM memory_overrides WHERE owner=$1 AND fact_id=ANY($2::text[])',
      [p.account,changed.map(key=>digest('preferences:'+key))]);
    return {about,goal,runtime,source_about:old.source_about,available:old.available};
  });
}

export async function startChat(db:Pool,p:Principal,request:unknown) {
  const body=fields(request);
  const message=field(body.message,800,'message');
  const key=field(body.client_request_id,100,'request key');
  const timezone=validTimezone(body.timezone);
  const attachments=readChatAttachments(body.attachments);
  if(body.timezone!==undefined&&!timezone)throw problem(400,'Invalid time zone.');
  const thread=body.thread_id===undefined?undefined:idField(body.thread_id);
  const scope=fields(body.context ?? {});
  const requestedContext:ChatContext={
    brief_id:scope.brief_id===undefined?undefined:idField(scope.brief_id),
    meeting_id:scope.meeting_id===undefined?undefined:idField(scope.meeting_id),
    event_id:scope.event_id===undefined?undefined:field(scope.event_id,160,'event'),
  };
  if (Object.values(requestedContext).filter(Boolean).length>1) throw problem(400,'Select one context for this turn.');
  return transaction(db,async c=>{
    await lockPrincipal(c,p);
    return receipt(c,p.account,'chat',key,{thread,message,context:requestedContext,timezone,attachments},async()=>{
      const threadId=thread ?? randomUUID();
      const inFlight=(await c.query<{count:number}>(`SELECT count(*)::int AS count FROM work_jobs
        WHERE owner=$1 AND kind='brief' AND input ? 'chat' AND input->>'topic_overview' IS DISTINCT FROM 'true'
        AND state IN ('queued','running')`,[p.account])).rows[0].count;
      if(inFlight>=3) throw problem(429,'Finish an active conversation before starting another.');
      let name='',organization='',connection:string|null=null;
      let title:string|undefined;
      let context={...requestedContext};
      if (thread) {
        const row=(await c.query<{context:ChatContext|null;title:string|null}>(`
          SELECT x.context,t.title FROM threads t LEFT JOIN topic_threads x ON x.thread_id=t.id AND x.owner=t.owner
          WHERE t.id=$1 AND t.owner=$2`,[thread,p.account])).rows[0];
        if (!row) throw problem(404,'Conversation not found.');
        title=row.title ?? undefined;
        const active=await c.query(`SELECT 1 FROM work_jobs WHERE owner=$1 AND kind='brief' AND input ? 'chat'
          AND input->>'topic_overview' IS DISTINCT FROM 'true'
          AND input->>'thread_id'=$2 AND state IN ('queued','running') LIMIT 1`,[p.account,thread]);
        if (active.rowCount) throw problem(409,'This conversation already has a turn in progress.');
        if(row.context)context={...row.context};
      }
      if(attachments?.some(item=>item.kind!=='quote')&&(!thread||!await readTopicPersonal(c,p.account,thread))) {
        throw problem(400,'Open the Brief before attaching a section.');
      }
      const usesEvent=context.meeting_id||context.event_id||context.event_url;
      const brief=usesEvent?undefined:thread?await threadBrief(c,p.account,thread,context.brief_id):
        context.brief_id?await briefView(c,p.account,context.brief_id):undefined;
      let briefId:string|undefined;
      if (brief) {
        if (brief.answer.outcome==='unavailable' && context.brief_id) throw problem(404,'Brief not found.');
        if (brief.answer.outcome!=='unavailable') {
          briefId=brief.id;
          const source=(await c.query<{connection_id:string|null}>('SELECT connection_id FROM briefs WHERE id=$1 AND owner=$2',[briefId,p.account])).rows[0];
          connection=source.connection_id;
          ({name,company:organization}=splitLookup(brief.subject));
          context.brief_id=briefId;
        }
      }
      if (context.meeting_id) {
        const m=(await c.query<{subject:string|null;organization:string|null;connection_id:string}>(`SELECT m.subject,m.organization,m.connection_id
          FROM meetings m JOIN connections c ON c.id=m.connection_id AND c.owner=m.owner
          WHERE m.id=$1 AND m.owner=$2 AND ${grantActive}`,[context.meeting_id,p.account])).rows[0];
        if (!m) throw problem(404,'Meeting not found.');
        name=m.subject ?? '';
        organization=m.organization ?? '';
        connection=m.connection_id;
      }
      if (context.event_id && !(await c.query('SELECT 1 FROM events WHERE id=$1',[context.event_id])).rowCount) throw problem(404,'Event not found.');
      if (!thread) {
        title=connection?(/\p{Script=Cyrillic}/u.test(message)?'Подготовка к встрече':'Meeting prep'):firstChatTitle(message);
        await c.query('INSERT INTO threads(id,owner,subject,brief_id,title) VALUES($1,$2,$3,$4,$5)',[threadId,p.account,name,briefId ?? null,title]);
      }
      const id=randomUUID();
      const preference=(await readPreferences(c,p.account)).runtime as RuntimePreference;
      const chat:ChatInput={message,context,runtime:preference,timezone,attachments,name_chat:!thread&&!connection||undefined};
      await c.query("INSERT INTO work_jobs(id,owner,connection_id,kind,input_key,input) VALUES($1,$2,$3,'brief',$4,$5)",
        [id,p.account,connection,'chat:'+key,{chat,name,organization,question:message,thread_id:threadId,channel:p.channel,external:true}]);
      return {thread_id:threadId,job_id:id,thread_title:title};
    });
  });
}

export async function recentChat(db:Pool,owner:string) {
  const row=(await db.query<{thread_id:string}>(`SELECT t.id AS thread_id FROM threads t JOIN work_jobs j
    ON j.owner=t.owner AND j.input->>'thread_id'=t.id::text WHERE t.owner=$1 AND j.kind='brief' AND j.input ? 'chat'
    AND j.input->>'topic_overview' IS DISTINCT FROM 'true'
    ORDER BY j.created_at DESC,j.id DESC LIMIT 1`,[owner])).rows[0];
  return row ?? {thread_id:null};
}

export async function chatTurns(db:Pool,owner:string,thread:string,before?:string) {
  return transaction(db,async c=>{
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const chat=(await c.query<{title:string|null;topic:boolean}>(`SELECT t.title,EXISTS(
      SELECT 1 FROM topic_threads x WHERE x.owner=t.owner AND x.thread_id=t.id AND x.topic_kind<>'brief'
    ) AS topic FROM threads t WHERE t.owner=$1 AND t.id=$2`,[owner,thread])).rows[0];
    if(!chat)throw problem(404,'Conversation not found.');
    let title=chat.title ?? undefined;
    if(!title&&!chat.topic) {
      const first=(await c.query<{question:string|null}>(`SELECT CASE WHEN connection_id IS NULL THEN input->>'question' END AS question
        FROM work_jobs WHERE owner=$1 AND kind='brief' AND input ? 'chat' AND input->>'thread_id'=$2
          AND input->>'topic_overview' IS DISTINCT FROM 'true'
        ORDER BY created_at,id LIMIT 1`,[owner,thread])).rows[0];
      if(first?.question)title=firstChatTitle(first.question);
    }
    const marker=before?idField(before):null;
    const jobRows=(await c.query<{id:string;state:string;stage:string;question:string;created_at:Date;brief_id:string|null;
        runtime?:'codex'|'responses'|'local';reason?:string;fallback?:string;visible:boolean;
        attachments:ChatAttachment[]|null;topic_proposal:TopicProposal|null;topic_change:TopicEdit|null}>(`SELECT j.id,j.state,j.stage,j.created_at,
      j.input->>'question' AS question,j.result->>'brief_id' AS brief_id,j.result->>'runtime' AS runtime,
      j.input->'chat'->'attachments' AS attachments,j.result->'topic_proposal' AS topic_proposal,j.result->'topic_change' AS topic_change,
      j.result->>'reason' AS reason,j.result->>'fallback' AS fallback,(j.connection_id IS NULL OR (c.owner=j.owner AND ${grantActive})) AS visible
      FROM work_jobs j LEFT JOIN connections c ON c.id=j.connection_id
      WHERE j.owner=$1 AND j.kind='brief' AND j.input ? 'chat' AND j.input->>'thread_id'=$2
      AND j.input->>'topic_overview' IS DISTINCT FROM 'true'
      AND ($3::uuid IS NULL OR (j.created_at,j.id)<(SELECT p.created_at,p.id FROM work_jobs p WHERE p.id=$3 AND p.owner=$1 AND p.input->>'thread_id'=$2))
      ORDER BY j.created_at DESC,j.id DESC LIMIT 21`,[owner,thread,marker])).rows;
    const items=[];
    for(const {brief_id,visible,attachments,topic_proposal,topic_change,...row} of jobRows.slice(0,20).reverse()) {
      if (!visible) items.push({...row,question:'Source disconnected'});
      else items.push({...row,...(brief_id?{brief:await briefView(c,owner,brief_id)}:{}),
        ...(attachments?{attachments}:{}),...(topic_proposal?{topic_proposal}:{}),...(topic_change?{topic_change}:{})});
    }
    const personal=await readTopicPersonal(c,owner,thread);
    return {thread_id:thread,thread_title:title,items,next_cursor:jobRows.length>20?jobRows[19].id:null,
      ...(personal?{personal}:{})};
  });
}

import { randomUUID } from 'node:crypto';
import type { Pool,PoolClient } from 'pg';
import type { Principal } from './accounts.ts';
import { lockPrincipal } from './accounts.ts';
import { candidatesFor,putBrief } from './briefs.ts';
import type { ChatContext,ChatInput } from './chat.ts';
import { readPreferences } from './chat.ts';
import { transaction } from './db.ts';
import { sourceUrl } from './evidence.ts';
import { normalized,sameSubject,splitLookup } from './identity.ts';
import { field,fields,idField,problem } from './input.ts';
import { lumaUrl } from './luma.ts';
import { eventPageUrl,eventSource,eventSourceLabel } from './event-links.ts';
import type { Brief } from './personal.ts';
import { briefView,grantActive,threadBrief } from './personal.ts';
import type { EventInfo } from './types.ts';
import { readTopicPersonal } from './topic-personal.ts';
import { personAnswer, writeSource } from './programme-brief.ts';
import type { Candidate, Ranked } from './types.ts';

type EventRef={kind:'event';event_id?:string;url?:string};
type DirectoryPersonRef={kind:'directory_person';event_id:string;person_id:string};
type MeetingRef={kind:'meeting';meeting_id:string};
type BriefRef={kind:'brief';brief_id:string;thread_id?:string};
type ThreadRef={kind:'thread';brief_id:string;thread_id:string};
type RecommendationRef={kind:'recommendation';brief_id:string;group:'meetings'|'talks';index:number};
type Summary={kind:'event'|'meeting'|'person'|'brief'|'talk';title:string;starts_at?:string;city?:string;source?:string;url?:string;timezone?:string};
type Descriptor={key:string;topic:Summary;context:ChatContext;brief?:Brief;thread?:string;connection?:string;name?:string;organization?:string};
type Binding={thread_id:string;topic_kind:Summary['kind'];topic_key:string;context:ChatContext;overview_job_id:string|null};
type Overview={id:string;state:string;stage:string;result:{brief_id?:string}|null};

function topicRef(value:unknown):EventRef|MeetingRef|BriefRef|ThreadRef|RecommendationRef|DirectoryPersonRef {
  const ref=fields(value);
  if(ref.kind==='directory_person')return {kind:ref.kind,event_id:field(ref.event_id,180,'event'),person_id:field(ref.person_id,180,'person')};
  if(ref.kind==='event') {
    const event_id=ref.event_id===undefined?undefined:field(ref.event_id,180,'event id');
    const url=ref.url===undefined?undefined:eventPageUrl(field(ref.url,1500,'event URL'));
    if((!event_id&&!url)||(ref.url!==undefined&&!url))throw problem(400,'Choose an event or enter a public event link.');
    return {kind:'event',event_id,url};
  }
  if(ref.kind==='meeting')return {kind:'meeting',meeting_id:idField(ref.meeting_id)};
  if(ref.kind==='brief')return {kind:'brief',brief_id:idField(ref.brief_id),
    thread_id:ref.thread_id==null?undefined:idField(ref.thread_id)};
  if(ref.kind==='thread')return {kind:'thread',brief_id:idField(ref.brief_id),thread_id:idField(ref.thread_id)};
  if(ref.kind==='recommendation') {
    if((ref.group!=='meetings'&&ref.group!=='talks')||typeof ref.index!=='number'||!Number.isSafeInteger(ref.index)||ref.index<0)
      throw problem(400,'Choose a recommendation.');
    return {kind:'recommendation',brief_id:idField(ref.brief_id),group:ref.group,index:ref.index};
  }
  throw problem(400,'Unsupported topic kind.');
}

async function eventTopic(c:PoolClient,ref:EventRef):Promise<Descriptor> {
  const {event_id,url}=ref;
  const row=(await c.query<{id:string;info:EventInfo}>(`SELECT id,info FROM events
    WHERE CASE WHEN $1::text IS NOT NULL THEN id=$1 ELSE info->>'url'=$2 OR (info->'source_urls') ? $2 END
    ORDER BY collected_at DESC NULLS LAST,id LIMIT 1`,[event_id ?? null,url ?? null])).rows[0];
  if(!row&&(event_id||!lumaUrl(url ?? '')))throw problem(404,'Event not found.');
  const info=row?.info;
  const canonical=eventPageUrl(info?.url ?? '')||undefined;
  if(event_id&&url&&canonical!==url&&!info?.source_urls?.includes(url))throw problem(409,'The event and link do not match.');
  const page=canonical ?? url;
  const title=info?.name || (page?.split('/').at(-1)?.replaceAll('-',' ') || 'Public event');
  const key=row&&!lumaUrl(page ?? '')?row.id:page ?? row!.id;
  return {key,topic:{kind:'event',title,url:page,source:page?eventSourceLabel(info?.source ?? eventSource(page)):undefined,
    city:info?.city,timezone:info?.timezone,starts_at:info?.start||undefined},
    context:row?{event_id:row.id}:{event_url:page}};
}

async function meetingTopic(c:PoolClient,owner:string,id:string):Promise<Descriptor> {
  const row=(await c.query<{title:string;starts_at:Date;subject:string|null;organization:string|null;event_url:string|null;
      connection_id:string;provider:string}>(`SELECT m.title,m.starts_at,m.subject,m.organization,
      CASE WHEN m.public_event_url OR EXISTS(SELECT 1 FROM events e WHERE e.info->>'url'=m.event_url OR (e.info->'source_urls') ? m.event_url)
        THEN m.event_url END AS event_url,m.connection_id,c.provider
    FROM meetings m JOIN connections c ON c.id=m.connection_id AND c.owner=m.owner
    WHERE m.owner=$1 AND m.id=$2 AND ${grantActive}`,[owner,id])).rows[0];
  if(!row)throw problem(404,'Meeting not found.');
  const url=lumaUrl(row.event_url ?? '');
  if(url) {
    const descriptor=await eventTopic(c,{kind:'event',url});
    if(row.provider==='luma_account')descriptor.topic={...descriptor.topic,title:row.title,starts_at:row.starts_at.toISOString()};
    return descriptor;
  }
  return {key:id,topic:{kind:'meeting',title:row.title,starts_at:row.starts_at.toISOString(),
    source:row.provider==='luma_account'?'Luma':row.provider==='google_calendar'?'Google Calendar':row.provider==='ics'?'Calendar file':'Calendar'},
    context:{meeting_id:id},connection:row.connection_id,name:row.subject ?? undefined,organization:row.organization ?? undefined};
}

function scopeTopic(c:PoolClient,owner:string,context:ChatContext) {
  if(context.event_id||context.event_url)return eventTopic(c,{kind:'event',event_id:context.event_id,url:context.event_url});
  if(context.meeting_id)return meetingTopic(c,owner,context.meeting_id);
}

async function personKey(c:PoolClient,owner:string,name:string,company:string) {
  if(!name||!company)return;
  const candidates=(await candidatesFor(c,owner,name,'person')).filter(item=>item.entry&&
    sameSubject(item.label,item.qualifier,name,company));
  if(candidates.length===1)return 'directory:'+candidates[0].candidate_id;
}

async function briefTopic(c:PoolClient,owner:string,ref:BriefRef|ThreadRef):Promise<Descriptor> {
  const selected=await briefView(c,owner,ref.brief_id);
  const origin=ref.thread_id ?? selected.thread_id ?? undefined;
  if(origin&&!(await c.query(`SELECT 1 FROM threads t WHERE t.owner=$1 AND t.id=$2 AND (t.brief_id=$3
    OR EXISTS(SELECT 1 FROM turns u WHERE u.thread_id=t.id AND u.brief_id=$3)
    OR EXISTS(SELECT 1 FROM topic_threads x WHERE x.owner=t.owner AND x.thread_id=t.id AND x.context->>'brief_id'=$3::text))`,[owner,origin,selected.id])).rowCount)
    throw problem(404,'Conversation not found for this brief.');

  const exactThread=ref.kind==='thread';
  const existing=!selected.answer.event||exactThread?(await c.query<Binding>(`SELECT x.* FROM topic_threads x
    LEFT JOIN work_jobs j ON j.id=x.overview_job_id AND j.owner=x.owner
    WHERE x.owner=$1 AND (x.thread_id=$2 OR (NOT $4::boolean AND (j.result->>'brief_id'=$3 OR x.context->>'brief_id'=$3)))
    ORDER BY (x.thread_id=$2) DESC NULLS LAST,x.created_at LIMIT 1`,
  [owner,origin ?? null,selected.id,exactThread])).rows[0]:undefined;
  if(selected.answer.event&&!existing) {
    const source=await eventTopic(c,{kind:'event',event_id:selected.answer.event.id});
    const conflicting=origin&&(await c.query(`SELECT 1 FROM topic_threads
      WHERE owner=$1 AND thread_id=$2 AND (topic_kind<>'event' OR topic_key<>$3)`,[owner,origin,source.key])).rowCount;
    return {...source,brief:selected,thread:conflicting?undefined:origin};
  }

  const thread=existing?.thread_id ?? origin;
  const brief=(thread?await threadBrief(c,owner,thread,existing?.context.brief_id):undefined) ?? selected;
  if(existing) {
    const source=await scopeTopic(c,owner,existing.context);
    if(source)return {...source,brief,thread:existing.thread_id};
    return {key:existing.topic_key,topic:{kind:brief.answer.topic_context?.kind ?? existing.topic_kind,title:brief.title,source:brief.answer.topic_context?.source},
      context:{brief_id:brief.id},brief,thread:existing.thread_id};
  }

  const job=(await c.query<{kind:string;input:{chat?:ChatInput};result:{event_id?:string}|null}>(`SELECT kind,input,result
    FROM work_jobs WHERE owner=$1 AND result->>'brief_id'=$2 ORDER BY created_at DESC LIMIT 1`,[owner,brief.id])).rows[0];
  const scope=job?.kind==='event'&&job.result?.event_id?{event_id:job.result.event_id}:job?.input.chat?.context;
  if(brief.answer.outcome!=='unavailable'&&scope) {
    const source=await scopeTopic(c,owner,scope);
    if(source)return {...source,brief,thread:origin};
  }
  const {name,company}=splitLookup(brief.subject);
  let key=brief.id;
  const kind=brief.answer.topic_context?.kind ?? (name&&(brief.subject.includes('|')||brief.answer.facts?.some(fact=>fact.kind==='role')||
    (brief.answer.outcome==='supported'&&normalized(brief.title)===normalized(name)))?'person':'brief');
  if(kind==='person'&&company&&brief.answer.outcome==='supported') {
    key=await personKey(c,owner,name,company) ?? key;
    if(key===brief.id) {
      const profile=brief.answer.evidence.find(item=>{
        const excerpt=normalized(item.excerpt ?? '');
        return /^https:\/\/(?:www\.)?linkedin\.com\/in\/[a-z0-9_.%-]+\/?(?:[?#].*)?$/i.test(item.url)&&
          excerpt.includes(normalized(name))&&excerpt.includes(normalized(company));
      });
      if(profile)key='linkedin:'+new URL(profile.url).pathname.toLowerCase().replace(/\/$/,'');
    }
  }
  return {key,topic:{kind,title:brief.title,source:brief.answer.topic_context?.source},context:{brief_id:brief.id},brief,thread:origin};
}

async function directoryPersonTopic(c:PoolClient,p:Principal,ref:DirectoryPersonRef):Promise<Descriptor> {
  const {rows:[record]}=await c.query<{entry:Candidate;card:Ranked}>(`SELECT ep.entry,owned.card FROM event_people ep
    JOIN LATERAL (SELECT card FROM contacts WHERE owner=$1 AND event_id=ep.event_id AND person_id=ep.person_id
      UNION ALL SELECT item FROM searches s CROSS JOIN LATERAL jsonb_array_elements(s.results) item
      WHERE s.owner=$1 AND s.event_id=ep.event_id AND s.status='done' AND item->>'id'=ep.person_id LIMIT 1) owned ON true
    WHERE ep.event_id=$2 AND ep.person_id=$3`,[p.installation ?? null,ref.event_id,ref.person_id]);
  if(!record)throw problem(404,'Contact not found in this directory.');
  const key='directory:'+ref.person_id;
  const summary:Summary={kind:'person',title:record.entry.name};
  const existing=(await c.query<Binding>("SELECT * FROM topic_threads WHERE owner=$1 AND topic_kind='person' AND topic_key=$2",
    [p.account,key])).rows[0];
  if(existing?.context.brief_id)return {key,topic:summary,context:existing.context,thread:existing.thread_id,
    brief:await briefView(c,p.account,existing.context.brief_id)};
  const answer=personAnswer(record.entry,await writeSource(c,record.entry),record.card);
  answer.topic_context={kind:'person'};
  await putBrief(c,p.account,null,[summary.title,record.entry.company].filter(Boolean).join(' | '),summary.title,answer);
  return {key,topic:summary,context:{brief_id:answer.answer_id},brief:await briefView(c,p.account,answer.answer_id)};
}

async function recommendationTopic(c:PoolClient,owner:string,ref:RecommendationRef):Promise<Descriptor> {
  const parent=await briefView(c,owner,ref.brief_id);
  const item=parent.answer.recommendations?.[ref.group]?.[ref.index];
  if(!item)throw problem(404,'Recommendation not found.');
  if(ref.group==='meetings'&&item.brief_id)return briefTopic(c,owner,{kind:'brief',brief_id:item.brief_id});
  const kind=ref.group==='talks'?'talk':'person';
  const url=item.url&&sourceUrl(item.url);
  const organization=item.organization ?? '';
  const canonical=kind==='person'?await personKey(c,owner,item.title,organization):undefined;
  const key=canonical ?? 'recommended:'+JSON.stringify([url||parent.title,normalized(item.title),
    normalized(kind==='talk'?item.subtitle ?? '':organization)]);
  const existing=(await c.query<Binding>('SELECT * FROM topic_threads WHERE owner=$1 AND topic_kind=$2 AND topic_key=$3',
    [owner,kind,key])).rows[0];
  const source=[item.subtitle,kind==='talk'?parent.title:undefined].filter(Boolean).join(' · ') || undefined;
  const topic:Summary={kind,title:item.title,source};
  if(existing?.context.brief_id) {
    const brief=await briefView(c,owner,existing.context.brief_id);
    return {key,topic,brief,context:existing.context,thread:existing.thread_id};
  }

  const connection=(await c.query<{connection_id:string|null}>('SELECT connection_id FROM briefs WHERE owner=$1 AND id=$2',
    [owner,parent.id])).rows[0].connection_id;
  const subject=kind==='person'?[item.title,organization].filter(Boolean).join(' | '):'';
  const matching=parent.answer.evidence.filter(evidence=>evidence.url===url&&
    normalized(evidence.excerpt ?? '').includes(normalized(item.title)));
  const excerpt=item.excerpt || (kind==='talk'?[item.subtitle,item.title].filter(Boolean).join(' · '):'');
  const id=randomUUID();
  const detail=excerpt||matching[0]?.excerpt||source||item.title;
  await putBrief(c,owner,connection,subject,item.title,{answer_id:id,outcome:matching.length?'supported':'partial',
    hud:detail,detail,evidence:matching,missing:[],topic_context:{kind,source},
    ...(kind==='person'?{why:item.detail,conversation:item.conversation}:{})});
  return {key,topic,brief:await briefView(c,owner,id),context:{brief_id:id}};
}

async function queueOverview(c:PoolClient,p:Principal,thread:string,source:Descriptor):Promise<Overview|undefined> {
  const inFlight=(await c.query<{count:number}>(`SELECT count(*)::int AS count FROM work_jobs
    WHERE owner=$1 AND kind='brief' AND input->>'topic_overview'='true' AND state IN ('queued','running')`,[p.account])).rows[0].count;
  const biography=source.brief?.answer.topic_context?.biography_language;
  if(inFlight>=3) {
    if(biography)return;
    throw problem(429,'Wait for one of your event briefs to finish, then try again.');
  }
  const subject=source.brief?.subject||source.topic.title;
  const message=biography==='ru'?`Какие должности, проекты и опыт подтверждены публичными источниками у ${subject}? Дай краткую профессиональную биографию со ссылками.`:
    biography==='en'?`What roles, projects and prior experience can you verify for ${subject}? Give a short professional biography with sources.`:
    source.topic.kind==='meeting'?'Prepare for this meeting':`Give me a short overview of the public programme for ${source.topic.title}.`;
  const chat:ChatInput={message,context:source.context,runtime:(await readPreferences(c,p.account)).runtime};
  const id=randomUUID();
  const input={topic_overview:true,thread_id:thread,channel:p.channel,question:message,name:source.name ?? '',
    organization:source.organization ?? '',external:true,chat};
  await c.query(`INSERT INTO work_jobs(id,owner,connection_id,kind,input_key,input,stage)
    VALUES($1,$2,$3,'brief',$4,$5,'Preparing your brief')`,[id,p.account,source.connection ?? null,'topic-overview:'+id,input]);
  await c.query('UPDATE topic_threads SET overview_job_id=$2 WHERE thread_id=$1',[thread,id]);
  return {id,state:'queued',stage:'Preparing your brief',result:null};
}

export async function openTopic(db:Pool,p:Principal,value:unknown) {
  const request=fields(value),ref=topicRef(request.ref);
  return transaction(db,async c=>{
    await lockPrincipal(c,p);
    let source=ref.kind==='directory_person'?await directoryPersonTopic(c,p,ref):
      ref.kind==='event'?await eventTopic(c,ref):ref.kind==='meeting'?await meetingTopic(c,p.account,ref.meeting_id):
      ref.kind==='recommendation'?await recommendationTopic(c,p.account,ref):await briefTopic(c,p.account,ref);
    const {topic,key,context}=source;
    const exactThread=ref.kind==='thread'?ref.thread_id:undefined;
    const threadBinding=async (id?:string)=>id?(await c.query<Binding>(
      'SELECT * FROM topic_threads WHERE owner=$1 AND thread_id=$2',[p.account,id])).rows[0]:undefined;
    const binding=exactThread?await threadBinding(exactThread):(await c.query<Binding>(
      'SELECT * FROM topic_threads WHERE owner=$1 AND topic_kind=$2 AND topic_key=$3',
      [p.account,topic.kind,key])).rows[0] ?? await threadBinding(source.thread);
    if(ref.kind!=='brief'&&ref.kind!=='thread'&&context.event_id&&(!binding||topic.source!=='Luma')) {
      const saved=(await c.query<{brief_id:string}>('SELECT brief_id FROM bookmarks WHERE owner=$1 AND event_id=$2',
        [p.account,context.event_id])).rows[0];
      if(saved) {
        const descriptor=await briefTopic(c,p.account,{kind:'brief',brief_id:saved.brief_id});
        if(descriptor.brief?.answer.outcome!=='unavailable'&&descriptor.topic.kind==='event'&&descriptor.key===key)source=descriptor;
      }
    }
    const thread=exactThread ?? binding?.thread_id ?? source.thread ?? randomUUID();
    if(!binding) {
      await c.query('INSERT INTO threads(id,owner,subject,brief_id) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING',
        [thread,p.account,topic.title,source.brief?.id ?? null]);
      await c.query('INSERT INTO topic_threads(owner,topic_kind,topic_key,thread_id,context) VALUES($1,$2,$3,$4,$5)',
        [p.account,topic.kind,exactThread?'history:'+thread:key,thread,context]);
    }

    let overview=binding?.overview_job_id?(await c.query<Overview>(`SELECT id,state,stage,result FROM work_jobs
      WHERE owner=$1 AND id=$2`,[p.account,binding.overview_job_id])).rows[0]:undefined;
    const prepared=overview?.result?.brief_id?await briefView(c,p.account,overview.result.brief_id):undefined;
    let brief=prepared?.answer.outcome==='supported'?prepared:source.brief ?? prepared;
    if(!brief&&topic.kind==='event'&&!overview) {
      const published=(await c.query<{id:string}>(`SELECT b.id FROM work_jobs j JOIN briefs b ON b.id::text=j.result->>'brief_id'
        LEFT JOIN connections c ON c.id=j.connection_id WHERE j.owner=$1 AND b.owner=j.owner AND j.kind='event'
        AND (j.input->>'eventUrl'=$2 OR j.result->>'event_id'=$3) AND j.state IN ('done','partial')
        AND (j.connection_id IS NULL OR (c.owner=j.owner AND ${grantActive})) ORDER BY j.created_at DESC LIMIT 1`,
      [p.account,topic.url ?? null,context.event_id ?? null])).rows[0];
      if(published)brief=await briefView(c,p.account,published.id);
    }
    const biography=topic.kind==='person'&&source.brief?.answer.topic_context?.biography_language;
    const initial=!overview&&(brief?.answer.outcome!=='supported'||biography);
    const retry=request.retry===true&&overview&&['failed','cancelled','partial'].includes(overview.state)&&brief?.answer.outcome!=='supported';
    if(request.prepare!==false&&(topic.kind==='event'||topic.kind==='meeting'||biography)&&(initial||retry)) {
      overview=await queueOverview(c,p,thread,source);
    }
    return {thread_id:thread,topic,brief,overview:overview?{job_id:overview.id,state:overview.state,stage:overview.stage}:undefined,
      personal:await readTopicPersonal(c,p.account,thread)};
  });
}

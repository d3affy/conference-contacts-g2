import { randomUUID } from 'node:crypto';
import { runSourceDescription } from './automatic-profile.ts';
import type { Pool,PoolClient } from 'pg';
import { beforehiConfig } from './config.ts';
import type { BeforehiConfig } from './config.ts';
import { briefView, grantActive } from './personal.ts';
import type { Answer,Evidence } from './personal.ts';
import { clearGrant, fetchCalendarPage, writeMeetings } from './calendar.ts';
import type { GoogleConnection } from './calendar.ts';
import { listLumaPersonalEvents } from './luma-mcp.ts';
import { lumaAccessToken } from './luma-oauth.ts';
import { putBrief } from './briefs.ts';
import { writeSource,personAnswer } from './programme-brief.ts';
import type { WorkItem } from './briefs.ts';
import { directory,transaction } from './db.ts';
import { collectPublicEvent } from './discovery.ts';
import { demoProgram } from './demo.ts';
import { getFacts,independentEvidence,ingestObservation,sourceUrl } from './evidence.ts';
import type { Fact,Predicate } from './evidence.ts';
import { normalized } from './identity.ts';
import { fetchLuma } from './luma.ts';
import { combineEventListings,sameEventListing } from './event-search.ts';
import { eventSource,eventSourceLabel } from './event-links.ts';
import { eventFitReason } from './event-relevance.ts';
import { programmeTalks } from './luma-programs.ts';
import { structuredLog } from './logs.ts';
import { localIntent } from './models.ts';
import { declaredTurnMemory, selectUserContext } from './user-memory.ts';
import { browsePeople, normalizeFacets, rankPeople } from './ranking.ts';
import type { Candidate,EventInfo } from './types.ts';
import { sendBotMessage } from './telegram-bot.ts';
import { intentPredicates,researchFacts } from './agent.ts';
import { researchChat } from './chat-research.ts';
import type { ChatResearch } from './chat-research.ts';

import { researchTopicChat } from './topic-chat.ts';
import type { TopicProposal } from './topic-chat.ts';
import { topicEditConfirmation,topicProposalPrompt } from './topic-copy.ts';
import { applyTopicEdit } from './topic-personal.ts';
import type { TopicEdit } from './topic-personal.ts';
import { paidOwner,ResearchBudget } from './budget.ts';
import { EvidenceGateway } from './providers.ts';
import type { XPost } from './providers.ts';

const deterministic = async () => { throw Error('Deterministic ranking.'); };
const privateWork = {
  calendar: fetchCalendarPage,
  research: researchFacts,
};

async function acquire(db: Pool): Promise<WorkItem | undefined> {
  const token = randomUUID();
  const row = await db.query<WorkItem>(`WITH candidate AS (
    SELECT id FROM work_jobs WHERE run_after<=now() AND (state='queued' OR (state='running' AND lease_until<now()))
    ORDER BY run_after,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
    UPDATE work_jobs j SET state='running',lease=$1,lease_until=now()+interval '90 seconds',attempts=attempts+1
    FROM candidate WHERE j.id=candidate.id RETURNING j.*`,[token]);
  return row.rows[0];
}

async function stillValid(c:PoolClient,job:WorkItem,revision?:string) {
  if (job.connection_id) {
    const access = await c.query(`SELECT id FROM connections c
      WHERE c.id=$1 AND c.owner=$2 AND ${grantActive} AND ($3::bigint IS NULL OR c.revision=$3) FOR UPDATE`,
    [job.connection_id,job.owner,revision ?? null]);
    if (!access.rowCount) return false;
  }
  return Boolean((await c.query("SELECT id FROM work_jobs WHERE id=$1 AND owner=$2 AND lease=$3 AND state='running' FOR UPDATE",
    [job.id,job.owner,job.lease])).rowCount);
}

async function complete(c:PoolClient,job:WorkItem,state:'done'|'partial'|'failed',stage:string,result:unknown) {
  await c.query('UPDATE work_jobs SET state=$4,stage=$5,result=$6,lease=NULL,lease_until=NULL WHERE id=$1 AND owner=$2 AND lease=$3',
    [job.id,job.owner,job.lease,state,stage,result]);
}

async function recordProgrammeEvidence(c:PoolClient,job:WorkItem,title:string,
  recommendations:Answer['recommendations'],evidence:Evidence[]) {
  if(!recommendations)return;
  const scope={owner:job.owner,connection:job.connection_id ?? undefined};
  const items=[...recommendations.meetings,...recommendations.talks.map(talk=>({...talk,
    excerpt:[talk.subtitle,talk.title].filter(Boolean).join(' · ')}))];
  for(const item of items) {
    const url=item.url&&sourceUrl(item.url);
    const excerpt=item.excerpt;
    if(!url||!excerpt||evidence.some(reference=>reference.url===url&&
      normalized(reference.excerpt ?? '').includes(normalized(excerpt))))continue;
    const saved=await ingestObservation(scope,{url,issuer:'Programme · '+title,excerpt,observedAt:new Date().toISOString()},
      [{subject:item.title,predicate:'public_program',value:excerpt}],c);
    evidence.push(...saved.evidence);
  }
}

export function applyPublicAnnouncements(people:Candidate[],eventName:string,posts:XPost[]):Candidate[] {
  const target=normalized(eventName);
  if(target.length<7)return people;
  return people.map(person=>{
    const handle=person.socials.x?.toLowerCase();
    if(!handle)return person;
    const matching=posts.find(post=>post.kind==='original' && post.handle.toLowerCase()===handle && normalized(post.text).includes(target) &&
      /\b(?:i(?:'m| am| will|’ll|'ll) (?:be |also )?(?:speaking|attending|presenting|at)|my talk at)\b/i.test(post.text));
    if(!matching)return person;
    const url=sourceUrl(matching.url);
    if(!url)return person;
    return {...person,sources:[...person.sources,{url,label:'Public X announcement by @'+matching.handle,
      quote:matching.text,publishedAt:matching.date}]};
  });
}

async function eventJob(db:Pool,job:WorkItem,config:BeforehiConfig) {
  const eventUrl = job.input.eventUrl;
  const demo = job.input.demo === true && process.env.BEFOREHI_DEMO === '1' && config.origin ? demoProgram(config.origin) : undefined;
  if (!demo && !eventUrl) throw Error('Event unavailable.');
  const page = demo ? undefined : await fetchLuma(eventUrl!);
  const event = demo?.event ?? page!.event;
  const talks = page ? programmeTalks(page) : [];
  let people = await directory(db,event,{collectEvent:demo ? async () => demo.roster : collectPublicEvent,
    enrichProfiles:async () => ({verified:[],deferred:[]}),normalizeFacets});
  if(!demo && process.env.GETXAPI_API_KEY && people.some(person=>person.socials.x) && await paidOwner(db,job.owner)) {
    const budget=new ResearchBudget(db,job.id+'-event-'+job.attempts,Date.now()+4000);
    const date=event.start && Number.isFinite(Date.parse(event.start)) ? Date.parse(event.start) : undefined;
    const from=date ? new Date(date-45*86_400_000).toISOString().slice(0,10) : undefined;
    const to=date ? new Date(date+2*86_400_000).toISOString().slice(0,10) : undefined;
    const gateway=new EvidenceGateway({purpose:'public_event',subject:event.name,domains:[],from,to},budget,{getx:process.env.GETXAPI_API_KEY});
    const result=await gateway.invoke('getxapi_search_posts',{}).catch(()=>undefined);
    if(result?.status==='ok')people=applyPublicAnnouncements(people,event.name,result.items as XPost[]);
  }
  // Rank against the owner's editable memory, including the current onboarding goal.
  const memory=await selectUserContext(db,job.owner,job.input.goal ?? '',{config,limit:8,includePrivate:true}).catch(()=>({facts:[],summary:'',publicSummary:''}));
  const suppliedGoal=job.input.goal ?? '';
  const current=memory.facts.filter(f=>!f.historical&&!['correction','note','marked'].includes(f.kind));
  const goal=/^show the (?:public )?programme\.?$/i.test(suppliedGoal)?current.find(f=>f.kind==='goal')?.text??'':suppliedGoal;
  const geo = /(?:invest[^.]{0,50}(?:\beurope\b|\beu\b)|инвест[^.]{0,50}европ)/iu.test(goal);
  const memoryText=current.map(f=>f.text).join(' ');
  const intent=localIntent(goal,memoryText);
  const generic = ![intent.requiredRoles,intent.roles,intent.topics,intent.stages,intent.geographies].some(items=>items.length);
  const selected=generic?browsePeople(people):await rankPeople(people,intent,memoryText,deterministic);
  const ranks = new Map(selected.map(rank=>[rank.id,rank]));
  const entries = new Map(people.map(person=>[person.id,person]));
  return transaction(db,async c => {
    if (!await stillValid(c,job)) return;
    const briefId = randomUUID();
    const items: {id:string;brief_id:string;name:string;role:string;organization:string;attendance:string;why?:string}[] = [];
    const allEvidence: Evidence[] = [];
    for (const id of ranks.keys()) {
      const person = entries.get(id);
      if (!person) continue;
      const refs = await writeSource(c,person);
      if (!refs.length) continue;
      if (geo) {
        const claims = await getFacts(c,job.owner,person.company,['investment_geography'],new Date().toISOString().slice(0,10));
        if (!claims.current.length) continue;
        refs.push(...claims.current.map(fact=>fact.evidence));
      }
      const answer = personAnswer(person,refs,ranks.get(id));
      await putBrief(c,job.owner,job.connection_id,person.name + ' | ' + person.company,person.name,answer);
      items.push({id,brief_id:answer.answer_id,name:person.name,role:person.role,organization:person.company,attendance:person.attendance,
        why:answer.why});
      allEvidence.push(...refs.slice(0,2));
      if (items.length === 10) break;
    }
    const status = items.length ? 'supported' : 'partial';
    const detail = items.length ? 'People supported by the published programme. Participation labels reflect the source.'
      : geo ? 'The published programme did not confirm any completed investment with a verified European destination.'
      : 'No matching people could be confirmed from the published programme. A hidden guest list is not imported.';
    await recordProgrammeEvidence(c,job,event.name,{meetings:[],talks},allEvidence);
    const answer: Answer = {answer_id:briefId,outcome:status,hud:items.slice(0,3).map(p=>p.name).join(' · ') || 'No verified matches',detail,
      evidence:[...new Map(allEvidence.map(e=>[e.id,e])).values()],as_of:allEvidence[0]?.observed_at,
      missing:items.length ? [] : [geo ? 'verified_deal_geography' : 'public_programme_match'],
      event:page?event:undefined,
      why:page?eventFitReason({event,description:page.description.map(line=>line.text).join(' ')},
        [goal,memoryText].filter(Boolean).join(' '),/\p{Script=Cyrillic}/u.test(goal)):undefined,
      recommendations:{meetings:items.map(person=>({title:person.name,
        subtitle:[person.role,person.organization].filter(Boolean).join(' · '),
        detail:person.why,brief_id:person.brief_id})),talks}};
    await putBrief(c,job.owner,job.connection_id,event.name,event.name,answer);
    if (job.connection_id) await c.query("UPDATE connections SET coverage='program_only',synced_at=now() WHERE id=$1 AND owner=$2",[job.connection_id,job.owner]);
    return complete(c,job,items.length ? 'done' : 'partial','Complete',
      {brief_id:briefId,event_id:event.id,people:items,coverage:'program_only',public_profiles:people.length,synthetic:Boolean(demo)});
  });
}

function composeFacts(job:WorkItem,facts:Fact[]):Answer {
  const {name,organization,question} = job.input;
  const previous = /\b(?:previous|former|predecessor)\b|предыдущ|до него|до неё/iu.test(question);
  const distinct = new Set(facts.filter(row=>row.predicate==='role_at').map(row=>normalized(row.value)));
  const unclear = distinct.size > 1 && !previous;
  const known = (unclear ? [...new Map(facts.map(fact=>[fact.id,fact])).values()] : independentEvidence(facts)).slice(0,3);
  const evidence = known.map(row=>row.evidence);
  const descriptions = known.map(row => [row.evidence.excerpt || row.value,
    row.effective_on ? '(' + row.effective_on + ')' : ''].filter(Boolean).join(' '));
  const hud = unclear ? 'Sources disagree' : known.length ? descriptions[0].slice(0,105) : 'No verified source yet';
  const detail = unclear ? 'The available sources describe different roles. Verify the current role before using it.\n\n' + descriptions.join('\n\n')
    : known.length ? descriptions.join('\n\n')
    : [name,organization].filter(Boolean).length
      ? 'There is no verified public evidence for this question in BeforeHi yet. Check the company name or share a published programme.'
      : 'This meeting has no identifiable participant. Enter their name and company to prepare a brief.';
  return {answer_id:randomUUID(),outcome:known.length && !unclear ? 'supported' : 'partial',hud,detail,
    missing:unclear ? ['resolve_conflict'] : known.length ? [] : ['verified_evidence'],evidence,as_of:evidence[0]?.observed_at};
}

async function discoveredEventCards(c:PoolClient,job:WorkItem,search:NonNullable<ChatResearch['eventSearch']>) {
  const cards:NonNullable<Answer['events']>=[];
  // Two accounts can see the same events in a different order.
  const starts=[...new Set(search.events.map(({event})=>new Date(event.start).toISOString()))].sort();
  for(const start of starts)await c.query("SELECT pg_advisory_xact_lock(hashtext('beforehi-event:' || $1))",[start]);
  for(const {event:listing,description,recommendations,why} of search.events) {
    const startsAt=new Date(listing.start);
    const observed={...listing,start:startsAt.toISOString()};
    const aliases=[observed.url,...(observed.source_urls ?? [])];
    const seen=await c.query<{id:string;info:EventInfo}>(
      `SELECT id,info FROM events WHERE id=$1 OR info->>'url'=ANY($2::text[]) OR info->'source_urls' ?| $2::text[]
        OR left(info->>'start',10) BETWEEN to_char($3::date-1,'YYYY-MM-DD') AND to_char($3::date+1,'YYYY-MM-DD')
        ORDER BY (id=$1) DESC,collected_at DESC NULLS LAST,id`,[observed.id,aliases,observed.start.slice(0,10)]);
    const same=seen.rows.find(row=>sameEventListing(row.info,observed));
    const stored=same?{...combineEventListings(same.id===observed.id?observed:same.info,
      same.id===observed.id?same.info:observed),id:same.id}:observed;
    const event={...combineEventListings(observed,stored),id:stored.id};
    if(cards.some(card=>card.id===event.id))continue;
    await c.query(`INSERT INTO events(id,info) VALUES($1,$2)
      ON CONFLICT(id) DO UPDATE SET info=EXCLUDED.info`,[stored.id,stored]);
    const briefId=randomUUID();
    const detail=description.slice(0,420)||[event.name,event.detail,event.venue].filter(Boolean).join(' · ');
    const source=await ingestObservation({owner:job.owner},{url:observed.url,
      issuer:eventSourceLabel(observed.source ?? eventSource(observed.url))+' · '+observed.name,excerpt:detail,
      observedAt:new Date().toISOString()},[{subject:event.name,predicate:'public_program',value:detail}],c);
    const evidence=source.evidence;
    await recordProgrammeEvidence(c,job,event.name,recommendations,evidence);
    const overview=detail.match(/^.{16,160}?[.!?](?=\s|$)/u)?.[0] ??
      (detail.length<=140?detail:detail.slice(0,137).replace(/\s+\S*$/u,'')+'…');
    await putBrief(c,job.owner,job.connection_id,'',event.name,{answer_id:briefId,outcome:'supported',hud:overview,
      detail,evidence,missing:[],event,recommendations,why});
    cards.push({...event,brief_id:briefId,why});
  }
  return cards;
}

function eventSearchDetail(search:NonNullable<ChatResearch['eventSearch']>,reason:string,russian:boolean) {
  const dates=new Intl.DateTimeFormat(russian?'ru':'en',{month:'long',day:'numeric',timeZone:'UTC'})
    .formatRange(new Date(search.from+'T00:00:00Z'),new Date(search.through+'T00:00:00Z'));
  const coverage=search.coverage&&search.coverage.length>1?search.coverage.map(item=>item.city+' — '+(russian?
    {found:'есть подходящие события',no_match:'совпадений не подтверждено',unavailable:'поиск недоступен'}[item.status]:
    {found:'matching events found',no_match:'no matches confirmed',unavailable:'search unavailable'}[item.status])).join('. ')+'.':'';
  if(coverage)return [coverage,search.comment].filter(Boolean).join('\n\n');
  if(search.events.length) {
    const range=russian?'Нашёл события на '+dates+'.':'I found these events for '+dates+'.';
    return search.comment?range+'\n\n'+search.comment:range;
  }
  if(reason==='no_matching_events')return russian?'Не удалось подтвердить подходящие события на '+dates+'.':
    'I couldn’t verify any matching events for '+dates+'.';
  return russian?'Поиск событий сейчас недоступен. Попробуй ещё раз чуть позже.':'Event search is unavailable right now. Try again in a moment.';
}

async function chatJob(db:Pool,job:WorkItem,config:BeforehiConfig) {
  const discussion=await researchTopicChat(db,job,config.fetcher ?? fetch,config);
  if(discussion) {
    return transaction(db,async c=>{
      if(!await stillValid(c,job))return;
      const {thread_id,question,channel}=job.input;
      if(!(await c.query('SELECT 1 FROM threads WHERE id=$1 AND owner=$2 FOR SHARE',[thread_id,job.owner])).rowCount)
        return complete(c,job,'failed','Conversation removed',null);
      let detail=discussion.text;
      let proposal:TopicProposal|undefined;
      let appliedEdit:TopicEdit|undefined;
      const change=discussion.change;
      if(change?.immediate) {
        try {
          await applyTopicEdit(c,job.owner,thread_id,change.edit,change.version);
          appliedEdit=change.edit;
          detail=topicEditConfirmation(change.edit);
        } catch(error) {
          if((error as {statusCode?:number}).statusCode!==409)throw error;
          detail='The Brief changed. Send the request again to apply your change.';
        }
      } else if(change) {
        proposal={edit:change.edit,version:change.version};
        detail=topicProposalPrompt(change.edit);
      }
      const id=randomUUID();
      const answer:Answer={answer_id:id,outcome:'partial',hud:detail.slice(0,100),detail,evidence:[],missing:['topic_discussion'],
        reply:[{kind:'clarification',text:detail,evidence_ids:[]}]};
      await putBrief(c,job.owner,job.connection_id,'',discussion.title,answer);
      await c.query('INSERT INTO turns(id,thread_id,brief_id,question,channel,memory) VALUES($1,$2,$3,$4,$5,$6)',
        [randomUUID(),thread_id,id,question,channel,JSON.stringify(declaredTurnMemory(question??''))]);
      return complete(c,job,'done','Complete',{brief_id:id,thread_id,runtime:discussion.runtime,topic_proposal:proposal,
        topic_personal_updated:appliedEdit?true:undefined,topic_change:appliedEdit});
    });
  }
  const research=await researchChat(db,job,config.fetcher ?? fetch,config);
  const {message}=job.input.chat!;
  const russian=/\p{Script=Cyrillic}/u.test(message);
  const reply=await transaction(db,async c=>{
    if (!await stillValid(c,job)) return;
    if (!(await c.query('SELECT 1 FROM threads WHERE id=$1 AND owner=$2 FOR UPDATE',[job.input.thread_id,job.owner])).rowCount)
      return complete(c,job,'failed','Conversation removed',null);
    const id=randomUUID();
    const observedAt=new Date().toISOString();
    const scope=job.connection_id?{owner:job.owner,connection:job.connection_id}:{owner:job.owner};
    const subject=[research.person,research.organization].filter(Boolean).join(' | ');
    const safeSubject=subject || research.title;
    const evidence:Evidence[]=[];
    const evidenceBySource=new Map<string,Set<string>>();
    const facts: NonNullable<Answer['facts']>=[];
    for(const item of research.facts) {
      const {source,quote,kind}=item;
      const date=source.date && Number.isFinite(Date.parse(source.date)) ? new Date(source.date).toISOString().slice(0,10):undefined;
      const label=source.channel==='x'?'X · @'+source.author:source.channel==='luma'?'Luma · '+source.title:
        new URL(source.url).hostname.replace(/^www\./,'');
      const predicate:Predicate=kind==='role'?'role_at':kind==='organization'?'organization_description':kind==='attendance'?'public_program':'public_statement';
      const ref=item.evidence ?? (await ingestObservation(scope,{url:source.url,issuer:label,excerpt:quote,observedAt,publishedOn:date},
        [{subject:safeSubject,predicate,value:quote,effectiveOn:date}],c)).evidence[0];
      const citations=evidenceBySource.get(source.id) ?? new Set<string>();
      citations.add(ref.id);
      evidenceBySource.set(source.id,citations);
      if(evidence.some(old=>old.id===ref.id))continue;
      evidence.push(ref);
      facts.push({text:quote,evidence_id:ref.id,kind,date});
    }
    const clarifications={
      ambiguity:russian?'Кого ты имеешь в виду? Выбери человека из списка.':'Which person did you mean? Choose a match below.',
      eventAmbiguity:russian?'Под описание подходят несколько мероприятий. Какое ты имеешь в виду?':
        'I found a few events that fit. Which one did you mean?',
      searchUnavailable:russian?'Внешний поиск сейчас недоступен для этого аккаунта. Можно открыть опубликованную программу или уточнить известный контекст.':
        'Public search is currently unavailable for this account. You can open a published programme or add known context.',
      provider:russian?'Источники сейчас не отвечают. Есть публичная ссылка, которую можно проверить?':
        'The sources aren’t responding right now. Do you have a public link I can check?',
      scope:russian?'Могу помочь с публичной информацией о человеке, компании или мероприятии.':
        'I can help with public information about a person, company, or event.',
      identity:russian?'Можешь уточнить компанию этого человека?':'Which company is this person associated with?',
      unknown:russian?'Подтвердить ответ по доступным источникам не удалось. Есть публичная ссылка по этому вопросу?':
        'I couldn’t confirm the answer from the available sources. Is there a public link I can check?',
    };
    const ambiguous=research.candidates.length>1;
    const ambiguousEvent=Boolean(research.eventChoices?.length);
    const events=research.eventSearch?await discoveredEventCards(c,job,research.eventSearch):undefined;
    const supported=research.reason==='observed'&&(facts.length>0||Boolean(events?.length));
    const reply=research.reply?.flatMap(({sources,...block})=>{
      if((block.kind==='clarification'||block.kind==='unconfirmed'||block.kind==='discussion')&&!sources.length)return [{...block,evidence_ids:[]}];
      if(!sources.length||sources.some(source=>!evidenceBySource.has(source)))return [];
      const ids=new Set(sources.flatMap(source=>[...(evidenceBySource.get(source) ?? [])]));
      return [{...block,evidence_ids:[...ids]}];
    }) ?? [];
    if(reply.length&&research.eventSearch?.coverage&&research.eventSearch.coverage.length>1)
      reply.push({kind:'clarification',text:eventSearchDetail({...research.eventSearch,comment:undefined},research.reason,russian),evidence_ids:[]});
    const clarification=research.clarification&&/\p{Script=Cyrillic}/u.test(research.clarification)===russian?research.clarification:'';
    const detail=ambiguousEvent?clarification||clarifications.eventAmbiguity:ambiguous?clarifications.ambiguity:
      reply.length?reply.map(f=>f.text).join('\n\n'):research.eventSearch?eventSearchDetail(research.eventSearch,research.reason,russian):
      facts.length?facts.map(f=>f.text).join('\n\n'):
      research.reason==='external_search_unavailable'?clarifications.searchUnavailable:
      research.reason==='scope_required'?clarifications.scope:
      research.reason==='identity_hint_needed'?clarifications.identity:
      clarification||(research.reason==='provider_unavailable'?clarifications.provider:clarifications.unknown);
    const title=ambiguous?(russian?'Уточни человека':'Choose a person'):research.title;
    const event=ambiguous?undefined:research.event;
    if(event)await c.query(`INSERT INTO events(id,info) VALUES($1,$2)
      ON CONFLICT(id) DO UPDATE SET info=events.info || EXCLUDED.info`,[event.id,event]);
    await recordProgrammeEvidence(c,job,title,research.recommendations,evidence);
    const groundedPeople:{brief_id:string;name:string;role:string;organization:string;url:string}[]=[];
    for(const person of job.input.topic_overview?[]:research.people ?? []) {
      const name=' '+normalized(person.name)+' ';
      const named=evidence.filter(ref=>ref.excerpt&&(' '+normalized(ref.excerpt)+' ').includes(name));
      const cited=evidenceBySource.get(person.source.id);
      if(!named.some(ref=>cited?.has(ref.id)))continue;
      const personId=randomUUID();
      const biography=named.map(ref=>ref.excerpt).join(' ').slice(0,1100);
      const personFacts=facts.filter(f=>named.some(ref=>ref.id===f.evidence_id));
      await putBrief(c,job.owner,job.connection_id,[person.name,person.organization].filter(Boolean).join(' | '),person.name,
        {answer_id:personId,outcome:'supported',hud:[person.role,person.organization].filter(Boolean).join(' · ')||person.name,
          detail:biography,evidence:named,missing:[],facts:personFacts,topic_context:{kind:'person',source:person.organization||named[0].label,
            biography_language:!job.connection_id&&(named.length===1||biography.length<180)?(russian?'ru':'en'):undefined}});
      groundedPeople.push({brief_id:personId,name:person.name,role:person.role,organization:person.organization,url:person.source.url});
    }
    const answer:Answer={answer_id:id,outcome:ambiguous||ambiguousEvent?'ambiguous':supported?'supported':'partial',
      hud:(reply[0]?.text ?? facts[0]?.text ?? detail).replace(/\s+/g,' ').slice(0,100),
      detail,evidence,missing:ambiguous?['identity']:supported?[]:[research.reason],
      reply:reply.length?reply:events?.length?undefined:[{kind:'clarification',text:detail,evidence_ids:[]}],
      followups:research.followups ?? [],covered:research.covered, intent:research.intent,event,events,
      focus:research.focus?{event:research.focus.event,person:research.focus.person?{
        ...research.focus.person,brief_id:research.focus.person.brief_id??id}:undefined}:undefined,
      event_links:research.eventSearch?.links,event_choices:research.eventChoices,upcoming_choices:research.upcomingChoices,
      ...(groundedPeople.length?{people:groundedPeople}:{}),
      ...((facts.length||ambiguous)?{as_of:evidence.map(item=>item.observed_at).sort().at(-1) ?? observedAt}:{}),
      ...(facts.length?{facts,conversation:research.conversation || undefined,why:research.why,contact:research.contact,
        recommendations:research.recommendations}:{}),
      ...(ambiguous?{candidates:research.candidates.map((match,index)=>({
        id:String(index+1),name:match.name,organization:match.organization,role:'',url:match.source.url,
      }))}:{})};
    await putBrief(c,job.owner,job.connection_id,ambiguous?'':subject,title,answer);
    if(!job.input.topic_overview) {
      await c.query('INSERT INTO turns(id,thread_id,brief_id,question,channel,memory) VALUES($1,$2,$3,$4,$5,$6)',
        [randomUUID(),job.input.thread_id,id,message,job.input.channel,JSON.stringify(declaredTurnMemory(message,research.memory))]);
      if(research.establishesSubject)
        await c.query('UPDATE threads SET subject=COALESCE(NULLIF(subject,\'\'),$2),brief_id=$3 WHERE id=$1 AND owner=$4 AND brief_id IS NULL',
          [job.input.thread_id,subject,id,job.owner]);
      if(research.threadTitle)
        await c.query('UPDATE threads SET title=$3 WHERE id=$1 AND owner=$2',[job.input.thread_id,job.owner,research.threadTitle]);
    }
    await complete(c,job,answer.outcome==='supported'?'done':'partial','Complete',{brief_id:id,thread_id:job.input.thread_id,
      thread_title:research.threadTitle,
      runtime:research.runtime,requested_runtime:research.requestedRuntime,reason:research.reason,tools:research.tools,fallback:research.fallback});
    return facts.length;
  });
  if(reply!==undefined && process.env.BEFOREHI_LOG==='structured')
    structuredLog('info','agent.completed',{trace:job.id,kind:research.runtime,outcome:research.reason,count:reply});
}

async function briefJob(db:Pool,job:WorkItem,services:typeof privateWork) {
  const {name,organization,question,selection} = job.input;
  if (job.connection_id && !(await db.query(`SELECT 1 FROM connections c WHERE c.owner=$1 AND c.id=$2 AND ${grantActive}`,
    [job.owner,job.connection_id])).rowCount) return;
  const subject = [name,organization].filter(Boolean).join(' | ');
  const previous = /\b(?:previous|former|predecessor)\b|предыдущ|до него|до неё/iu.test(question);
  const ofInterest=intentPredicates(question);
  const company=ofInterest.length===1&&ofInterest[0]==='organization_description';
  const asOf = new Date().toISOString().slice(0,10);
  const entry=selection?.entry;
  // A public record can be known to the directory before it appears in a ranked shortlist.
  const evidence=entry && !previous ? await transaction(db,async c=>await stillValid(c,job) ? writeSource(c,entry) : []) : [];
  const known = await getFacts(db,job.owner,subject,ofInterest,asOf);
  let facts = previous ? known.historical : known.current;
  if (!facts.length && company && organization) facts = (await getFacts(db,job.owner,organization,ofInterest,asOf)).current;
  if (!facts.length && job.input.external && name && organization && !previous) facts = await services.research(db,job,Date.now()+6800);
  return transaction(db,async c => {
    if (!await stillValid(c,job)) return;
    const h = await c.query('SELECT id FROM threads WHERE owner=$1 AND id=$2 FOR SHARE',[job.owner,job.input.thread_id]);
    if (!h.rowCount) return complete(c,job,'failed','Conversation removed',null);
    const simple = !previous && !company && (!question || question === name || question === 'Prepare for a meeting');
    const answer = entry && simple && evidence.length ? personAnswer(entry,evidence) : composeFacts(job,facts);
    const id = await putBrief(c,job.owner,job.connection_id,subject,name || 'Meeting preparation',answer);
    await c.query('INSERT INTO turns(id,thread_id,brief_id,question,channel,memory) VALUES($1,$2,$3,$4,$5,$6)',
      [randomUUID(),job.input.thread_id,id,question,job.input.channel,JSON.stringify(declaredTurnMemory(question??''))]);
    await c.query('UPDATE threads SET brief_id=$2,subject=COALESCE(NULLIF(subject,\'\'),$3) WHERE id=$1',[job.input.thread_id,id,name]);
    return complete(c,job,answer.outcome === 'supported' ? 'done' : 'partial','Complete',{brief_id:id,thread_id:job.input.thread_id});
  });
}

async function calendarJob(db:Pool,job:WorkItem,config:BeforehiConfig,services:typeof privateWork) {
  const row = (await db.query<GoogleConnection & {provider:string}>(`SELECT id,owner,credential,cursor,revision,provider FROM connections c
    WHERE c.id=$1 AND c.owner=$2 AND ${grantActive} AND c.provider IN ('google_calendar','luma_account')`,[job.connection_id,job.owner])).rows[0];
  if (!row) return;
  if(row.provider==='luma_account') {
    let token=await lumaAccessToken(db,config,row);
    let events;
    if(token) {
      try { events=await listLumaPersonalEvents(token,config.fetcher); }
      catch(error) {
        if((error as {status?:number}).status!==401)throw error;
        token=await lumaAccessToken(db,config,row,token);
        if(token)events=await listLumaPersonalEvents(token,config.fetcher);
      }
    }
    const snapshot=events;
    await transaction(db,async c=>{
      if(!await stillValid(c,job,row.revision))return;
      if(!snapshot)return clearGrant(c,job.owner,row.id);
      // Keep the meeting ID for existing Briefs and notes when an RSVP disappears.
      await c.query(`UPDATE meetings SET in_upcoming=false WHERE connection_id=$1 AND owner=$2
        AND in_upcoming AND NOT (external_id=ANY($3::text[]))`,[row.id,job.owner,snapshot.map(e=>e.id)]);
      await writeMeetings(c,job.owner,row.id,snapshot.map(e=>({externalId:e.id,lumaId:e.id,title:e.title,start:e.start,end:e.end??e.start,
        eventUrl:e.url,location:e.location,registrationStatus:e.status,publicUrl:e.publicUrl,
        upcoming:!['cancelled','declined','invited'].includes(e.status)})));
      await c.query("UPDATE connections SET coverage='ready',synced_at=now() WHERE id=$1",[row.id]);
      await c.query(`UPDATE work_jobs SET lease=NULL,lease_until=NULL,attempts=0,state='queued',stage='Calendar synced',
        run_after=now()+interval '15 minutes' WHERE id=$1 AND owner=$2 AND lease=$3`,[job.id,job.owner,job.lease]);
    });
    return;
  }
  const step = await services.calendar(row,config);
  await transaction(db,async c => {
    if (!await stillValid(c,job,row.revision)) return;
    if (step.status === 'revoked') return clearGrant(c,job.owner,row.id);
    if (step.status === 'reset') await c.query('DELETE FROM meetings WHERE connection_id=$1 AND owner=$2',[row.id,job.owner]);
    if (step.upserts || step.removals) await writeMeetings(c,job.owner,row.id,step.upserts ?? [],step.removals);
    await c.query(`DELETE FROM meetings WHERE connection_id=$1 AND owner=$2 AND starts_at<now()-interval '30 days'`,[row.id,job.owner]);
    const ready = step.status === 'done';
    await c.query('UPDATE connections SET cursor=$2,coverage=$3,synced_at=CASE WHEN $4 THEN now() ELSE synced_at END WHERE id=$1',
      [row.id,JSON.stringify(step.cursor ?? {}),ready?'ready':'partial',ready]);
    await c.query(`UPDATE work_jobs SET lease=NULL,lease_until=NULL,attempts=0,state='queued',stage=$4,
      run_after=CASE WHEN $5 THEN now()+interval '15 minutes' ELSE now() END WHERE id=$1 AND owner=$2 AND lease=$3`,
    [job.id,job.owner,job.lease,ready?'Calendar synced':'Reading calendar',ready]);
  });
}

async function deliveryJob(db:Pool,job:WorkItem,config:BeforehiConfig) {
  const record = await transaction(db,async c => {
    if (!await stillValid(c,job)) return;
    const old = (await c.query<{stage:string}>('SELECT stage FROM work_jobs WHERE id=$1',[job.id])).rows[0];
    if (old.stage === 'Sending') {
      await complete(c,job,'partial','Delivery uncertain',{status:'delivery_unknown'});
      return;
    }
    const row = (await c.query(`SELECT b.brief_id,t.chat_id FROM bookmarks b JOIN accounts a ON a.id=b.owner
      LEFT JOIN telegram_chats t ON t.user_id=a.telegram_user_id WHERE b.owner=$1 AND b.id=$2`,[job.owner,job.input.bookmark_id])).rows[0];
    if (!row?.chat_id) {
      await complete(c,job,'done','Saved in BeforeHi',{status:'no_private_chat'});
      return;
    }
    const view = await briefView(c,job.owner,row.brief_id);
    if (view.answer.outcome === 'unavailable') {
      await complete(c,job,'failed','Source disconnected',null);
      return;
    }
    await c.query("UPDATE work_jobs SET stage='Sending' WHERE id=$1 AND lease=$2",[job.id,job.lease]);
    return {id:Number(row.chat_id)};
  });
  if (!record) return;
  let message: number | undefined;
  let state = 'delivery_unknown';
  try {
    message = await sendBotMessage(config,record.id,'Your saved brief is ready in BeforeHi.',config.origin ? {
      text:'Open saved brief',url:config.origin.replace(/\/$/,'') + '/mini.html?saved=' + job.input.bookmark_id,
    } : undefined);
    state = 'sent';
  } catch (error) { if ((error as {rejected?:boolean}).rejected) state = 'failed'; }
  await transaction(db,async c => {
    if (await stillValid(c,job)) await complete(c,job,state==='sent'?'done':state==='failed'?'failed':'partial','Delivery finished',
      {status:state,message_id:message});
  });
}

export async function runBeforehiOne(db: Pool,config = beforehiConfig(),services = privateWork) {
  const job = await acquire(db);
  if (!job) return runSourceDescription(db,config);
  const started = performance.now();
  let outcome = 'complete';
  const heartbeat = setInterval(() => void db.query(`UPDATE work_jobs SET lease_until=now()+interval '90 seconds'
    WHERE id=$1 AND lease=$2 AND state='running'`,[job.id,job.lease]).catch(()=>{}),20_000);
  try {
    if (job.attempts > 3 && job.kind !== 'delivery') throw Error('Attempt limit.');
    if (job.kind === 'calendar') await calendarJob(db,job,config,services);
    else if (job.kind === 'event') await eventJob(db,job,config);
    else if (job.kind === 'brief' && job.input.chat) await chatJob(db,job,config);
    else if (job.kind === 'brief') await briefJob(db,job,services);
    else await deliveryJob(db,job,config);
  } catch {
    outcome = 'degraded';
    await transaction(db,async c => {
      if (!await stillValid(c,job)) return;
      if (job.kind === 'calendar') {
        await c.query("UPDATE connections SET coverage='partial' WHERE id=$1",[job.connection_id]);
        await c.query(`UPDATE work_jobs SET state='queued',stage='Calendar temporarily unavailable',
          lease=NULL,lease_until=NULL,attempts=0,run_after=now()+interval '5 minutes' WHERE id=$1 AND lease=$2`,[job.id,job.lease]);
        return;
      }
      if (job.kind === 'event' || job.kind === 'brief') {
        const title = job.kind === 'event' ? 'Public programme unavailable' : 'Brief temporarily unavailable';
        const answer:Answer = {answer_id:randomUUID(),outcome:'partial',hud:title,
          detail:'The source did not respond. Try again or use a published programme.',evidence:[],missing:['provider_unavailable']};
        await putBrief(c,job.owner,job.connection_id,'',title,answer);
        await complete(c,job,'partial',title,{brief_id:answer.answer_id});
        return;
      }
      await complete(c,job,'partial','Delivery uncertain',{status:'delivery_unknown'});
    });
  } finally {
    clearInterval(heartbeat);
    if(job.connection_id) await db.query(`UPDATE work_jobs j SET state='cancelled',stage='Source disconnected',lease=NULL,lease_until=NULL,result=NULL
      WHERE j.id=$1 AND j.lease=$2 AND NOT EXISTS(
        SELECT 1 FROM connections c WHERE c.id=j.connection_id AND c.owner=j.owner AND ${grantActive})`,
    [job.id,job.lease]);
    if (process.env.BEFOREHI_LOG === 'structured') structuredLog(outcome==='complete'?'info':'warn','worker.job',
      {trace:job.id,kind:job.kind,outcome,attempt:job.attempts,ms:performance.now()-started});
  }
  return true;
}

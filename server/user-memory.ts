import type { Pool } from 'pg';
import { digest, transaction } from './db.ts';
import { grantActive } from './personal.ts';
import { extractFacets } from './facets.ts';
import { permittedChatText } from './chat-title.ts';
import { lockPrincipal, type Principal } from './accounts.ts';
import { problem } from './input.ts';
import { beforehiConfig, type BeforehiConfig } from './config.ts';
import { allowedPrivateSources } from './github-private.ts';
import { excludedTextFilter, listProjectExclusions, visibleSource } from './project-exclusions.ts';

type Confidence='stated'|'sourced'|'observed'|'inferred';
type Fact = {id:string;kind:string;text:string;source:string;private:boolean;confidence:Confidence;date?:string;checkedAt?:string;historical?:boolean;sourceId?:string};
type Candidate = Fact & {weight:number};
type Options = {limit?:number;includePrivate?:boolean;config?:BeforehiConfig;basic?:boolean;kinds?:readonly string[];allSources?:boolean;dedicatedProfile?:boolean;onSources?:(ids:string[])=>void};
type Declaration = {kind:'project'|'goal'|'interest'|'correction';text:string;quote:string;subject:'self'};
const clean=(value:unknown,max=600)=>typeof value==='string'?permittedChatText(value,max).replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim():'';
const tokens=(value:string)=>new Set([
  ...Object.values(extractFacets(value)).flat(),
  ...(value.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}#+-]{3,}/gu)??[]).map(x=>x.replace(/(?:ами|ями|ого|ему|ами|ing|ов|ам|ах|ях|ой|ый|ая|ом|ов|ed|s)$/u,'')),
].filter(x=>x.length>1&&!stop.has(x)));
const stop=new Set('the and for with this that them who work working building now about from who are will need help project like interested current event meetup events meetups berlin week next what looking мне мой моя мой ищу хочу для это этим как что кто уже сейчас проект работаю делаю больш занимаюсь ищет встреча евенты митапы берлин берлине'.split(' '));
const forSomeone=/(?:\b(?:for (?:my|a|our) (?:friend|colleague|client|coworker)|(?:my|our) (?:friend|colleague|client) (?:is |wants|needs))|для (?:моего |моей )?(?:друга|подруги|коллеги|знакомого)|(?:коллега|подруга|друг) (?:просит|ищет))/iu;
const selfMarker=/(?:\b(?:I|I'm|I’m|my|we|our)\b|(?:^|[\s,])(я|мне|мой|моя|мы|наш[аи]?|работаю|делаю|разрабатываю|интересуюсь|занимаюсь|перестал[аи]?|бросил[аи]?|ищу|хочу)(?=[\s,!?.]|$))/iu;
const stopped=/(?:\b(?:no longer|stopped|quit|not interested|don't work on|not working on)\b|больше не|больше .{0,12}не занимаюсь|перестал[аи]?|уш[её]л|бросил[аи]?|закрыл[аи]? проект)/iu;
const selfStatement=/(?:\b(?:i(?:'m|’m| am)? (?:build|work|develop|want|need|am interested|focus|look|seek|rais)|my (?:goal|project|work|focus) is|we(?:'re| are)? (?:build|develop|look))|(?:^|[ ,])(?:я (?:занимаюсь|интересуюсь|ищу|делаю|хочу|строю|разрабатываю|работаю)|мы (?:делаем|строим|разрабатываем)|моя цель|меня интересу|разрабатываю|интересуюсь|мой проект))/iu;

export function validatedTurnMemory(message:string,value:unknown):Declaration[] {
  if(!Array.isArray(value)||forSomeone.test(message))return [];
  return value.slice(0,3).flatMap(item=>{
    if(!item||item.subject!=='self'||!['project','goal','interest','correction'].includes(item.kind))return [];
    const quote=clean(item.quote,400),text=clean(item.text,400);
    if(!quote||!text||!message.includes(quote)||!selfMarker.test(quote)||quote.includes('?'))return [];
    return [{kind:item.kind,text:quote,quote,subject:'self'}];
  });
}

export function declaredTurnMemory(message:string,recorded?:unknown):Declaration[] {
  const verified=validatedTurnMemory(message,recorded);
  if(verified.length||forSomeone.test(message))return verified;
  return (message.match(/[^.!?\n]+[.!?]?/gu)??[]).map(s=>s.trim()).filter(s=>s&&!s.endsWith('?')&&
    (selfStatement.test(s)||stopped.test(s)&&selfMarker.test(s))).slice(0,3).map(text=>({
    kind:stopped.test(text)?'correction':/ищу|цель|хочу|want|seeking|looking for|my goal/iu.test(text)?'goal':'interest',subject:'self',text,quote:text,
  }));
}

type ImportedFact={kind:string;text:string;subject?:string;from?:string;to?:string;observedAt?:string;private?:boolean};
type ImportedRow={id:string;provider:string;label:string;url:string;summary:string;projects:{name:string;description:string;url:string}[];facts:ImportedFact[];last_success_at:Date|null};
type SourceContent=Pick<ImportedRow,'summary'|'projects'|'facts'>;
function profileFacts(source:SourceContent,basic=false):ImportedFact[] {
  if(source.facts.length&&!basic)return source.facts;
  return [...source.projects.map(p=>({kind:'project',text:p.description||p.name,subject:p.name})),
    {kind:'profile',text:source.summary}];
}
export function profileFactKey(sourceId:string,item:ImportedFact) {
  return [sourceId,item.kind,clean(item.subject,150),clean(item.text)].join('/');
}
export function sourceMemoryAliases(source:SourceContent,oldId:string,newId:string) {
  const evidence=[...profileFacts(source),...profileFacts(source,true)];
  return new Map(evidence.filter(item=>item.text).map(item=>
    [digest(profileFactKey(oldId,item)),digest(profileFactKey(newId,item))]));
}
type Signal={id:string;kind:string;text:string;date:Date;thread?:string;memory?:Declaration[];title?:string};

async function collect(db:Pool,owner:string,options:Options) {
  const [preferences,sources,turns,signals,overrides,exclusions]=await Promise.all([
    db.query<{goal:string;about:string;goal_updated_at:Date|null;about_updated_at:Date|null}>('SELECT goal,about,goal_updated_at,about_updated_at FROM chat_preferences WHERE owner=$1',[owner]),
    db.query<ImportedRow>('SELECT id,provider,label,url,summary,projects,facts,last_success_at FROM profile_sources WHERE owner=$1 ORDER BY created_at DESC,id',[owner]),
    db.query<Signal>(`WITH visible AS (
      SELECT t.id,t.question AS text,t.thread_id AS thread,t.created_at AS date,t.memory
      FROM turns t JOIN threads h ON h.id=t.thread_id AND h.owner=$1 JOIN briefs b ON b.id=t.brief_id AND b.owner=h.owner
      LEFT JOIN connections c ON c.id=b.connection_id AND c.owner=h.owner WHERE b.connection_id IS NULL OR ${grantActive}
    ) SELECT * FROM (
      (SELECT * FROM visible WHERE memory<>'[]'::jsonb)
      UNION ALL (SELECT * FROM visible WHERE memory='[]'::jsonb ORDER BY date DESC,id DESC LIMIT 500)
    ) chosen ORDER BY date DESC,id DESC`,[owner]),
    db.query<Signal>(`SELECT * FROM (
      (SELECT s.id,CASE WHEN s.upcoming THEN 'upcoming' ELSE 'saved' END AS kind,
        concat_ws(' · ',COALESCE(e.info->>'name',b.title),left(b.answer->>'detail',300)) AS text,s.saved_at AS date
       FROM bookmarks s JOIN briefs b ON b.id=s.brief_id AND b.owner=$1 LEFT JOIN events e ON e.id=s.event_id
       LEFT JOIN connections c ON c.id=b.connection_id AND c.owner=$1 WHERE s.owner=$1 AND (b.connection_id IS NULL OR ${grantActive})
       AND b.answer->>'outcome'='supported' AND COALESCE(s.event_id,b.answer #>> '{event,id}') IS DISTINCT FROM 'beforehi-demo-program'
       ORDER BY s.saved_at DESC LIMIT 200)
      UNION ALL (SELECT j.id,'import',COALESCE(e.info->>'name',b.title),j.created_at FROM work_jobs j
       LEFT JOIN events e ON e.id=j.result->>'event_id' LEFT JOIN briefs b ON b.id::text=j.result->>'brief_id' AND b.owner=$1
       LEFT JOIN connections c ON c.id=j.connection_id AND c.owner=$1 WHERE j.owner=$1 AND j.kind='event' AND j.input ? 'eventUrl'
       AND j.state IN ('done','partial') AND j.result->>'synthetic' IS DISTINCT FROM 'true' AND (j.connection_id IS NULL OR ${grantActive})
       ORDER BY j.created_at DESC LIMIT 200)
      UNION ALL (SELECT m.id,'calendar',m.title,m.starts_at FROM meetings m JOIN connections c ON c.id=m.connection_id AND c.owner=m.owner
       WHERE m.owner=$1 AND m.in_upcoming AND ${grantActive} ORDER BY abs(extract(epoch FROM m.starts_at-now())) LIMIT 200)
      UNION ALL (SELECT n.id,'note',concat_ws(' — ',COALESCE(NULLIF(h.title,''),NULLIF(h.subject,''),n.topic_key),n.text),n.created_at
       FROM topic_notes n JOIN topic_threads x USING(owner,topic_key,topic_kind) JOIN threads h ON h.id=x.thread_id AND h.owner=n.owner
       LEFT JOIN briefs b ON b.id::text=COALESCE(x.context->>'brief_id',h.brief_id::text) AND b.owner=n.owner
       LEFT JOIN meetings m ON m.owner=n.owner AND m.id::text=x.context->>'meeting_id'
       LEFT JOIN connections c ON c.id=COALESCE(m.connection_id,b.connection_id) AND c.owner=n.owner
       WHERE n.owner=$1 AND (x.context->>'meeting_id' IS NULL OR m.id IS NOT NULL)
       AND (COALESCE(m.connection_id,b.connection_id) IS NULL OR ${grantActive}) ORDER BY n.created_at DESC LIMIT 200)
      UNION ALL (SELECT h.id,'marked',concat_ws(' ',CASE WHEN p.topic_kind='person' THEN 'Met' ELSE 'Attended' END,COALESCE(NULLIF(h.title,''),NULLIF(h.subject,''),p.topic_key)),h.created_at
       FROM topic_personal p JOIN topic_threads x USING(owner,topic_key,topic_kind) JOIN threads h ON h.id=x.thread_id AND h.owner=p.owner
       LEFT JOIN briefs b ON b.id::text=COALESCE(x.context->>'brief_id',h.brief_id::text) AND b.owner=p.owner
       LEFT JOIN meetings m ON m.owner=p.owner AND m.id::text=x.context->>'meeting_id'
       LEFT JOIN connections c ON c.id=COALESCE(m.connection_id,b.connection_id) AND c.owner=p.owner
       WHERE p.owner=$1 AND p.marked AND (x.context->>'meeting_id' IS NULL OR m.id IS NOT NULL)
       AND (COALESCE(m.connection_id,b.connection_id) IS NULL OR ${grantActive}) ORDER BY h.created_at DESC LIMIT 200)
      ) s ORDER BY date DESC`,[owner]),
    db.query<{fact_id:string;replacement:string|null}>('SELECT fact_id,replacement FROM memory_overrides WHERE owner=$1',[owner]),
    listProjectExclusions(db,owner),
  ]);
  const filterText=excludedTextFilter(exclusions);
  const edits=new Map(overrides.rows.map(row=>[row.fact_id,row.replacement]));
  const facts:Candidate[]=[];
  function add(key:string,kind:string,value:string,source:string,isPrivate:boolean,weight:number,date?:string,historical=false,checkedAt?:string,sourceId?:string) {
    const id=digest(key),replacement=edits.get(id);
    if(replacement===null)return;
    const text=clean(filterText(replacement??value));
    const confidence:Confidence=replacement||['Your chat','Your goal','Your profile'].includes(source)?'stated':
      kind==='inferred'?'inferred':['upcoming','calendar','note','marked','saved','import'].includes(kind)?'observed':'sourced';
    if(!text)return;
    const fact={id,kind,text,source,private:isPrivate||!!replacement,confidence,weight:replacement?14:weight,date,checkedAt,historical,sourceId};
    facts.push(fact);
    return fact;
  }
  const prefs=preferences.rows[0];
  if(prefs?.goal)add('preferences:goal','goal',prefs.goal,'Your goal',true,16,prefs.goal_updated_at?.toISOString());
  if(prefs?.about)add('preferences:about','about',prefs.about,'Your profile',true,10,prefs.about_updated_at?.toISOString());
  const permittedRepos=!options.basic&&options.includePrivate!==false&&sources.rows.some(s=>s.provider==='github_private')
    ?await allowedPrivateSources(db,owner,options.config??beforehiConfig()):new Set<string>();
  for(const source of sources.rows) {
    if(source.provider==='github_private'&&!permittedRepos.has(source.id))continue;
    const confidential=['github_private','linkedin_archive'].includes(source.provider);
    if(options.basic&&confidential)continue;
    const evidence=profileFacts(visibleSource(source,exclusions,true),options.basic);
    const lastContribution=new Map<string,string>();
    for(const item of evidence){
      if(!item.subject||!item.observedAt||!['contribution','commit','pull_request'].includes(item.kind))continue;
      if(!Number.isFinite(Date.parse(item.observedAt)))continue;
      const key=item.subject.toLowerCase();
      if(Date.parse(item.observedAt)>Date.parse(lastContribution.get(key)??'1970-01-01'))lastContribution.set(key,item.observedAt);
    }
    for(const item of evidence) {
      if(!item.text)continue;
      const subject=clean(item.subject,150),body=clean(item.text);
      const value=subject&&!body.toLowerCase().includes(subject.toLowerCase())?subject+' — '+body:body;
      const when=[item.from,item.to].filter(Boolean).join(' – ');
      const ended=Boolean(item.to&&Number.isFinite(Date.parse(item.to))&&Date.parse(item.to)<Date.now());
      const projectDate=['project','readme','topic'].includes(item.kind)?lastContribution.get(subject.toLowerCase()):undefined;
      const date=item.observedAt??item.to??item.from??projectDate;
      const active=(projectDate||['contribution','commit','pull_request'].includes(item.kind))&&date&&Date.now()-Date.parse(date)<45*86400_000;
      add(profileFactKey(source.id,item),item.kind,value+(when?' ('+when+')':''),source.label,confidential||!!item.private,ended?2:active?11:6,date,ended,source.last_success_at?.toISOString(),source.id);
    }
  }
  const threadLast=new Map<string,string>(),repeat=new Map<string,Set<string>>();
  const retired:Array<{terms:Set<string>;time:number}>=[];
  let goalChangedAt=0;
  for(const turn of turns.rows.reverse()){
    const thread=turn.thread!,records=declaredTurnMemory(turn.text,turn.memory);
    for(const record of records) {
      let text=record.text;
      if(record.kind==='correction'&&/(?:^|\s)(?:этим|это|that|this|it)(?=[\s.,!?]|$)/iu.test(text)&&threadLast.has(thread))
        text+=' ('+threadLast.get(thread)+')';
      const fact=add(turn.id+'/'+record.kind+'/'+record.quote,record.kind,text,'Your chat',true,record.kind==='correction'?18:9,turn.date.toISOString());
      if(!fact)continue;
      if(record.kind==='goal'&&/(?:\b(?:my new goal|my goal now|now I(?:'m| am)? (?:want|look|seek)|instead of)\b|теперь (?:моя цель|я ищу|ищу|я хочу)|новая цель|вместо)/iu.test(record.quote))
        goalChangedAt=Math.max(goalChangedAt,turn.date.getTime());
      if(record.kind==='correction')retired.push({terms:tokens(fact.text),time:turn.date.getTime()});
      else threadLast.set(thread,fact.text);
    }
    if(!records.length&&!forSomeone.test(turn.text)&&!selfMarker.test(turn.text)&&/^(?:найди|подбери|find|show me|recommend)\s/iu.test(turn.text)) {
      for(const topic of extractFacets(turn.text).topics){
        const threads=repeat.get(topic)??new Set<string>();
        threads.add(thread);repeat.set(topic,threads);
      }
    }
  }
  for(const [topic,threads] of repeat)if(threads.size>=2)add('inferred/'+topic,'inferred',topic,'Repeated searches in '+threads.size+' chats',true,2);
  for(const row of signals.rows)add(row.kind+'/'+row.id,row.kind,row.text,({calendar:'Calendar',saved:'Saved',upcoming:'Upcoming',import:'Imported event',note:'Brief note',marked:'Brief status'} as Record<string,string>)[row.kind],true,row.kind==='calendar'?2:4,row.date.toISOString());
  for(const fact of facts){
    if(fact.kind==='correction'||fact.kind==='note'||fact.kind==='marked')continue;
    if(fact.kind==='goal'&&goalChangedAt&&(!fact.date||Date.parse(fact.date)<goalChangedAt))fact.historical=true;
    const words=tokens(fact.text);
    if(retired.some(r=>(!fact.date||Date.parse(fact.date)<=r.time)&&[...r.terms].some(w=>words.has(w))))fact.historical=true;
  }
  return facts;
}

function orderFacts(facts:Candidate[],query:string) {
  const wanted=tokens(query);
  const past=/(?:previous|past|history|used to|раньше|прошл|истори)/iu.test(query);
  const ranked=facts.flatMap(fact=>{
    const matched=[...tokens(fact.text+' '+fact.kind)].filter(x=>wanted.has(x)).length;
    if(!matched&&query&&['note','marked'].includes(fact.kind))return [];
    const days=fact.date?Math.max(0,(Date.now()-Date.parse(fact.date))/86400_000):0;
    const recency=Number.isFinite(days)?1/(1+days/90):0;
    const score=matched*6+fact.weight+recency*2+(fact.historical?(past?6:-18):0);
    return [{fact,score}];
  }).sort((a,b)=>b.score-a.score||a.fact.id.localeCompare(b.fact.id));
  return ranked.map(x=>x.fact);
}

function balancedSourceFacts(ordered:Candidate[],limit:number) {
  const groups=new Map<string,Candidate[]>();
  for(const fact of ordered){
    const key=fact.sourceId??fact.source;
    const group=groups.get(key)??[];
    group.push(fact);
    groups.set(key,group);
  }
  const selected:Candidate[]=[];
  for(let depth=0;selected.length<limit&&(groups.size===1||depth<8);depth++){
    let added=false;
    for(const group of groups.values()){
      const fact=group[depth];
      if(!fact)continue;
      selected.push(fact);
      added=true;
      if(selected.length>=limit)break;
    }
    if(!added)break;
  }
  return selected;
}

export function useOwnProfile(question:string) {
  return !forSomeone.test(question)&&!/(?:without (?:using )?my profile|ignore my (?:profile|interests)|без уч[её]та моих|не учитывай мой профиль)/iu.test(question);
}

export function fullProfileMemoryEnabled(owner:string) {
  const allow=process.env.BEFOREHI_MEMORY_ACCOUNTS?.trim();
  return allow==='*'||(allow?allow.split(',').some(id=>id.trim()===owner):process.env.NODE_ENV!=='production');
}

export async function selectUserContext(db:Pool,owner:string,question:string,options:Options={}) {
  if(!useOwnProfile(question))return {facts:[] as Fact[],summary:'',publicSummary:''};
  const enabled=fullProfileMemoryEnabled(owner);
  const collected=await collect(db,owner,{...options,basic:options.dedicatedProfile?false:!enabled});
  const basicKinds=['about','goal','profile','interest','project','calendar','saved','upcoming','import'];
  const candidates=enabled||options.dedicatedProfile?collected:collected.filter(f=>basicKinds.includes(f.kind));
  const limit=Math.max(1,Math.min(options.allSources?36:40,options.limit??(options.allSources?36:12)));
  const relevant=candidates.filter(f=>(options.includePrivate!==false||!f.private)&&(!options.kinds||options.kinds.includes(f.kind)));
  const ordered=orderFacts(relevant,question);
  // Profile synthesis must not silently drop an otherwise eligible connected
  // source just because another source happened to rank higher. Keep a small,
  // bounded, round-robin slice per source, then use the remaining budget for
  // relevance-ranked evidence.
  const selected=options.allSources?balancedSourceFacts(ordered,limit):ordered.slice(0,limit);
  options.onSources?.([...new Set(selected.flatMap(fact=>fact.sourceId?[fact.sourceId]:[]))]);
  const facts=selected
    .map(({weight,sourceId,...fact}):Fact=>options.dedicatedProfile?{...fact,sourceId}:fact);
  const describe=(fact:Fact)=>(fact.historical?'Past · ':'')+fact.kind+' · '+fact.text+(fact.date?' ['+fact.date.slice(0,10)+']':'');
  return {facts,summary:facts.map(describe).join('\n'),publicSummary:facts.filter(f=>!f.private).map(describe).join('\n')};
}

export async function listMemoryFacts(db:Pool,owner:string,config:BeforehiConfig,query='',offset=0){
  const needle=query.trim().toLocaleLowerCase();
  const rows=orderFacts((await collect(db,owner,{config})).filter(f=>!needle||
    [f.text,f.source,f.kind].some(value=>value.toLocaleLowerCase().includes(needle))),'');
  return {items:rows.slice(offset,offset+30).map(({weight,sourceId,...fact})=>fact),next:rows.length>offset+30?offset+30:null};
}

export async function editMemoryFact(db:Pool,p:Principal,id:string,replacement:string|null,config?:BeforehiConfig){
  if(!/^[a-f0-9]{64}$/u.test(id)||replacement!==null&&(!clean(replacement)||replacement.length>600))throw problem(400,'Invalid memory update.');
  const found=(await collect(db,p.account,{config})).find(f=>f.id===id);
  if(!found)throw problem(404,'This memory is no longer available.');
  await transaction(db,async c=>{
    await lockPrincipal(c,p);
    await c.query(`INSERT INTO memory_overrides(owner,fact_id,replacement) VALUES($1,$2,$3)
      ON CONFLICT(owner,fact_id) DO UPDATE SET replacement=EXCLUDED.replacement`,[p.account,id,replacement===null?null:clean(replacement)]);
    if(found.sourceId||found.kind==='about'||found.kind==='correction')await c.query(`UPDATE source_descriptions SET
      description='',private_ids='{}',status='pending',revision=gen_random_uuid(),attempts=0,run_after=now()
      WHERE owner=$1 AND status<>'manual'`,[p.account]);
  });
}

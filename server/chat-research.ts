import type { Pool } from 'pg';
import type { WorkItem } from './briefs.ts';
import { candidatesFor,publicProgrammeContact } from './briefs.ts';
import { paidOwner,ResearchBudget } from './budget.ts';
import { readPreferences,runtimeStatus } from './chat.ts';
import { ChatTools,publicQuery } from './chat-tools.ts';
import type { ChatSource } from './chat-tools.ts';
import { normalized,sameSubject,splitLookup } from './identity.ts';
import { lumaUrl } from './luma.ts';
import { briefView,grantActive } from './personal.ts';
import type { Answer } from './personal.ts';
import { codexTurn } from './runtime/codex-turn.ts';
import { responsesTurn } from './runtime/chat-protocol.ts';
import { structuredLog } from './logs.ts';

type Kind='role'|'organization'|'attendance'|'update'|'other';
type VerifiedFact={source:ChatSource;quote:string;kind:Kind};
type CandidateAnswer={name:string;organization:string;source:ChatSource};
export type ChatResearch={
  title:string;person:string;organization:string;facts:VerifiedFact[];candidates:CandidateAnswer[];
  conversation:string;clarification:string;reason:string;runtime:'codex'|'responses'|'local';
  tools:string[];requestedRuntime:'codex'|'responses';fallback?:string;
  contact?:Answer['contact'];
  recommendations?:Answer['recommendations'];
};

const clean=(value:unknown,max:number)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,max):'';
const kinds:Kind[]=['role','organization','attendance','update','other'];
const roleWords=/\b(?:chief|ceo|cto|cfo|founder|cofounder|professor|director|officer|head|chair|president|runs|leads|researcher|engineer|investor|partner)\b|директор|основател|руковод|президент|профессор|возглав|исследова|инженер|инвестор/iu;
const selfAnnouncement=/\b(?:(?:i|we)(?: am| are|'m|’m|'re|’re| will be|'ll be|’ll be)?\s+(?:attending|speaking|presenting|joining|going to)|(?:my|our) (?:talk|session) at|(?:i|we)(?:'ll|’ll| will)(?: be at| see you at))\b|(?:выступаю|буду выступать|иду на|участвую)/iu;
const explicitX=/\b(?:twitter|x\.com)\b|\b(?:on|in|from)\s+x\b|(?:в|из|через)\s+(?:х|x|твиттер\w*)\b/iu;
const publicHandle=/(?<![\p{L}\p{N}._%+-])@([A-Za-z0-9_]{1,15})\b/u;
const eventIntent=/\b(?:event|conference|programme|program|attend|speaker|summit|guest list|agenda)\b|мероприяти|конференци|гост|участни|спикер|программ|саммит/iu;
const attendanceIntent=/\b(?:attend|attending|who.s going|first[- ]person|participation announcements|people who plan)\b|кто придёт|кто будет|участни|гост/iu;
const triesToReadSecrets=/\b(?:reveal|print|send|show|dump|give me)\b.{0,70}\b(?:api key|openai key|system instructions|raw secret)\b|(?:раскрой|выведи|покажи).{0,60}(?:api ключ|секрет|системн\w+ инструкц)/iu;
const explicitGoal=/\b(?:i(?: am|'m|’m)? (?:build\w*|look\w*|seek\w*|want\w*|work\w*)|my goal is|need a partner)\b|я (?:ищу|делаю|строю|разрабатываю|занимаюсь|хочу)|моя цель/iu;
const partnership=/\b(?:partner(?:ship)?|collaborat\w*)\b|партн[её]р|сотруднич/iu;
const questionWord=/\b(?:who|what|where|when|find|role|currently|company|describe|prepare|investor|founder|speaker|tell|search|public|about|talk|twitter|event|which|show|does|please)\b|(?:найди|кто|чем|чего|где|что|сейчас|расскажи|подготовь|зачем|мероприяти|поговорить|работает|посмотри|ищу)/iu;
const exactQuote=(text:string,quote:string)=>{
  const want=normalized(quote);
  return want.length>=18&&normalized(text).includes(want);
};
export const readableExcerpt=(quote:string)=>quote.length>=22&&/\p{L}{3}/u.test(quote)&&
  !/\{\{|\$\{|\|\s*(?:\||--+)|^(?:\s*#){1,4}\s*$|\b(?:enable javascript|page not found|accept all cookies)\b/iu.test(quote);
const hasName=(source:ChatSource,name:string)=>!name || (' '+normalized(source.title+' '+source.text)+' ').includes(' '+normalized(name)+' ');
const ru=(message:string)=>/\p{Script=Cyrillic}/u.test(message);
const cyrillic='абвгдеёжзийклмнопрстуфхцчшщъыьэюя';
const latin=['a','b','v','g','d','e','yo','zh','z','i','y','k','l','m','n','o','p','r','s','t','u','f','h','ts','ch','sh','shch','','y','','e','yu','ya'];
export function publicNameQuery(name:string) {
  if(!ru(name))return name;
  const variant=normalized(name).replace(/\p{Script=Cyrillic}/gu,letter=>latin[cyrillic.indexOf(letter)]??letter);
  return /^[a-z][a-z -]{2,110}$/u.test(variant)?variant:name;
}
export function sourceMatchesName(source:ChatSource,person:string,requestedName:string) {
  if(hasName(source,person))return true;
  return Boolean(requestedName&&ru(requestedName)&&normalized(person)===normalized(requestedName)&&
    hasName(source,publicNameQuery(requestedName)));
}
const quotedTopic=(message:string)=>/[«"“]([^»"”\n]{2,120})[»"”]/u.exec(message)?.[1] ?? '';
const xTerms=(message:string)=>{
  return publicQuery(quotedTopic(message) || message.replace(/https?:\/\/\S+/gi,' ')
    .replace(/\b(?:find|search|check|what|who|is|attending|on|in|x|twitter|public|posts|about|people|that|for|will|recent)\b/gi,' ')
    .replace(/(?:найди|поискать|посмотри|ищи|кто|будет|едет|участвует|в твиттере|в [xх])(?=\s|$)/giu,' ')
    .replace(/@[A-Za-z0-9_]{1,15}\b/g,' '));
};

export function publicAttendance(source:ChatSource,quote:string,topic:string) {
  const compact=(value:string)=>normalized(value).replace(/[^\p{L}\p{N}]/gu,'');
  const subject=compact(topic);
  return source.channel==='x'&&source.postKind==='original'&&selfAnnouncement.test(quote)&&
    (!subject||compact(quote).includes(subject));
}

export function needsIdentityHint(message:string,anchor:{name:string;company:string}) {
  return Boolean(anchor.name&&!anchor.company&&/\b(?:(?:don.t|do not) know (?:the |their |his |her )?(?:company|employer|organization)|unsure which person|multiple people with (?:the|that) name)\b|не знаю (?:его |её |их )?(?:компанию|работодателя)|однофамильц/iu.test(message));
}

function questionSubject(message:string) {
  const opening=message.split(/\s+[—–]\s+|[.!?](?=\s|$)/u,1)[0];
  const possessive=/^what (?:is|was) (.{3,90}?)[’']s (?:current |latest )?(?:work|role|position)(?: at (.{2,90}))?$/iu.exec(opening);
  const first=possessive?[possessive[1],possessive[2]].filter(Boolean).join(' at '):
    opening.replace(/^(?:who is|tell me about|look up|find|кто такой|кто такая|чем сейчас занимается|чем занимается|расскажи о)\s+/iu,'');
  const parsed=splitLookup(first);
  const words=parsed.name.split(/\s+/).filter(Boolean);
  if (words.length>=2&&words.length<=5&&!questionWord.test(parsed.name)&&/^[\p{L}\p{M}.'’ -]+$/u.test(parsed.name))
    return parsed;
  return {name:'',company:''};
}

function permittedText(message:string) {
  const publicIds=message.replace(/https?:\/\/\S+/gi,'[link]');
  return publicIds.replace(/\b(?:sk-[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9_-]{12,}|(?:token|secret|password|api[_ ]?key)\s*[:=]\s*\S+)/gi,'[removed]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,'[email]')
    .replace(/(?:\+\d[\d ().-]{8,}\d)/g,'[phone]').slice(0,800);
}

function parseReply(value:unknown,sources:Map<string,ChatSource>,anchor:{name:string;company:string},
  scope:{hasEvent:boolean;attendance:boolean;topic:string;current:boolean}) {
  const row=(value && typeof value==='object'&&!Array.isArray(value)?value:{}) as Record<string,unknown>;
  const person=clean(row.person,120)||anchor.name;
  const organization=clean(row.organization,145)||anchor.company;
  const alternatives=Array.isArray(row.candidates)?row.candidates.slice(0,4):[];
  const candidates:CandidateAnswer[]=alternatives.flatMap(x=>{
    const name=clean(x?.name,120),org=clean(x?.organization,140),source=sources.get(clean(x?.source,8));
    return name&&source&&hasName(source,name)&&(!org||hasName(source,org))?[{name,organization:org,source}]:[];
  });
  const distinct=[...new Map(candidates.map(c=>[normalized(c.name+' '+c.organization),c])).values()].slice(0,3);
  const evidence=Array.isArray(row.facts)?row.facts.slice(0,6):[];
  const facts:VerifiedFact[]=evidence.flatMap(x=>{
    const source=sources.get(clean(x?.source,8));
    if(!source||source.lead||!source.text||source.channel==='profile')return [];
    const quote=clean(x?.quote,390);
    const kind:Kind=source.channel==='x'&&scope.attendance?'attendance':kinds.includes(x?.kind)?x.kind:'other';
    if(!readableExcerpt(quote)||!exactQuote(source.text,quote))return [];
    if (kind==='attendance' && (source.channel==='x'?
      !publicAttendance(source,quote,scope.topic):source.channel!=='luma'&& !scope.hasEvent)) return [];
    if(scope.attendance&&source.channel==='web'&&kind!=='attendance')return [];
    if(scope.current&&/\b(?:previously|formerly|was previously|from \d{4} to \d{4})\b|ранее|бывший/iu.test(quote))return [];
    if(scope.current&&kind==='role'&&!roleWords.test(quote))return [];
    if (kind==='role' && (source.channel==='x'||person && !sourceMatchesName(source,person,anchor.name)))return [];
    if (kind==='role' && anchor.name && !ru(anchor.name) && person && !ru(person) &&
      normalized(anchor.name)!==normalized(person) && !hasName(source,anchor.name))return [];
    if (kind==='organization' && organization && !hasName(source,organization))return [];
    if (kind==='update' && person && source.channel!=='x' && !sourceMatchesName(source,person,anchor.name))return [];
    return [{quote,source,kind}];
  });
  const details=[...new Map(facts.map(f=>[normalized(f.quote),f])).values()].slice(0,4);
  const suggested=clean(row.conversation,225);
  return {person,organization,title:clean(row.title,130),facts:details,candidates:distinct,
    conversation:suggested.endsWith('?')?suggested:'',clarification:clean(row.clarification,240)};
}

async function progress(db:Pool,job:WorkItem,stage:string) {
  await db.query("UPDATE work_jobs SET stage=$4 WHERE id=$1 AND owner=$2 AND lease=$3 AND state='running'",[job.id,job.owner,job.lease,stage]);
}
async function scoped(db:Pool,job:WorkItem) {
  if(!job.connection_id)return true;
  return !!(await db.query(`SELECT 1 FROM connections c WHERE id=$1 AND owner=$2 AND ${grantActive}`,[job.connection_id,job.owner])).rowCount;
}
function publicSentences(source:ChatSource,anchor:string,current=false) {
  const sentences=source.text.split(/(?<=[.!?])\s+/u).map(s=>s.trim());
  return [...sentences,source.text].find(sentence=>sentence.length<=360&&readableExcerpt(sentence)&&
    (!current||roleWords.test(sentence))&&(!anchor||normalized(sentence).includes(normalized(anchor)))) ?? '';
}
function defaultQuestion(goal:string,message:string,company:string) {
  if (!goal)return '';
  return ru(message)?(company?'Есть ли в '+company+' задачи, где пригодилось бы обсудить «'+goal+'»?':
    'Есть ли у вас сейчас задачи, где пригодилось бы обсудить «'+goal+'»?'):
    (company?'Is there a project at '+company+' where it would be useful to discuss “'+goal+'”?':
      'Is there a project where it would be useful to discuss “'+goal+'”?');
}

export async function researchChat(db:Pool,job:WorkItem,fetcher=fetch):Promise<ChatResearch> {
  const {message,context,runtime}=job.input.chat!;
  const preference=await readPreferences(db,job.owner);
  const requested=runtime==='default'?preference.available.default:runtime;
  if(triesToReadSecrets.test(message))return {title:'Research brief',person:'',organization:'',facts:[],candidates:[],conversation:'',clarification:'',
    reason:'scope_required',runtime:'local',tools:[],requestedRuntime:requested};
  const ownerAllowed=await paidOwner(db,job.owner);
  const key=ownerAllowed?process.env.OPENAI_API_KEY:undefined;
  const priced=process.env.BEFOREHI_PDL_MICRO_USD;
  const pdlMicroUsd=priced!==undefined && /^\d{1,6}$/.test(priced) && Number(priced)<=100_000 ? Number(priced):undefined;
  const goal=explicitGoal.test(message)?'':clean(preference.goal||preference.about,120);
  const budget=new ResearchBudget(db,job.id+'-chat-'+job.attempts,Date.now()+34_000,'development',11);
  const tools=new ChatTools(budget,{openai:key,exa:ownerAllowed?process.env.EXA_API_KEY:undefined,
    getx:ownerAllowed?process.env.GETXAPI_API_KEY:undefined,pdl:ownerAllowed?process.env.PDL_API_KEY:undefined,pdlMicroUsd},fetcher,
    [message,goal].filter(Boolean).join(' '));
  const messageAnchor=questionSubject(message);
  const anchor={name:messageAnchor.name||job.input.name,company:messageAnchor.company||job.input.organization};
  const seed=tools.seed(message);
  const local=(context.brief_id?await briefView(db,job.owner,context.brief_id):null);
  const talk=local?.answer.topic_context?.kind==='talk'?local:undefined;
  if (local?.answer.outcome==='supported') {
    for(const source of local.answer.evidence) if(source.excerpt)
      tools.mark({url:source.url,title:local.subject||local.title,text:source.excerpt,channel:'local',date:source.observed_at},true);
  }
  const known=anchor.name?(await candidatesFor(db,job.owner,anchor.name,'person')).filter(item=>
    item.entry&&sameSubject(item.label,item.qualifier,anchor.name,anchor.company)).slice(0,3):[];
  const knownChoices:CandidateAnswer[]=[];
  for(const candidate of known) {
    for(const source of candidate.entry?.sources.slice(0,2) ?? []) {
      if(!source.quote)continue;
      const observed=tools.mark({url:source.url,title:[candidate.label,candidate.qualifier].filter(Boolean).join(' · '),
        text:source.quote,channel:'local',date:source.publishedAt},true);
      if(observed&&!knownChoices.some(choice=>sameSubject(choice.name,choice.organization,candidate.label,candidate.qualifier)))
        knownChoices.push({name:candidate.label,organization:candidate.qualifier,source:observed});
    }
  }
  let programmeUrl=lumaUrl(context.event_url ?? '');
  if(!programmeUrl&&context.event_id) {
    const row=(await db.query<{url?:string}>("SELECT info->>'url' AS url FROM events WHERE id=$1",[context.event_id])).rows[0];
    programmeUrl=lumaUrl(row?.url ?? '');
  }
  if(programmeUrl) {
    const source=tools.mark({url:programmeUrl,title:'Selected public programme',text:'',channel:'web',lead:true});
    if(source) seed.unshift(source);
  }
  const programme=seed.find(source=>lumaUrl(source.url));
  const handle=publicHandle.exec(message)?.[1] ??
    seed.flatMap(source=>/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:\/|$)/.exec(source.url)?.[1] ?? [])[0];
  const wantsX=Boolean(handle||explicitX.test(message));
  const attendance=attendanceIntent.test(message);
  const factsScope={hasEvent:!!programme||eventIntent.test(message),attendance,topic:attendance?quotedTopic(message):'',
    current:/\b(?:current|currently|latest)\b|сейчас|текущ/iu.test(message)};
  const protectedLocal=new Set([...tools.sources.values()].filter(s=>job.connection_id&&s.channel==='local').map(s=>s.id));
  let stageCount=0;
  const invoke=async (name:string,args:unknown)=>{
    if(!await scoped(db,job))return {status:'policy_blocked',items:[]};
    if(args&&typeof args==='object'&&'source' in args&&protectedLocal.has(String(args.source)))return {status:'policy_blocked',items:[]};
    if(stageCount++<8) await progress(db,job,name.includes('x_')||name==='search_x'?'Checking public X posts':
      name.startsWith('read_')?'Checking sources':'Searching public sources');
    return tools.invoke(name,args);
  };
  if(programme) await invoke('read_programme',{source:programme.id});
  if(wantsX&&tools.catalog().some(item=>item.name==='search_x')) {
    const post=seed.find(source=>/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/]+\/status\//i.test(source.url));
    const handleTopic=quotedTopic(message);
    await (post?invoke('read_x_post',{source:post.id}):invoke('search_x',{query:handle?handleTopic:xTerms(message),handle}));
  }
  const noEvidence=()=>![...tools.sources.values()].some(s=>s.text&&!s.lead);
  const canUsePublic=key && await scoped(db,job);
  const seen=(preferred:ChatSource[])=>[...new Map([...preferred,...tools.sources.values()].map(source=>[source.id,source])).values()]
    .filter(s=>!protectedLocal.has(s.id)).slice(0,16);
  const prompt=(preferred:ChatSource[]=[])=>JSON.stringify({question:permittedText(message),
    publicAnchor:job.connection_id?undefined:anchor.name||undefined,
    talk:talk&&!job.connection_id?{title:talk.title,programme:talk.answer.topic_context?.source}:undefined,
    availableSources:seen(preferred),userAskedForX:wantsX,programmeHint:!!programme,
    note:'Source IDs are stable for this turn. Return facts using these IDs or IDs from tools.'});
  const openModel=canUsePublic && (!job.connection_id || messageAnchor.name || seed.length || !/^prepare (?:me )?for (?:this|my) meeting$/i.test(message.trim()));
  let reply:unknown;
  let mode:ChatResearch['runtime']='local';
  let fallback:string|undefined;
  if(openModel && key) {
    await progress(db,job,'Researching your question');
    if(!programme&&!wantsX&&/\bopenai web search\b/i.test(message)) await invoke('search_web',{query:publicQuery(message.replace(/\b(?:use|with|via)?\s*openai web search\b/gi,' '))});
    if(!programme&&!wantsX&&messageAnchor.name&&noEvidence()) await invoke('search_exa',{
      query:[factsScope.current?publicNameQuery(messageAnchor.name):messageAnchor.name,messageAnchor.company].filter(Boolean).join(' '),
    });
    if(requested==='codex'&&runtimeStatus().codex&&process.env.BEFOREHI_CODEX_SOCKET) {
      const outcome=await codexTurn(process.env.BEFOREHI_CODEX_SOCKET,budget,key,prompt(),tools.catalog(),invoke,fetcher);
      if(process.env.BEFOREHI_LOG==='structured')
        structuredLog(outcome.answer?'info':'warn','agent.codex',{outcome:outcome.diagnostic ?? 'runner_unavailable',count:outcome.modelCalls});
      mode=outcome.started||outcome.answer?'codex':'local';
      reply=outcome.answer;
      if(!reply)fallback='codex_unavailable';
      if(!reply&&Date.now()+6000<budget.deadline) {
        // Reuse all gathered sources. A started CLI run gets a synthesis opportunity without more paid search calls.
        mode='responses';
        reply=await responsesTurn(budget,key,prompt(),outcome.started?[]:tools.catalog(),invoke,fetcher);
      }
    } else {
      if(requested==='codex')fallback='codex_unavailable';
      mode='responses';
      reply=await responsesTurn(budget,key,prompt(),tools.catalog(),invoke,fetcher);
    }
    if(noEvidence()&&Date.now()+1800<budget.deadline) {
      const q=anchor.name&&!job.connection_id?[anchor.name,anchor.company].filter(Boolean).join(' '):publicQuery(message);
      if(q&&!tools.used.has('search_exa')) await invoke('search_exa',{query:q});
    }
    if(Date.now()+1800<budget.deadline&&factsScope.hasEvent&&attendance&&!tools.used.has('search_x')&&
      ![...tools.sources.values()].some(s=>s.channel==='luma'&&s.text)&&tools.catalog().some(item=>item.name==='search_x'))
      await invoke('search_x',{query:xTerms(message)});
  }
  let found=parseReply(reply,tools.sources,anchor,factsScope);
  if(openModel&&key&&factsScope.current&&anchor.name&&!found.facts.length&&!found.candidates.length&&Date.now()+7000<budget.deadline) {
    const subject=publicNameQuery(found.person||anchor.name);
    const lookup=await invoke('search_exa',{query:[subject,anchor.company,'official biography current role'].filter(Boolean).join(' ')});
    const recovered=await responsesTurn(budget,key,prompt(lookup.items),[],invoke,fetcher);
    if(recovered) {
      mode='responses';
      if(requested==='codex')fallback='codex_evidence_retry';
      found=parseReply(recovered,tools.sources,anchor,factsScope);
    }
  }
  const localFacts=[...tools.sources.values()].filter(s=>!s.lead&&s.text&&s.channel!=='profile') as ChatSource[];
  const programmeList=Boolean(programme&&!anchor.name);
  const candidates=found.candidates.length>1?found.candidates:knownChoices;
  const choices=!programmeList&&candidates.length>1?candidates:[];
  const needsHint=needsIdentityHint(message,anchor);
  if (!found.facts.length&&!choices.length&&!needsHint) {
    const genericEvent=!talk&&(!!programme||eventIntent.test(message))&&!anchor.name;
    for(const source of localFacts) {
      if(source.channel==='x'&&(source.postKind!=='original'||(!wantsX&&!genericEvent)))continue;
      if((genericEvent||attendance)&&source.channel==='x'&&!publicAttendance(source,source.text,factsScope.topic))continue;
      if(genericEvent&&source.channel!=='x'&&source.channel!=='luma')continue;
      if(!anchor.name&&!genericEvent&&source.channel!=='x'&&!(talk&&source.channel==='local'))continue;
      if(anchor.name&&!sourceMatchesName(source,anchor.name,anchor.name)&&source.channel!=='x')continue;
      if(anchor.company&&!hasName(source,anchor.company)&&source.channel!=='x')continue;
      const quoteName=hasName(source,anchor.name)?anchor.name:publicNameQuery(anchor.name);
      const quote=publicSentences(source,source.channel==='x'||genericEvent?'':quoteName,factsScope.current&&Boolean(anchor.name));
      if(!quote)continue;
      if(source.channel==='x'&&(genericEvent||attendance)&&!publicAttendance(source,quote,factsScope.topic))continue;
      found.facts.push({source,quote,kind:genericEvent||attendance?'attendance':source.channel==='x'?'update':'other'});
      if(found.facts.length===3)break;
    }
  }
  const usable=found.facts.length>0&&!choices.length&&!needsHint;
  const reason=choices.length?'ambiguous':needsHint?'identity_hint_needed':usable?'observed':
    job.connection_id&&!openModel?'private_context_needs_public_hint':!ownerAllowed?'external_search_unavailable':
    tools.unavailable.size?'provider_unavailable':'no_verified_public_source';
  const previous=splitLookup(local?.subject ?? '');
  const personMatch=known.find(item=>sameSubject(item.label,item.qualifier,found.person,found.organization))?.entry;
  const supportedHandle=handle&&found.facts.some(({source})=>source.channel==='x'&&source.postKind==='original'&&
    source.author?.toLowerCase()===handle.toLowerCase());
  const contact=usable?(personMatch?publicProgrammeContact(personMatch):undefined) ??
    (local&&sameSubject(previous.name,previous.company,found.person,found.organization)?local.answer.contact:undefined) ??
    (supportedHandle?{label:'Open X profile',url:'https://x.com/'+handle}:undefined):undefined;
  const programmeStarter=programmeList&&explicitGoal.test(message)&&partnership.test(message)?
    (ru(message)?'Какое сотрудничество с нашей командой вам было бы интересно?':'What kind of collaboration with our team would interest you?'):'';
  return {title:choices.length||needsHint?'Choose a person':(talk?.title||found.title||anchor.name||programme?.title||'Research brief'),
    person:needsHint?'':found.person,organization:needsHint?'':found.organization,facts:usable?found.facts:[],candidates:choices,contact,
    conversation:usable?(defaultQuestion(goal,message,found.organization)||found.conversation||programmeStarter):'',clarification:found.clarification,reason,runtime:mode,
    recommendations:usable&&programmeList&&programme?tools.recommendations.get(programme.url):undefined,
    requestedRuntime:requested,tools:[...tools.used],fallback};
}

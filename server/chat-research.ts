import type { Pool } from 'pg';
import type { WorkItem } from './briefs.ts';
import { candidatesFor,publicProgrammeContact } from './briefs.ts';
import { paidOwner,ResearchBudget } from './budget.ts';
import { readPreferences,runtimeStatus } from './chat.ts';
import { maxAttachmentLength } from './chat-attachments.ts';
import { ChatTools,eventSearchTool,upcomingTool,publicQuery } from './chat-tools.ts';
import type { ChatSource } from './chat-tools.ts';
import { normalized,sameSubject,splitLookup } from './identity.ts';
import { lumaUrl } from './luma.ts';
import { combineEventListings,eventDiscoveryQueries,eventDiscoveryRequest,eventInQuestion,eventSearchRequestsFromTool,
  matchEventDiscovery,matchEventTitle,matchesEventEdition,resolveEventSource,sameEventListing } from './event-search.ts';
import type { EventDiscoveryRequest } from './event-search.ts';
import { eventPageUrl,eventSource } from './event-links.ts';
import { eventFitReason, eventReasonTopics, rankEventSearch } from './event-relevance.ts';
import { briefView,grantActive,threadBrief } from './personal.ts';
import type { Answer,Evidence } from './personal.ts';
import { codexTurn } from './runtime/codex-turn.ts';
import { eventSearchComment,responsesTurn,summarizePeople } from './runtime/chat-protocol.ts';
import { structuredLog } from './logs.ts';
import { followupIntent,followupIntents,selectFollowups } from './chat-followups.ts';
import type { ChatReply,Followup,FollowupIntent } from './chat-followups.ts';
import type { EventInfo } from './types.ts';
import { generatedChatTitle,permittedChatText as permittedText } from './chat-title.ts';
import { accountReferences,answerEventLogistics,eventMetadata,eventPosition,personFromBrief,refersToEvent,refersToPast,refersToPerson,validTimezone } from './chat-context.ts';
import type { ChatPerson } from './chat-context.ts';
import { selectUserContext, useOwnProfile, validatedTurnMemory } from './user-memory.ts';
import type { BeforehiConfig } from './config.ts';
import { resolveUpcoming,upcomingSummary,type UpcomingResult,type UpcomingChoices } from './chat-upcoming.ts';
import { selectedLumaMeeting } from './calendar.ts';

type Kind='role'|'organization'|'attendance'|'update'|'other';
type VerifiedFact={source:ChatSource;quote:string;kind:Kind;evidence?:Evidence};
type CandidateAnswer={name:string;organization:string;source:ChatSource};
type ReplyDraft=Omit<ChatReply,'evidence_ids'> & {sources:string[]};
type EventSearchResult={reason:string;search:NonNullable<ChatResearch['eventSearch']>;sources:Map<string,ChatSource>};
type SearchCoverage={city:string;status:'found'|'no_match'|'unavailable';count:number};
export type ChatResearch={
  title:string;person:string;organization:string;facts:VerifiedFact[];candidates:CandidateAnswer[];
  conversation:string;clarification:string;reason:string;runtime:'codex'|'responses'|'local';
  tools:string[];requestedRuntime:'codex'|'responses';fallback?:string;
  contact?:Answer['contact'];
  why?:string;
  recommendations?:Answer['recommendations'];
  people?:{name:string;organization:string;role:string;source:ChatSource}[];
  event?:Answer['event'];
  threadTitle?:string;
  eventSearch?:{from:string;through:string;events:Array<{event:EventInfo;description:string;recommendations:Answer['recommendations'];why?:string}>;
    links:NonNullable<Answer['event_links']>;coverage?:SearchCoverage[];comment?:string};
  eventChoices?:Answer['event_choices'];
  upcomingChoices?:UpcomingChoices;
  focus?:{event?:EventInfo;person?:Omit<ChatPerson,'brief_id'>&{brief_id?:string}};
  reply?:ReplyDraft[];
  followups?:Followup[];
  covered?:FollowupIntent[];
  intent?:FollowupIntent;
  establishesSubject?:boolean;
  memory?:Array<{kind:'project'|'goal'|'interest'|'correction';subject:'self';text:string;quote:string}>;
};

const clean=(value:unknown,max:number)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,max):'';
function clarifyingQuestion(value:unknown) {
  const text=clean(value,240);
  return text.includes('?')&&!/[<>]/u.test(text)&&permittedText(text)===text?text:'';
}
const kinds:Kind[]=['role','organization','attendance','update','other'];
const roleWords=/\b(?:chief|ceo|cto|cfo|founder|cofounder|professor|director|officer|head|chair|president|runs|leads|researcher|engineer|investor|partner)\b|директор|основател|руковод|президент|профессор|возглав|исследова|инженер|инвестор/iu;
const selfAnnouncement=/\b(?:(?:i|we)(?: am| are|'m|’m|'re|’re| will be|'ll be|’ll be)?\s+(?:attending|speaking|presenting|joining|going to)|(?:my|our) (?:talk|session) at|(?:i|we)(?:'ll|’ll| will)(?: be at| see you at))\b|(?:выступаю|буду выступать|иду на|участвую)/iu;
const explicitX=/\b(?:twitter|x\.com)\b|\b(?:on|in|from)\s+x\b|(?<!\p{L})(?:твиттер\p{L}*|(?:в|из|через)\s+[хx])(?!\p{L})/iu;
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
  const advice=/^what (?:should|could|can) (?:i|we) ask (.{3,90}?)\?*$/iu.exec(opening);
  const workplace=/^where (?:does|did) (.{3,90}?) work(?: now)?$/iu.exec(opening);
  const withoutIntro=opening.replace(/^(?:who is|tell me about|look up|find|кто такой|кто такая|чем сейчас занимается|чем занимается|где сейчас работает|расскажи о)\s+/iu,'');
  if(!advice&&!workplace&&!possessive&&opening===withoutIntro&&followupIntent(message))return {name:'',company:''};
  const first=advice?.[1] ?? workplace?.[1] ?? (possessive?[possessive[1],possessive[2]].filter(Boolean).join(' at '):
    withoutIntro);
  const parsed=splitLookup(first);
  const words=parsed.name.split(/\s+/).filter(Boolean);
  if (words.length>=2&&words.length<=5&&!questionWord.test(parsed.name)&&
    !/^(?:the|my|their|this|that|our|его|её|их|этот|этого|эту)\s/iu.test(parsed.name)&&/^[\p{L}\p{M}.'’ -]+$/u.test(parsed.name))
    return parsed;
  return {name:'',company:''};
}

async function conversationContext(db:Pool,job:WorkItem) {
  if(!job.input.thread_id||job.input.topic_overview)return {questions:[],covered:[],recent:[]};
  const {rows}=await db.query<{question:string;id:string;covered:FollowupIntent[]|null;starter:boolean;outcome:string;private_source:boolean;has_list:boolean;has_focus:boolean}>(`
    SELECT t.question,b.id,b.answer->'covered' AS covered,(NULLIF(b.answer->>'conversation','') IS NOT NULL) AS starter,
      b.answer->>'outcome' AS outcome,b.connection_id IS NOT NULL AS private_source,
      jsonb_typeof(b.answer->'events')='array' AND b.answer->'events'<>'[]'::jsonb AS has_list,
      b.answer ? 'focus' OR jsonb_typeof(b.answer->'event')='object' AS has_focus FROM turns t JOIN threads h ON h.id=t.thread_id
    JOIN briefs b ON b.id=t.brief_id AND b.owner=h.owner LEFT JOIN connections c ON c.id=b.connection_id
    WHERE h.owner=$1 AND h.id=$2 AND (b.connection_id IS NULL OR (c.owner=h.owner AND ${grantActive}))
    AND (b.answer->'missing' ? 'topic_discussion') IS DISTINCT FROM true
    ORDER BY t.created_at DESC,t.id DESC`,[job.owner,job.input.thread_id]);
  const covered=rows.flatMap(row=>row.outcome!=='supported'?[]:row.covered ?? [
    ...(row.starter?['conversation' as const]:[]),followupIntent(row.question),
  ].filter((item):item is FollowupIntent=>Boolean(item)));
  const selected=[...new Set([...rows.slice(0,6),...rows.filter(row=>!row.private_source&&row.has_list).slice(0,1),
    ...rows.filter(row=>!row.private_source&&row.has_focus).slice(0,2)])];
  const recent=(await Promise.all(rows.filter(row=>selected.includes(row)).reverse().map(async row=>({
    question:row.question,privateSource:row.private_source,brief:await briefView(db,job.owner,row.id),
  })))).filter(({brief})=>brief.answer.outcome!=='unavailable'&&!brief.answer.missing.includes('evidence'));
  return {questions:rows.map(row=>row.question),covered:[...new Set(covered)],recent};
}

async function overviewContext(db:Pool,job:WorkItem) {
  if(!job.input.thread_id||job.input.topic_overview)return;
  const row=(await db.query<{id:string}>(`
    SELECT j.result->>'brief_id' AS id FROM topic_threads x JOIN work_jobs j ON j.id=x.overview_job_id AND j.owner=x.owner
    WHERE x.owner=$1 AND x.thread_id=$2 AND j.state IN ('done','partial') AND j.result ? 'brief_id'`,
  [job.owner,job.input.thread_id])).rows[0];
  return row?briefView(db,job.owner,row.id):undefined;
}

const timeTokens=(value:string)=>[...value.matchAll(/(?<!\d)(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b|(?<!\d)([01]?\d|2[0-3]):([0-5]\d)\b/gi)]
  .map(match=>match[4]?Number(match[4])*60+Number(match[5]):(Number(match[1])%12+(match[3][0].toLowerCase()==='p'?12:0))*60+Number(match[2]??0));

function replyDrafts(value:unknown,facts:VerifiedFact[],question:string,sources:Map<string,ChatSource>,quoted:boolean) {
  if(!Array.isArray(value))return [];
  return value.slice(0,4).flatMap((item):ReplyDraft[]=>{
    const plain=typeof item?.text==='string'?item.text.replace(/\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/gi,'$1'):'';
    const text=clean(plain,460);
    if(!text||!['fact','advice','clarification','unconfirmed','discussion'].includes(item?.kind)||/[<>]/iu.test(text)||permittedText(text)!==text||
      /^(?:i|we) (?:am|are|build|work|lead|create)|^(?:я|мы) (?:работа|дела|созда)/iu.test(text))return [];
    const references=Array.isArray(item.sources)?item.sources.slice(0,4):[];
    if(item.kind==='discussion')return quoted&&!references.length?[{text,kind:'discussion',sources:[]}]:[];
    const used=facts.filter(fact=>references.includes(fact.source.id));
    if(item.kind==='clarification'||item.kind==='unconfirmed') {
      const valid=item.kind==='clarification'?text.includes('?'):
        /не (?:наш|удал|подтвер[дж]|указ|смог)|нет (?:публич|подтверж)|пока не|недостаточ|couldn.t (?:find|confirm|verify)|could not (?:find|confirm|verify)|not (?:confirmed|verified)|can.t (?:confirm|verify)|no (?:public |verified )?(?:evidence|confirmation)/iu.test(text);
      return valid?[{text,kind:item.kind,sources:[...new Set(used.map(fact=>fact.source.id))]}]:[];
    }
    if(!used.length||references.some((id:unknown)=>typeof id!=='string'||
      !used.some(fact=>fact.source.url===sources.get(id)?.url)))return [];
    const sourceText=used.map(fact=>fact.source.text).join(' ');
    const sourceTimes=timeTokens(sourceText);
    const arrival=/(?:\bif you arrive at|если (?:ты |вы )?прид[её]шь? в|если (?:ты |вы )?приед[её]шь? в)\s+(\d{1,2}:\d{2})/iu.exec(text)?.[1];
    const arrivalTime=arrival?timeTokens(arrival)[0]:undefined;
    const sameArrival=arrivalTime!==undefined&&timeTokens(question).includes(arrivalTime);
    const spare=sameArrival&&/(\d{1,3})\s+(?:minutes? to spare|minutes? early|минут\p{L}* (?:запас|до начала))/iu.exec(text)?.[1];
    const numbers=(sameArrival&&arrival?text.replace(arrival,''):text).match(/\b\d{2,}(?:[.,:]\d+)?\b/g)??[];
    if(item.kind==='fact'&&numbers.some(number=>!sourceText.includes(number)&&
      !timeTokens(number).some(clock=>sourceTimes.includes(clock))&&
      !(number===spare&&sameArrival&&sourceTimes.some(clock=>clock-arrivalTime===Number(number)))))return [];
    return [{text,kind:item.kind,sources:[...new Set(used.map(fact=>fact.source.id))]}];
  });
}

function draftFollowups(value:unknown) {
  if(!Array.isArray(value))return [];
  return value.slice(0,3).flatMap((item):Followup[]=>typeof item?.text==='string'&&followupIntents.includes(item.intent)
    ?[{text:item.text,intent:item.intent}]:[]);
}

function parseReply(value:unknown,sources:Map<string,ChatSource>,anchor:{name:string;company:string},question:string,
  scope:{hasEvent:boolean;attendance:boolean;topic:string;current:boolean},quoted:boolean) {
  const row=(value && typeof value==='object'&&!Array.isArray(value)?value:{}) as Record<string,unknown>;
  const roster=scope.hasEvent&&!anchor.name&&/\b(?:jury|judges|who (?:is|will be) speaking|which speakers)\b|кто в жюри|кто (?:будет )?выступа|какие спикеры/iu.test(question);
  const person=roster?'':clean(row.person,120)||anchor.name;
  const organization=roster?'':clean(row.organization,145)||anchor.company;
  const alternatives=Array.isArray(row.candidates)?row.candidates.slice(0,4):[];
  const candidates:CandidateAnswer[]=alternatives.flatMap(x=>{
    const name=clean(x?.name,120),org=clean(x?.organization,140),source=sources.get(clean(x?.source,8));
    return name&&source&&hasName(source,name)&&(!org||hasName(source,org))?[{name,organization:org,source}]:[];
  });
  const distinct=[...new Map(candidates.map(c=>[normalized(c.name+' '+c.organization),c])).values()].slice(0,3);
  const evidence=Array.isArray(row.facts)?row.facts.slice(0,6):[];
  const facts:VerifiedFact[]=evidence.flatMap(x=>{
    const source=sources.get(clean(x?.source,8));
    if(!source||source.lead||!source.text||source.channel==='profile'||scope.current&&source.channel==='local')return [];
    const quote=clean(x?.quote,390);
    const kind:Kind=kinds.includes(x?.kind)?x.kind:'other';
    const availability=kind==='other'&&eventPageUrl(source.url)&&
      /^(?:sold out|waitlist only|registration closed)$/iu.test(quote)&&
      (' '+normalized(source.text)+' ').includes(' '+normalized(quote)+' ');
    if(!availability&&(!readableExcerpt(quote)||!exactQuote(source.text,quote)))return [];
    if (kind==='attendance' && (source.channel==='x'?
      !publicAttendance(source,quote,scope.topic):source.channel!=='luma'&& !scope.hasEvent)) return [];
    if(scope.current&&/\b(?:previously|formerly|was previously|from \d{4} to \d{4})\b|ранее|бывший/iu.test(quote))return [];
    if(scope.current&&kind==='role'&&!roleWords.test(quote))return [];
    if(anchor.name&&!scope.hasEvent&&kind==='other'&&source.channel!=='x'&&!sourceMatchesName(source,anchor.name,anchor.name))return [];
    if (kind==='role' && (source.channel==='x'||person && !sourceMatchesName(source,person,anchor.name)))return [];
    if (kind==='role' && anchor.name && !ru(anchor.name) && person && !ru(person) &&
      normalized(anchor.name)!==normalized(person) && !hasName(source,anchor.name))return [];
    if (kind==='organization' && organization && !hasName(source,organization))return [];
    if (kind==='update' && person && source.channel!=='x' && !sourceMatchesName(source,person,anchor.name))return [];
    return [{quote,source,kind}];
  });
  const details=[...new Map(facts.map(f=>[f.source.id+' '+normalized(f.quote),f])).values()];
  const people:NonNullable<ChatResearch['people']>=[];
  for(const item of Array.isArray(row.people)?row.people:[]) {
    const name=clean(item?.name,100), role=clean(item?.role,120), organization=clean(item?.organization,140);
    if(!name||name.split(/\s+/u).length<2||/[<>]/u.test(name+role+organization)||permittedText(name)!==name||permittedText(role)!==role)continue;
    const namedFacts=details.filter(f=>['role','organization','attendance','other'].includes(f.kind)&&
      (' '+normalized(f.quote)+' ').includes(' '+normalized(name)+' '));
    // The model can cite an official bio for the card and use a different
    // announcement for the exact quote about the same person and organization.
    const fact=namedFacts.find(f=>f.source.id===item?.source) ??
      namedFacts.find(f=>organization&&hasName(f.source,organization)&&f.kind==='role');
    if(!fact||people.some(p=>normalized(p.name)===normalized(name)))continue;
    const verifiedRole=role&&(' '+normalized(fact.quote)+' ').includes(' '+normalized(role)+' ')?role:'';
    people.push({name,role:verifiedRole,organization:organization&&permittedText(organization)===organization&&hasName(fact.source,organization)?organization:'',source:fact.source});
    if(people.length===3)break;
  }
  const suggested=clean(row.conversation,225);
  const explanation=(row.why&&typeof row.why==='object'?row.why:{}) as {text?:unknown;source?:unknown};
  const why=clean(explanation.text,220);
  const memory=validatedTurnMemory(question,row.memory);
  return {person,organization,title:clean(row.title,130),facts:details,people,candidates:distinct,memory,
    threadTitle:generatedChatTitle(row.chat_title),
    conversation:suggested.endsWith('?')?suggested:'',
    why:why&&permittedText(why)===why&&!/[<>]/u.test(why)&&details.some(fact=>fact.source.id===explanation.source)?why:undefined,
    clarification:clarifyingQuestion(row.clarification),
    reply:replyDrafts(row.reply,details,question,sources,quoted),followups:draftFollowups(row.followups),
    covered:followupIntents.filter(intent=>Array.isArray(row.covered)&&row.covered.includes(intent))};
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

function reportedFact(fact:VerifiedFact,person:string,russian:boolean) {
  if(!/^(?:(?:alongside that|also),?\s+)?(?:i|we)\b|^(?:я|мы)\s/iu.test(fact.quote))return fact.quote;
  const verbs:Record<string,string>={build:'builds',create:'creates',design:'designs',develop:'develops',work:'works',
    lead:'leads',focus:'focuses',research:'researches',invest:'invests',am:'is',help:'helps'};
  const voice=/^(?:(?:alongside that|also),?\s+)?I (\w+)(.*)$/iu.exec(fact.quote);
  const thirdPerson=voice&&verbs[voice[1].toLowerCase()];
  if(person&&thirdPerson&&!russian)return person+' '+thirdPerson+voice[2].replace(/\bmy\b/gi,'their');
  return (russian?(person?person+' описывает свою работу так: ':'Источник сообщает: '):
    (person?person+' describes their work this way: ':'The source says: '))+'“'+fact.quote+'”';
}

function localAdvice(intent:FollowupIntent,message:string,evidence:VerifiedFact[],person:string,goal:string,talk?:string):ReplyDraft[] {
  const russian=ru(message);
  const context=evidence.map(fact=>fact.quote).join(' ');
  const interfaceWork=/front.?end|interaction|usability|interface|ux\b|фронтенд|интерфейс|удобств/iu.test(context);
  const motion=/motion graphics|animation|анимаци|моушн/iu.test(context);
  if(intent==='intro')return [{kind:'advice',sources:[evidence[0].source.id],text:russian?
    'Начни с короткого представления: «Привет! '+(goal?'Я сейчас занимаюсь этим: '+goal+'. ':'')+'Мне интересно узнать больше о вашей работе. Можно задать пару вопросов?»':
    'Try a short introduction: “Hi! '+(goal?'I’m currently focused on '+goal+'. ':'')+'I’d love to hear more about your work. Could I ask you a couple of questions?”'}];
  if(intent==='fit')return [{kind:'advice',sources:[evidence[0].source.id],text:russian?
    'Сначала спроси, какая задача сейчас занимает больше всего времени. Если она пересекается с твоим опытом, предложи один конкретный пример того, чем можешь помочь.':
    'Ask what’s taking up most of their time right now. If it overlaps with your experience, offer one concrete example of how you could help.'}];
  if(talk)return [{kind:'advice',sources:[evidence[0].source.id],text:russian?
    'После «'+talk+'» спроси, какой пример лучше всего показывает идею доклада и с чего начать, чтобы проверить её на практике.':
    'After “'+talk+'”, ask which example best illustrates the idea and what they would try first to test it in practice.'}];
  const starters=interfaceWork?(russian?[
    'Что в интерфейсе вы меняли после того, как увидели, как им пользуются?',
    motion?'Когда анимация помогает объяснить функцию продукта?':'Как вы решаете, какие детали интерфейса стоит дорабатывать в первую очередь?',
  ]:[
    'What’s one interaction you refined after watching someone use it?',
    motion?'When does animation help explain a product feature?':'How do you decide which interface details to improve first?',
  ]):(russian?['Какую задачу в вашей работе сейчас интереснее всего решать?',
    'Что вы бы сделали по-другому, если бы начинали этот проект заново?']:
    ['What’s the most interesting problem you’re working on right now?','What would you do differently if you started this work again?']);
  return [{kind:'advice',sources:evidence.map(fact=>fact.source.id).slice(0,4),text:
    (russian?(person?'Спроси о работе этого человека:':'Можно начать с двух вопросов:'):
      (person?'Try asking '+person+':':'Try these two questions:'))+'\n\n'+starters.map(question=>'“'+question+'”').join('\n')}];
}

export function localFollowups(person:string,programme:Answer['recommendations'],message:string,aboutTalk:boolean):Followup[] {
  const russian=ru(message);
  const lead=programme?.meetings[0]?.title;
  if(programme&&(lead||programme.talks.length))return [
    ...(lead?[{intent:'logistics' as const,text:russian?'Где на мероприятии можно встретить '+lead+'?':'Where could I meet '+lead+' at the event?'}]:[]),
    ...(programme.talks.length?[{intent:'talks' as const,text:russian?'Какие выступления стоит посетить?':'Which talks should I prioritize?'}]:[]),
    ...(lead?[{intent:'conversation' as const,text:russian?'О чём поговорить с '+lead+'?':'What should I ask '+lead+'?'}]:[]),
  ];
  if(aboutTalk)return [{intent:'conversation',text:russian?'Что спросить у спикера после выступления?':'What could I ask the speaker after the talk?'}];
  return person?[{intent:'projects',text:russian?'Какие работы этого человека можно посмотреть?':'Which of '+person+'’s projects can I look at?'},
    {intent:'intro',text:russian?'Как коротко представиться при встрече?':'How should I introduce myself?'},
    {intent:'conversation',text:russian?'О чём его спросить?':'What should I ask '+person+'?'}]:[];
}

export async function researchChat(db:Pool,job:WorkItem,fetcher=fetch,config?:BeforehiConfig):Promise<ChatResearch> {
  const {message,context,runtime,name_chat,attachments}=job.input.chat!;
  const quotedPassages=attachments?.filter(item=>item.kind==='quote').map(item=>permittedText(item.text,maxAttachmentLength)).filter(Boolean) ?? [];
  const preference=await readPreferences(db,job.owner);
  const intent=followupIntent(message);
  const memory=intent==='logistics'?{facts:[]}:await selectUserContext(db,job.owner,message,{config,limit:20}).catch(()=>({facts:[]}));
  const requested=runtime==='default'?preference.available.default:runtime;
  if(triesToReadSecrets.test(message))return {title:'Research brief',person:'',organization:'',facts:[],candidates:[],conversation:'',clarification:'',
    reason:'scope_required',runtime:'local',tools:[],requestedRuntime:requested};
  const ownerAllowed=await paidOwner(db,job.owner);
  const key=ownerAllowed?process.env.OPENAI_API_KEY:undefined;
  const priced=process.env.BEFOREHI_PDL_MICRO_USD;
  const pdlMicroUsd=priced!==undefined && /^\d{1,6}$/.test(priced) && Number(priced)<=100_000 ? Number(priced):undefined;
  const currentFacts=memory.facts.filter(f=>!f.historical&&f.kind!=='correction');
  const goal=explicitGoal.test(message)?'':currentFacts.find(f=>f.kind==='goal')?.text??'';
  const advice=intent==='conversation'||intent==='intro'||intent==='fit';
  const contextHistory=await conversationContext(db,job);
  const publicTurns=job.connection_id?[]:contextHistory.recent.filter(turn=>!turn.privateSource).reverse();
  const listIndex=publicTurns.findIndex(turn=>turn.brief.answer.events?.length);
  const focusIndex=publicTurns.findIndex(turn=>turn.brief.answer.focus?.event||turn.brief.answer.event);
  const cards=publicTurns[listIndex]?.brief.answer.events ?? [];
  const focus=(listIndex<0||focusIndex<=listIndex)?publicTurns[focusIndex]?.brief.answer:undefined;
  const recentEvent=focus?.focus?.event ?? focus?.event;
  const recentPerson=publicTurns.map(turn=>personFromBrief(turn.brief)).find(Boolean);
  const namedEvent=!job.connection_id&&!context.meeting_id&&!context.event_id&&!context.event_url?eventInQuestion(message):undefined;
  const position=!namedEvent?eventPosition(message):undefined;
  const eventReference=position!==undefined||refersToEvent.test(message);
  const lastWindow=publicTurns[0]?.brief.answer.upcoming_choices;
  const privateChoiceId=lastWindow&&(position?lastWindow.ids[position-1]:
    lastWindow.ids.length===1&&(eventReference||intent==='logistics')?lastWindow.ids[0]:undefined);
  const pastReference=refersToPast.test(message);
  const personReference=refersToPerson.test(message)||pastReference&&
    /\b(?:investor|person|speaker|founder)\b|инвестор|человек|спикер|фаундер/iu.test(message);
  const explicitEvent=context.event_id&&!job.connection_id?(await db.query<{info:EventInfo}>(
    'SELECT info FROM events WHERE id=$1',[context.event_id])).rows[0]?.info:undefined;
  const currentEvent=explicitEvent ?? (!privateChoiceId&&!namedEvent&&eventReference?
    position!==undefined?cards[position-1]:recentEvent ?? (cards.length===1?cards[0]:undefined):undefined);
  const zone=validTimezone(job.input.chat?.timezone)??validTimezone(currentEvent?.timezone??recentEvent?.timezone)??'UTC';
  const historyPeople=!job.connection_id&&personReference&&(pastReference||!recentPerson)?
    (await accountReferences(db,job.owner,job.input.thread_id,message,zone,'person')).people:[];
  const historyEvents=!privateChoiceId&&!job.connection_id&&!currentEvent&&!namedEvent&&eventReference&&
    (pastReference||!cards.length&&position===undefined)?
    (await accountReferences(db,job.owner,job.input.thread_id,message,zone,'event')).events:[];
  const contextPerson=personReference?(!pastReference?recentPerson:undefined) ??
    (historyPeople.length===1?historyPeople[0]:undefined):undefined;
  const contextEvent=currentEvent ?? (historyEvents.length===1?historyEvents[0]:undefined);
  const budget=new ResearchBudget(db,job.id+'-chat-'+job.attempts,Date.now()+48_000,'development',16);
  const eventProfile=currentFacts.filter(f=>!['marked','note'].includes(f.kind)).map(f=>f.text).join('. ');
  const explainEventCards=async(search:NonNullable<ChatResearch['eventSearch']>,addComment:boolean)=>{
    if(!search.events.length)return;
    const result=key&&await scoped(db,job)?await eventSearchComment(budget,key,permittedText(message),search.events,fetcher,
      eventReasonTopics(search.events,eventProfile),currentFacts.filter(f=>
        ['project','readme','experience','interest','honor','publication'].includes(f.kind)&&eventReasonTopics(search.events,f.text).length
      ).slice(0,3).map(f=>f.text)):undefined;
    if(addComment)search.comment=result?.comment;
    search.events.forEach((page,index)=>{
      page.why=result?.reasons.get(index+1) ?? eventFitReason(page,[message,eventProfile].filter(Boolean).join(' '),ru(message));
    });
  };
  const tools=new ChatTools(budget,{openai:key,exa:ownerAllowed?process.env.EXA_API_KEY:undefined,
    getx:ownerAllowed?process.env.GETXAPI_API_KEY:undefined,pdl:ownerAllowed?process.env.PDL_API_KEY:undefined,pdlMicroUsd},fetcher,
    message,memory.facts.filter(f=>f.private).flatMap(f=>[f.text,f.source]),eventProfile);
  const messageAnchor=namedEvent||eventReference||personReference||pastReference?{name:'',company:''}:questionSubject(message);
  let local=context.brief_id?await briefView(db,job.owner,context.brief_id):await overviewContext(db,job);
  if(!local&&context.event_id&&job.input.thread_id&&!job.input.topic_overview) {
    const existing=await threadBrief(db,job.owner,job.input.thread_id);
    const event=existing?.answer.event;
    if(event?.id===context.event_id&&eventPageUrl(event.url)&&!lumaUrl(event.url))local=existing;
  }
  const latest=contextHistory.recent.at(-1);
  const usesPronoun=/\b(?:they|them|their|he|him|his|she|her)\b|(?:^|\s)(?:он|она|они|его|её|их|него|ней|нему|ними)(?=[\s,.!?]|$)/iu.test(message);
  const priorPerson=!messageAnchor.name&&usesPronoun&&(advice||intent==='projects'||intent==='current_work')&&
    latest&&!latest.privateSource&&latest.brief.subject&&latest.brief.answer.outcome==='supported'?latest.brief:undefined;
  const reference=priorPerson ?? local;
  const scopedPerson=splitLookup(reference?.answer.event?'':reference?.subject ?? '');
  const subjectChanged=Boolean(messageAnchor.name&&reference&&
    !sameSubject(scopedPerson.name,scopedPerson.company,messageAnchor.name,messageAnchor.company));
  const anchor={name:messageAnchor.name||contextPerson?.name||(!namedEvent&&!eventReference&&!pastReference&&(scopedPerson.name||job.input.name))||'',
    company:messageAnchor.company||contextPerson?.organization||(subjectChanged||namedEvent||eventReference||pastReference?'':scopedPerson.company||job.input.organization)};
  const seed=tools.seed(message);
  const reused:VerifiedFact[]=[];
  const topicBrief=subjectChanged?undefined:reference;
  const talk=topicBrief?.answer.topic_context?.kind==='talk'?topicBrief:undefined;
  const verifiedBriefs=topicBrief?[topicBrief]:[];
  for(const {brief,privateSource} of contextHistory.recent) {
    const previous=splitLookup(brief.subject);
    if(brief.id!==topicBrief?.id&&!privateSource&&
      anchor.name&&sameSubject(previous.name,previous.company,anchor.name,anchor.company))verifiedBriefs.push(brief);
  }
  for(const brief of verifiedBriefs.filter(item=>item.answer.outcome==='supported')) {
    for(const evidence of brief.answer.evidence.slice(0,6)) {
      if(!evidence.excerpt||!readableExcerpt(evidence.excerpt))continue;
      const source=tools.mark({url:evidence.url,title:brief.subject||brief.title,text:evidence.excerpt,channel:'local'},true);
      const kind=brief.answer.facts?.find(fact=>fact.evidence_id===evidence.id)?.kind;
      if(source&&!reused.some(fact=>fact.source.id===source.id))
        reused.push({source,quote:evidence.excerpt,kind:kinds.find(item=>item===kind) ?? 'other',evidence});
    }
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
  const programmeUrl=lumaUrl(context.event_url ?? explicitEvent?.url ?? '');
  if(programmeUrl) {
    const source=tools.mark({url:programmeUrl,title:'Selected public programme',text:'',channel:'web',lead:true});
    if(source) seed.unshift(source);
  }
  let programme=seed.find(source=>lumaUrl(source.url));
  const handle=publicHandle.exec(message)?.[1] ??
    seed.flatMap(source=>/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:\/|$)/.exec(source.url)?.[1] ?? [])[0];
  const wantsX=Boolean(handle||explicitX.test(message));
  const attendance=attendanceIntent.test(message);
  const factsScope={hasEvent:!!contextEvent||!!programme||!!namedEvent||!!topicBrief?.answer.event||eventIntent.test(message),attendance,topic:attendance?quotedTopic(message):'',
    current:!advice&&(intent==='current_work'||/\b(?:current|currently|latest)\b|сейчас|текущ/iu.test(message))};
  const canDiscover=!contextEvent&&!programme&&!job.connection_id&&!context.meeting_id&&!context.event_id&&!context.event_url;
  const protectedLocal=new Set([...tools.sources.values()].filter(s=>job.connection_id&&s.channel==='local').map(s=>s.id));
  let stageCount=0;
  let personalContextRead=false;
  const selectedMeeting=context.meeting_id?await selectedLumaMeeting(db,job.owner,context.meeting_id):undefined;
  const meetingDay=selectedMeeting&&new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(selectedMeeting.starts_at);
  let upcoming:UpcomingResult|undefined=selectedMeeting&&meetingDay?{mode:'identify',items:[selectedMeeting],
    window:{from:meetingDay,through:meetingDay,timezone:zone,ids:[selectedMeeting.id]}}:privateChoiceId&&lastWindow?
    await resolveUpcoming(db,job.owner,{},zone,{id:privateChoiceId,window:lastWindow}):undefined;
  if(upcoming){personalContextRead=true;factsScope.hasEvent=true;}
  const invoke=async (name:string,args:unknown)=>{
    if(!await scoped(db,job))return {status:'policy_blocked',items:[]};
    if(upcoming&&!['read_profile_memory','read_source','read_programme','read_x_post'].includes(name))return {status:'policy_blocked',items:[]};
    if(args&&typeof args==='object'&&'source' in args&&protectedLocal.has(String(args.source)))return {status:'policy_blocked',items:[]};
    if(stageCount++<8) await progress(db,job,name.includes('x_')||name==='search_x'?'Checking public X posts':
      name.startsWith('read_')?'Checking sources':'Searching public sources');
    if(name==='read_profile_memory') {
      if(!useOwnProfile(message)||intent==='logistics')return {status:'not_applicable',items:[],facts:[]};
      const query=args&&typeof args==='object'&&'query' in args&&typeof args.query==='string'?args.query.slice(0,240):'';
      tools.used.add(name);
      personalContextRead=true;
      const selected=await selectUserContext(db,job.owner,[message,query].filter(Boolean).join(' '),{config,allSources:true,limit:16});
      return {status:'ok',items:[],facts:selected.facts.map(({kind,text,source,historical,date,checkedAt,confidence})=>({kind,text,source,historical,date,checkedAt,confidence}))};
    }
    return tools.invoke(name,args);
  };
  const reuseForAdvice=Boolean(advice&&reused.length&&!subjectChanged&&!wantsX&&!seed.some(source=>source.lead&&source!==programme));
  if(programme&&!reuseForAdvice) await invoke('read_programme',{source:programme.id});
  const readProgrammes=async(items:ChatSource[],limit:number)=>{
    const sources=[...new Map(items.flatMap(source=>lumaUrl(source.url)?[[lumaUrl(source.url),source] as const]:[])).values()].slice(0,limit);
    await Promise.all(sources.map(source=>invoke('read_programme',{source:source.id})));
    return sources;
  };
  const selectEvents=async (discovery:EventDiscoveryRequest,compactSearch=false):Promise<EventSearchResult>=>{
    const [dated,alternate]=eventDiscoveryQueries(discovery);
    const alternative={query:alternate,provider:'luma'};
    const queries=discovery.provider?[{query:dated,provider:discovery.provider==='organizer'?'web':discovery.provider}]:
      compactSearch?[{query:dated},alternative]:[
      {query:dated,provider:'luma'}, {query:dated,provider:'meetup'},
      {query:dated,provider:'eventbrite'}, {query:dated,provider:'web'},
    ];
    const leads=ownerAllowed&&process.env.EXA_API_KEY?
      [...await Promise.all(queries.map(query=>invoke('search_programmes',query))),
        ...(!discovery.provider&&!compactSearch?[await invoke('search_programmes',alternative)]:[])]:[];
    const pools=new Map<string,ChatSource[]>();
    for(const source of new Map(leads.flatMap(lead=>lead.items).flatMap(item=>{
      const url=eventPageUrl(item.url);
      return url?[[url,item] as const]:[];
    })).values()) {
      const kind=eventSource(source.url), path=new URL(source.url).pathname;
      if(discovery.provider&&kind!==discovery.provider)continue;
      if(kind==='meetup'&&!/\/events\/[\w-]+\/?$/i.test(path)||kind==='eventbrite'&&!/^\/e\/[^/]+\/?$/i.test(path))continue;
      const pool=pools.get(kind) ?? [];
      if(pool.length<(kind==='luma'?6:5))pool.push(source);
      pools.set(kind,pool);
    }
    const sources=await scoped(db,job)?[...pools.values()].flat():[];
    if(sources.length)await progress(db,job,'Checking event dates and locations');
    const pages=await Promise.allSettled(sources.map(async source=>({source,items:await tools.discoverEvent(source,discovery.zone ?? '')})));
    const verified=pages.flatMap(page=>page.status==='fulfilled'?page.value.items.map(item=>({...item,source:page.value.source})):[]);
    const matches:NonNullable<ChatResearch['eventSearch']>['events']=[];
    const matchedSources=new Map<string,ChatSource>();
    const pendingLinks=new Map<string,string>();
    for(const item of verified.sort((a,b)=>Number(eventSource(b.event.url)==='luma')-Number(eventSource(a.event.url)==='luma'))) {
      const {event,description,recommendations,source}=item;
      const match=matchEventDiscovery(event,description,discovery);
      if(match==='partial')pendingLinks.set(event.url,event.name);
      if(match!=='match')continue;
      const previous=matches.find(candidate=>sameEventListing(candidate.event,event));
      if(previous)previous.event=combineEventListings(previous.event,event);
      else {
        matchedSources.set(event.url,source);
        matches.push({event:{...event,timezone:discovery.zone ?? event.timezone},description,recommendations});
      }
    }
    const known=new Set(matches.flatMap(({event})=>[event.url,...(event.source_urls ?? [])]));
    const links=[...pendingLinks].filter(([url])=>!known.has(url)).slice(0,3).map(([url,label])=>({url,label}));
    const events=(await rankEventSearch(db,job.owner,discovery.topic,preference,matches,discovery.goal,
      currentFacts)).slice(0,discovery.limit);
    const range=discovery.range(events[0]?.event.timezone);
    const reason=events.length?'observed':!leads.length?'external_search_unavailable':
      !verified.length&&((pages.length>0&&pages.every(page=>page.status==='rejected'))||
        leads.every(lead=>lead.status==='unavailable'))?'provider_unavailable':'no_matching_events';
    const city=discovery.city.replace(/(^|\s)\p{L}/gu,value=>value.toUpperCase());
    const status=events.length?'found':reason==='no_matching_events'?'no_match':'unavailable';
    return {reason,search:{...range,events,links,coverage:[{city,status,count:events.length}]},sources:matchedSources};
  };
  const searchState:{started?:boolean;result?:EventSearchResult;threadTitle?:string}={};
  const citySearches=new Map<string,Promise<EventSearchResult>>();
  let cardLimit=5;
  function mergeSearches(results:EventSearchResult[]):EventSearchResult {
    if(results.length===1)return results[0];
    const searches=results.map(item=>item.search);
    const unique:NonNullable<ChatResearch['eventSearch']>['events']=[];
    for(let index=0;index<cardLimit;index++)for(const search of searches) {
      const item=search.events[index];
      if(item&&!unique.some(old=>sameEventListing(old.event,item.event)))unique.push(item);
    }
    const events=unique.slice(0,cardLimit);
    const links=[...new Map(searches.flatMap(item=>item.links.map(link=>[link.url,link] as const))).values()].slice(0,3);
    const coverage=searches.flatMap(item=>item.coverage??[]);
    return {reason:events.length?'observed':coverage.some(item=>item.status==='unavailable')?'provider_unavailable':'no_matching_events',
      search:{from:searches.map(item=>item.from).sort()[0],through:searches.map(item=>item.through).sort().at(-1)!,
        events,links,coverage},sources:new Map(results.flatMap(item=>[...item.sources]))};
  }
  const listedEvents=new Map<string,EventInfo>();
  const eventRefs=new Map<string,{event:EventInfo;source:ChatSource}>();
  const describeEvent=(event:EventInfo)=>{
    const existing=eventRefs.get(event.id);
    const source=existing?.source ?? tools.mark({url:event.url,title:event.name,text:eventMetadata(event),channel:'web',metadata:true},true);
    if(!source)return;
    eventRefs.set(event.id,{event,source});
    listedEvents.set(eventPageUrl(event.url),event);
    return {id:event.id,title:event.name,source:source.id,city:event.city,start:event.start,end:event.end,timezone:event.timezone};
  };
  const focusRef=contextEvent&&describeEvent(contextEvent);
  if(contextEvent&&focusRef&&eventReference&&(!quotedPassages.length||!key)) {
    const text=answerEventLogistics(message,contextEvent);
    const source=eventRefs.get(contextEvent.id)?.source;
    if(text&&source)return {title:contextEvent.name,person:'',organization:'',facts:[{source,quote:source.text,kind:'other'}],
      candidates:[],conversation:'',clarification:'',reason:'observed',runtime:'local',requestedRuntime:requested,tools:[...tools.used],
      focus:{event:contextEvent,person:contextPerson},intent:'logistics',covered:['logistics'],
      reply:[{kind:'fact',text,sources:[source.id]}]};
  }
  const cardRefs=cards.flatMap((event,index)=>{
    const ref=describeEvent(event);
    return ref?[{...ref,position:index+1}]:[];
  });
  const historyEventRefs=historyEvents.flatMap(event=>describeEvent(event)??[]);
  const calendarItems=(result:UpcomingResult)=>result.items.map(row=>({
    id:row.id,title:row.title,starts_at:row.starts_at,location:row.location,registration_status:row.registration_status,
    public_source:row.event_url?tools.seed(row.event_url)[0]?.id??null:null
  }));
  const modelInvoke=async (name:string,args:unknown)=>{
    if(name==='list_upcoming'&&await scoped(db,job)){
      const choice=lastWindow&&privateChoiceId?{window:lastWindow,id:privateChoiceId}:undefined;
      const result=selectedMeeting?upcoming:await resolveUpcoming(db,job.owner,args,zone,choice);
      if(!result)return {status:'invalid_date_window',items:[]};
      if(result.mode==='identify'&&result.items.length>1) {
        const question=' '+normalized(message)+' ';
        const exact=result.items.filter(item=>question.includes(' '+normalized(item.title)+' '));
        if(exact.length===1){result.items=exact;result.window.ids=[exact[0].id];}
      }
      personalContextRead=true;
      upcoming=result;
      if(result.items.length===1) {
        const url=result.items[0].event_url;
        if(url&&lumaUrl(url))programme=tools.seed(url)[0];
        factsScope.hasEvent=true;
      }
      tools.used.add(name);
      await progress(db,job,'Checking your upcoming events');
      return {status:'ok',items:calendarItems(result)};
    }
    if(upcoming&&name!=='read_profile_memory'&&(upcoming.items.length!==1||!upcoming.items[0].event_url))
      return {status:'policy_blocked',items:[]};
    // After reading the owner's memory, the model may only read sources already identified in this turn.
    if(personalContextRead&&!['read_profile_memory','read_source','read_programme','read_x_post'].includes(name))return {status:'policy_blocked',items:[]};
    if(name!==eventSearchTool.name)return invoke(name,args);
    if(!canDiscover||!await scoped(db,job))return {status:'policy_blocked',items:[]};
    const requests=eventSearchRequestsFromTool(args);
    if(!requests)return {status:'invalid_arguments',items:[]};
    if(requests.some(r=>tools.publicQuery(r.city)!==publicQuery(r.city)))return {status:'policy_blocked',items:[]};
    const normalizedRequests=requests.map(request=>({...request,topic:tools.publicQuery(request.topic),goal:tools.publicQuery(request.goal)}));
    if(requests.some((request,index)=>request.topic&&!normalizedRequests[index].topic||request.goal&&!normalizedRequests[index].goal))
      return {status:'invalid_arguments',items:[]};
    const fresh=normalizedRequests.filter(request=>!citySearches.has(request.city));
    if(!fresh.length||citySearches.size+fresh.length>2)return {status:'policy_blocked',items:[]};
    const compactSearch=citySearches.size+fresh.length>1;
    if(!searchState.started)cardLimit=requests[0].limit;
    searchState.started=true;
    searchState.threadTitle??=name_chat?generatedChatTitle((args as Record<string,unknown>).chat_title):undefined;
    tools.used.add(name);
    for(const request of fresh)citySearches.set(request.city,selectEvents(request,compactSearch));
    searchState.result=mergeSearches(await Promise.all(citySearches.values()));
    const {search,sources,reason}=searchState.result;
    const items=search.events.flatMap(({event,description})=>{
      const listing=sources.get(event.url);
      if(!listing)return [];
      const excerpt=description.slice(0,420);
      const source=tools.mark({url:listing.url,title:event.name,text:[eventMetadata(event),excerpt].filter(Boolean).join(' · '),
        channel:'web',metadata:true},true);
      if(!source)return [];
      for(const url of [event.url,...(event.source_urls ?? [])])listedEvents.set(eventPageUrl(url),event);
      listedEvents.set(eventPageUrl(source.url),event);
      return [{source:source.id,title:event.name,url:event.url,start:event.start,city:event.city,organizer:event.organizer,
        description:excerpt}];
    });
    return {status:items.length?'ok':reason,items,coverage:search.coverage};
  };
  const readNamedEvent=async ():Promise<ChatResearch|undefined>=>{
    if(programme||!namedEvent||!ownerAllowed||!process.env.EXA_API_KEY)return;
    const leads=await invoke('search_programmes',{query:[namedEvent.title,namedEvent.date].filter(Boolean).join(' '),provider:'luma'});
    const sources=await readProgrammes(leads.items,3);
    const matches=sources.flatMap(source=>{
      const event=tools.programmes.get(lumaUrl(source.url));
      const title=event&&matchesEventEdition(event,namedEvent)&&matchEventTitle(namedEvent.title,event.name);
      const future=event&&namedEvent.upcoming&&!namedEvent.date&&Date.parse(event.start)>=Date.now();
      return title&&event?[{source,event,rank:(title==='exact'?2:1)+(future?2:0)}]:[];
    }).sort((a,b)=>b.rank-a.rank);
    const best=[...new Map(matches.filter(match=>match.rank===matches[0].rank).map(match=>[match.event.id,match])).values()];
    if(best.length>1)return {title:namedEvent.title,person:'',organization:'',facts:[],candidates:[],conversation:'',
      clarification:'',reason:'ambiguous_event',runtime:'local',requestedRuntime:requested,
      tools:[...tools.used],eventChoices:best.map(match=>match.event)};
    programme=best[0]?.source;
    // Unselected editions do not contribute attendance or programme evidence.
    for(const [id,source] of tools.sources)
      if(source.channel==='luma'&&lumaUrl(source.url)!==lumaUrl(programme?.url ?? ''))tools.sources.delete(id);
    if(programme)factsScope.hasEvent=true;
  };
  if(wantsX&&tools.catalog().some(item=>item.name==='search_x')) {
    const post=seed.find(source=>/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/]+\/status\//i.test(source.url));
    const handleTopic=quotedTopic(message);
    if(post)await invoke('read_x_post',{source:post.id});
    else if(handle||handleTopic)await invoke('search_x',{query:handleTopic,handle});
  }
  const noEvidence=()=>![...tools.sources.values()].some(s=>s.text&&!s.lead);
  const canUsePublic=key && await scoped(db,job);
  // Give follow-ups a way to reopen public evidence from the conversation.
  // A historical excerpt is context; the reader can check the page for updates.
  let historyChars=0;
  const recent=publicTurns.map(({question,brief})=>{
    const sources=brief.answer.evidence.slice(0,6).flatMap(evidence=>{
      if(historyChars>=3000||!evidence.excerpt||!eventPageUrl(evidence.url))return [];
      const link=tools.seed(evidence.url)[0];
      if(!link)return [];
      const excerpt=permittedText(evidence.excerpt).slice(0,300);
      historyChars+=excerpt.length+link.url.length;
      return [{source:link.id,url:link.url,excerpt,observed:evidence.observed_at}];
    });
    return {question:permittedText(question).slice(0,260),sources,detail:permittedText(brief.answer.detail).slice(0,420)};
  }).reverse();
  const seen=(preferred:ChatSource[])=>[...new Map([...preferred,...tools.sources.values()].map(source=>[source.id,source])).values()]
    .filter(s=>!protectedLocal.has(s.id)).slice(0,16);
  const prompt=(preferred:ChatSource[]=[],personal=false)=>JSON.stringify({question:permittedText(message),
    quotedPassages:quotedPassages.length?quotedPassages:undefined,
    nameChat:name_chat===true,
    todayUtc:new Date().toISOString().slice(0,10),
    localDate:new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(new Date()),timezone:zone,
    selectedUpcoming:upcoming?calendarItems(upcoming):undefined,
    previousUpcomingDates:lastWindow?{from:lastWindow.from,through:lastWindow.through,timezone:lastWindow.timezone}:undefined,
    nowUtc:canDiscover?new Date().toISOString():undefined,
    publicAnchor:job.connection_id?undefined:anchor.name||undefined,
    intent,hasProfile:memory.facts.length>0,
    memory:personal?memory.facts.map(({kind,text,source,historical,date,confidence})=>({kind,text,source,historical,date,confidence})):undefined,
    topic:topicBrief&&!job.connection_id?{title:topicBrief.title,subject:topicBrief.subject,kind:topicBrief.answer.topic_context?.kind}:undefined,
    recent:recent.map(({question,sources,detail})=>({question,sources,answer:personal?detail:undefined})),
    eventContext:focusRef||cardRefs.length?{focus:focusRef,list:cardRefs}:undefined,
    historyPeople:historyPeople.length?historyPeople.map(({name,organization})=>({name,organization})):undefined,
    historyEvents:historyEventRefs.length?historyEventRefs:undefined,
    covered:contextHistory.covered,
    askedIntents:[...new Set(contextHistory.questions.map(followupIntent).filter(Boolean))],
    talk:talk&&!job.connection_id?{title:talk.title,programme:talk.answer.topic_context?.source}:undefined,
    availableSources:seen(preferred),userAskedForX:wantsX,programmeHint:!!programme,
    note:'Source IDs are stable for this turn. Return facts using these IDs or IDs from tools.'});
  const openModel=canUsePublic && !(job.connection_id&&reuseForAdvice) &&
    (!job.connection_id || messageAnchor.name || seed.length || !/^prepare (?:me )?for (?:this|my) meeting$/i.test(message.trim()));
  let reply:unknown;
  let mode:ChatResearch['runtime']='local';
  let fallback:string|undefined;
  if(openModel && key) {
    await progress(db,job,'Researching your question');
    if(!programme&&!wantsX&&/\bopenai web search\b/i.test(message)) await invoke('search_web',{query:publicQuery(message.replace(/\b(?:use|with|via)?\s*openai web search\b/gi,' '))});
    const toolCatalog=reuseForAdvice?[]:[...(canDiscover?[eventSearchTool]:[]),upcomingTool,{
      name:'read_profile_memory',description:'Read owner-scoped memory relevant to the user’s own current request. Never use for another person or include private terms in external queries.',
      inputSchema:{type:'object',additionalProperties:false,properties:{query:{type:'string'}},required:['query']},
    },...tools.catalog()];
    if(requested==='codex'&&runtimeStatus().codex&&process.env.BEFOREHI_CODEX_SOCKET) {
      const outcome=await codexTurn(process.env.BEFOREHI_CODEX_SOCKET,budget,key,prompt([],!toolCatalog.length),toolCatalog,modelInvoke,fetcher);
      if(process.env.BEFOREHI_LOG==='structured')
        structuredLog(outcome.answer?'info':'warn','agent.codex',{outcome:outcome.diagnostic ?? 'runner_unavailable',count:outcome.modelCalls});
      mode=outcome.started||outcome.answer?'codex':'local';
      reply=outcome.answer;
      if(!reply)fallback='codex_unavailable';
      if(!reply&&Date.now()+6000<budget.deadline) {
        // Reuse all gathered sources. A started CLI run gets a synthesis opportunity without more paid search calls.
        mode='responses';
        reply=await responsesTurn(budget,key,prompt([],outcome.started||!toolCatalog.length),outcome.started?[]:toolCatalog,modelInvoke,fetcher);
      }
    } else {
      if(requested==='codex')fallback='codex_unavailable';
      mode='responses';
      reply=await responsesTurn(budget,key,prompt([],!toolCatalog.length),toolCatalog,modelInvoke,fetcher);
    }
  }
  const selection=(reply && typeof reply==='object'&&!Array.isArray(reply)?reply:{}) as Record<string,unknown>;
  if(upcoming) {
    const single=upcoming.items.length===1?upcoming.items[0]:undefined;
    const russian=ru(message);
    const logistics=single&&answerEventLogistics(message,{id:single.id,name:single.title,start:single.starts_at.toISOString(),
      venue:single.location??'',timezone:upcoming.window.timezone,url:single.event_url??'',city:'',detail:'',end:''});
    if(upcoming.mode==='list'||!single||!single.event_url||logistics) {
      let detail=logistics||upcomingSummary(upcoming,russian);
      if(single&&!logistics&&single.location)detail+=' · '+single.location;
      if(single&&!single.event_url&&upcoming.mode==='identify'&&intent!=='logistics')detail+=russian?
        '\nВ расписании нет подтверждённых имён участников. Есть ссылка на публичную программу?':
        '\nYour schedule doesn’t identify any confirmed participants. Do you have a link to the public programme?';
      return {title:single?.title??(russian?'Предстоящие мероприятия':'Upcoming events'),person:'',organization:'',facts:[],candidates:[],
        conversation:'',clarification:'',reason:'personal_schedule',runtime:mode,requestedRuntime:requested,tools:[...tools.used],
        upcomingChoices:upcoming.window,reply:[{kind:'discussion',text:detail,sources:[]}]};
    }
  }
  const discovery=!personalContextRead&&!reply&&canDiscover&&!namedEvent&&!searchState.started?eventDiscoveryRequest(message):undefined;
  const finishedSearch=discovery?await selectEvents(discovery):
    selection.answer_type==='event_cards'||!reply&&!namedEvent?searchState.result:undefined;
  if(finishedSearch) {
    const {reason,search}=finishedSearch;
    await explainEventCards(search,true);
    const threadTitle=name_chat?generatedChatTitle(selection.chat_title)||searchState.threadTitle:undefined;
    return {title:ru(message)?'Поиск событий':'Event search',person:'',organization:'',facts:[],candidates:[],conversation:'',
      clarification:'',reason,runtime:discovery?'local':mode,threadTitle,requestedRuntime:requested,tools:[...tools.used],
      eventSearch:search,memory:validatedTurnMemory(message,selection.memory)};
  }
  const selectedSources=(!job.connection_id&&!talk&&Array.isArray(selection.event_sources)?selection.event_sources.slice(0,3):[])
    .flatMap(id=>tools.sources.get(clean(id,8)) ?? []).filter(source=>(source.channel==='web'||source.channel==='luma')&&
      (!upcoming||source.url===upcoming.items[0]?.event_url));
  const selectedEvents:EventInfo[]=[];
  const inspected=await Promise.allSettled(selectedSources.map(async source=>{
    const url=eventPageUrl(source.url);
    if(!url)return;
    const known=listedEvents.get(url) ?? tools.programmes.get(url);
    if(known)return known;
    const discovered=await tools.discoverEvent(source,'');
    return resolveEventSource(discovered.map(item=>item.event),source);
  }));
  for(const result of inspected) {
    if(result.status!=='fulfilled'||!result.value)continue;
    const event=result.value;
    if(selectedSources.length>1&&!Number.isFinite(Date.parse(event.start)))continue;
    if(!selectedEvents.some(existing=>sameEventListing(existing,event)))selectedEvents.push(event);
  }
  const comparison=selection.answer_type==='comparison';
  const combined=selection.answer_type==='combined';
  if(selectedEvents.length>1&&selection.answer_type==='clarification'&&clarifyingQuestion(selection.clarification))return {title:ru(message)?'Уточни мероприятие':'Choose an event',person:'',organization:'',facts:[],
    candidates:[],conversation:'',clarification:clarifyingQuestion(selection.clarification),reason:'ambiguous_event',runtime:mode,requestedRuntime:requested,
    tools:[...tools.used],eventChoices:selectedEvents,threadTitle:name_chat?generatedChatTitle(selection.chat_title):undefined};
  const selectedEvent=!comparison&&selectedEvents.length===1&&inspected.every(result=>result.status==='fulfilled'&&result.value&&
    (selectedSources.length===1||Number.isFinite(Date.parse(result.value.start))))?selectedEvents[0]:undefined;
  if(selectedSources.length===1||selectedEvent)factsScope.hasEvent=true;
  if(selectedEvent&&lumaUrl(selectedEvent.url))programme=selectedSources.find(source=>lumaUrl(source.url)===selectedEvent.url) ?? programme;
  if(!programme&&!anchor.name&&!searchState.started&&!selectedSources.length&&tools.programmes.size===1) {
    const [url]=tools.programmes.keys();
    programme=[...tools.sources.values()].find(source=>lumaUrl(source.url)===url);
    if(programme)factsScope.hasEvent=true;
  }
  if(!personalContextRead&&(!reply||noEvidence())&&!selectedEvent&&!contextEvent) {
    const ambiguous=await readNamedEvent();
    if(ambiguous)return ambiguous;
  }
  if(openModel&&key&&!personalContextRead) {
    if(!reuseForAdvice&&selection.answer_type!=='clarification'&&noEvidence()&&Date.now()+1800<budget.deadline) {
      const q=anchor.name&&!job.connection_id?[anchor.name,anchor.company].filter(Boolean).join(' '):publicQuery(message);
      if(q&&!tools.used.has('search_exa')) await invoke('search_exa',{query:q});
    }
    if(Date.now()+1800<budget.deadline&&factsScope.hasEvent&&attendance&&!tools.used.has('search_x')&&
      ![...tools.sources.values()].some(s=>s.channel==='luma'&&s.text)&&tools.catalog().some(item=>item.name==='search_x'))
      await invoke('search_x',{query:xTerms(message)});
  }
  let found=parseReply(reply,tools.sources,anchor,message,factsScope,Boolean(quotedPassages.length));
  const team=selection.organization_lookup as {name?:unknown;source?:unknown}|undefined;
  if(openModel&&key&&!personalContextRead&&!job.connection_id&&!found.people.length&&team&&
    typeof team.name==='string'&&team.name&&typeof team.source==='string'&&Date.now()+6500<budget.deadline) {
    const lookup=await invoke('search_organization_people',{organization:team.name,source:team.source});
    if(lookup.items.some((item:any)=>item.text&&!item.lead)) {
      const additional=await responsesTurn(budget,key,prompt(lookup.items,true),[],invoke,fetcher);
      const enriched=parseReply(additional,tools.sources,anchor,message,factsScope,Boolean(quotedPassages.length));
      if(enriched.people.length&&enriched.reply.length) {found=enriched;mode='responses';}
    }
  }
  if(openModel&&key&&factsScope.current&&anchor.name&&!found.facts.length&&!found.candidates.length&&Date.now()+7000<budget.deadline) {
    const subject=publicNameQuery(found.person||anchor.name);
    const lookup=await invoke('search_exa',{query:[subject,anchor.company,'official biography current role'].filter(Boolean).join(' ')});
    const recovered=await responsesTurn(budget,key,prompt(lookup.items,true),[],invoke,fetcher);
    if(recovered) {
      mode='responses';
      if(requested==='codex')fallback='codex_evidence_retry';
      found=parseReply(recovered,tools.sources,anchor,message,factsScope,Boolean(quotedPassages.length));
    }
  }
  const missingPeople=found.people.filter(p=>!found.reply.some(block=>block.kind!=='unconfirmed'&&normalized(block.text).includes(normalized(p.name))));
  if(openModel&&key&&found.people.length&&!found.candidates.length&&
    (missingPeople.length||(!personalContextRead&&currentFacts.length))&&Date.now()+2500<budget.deadline) {
    const blocks=await summarizePeople(budget,key,{question:permittedText(message),people:found.people.map(p=>p.name),
      previousQuestion:publicTurns[0]?permittedText(publicTurns[0].question).slice(0,280):undefined,
      profile:currentFacts.slice(0,12).map(({kind,text})=>({kind,text})),facts:found.facts.map(f=>({source:f.source.id,quote:f.quote,kind:f.kind}))},fetcher);
    const grounded=replyDrafts(blocks,found.facts,message,tools.sources,false);
    if(grounded.some(b=>b.kind==='fact'||b.kind==='advice')&&missingPeople.every(p=>
      grounded.some(b=>normalized(b.text).includes(normalized(p.name)))))found.reply=grounded;
  }
  const localFacts=[...tools.sources.values()].filter(s=>!s.lead&&s.text&&s.channel!=='profile') as ChatSource[];
  const programmeList=Boolean(programme&&!anchor.name);
  const candidates=reuseForAdvice?[]:found.candidates.length>1?found.candidates:knownChoices;
  const choices=!programmeList&&candidates.length>1?candidates:[];
  const needsHint=needsIdentityHint(message,anchor);
  const targeted=Boolean(intent==='logistics'||eventReference||personReference||attendance||comparison||combined||
    /\b(?:jury|registration|register|networking start|deadline)\b|жюри|регистрац|дедлайн/iu.test(message));
  const hasDirectReply=found.reply.some(block=>block.kind==='fact'||block.kind==='advice');
  const hasDiscussion=found.reply.some(block=>block.kind==='discussion');
  const hasUncertainty=found.reply.some(block=>block.kind==='unconfirmed'||block.kind==='clarification');
  const needsDirectReply=targeted&&intent!=='overview'&&!reuseForAdvice;
  if(needsDirectReply&&!hasDirectReply)found.facts=[];
  if (!found.facts.length&&!choices.length&&!needsHint&&!needsDirectReply&&!found.clarification&&!hasUncertainty&&!hasDiscussion) {
    if(reuseForAdvice||intent==='overview'&&!factsScope.current&&!wantsX)found.facts.push(...reused.slice(0,4));
    const genericEvent=!talk&&factsScope.hasEvent&&!anchor.name;
    for(const source of localFacts) {
      if(found.facts.length>=4)break;
      if(found.facts.some(fact=>fact.source.id===source.id))continue;
      if(factsScope.current&&source.channel==='local')continue;
      if(source.channel==='luma'&&searchState.started&&lumaUrl(source.url)!==lumaUrl(programme?.url ?? ''))continue;
      if(source.channel==='x'&&(source.postKind!=='original'||(!wantsX&&!genericEvent)))continue;
      if((genericEvent||attendance)&&source.channel==='x'&&!publicAttendance(source,source.text,factsScope.topic))continue;
      if(genericEvent&&source.channel!=='x'&&source.channel!=='luma')continue;
      if(!anchor.name&&!genericEvent&&source.channel!=='x'&&!(talk&&source.channel==='local'))continue;
      if(anchor.name&&!sourceMatchesName(source,anchor.name,anchor.name)&&source.channel!=='x')continue;
      if(anchor.company&&!hasName(source,anchor.company)&&source.channel!=='x')continue;
      const quoteName=hasName(source,anchor.name)?anchor.name:publicNameQuery(anchor.name);
      const quote=publicSentences(source,source.channel==='x'||genericEvent?'':quoteName,factsScope.current&&Boolean(anchor.name));
      if(!quote)continue;
      if(intent==='projects'&&!/\b(?:project|portfolio|case study|launched|released|built)\b|проект|портфолио|выпустил/iu.test(quote))continue;
      if(source.channel==='x'&&(genericEvent||attendance)&&!publicAttendance(source,quote,factsScope.topic))continue;
      found.facts.push({source,quote,kind:genericEvent||attendance?'attendance':source.channel==='x'?'update':'other'});
      if(found.facts.length===3)break;
    }
  }
  const usable=found.facts.length>0&&!choices.length&&!needsHint;
  const reason=choices.length?'ambiguous':needsHint?'identity_hint_needed':usable?'observed':
    hasDiscussion?'quoted_discussion':found.clarification||hasUncertainty?'unconfirmed':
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
  const event=selectedEvent ?? (programmeList&&programme?tools.programmes.get(lumaUrl(programme.url)):undefined);
  const recommendations=usable&&programmeList&&programme?tools.recommendations.get(lumaUrl(programme.url)) ?? topicBrief?.answer.recommendations:undefined;
  const conversation=usable&&!advice?(found.conversation||defaultQuestion(goal,message,found.organization)||programmeStarter):'';
  const answered=usable?[
    ...(intent?[intent]:[]),...(conversation?['conversation' as const]:[]),
    ...(found.reply.length?found.covered:[]),
    ...(recommendations?.meetings.length?['people' as const]:[]),...(recommendations?.talks.length?['talks' as const]:[]),
  ]:[];
  const covered=[...new Set([...contextHistory.covered,...answered])];
  for(const fact of found.facts) {
    const existing=reused.find(item=>item.source.id===fact.source.id&&exactQuote(item.quote,fact.quote));
    if(existing)fact.evidence=existing.evidence;
  }
  const response=choices.length||needsHint?[]:found.reply.filter(item=>item.kind==='clarification'||item.kind==='unconfirmed'||item.kind==='discussion'||
    usable&&(!reuseForAdvice||comparison||combined||item.kind==='advice'));
  if(usable&&!response.length)response.push(...(advice&&intent
    ?localAdvice(intent,message,found.facts,found.person,goal,talk?.title)
    :found.facts.map(fact=>({kind:'fact' as const,text:reportedFact(fact,found.person,ru(message)),sources:[fact.source.id]}))));
  const earlier=!usable&&!choices.length&&!needsHint&&factsScope.current?reused[0]:undefined;
  if(earlier)response.push(
    {kind:'clarification',text:ru(message)?'Актуальную информацию подтвердить не удалось.':'I couldn’t confirm the current information.',sources:[]},
    {kind:'fact',text:(ru(message)?'Из ранее найденного источника: ':'From the previously verified source: ')+
      reportedFact(earlier,anchor.name,ru(message)),sources:[earlier.source.id]},
  );
  const sameLanguage=found.followups.filter(item=>ru(item.text)===ru(message));
  const followups=usable?selectFollowups(Array.isArray(selection.followups)?sameLanguage:localFollowups(found.person,recommendations,message,!!talk),
    [...contextHistory.questions,message],covered):[];
  const focusedPerson=contextPerson ?? (!job.connection_id&&usable&&found.person&&
    found.facts.some(fact=>normalized(fact.quote).includes(normalized(found.person)))?{name:found.person,organization:found.organization||undefined}:undefined);
  const focusedEvent=!job.connection_id?(contextEvent??event):undefined;
  const combinedSearch=combined?searchState.result:undefined;
  if(combinedSearch)await explainEventCards(combinedSearch.search,!hasDirectReply);
  return {title:choices.length||needsHint?'Choose a person':(event?.name||talk?.title||found.person||found.title||anchor.name||contextEvent?.name||programme?.title||topicBrief?.answer.event?.name||'Research brief'),
    person:needsHint?'':found.person,organization:needsHint?'':found.organization,
    facts:usable?found.facts:earlier?[earlier]:[],candidates:choices,contact,
    conversation,why:usable&&found.person&&!programmeList&&!advice?found.why||found.facts[0]?.quote.slice(0,220):undefined,
    clarification:found.clarification,reason:combinedSearch?.search.events.length?'observed':reason,runtime:mode,
    event:combinedSearch||contextEvent&&!context.event_id?undefined:event,eventSearch:combinedSearch?.search,
    focus:focusedEvent||focusedPerson?{event:focusedEvent,person:focusedPerson}:undefined,
    recommendations,people:usable&&found.people.length?found.people:undefined,reply:response,followups,covered,intent,memory:found.memory,
    upcomingChoices:upcoming?.window,
    threadTitle:name_chat?found.threadTitle:undefined,
    establishesSubject:usable&&!advice&&!subjectChanged&&!priorPerson&&(!programme||programmeList),
    requestedRuntime:requested,tools:[...tools.used],fallback};
}

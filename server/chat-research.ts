import type { Pool } from 'pg';
import type { WorkItem } from './briefs.ts';
import { candidatesFor,publicProgrammeContact } from './briefs.ts';
import { paidOwner,ResearchBudget } from './budget.ts';
import { readPreferences,runtimeStatus } from './chat.ts';
import { ChatTools,publicQuery } from './chat-tools.ts';
import type { ChatSource } from './chat-tools.ts';
import { normalized,sameSubject,splitLookup } from './identity.ts';
import { lumaUrl } from './luma.ts';
import { combineEventListings,eventDiscoveryQueries,eventDiscoveryRequest,eventInQuestion,
  matchEventDiscovery,matchEventTitle,matchesEventEdition,sameEventListing } from './event-search.ts';
import { eventPageUrl,eventSource } from './event-links.ts';
import { rankEventSearch } from './event-relevance.ts';
import { briefView,grantActive,threadBrief } from './personal.ts';
import type { Answer,Evidence } from './personal.ts';
import { codexTurn } from './runtime/codex-turn.ts';
import { responsesTurn } from './runtime/chat-protocol.ts';
import { structuredLog } from './logs.ts';
import { followupIntent,followupIntents,selectFollowups } from './chat-followups.ts';
import type { ChatReply,Followup,FollowupIntent } from './chat-followups.ts';
import type { EventInfo } from './types.ts';
import { generatedChatTitle,permittedChatText as permittedText } from './chat-title.ts';

type Kind='role'|'organization'|'attendance'|'update'|'other';
type VerifiedFact={source:ChatSource;quote:string;kind:Kind;evidence?:Evidence};
type CandidateAnswer={name:string;organization:string;source:ChatSource};
type ReplyDraft=Omit<ChatReply,'evidence_ids'> & {sources:string[]};
export type ChatResearch={
  title:string;person:string;organization:string;facts:VerifiedFact[];candidates:CandidateAnswer[];
  conversation:string;clarification:string;reason:string;runtime:'codex'|'responses'|'local';
  tools:string[];requestedRuntime:'codex'|'responses';fallback?:string;
  contact?:Answer['contact'];
  recommendations?:Answer['recommendations'];
  event?:Answer['event'];
  threadTitle?:string;
  eventSearch?:{from:string;through:string;events:Array<{event:EventInfo;description:string;recommendations:Answer['recommendations']}>;
    links:NonNullable<Answer['event_links']>};
  eventChoices?:Answer['event_choices'];
  reply?:ReplyDraft[];
  followups?:Followup[];
  covered?:FollowupIntent[];
  intent?:FollowupIntent;
  establishesSubject?:boolean;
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
  const {rows}=await db.query<{question:string;id:string;covered:FollowupIntent[]|null;starter:boolean;outcome:string;private_source:boolean}>(`
    SELECT t.question,b.id,b.answer->'covered' AS covered,(NULLIF(b.answer->>'conversation','') IS NOT NULL) AS starter,
      b.answer->>'outcome' AS outcome,b.connection_id IS NOT NULL AS private_source FROM turns t JOIN threads h ON h.id=t.thread_id
    JOIN briefs b ON b.id=t.brief_id AND b.owner=h.owner LEFT JOIN connections c ON c.id=b.connection_id
    WHERE h.owner=$1 AND h.id=$2 AND (b.connection_id IS NULL OR (c.owner=h.owner AND ${grantActive}))
    ORDER BY t.created_at DESC,t.id DESC`,[job.owner,job.input.thread_id]);
  const covered=rows.flatMap(row=>row.outcome!=='supported'?[]:row.covered ?? [
    ...(row.starter?['conversation' as const]:[]),followupIntent(row.question),
  ].filter((item):item is FollowupIntent=>Boolean(item)));
  const recent=(await Promise.all(rows.slice(0,6).reverse().map(async row=>({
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

function replyDrafts(value:unknown,facts:VerifiedFact[]) {
  if(!Array.isArray(value))return [];
  return value.slice(0,3).flatMap((item):ReplyDraft[]=>{
    const text=clean(item?.text,460);
    if(!text||!['fact','advice'].includes(item?.kind)||/[<>]|https?:\/\//iu.test(text)||
      /^(?:i|we) (?:am|are|build|work|lead|create)|^(?:я|мы) (?:работа|дела|созда)/iu.test(text))return [];
    const references=Array.isArray(item.sources)?item.sources.slice(0,4):[];
    const used=facts.filter(fact=>references.includes(fact.source.id));
    if(!used.length||references.some((id:unknown)=>!used.some(fact=>fact.source.id===id)))return [];
    const sourceText=used.map(fact=>fact.quote).join(' ');
    if(item.kind==='fact'&&(text.match(/\b\d{2,}(?:[.,:]\d+)?\b/g)??[]).some(number=>!sourceText.includes(number)))return [];
    return [{text,kind:item.kind,sources:[...new Set(used.map(fact=>fact.source.id))]}];
  });
}

function draftFollowups(value:unknown) {
  if(!Array.isArray(value))return [];
  return value.slice(0,3).flatMap((item):Followup[]=>typeof item?.text==='string'&&followupIntents.includes(item.intent)
    ?[{text:item.text,intent:item.intent}]:[]);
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
    if(!source||source.lead||!source.text||source.channel==='profile'||scope.current&&source.channel==='local')return [];
    const quote=clean(x?.quote,390);
    const kind:Kind=source.channel==='x'&&scope.attendance?'attendance':kinds.includes(x?.kind)?x.kind:'other';
    if(!readableExcerpt(quote)||!exactQuote(source.text,quote))return [];
    if (kind==='attendance' && (source.channel==='x'?
      !publicAttendance(source,quote,scope.topic):source.channel!=='luma'&& !scope.hasEvent)) return [];
    if(scope.attendance&&source.channel==='web'&&kind!=='attendance')return [];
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
  const details=[...new Map(facts.map(f=>[normalized(f.quote),f])).values()].slice(0,4);
  const suggested=clean(row.conversation,225);
  return {person,organization,title:clean(row.title,130),facts:details,candidates:distinct,
    threadTitle:generatedChatTitle(row.chat_title),
    conversation:suggested.endsWith('?')?suggested:'',clarification:clean(row.clarification,240),
    reply:replyDrafts(row.reply,details),followups:draftFollowups(row.followups),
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

function localFollowups(person:string,programme:Answer['recommendations'],message:string,aboutTalk:boolean):Followup[] {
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

export async function researchChat(db:Pool,job:WorkItem,fetcher=fetch):Promise<ChatResearch> {
  const {message,context,runtime,name_chat}=job.input.chat!;
  const preference=await readPreferences(db,job.owner);
  const requested=runtime==='default'?preference.available.default:runtime;
  if(triesToReadSecrets.test(message))return {title:'Research brief',person:'',organization:'',facts:[],candidates:[],conversation:'',clarification:'',
    reason:'scope_required',runtime:'local',tools:[],requestedRuntime:requested};
  const ownerAllowed=await paidOwner(db,job.owner);
  const key=ownerAllowed?process.env.OPENAI_API_KEY:undefined;
  const priced=process.env.BEFOREHI_PDL_MICRO_USD;
  const pdlMicroUsd=priced!==undefined && /^\d{1,6}$/.test(priced) && Number(priced)<=100_000 ? Number(priced):undefined;
  const goal=explicitGoal.test(message)?'':clean(permittedText(preference.goal||preference.about),120);
  const intent=followupIntent(message);
  const advice=intent==='conversation'||intent==='intro'||intent==='fit';
  const contextHistory=await conversationContext(db,job);
  const budget=new ResearchBudget(db,job.id+'-chat-'+job.attempts,Date.now()+34_000,'development',11);
  const tools=new ChatTools(budget,{openai:key,exa:ownerAllowed?process.env.EXA_API_KEY:undefined,
    getx:ownerAllowed?process.env.GETXAPI_API_KEY:undefined,pdl:ownerAllowed?process.env.PDL_API_KEY:undefined,pdlMicroUsd},fetcher,
    [message,goal].filter(Boolean).join(' '));
  const messageAnchor=questionSubject(message);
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
  const namedEvent=!job.connection_id&&!context.meeting_id&&!context.event_id&&!context.event_url?eventInQuestion(message):undefined;
  const anchor={name:messageAnchor.name||(!namedEvent&&(scopedPerson.name||job.input.name))||'',
    company:messageAnchor.company||(subjectChanged?'':scopedPerson.company||job.input.organization)};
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
  let programmeUrl=lumaUrl(context.event_url ?? '');
  if(!programmeUrl&&context.event_id) {
    const row=(await db.query<{url?:string}>("SELECT info->>'url' AS url FROM events WHERE id=$1",[context.event_id])).rows[0];
    programmeUrl=lumaUrl(row?.url ?? '');
  }
  if(programmeUrl) {
    const source=tools.mark({url:programmeUrl,title:'Selected public programme',text:'',channel:'web',lead:true});
    if(source) seed.unshift(source);
  }
  let programme=seed.find(source=>lumaUrl(source.url));
  const handle=publicHandle.exec(message)?.[1] ??
    seed.flatMap(source=>/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:\/|$)/.exec(source.url)?.[1] ?? [])[0];
  const wantsX=Boolean(handle||explicitX.test(message));
  const attendance=attendanceIntent.test(message);
  const factsScope={hasEvent:!!programme||!!namedEvent||!!topicBrief?.answer.event||eventIntent.test(message),attendance,topic:attendance?quotedTopic(message):'',
    current:!advice&&(intent==='current_work'||/\b(?:current|currently|latest)\b|сейчас|текущ/iu.test(message))};
  const protectedLocal=new Set([...tools.sources.values()].filter(s=>job.connection_id&&s.channel==='local').map(s=>s.id));
  let stageCount=0;
  const invoke=async (name:string,args:unknown)=>{
    if(!await scoped(db,job))return {status:'policy_blocked',items:[]};
    if(args&&typeof args==='object'&&'source' in args&&protectedLocal.has(String(args.source)))return {status:'policy_blocked',items:[]};
    if(stageCount++<8) await progress(db,job,name.includes('x_')||name==='search_x'?'Checking public X posts':
      name.startsWith('read_')?'Checking sources':'Searching public sources');
    return tools.invoke(name,args);
  };
  const reuseForAdvice=Boolean(advice&&reused.length&&!subjectChanged&&!wantsX&&!seed.some(source=>source.lead&&source!==programme));
  if(programme&&!reuseForAdvice) await invoke('read_programme',{source:programme.id});
  const readProgrammes=async(items:ChatSource[],limit:number)=>{
    const sources=[...new Map(items.flatMap(source=>lumaUrl(source.url)?[[lumaUrl(source.url),source] as const]:[])).values()].slice(0,limit);
    await Promise.all(sources.map(source=>invoke('read_programme',{source:source.id})));
    return sources;
  };
  const discovery=!programme&&!namedEvent&&!job.connection_id&&!context.meeting_id&&!context.event_id&&!context.event_url
    ?eventDiscoveryRequest(message):undefined;
  if(discovery) {
    const [dated,alternate]=eventDiscoveryQueries(discovery);
    const queries=[
      {query:dated,provider:'luma'}, {query:dated,provider:'meetup'},
      {query:dated,provider:'eventbrite'}, {query:dated,provider:'web'},
    ];
    const leads=ownerAllowed&&process.env.EXA_API_KEY?
      [...await Promise.all(queries.map(query=>invoke('search_programmes',query))),
        await invoke('search_programmes',{query:alternate,provider:'luma'})]:[];
    const pools=new Map<string,ChatSource[]>();
    for(const source of new Map(leads.flatMap(lead=>lead.items).flatMap(item=>{
      const url=eventPageUrl(item.url);
      return url?[[url,item] as const]:[];
    })).values()) {
      const kind=eventSource(source.url), path=new URL(source.url).pathname;
      if(kind==='meetup'&&!/\/events\/[\w-]+\/?$/i.test(path)||kind==='eventbrite'&&!/^\/e\/[^/]+\/?$/i.test(path))continue;
      const pool=pools.get(kind) ?? [];
      if(pool.length<(kind==='luma'?6:5))pool.push(source);
      pools.set(kind,pool);
    }
    const sources=await scoped(db,job)?[...pools.values()].flat():[];
    if(sources.length)await progress(db,job,'Checking event dates and locations');
    const pages=await Promise.allSettled(sources.map(source=>tools.discoverEvent(source,discovery.zone ?? '')));
    const verified=pages.flatMap(page=>page.status==='fulfilled'?page.value:[]);
    const matches:NonNullable<ChatResearch['eventSearch']>['events']=[];
    const pendingLinks=new Map<string,string>();
    for(const item of verified.sort((a,b)=>Number(eventSource(b.event.url)==='luma')-Number(eventSource(a.event.url)==='luma'))) {
      const {event,description}=item;
      const match=matchEventDiscovery(event,description,discovery);
      if(match==='partial')pendingLinks.set(event.url,event.name);
      if(match!=='match')continue;
      const previous=matches.find(candidate=>sameEventListing(candidate.event,event));
      if(previous)previous.event=combineEventListings(previous.event,event);
      else matches.push({...item,event:{...event,timezone:discovery.zone ?? event.timezone}});
    }
    const known=new Set(matches.flatMap(({event})=>[event.url,...(event.source_urls ?? [])]));
    const links=[...pendingLinks].filter(([url])=>!known.has(url)).slice(0,3).map(([url,label])=>({url,label}));
    const events=(await rankEventSearch(db,job.owner,discovery.topic,preference,matches)).slice(0,5);
    const range=discovery.range(events[0]?.event.timezone);
    const reason=events.length?'observed':!leads.length?'external_search_unavailable':
      !verified.length&&((pages.length>0&&pages.every(page=>page.status==='rejected'))||
        leads.every(lead=>lead.status==='unavailable'))?'provider_unavailable':'no_matching_events';
    return {title:ru(message)?'Поиск событий':'Event search',person:'',organization:'',facts:[],candidates:[],conversation:'',
      clarification:'',reason,runtime:'local',requestedRuntime:requested,tools:[...tools.used],eventSearch:{...range,events,links}};
  }
  if(!programme&&namedEvent&&ownerAllowed&&process.env.EXA_API_KEY) {
    const leads=await invoke('search_programmes',{query:[namedEvent.title,namedEvent.date].filter(Boolean).join(' ')});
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
  }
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
    nameChat:name_chat===true,
    publicAnchor:job.connection_id?undefined:anchor.name||undefined,
    intent,goal:goal||undefined,
    topic:topicBrief&&!job.connection_id?{title:topicBrief.title,subject:topicBrief.subject,kind:topicBrief.answer.topic_context?.kind}:undefined,
    recent:job.connection_id?[]:contextHistory.recent.filter(turn=>!turn.privateSource).map(({question,brief})=>({
      question:permittedText(question).slice(0,260),answer:permittedText(brief.answer.detail).slice(0,420),
    })),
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
    if(!programme&&!wantsX&&!job.connection_id&&anchor.name&&(factsScope.current||messageAnchor.name&&noEvidence())) await invoke('search_exa',{
      query:[factsScope.current?publicNameQuery(anchor.name):anchor.name,anchor.company,factsScope.current?'current role recent work':undefined].filter(Boolean).join(' '),
    });
    const toolCatalog=reuseForAdvice?[]:tools.catalog();
    if(requested==='codex'&&runtimeStatus().codex&&process.env.BEFOREHI_CODEX_SOCKET) {
      const outcome=await codexTurn(process.env.BEFOREHI_CODEX_SOCKET,budget,key,prompt(),toolCatalog,invoke,fetcher);
      if(process.env.BEFOREHI_LOG==='structured')
        structuredLog(outcome.answer?'info':'warn','agent.codex',{outcome:outcome.diagnostic ?? 'runner_unavailable',count:outcome.modelCalls});
      mode=outcome.started||outcome.answer?'codex':'local';
      reply=outcome.answer;
      if(!reply)fallback='codex_unavailable';
      if(!reply&&Date.now()+6000<budget.deadline) {
        // Reuse all gathered sources. A started CLI run gets a synthesis opportunity without more paid search calls.
        mode='responses';
        reply=await responsesTurn(budget,key,prompt(),outcome.started?[]:toolCatalog,invoke,fetcher);
      }
    } else {
      if(requested==='codex')fallback='codex_unavailable';
      mode='responses';
      reply=await responsesTurn(budget,key,prompt(),toolCatalog,invoke,fetcher);
    }
    if(!reuseForAdvice&&noEvidence()&&Date.now()+1800<budget.deadline) {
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
  const candidates=reuseForAdvice?[]:found.candidates.length>1?found.candidates:knownChoices;
  const choices=!programmeList&&candidates.length>1?candidates:[];
  const needsHint=needsIdentityHint(message,anchor);
  if (!found.facts.length&&!choices.length&&!needsHint) {
    if(reuseForAdvice||intent==='overview'&&!factsScope.current&&!wantsX)found.facts.push(...reused.slice(0,4));
    const genericEvent=!talk&&factsScope.hasEvent&&!anchor.name;
    for(const source of localFacts) {
      if(found.facts.length>=4)break;
      if(found.facts.some(fact=>fact.source.id===source.id))continue;
      if(factsScope.current&&source.channel==='local')continue;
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
  const event=programmeList&&programme?tools.programmes.get(lumaUrl(programme.url)):undefined;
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
  const response=usable?(advice
    ? found.reply.filter(item=>item.kind==='advice')
    : found.reply.filter(item=>item.kind==='fact')):[];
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
  const followups=usable?selectFollowups(sameLanguage.length?sameLanguage:localFollowups(found.person,recommendations,message,!!talk),
    [...contextHistory.questions,message],covered):[];
  return {title:choices.length||needsHint?'Choose a person':(event?.name||talk?.title||found.person||found.title||anchor.name||programme?.title||topicBrief?.answer.event?.name||'Research brief'),
    person:needsHint?'':found.person,organization:needsHint?'':found.organization,
    facts:usable?found.facts:earlier?[earlier]:[],candidates:choices,contact,
    conversation,clarification:found.clarification,reason,runtime:mode,event,recommendations,reply:response,followups,covered,intent,
    threadTitle:name_chat?found.threadTitle:undefined,
    establishesSubject:usable&&!advice&&!subjectChanged&&!priorPerson&&(!programme||programmeList),
    requestedRuntime:requested,tools:[...tools.used],fallback};
}

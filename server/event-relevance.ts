import type { Pool } from 'pg';
import { permittedChatText } from './chat-title.ts';
import { eventDiscoveryRequest } from './event-search.ts';
import { extractFacets } from './facets.ts';
import { grantActive } from './personal.ts';
import type { Answer } from './personal.ts';
import type { EventInfo } from './types.ts';

const topics:Record<string,RegExp>={
  llm:/\b(?:llms?|large language models?|genai|generative ai|foundation models?)\b|языков\p{L}* модел|генеративн\p{L}* (?:ии|ai)/iu,
  rag:/\b(?:rag|retrieval[- ]augmented generation|retrieval pipelines?)\b|поиск\p{L}* по документам/iu,
  agents:/\b(?:ai[- ]agents?|agentic|llm[- ]agents?|agents? in production)\b|(?:ии|ai)[- ]агент|агентн\p{L}* систем/iu,
  robotics:/\b(?:robotics|robots?|robotic|physical ai|humanoids?|autonomous (?:systems?|vehicles?))\b|робот|гуманоид|автономн\p{L}* систем/iu,
  deployment:/\b(?:mlops|llmops|deploy\w*|production ai|production ml|model serving|model inference|infrastructure)\b|деплой|инфраструктур|внедрени\p{L}* (?:ии|ai)/iu,
  health:/\b(?:healthcare|medtech|medicine|medical)\b|здравоохранен|медицин/iu,
  design:/\b(?:frontend|front-end|design systems?|ux|ui design|visual editors?|human-computer interaction)\b|дизайн[- ]систем|дизайн\p{L}* интерфейс|фронтенд|визуальн\p{L}* редактор/iu,
  coding:/\b(?:coding|code generation|writing (?:more )?code|ai-generated code)\b|генераци\p{L}* кода|код\p{L}*,? котор\p{L}* генериру|вайбкодинг/iu,
  testing:/\b(?:software testing|quality assurance|code quality|(?:regression|automated) testing|test automation|qa)\b|качеств\p{L}* кода|тестировани\p{L}* (?:по(?!\p{L})|софт)|автотест/iu,
  security:/\b(?:security|cybersecurity|privacy|data protection)\b|безопасност|приватност|защит\p{L}* данных/iu,
  fundraising:/\b(?:fundrais\w*|pitching|venture capital|accelerators?)\b|фандрайзинг|привлеч\p{L}* инвестици|акселератор/iu,
  networking:/\b(?:networking|matchmaking|partnering|partnerships?)\b|нетворкинг|партн[её]рств/iu,
};

const commonWords=new Set(`about find look search looking show week weeks month next this that these those event events meetup meetups berlin january
  february march april june july august september october november december join learn more best like want need help please going attend likes interests interesting general
  найди ищу ищем хочу увидеть узнай покажи перед после следующая следующей следующую неделя неделе неделю назад интерес интересно интересует интересуюсь
  интересуют найти которые будет можно нужно давай встреча встречи митап митапы митапов мероприятие мероприятия евент евенты берлин берлине
  этому этом это того что мне чтобы для развитие команду команда und der die das über treffen woche lern mehr link removed email phone`.split(/\s+/u));
const rejectInterest=/(?:\b(?:not interested in|(?:don['’]t|do not) want|avoid|skip|exclude)\b|(?:^|\s)(?:не (?:интересуюсь|интересует\p{L}*|хочу|ищу)|только не|исключи\p{L}*))\s+/iu;

function features(value:string) {
  const result=new Map<string,number>();
  const facets=extractFacets(value);
  for(const facet of [...facets.topics,...facets.roles,...facets.stages])result.set(facet,1);
  for(const [topic,pattern] of Object.entries(topics))if(pattern.test(value))result.set(topic,1);
  if(result.has('llm')||result.has('agents')||result.has('rag'))result.set('ai',1);
  for(const word of value.normalize('NFKC').toLowerCase().match(/[\p{L}][\p{L}\p{N}+#-]{3,}/gu) ?? []) {
    if(commonWords.has(word)||result.has(word)||extractFacets(word).geographies.length)continue;
    result.set(word,.35);
  }
  return result;
}

const weights={chat:2,saved:3,upcoming:4,import:3,calendar:1};
type Signal={kind:keyof typeof weights;text:string;seen_at:Date};
type EventPage={event:EventInfo;description:string;recommendations?:Answer['recommendations']};

export function eventReasonTopics(pages:EventPage[],goal:string) {
  const profile=features(permittedChatText(goal));
  const advertised=features(pages.map(page=>page.event.name+' '+page.description).join(' '));
  return [...profile].flatMap(([topic,weight])=>weight===1&&advertised.has(topic)?[topic]:[]).slice(0,8);
}

export function eventFitReason(page:EventPage,goal:string,russian:boolean) {
  const wanted=features(permittedChatText(goal));
  const lines=[...(page.recommendations?.talks ?? []).map(item=>item.title),
    ...(page.description.match(/[^.!?]+[.!?]?/gu) ?? [])]
    .map(line=>line.trim()).filter(line=>line.length>=16&&line.length<=220);
  const match=lines.find(line=>[...features(line)].some(([word])=>wanted.has(word)));
  if(match)return russian?'По твоим интересам в программе есть «'+match.replace(/[.!?]+$/u,'')+'».':
    '“'+match.replace(/[.!?]+$/u,'')+'” matches your interests.';
  return lines[0];
}

async function historySignals(db:Pool,owner:string) {
  const {rows}=await db.query<Signal>(`
    (SELECT 'chat' AS kind, concat_ws(' ',t.question,e.info->>'name') AS text,t.created_at AS seen_at
     FROM threads h JOIN turns t ON t.thread_id=h.id JOIN briefs b ON b.id=t.brief_id AND b.owner=h.owner
     LEFT JOIN connections c ON c.id=b.connection_id AND c.owner=h.owner
     LEFT JOIN topic_threads x ON x.thread_id=h.id AND x.owner=h.owner
     LEFT JOIN events e ON e.id=x.context->>'event_id' AND e.id<>'beforehi-demo-program'
     WHERE h.owner=$1 AND (b.connection_id IS NULL OR ${grantActive})
       AND (b.answer->'missing' ? 'topic_discussion') IS DISTINCT FROM true
     ORDER BY t.created_at DESC,t.id DESC LIMIT 300)
    UNION ALL
    (SELECT CASE WHEN s.upcoming THEN 'upcoming' ELSE 'saved' END,
       concat_ws(' ',COALESCE(e.info->>'name',b.title),b.subject,left(b.answer->>'detail',600)),s.saved_at
     FROM bookmarks s JOIN briefs b ON b.id=s.brief_id AND b.owner=s.owner
     LEFT JOIN events e ON e.id=s.event_id LEFT JOIN connections c ON c.id=b.connection_id AND c.owner=s.owner
     WHERE s.owner=$1 AND (b.connection_id IS NULL OR ${grantActive})
       AND b.answer->>'outcome'='supported' AND COALESCE(s.event_id,b.answer #>> '{event,id}') IS DISTINCT FROM 'beforehi-demo-program'
     ORDER BY s.saved_at DESC,s.id DESC LIMIT 200)
    UNION ALL
    (SELECT 'import',concat_ws(' ',COALESCE(e.info->>'name',b.title),left(b.answer->>'detail',600)),j.created_at
     FROM work_jobs j LEFT JOIN events e ON e.id=j.result->>'event_id'
     LEFT JOIN briefs b ON b.id::text=j.result->>'brief_id' AND b.owner=j.owner
     LEFT JOIN connections c ON c.id=j.connection_id AND c.owner=j.owner
     WHERE j.owner=$1 AND j.kind='event' AND j.state IN ('done','partial') AND j.input ? 'eventUrl'
       AND j.result->>'synthetic' IS DISTINCT FROM 'true' AND (j.connection_id IS NULL OR ${grantActive})
     ORDER BY j.created_at DESC,j.id DESC LIMIT 200)
    UNION ALL
    (SELECT 'calendar',m.title,m.starts_at
     FROM meetings m JOIN connections c ON c.id=m.connection_id AND c.owner=m.owner
     WHERE m.owner=$1 AND ${grantActive}
     ORDER BY m.starts_at DESC,m.id DESC LIMIT 200)`,[owner]);
  return rows;
}

export async function rankEventSearch<T extends EventPage>(db:Pool,owner:string,topic:string,
  profile:{about:string;goal:string;source_about?:string},pages:T[],currentGoal='') {
  const chronological=(a:T,b:T)=>Date.parse(a.event.start)-Date.parse(b.event.start);
  if(!pages.length||pages.length===1&&!currentGoal)return pages;
  const required=features(topic);
  const goalSignals=[...features(currentGoal)].flatMap(([feature,specificity])=>
    specificity===1&&feature!=='networking'?[feature]:[]);
  const requested=features(currentGoal);
  const explicit=new Map<string,number>();
  const learned=new Map<string,number>();
  const add=(target:Map<string,number>,text:string,strength:number,negatable:boolean)=>{
    const [affirmed,declined]=negatable?text.split(rejectInterest,2):[text];
    for(const [value,sign] of [[affirmed,1],[declined,-1]] as const) {
      if(!value)continue;
      for(const [feature,specificity] of features(value)) {
        if(required.has(feature))continue;
        target.set(feature,(target.get(feature) ?? 0)+sign*strength*specificity);
      }
    }
  };
  add(explicit,permittedChatText(profile.about),5,true);
  add(explicit,permittedChatText(profile.source_about??''),3,true);
  add(explicit,permittedChatText(profile.goal),9,true);
  add(explicit,permittedChatText(currentGoal),16,true);

  const seen=new Set<string>();
  const now=Date.now();
  const rows=await historySignals(db,owner);
  for(const row of rows) {
    const text=permittedChatText(row.text);
    const subject=(row.kind==='chat'?eventDiscoveryRequest(text)?.topic ?? text:text).trim();
    const key=row.kind+' '+subject.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu,' ').trim();
    if(!subject||seen.has(key))continue;
    seen.add(key);
    const ageDays=Math.max(0,now-row.seen_at.getTime())/86_400_000;
    const recency=Math.max(.35,1/(1+ageDays/90));
    add(learned,subject,weights[row.kind]*recency,row.kind==='chat');
  }

  const scored=pages.flatMap(page=>{
    const title=features(page.event.name);
    const programme=[...(page.recommendations?.meetings ?? []),...(page.recommendations?.talks ?? [])]
      .map(item=>[item.title,item.subtitle,item.excerpt].filter(Boolean).join(' '));
    const publicDescription=[page.event.name,page.description,...programme].join(' ');
    const terms=features(publicDescription);
    if(goalSignals.length&&!goalSignals.some(feature=>terms.has(feature)))return [];
    const currentScore=[...terms].reduce((sum,[feature,specificity])=>sum+specificity*(requested.get(feature)??0),0);
    const investorsBound=goalSignals.includes('investor')&&
      /\b(?:pitch(?:es|ing)? (?:in front of|to|before)|network(?:ing)? with|meet)\b.{0,55}\b(?:investors|business angels?|venture capitalists)\b|\b(?:investors|business angels?)\b.{0,40}\b(?:will (?:attend|join|judge|speak)|panel|jury)\b|(?:питч|выступ)\p{L}*.{0,35}перед инвестор|нетворкинг с инвестор/iu.test(publicDescription);
    const matches=[...terms].map(([feature,specificity])=>{
      const weight=(explicit.get(feature) ?? 0)+Math.min(6,Math.max(-6,learned.get(feature) ?? 0));
      return weight*Math.sqrt(specificity)*(title.has(feature)?1.2:1);
    });
    const contribution=(sign:number)=>matches.map(weight=>weight*sign).filter(weight=>weight>0)
      .sort((a,b)=>b-a).slice(0,5).reduce((score,weight,index)=>score+weight/(1+.5*index),0);
    return [{page,currentScore,investorsBound,score:contribution(1)-contribution(-1)}];
  });
  return scored.sort((a,b)=>Number(b.investorsBound)-Number(a.investorsBound)||b.currentScore-a.currentScore||
    b.score-a.score||chronological(a.page,b.page)).map(item=>item.page);
}

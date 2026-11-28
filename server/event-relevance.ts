import type { Pool } from 'pg';
import { permittedChatText } from './chat-title.ts';
import { selectUserContext } from './user-memory.ts';
import { extractFacets } from './facets.ts';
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

export async function rankEventSearch<T extends EventPage>(db:Pool,owner:string,topic:string,
  profile:{about:string;goal:string;source_about?:string},pages:T[],currentGoal='',memory?:ReadonlyArray<{kind:string;text:string;historical?:boolean;date?:string}>) {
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
  const facts=memory??(await selectUserContext(db,owner,topic+' '+currentGoal,{limit:30})).facts;
  const strengths:Record<string,number>={goal:9,about:5,project:3,interest:4,upcoming:4,saved:3,import:3,calendar:1,inferred:1};
  for(const fact of facts){
    if(fact.historical||['note','marked','correction'].includes(fact.kind))continue;
    const direct=fact.kind==='goal'||fact.kind==='about';
    const age=fact.date?Math.max(0,Date.now()-Date.parse(fact.date))/86_400_000:0;
    const recency=direct||!Number.isFinite(age)?1:Math.max(.25,1/(1+age/90));
    const positive=fact.kind==='goal'?fact.text.split(/(?:\binstead of\b|\sвместо\s)/iu,1)[0]:fact.text;
    add(direct?explicit:learned,permittedChatText(positive),(strengths[fact.kind]??2)*recency,true);
  }

  add(explicit,permittedChatText(currentGoal),16,true);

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

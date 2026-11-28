import type { HomeCard } from './chat-home.ts';

const oneLine=(value:string,limit:number)=>value.replace(/\s+/gu,' ').trim().slice(0,limit).replace(/[\s,;.!?]+$/u,'');
const goalPhrase=/(?:^|[,.;]\s*|\s+(?:и\s+|and\s+)?)(?=(?:я\s+)?(?:ищу|хочу|мне нужны?|my goal is|i want to|i(?:['’]m| am) looking for|looking for|i need)\s)/iu;

export function describeProfileNote(value:string) {
  const text=oneLine(value,640);
  const boundary=goalPhrase.exec(text);
  if(!boundary)return {about:oneLine(text,320),goal:''};
  return {about:oneLine(text.slice(0,boundary.index),320),goal:oneLine(text.slice(boundary.index+boundary[0].length),320)};
}

export function firstProfileQuestion(profile:{about:string;goal:string;source_about?:string},event?:Pick<HomeCard,'kind'|'title'|'draft'|'eventUrl'>,language='') {
  const about=oneLine((profile.about||profile.source_about||'').split(/;\s/u)[0],135);
  const goal=oneLine(profile.goal,120);
  if(!about&&!goal&&!event)return;
  const russian=/^ru(?:-|$)/iu.test(language)||/\p{Script=Cyrillic}/u.test(about+' '+goal);
  const title=event&&oneLine(event.title,160);
  const isEvent=event?.kind==='event';
  const question=title?(russian?(isEvent?'С кем стоит познакомиться на «'+title+'»?':'Как подготовиться к встрече «'+title+'»?'):
    (isEvent?'Who should I meet at '+title+'?':'How should I prepare for '+title+'?')):
    (russian?'Какие мероприятия подойдут для моей цели?':'Which events would be most useful for what I’m working on?');
  const context=[];
  const sentence=(value:string)=>value.charAt(0).toUpperCase()+value.slice(1)+'.';
  if(about)context.push(russian?sentence(/^(?:я|делаю|строю|разрабатываю|работаю|создаю)\b|^(?:я|делаю|строю|разрабатываю|работаю|создаю)\s/iu.test(about)?about:'Мой проект — '+about):
    sentence(/^i(?:['’]m|\s)/iu.test(about)?about:'I’m working on '+about));
  if(goal)context.push(russian?sentence(/^(?:я |ищу |хочу |мне )/iu.test(goal)?goal:'Моя цель — '+goal):
    sentence(/^i(?:['’]m|\s)|^my goal/iu.test(goal)?goal:'My goal is '+goal));
  if(isEvent&&!event.draft.context&&event.eventUrl)context.push(event.eventUrl);
  return {text:[question,...context].join(' '),context:event?.draft.context};
}

import type { ChatContext, History, HomeEvent, Meeting } from './beforehi-client';

type Draft = { text:string; context?:ChatContext };
export type HomeCard = {
  id:string;
  kind:'calendar'|'event';
  title:string;
  source:string;
  detail?:string;
  startsAt:string;
  timeZone?:string;
  eventUrl?:string;
  draft:Draft;
};
type Suggestion = { id:'person'|'event'|'meeting'; label:string; draft:Draft };
const recentWindow = 30 * 86_400_000;
const normalized = (text:string) => text.trim().toLowerCase().replace(/\s+/gu,' ');
const calendarSource = (provider:string) => provider==='google_calendar' ? 'Google Calendar' : provider==='ics' ? 'Calendar file' : 'Calendar';
const dateOrder = (a:string,b:string) => Date.parse(a) - Date.parse(b);
const lumaSlug = (url?:string) => url?.match(/^https:\/\/(?:luma\.com|lu\.ma)\/([\w-]+)\/?(?:[?#].*)?$/i)?.[1];

const eventDraft = (title:string,url?:string,eventId?:string):Draft => ({
  text:'Who should I meet at '+title+'?'+(!eventId&&url?' '+url:''),
  context:eventId ? {event_id:eventId} : undefined,
});

export function historyItemKind({question='',brief}:{question?:string;brief:History['brief']}) {
  if(/^(?:help me prep for|brief me for my next meeting|prepare (?:me )?for (?:this|my|a) meeting)\b/i.test(question.trim()))return 'meeting';
  if(/\b(?:who should i meet at|find people to meet at|who(?:['’]s| is) (?:attending|speaking at)|(?:guest|speaker) list)\b|(?:кто (?:ид[её]т|будет|выступает) на|с кем познакомиться на)/iu.test(question))return 'event';
  if(brief.subject.split('|',1)[0].trim()||brief.answer.candidates?.length)return 'person';
  if(brief.answer.evidence.some(source=>source.label.startsWith('Luma · ')&&lumaSlug(source.url))||
    question.split(/\s+/u).some(word=>lumaSlug(word.replace(/[).,!?]+$/u,''))))return 'event';
  return 'question';
}

export function chatHome(meetings:Meeting[],events:HomeEvent[],history:History[],now=Date.now()) {
  const upcoming:HomeCard[] = meetings.filter(item=>Date.parse(item.starts_at)>=now).map(item=>({
    id:'meeting:'+item.id,kind:'calendar',title:item.title,source:calendarSource(item.provider),startsAt:item.starts_at,
    eventUrl:item.event_url ?? undefined,draft:{text:'Help me prep for '+item.title+'.',context:{meeting_id:item.id}},
  }));
  for(const event of events) {
    const startsAt=event.starts_at;
    if(!startsAt||!(Date.parse(startsAt)>=now))continue;
    const slug=lumaSlug(event.url);
    const duplicate=upcoming.some(item=>{
      const previousSlug=lumaSlug(item.eventUrl);
      if(slug&&previousSlug)return slug===previousSlug;
      return item.kind==='calendar'&&normalized(item.title)===normalized(event.title)&&
        (dateOrder(item.startsAt,startsAt)===0||item.startsAt.slice(0,10)===startsAt.slice(0,10));
    });
    if(duplicate)continue;
    upcoming.push({id:'event:'+event.url,kind:'event',title:event.title,source:'Luma',detail:event.city,
      startsAt,timeZone:event.timezone,eventUrl:event.url,draft:eventDraft(event.title,event.url,event.event_id)});
  }
  upcoming.sort((a,b)=>dateOrder(a.startsAt,b.startsAt));
  const [name,company]=history.filter(item=>Date.parse(item.created_at)>=now-recentWindow&&
    item.brief.answer.outcome!=='unavailable'&&item.brief.answer.outcome!=='ambiguous'&&historyItemKind(item)==='person')
    .sort((a,b)=>dateOrder(b.created_at,a.created_at))
    .map(item=>item.brief.subject.split('|').map(part=>part.trim()))
    .find(([name])=>name) ?? [];
  const event=upcoming.find(item=>item.kind==='event'||lumaSlug(item.eventUrl));
  const meeting=upcoming.find(item=>item.kind==='calendar');
  const suggestions:Suggestion[]=[
    {id:'person',label:name?'What should I know about '+name+'?':'Look up someone I’m meeting',
      draft:{text:name?'What should I know about '+[name,company].filter(Boolean).join(' from ')+'?':'What should I know about '}},
    {id:'event',label:event?'Who should I meet at '+event.title+'?':'Find people to meet at an event',
      draft:event?.kind==='event'?event.draft
        :event?eventDraft(event.title,event.eventUrl):{text:'Who should I meet at '}},
    {id:'meeting',label:meeting?'Brief me for my next meeting':'Help me prep for a meeting',
      draft:meeting?.draft??{text:'Help me prep for a meeting with '}},
  ];
  return {cards:upcoming.slice(0,3),upcoming,suggestions};
}

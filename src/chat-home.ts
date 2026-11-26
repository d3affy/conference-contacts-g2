import type { ChatContext, History, HomeEvent, Meeting } from './beforehi-client';

type Draft = { text:string; context?:ChatContext };
type CardAction = { draft:Draft } | { briefId:string; threadId:string };
export type HomeCard = {
  id:string;
  kind:'calendar'|'event'|'person';
  title:string;
  source?:string;
  detail?:string;
  startsAt?:string;
  timeZone?:string;
  isUpcoming?:boolean;
  seenAt?:string;
  eventUrl?:string;
  action:CardAction;
};
type Suggestion = { id:'person'|'event'|'meeting'; label:string; draft:Draft };
const recentWindow = 30 * 86_400_000;
const normalized = (text:string) => text.trim().toLowerCase().replace(/\s+/gu,' ');
const calendarSource = (provider:string) => provider==='google_calendar' ? 'Google Calendar' : provider==='ics' ? 'Calendar file' : 'Calendar';
const dateOrder = (a:string|undefined,b:string|undefined) => Date.parse(a ?? '') - Date.parse(b ?? '');
const isLuma = (url:string) => /^https:\/\/(?:luma\.com|lu\.ma)\/[\w-]+\/?(?:[?#].*)?$/i.test(url);

const eventDraft = (title:string,url?:string,eventId?:string):Draft => ({
  text:'Who should I meet at '+title+'?'+(!eventId&&url?' '+url:''),
  context:eventId ? {event_id:eventId} : undefined,
});

export function chatHome(meetings:Meeting[],events:HomeEvent[],history:History[],now=Date.now()) {
  const upcoming:HomeCard[] = meetings.filter(item=>Date.parse(item.ends_at ?? item.starts_at)>now).map(item=>({
    id:'meeting:'+item.id,kind:'calendar',title:item.title,source:calendarSource(item.provider),startsAt:item.starts_at,
    eventUrl:item.event_url ?? undefined,isUpcoming:true,action:{draft:{text:'Help me prep for '+item.title+'.',context:{meeting_id:item.id}}},
  }));
  const recent:HomeCard[] = [];
  const cutoff=now-recentWindow;
  for(const event of events) {
    if(upcoming.some(item=>item.eventUrl===event.url ||
      (normalized(item.title)===normalized(event.title)&&item.startsAt?.slice(0,10)===event.starts_at?.slice(0,10))))continue;
    const isUpcoming=Date.parse(event.ends_at ?? event.starts_at ?? '')>now;
    const card:HomeCard={id:'event:'+event.url,kind:'event',title:event.title,source:'Luma',detail:event.city,isUpcoming,
      startsAt:event.starts_at,timeZone:event.timezone,seenAt:event.seen_at,eventUrl:event.url,
      action:{draft:eventDraft(event.title,event.url,event.event_id)}};
    if(isUpcoming) upcoming.push(card);
    else if(Date.parse(event.seen_at)>=cutoff)recent.push(card);
  }
  for(const item of history) {
    const { brief }=item;
    if(Date.parse(item.created_at)<cutoff||!Number.isFinite(Date.parse(item.created_at))||
      brief.answer.outcome==='unavailable'||brief.answer.outcome==='ambiguous')continue;
    const [name,company]=brief.subject.split('|').map(part=>part.trim());
    const source=brief.answer.evidence.find(value=>isLuma(value.url)&&value.label.startsWith('Luma · '));
    if(!name&&!source) continue;
    if(!name&&source&&[...upcoming,...recent].some(card=>card.eventUrl===source.url)) continue;
    const title=name || source?.label.slice('Luma · '.length).trim() || brief.title;
    if(!title)continue;
    recent.push({id:'history:'+item.id,kind:name?'person':'event',title,detail:company||undefined,
      seenAt:item.created_at,source:!name?'Luma':undefined,eventUrl:!name?source?.url:undefined,
      action:{briefId:brief.id,threadId:item.thread_id}});
  }
  upcoming.sort((a,b)=>dateOrder(a.startsAt,b.startsAt));
  recent.sort((a,b)=>dateOrder(b.seenAt,a.seenAt));
  const unique=new Set<string>();
  const distinctRecent=recent.filter(item=>{
    const key=item.eventUrl||item.kind+':'+normalized(item.title)+'|'+normalized(item.detail ?? '');
    if(unique.has(key))return false;
    unique.add(key);
    return true;
  });
  const upcomingCards=upcoming.slice(0,Math.max(2,4-distinctRecent.length));
  const recentCards=distinctRecent.slice(0,4-upcomingCards.length);
  if(recentCards.length>1&&recentCards.every(card=>card.kind===recentCards[0].kind)) {
    const other=distinctRecent.find(card=>card.kind!==recentCards[0].kind);
    if(other)recentCards[recentCards.length-1]=other;
  }
  const person=distinctRecent.find(item=>item.kind==='person');
  const event=[...upcoming,...distinctRecent].find(item=>item.kind==='event'||item.eventUrl);
  const meeting=upcoming.find(item=>item.kind==='calendar');
  const suggestions:Suggestion[]=[
    {id:'person',label:person?'What should I know about '+person.title+'?':'Look up someone I’m meeting',
      draft:{text:person?'What should I know about '+[person.title,person.detail].filter(Boolean).join(' from ')+'?':'What should I know about '}},
    {id:'event',label:event?'Who should I meet at '+event.title+'?':'Find people to meet at an event',
      draft:event?.kind==='event'&&'draft' in event.action?event.action.draft
        :event?eventDraft(event.title,event.eventUrl):{text:'Who should I meet at '}},
    {id:'meeting',label:meeting?'Brief me for my next meeting':'Help me prep for a meeting',
      draft:meeting&&'draft' in meeting.action?meeting.action.draft:{text:'Help me prep for a meeting with '}},
  ];
  const cards=[...upcomingCards,...recentCards,...upcoming.slice(upcomingCards.length),
    ...distinctRecent.filter(card=>!recentCards.includes(card))];
  return {cards,suggestions};
}

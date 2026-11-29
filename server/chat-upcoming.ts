import type { Pool } from 'pg';
import { listUpcomingForOwner } from './calendar.ts';
import { validTimezone } from './chat-context.ts';

export type UpcomingChoices={from:string;through:string;timezone:string;ids:string[]};
type WindowResult=Awaited<ReturnType<typeof listUpcomingForOwner>>;
export type UpcomingResult={window:UpcomingChoices;items:WindowResult;mode:'identify'|'list'};

function localDate(value:unknown) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return;
  const date=new Date(value+'T00:00:00Z');
  if(Number.isFinite(+date)&&date.toISOString().slice(0,10)===value)return value;
}

export async function resolveUpcoming(db:Pool,owner:string,args:unknown,zone:string,choice?:{window:UpcomingChoices;id:string}):Promise<UpcomingResult|undefined> {
  const input=args&&typeof args==='object'?args as Record<string,unknown>:{};
  const timezone=choice?.window.timezone??validTimezone(zone)??validTimezone(input.timezone)??'UTC';
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:timezone}).format(new Date());
  const from=choice?.window.from??localDate(input.from??today);
  const through=choice?.window.through??localDate(input.through??from);
  if(!from||!through||through<from)return;
  const mode=input.purpose==='list'?'list':'identify';
  const rows=await listUpcomingForOwner(db,owner,{from,through,timezone},20);
  const items=choice?rows.filter(r=>r.id===choice.id):rows;
  return {mode,items,window:{from,through,timezone,ids:items.map(r=>r.id)}};
}

export function upcomingSummary(result:UpcomingResult,russian:boolean) {
  const {items,mode,window}=result;
  if(!items.length)return russian?'В Upcoming за этот период нет предстоящих мероприятий.':'There are no upcoming events in your schedule for that period.';
  const dates=new Intl.DateTimeFormat(russian?'ru':'en',{timeZone:window.timezone,month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  const labels=items.map((row,i)=>{
    const status=row.registration_status;
    const qualifier=status==='pending'?(russian?'заявка на рассмотрении':'pending approval'):
      status==='waitlisted'?(russian?'лист ожидания':'waitlisted'):status==='unknown'?(russian?'статус участия неизвестен':'RSVP unknown'):'';
    return (items.length>1?(i+1)+'. ':'')+row.title+' · '+dates.format(row.starts_at)+(qualifier?' · '+qualifier:'');
  });
  if(mode==='identify'&&items.length>1)labels.push(russian?'О каком из этих мероприятий ты спрашиваешь?':'Which of these events do you mean?');
  return labels.join('\n');
}

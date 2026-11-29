import { createBeforehiWorkflow } from './beforehi-workflow.ts';
import { chatHome } from './chat-home.ts';
import type { BookmarkState, Brief, ChatHistory, HomeEvent, Meeting, Page, TopicRef } from './beforehi-client.ts';

export type Lens = 'saved' | 'upcoming' | 'history';
export type LensRow = { id:string; label:string; ref:TopicRef };
export type ResultRow = {label:string; ref:TopicRef; saveId?:string} | {label:string; question:string};
export type GlassesRequest = <T>(path:string,method?:string,value?:unknown,extra?:Record<string,string>)=>Promise<T>;

export function answerRows(brief:Brief,question:string):ResultRow[] {
  const {answer}=brief;
  const rows:ResultRow[]=[];
  for(const event of answer.events ?? []) rows.push({label:event.name,ref:{kind:'brief',brief_id:event.brief_id},saveId:event.brief_id});
  for(const choice of answer.event_choices ?? []) rows.push({label:choice.name,
    question:(question || 'Tell me about this event').slice(0,Math.max(0,798-choice.url.length))+' '+choice.url});
  for(const person of answer.candidates ?? []) rows.push({label:[person.name,person.organization].filter(Boolean).join(' · '),
    question:[person.name,person.organization].filter(Boolean).join(' at ')});
  for(const group of ['meetings','talks'] as const) {
    for(const [index,item] of (answer.recommendations?.[group] ?? []).entries()) {
      rows.push({label:item.title,ref:item.brief_id?{kind:'brief',brief_id:item.brief_id}:{kind:'recommendation',brief_id:brief.id,group,index},saveId:item.brief_id});
    }
  }
  return rows;
}

export class GlassesLibrary {
  private readonly workflow;
  constructor(private readonly request:GlassesRequest) {this.workflow=createBeforehiWorkflow(request);}

  async load(lens:Lens,cursor?:string):Promise<{title:string;rows:LensRow[];nextCursor?:string|null}> {
    if(lens==='upcoming') {
      const [meetings,events,bookmarks]=await Promise.all([this.request<Page<Meeting>>('/meetings'),
        this.request<Page<HomeEvent>>('/home-events'),this.workflow.loadCards({limit:1})]);
      const savedEvents=new Map(bookmarks.events?.map(entry=>[entry.event_id,entry.brief_id]));
      const rows=chatHome(meetings.items,events.items,[]).upcoming.map((item):LensRow=>{
        const eventId=item.draft.context?.event_id;
        const savedBrief=eventId&&savedEvents.get(eventId);
        let ref:TopicRef={kind:'event',event_id:eventId,url:item.eventUrl};
        if(item.kind==='calendar')ref={kind:'meeting',meeting_id:item.id.slice(8)};
        else if(savedBrief)ref={kind:'brief',brief_id:savedBrief};
        return {id:item.id,label:item.registrationLabel?item.registrationLabel+' · '+item.title:item.title,ref};
      });
      return {title:'Upcoming',rows};
    }
    if(lens==='saved') {
      const page=await this.workflow.loadCards({limit:8,cursor});
      return {title:'Saved',nextCursor:page.next_cursor,rows:page.items.map(item=>({id:item.id,
        label:(item.pinned?'Pinned · ':'')+item.brief.title,ref:{kind:'brief',brief_id:item.brief.id}}))};
    }
    const page=await this.request<Page<ChatHistory>>('/chat/history?limit=8'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
    return {title:'History',nextCursor:page.next_cursor,rows:page.items.map(item=>({id:item.thread_id,label:item.title||item.question,
      ref:{kind:'thread',thread_id:item.thread_id,brief_id:item.brief.id}}))};
  }

  async getBookmark(brief:Brief) {
    return (await this.request<{bookmark:BookmarkState|null}>('/briefs/'+encodeURIComponent(brief.id)+'/bookmark')).bookmark;
  }
  save(brief:Brief) {return this.workflow.saveCard(brief.id);}
  update(bookmark:BookmarkState,change:{pinned:boolean}|{upcoming:boolean}) {
    return this.request('/bookmarks/'+encodeURIComponent(bookmark.id),'PATCH',change,{'if-match':'"'+bookmark.version+'"'});
  }
  remove(bookmark:BookmarkState) {return this.request('/bookmarks/'+encodeURIComponent(bookmark.id),'DELETE');}
}

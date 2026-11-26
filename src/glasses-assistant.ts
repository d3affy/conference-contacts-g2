import { waitForJob } from './beforehi-client';
import type {Bookmark,Brief,ChatContext,ChatThread,Meeting,Page,Pairing,Started} from './beforehi-client';
import type {HttpConferenceRepository} from './http-repository';
import {escapeHtml as e,safeHref} from './mini-ui';

export type GlassesAction = 'bh-open'|'bh-back'|'bh-select'|'bh-save'|'bh-question'|'bh-voice';
export type GlassesView = {
  active:boolean; title:string; info:string; busy:string; voice:string; error:string; badge:string;
  rows:{id:string;label:string}[]; brief?:Brief; saved:boolean; pairing?:Pairing;
};

export class GlassesAssistant {
  private page:'home'|'saved'|'pair'|'detail'|'choose'='home';
  private work:GlassesView={active:false,title:'BeforeHi',info:'',busy:'',error:'',voice:'',badge:'',rows:[],saved:false};
  private timer:number|undefined;
  private thread:string|undefined;
  private linked=false;

  constructor(private readonly repository:HttpConferenceRepository,private readonly redraw:()=>void) {}
  snapshot():GlassesView {return this.work;}
  private data<T>(path:string,method='GET',value?:unknown) {return this.repository.beforehi<T>(path,method,value);}

  private update(fields:Partial<GlassesView>) {
    this.work={...this.work,...fields};
    this.redraw();
  }

  private async home() {
    this.page='home';
    const [upcoming,session,recent]=await Promise.all([this.data<Page<Meeting>>('/meetings'),this.data<{linked:boolean}>('/session'),
      this.data<{thread_id:string|null}>('/chat/recent').catch(()=>null)]);
    this.linked=session.linked;
    this.update({title:'BeforeHi',info:this.linked?'Linked to Telegram':'Link Telegram to bring your meetings and saved cards here.',
      brief:undefined,saved:false,pairing:undefined,rows:[
        ...upcoming.items.slice(0,3).map(meeting=>({id:'meeting:'+meeting.id,label:meeting.title})),
        {id:'saved',label:'Saved cards'},...(recent?.thread_id?[{id:'chat:'+recent.thread_id,label:'Latest conversation'}]:[]),
        {id:'pair',label:this.linked?'Device pairing':'Link Telegram'},
      ]});
  }

  private async pinScreen() {
    this.page='saved';
    const result=await this.data<Page<Bookmark>>('/bookmarks?limit=8');
    this.update({title:'Saved cards',rows:result.items.map(item=>({id:'card:'+item.brief_id,label:item.brief.title})),
      brief:undefined,pairing:undefined,info:result.items.length?'Open a card to read its source.':'Save a brief here or from your Telegram Mini App.'});
  }

  private stopPairing() {
    if(this.timer!==undefined) clearInterval(this.timer);
    this.timer=undefined;
  }

  private async pair() {
    this.stopPairing();
    this.page='pair';
    const pairing=await this.data<Pairing>('/pairings','POST');
    this.update({title:'Link Telegram',brief:undefined,rows:[],info:'Settings → Link glasses',pairing,badge:''});
    this.timer=window.setInterval(()=>void this.pairState(pairing.pairing_id),1400);
  }

  private async pairState(id:string) {
    if(this.page!=='pair'||!this.work.active) return;
    try {
      const result=await this.data<Pairing>('/pairings/'+id);
      if(this.page!=='pair'||this.work.pairing?.pairing_id!==id) return;
      if(result.status==='linked') {
        this.stopPairing();
        await this.home();
        this.update({badge:'Telegram linked'});
      } else if(result.status==='expired') {
        this.stopPairing();
        this.update({pairing:undefined,rows:[{id:'pair',label:'Get a new code'}],info:'Link code expired.'});
      } else if(result.snapshot) {
        this.update({pairing:{...this.work.pairing,...result},title:'Move saved work?',
          info:result.snapshot.bookmarks+' cards · '+result.snapshot.conversations+' conversations',
          rows:[{id:'transfer',label:'Transfer to Telegram'},{id:'keep',label:'Keep separate'}]});
      }
    } catch { /* The next poll retries a temporary network error. */ }
  }

  private async openBrief(brief:Brief,thread?:string,saved=false) {
    this.page='detail';
    this.thread=thread ?? brief.thread_id;
    const candidates=brief.answer.candidates ?? [];
    if(brief.answer.outcome==='ambiguous'&&candidates.length) this.page='choose';
    this.update({brief,title:brief.title,info:brief.answer.hud,
      rows:this.page==='choose'?candidates.map(item=>({id:'choice:'+item.id,label:[item.name,item.organization].filter(Boolean).join(' · ')})):[],saved});
  }

  private async resolve(started:Started) {
    const from=Date.now();
    const job=await waitForJob(()=>this.data('/jobs/'+started.job_id),next=>this.update({busy:Date.now()-from>=8000&&this.linked?
      'Still researching · Continue in Telegram':next.stage}));
    if(!job.result?.brief) throw Error(job.stage || 'Brief is unavailable.');
    await this.openBrief(job.result.brief,job.result.thread_id ?? started.thread_id);
  }

  private async ask(message:string,context?:ChatContext,thread?:string) {
    await this.resolve(await this.data<Started>('/chat/turns','POST',{message,context,thread_id:thread,client_request_id:crypto.randomUUID()}));
  }

  async act(action:GlassesAction,id?:string,value?:string) {
    if(action==='bh-voice') {this.update({voice:value ?? ''});return;}
    if(action==='bh-back') {
      this.stopPairing();
      if(this.page==='home') {this.update({active:false,voice:''});return;}
      action='bh-open';
    }
    if(this.work.busy) return;
    this.update({active:true,busy:'Loading…',error:'',badge:'',voice:''});
    try {
      if(action==='bh-open') await this.home();
      else if(action==='bh-save' && this.work.brief && !this.work.saved) {
        await this.data('/bookmarks','POST',{brief_id:this.work.brief.id,client_action_id:crypto.randomUUID()});
        this.update({saved:true,badge:this.linked?'Saved to Telegram':'Saved on these glasses'});
      } else if(action==='bh-question' && value?.trim()) {
        await this.ask(value,this.work.brief&&!this.thread?{brief_id:this.work.brief.id}:undefined,this.page==='home'?undefined:this.thread);
      } else if(action==='bh-select' && id) {
        if(id==='pair') await this.pair();
        else if(id==='saved') await this.pinScreen();
        else if(id.startsWith('card:')) await this.openBrief(await this.data<Brief>('/briefs/'+encodeURIComponent(id.slice(5))),undefined,true);
        else if(id.startsWith('meeting:')) {this.thread=undefined;await this.ask('Prepare for this meeting',{meeting_id:id.slice(8)});}
        else if(id.startsWith('chat:')) {
          const thread=await this.data<ChatThread>('/chat/threads/'+encodeURIComponent(id.slice(5)));
          const latest=[...thread.items].reverse().find(turn=>turn.brief);
          if(latest?.brief) await this.openBrief(latest.brief,thread.thread_id);
          else throw Error('Still preparing. Open Telegram to see progress.');
        } else if(id.startsWith('choice:')) {
          const selected=this.work.brief?.answer.candidates?.find(entry=>entry.id===id.slice(7));
          if(selected)await this.ask([selected.name,selected.organization].filter(Boolean).join(' at '),undefined,this.thread);
        }
        else if((id==='transfer'||id==='keep')&&this.work.pairing?.snapshot) {
          const pair=this.work.pairing;
          const result=await this.data<Pairing>('/pairings/'+pair.pairing_id+'/legacy-choice','POST',{
            choice:id==='transfer'?'transfer_all':'keep_separate',revision:pair.snapshot?.revision,
          });
          if(result.status==='linked'||result.status==='cancelled') {
            this.stopPairing();await this.home();
            this.update({badge:result.status==='linked'?'Telegram linked':'Kept on separate devices'});
          } else this.update({badge:'Waiting for Telegram confirmation'});
        }
      }
    } catch(error) {this.update({error:error instanceof Error?error.message:'BeforeHi unavailable.'});}
    finally {this.update({busy:''});}
  }

  render(root:HTMLElement) {
    const model=this.work;
    const items=model.rows.map(row=>'<button class="event-card" data-bh="'+e(row.id)+'">'+e(row.label)+'</button>').join('');
    const sources=model.brief?.answer.evidence.filter(item=>safeHref(item.url)).map(item=>'<li><a target="_blank" rel="noopener noreferrer" href="'+e(safeHref(item.url))+'">'+e(item.label)+'</a></li>').join('') ?? '';
    root.innerHTML='<section class="beforehi-panel"><button type="button" class="quiet-button" data-bh=":back">‹ Back</button><h1>'+e(model.title)+'</h1>'+
      (model.badge||model.error||model.busy ? '<p role="status">'+e(model.error||model.busy||model.badge)+'</p>' : '')+
      (model.pairing?.code ? '<p class="beforehi-code">'+e(model.pairing.code)+'</p>' : '')+
      '<p>'+e(model.brief?.answer.detail ?? model.info)+'</p>'+items+(sources?'<ul>'+sources+'</ul>':'')+
      (model.brief&&this.linked&&/^[a-zA-Z0-9_]{5,32}$/.test(String(import.meta.env.VITE_TELEGRAM_BOT_USERNAME ?? ''))?
        '<a class="quiet-button" target="_blank" rel="noopener noreferrer" href="https://t.me/'+e(String(import.meta.env.VITE_TELEGRAM_BOT_USERNAME))+'">Continue in Telegram</a>':'')+
      (model.brief&&!model.saved&&model.brief.answer.outcome!=='unavailable'?'<button type="button" data-bh=":save" class="save-button">Save card</button>':'')+
      '<form id="beforehi-question"><label><span>Ask about this meeting or enter a name</span><input name="question" maxlength="800" required></label>'+
      '<button type="submit" class="save-button">Ask</button></form></section>';
    root.querySelectorAll<HTMLButtonElement>('button[data-bh]').forEach(button=>button.addEventListener('click',()=>{
      const id=button.dataset.bh;
      void this.act(id===':back'?'bh-back':id===':save'?'bh-save':'bh-select',id);
    }));
    root.querySelector<HTMLFormElement>('#beforehi-question')?.addEventListener('submit',event=>{
      event.preventDefault();
      const value=new FormData(event.currentTarget as HTMLFormElement).get('question');
      if(typeof value==='string') void this.act('bh-question',undefined,value);
    });
  }
}

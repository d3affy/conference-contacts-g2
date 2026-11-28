import { BeforehiError } from './beforehi-client';
import type {Brief,ChatContext,Meeting,Page,Pairing,TopicRef} from './beforehi-client';
import { createBeforehiWorkflow } from './beforehi-workflow';
import type {HttpConferenceRepository} from './http-repository';
import type {GlassesRoute} from './beforehi-plugin';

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
  private readonly workflow:ReturnType<typeof createBeforehiWorkflow>;
  private question?:AbortController;
  private actionRevision=0;

  constructor(private readonly repository:HttpConferenceRepository,private readonly redraw:()=>void) {
    this.workflow=createBeforehiWorkflow(repository.beforehi.bind(repository));
  }
  snapshot():GlassesView {return this.work;}
  route():GlassesRoute|undefined {
    if(!this.work.active||this.work.busy)return;
    if(this.work.error)return {kind:'error',message:this.work.error};
    if(this.page==='home')return {kind:'home'};
    if(this.page==='saved')return {kind:'saved'};
    if(this.page==='pair')return {kind:'pairing',pairing:this.work.pairing};
    if(this.work.brief)return {kind:'brief',brief:this.work.brief,threadId:this.thread};
  }

  presentBrief(brief:Brief,threadId?:string,saved=false) {
    this.leavePendingAction();
    this.openBrief(brief,threadId,saved);
  }

  openEventSearch() {
    this.leavePendingAction();
    this.page='home';
    this.update({active:false,busy:'',error:'',voice:'',badge:''});
  }

  private leavePendingAction() {
    this.stopPairing();
    this.question?.abort();
    this.question=undefined;
    this.actionRevision++;
    this.work={...this.work,busy:'',error:'',voice:'',badge:'',pairing:undefined};
  }

  private data<T>(path:string,method='GET',value?:unknown) {return this.repository.beforehi<T>(path,method,value);}

  private update(fields:Partial<GlassesView>) {
    this.work={...this.work,...fields};
    this.redraw();
  }

  private async home() {
    this.page='home';
    const [upcoming,session,recent]=await Promise.all([this.data<Page<Meeting>>('/meetings'),this.data<{linked:boolean}>('/session'),
      this.workflow.loadRecentChat().catch(()=>null)]);
    if(this.linked!==session.linked)this.workflow.resetSession();
    this.linked=session.linked;
    this.update({title:'BeforeHi',info:this.linked?'Linked to Telegram':'Link Telegram to bring your meetings and saved briefs here.',
      brief:undefined,saved:false,pairing:undefined,rows:[
        ...upcoming.items.slice(0,3).map(meeting=>({id:'meeting:'+meeting.id,label:meeting.title})),
        {id:'saved',label:'Saved briefs'},...(recent?.thread_id?[{id:'chat:'+recent.thread_id,label:'Latest conversation'}]:[]),
        {id:'pair',label:this.linked?'Device pairing':'Link Telegram'},
      ]});
  }

  private async pinScreen() {
    this.page='saved';
    const result=await this.workflow.loadCards({limit:8});
    this.update({title:'Saved briefs',rows:result.items.map(item=>({id:'card:'+item.brief_id,label:item.brief.title})),
      brief:undefined,pairing:undefined,info:result.items.length?'Open a brief to read its source.':'Save a brief here or from your Telegram Mini App.'});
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
          info:result.snapshot.bookmarks+' briefs · '+result.snapshot.conversations+' conversations',
          rows:[{id:'transfer',label:'Transfer to Telegram'},{id:'keep',label:'Keep separate'}]});
      }
    } catch { /* The next poll retries a temporary network error. */ }
  }

  private openBrief(brief:Brief,thread?:string,saved=false) {
    this.page='detail';
    this.thread=thread ?? brief.thread_id;
    const candidates=brief.answer.candidates ?? [];
    if(brief.answer.outcome==='ambiguous'&&candidates.length) this.page='choose';
    this.update({active:true,brief,title:brief.title,info:brief.answer.hud,
      rows:this.page==='choose'?candidates.map(item=>({id:'choice:'+item.id,label:[item.name,item.organization].filter(Boolean).join(' · ')})):[],saved});
  }

  private async ask(message:string,context?:ChatContext,thread?:string,topic?:TopicRef) {
    const controller=new AbortController();
    this.question=controller;
    try {
      if(topic) {
        const opened=await this.workflow.openTopic(topic,{prepare:false});
        controller.signal.throwIfAborted();
        thread=opened.thread_id;
        if(opened.brief?.answer.outcome==='supported') {
          await this.openBrief(opened.brief,thread);
          return;
        }
      }
      const started=await this.workflow.sendQuestion({message,context,threadId:thread});
      const result=await this.workflow.waitForBrief(started,{
        signal:controller.signal,
        onProgress:(next,elapsed)=>this.update({busy:elapsed>=8000&&this.linked?
          'Still researching · Continue in Telegram':next.stage}),
      });
      controller.signal.throwIfAborted();
      await this.openBrief(result.brief,result.thread_id);
    } finally {
      if(this.question===controller)this.question=undefined;
    }
  }

  async act(action:GlassesAction,id?:string,value?:string) {
    if(action==='bh-voice') {this.update({voice:value ?? ''});return;}
    if(action==='bh-back') {
      this.stopPairing();
      if(this.question) {
        this.question.abort();
        this.question=undefined;
        this.actionRevision++;
        this.update({busy:''});
      }
      if(this.page==='home') {this.update({active:false,voice:''});return;}
      action='bh-open';
    }
    if(this.work.busy) return;
    const revision=++this.actionRevision;
    this.update({active:true,busy:'Loading…',error:'',badge:'',voice:''});
    try {
      if(action==='bh-open') await this.home();
      else if(action==='bh-save' && this.work.brief && !this.work.saved) {
        await this.workflow.saveCard(this.work.brief.id);
        this.update({saved:true,badge:this.linked?'Saved to Telegram':'Saved on these glasses'});
      } else if(action==='bh-question' && value?.trim()) {
        await this.ask(value,this.work.brief&&!this.thread?{brief_id:this.work.brief.id}:undefined,this.page==='home'?undefined:this.thread);
      } else if(action==='bh-select' && id) {
        if(id==='pair') await this.pair();
        else if(id==='saved') await this.pinScreen();
        else if(id.startsWith('card:')) {
          const card=await this.workflow.loadBrief(id.slice(5));
          const topic=card.brief.answer.outcome==='unavailable'?undefined:await this.workflow.openTopic({
            kind:'brief',brief_id:card.brief.id,thread_id:card.thread_id ?? undefined,
          },{prepare:false});
          await this.openBrief(topic?.brief ?? card.brief,topic?.thread_id ?? card.thread_id,true);
        }
        else if(id.startsWith('meeting:')) {
          const meeting_id=id.slice(8);
          this.thread=undefined;
          await this.ask('Prepare for this meeting',{meeting_id},undefined,{kind:'meeting',meeting_id});
        }
        else if(id.startsWith('chat:')) {
          const thread=await this.workflow.loadThread(id.slice(5));
          const latest=[...thread.items].reverse().find(turn=>turn.brief);
          if(!latest?.brief)throw Error('Still preparing. Open Telegram to see progress.');
          const opened=await this.workflow.openTopic({kind:'brief',thread_id:thread.thread_id,brief_id:latest.brief.id},{prepare:false});
          await this.openBrief(opened.brief ?? latest.brief,opened.thread_id);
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
    } catch(error) {
      if(revision!==this.actionRevision)return;
      if(error instanceof BeforehiError&&error.status===401)this.workflow.resetSession();
      this.update({error:error instanceof Error?error.message:'BeforeHi unavailable.'});
    } finally {if(revision===this.actionRevision)this.update({busy:''});}
  }

}

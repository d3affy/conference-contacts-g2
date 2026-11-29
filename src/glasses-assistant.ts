import { BeforehiError } from './beforehi-client.ts';
import type { Brief, ChatAttachment, ChatTurn, OpenTopic, Pairing, TopicRef } from './beforehi-client.ts';
import { createBeforehiWorkflow } from './beforehi-workflow.ts';
import type { GlassesRoute } from './beforehi-plugin';
import { answerRows, GlassesLibrary, type GlassesRequest, type Lens } from './glasses-library.ts';
import { briefSections, GlassesBriefLens, type Section, type PendingBriefAction } from './glasses-brief.ts';
import { GlassesProfileClient } from './glasses-profile.ts';
import { isBriefWrite, lensTextPages, spokenControl, spokenDecision, spokenSelection, type Row } from './glasses-navigation.ts';

export type GlassesAction = 'bh-open'|'bh-back'|'bh-select'|'bh-save'|'bh-question'|'bh-voice'|'bh-person'|'bh-person-notes';
export type GlassesView = {
  active:boolean; title:string; info:string; busy:string; voice:string; error:string; badge:string;
  rows:Row[]; hint?:string; homeVoiceHint?:boolean; brief?:Brief; saved:boolean; pairing?:Pairing;
};
type Action = (signal:AbortSignal)=>void|Promise<void>;
type Speech = (text:string,signal:AbortSignal)=>void|Promise<void>;
type Item = Row & {run:Action; saveResult?:(signal:AbortSignal,upcoming:boolean)=>Promise<void>; result?:boolean};
type Panel = {title:string;info?:string;hint?:string;items:Item[];voice?:Speech;input?:boolean;decision?:boolean;
  route?:GlassesRoute;brief?:Brief;saved?:boolean;pairing?:Pairing};
type Screen = (signal:AbortSignal)=>Panel|Promise<Panel>;
type ConferenceDirectory = {available:()=>boolean;open:()=>void};
const item=(id:string,label:string,run:Action):Item=>({id,label,run});
const emptyPersonal=()=>({version:0,marked:false,notes:[]});
const future=(brief:Brief)=>Date.parse(brief.answer.event?.start ?? '')>=Date.now();

export class GlassesAssistant {
  private readonly request:GlassesRequest;
  private readonly workflow;
  private readonly library;
  private readonly profile;
  private controller?:AbortController;
  private current?:Screen;
  private panel?:Panel;
  private parents:Screen[]=[];
  private timer?:ReturnType<typeof setInterval>;
  private invitation?:Pairing;
  private preparing?:Promise<Pairing>;
  private attachments=new Map<string,ChatAttachment[]>();
  private sessionIdentity='';
  private work:Omit<GlassesView,'rows'>={active:false,title:'BeforeHi',info:'',busy:'',error:'',voice:'',badge:'',saved:false};

  constructor(repository:{beforehi:GlassesRequest},private readonly redraw:()=>void,private readonly directory?:ConferenceDirectory) {
    this.request=repository.beforehi.bind(repository);
    this.workflow=createBeforehiWorkflow(this.request);
    this.library=new GlassesLibrary(this.request);
    this.profile=new GlassesProfileClient(this.request);
  }
  snapshot():GlassesView {return {...this.work,rows:this.visibleItems().map(({id,label})=>({id,label}))};}
  route():GlassesRoute|undefined {return this.work.active&&!this.work.busy?this.panel?.route:undefined;}
  private visibleItems() {
    const items=this.panel?.items??[];
    return this.panel?.route?.kind==='home'&&!this.directory?.available()
      ?items.filter(row=>row.id!=='directory')
      :items;
  }
  private update(fields:Partial<typeof this.work>) {this.work={...this.work,...fields};this.redraw();}
  private stopTimer() {clearInterval(this.timer);this.timer=undefined;}

  private async run(action:Action,interrupt=false) {
    if(this.work.busy&&!interrupt)return;
    this.controller?.abort();
    const controller=new AbortController();
    this.controller=controller;
    this.update({active:true,busy:'Loading…',error:'',voice:'',badge:''});
    try {await action(controller.signal);}
    catch(error) {
      if(!controller.signal.aborted) {
        if(error instanceof BeforehiError&&error.status===401)this.workflow.resetSession();
        this.update({error:error instanceof Error?error.message:'BeforeHi unavailable.'});
      }
    } finally {if(!controller.signal.aborted)this.update({busy:''});}
  }

  private async show(screen:Screen,s:AbortSignal,mode:'push'|'replace'|'root'='push') {
    s.throwIfAborted();
    const panel=await screen(s);
    s.throwIfAborted();
    if(mode==='push'&&this.current)this.parents.push(this.current);
    if(mode==='root')this.parents=[];
    this.current=screen;this.panel=panel;
    this.stopTimer();
    this.update({title:panel.title,info:panel.info ?? '',hint:panel.hint,
      homeVoiceHint:panel.route?.kind==='home',brief:panel.brief,saved:!!panel.saved,pairing:panel.pairing,error:'',voice:'',badge:''});
    if(panel.pairing && !['expired','cancelled','linked'].includes(panel.pairing.status ?? '')) {
      this.timer=setInterval(()=>void this.pollPair(panel),1500);
    }
  }
  private async back(s:AbortSignal) {
    const parent=this.parents.pop();
    if(!parent) {
      if(this.panel?.route?.kind!=='home'&&this.directory?.available())this.openEventSearch();
      else await this.show(this.home,s,'root');
      return;
    }
    try {await this.show(parent,s,'replace');}
    catch(e){if(!s.aborted)this.parents.push(parent);throw e;}
  }
  private openEventSearch() {
    this.controller?.abort();this.stopTimer();this.parents=[];this.current=undefined;this.panel=undefined;
    this.directory?.open();
    this.update({active:false,busy:'',error:'',voice:'',badge:'',brief:undefined,pairing:undefined});
  }
  presentBrief(brief:Brief,threadId?:string,_saved=false) {
    if(this.panel?.brief?.id===brief.id&&this.panel.route?.kind==='brief'&&this.panel.route.threadId===threadId)return;
    void this.run(async s=>{
      await this.show(this.topicScreen({kind:'brief',brief_id:brief.id,thread_id:threadId},true),s,'root');
      this.parents=[this.home];
    },true);
  }
  private home:Screen=async()=>{
    const [session,recent]=await Promise.all([this.request<{linked:boolean;account_id?:string}>('/session'),this.workflow.loadRecentChat()]);
    const identity=JSON.stringify([session.linked,session.account_id]);
    if(identity!==this.sessionIdentity){this.attachments.clear();this.workflow.resetSession();this.sessionIdentity=identity;}
    const items=[
      ...(['upcoming','saved','history'] as const)
        .map(lens=>item(lens,{upcoming:'Upcoming',saved:'Saved',history:'History'}[lens],s=>this.show(this.listScreen(lens),s))),
      item('profile','About me & my goal',s=>this.show(this.profileScreen,s)),
    ];
    if(recent.thread_id)items.push(item('recent','Continue last chat',s=>this.show(this.chatScreen(recent.thread_id!),s)));
    items.push(item('directory','Conference searches',()=>this.openEventSearch()));
    if(!session.linked)items.push(item('pair','Link Telegram',s=>this.newPair(s)));
    return {title:'BeforeHi',info:'Hold to ask about a person, meeting or event.',hint:'Tap to select · Hold to speak',items,
      voice:(text,s)=>this.fromHome(text,s),route:{kind:'home'}};
  };
  private newChat:Screen=()=>({title:'New chat',info:'Hold to ask your first question.',items:[],input:true,
    voice:(text,s)=>this.fromHome(text,s)});
  private newChatItem=item('new','New chat',s=>this.show(this.newChat,s));
  private fromHome(text:string,s:AbortSignal) {
    return isBriefWrite(text)?this.show(this.targetScreen(text,'saved'),s):this.ask(text,s);
  }
  private chooseBrief(text:string,choices:{id:string;label:string;ref:TopicRef}[]):Item[] {
    return choices.map(row=>({...item(row.id,row.label,async sig=>{
      const topic=await this.resolveTopic(row.ref,sig);
      await this.ask(text,sig,topic.thread_id,topic);
    }),result:true}));
  }
  private targetScreen(text:string,lens:Lens,cursor?:string):Screen {
    return async()=>{
      const list=await this.library.load(lens,cursor);
      const items=this.chooseBrief(text,list.rows);
      if(list.nextCursor)items.push(item('more','More',sig=>this.show(this.targetScreen(text,lens,list.nextCursor!),sig)));
      for(const other of ['saved','upcoming','history'] as const)if(other!==lens)
        items.push(item(other,'Choose from '+other,sig=>this.show(this.targetScreen(text,other),sig,'replace')));
      return {title:'Which Brief?',info:'Choose the person or event for this change.',items,
        voice:()=>{throw Error('Tap a Brief or say its number to choose.');}};
    };
  }
  private listScreen(lens:Lens,cursor?:string):Screen {
    return async()=>{
      const list=await this.library.load(lens,cursor);
      const items:Item[]=list.rows.map(({id,label,ref})=>({...item(id,label,s=>this.show(ref.kind==='thread'?
        this.chatScreen(ref.thread_id,ref):this.topicScreen(ref),s)),result:true}));
      if(list.nextCursor)items.push(item('next','More '+list.title.toLowerCase(),s=>this.show(this.listScreen(lens,list.nextCursor!),s)));
      let info = '';
      if (!items.length) {
        info = lens === 'saved'
          ? 'Hold to find a person or event.\nOpen a result and choose Save in Brief.'
          : 'Nothing here yet.';
      }
      return {title:list.title,info,items,route:lens==='saved'?{kind:'saved'}:undefined};
    };
  }
  private profileScreen:Screen=async()=>{
    const profile=await this.profile.read();
    const items=(['about','goal'] as const).map(field=>{
      const label=field==='about'?'About me':'My goal';
      const dictate:Speech=async(text,s)=>{
        if(text.length>320)throw Error('Use up to 320 characters. Hold to try again.');
        await this.show(this.confirmScreen('Save '+label.toLowerCase()+'?',text,async sig=>{
          await this.profile.set(field,text);
          await this.back(sig);
          this.update({badge:'Profile updated'});
        }),s,'replace');
      };
      const instruction='Hold to dictate your '+(field==='about'?'description.':'goal.');
      return item(field,label,s=>this.show(this.reader(label,profile[field]||instruction,[
        item('edit','Dictate '+label.toLowerCase(),sig=>this.show(this.prompt(label,instruction,dictate),sig,'replace')),
        ...(profile[field]?[item('clear','Clear '+label.toLowerCase(),sig=>this.show(this.confirmScreen('Clear '+label+'?',profile[field],async a=>{
          await this.profile.set(field,'');await this.back(a);
        }),sig,'replace'))]:[]),
      ],dictate),s));
    });
    return {title:'About me & my goal',items};
  };
  private prompt(title:string,info:string,onSpeech:Speech):Screen {
    return ()=>({title,info,items:[],voice:onSpeech,input:true,hint:'Hold to dictate · Double-tap to cancel'});
  }
  private confirmScreen(title:string,info:string,onYes:Action,onNo:Action=s=>this.back(s)):Screen {
    const resolve=(yes:boolean,s:AbortSignal)=>yes?onYes(s):onNo(s);
    return ()=>({title,info,items:[item('yes','Confirm',s=>resolve(true,s)),item('no','Cancel',s=>resolve(false,s)),
      ...(lensTextPages(info).length>1?[item('read','Read full text',s=>this.show(this.reader(title,info),s))]:[])],
      decision:true,voice:(text,s)=>{const yes=spokenDecision(text);if(yes===undefined)throw Error('Say yes or no, or tap your choice.');return resolve(yes,s);}});
  }
  private reader(title:string,text:string,actions:Item[]=[],voice?:Speech,page=0):Screen {
    const pages=lensTextPages(text);
    return ()=>({title:pages.length>1?title+' · '+(page+1)+'/'+pages.length:title,info:pages[page],voice,
      items:[...(page+1<pages.length?[item('read-next','Next page',s=>this.show(this.reader(title,text,actions,voice,page+1),s,'replace'))]:[]),
        ...(page?[item('read-prev','Previous page',s=>this.show(this.reader(title,text,actions,voice,page-1),s,'replace'))]:[]),...actions]});
  }
  private async ask(text:string,s:AbortSignal,thread?:string,topic?:OpenTopic) {
    const attached=thread?this.attachments.get(thread):undefined;
    const started=await this.workflow.sendQuestion({message:text,threadId:thread,attachments:attached?.length?attached:undefined,
      timezone:Intl.DateTimeFormat().resolvedOptions().timeZone});
    s.throwIfAborted();
    if(thread)this.attachments.delete(thread);
    const result=await this.workflow.waitForBrief(started,{signal:s,onProgress:job=>this.update({busy:job.stage})});
    const turn:ChatTurn={id:started.job_id,question:text,brief:result.brief,state:'done',stage:'',topic_proposal:result.topic_proposal,
      topic_change:result.topic_change,attachments:attached};
    if(topic&&result.personal)topic={...topic,personal:result.personal};
    await this.show(this.answerScreen(turn,started.thread_id,topic),s);
  }
  private resultItems(brief:Brief,question:string,thread:string,topic?:OpenTopic):Item[] {
    return answerRows(brief,question).map((row,index)=>({
      ...item('result:'+index,(index+1)+'. '+row.label,s=>'question' in row?this.ask(row.question,s,thread,topic):this.show(this.topicScreen(row.ref),s)),
      result:true,...('ref' in row?{saveResult:async(s:AbortSignal,upcoming:boolean)=>{
        const opened=await this.resolveTopic(row.ref,s);
        if(!opened.brief||opened.brief.answer.outcome==='unavailable')throw Error('This result cannot be saved yet.');
        if(upcoming&&!future(opened.brief))throw Error('Only a future event can be added to Upcoming.');
        await this.library.save(opened.brief);
        if(upcoming) {
          const saved=await this.library.getBookmark(opened.brief);
          if(!saved)throw Error('Could not find the saved event.');
          await this.library.update(saved,{upcoming:true});
        }
        await this.show(this.topicScreen(row.ref),s);
        this.update({badge:upcoming?'Added to Upcoming':'Saved'});
      }}:{}),
    }));
  }
  private answerScreen(turn:ChatTurn,thread:string,topic?:OpenTopic):Screen {
    return async()=>{
      const brief=turn.brief!;
      const ask:Speech=async(text,s)=>{
        if(isBriefWrite(text)) {
          const choices=answerRows(brief,turn.question).flatMap((r,i)=>'ref' in r?[{id:'result:'+i,label:r.label,ref:r.ref}]:[]);
          if(choices.length)return this.show(()=>({title:'Which Brief?',info:'Choose the result for this change.',
            items:this.chooseBrief(text,choices),voice:()=>{throw Error('Tap a result or say its number.');}}),s);
        }
        if(!topic&&isBriefWrite(text)) {
          if(brief.answer.events||brief.answer.candidates?.length||brief.answer.outcome==='unavailable')
            return this.show(this.targetScreen(text,'saved'),s);
          const selected=await this.resolveTopic({kind:'brief',brief_id:brief.id,thread_id:thread},s);
          return this.ask(text,s,selected.thread_id,selected);
        }
        return this.ask(text,s,thread,topic);
      };
      const items=this.resultItems(brief,turn.question,thread,topic);
      const reply=brief.answer.reply?.map(part=>part.text).join('\n\n')||brief.answer.detail||brief.answer.hud;
      items.push(item('read','Read full answer',s=>this.show(this.quoteReader('Answer',reply,thread,topic),s)),
        item('brief','Open Brief',s=>this.show(this.topicScreen(topic?{kind:'thread',thread_id:topic.thread_id,brief_id:topic.brief?.id??brief.id}:
          {kind:'brief',brief_id:brief.id,thread_id:thread}),s)));
      if(brief.answer.evidence.length)items.push(this.sourcesItem(brief,ask));
      for(const [i,f] of (brief.answer.followups??[]).entries())items.push(item('followup:'+i,f.text,s=>this.ask(f.text,s,thread,topic)));
      if(turn.attachments?.length)items.push(item('attachments','Quoted context',s=>this.show(this.reader('Quoted context',
        turn.attachments!.map(a=>a.text).join('\n\n'),[],ask),s)));
      if(turn.topic_change)items.push(item('change','Change in Brief',s=>this.show(this.reader('Change in Brief',editText(turn.topic_change!),[],ask),s)));
      items.push(item('messages','Chat messages',s=>this.show(this.chatScreen(thread),s)),this.newChatItem);
      if(turn.topic_proposal&&!turn.topic_proposal.resolved) {
        const pending={jobId:turn.id,proposal:turn.topic_proposal};
        const lens=new GlassesBriefLens(this.request,thread,topic?.personal??emptyPersonal());
        const decide=async(yes:boolean,s:AbortSignal)=>{
          await lens.confirm(pending,yes);
          turn.topic_proposal={...pending.proposal,resolved:true};
          if(yes)turn.topic_change=pending.proposal.edit;
          if(topic)topic={...topic,personal:lens.personal};
          await this.show(this.answerScreen(turn,thread,topic),s,'replace');
          this.update({badge:yes?'Brief updated':'Cancelled'});
        };
        return {title:brief.title,info:brief.answer.hud+' '+editText(pending.proposal.edit),brief,
          items:[item('yes','Confirm change',s=>decide(true,s)),item('no','Cancel',s=>decide(false,s)),...items],
          decision:true,voice:(text,s)=>{const value=spokenDecision(text);return value===undefined?ask(text,s):decide(value,s);}};
      }
      return {title:brief.title,info:brief.answer.hud||reply,brief,items,voice:ask};
    };
  }
  private sourcesItem(brief:Brief,voice:Speech):Item {
    return item('sources','Sources ('+brief.answer.evidence.length+')',s=>this.show(()=>({title:'Sources',voice,
      items:brief.answer.evidence.map((source,i)=>item('source:'+i,source.label,sig=>this.show(this.reader(source.label,
        [source.excerpt,source.url].filter(Boolean).join('\n\n'),[this.phoneLink(source.label,source.url)],voice),sig)))}),s));
  }
  private phoneLink(label:string,url:string):Item {
    return item('phone:'+url,'Open on phone',s=>this.show(()=>({title:label,info:'Tap the link on your phone.',items:[],
      route:{kind:'link',label,url}}),s));
  }
  private async resolveTopic(ref:TopicRef,s:AbortSignal):Promise<OpenTopic> {
    const value=await this.workflow.openTopic(ref,{prepare:true});
    s.throwIfAborted();
    if(value.overview&&['queued','running'].includes(value.overview.state)&&!value.brief) {
      await this.workflow.waitForJob(value.overview.job_id,{signal:s,onProgress:job=>this.update({busy:job.stage})});
      s.throwIfAborted();
      return this.workflow.openTopic(ref,{prepare:false});
    }
    return value;
  }
  private chatScreen(thread:string,ref?:TopicRef,before?:string):Screen {
    return async s=>{
      const [chat,topic]=await Promise.all([this.workflow.loadThread(thread,before),ref?this.resolveTopic(ref,s):undefined]);
      const ask:Speech=(message,sig)=>this.ask(message,sig,thread,topic);
      const items=chat.items.slice().reverse().map(turn=>item('turn:'+turn.id,turn.question,sig=>turn.brief?
        this.show(this.answerScreen(turn,thread,topic),sig):this.show(this.reader('Question',turn.question+'\n'+turn.stage,[],ask),sig)));
      if(chat.next_cursor)items.push(item('older','Older messages',sig=>this.show(this.chatScreen(thread,ref,chat.next_cursor!),sig)));
      if(topic?.brief&&ref)items.push(item('brief','Open Brief',sig=>this.show(this.topicScreen(ref),sig)));
      items.push(this.newChatItem);
      if(!before)items.push(item('delete','Delete this chat',sig=>this.show(this.confirmScreen('Delete this chat?',chat.thread_title||'Chat history',async a=>{
        await this.request('/threads/'+encodeURIComponent(thread),'DELETE');this.attachments.delete(thread);
        await this.show(this.home,a,'root');await this.show(this.listScreen('history'),a);
      }),sig)));
      const last=chat.items.at(-1);
      if(last?.topic_proposal&&!last.topic_proposal.resolved&&last.brief) {
        const pendingPanel=await this.answerScreen(last,thread,topic)(s);
        return {title:chat.thread_title||'Chat',info:pendingPanel.info,items:[...pendingPanel.items.slice(0,2),...items],voice:pendingPanel.voice,decision:true};
      }
      return {title:chat.thread_title||'Chat messages',info:items.length?'':'Hold to ask about this topic.',items,voice:ask};
    };
  }
  private quoteReader(label:string,text:string,thread:string,topic?:OpenTopic,page=0):Screen {
    const pages=lensTextPages(text);
    const ask:Speech=(q,s)=>this.ask(q,s,thread,topic);
    const attach=item('quote','Ask about this passage',s=>this.attach({kind:'quote',text:pages[page].replace(/\n/g,' ')},thread,topic,s));
    return ()=>({title:label+' · '+(page+1)+'/'+pages.length,info:pages[page],voice:ask,items:[
      ...(page+1<pages.length?[item('next','Next passage',s=>this.show(this.quoteReader(label,text,thread,topic,page+1),s,'replace'))]:[]),
      ...(page?[item('prev','Previous passage',s=>this.show(this.quoteReader(label,text,thread,topic,page-1),s,'replace'))]:[]),attach]});
  }
  private async attach(source:ChatAttachment,thread:string,topic:OpenTopic|undefined,s:AbortSignal) {
    const attachments=this.attachments.get(thread)??[];
    const selected={...source,text:source.text.slice(0,1000)};
    if(!attachments.some(a=>a.kind===selected.kind&&a.id===selected.id&&a.text===selected.text)) {
      if(attachments.length>=4)throw Error('Four items attached. Remove one first.');
      this.attachments.set(thread,[...attachments,selected]);
    }
    await this.show(this.draftScreen(thread,topic),s);
  }
  private draftScreen(thread:string,topic?:OpenTopic):Screen {
    return ()=>({title:'Ask',info:'Hold to ask with the attached context.',input:true,voice:(text,s)=>this.ask(text,s,thread,topic),
      items:(this.attachments.get(thread)??[]).map((a,i)=>item('detach:'+i,'Remove '+a.kind,async s=>{
        this.attachments.get(thread)?.splice(i,1);await this.show(this.draftScreen(thread,topic),s,'replace');
      }))});
  }
  private topicScreen(ref:TopicRef,mirror=false):Screen {
    return async s=>{
      const topic=await this.resolveTopic(ref,s);
      const {brief,thread_id:thread}=topic;
      const ask:Speech=(text,sig)=>this.ask(text,sig,thread,topic);
      const personal=topic.personal??emptyPersonal();
      const lens=new GlassesBriefLens(this.request,thread,personal);
      const items=brief?this.resultItems(brief,'',thread,topic):[];
      const sections=brief?briefSections(brief,personal):[];
      const event=brief?.answer.event;
      if(event||topic.topic.starts_at) {
        const date=event?.start||topic.topic.starts_at;
        const zone=event?.timezone||topic.topic.timezone;
        let when=date;
        if(date&&Number.isFinite(Date.parse(date))) {
          try {when=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:zone||undefined}).format(new Date(date))+(zone?' · '+zone:'');}
          catch { /* Use the source timestamp for unknown time zones. */ }
        }
        const url=event?.url||topic.topic.url;
        const details=[when,event?.venue,event?.city||topic.topic.city,event?.organizer].filter(Boolean).join('\n');
        items.push(item('details','Event details',sig=>this.show(this.reader(topic.topic.title,details,url?[this.phoneLink('Event page',url)]:[],ask),sig)));
      }
      if(brief?.answer.contact) {
        const contact=brief.answer.contact;
        items.push(item('contact',contact.label,sig=>this.show(this.reader(contact.label,contact.url,[this.phoneLink(contact.label,contact.url)],ask),sig)));
      }
      for(const link of brief?.answer.event_links??[])items.push(item('event-link:'+link.url,link.label,
        sig=>this.show(this.reader(link.label,link.url,[this.phoneLink(link.label,link.url)],ask),sig)));
      for(const [index,section] of sections.entries())if(section.attachment.kind!=='note') {
        items.push(item('section:'+index,section.label,sig=>this.show(this.sectionScreen(section,topic,lens),sig)));
      }
      if(brief?.answer.evidence.length)items.push(this.sourcesItem(brief,ask));
      const attendance=['event','talk'].includes(topic.topic.kind)?'attended':'met';
      if(brief?.answer.outcome!=='unavailable') {
        items.push(item('notes','Personal notes ('+personal.notes.length+')',sig=>this.show(this.notesScreen(ref),sig)),
          item('mark',(personal.marked?'Unmark':'Mark')+' as '+attendance,async sig=>{
            await lens.edit({action:'mark',marked:!personal.marked});
            await this.show(this.topicScreen(ref),sig,'replace');this.update({badge:personal.marked?'Mark removed':'Marked as '+attendance});
          }));
      }
      let saved=false;
      if(brief&&!brief.answer.events&&brief.answer.outcome!=='unavailable') {
        const bookmark=await this.library.getBookmark(brief);
        saved=!!bookmark;
        if(bookmark) {
          if(bookmark.upcoming||future(brief)||Date.parse(topic.topic.starts_at??'')>=Date.now()&&topic.topic.kind==='event')
            items.push(item('upcoming',bookmark.upcoming?'Remove from Upcoming':'Add to Upcoming',async sig=>{
              await this.library.update(bookmark,{upcoming:!bookmark.upcoming});await this.show(this.topicScreen(ref),sig,'replace');
              this.update({badge:bookmark.upcoming?'Removed from Upcoming':'Added to Upcoming'});
            }));
          items.push(item('pin',bookmark.pinned?'Unpin':'Pin',async sig=>{
            await this.library.update(bookmark,{pinned:!bookmark.pinned});await this.show(this.topicScreen(ref),sig,'replace');
          }),item('unsave','Remove from Saved',sig=>this.show(this.confirmScreen('Remove from Saved?',brief.title,async a=>{
            await this.library.remove(bookmark);await this.back(a);
          }),sig)));
        } else items.push(item('save','Save',async sig=>{
          await this.library.save(brief);await this.show(this.topicScreen(ref),sig,'replace');this.update({badge:'Saved'});
        }));
      }
      items.push(item('ask','Ask about this Brief',sig=>this.show(this.draftScreen(thread,topic),sig)),
        item('messages','Chat messages',sig=>this.show(this.chatScreen(thread,ref),sig)));
      return {title:topic.topic.title,info:brief?.answer.hud||'Hold to ask about this topic.',items,brief,saved,voice:ask,
        route:brief&&!mirror?{kind:'brief',brief,threadId:thread}:undefined};
    };
  }
  private notesScreen(ref:TopicRef):Screen {
    return async s=>{
      const topic=await this.resolveTopic(ref,s);
      const lens=new GlassesBriefLens(this.request,topic.thread_id,topic.personal??emptyPersonal());
      const items=[item('add','Add note',sig=>this.show(this.prompt('Add note',topic.topic.title,async (text,a)=>{
        await lens.edit({action:'add_note',text});await this.back(a);this.update({badge:'Note saved'});
      }),sig))];
      for(const [index,note] of lens.personal.notes.entries()) {
        const section:Section={label:'Note '+(index+1),attachment:{kind:'note',text:note.text,id:note.id}};
        items.push(item('note:'+section.attachment.id,section.label+' · '+section.attachment.text,sig=>this.show(this.sectionScreen(section,topic,lens),sig)));
      }
      return {title:'Personal notes',info:topic.topic.title,items,voice:(text,sig)=>this.ask(text,sig,topic.thread_id,topic)};
    };
  }
  private sectionScreen(section:Section,topic:OpenTopic,lens:GlassesBriefLens):Screen {
    const {attachment:a}=section;
    const ask:Speech=(text,s)=>this.ask(text,s,topic.thread_id,topic);
    const actions=[item('attach','Discuss in Ask',s=>this.attach(a,topic.thread_id,topic,s))];
    if(a.kind==='conversation'||a.kind==='note')actions.push(item('edit','Dictate replacement',s=>this.show(
      this.prompt('Replace '+section.label,a.text,async(text,sig)=>{
        await lens.edit(a.kind==='note'?{action:'edit_note',note_id:a.id!,text}:{action:'set_conversation',text});
        await this.back(sig);
        this.update({badge:'Updated in Brief'});
      }),s,'replace')));
    if(a.kind==='note')actions.push(item('remove','Remove note',s=>this.show(this.confirmScreen('Remove this note?',a.text,async sig=>{
      await lens.edit({action:'remove_note',note_id:a.id!});await this.back(sig);this.update({badge:'Note removed'});
    }),s,'replace')));
    return this.reader(section.label,a.text,actions,ask);
  }
  async preparePairing() {
    if(this.invitation&&Date.parse(this.invitation.expires_at??'')>Date.now())return this.invitation;
    this.preparing??=this.request<Pairing>('/pairings','POST',{resume:true}).then(pair=>this.invitation=pair).finally(()=>{this.preparing=undefined;});
    return this.preparing;
  }
  private async newPair(s:AbortSignal) {
    const record=await this.preparePairing();
    await this.show(this.pairScreen(record),s);
  }
  private pairScreen(pair:Pairing):Screen {
    return ()=>({title:pair.snapshot?'Move saved work?':'Link Telegram',info:pair.snapshot?
      pair.snapshot.bookmarks+' briefs · '+pair.snapshot.conversations+' chats':pair.code||'Open Settings in Telegram',
      hint:pair.snapshot?'Choose how to handle saved work':'Open the Telegram link on your phone, or use this code',pairing:pair,route:{kind:'pairing',pairing:pair},items:pair.snapshot?
        (['transfer','keep'] as const).map(id=>item(id,id==='transfer'?'Transfer to Telegram':'Keep separate',async s=>{
          const result=await this.request<Pairing>('/pairings/'+pair.pairing_id+'/legacy-choice','POST',{
            choice:id==='transfer'?'transfer_all':'keep_separate',revision:pair.snapshot!.revision});
          if(['linked','cancelled'].includes(result.status??'')){this.invitation=undefined;await this.show(this.home,s,'root');}
          else this.update({badge:'Waiting for Telegram'});
        })):[]});
  }
  private async pollPair(panel:Panel) {
    const record=panel.pairing!;
    try {
      const result=await this.request<Pairing>('/pairings/'+record.pairing_id);
      if(this.panel!==panel||this.work.busy)return;
      if(result.status==='linked'){this.invitation=undefined;await this.run(s=>this.show(this.home,s,'root'));}
      else if(result.status==='expired')await this.run(s=>this.show(()=>({title:'Link expired',route:{kind:'pairing',pairing:result},items:[item('pair','New link',a=>this.newPair(a))]}),s,'replace'));
      else if(result.snapshot&&result.snapshot.revision!==record.snapshot?.revision)await this.run(s=>this.show(this.pairScreen({...record,...result}),s,'replace'));
    } catch(err) {
      if(err instanceof BeforehiError&&err.status===404&&this.panel===panel&&!this.work.busy) {
        this.invitation=undefined;await this.run(s=>this.show(this.home,s,'root'));
      }
    }
  }
  async act(action:GlassesAction,id?:string,value?:string) {
    if(action==='bh-voice'){this.update({voice:value??''});return;}
    if(action==='bh-back') {
      if(this.panel?.route?.kind==='home'&&!this.work.busy&&!this.work.error&&!this.work.voice)return;
      return this.run(s=>this.back(s),true);
    }
    if(action==='bh-open')return this.run(s=>this.show(this.home,s,'root'),true);
    if(action==='bh-select'&&id==='retry-screen')return this.run(s=>this.show(this.current??this.home,s,'replace'));
    if((action==='bh-person'||action==='bh-person-notes')&&id&&value)return this.run(async s=>{
      const ref:TopicRef={kind:'directory_person',person_id:id,event_id:value};
      await this.show(this.topicScreen(ref),s,'root');
      if(action==='bh-person-notes')await this.show(this.notesScreen(ref),s);
    },true);
    const panel=this.panel;
    const items=this.visibleItems();
    if(action==='bh-question'&&value?.trim())return this.run(async s=>{
      const text=value.trim();
      if(panel?.input||panel?.decision)return panel.voice!(text,s);
      const indexed=items.filter(row=>row.result);
      const chosen=spokenSelection(text,indexed.length?indexed:items);
      const selected=chosen&&items.find(i=>i.id===chosen.row.id);
      if(selected&&chosen) {
        if(!chosen.save)return selected.run(s);
        if(selected.saveResult)return selected.saveResult(s,chosen.upcoming);
        throw Error('Open this item to see its available actions.');
      }
      const control=spokenControl(text,items);
      if(control)return items.find(i=>i.id===control.id)!.run(s);
      return panel?.voice?panel.voice(text,s):this.ask(text,s);
    });
    const selected=items.find(row=>row.id===(action==='bh-save'?'save':id));
    if(selected)return this.run(selected.run);
    if(action==='bh-select'&&id==='pair')return this.run(s=>this.newPair(s));
  }
}

function editText(edit:NonNullable<ChatTurn['topic_change']>) {
  if('text' in edit)return edit.text;
  if(edit.action==='mark')return edit.marked?'Marked':'Mark removed';
  return 'Note removed';
}

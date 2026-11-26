import './mini.css';
import { BeforehiError,beforehiRequest,waitForJob } from './beforehi-client';
import type { Bookmark,Brief,ChatContext,ChatThread,ChatTurn,Connection,EventPerson,History,Job,Meeting,Page,Pairing,Preferences,Started } from './beforehi-client';
import { applyTheme,escapeHtml as e,safeHref } from './mini-ui';
import type { Theme } from './mini-ui';
import { briefFacts,renderChatTurn } from './chat-ui';

type Telegram = {
  initData:string;themeParams?:Theme;ready():void;expand():void;
  onEvent?(type:string,callback:()=>void):void;openLink?(url:string):void;
};
const telegram = (window as Window & {Telegram?:{WebApp?:Telegram}}).Telegram?.WebApp;
const root = document.querySelector<HTMLElement>('#beforehi')!;
const base = import.meta.env.VITE_API_BASE_URL || '/api';
const bot = String(import.meta.env.VITE_TELEGRAM_BOT_USERNAME ?? '');
const botLink = /^[a-z0-9_]{5,32}$/i.test(bot) ? 'https://t.me/' + bot : '';
const sessionKey = 'beforehi:telegram-session';
const launchKey = 'beforehi:telegram-launch';
type Tab = 'home'|'history'|'cards'|'settings';
let tab:Tab = 'home';
let token = '';
let setup = false;
let signed = false;
let ready = false;
let notice = '';
let error = '';
let busy = '';
let meetings:Meeting[] = [];
let connections:Connection[] = [];
let bookmarks:Bookmark[] = [];
let bookCursor:string|null = null;
let history:History[] = [];
let historyCursor:string|null = null;
let people:EventPerson[]|undefined;
let programmeDemo = false;
let detail:Brief|undefined;
let detailThread:string|undefined;
let pairing:Pairing|undefined;
let devices = 0;
let preference:Preferences|undefined;
let chatId:string|undefined;
let turns:ChatTurn[]=[];
let chatCursor:string|null=null;
let chatDraft='';
let sending=false;
let pendingReceipt:{message:string;key:string;thread?:string;context?:ChatContext}|undefined;
let pollGeneration=0;
let scrollChat=false;

const request = <T,>(path:string,method='GET',data?:unknown,extra?:Record<string,string>) =>
  beforehiRequest<T>(base,token,path,method,data,extra);
const action = (label:string,actionName:string,id='',kind='secondary') =>
  '<button type="button" class="button '+kind+'" data-action="' + actionName + '" data-id="' + e(id) +
  '"' + (busy ? ' disabled' : '') + '>' + e(label) + '</button>';
const date = (time:string) => new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(time));
const input = (name:string,placeholder:string,value='',max=400) =>
  '<input name="' + name + '" placeholder="' + e(placeholder) + '" maxlength="' + max + '" value="' + e(value) + '" autocomplete="off" required>';
const form = (name:string,inside:string,label:string) => '<form data-form="' + name + '" class="form">' + inside +
  '<button class="button primary"' + (busy ? ' disabled' : '') + '>' + e(label) + '</button></form>';
const structure = (title:string,inside:string) => '<section class="group"><h2>' + e(title) + '</h2><div class="panel">' + inside + '</div></section>';
const empty = (text:string) => '<p class="empty">' + e(text) + '</p>';
const row = (title:string,subtitle:string,kind:string,id:string) => '<button type="button" class="row" data-action="' + kind + '" data-id="' + e(id) +
  '"' + (busy ? ' disabled' : '') + '><span class="row-copy"><strong>' + e(title) + '</strong>' +
  (subtitle ? '<small>' + e(subtitle) + '</small>' : '') + '</span><span class="chevron" aria-hidden="true">›</span></button>';

function link(text:string,url:string) {
  const href=safeHref(url);
  return href ? '<a href="' + e(href) + '" target="_blank" rel="noopener noreferrer" class="link" data-external>' + e(text) + '<span aria-hidden="true"> ↗</span></a>' : '';
}

function currentConnection(provider:string) { return connections.find(connection=>connection.provider===provider); }
function setupView() {
  return '<div class="intro"><h1>Make the next hello count.</h1><p>Prepare for a meeting or find the right person at an event.</p></div>' +
    structure('Connect your sources',
      '<div class="setting"><div><strong>Google Calendar</strong><small>Read upcoming meetings</small></div>' +
      action(currentConnection('google_calendar')?'Connected':'Connect','calendar') + '</div>' +
      '<div class="setting"><div><strong>Luma</strong><small>Use a public event programme</small></div>' +
      action(currentConnection('luma')?'Connected':'Add event','setup-luma') + '</div>') +
    action(connections.length ? 'Continue' : 'Continue without connecting','finish-setup','','primary wide');
}

function home() {
  const events=meetings.slice(0,3).map(meeting=>row(meeting.title,date(meeting.starts_at),'meeting',meeting.id)).join('');
  const welcome='<div class="intro"><h1>Who are you meeting?</h1><p>Ask about a person, an upcoming meeting, or a public event.</p></div>'+
    (events?structure('Upcoming meetings',events):'')+
    '<div class="prompt-actions">'+action('Try the demo programme','demo')+'</div>';
  return '<div class="chat-head"><h1 class="sr-only">Chat</h1>'+
    (turns.length?action('New chat','new-chat','','quiet'):'')+'</div>'+
    '<div class="chat-feed">'+(chatCursor?action('Earlier messages','earlier-chat','','quiet'):'')+
    (turns.length?turns.map(renderChatTurn).join(''):welcome)+'</div>'+
    '<form class="composer" data-form="chat"><label class="sr-only" for="chat-message">Message BeforeHi</label>'+
    '<textarea id="chat-message" name="message" rows="1" maxlength="800" placeholder="Ask BeforeHi" required>'+e(chatDraft)+'</textarea>'+
    '<button class="button primary" type="submit"'+(sending||turns.some(pendingTurn)?' disabled':'')+'>Send</button></form>';
}

function settings() {
  const sourceRows = connections.map(connection=>'<div class="setting"><div><strong>' + e(({google_calendar:'Google Calendar',luma:'Luma public programme',
    ics:'Calendar file',program:'Imported programme',organizer_csv:'Organizer roster'})[connection.provider] ?? 'Connected source') +
    '</strong><small>' + e(connection.coverage.replaceAll('_',' ')) + '</small></div>' + action('Remove','disconnect',connection.id,'quiet') + '</div>').join('');
  return '<div class="intro"><h1>Settings</h1></div>' +
    structure('Profile & research',form('preferences',
      '<label>What I do<textarea name="about" maxlength="320" rows="2">'+e(preference?.about ?? '')+'</textarea></label>'+
      '<label>What I’m looking for<textarea name="goal" maxlength="320" rows="2">'+e(preference?.goal ?? '')+'</textarea></label>'+
      '<label>Agent runtime<select name="runtime">'+
        [['default','Automatic'],['codex','Codex CLI · Terra 6.1'],['responses','Responses API · Terra 6.1']].map(([value,text])=>
          '<option value="'+value+'"'+((preference?.runtime ?? 'default')===value?' selected':'')+'>'+text+
          (value==='codex'&&!preference?.available.codex?' (fallback available)':'')+'</option>').join('')+'</select></label>',
      'Save preferences'))+
    structure('Glasses','<div class="setting"><div><strong>' + (devices ? 'Glasses linked' : 'Link your glasses') +
    '</strong><small>Open BeforeHi on the glasses for an eight-digit code.</small></div></div>' +
    form('pairing','<label><span class="sr-only">Link code</span><input name="code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" placeholder="8-digit code" required></label>','Link')) +
    structure('Sources',sourceRows + '<div class="setting"><div><strong>Google Calendar</strong><small>Read-only</small></div>' +
    action(currentConnection('google_calendar')?'Reconnect':'Connect','calendar') + '</div>' +
    form('luma','<label><span class="sr-only">Public Luma link</span>' + input('url','https://luma.com/…','',400) + '</label>','Add public event') +
    '<div class="setting"><div><strong>Calendar or programme file</strong><small>Only import a file you are allowed to use.</small></div></div>' +
    form('file','<label><span class="sr-only">Calendar or programme file</span><input name="file" type="file" accept=".ics,.csv" required></label>' +
      '<label class="check"><input name="confirmed" type="checkbox" required> I can use this file in my personal workspace</label>','Import file')) +
    structure('History','<div class="setting"><div><strong>Delete question history</strong><small>Saved cards stay available.</small></div>' +
      action('Clear','clear-history','','quiet danger') + '</div>');
}

const bookRow = (item:Bookmark) => '<div class="split-row">' +
  row(item.brief.title,item.pinned ? 'Pinned' : (item.brief.answer.outcome==='supported' ? 'Saved brief' : 'Partial brief'),'card',item.id) +
  action(item.pinned ? 'Unpin' : 'Pin','pin',item.id,'quiet') + '</div>';

function list() {
  if (tab==='cards') {
    const pinned=bookmarks.filter(item=>item.pinned).map(bookRow).join('');
    const ordinary=bookmarks.filter(item=>!item.pinned).map(bookRow).join('');
    return '<div class="intro"><h1>Cards</h1></div>' +
      (pinned ? structure('Pinned',pinned) : '') +
      (ordinary || !pinned ? structure('Saved cards',ordinary || empty('Save a brief to see it here and on your linked glasses.')) : '') +
      (bookCursor ? action('Load more','more-cards') : '');
  }
  return '<div class="intro"><h1>History</h1></div>' + structure('Recent questions',
    history.map(item=>row(item.question,date(item.created_at) + ' · ' + (item.channel==='glasses'?'Glasses':'Telegram'),'history',item.id)).join('') ||
    empty('Questions from this app and your linked glasses appear here.')) +
    (historyCursor ? action('Load more','more-history') : '');
}

function detailView(v:Brief) {
  const saved=bookmarks.find(item=>item.brief_id===v.id);
  const sources=v.answer.facts?.length ? '' : v.answer.evidence.map(source=>link(source.label,source.url)).filter(Boolean).map(value=>'<li>'+value+'</li>').join('');
  const matching=people?.map(person=>row(person.name,[person.role,person.organization,person.attendance==='speaker'?'On programme':person.attendance].filter(Boolean).join(' · '),
    'person',person.brief_id)).join('') ?? '';
  const actions=v.answer.outcome==='unavailable'?'':'<div class="detail-actions">'+
    (saved?action(saved.pinned?'Unpin':'Pin','pin',saved.id)+action('Send to my chat','deliver',saved.id)+
      action('Remove card','remove-card',saved.id,'quiet danger'):action('Save card','save',v.id,'primary'))+
    action('Ask a follow-up','follow-chat',v.id)+'</div>';
  return action('‹ Back','back','','quiet') + '<div class="intro"><h1>' + e(v.title) + '</h1></div>' +
    (programmeDemo || v.answer.evidence.some(source=>source.label.includes('(fictional)')) ? '<p class="notice">Fictional demo programme</p>' : '') +
    actions + (v.answer.contact ? '<div class="contact-link">' + link(v.answer.contact.label,v.answer.contact.url) + '</div>' : '') +
    '<section class="panel answer">' + briefFacts(v) +
    (v.answer.conversation?'<div class="talk"><strong>Conversation starter</strong><p>'+e(v.answer.conversation)+'</p></div>':'')+
    (v.answer.as_of ? '<small>Checked ' + e(date(v.answer.as_of)) + '</small>' : '') + '</section>' +
    (matching ? structure('People on the programme',matching) : '') +
    (sources ? structure('Sources','<ul class="sources">' + sources + '</ul>') : '');
}

function render() {
  const composer=document.activeElement instanceof HTMLTextAreaElement && document.activeElement.id==='chat-message'?document.activeElement:undefined;
  const selection=composer?[composer.selectionStart,composer.selectionEnd] as const:undefined;
  const brand = '<header class="brand"><span class="mark" aria-hidden="true"><i></i><i></i></span><span>BeforeHi</span></header>';
  const banner = (error ? '<p class="error" role="alert">' + e(error) + '</p>' : '') +
    (notice ? '<p class="notice" role="status">' + e(notice) + '</p>' : '') +
    (busy ? '<p class="progress" role="status"><span></span>' + e(busy) + '</p>' : '');
  if (!ready || !signed) {
    root.innerHTML = brand + banner + '<div class="intro"><h1>' + (ready ? 'Open BeforeHi in Telegram' : 'Opening BeforeHi…') +
      '</h1>' + (ready && botLink ? '<p>' + link('Open the BeforeHi bot',botLink) + '</p>' : '') + '</div>';
    return;
  }
  const navs:[Tab,string,string][] = [['home','Chat','◌'],['cards','Cards','◇'],['history','History','◷'],['settings','Settings','⚙']];
  const tabs = '<nav aria-label="BeforeHi">' + navs.map(([id,label,icon])=>'<button type="button" data-action="tab" data-id="' + id +
    '" aria-current="' + (tab===id?'page':'false') + '"' + (busy?' disabled':'') + '><span aria-hidden="true">' + icon + '</span>' + label + '</button>').join('') + '</nav>';
  let body = setup ? setupView() : detail ? detailView(detail) : tab==='settings' ? settings() : tab==='home' ? home() : list();
  if (pairing?.snapshot) body += structure('Move your saved work?',
    '<div class="setting"><div><strong>' + pairing.snapshot.bookmarks + ' cards · ' + pairing.snapshot.conversations + ' conversations</strong>' +
    '<small>Confirm transfer on both devices.</small></div></div>' + action('Transfer','transfer',pairing.pairing_id) +
    action('Keep separate','keep-separate',pairing.pairing_id));
  root.classList.toggle('chat-shell',!setup&&!detail&&tab==='home');
  root.innerHTML = brand + banner + body + (setup ? '' : tabs);
  if(selection) {
    const field=root.querySelector<HTMLTextAreaElement>('#chat-message');
    field?.focus({preventScroll:true});
    field?.setSelectionRange(...selection);
  }
  if(scrollChat&&!setup&&!detail&&tab==='home') {
    scrollChat=false;
    requestAnimationFrame(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
  }
}

async function refresh() {
  const [source,upcoming,session,prefs] = await Promise.all([request<Page<Connection>>('/connections'),request<Page<Meeting>>('/meetings'),
    request<{devices:number}>('/session'),request<Preferences>('/preferences')]);
  connections=source.items;
  meetings=upcoming.items;
  devices=session.devices;
  preference=prefs;
}
async function loadCards(more=false) {
  const page=await request<Page<Bookmark>>('/bookmarks'+(more&&bookCursor?'?cursor='+encodeURIComponent(bookCursor):''));
  bookmarks=more?[...bookmarks,...page.items]:page.items;
  bookCursor=page.next_cursor ?? null;
}
async function loadHistory(more=false) {
  const page=await request<Page<History>>('/history'+(more&&historyCursor?'?cursor='+encodeURIComponent(historyCursor):''));
  history=more?[...history,...page.items]:page.items;
  historyCursor=page.next_cursor ?? null;
}

async function runStarted(start:Started) {
  const job=await waitForJob(()=>request('/jobs/'+encodeURIComponent(start.job_id)),item=>{busy=item.stage;render();});
  if (!job.result?.brief) throw new Error(job.stage || 'No brief was created.');
  detail=job.result.brief;
  detailThread=job.result?.thread_id ?? start.thread_id;
  people=job.result?.people;
  programmeDemo=job.result?.synthetic === true;
}
async function openBrief(id:string,thread?:string) {
  detail=await request<Brief>('/briefs/'+encodeURIComponent(id));
  detailThread=thread ?? detail.thread_id;
  people=undefined;
  programmeDemo=false;
}

const pendingTurn=(turn:ChatTurn)=>turn.state==='queued'||turn.state==='running';
function pollChat(thread:string) {
  const generation=++pollGeneration;
  let retry=0;
  const tick=async()=>{
    if(chatId!==thread||generation!==pollGeneration)return;
    const turn=turns.find(pendingTurn);
    if(!turn)return;
    try {
      const job=await request<Job>('/jobs/'+turn.id);
      if(chatId!==thread||generation!==pollGeneration)return;
      retry=0;
      const changed=turn.stage!==job.stage||turn.state!==job.state;
      Object.assign(turn,{state:job.state,stage:job.stage,brief:job.result?.brief,runtime:job.result?.runtime,fallback:job.result?.fallback});
      if(changed) {
        scrollChat=document.documentElement.scrollHeight-window.scrollY-window.innerHeight<160;
        render();
      }
      if(!pendingTurn(turn))return;
    } catch(err) {
      if(chatId!==thread||generation!==pollGeneration)return;
      if(err instanceof BeforehiError && (err.status===401||err.status===404)) {
        if(err.status===401)sessionStorage.removeItem(sessionKey);
        try {await loadChat(thread);} catch {
          turn.state='failed';turn.stage='This thread is no longer available.';render();
        }
        return;
      }
      retry++;
    }
    window.setTimeout(tick,Math.min(5000,850*(1+retry)));
  };
  if(turns.some(pendingTurn))void tick();
}
async function loadChat(thread:string,older=false) {
  const response=await request<ChatThread>('/chat/threads/'+encodeURIComponent(thread)+
    (older&&chatCursor?'?before='+encodeURIComponent(chatCursor):''));
  if(older&&chatId!==thread)return;
  chatId=response.thread_id;
  turns=older?[...response.items,...turns]:response.items;
  chatCursor=response.next_cursor ?? null;
  if(!older)scrollChat=turns.length>0;
  pollChat(thread);
}
function resetChat() {
  pollGeneration++;chatId=undefined;turns=[];chatCursor=null;chatDraft='';pendingReceipt=undefined;detail=undefined;
}
async function sendChat(message:string,context?:ChatContext) {
  if(sending||turns.some(pendingTurn)||!message.trim())return;
  const text=message.trim();
  const old=pendingReceipt;
  const key=old?.message===text&&old.thread===chatId&&JSON.stringify(old.context)===JSON.stringify(context)?old.key:crypto.randomUUID();
  pendingReceipt={message:text,key,thread:chatId,context};
  sending=true; error='';notice='';detail=undefined;tab='home';render();
  try {
    const start=await request<Started>('/chat/turns','POST',{message:text,context,thread_id:chatId,client_request_id:key});
    if(!start.thread_id)throw Error('Could not open this conversation.');
    chatId=start.thread_id;
    if(!turns.some(item=>item.id===start.job_id))turns.push({id:start.job_id,question:text,state:'queued',stage:'Starting your search'});
    pendingReceipt=undefined;chatDraft='';scrollChat=true;
    pollChat(chatId);
  } catch(err) {
    if(err instanceof BeforehiError&&err.status===401) {
      sessionStorage.removeItem(sessionKey);signed=false;
    }
    error=err instanceof Error?err.message:'Could not send the message.';
  } finally { sending=false;render(); }
}

async function operation(name:string,fn:()=>Promise<void>) {
  if (busy) return;
  error='';
  notice='';
  busy=name;
  render();
  try { await fn(); }
  catch (err) {
    error=err instanceof Error ? err.message : 'Could not complete the request.';
    if (err instanceof BeforehiError && err.status===401) {
      sessionStorage.removeItem(sessionKey);
      signed=false;
    }
  } finally { busy='';render(); }
}

root.addEventListener('input',event=>{
  if(event.target instanceof HTMLTextAreaElement&&event.target.id==='chat-message') chatDraft=event.target.value;
});
root.addEventListener('submit', event => {
  const target=event.target;
  if (!(target instanceof HTMLFormElement)) return;
  event.preventDefault();
  const values=new FormData(target);
  const mode=target.dataset.form;
  const file=values.get('file');
  if(mode==='chat') {chatDraft=String(values.get('message') ?? '');void sendChat(chatDraft);return;}
  void operation('Preparing…',async()=>{
    if (mode==='luma') {
      const text=String(values.get('url') ?? '');
      if (!text) return;
      if (/^https?:\/\//i.test(text)) {
        const [url,...goal]=text.split(/\s+/);
        await runStarted(await request<Started>('/imports','POST',{source:'luma_public',url,goal:goal.join(' ')||'Show the programme',client_request_id:crypto.randomUUID()}));
        await refresh();
      } else throw Error('Enter a public Luma link.');
    } else if(mode==='preferences') {
      preference=await request<Preferences>('/preferences','PATCH',{about:values.get('about'),goal:values.get('goal'),runtime:values.get('runtime')});
      notice='Preferences saved.';
    } else if (mode==='pairing') {
      try { await request('/pairings/confirm','POST',{code:String(values.get('code') ?? '').trim()}); }
      catch (err) {
        if (err instanceof BeforehiError && err.data.status==='legacy_selection_required') { pairing=err.data as unknown as Pairing;return; }
        throw err;
      }
      await refresh();
      notice='Glasses linked.';
    } else if (mode==='file' && file instanceof File) {
      if (file.size>1_000_000) throw new Error('Choose a file smaller than 1 MB.');
      await request('/imports','POST',{source:file.name.toLowerCase().endsWith('.ics')?'ics':'agenda',text:await file.text(),
        confirmed:values.get('confirmed')==='on',client_request_id:crypto.randomUUID()});
      await refresh();
      notice='File imported.';
    }
  });
});

root.addEventListener('click',event=>{
  const anchor=(event.target as HTMLElement).closest<HTMLAnchorElement>('a[data-external]');
  if (anchor && telegram?.initData && telegram.openLink && safeHref(anchor.href)) {
    event.preventDefault();
    telegram.openLink(anchor.href);
    return;
  }
  const button=(event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!button) return;
  const {action:kind,id=''}=button.dataset;
  if (kind==='finish-setup' || kind==='setup-luma') {
    setup=false;localStorage.setItem(launchKey,'done');tab=kind==='setup-luma'?'settings':'home';render();return;
  }
  if (kind==='back') {detail=undefined;people=undefined;notice='';error='';render();return;}
  if(kind==='new-chat'&&!sending) {resetChat();render();return;}
  if(kind==='chat-choice') {
    const [turn,candidate]=id.split('|');
    const choice=turns.find(row=>row.id===turn)?.brief?.answer.candidates?.find(row=>row.id===candidate);
    if(choice) void sendChat([choice.name,choice.organization].filter(Boolean).join(' at '));
    return;
  }
  if(kind==='meeting') {
    resetChat();
    void sendChat('Prepare for this meeting',{meeting_id:id});
    return;
  }
  void operation('Loading…',async()=>{
    if (kind==='tab' && ['home','history','cards','settings'].includes(id)) {
      tab=id as Tab;detail=undefined;pairing=undefined;
      if (tab==='cards') await loadCards();
      if (tab==='history') await loadHistory();
      if (tab==='home' || tab==='settings') await refresh();
    } else if (kind==='calendar') {
      const auth=await request<{authorization_url:string}>('/calendar/connect');
      const google=new URL(auth.authorization_url);
      if (google.origin!=='https://accounts.google.com') throw new Error('Unexpected Calendar authorization link.');
      if (telegram?.openLink) telegram.openLink(google.href);
      else window.open(google.href,'_blank','noopener,noreferrer');
      notice='Finish in your browser, then return here.';
    } else if (kind==='disconnect') {
      await request('/connections/'+encodeURIComponent(id),'DELETE');await refresh();notice='Source disconnected.';
    } else if (kind==='demo') await runStarted(await request<Started>('/demo','POST',{goal:'Show the programme',client_request_id:crypto.randomUUID()}));
    else if(kind==='chat-card') {tab='cards';await openBrief(id,chatId);}
    else if(kind==='earlier-chat'&&chatId) await loadChat(chatId,true);
    else if(kind==='follow-chat'&&detail) {
      const card=detail;
      const thread=detailThread ?? card.thread_id;
      if(thread&&thread!==chatId) await loadChat(thread);
      if(!thread) {
        const created=await request<{id:string}>('/threads','POST',{brief_id:card.id});
        await loadChat(created.id);
      }
      tab='home';detail=undefined;scrollChat=true;
    }
    else if (kind==='person') await openBrief(id);
    else if (kind==='card') { const card=bookmarks.find(item=>item.id===id);if(card) await openBrief(card.brief_id); }
    else if (kind==='history') {
      const item=history.find(row=>row.id===id);
      if(item) {
        await loadChat(item.thread_id);
        if(turns.length) {tab='home';detail=undefined;}
        else await openBrief(item.brief.id,item.thread_id);
      }
    }
    else if (kind==='more-cards') await loadCards(true);
    else if (kind==='more-history') await loadHistory(true);
    else if (kind==='save') {
      await request('/bookmarks','POST',{brief_id:id,client_action_id:crypto.randomUUID()});await loadCards();notice='Card saved.';
    } else if (kind==='pin') {
      const item=bookmarks.find(row=>row.id===id);
      if(item) {
        await request('/bookmarks/'+item.id,'PATCH',{pinned:!item.pinned},{'if-match':'"'+item.version+'"'});
        await loadCards();notice=item.pinned?'Card unpinned.':'Card pinned.';
      }
    } else if (kind==='remove-card') { await request('/bookmarks/'+id,'DELETE');await loadCards();notice='Card removed.'; }
    else if (kind==='deliver') {
      const result=await request<{job_id?:string;status:string}>('/bookmarks/'+id+'/deliveries','POST',{delivery_action_id:crypto.randomUUID()});
      const job=result.job_id ? await waitForJob(()=>request('/jobs/'+result.job_id)) : undefined;
      notice=(job?.result?.status ?? result.status)==='sent'?'Sent to your bot chat.':'Card stays saved in BeforeHi. Check your bot chat before retrying.';
    } else if (kind==='clear-history' && window.confirm('Delete all question history? Saved cards will stay.')) {
      await request('/history','DELETE');resetChat();await loadHistory();notice='History deleted.';
    } else if ((kind==='transfer'||kind==='keep-separate') && pairing?.snapshot) {
      const result=await request<Pairing>('/pairings/'+id+'/legacy-choice','POST',{choice:kind==='transfer'?'transfer_all':'keep_separate',
        revision:pairing.snapshot.revision});
      pairing=result.snapshot?result:undefined;
      notice=result.status==='linked'?'Glasses linked.':result.status==='cancelled'?'Kept separate.':'Confirm on your glasses to finish.';
      await refresh();
    }
  });
});

function updateTheme() {
  applyTheme(document.documentElement,telegram?.themeParams);
}
updateTheme();
telegram?.onEvent?.('themeChanged',updateTheme);
telegram?.ready();
telegram?.expand();

document.addEventListener('visibilitychange',()=>{
  if (document.visibilityState==='visible' && signed && !busy) void refresh().then(render).catch(()=>{});
});

async function boot() {
  try {
    if (!telegram?.initData) return;
    token=sessionStorage.getItem(sessionKey) ?? '';
    if (token) {
      try { if ((await request<{channel:string}>('/session')).channel!=='telegram') token=''; }
      catch {token='';}
    }
    if (!token) {
      token=(await request<{token:string}>('/auth/telegram','POST',{initData:telegram.initData})).token;
      sessionStorage.setItem(sessionKey,token);
    }
    signed=true;
    setup=localStorage.getItem(launchKey)!=='done';
    await Promise.all([refresh(),loadCards()]);
    const recent=await request<{thread_id:string|null}>('/chat/recent');
    if(recent.thread_id) await loadChat(recent.thread_id);
    const saved=new URLSearchParams(location.search).get('saved');
    const matching=saved && bookmarks.find(item=>item.id===saved);
    if (matching) {setup=false;tab='cards';await openBrief(matching.brief_id);}
  } catch (err) { error=err instanceof Error?err.message:'Could not sign in.'; }
  finally {ready=true;render();}
}
render();
void boot();

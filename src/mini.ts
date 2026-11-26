import './mini.css';
import chatIcon from '@phosphor-icons/core/assets/regular/chat-circle-dots.svg?raw';
import chatActiveIcon from '@phosphor-icons/core/assets/fill/chat-circle-dots-fill.svg?raw';
import cardsIcon from '@phosphor-icons/core/assets/regular/cards.svg?raw';
import cardsActiveIcon from '@phosphor-icons/core/assets/fill/cards-fill.svg?raw';
import historyIcon from '@phosphor-icons/core/assets/regular/clock-counter-clockwise.svg?raw';
import historyActiveIcon from '@phosphor-icons/core/assets/fill/clock-counter-clockwise-fill.svg?raw';
import settingsIcon from '@phosphor-icons/core/assets/regular/gear-six.svg?raw';
import settingsActiveIcon from '@phosphor-icons/core/assets/fill/gear-six-fill.svg?raw';
import prepIcon from '@phosphor-icons/core/assets/regular/calendar-check.svg?raw';
import eventIcon from '@phosphor-icons/core/assets/regular/users-three.svg?raw';
import personIcon from '@phosphor-icons/core/assets/regular/user-focus.svg?raw';
import sendIcon from '@phosphor-icons/core/assets/regular/paper-plane-tilt.svg?raw';
import { BeforehiError,beforehiRequest } from './beforehi-client';
import type { Bookmark,Brief,ChatContext,ChatTurn,Connection,EventPerson,History,HomeEvent,Job,Meeting,Page,Pairing,Preferences,Started } from './beforehi-client';
import { createBeforehiWorkflow } from './beforehi-workflow';
import { applyTheme,escapeHtml as e,safeHref } from './mini-ui';
import type { TelegramAppearance,Theme } from './mini-ui';
import { briefFacts,renderChatTurn } from './chat-ui';
import { chatHome } from './chat-home';
import type { HomeCard } from './chat-home';

type Telegram = TelegramAppearance & {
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
const tabs = [
  { id: 'home', label: 'Chat', icon: chatIcon, activeIcon: chatActiveIcon },
  { id: 'cards', label: 'Cards', icon: cardsIcon, activeIcon: cardsActiveIcon },
  { id: 'history', label: 'History', icon: historyIcon, activeIcon: historyActiveIcon },
  { id: 'settings', label: 'Settings', icon: settingsIcon, activeIcon: settingsActiveIcon },
] as const;
const controlsSize = typeof ResizeObserver === 'function'
  ? new ResizeObserver(([entry]) => root.style.setProperty('--chat-controls-height', entry.target.getBoundingClientRect().height + 'px'))
  : undefined;
const homeListSize = typeof ResizeObserver === 'function'
  ? new ResizeObserver(()=>{
    const list=root.querySelector<HTMLElement>('.home-context');
    if(list)updateHomeListFade(list);
  }) : undefined;
let tab:Tab = 'home';
let tabRevision=0;
let tabLoadedAt:Partial<Record<Tab,number>>={};
const tabFreshForMs=5000;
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
let homeEvents:HomeEvent[] = [];
let homeHistory:History[] = [];
let homeContextRevision=0;
let homeScrollTop=0;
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
let chatDraftContext:{text:string;context:ChatContext}|undefined;
let sending=false;
let chatWatch:AbortController|undefined;
let chatRevision=0;
let scrollChat=false;

const request = <T,>(path:string,method='GET',data?:unknown,extra?:Record<string,string>) =>
  beforehiRequest<T>(base,token,path,method,data,extra);
const workflow = createBeforehiWorkflow(request);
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
const pageHeading = (title:string,description='',extra='') =>
  '<header class="page-heading"><span class="brand-mark" aria-hidden="true"></span><div>' +
  '<h1>' + e(title) + '</h1>' + (description ? '<p>' + e(description) + '</p>' : '') +
  extra + '</div></header>';
const row = (title:string,subtitle:string,kind:string,id:string) => '<button type="button" class="row" data-action="' + kind + '" data-id="' + e(id) +
  '"' + (busy ? ' disabled' : '') + '><span class="row-copy"><strong>' + e(title) + '</strong>' +
  (subtitle ? '<small>' + e(subtitle) + '</small>' : '') + '</span><span class="chevron" aria-hidden="true">›</span></button>';

function link(text:string,url:string) {
  const href=safeHref(url);
  return href ? '<a href="' + e(href) + '" target="_blank" rel="noopener noreferrer" class="link" data-external>' + e(text) + '<span aria-hidden="true"> ↗</span></a>' : '';
}

function currentConnection(provider:string) { return connections.find(connection=>connection.provider===provider); }
function setupView() {
  return pageHeading('Make the next hello count.','Prepare for a meeting or find the right person at an event.') +
    structure('Connect your sources',
      '<div class="setting"><div><strong>Google Calendar</strong><small>Read upcoming meetings</small></div>' +
      action(currentConnection('google_calendar')?'Connected':'Connect','calendar') + '</div>' +
      '<div class="setting"><div><strong>Luma</strong><small>Use a public event programme</small></div>' +
      action(currentConnection('luma')?'Connected':'Add event','setup-luma') + '</div>') +
    action(connections.length ? 'Continue' : 'Continue without connecting','finish-setup','','primary wide');
}

const homeContext = () => chatHome(meetings,homeEvents,homeHistory);
const icon = (svg:string) => '<span class="inline-icon" aria-hidden="true">'+svg+'</span>';
const suggestionIcons = {person:personIcon,event:eventIcon,meeting:prepIcon};
const relativeTime = new Intl.RelativeTimeFormat('en',{numeric:'auto'});

function homeDate(stamp:Date,options:Intl.DateTimeFormatOptions,timeZone?:string) {
  try {return stamp.toLocaleString('en',{...options,timeZone});}
  catch {return stamp.toLocaleString('en',options);}
}

function updateHomeListFade(list:HTMLElement) {
  list.classList.toggle('has-more',list.scrollHeight-list.clientHeight-list.scrollTop>1);
}

function homeCard(card:HomeCard) {
  const upcoming=card.isUpcoming;
  const time=Date.parse(card.startsAt ?? '');
  const hasTime=Number.isFinite(time);
  const stamp=hasTime ? new Date(time) : undefined;
  const timeZone=card.timeZone || undefined;
  const days=Math.max(0,Math.floor((Date.now()-Date.parse(card.seenAt ?? ''))/86_400_000));
  const lastSeen=Number.isFinite(days) ? (days<7?relativeTime.format(-days,'day'):relativeTime.format(-Math.floor(days/7),'week')) : '';
  const details=[card.source,card.detail,upcoming&&stamp?homeDate(stamp,{hour:'numeric',minute:'2-digit'},timeZone)
    :lastSeen?'Searched '+lastSeen:''].filter(Boolean).join(' · ');
  const badge=upcoming&&stamp
    ? '<span class="home-date"><b>'+e(homeDate(stamp,{day:'numeric'},timeZone))+'</b>'+
      e(homeDate(stamp,{month:'short'},timeZone))+'</span>'
    : icon(card.kind==='person'?personIcon:eventIcon);
  return '<button class="home-context-card" type="button" data-action="home-card" data-id="'+e(card.id)+'"'+(busy?' disabled':'')+'>'+
    '<span class="home-context-copy"><strong>'+e(card.title)+'</strong>'+(details?'<small>'+e(details)+'</small>':'')+'</span>'+badge+'</button>';
}

function home() {
  const emptyChat=turns.length===0;
  const {cards,suggestions}=homeContext();
  const welcome=(cards.length?'<section class="home-context" aria-label="Events and people" tabindex="0"><div class="home-context-items">'+
    cards.map(homeCard).join('')+'</div></section>':'')+
    '<div class="chat-welcome">'+pageHeading('Who are you meeting?','Ask about a person, an upcoming meeting, or a public event.',
      cards.length?'':action('Try the demo programme','demo','','quiet'))+'</div>';
  const prompts=emptyChat?'<div class="chat-suggestions" aria-label="Suggested questions">'+suggestions.map(item=>
    '<button type="button" data-action="home-suggestion" data-id="'+item.id+'"'+(busy?' disabled':'')+'>'+
    icon(suggestionIcons[item.id])+'<span>'+e(item.label)+'</span></button>').join('')+'</div>':'';
  return (emptyChat?'':'<div class="chat-head">'+pageHeading('Chat')+action('New chat','new-chat','','quiet')+'</div>')+
    (emptyChat?'<div class="chat-start">'+welcome+'</div>':'<div class="chat-feed">'+
      (chatCursor?action('Earlier messages','earlier-chat','','quiet'):'')+turns.map(renderChatTurn).join('')+'</div>')+
    '<div class="chat-controls">'+prompts+'<form class="composer" data-form="chat"><label class="sr-only" for="chat-message">Message BeforeHi</label>'+
    '<textarea id="chat-message" name="message" rows="1" maxlength="800" placeholder="Ask BeforeHi" required>'+e(chatDraft)+'</textarea>'+
    '<button class="button primary" type="submit" aria-label="Send"'+(sending||turns.some(pendingTurn)?' disabled':'')+'>'+icon(sendIcon)+'</button></form></div>';
}

function settings() {
  const sourceRows = connections.map(connection=>'<div class="setting"><div><strong>' + e(({google_calendar:'Google Calendar',luma:'Luma public programme',
    ics:'Calendar file',program:'Imported programme',organizer_csv:'Organizer roster'})[connection.provider] ?? 'Connected source') +
    '</strong><small>' + e(connection.coverage.replaceAll('_',' ')) + '</small></div>' + action('Remove','disconnect',connection.id,'quiet') + '</div>').join('');
  return pageHeading('Settings','Manage your profile, sources, and glasses.') +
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
    return pageHeading('Cards','Revisit the briefs you’ve saved.') +
      (pinned ? structure('Pinned',pinned) : '') +
      (ordinary || !pinned ? structure('Saved cards',ordinary || empty('Save a brief to see it here and on your linked glasses.')) : '') +
      (bookCursor ? action('Load more','more-cards') : '');
  }
  return pageHeading('History','What you’ve searched for.') + structure('Recent questions',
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
  return action('‹ Back','back','','quiet') + pageHeading(v.title) +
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
  controlsSize?.disconnect();
  homeListSize?.disconnect();
  const banner = (error ? '<p class="error" role="alert">' + e(error) + '</p>' : '') +
    (notice ? '<p class="notice" role="status">' + e(notice) + '</p>' : '') +
    (busy ? '<p class="progress" role="status"><span></span>' + e(busy) + '</p>' : '');
  if (!ready || !signed) {
    root.innerHTML = banner + pageHeading(ready ? 'Open BeforeHi in Telegram' : 'Opening BeforeHi…','',
      ready && botLink ? link('Open the BeforeHi bot',botLink) : '');
    return;
  }
  const dock = '<div class="dock-glow" aria-hidden="true"></div><nav class="tab-dock" aria-label="BeforeHi">' + tabs.map(({id,label,icon,activeIcon}) => {
    const active = tab === id;
    return '<button type="button" data-action="tab" data-id="' + id +
      '"' + (active ? ' aria-current="page"' : '') + (busy ? ' disabled' : '') +
      '><span aria-hidden="true">' + (active ? activeIcon : icon) + '</span>' + label + '</button>';
  }).join('') + '</nav>';
  let body = setup ? setupView() : detail ? detailView(detail) : tab==='settings' ? settings() : tab==='home' ? home() : list();
  if (pairing?.snapshot) body += structure('Move your saved work?',
    '<div class="setting"><div><strong>' + pairing.snapshot.bookmarks + ' cards · ' + pairing.snapshot.conversations + ' conversations</strong>' +
    '<small>Confirm transfer on both devices.</small></div></div>' + action('Transfer','transfer',pairing.pairing_id) +
    action('Keep separate','keep-separate',pairing.pairing_id));
  const inChat=!setup&&!detail&&tab==='home';
  root.classList.toggle('chat-shell',inChat);
  root.classList.toggle('chat-home-shell',inChat&&!turns.length);
  root.innerHTML = banner + body + (setup ? '' : dock);
  const controls = root.querySelector('.chat-controls');
  if (controls&&turns.length) controlsSize?.observe(controls);
  const homeList=root.querySelector<HTMLElement>('.home-context');
  if(homeList) {
    homeList.scrollTop=homeScrollTop;
    homeScrollTop=homeList.scrollTop;
    updateHomeListFade(homeList);
    homeList.addEventListener('scroll',()=>{
      homeScrollTop=homeList.scrollTop;
      updateHomeListFade(homeList);
    },{passive:true});
    homeListSize?.observe(homeList);
    if(homeList.firstElementChild)homeListSize?.observe(homeList.firstElementChild);
  }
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

async function refresh(apply=()=>true) {
  const [source,upcoming,session,prefs] = await Promise.all([request<Page<Connection>>('/connections'),request<Page<Meeting>>('/meetings'),
    request<{devices:number}>('/session'),request<Preferences>('/preferences')]);
  if(!apply())return;
  connections=source.items;
  meetings=upcoming.items;
  devices=session.devices;
  preference=prefs;
  tabLoadedAt.settings=Date.now();
}
async function loadCards(more=false,apply=()=>true) {
  const page=await workflow.loadCards({cursor:more ? bookCursor ?? undefined : undefined});
  if(!apply())return;
  bookmarks=more?[...bookmarks,...page.items]:page.items;
  bookCursor=page.next_cursor ?? null;
  tabLoadedAt.cards=Date.now();
}
async function loadHistory(more=false,apply=()=>true) {
  const page=await request<Page<History>>('/history'+(more&&historyCursor?'?cursor='+encodeURIComponent(historyCursor):''));
  if(!apply())return;
  history=more?[...history,...page.items]:page.items;
  historyCursor=page.next_cursor ?? null;
  tabLoadedAt.history=Date.now();
}

async function loadHomeContext(apply=()=>true) {
  const revision=++homeContextRevision;
  const [events,lookups]=await Promise.allSettled([
    request<Page<HomeEvent>>('/home-events'),request<Page<History>>('/history?limit=12'),
  ]);
  if(revision!==homeContextRevision||!apply())return;
  if(events.status==='fulfilled')homeEvents=events.value.items;
  if(lookups.status==='fulfilled')homeHistory=lookups.value.items;
  if(events.status==='fulfilled'&&lookups.status==='fulfilled')tabLoadedAt.home=Date.now();
}

async function selectTab(next:Tab) {
  const revision=++tabRevision;
  if(!signed||busy||(next===tab&&!detail))return;
  const current=()=>revision===tabRevision&&signed&&!busy;
  const needsRefresh=(data:Tab)=>Date.now()-(tabLoadedAt[data] ?? 0)>tabFreshForMs;
  try {
    if(next==='cards'&&needsRefresh('cards'))await loadCards(false,current);
    if(next==='history'&&needsRefresh('history'))await loadHistory(false,current);
    if(next==='home'||next==='settings')await Promise.all([
      needsRefresh('settings') ? refresh(current) : undefined,
      next==='home'&&needsRefresh('home') ? loadHomeContext(current) : undefined,
    ]);
  } catch(err) {
    if(!current())return;
    if(err instanceof BeforehiError&&err.status===401)loseSession();
    error=err instanceof Error ? err.message : 'Could not open this page. Try again.';
    render();
    return;
  }
  if(!current())return;
  if(next!=='home')stopChatWatch();
  tab=next;detail=undefined;pairing=undefined;notice='';error='';
  render();
  if(next==='home'&&chatId)void pollChat(chatId);
}

async function runStarted(start:Started) {
  const result=await workflow.waitForBrief(start, {onProgress:item=>{busy=item.stage;render();}});
  detail=result.brief;
  detailThread=result.thread_id;
  people=result.people;
  programmeDemo=result.synthetic === true;
}
async function openBrief(id:string,thread?:string) {
  const result=await workflow.loadBrief(id,thread);
  detail=result.brief;
  detailThread=result.thread_id;
  people=undefined;
  programmeDemo=false;
}

const pendingTurn=(turn:ChatTurn)=>turn.state==='queued'||turn.state==='running';
function stopChatWatch() {
  chatWatch?.abort();
  chatWatch=undefined;
}

function loseSession() {
  stopChatWatch();
  tabRevision++;
  tabLoadedAt={};
  chatRevision++;
  sending=false;
  workflow.resetSession();
  ++homeContextRevision;
  homeEvents=[];homeHistory=[];homeScrollTop=0;
  sessionStorage.removeItem(sessionKey);
  token='';
  signed=false;
}

async function pollChat(thread:string) {
  stopChatWatch();
  if(tab!=='home')return;
  const turn=turns.find(pendingTurn);
  if(!turn)return;
  const controller=new AbortController();
  chatWatch=controller;
  const active=()=>tab==='home'&&chatId===thread&&chatWatch===controller&&!controller.signal.aborted;
  const update=(job:Job)=>{
    if(!active())return;
    const changed=turn.stage!==job.stage||turn.state!==job.state;
    Object.assign(turn,{state:job.state,stage:job.stage,brief:job.result?.brief,runtime:job.result?.runtime,fallback:job.result?.fallback});
    if(changed) {
      if(!pendingTurn(turn))delete tabLoadedAt.history;
      scrollChat=document.documentElement.scrollHeight-window.scrollY-window.innerHeight<160;
      render();
    }
  };
  try {
    update(await workflow.waitForJob(turn.id,{
      signal:controller.signal,timeoutMs:null,intervalMs:850,
      retryDelayMs:attempt=>Math.min(5000,850*(1+attempt)),onProgress:update,
    }));
  } catch(err) {
    if(!active())return;
    if(err instanceof BeforehiError&&err.status===404) {
      try {
        const fresh=await workflow.loadThread(thread);
        if(!active())return;
        const refreshed=fresh.items.find(item=>item.id===turn.id);
        if(refreshed&&!pendingTurn(refreshed)) {Object.assign(turn,refreshed);render();return;}
      } catch(refreshError) {
        if(!active())return;
        err=refreshError;
      }
    }
    if(err instanceof BeforehiError&&err.status===401) loseSession();
    turn.state='failed';
    turn.stage=err instanceof BeforehiError&&err.status===404 ? 'This thread is no longer available.'
      : err instanceof Error ? err.message : 'Could not load this reply.';
    render();
  } finally {
    if(chatWatch===controller) {
      const hasNext=active()&&turns.some(pendingTurn);
      chatWatch=undefined;
      if(hasNext)void pollChat(thread);
    }
  }
}

async function loadChat(thread:string,older=false,pendingOnly=false) {
  if(!older) {stopChatWatch();chatRevision++;sending=false;}
  const revision=chatRevision;
  const response=await workflow.loadThread(thread,older ? chatCursor ?? undefined : undefined).catch(err=>{
    if(!older&&revision===chatRevision&&chatId)void pollChat(chatId);
    throw err;
  });
  if(revision!==chatRevision||(older&&chatId!==thread))return;
  if(pendingOnly&&!response.items.some(pendingTurn))return;
  chatId=response.thread_id;
  turns=older?[...response.items,...turns]:response.items;
  chatCursor=response.next_cursor ?? null;
  if(!older)scrollChat=turns.length>0;
  void pollChat(response.thread_id);
}
function resetChat(keepQuestionReceipt=false) {
  stopChatWatch();chatRevision++;sending=false;
  if(!keepQuestionReceipt)workflow.resetQuestions();
  chatId=undefined;turns=[];chatCursor=null;chatDraft='';chatDraftContext=undefined;detail=undefined;
  homeScrollTop=0;
}
async function sendChat(message:string,context?:ChatContext) {
  if(sending||turns.some(pendingTurn)||!message.trim())return;
  const text=message.trim();
  const revision=chatRevision;
  sending=true; error='';notice='';detail=undefined;tab='home';render();
  try {
    const start=await workflow.sendQuestion({message:text,context,threadId:chatId});
    if(revision!==chatRevision)return;
    chatId=start.thread_id;
    delete tabLoadedAt.history;
    if(!turns.some(item=>item.id===start.job_id))turns.push({id:start.job_id,question:text,state:'queued',stage:'Starting your search'});
    chatDraft='';chatDraftContext=undefined;scrollChat=true;
    void pollChat(chatId);
  } catch(err) {
    if(revision!==chatRevision)return;
    error=err instanceof Error?err.message:'Could not send the message.';
    if(err instanceof BeforehiError&&err.status===401) {loseSession();render();}
  } finally { if(revision===chatRevision){sending=false;render();} }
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
    if (err instanceof BeforehiError && err.status===401) loseSession();
  } finally { busy='';render(); }
}

root.addEventListener('input',event=>{
  tabRevision++;
  if(event.target instanceof HTMLTextAreaElement&&event.target.id==='chat-message') chatDraft=event.target.value;
});
root.addEventListener('submit', event => {
  const target=event.target;
  if (!(target instanceof HTMLFormElement)) return;
  event.preventDefault();
  tabRevision++;
  const values=new FormData(target);
  const mode=target.dataset.form;
  const file=values.get('file');
  if(mode==='chat') {
    chatDraft=String(values.get('message') ?? '');
    const context=chatDraftContext&&chatDraft.includes(chatDraftContext.text) ? chatDraftContext.context : undefined;
    void sendChat(chatDraft,context);return;
  }
  void operation('Preparing…',async()=>{
    if (mode==='luma') {
      const text=String(values.get('url') ?? '');
      if (!text) return;
      if (/^https?:\/\//i.test(text)) {
        const [url,...goal]=text.split(/\s+/);
        await runStarted(await request<Started>('/imports','POST',{source:'luma_public',url,goal:goal.join(' ')||'Show the programme',client_request_id:crypto.randomUUID()}));
        await Promise.all([refresh(),loadHomeContext()]);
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

function putChatDraft(text:string,context?:ChatContext) {
  const field=root.querySelector<HTMLTextAreaElement>('#chat-message');
  if(!field)return;
  chatDraft=field.value=text.slice(0,field.maxLength);
  chatDraftContext=context ? {text:chatDraft,context} : undefined;
  field.focus({preventScroll:true});
  field.setSelectionRange(chatDraft.length,chatDraft.length);
}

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
  if(kind==='tab') {
    const destination=tabs.find(item=>item.id===id);
    if(destination)void selectTab(destination.id);
    return;
  }
  tabRevision++;
  if (kind==='finish-setup' || kind==='setup-luma') {
    if(kind==='setup-luma')stopChatWatch();
    setup=false;localStorage.setItem(launchKey,'done');tab=kind==='setup-luma'?'settings':'home';render();return;
  }
  if (kind==='back') {detail=undefined;people=undefined;notice='';error='';render();return;}
  if(kind==='new-chat'&&!sending) {resetChat();render();void loadHomeContext().then(render);return;}
  if(kind==='home-suggestion') {
    const {suggestions}=homeContext();
    const item=suggestions.find(value=>value.id===id);
    if(item)putChatDraft(item.draft.text,item.draft.context);
    return;
  }
  if(kind==='home-card') {
    const {cards}=homeContext();
    const item=cards.find(value=>value.id===id);
    if(!item)return;
    const selection=item.action;
    if('draft' in selection)putChatDraft(selection.draft.text,selection.draft.context);
    else void operation('Opening brief…',()=>openBrief(selection.briefId,selection.threadId));
    return;
  }
  if(kind==='chat-choice') {
    const [turn,candidate]=id.split('|');
    const choice=turns.find(row=>row.id===turn)?.brief?.answer.candidates?.find(row=>row.id===candidate);
    if(choice) void sendChat([choice.name,choice.organization].filter(Boolean).join(' at '));
    return;
  }
  if(kind==='meeting') {
    if(sending)return;
    resetChat(true);
    void sendChat('Prepare for this meeting',{meeting_id:id});
    return;
  }
  void operation('Loading…',async()=>{
    if (kind==='calendar') {
      const auth=await request<{authorization_url:string}>('/calendar/connect');
      const google=new URL(auth.authorization_url);
      if (google.origin!=='https://accounts.google.com') throw new Error('Unexpected Calendar authorization link.');
      if (telegram?.openLink) telegram.openLink(google.href);
      else window.open(google.href,'_blank','noopener,noreferrer');
      notice='Finish in your browser, then return here.';
    } else if (kind==='disconnect') {
      await request('/connections/'+encodeURIComponent(id),'DELETE');
      await Promise.all([refresh(),loadHomeContext()]);notice='Source disconnected.';
    } else if (kind==='demo') await runStarted(await request<Started>('/demo','POST',{goal:'Show the programme',client_request_id:crypto.randomUUID()}));
    else if(kind==='chat-card') {stopChatWatch();tab='cards';await openBrief(id,chatId);}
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
      if(chatId)void pollChat(chatId);
    }
    else if (kind==='person') await openBrief(id);
    else if (kind==='card') { const card=bookmarks.find(item=>item.id===id);if(card) await openBrief(card.brief_id); }
    else if (kind==='history') {
      const item=history.find(row=>row.id===id);
      if(item) {
        await loadChat(item.thread_id);
        if(turns.length) {tab='home';detail=undefined;if(chatId)void pollChat(chatId);}
        else await openBrief(item.brief.id,item.thread_id);
      }
    }
    else if (kind==='more-cards') await loadCards(true);
    else if (kind==='more-history') await loadHistory(true);
    else if (kind==='save') {
      await workflow.saveCard(id);await loadCards();notice='Card saved.';
    } else if (kind==='pin') {
      const item=bookmarks.find(row=>row.id===id);
      if(item) {
        await request('/bookmarks/'+item.id,'PATCH',{pinned:!item.pinned},{'if-match':'"'+item.version+'"'});
        await loadCards();notice=item.pinned?'Card unpinned.':'Card pinned.';
      }
    } else if (kind==='remove-card') { await request('/bookmarks/'+id,'DELETE');await loadCards();notice='Card removed.'; }
    else if (kind==='deliver') {
      const result=await request<{job_id?:string;status:string}>('/bookmarks/'+id+'/deliveries','POST',{delivery_action_id:crypto.randomUUID()});
      const job=result.job_id ? await workflow.waitForJob(result.job_id) : undefined;
      notice=(job?.result?.status ?? result.status)==='sent'?'Sent to your bot chat.':'Card stays saved in BeforeHi. Check your bot chat before retrying.';
    } else if (kind==='clear-history' && window.confirm('Delete all question history? Saved cards will stay.')) {
      await request('/history','DELETE');resetChat();homeHistory=[];
      await Promise.all([loadHistory(),loadHomeContext()]);notice='History deleted.';
    } else if ((kind==='transfer'||kind==='keep-separate') && pairing?.snapshot) {
      const result=await request<Pairing>('/pairings/'+id+'/legacy-choice','POST',{choice:kind==='transfer'?'transfer_all':'keep_separate',
        revision:pairing.snapshot.revision});
      pairing=result.snapshot?result:undefined;
      notice=result.status==='linked'?'Glasses linked.':result.status==='cancelled'?'Kept separate.':'Confirm on your glasses to finish.';
      await refresh();
    }
  });
});

const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
function updateTheme() {
  const webApp = telegram?.initData ? telegram : undefined;
  applyTheme(document.documentElement,telegram?.themeParams,webApp,systemTheme.matches ? 'dark' : 'light');
}
updateTheme();
systemTheme.addEventListener('change',updateTheme);
telegram?.onEvent?.('themeChanged',updateTheme);
telegram?.ready();
telegram?.expand();

const viewport = window.visualViewport;
if (viewport) {
  const updateViewport = () => {
    const covered = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
    document.documentElement.style.setProperty('--viewport-bottom', covered + 'px');
  };
  viewport.addEventListener('resize',updateViewport);
  viewport.addEventListener('scroll',updateViewport);
  updateViewport();
}

document.addEventListener('visibilitychange',()=>{
  if (document.visibilityState==='visible' && signed && !busy)
    void Promise.all([refresh(),tab==='home'?loadHomeContext():undefined]).then(render).catch(()=>{});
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
    await Promise.all([refresh(),loadCards(),loadHomeContext()]);
    const recent=await workflow.loadRecentChat();
    if(recent.thread_id) await loadChat(recent.thread_id,false,true);
    const saved=new URLSearchParams(location.search).get('saved');
    const matching=saved && bookmarks.find(item=>item.id===saved);
    if (matching) {stopChatWatch();setup=false;tab='cards';await openBrief(matching.brief_id);}
  } catch (err) { error=err instanceof Error?err.message:'Could not sign in.'; }
  finally {ready=true;render();}
}
render();
void boot();

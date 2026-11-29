import './mini.css';
import chatIcon from '@phosphor-icons/core/assets/regular/chat-circle-dots.svg?raw';
import chatActiveIcon from '@phosphor-icons/core/assets/fill/chat-circle-dots-fill.svg?raw';
import savedIcon from '@phosphor-icons/core/assets/regular/bookmark-simple.svg?raw';
import savedActiveIcon from '@phosphor-icons/core/assets/fill/bookmark-simple-fill.svg?raw';
import historyIcon from '@phosphor-icons/core/assets/regular/clock-counter-clockwise.svg?raw';
import historyActiveIcon from '@phosphor-icons/core/assets/fill/clock-counter-clockwise-fill.svg?raw';
import settingsIcon from '@phosphor-icons/core/assets/regular/gear-six.svg?raw';
import settingsActiveIcon from '@phosphor-icons/core/assets/fill/gear-six-fill.svg?raw';
import prepIcon from '@phosphor-icons/core/assets/regular/calendar-check.svg?raw';
import checkIcon from '@phosphor-icons/core/assets/regular/check.svg?raw';
import boldCheckIcon from '@phosphor-icons/core/assets/bold/check-bold.svg?raw';
import calendarIcon from '@phosphor-icons/core/assets/regular/calendar-blank.svg?raw';
import lumaIcon from '@phosphor-icons/core/assets/regular/calendar-dot.svg?raw';
import googleCalendarLogo from './assets/brand/google-calendar.svg?raw';
import lumaLogo from './assets/brand/luma.svg?raw';
import githubIcon from '@phosphor-icons/core/assets/regular/github-logo.svg?raw';
import linkedinIcon from '@phosphor-icons/core/assets/regular/linkedin-logo.svg?raw';
import websiteIcon from '@phosphor-icons/core/assets/regular/globe-simple.svg?raw';
import fileIcon from '@phosphor-icons/core/assets/regular/file-text.svg?raw';
import clipboardIcon from '@phosphor-icons/core/assets/regular/clipboard-text.svg?raw';
import pencilIcon from '@phosphor-icons/core/assets/regular/pencil-simple.svg?raw';
import customerIcon from '@phosphor-icons/core/assets/regular/user-plus.svg?raw';
import partnerIcon from '@phosphor-icons/core/assets/regular/handshake.svg?raw';
import investorIcon from '@phosphor-icons/core/assets/regular/chart-line-up.svg?raw';
import plusIcon from '@phosphor-icons/core/assets/regular/plus.svg?raw';
import closeIcon from '@phosphor-icons/core/assets/regular/x.svg?raw';
import trashIcon from '@phosphor-icons/core/assets/regular/trash.svg?raw';
import arrowUpRightIcon from '@phosphor-icons/core/assets/regular/arrow-up-right.svg?raw';
import refreshIcon from '@phosphor-icons/core/assets/regular/arrows-clockwise.svg?raw';
import rightIcon from '@phosphor-icons/core/assets/regular/caret-right.svg?raw';
import eventIcon from '@phosphor-icons/core/assets/regular/users-three.svg?raw';
import briefIcon from '@phosphor-icons/core/assets/regular/book-open.svg?raw';
import personIcon from '@phosphor-icons/core/assets/regular/user-focus.svg?raw';
import moreIcon from '@phosphor-icons/core/assets/regular/dots-three.svg?raw';
import sendIcon from '@phosphor-icons/core/assets/regular/paper-plane-tilt.svg?raw';
import microphoneIcon from '@phosphor-icons/core/assets/regular/microphone.svg?raw';
import stopIcon from '@phosphor-icons/core/assets/fill/stop-fill.svg?raw';
import lockIcon from '@phosphor-icons/core/assets/regular/lock-simple.svg?raw';
import caretDownIcon from '@phosphor-icons/core/assets/regular/caret-down.svg?raw';
import caretUpIcon from '@phosphor-icons/core/assets/regular/caret-up.svg?raw';
import { BeforehiError,beforehiRequest,beforehiTranscribe,effectiveProfileAbout } from './beforehi-client';
import type { Bookmark,BookmarkState,Brief,ChatAttachment,ChatContext,ChatHistory,ChatTurn,Connection,EventPerson,History,HomeEvent,Job,Meeting,Page,Pairing,Preferences,ProfileProvider,ProfileSetup,ProfileSourceStatus,ProgrammeItem,Started,OpenTopic,TopicRef,TopicPersonal,ProfileMemory,ProfileMemoryPage,GithubPrivateRepos } from './beforehi-client';
import { createBeforehiWorkflow } from './beforehi-workflow';
import { connectPluginHost } from './beforehi-plugin';
import type { GlassesRoute } from './beforehi-plugin';
import { applyTheme,escapeHtml as e,keyboardLayout,parseThemeMode,profileUpdateLabel,safeHref } from './mini-ui';
import type { TelegramAppearance,Theme,ThemeMode } from './mini-ui';
import { attachmentLabel,briefFacts,recommendationList,renderChatTurn } from './chat-ui';
import { chatHome,historyItemKind } from './chat-home';
import { eventSource,eventSourceLabel } from '../server/event-links.ts';
import { selectFollowups } from '../server/chat-followups';
import { maxAttachmentLength,maxChatAttachments } from '../server/chat-attachments';
import type { Followup } from '../server/chat-followups';
import type { HomeCard } from './chat-home';
import { createPhoneVoice } from './phone-voice';
import { dictationCancelProgress,dictationZone } from './dictation-gesture';
import { describeProfileNote,firstProfileQuestion } from './onboarding';
import { activeInvitation,launchTicket,pairingLink } from './telegram-pairing';
import { root } from './mini-shell';

type Telegram = TelegramAppearance & {
  initData:string;themeParams?:Theme;ready():void;expand():void;
  platform?:string;
  SettingsButton?:{isVisible:boolean;show():void;hide():void};
  onEvent?(type:string,callback:()=>void):void;openLink?(url:string):void;
};
const plugin=connectPluginHost();
const telegram = plugin?undefined:(window as Window & {Telegram?:{WebApp?:Telegram}}).Telegram?.WebApp;
const screen = root.querySelector<HTMLElement>('.mini-screen')!;
const dock = root.querySelector<HTMLElement>('.tab-dock')!;
const dockGlow = root.querySelector<HTMLElement>('.dock-glow')!;
const listMenu = root.querySelector<HTMLElement>('#list-actions-menu')!;
const quoteAction = root.querySelector<HTMLButtonElement>('.quote-action')!;
const bottomSheet = root.querySelector<HTMLDialogElement>('.bottom-sheet')!;
new ResizeObserver(positionSheetToast).observe(bottomSheet);
const feedback = root.querySelector<HTMLElement>('.mini-feedback')!;
const feedbackStatus = feedback.querySelector<HTMLElement>('.feedback-status')!;
const feedbackError = feedback.querySelector<HTMLElement>('.feedback-error')!;
const base = import.meta.env.VITE_API_BASE_URL || '/api';
const bot = String(import.meta.env.VITE_TELEGRAM_BOT_USERNAME ?? '');
const botLink = /^[a-z0-9_]{5,32}$/i.test(bot) ? 'https://t.me/' + bot : '';
const sessionKey = 'beforehi:telegram-session';
const activeChatKey = plugin?'beforehi:plugin:active-chat':'beforehi:active-chat';
const restartKey = 'beforehi:account-restart';
const launchHash = new URLSearchParams(telegram?.initData).get('hash') ?? '';
const pairAuthKey='beforehi:pairing-launch';
let incomingTicket=launchTicket(telegram?.initData??'');
let pendingRestart = '';
const themeKey = 'beforehi:appearance';
let themeMode:ThemeMode='telegram';
try {themeMode=parseThemeMode(localStorage.getItem(themeKey));} catch {}
type Tab = 'home'|'history'|'cards'|'settings';
const tabs = [
  { id: 'home', label: 'Chat', icon: chatIcon, activeIcon: chatActiveIcon },
  { id: 'cards', label: 'Saved', icon: savedIcon, activeIcon: savedActiveIcon },
  { id: 'history', label: 'History', icon: historyIcon, activeIcon: historyActiveIcon },
  { id: 'settings', label: 'Settings', icon: settingsIcon, activeIcon: settingsActiveIcon },
] as const;
dock.innerHTML = tabs.map(({id,label,icon,activeIcon}) =>
  '<button type="button" data-action="tab" data-id="'+id+'">'+
  '<span class="tab-icon" aria-hidden="true">'+icon+activeIcon+'</span>'+label+'</button>').join('');
const tabButtons = dock.querySelectorAll('button');
const controlsSize = typeof ResizeObserver === 'function'
  ? new ResizeObserver(([entry]) => {
    root.style.setProperty('--chat-controls-height', entry.target.getBoundingClientRect().height + 'px');
    positionFeedback();
  })
  : undefined;
const scrollFadeSize = typeof ResizeObserver === 'function'
  ? new ResizeObserver(()=>{
    const area=root.querySelector<HTMLElement>('.home-context, .topic-content');
    if(area)updateScrollFade(area);
    positionFeedback();
  }) : undefined;
let tab:Tab = 'home';
let tabRevision=0;
let tabLoadedAt:Partial<Record<Tab,number>>={};
const tabFreshForMs=5000;
let token = '';
let setup = false;
let setupStep:'calendar'|'profile'|'goal'='calendar';
let profileSetup:ProfileSetup|undefined;
let profileMemory:ProfileMemory[]=[];
let profileMemoryNext:number|null=null;
let githubPrivate:GithubPrivateRepos|undefined;
let profileNoteOpen=false;
let profileNote='';
let profileNoteBase='';
let suggestedGoal='';
let firstWelcome=false;
let providerReturn:{provider:'calendar'|'github'|'github-private'|'luma-account';expiresAt:number;previousGithub:string}|undefined;
let providerTimer:number|undefined;
let profileDescriptionTimer:number|undefined;
let returning:Promise<void>|undefined;
let signed = false;
let ready = false;
let notice = '';
let error = '';
let busy = '';
const addingProfileSource = 'Adding source…';
const updatingProfileDescription = 'Updating profile description…';
let meetings:Meeting[] = [];
let connections:Connection[] = [];
let bookmarks:Bookmark[] = [];
let eventBookmarks=new Map<string,BookmarkState>();
let bookCursor:string|null = null;
let history:ChatHistory[] = [];
let historyCursor:string|null = null;
let homeEvents:HomeEvent[] = [];
let homeHistory:History[] = [];
let homeContextRevision=0;
let homeScrollTop=0;
let pairing:Pairing|undefined;
let pluginPairing:Pairing|undefined;
let waitingPair='';
let pairingTimer:number|undefined;
let pluginLinked=false;
let devices = 0;
let preference:Preferences|undefined;
let chatId:string|undefined;
let chatTitle='';
let turns:ChatTurn[]=[];
let chatCursor:string|null=null;
let chatDraft='';
let selectedQuote='';
let quoteFrame=0;
let chatDraftContext:{text:string;context:ChatContext}|undefined;
let topic:OpenTopic|undefined;
let topicRef:TopicRef|undefined;
type TopicMode='brief'|'ask';
type RecommendationGroup='meetings'|'talks';
type TopicExtras={people?:EventPerson[];demo?:boolean;note?:string};
type TopicReturn={value:OpenTopic;ref:TopicRef;mode:TopicMode;scrolls:Partial<Record<TopicMode,number>>;
  expanded:Set<RecommendationGroup>;disclosures:Set<string>;extras:TopicExtras;personal:TopicPersonal;
  mirror:boolean;problem:string;loading:boolean};
const topicOrigins:{tab:Tab;thread?:string;title:string;turns:ChatTurn[];cursor:string|null;draft:string;
  attachments:ChatAttachment[];context:typeof chatDraftContext;scroll:number;topic?:TopicReturn}[]=[];
const topicDrafts=new Map<string,{text:string;attachments:ChatAttachment[]}>();
let topicProblem='';
let topicLoading=false;
let topicMode:TopicMode='brief';
let topicScrolls:TopicReturn['scrolls']={};
let topicExpanded:TopicReturn['expanded']=new Set();
let topicDisclosures:TopicReturn['disclosures']=new Set();
let topicExtras:TopicExtras={};
let topicPersonal:TopicPersonal={version:0,marked:false,notes:[]};
let chatAttachments:ChatAttachment[]=[];
let topicNoteOpen=false;
let topicEditingNote:string|undefined;
let topicNoteText='';
let topicRevision=0;
let topicWatch:AbortController|undefined;
let showTopicOnGlasses=false;
let phoneQuestionId:string|undefined;
let sending=false;
let chatWatch:AbortController|undefined;
let chatRevision=0;
let scrollChat=false;
let listMenuTrigger:HTMLButtonElement|undefined;
let displayedFeedback='';
let feedbackTimer:number|undefined;
let renderedPage:{key:string;depth:number;tabIndex:number;mode?:TopicMode}|undefined;
let pageMotion:Animation|undefined;
const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
const navigationMotion={duration:200,easing:'cubic-bezier(.2,.7,.2,1)'};
const tabMotion={duration:300,easing:'cubic-bezier(.25,.55,.3,1)'};
type HeldDictation={pointerId:number;start:{x:number;y:number};bounds:DOMRect;
  zone:ReturnType<typeof dictationZone>;cancelProgress:number;started:boolean;timer?:number};
let heldDictation:HeldDictation|undefined;
let voiceLocked=false;
let voiceHint='';
let voicePromptsExpanded=false;

async function request<T>(path:string,method='GET',data?:unknown,extra?:Record<string,string>) {
  if(!plugin)return beforehiRequest<T>(base,token,path,method,data,extra);
  return plugin.request<T>(path,method,data,extra);
}
const workflow = createBeforehiWorkflow(request);
const phoneVoice=createPhoneVoice(async (wav,signal)=>{
  try {return await (plugin?plugin.dictate(wav,signal):beforehiTranscribe(base,token,wav,signal));}
  catch(err) {
    if((err as Partial<BeforehiError>)?.status===401&&!signal.aborted) {loseSession();render();}
    throw err;
  }
},state=>{
  if(state.phase==='opening') {
    voicePromptsExpanded=Boolean(screen.querySelector('.composer textarea:focus, .chat-suggestions:focus-within'));
  } else if(state.phase==='idle')voicePromptsExpanded=false;
  if(state.phase==='idle'||state.phase==='transcribing') {
    clearHeldDictation();
    voiceLocked=false;
  }
  syncComposer();
},text=>{
  const field=activeComposer()?.querySelector<HTMLTextAreaElement>('textarea');
  if(setup&&field?.form?.dataset.form==='profile-note') {
    field.value=profileNote=text.slice(0,field.maxLength);
    syncComposer();
  } else if(!setup)putChatDraft(text,undefined,false);
});

function clearHeldDictation() {
  window.clearTimeout(heldDictation?.timer);
  heldDictation=undefined;
}

function cancelDictation(hint='') {
  clearHeldDictation();
  voiceLocked=false;
  voiceHint=hint;
  phoneVoice.cancel();
  syncComposer();
}

function beginHeldDictation(hold:HeldDictation) {
  if(heldDictation!==hold||hold.started||hold.zone==='cancel')return;
  hold.started=true;
  voiceHint='';
  void phoneVoice.start();
}

function updateDictationGesture(event:PointerEvent) {
  const hold=heldDictation;
  if(!hold||hold.pointerId!==event.pointerId)return;
  const zone=dictationZone(hold.start,{x:event.clientX,y:event.clientY},hold.bounds);
  if(zone==='lock') {
    hold.zone=zone;
    voiceLocked=true;
    beginHeldDictation(hold);
    clearHeldDictation();
    syncComposer();
    return;
  }
  const progress=dictationCancelProgress(hold.start.x,event.clientX);
  const progressChanged=progress!==hold.cancelProgress;
  hold.cancelProgress=progress;
  if(hold.zone!==zone) {
    hold.zone=zone;
    if(zone==='hold'&&hold.timer===undefined)beginHeldDictation(hold);
    syncComposer();
  } else if(progressChanged) {
    screen.querySelector<HTMLElement>('.voice-feedback')?.style.setProperty('--voice-cancel-progress',String(progress));
  }
  return hold;
}
const action = (label:string,actionName:string,id='',kind='secondary',leadingIcon?:string,loading=false) =>
  '<button type="button" class="button '+kind+'" data-action="' + actionName + '" data-id="' + e(id) +
  '"' + (busy||loading ? ' disabled' : '') + (loading ? ' aria-busy="true"' : '') + '>' +
  (leadingIcon?icon(leadingIcon)+'<span>'+e(label)+'</span>':e(label)) + '</button>';
const date = (time:string) => new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(time));
const input = (name:string,placeholder:string,value='',max=400) =>
  '<input name="' + name + '" placeholder="' + e(placeholder) + '" maxlength="' + max + '" value="' + e(value) + '" autocomplete="off" required>';
const form = (name:string,inside:string,label:string) => '<form data-form="' + name + '" class="form">' + inside +
  '<button class="button primary"' + (busy ? ' disabled' : '') + '>' + e(label) + '</button></form>';
const structure = (title:string,inside:string,id='') => '<section class="group"'+(id?' id="'+e(id)+'"':'')+'><h2>' + e(title) + '</h2><div class="panel">' + inside + '</div></section>';
const empty = (text:string) => '<p class="empty">' + e(text) + '</p>';
const pageHeading = (title:string,description='',extra='') =>
  '<header class="page-heading"><span class="brand-mark" aria-hidden="true"></span><div>' +
  '<h1>' + e(title) + '</h1>' + (description ? '<p>' + e(description) + '</p>' : '') +
  extra + '</div></header>';
const row = (title:string,subtitle:string,kind:string,id:string) => '<button type="button" class="row" data-action="' + kind + '" data-id="' + e(id) +
  '"' + (busy ? ' disabled' : '') + '><span class="row-copy"><strong>' + e(title) + '</strong>' +
  (subtitle ? '<small>' + e(subtitle) + '</small>' : '') + '</span><span class="chevron" aria-hidden="true">›</span></button>';
const listEntry = (title:string,subtitle:string,kind:'home-event'|'history'|'card',id:string,accessory:string,menuActions:string) =>
  '<div class="list-entry"><button class="list-entry-main" type="button" data-action="'+kind+'" data-id="'+e(id)+'"'+(busy?' disabled':'')+'>'+
  '<span class="list-entry-copy"><strong>'+e(title)+'</strong><small>'+e(subtitle)+'</small></span>'+
  '<span class="list-entry-accessory">'+accessory+'</span></button>'+
  '<button class="list-entry-action" type="button" data-action="list-actions" aria-expanded="false" aria-controls="list-actions-menu"'+
  ' aria-label="'+e('More actions for '+title)+'"'+(busy?' disabled':'')+'>'+icon(moreIcon)+'</button>'+
  '<template>'+menuActions+'</template></div>';
const listEntries = (entries:string[]) => '<div class="list-entries">'+entries.join('')+'</div>';
const listSection = (title:string,entries:string[],emptyText='') =>
  '<section class="group"><h2>'+e(title)+'</h2>'+(entries.length?listEntries(entries):empty(emptyText))+'</section>';

function link(text:string,url:string) {
  const href=safeHref(url);
  return href ? '<a href="' + e(href) + '" target="_blank" rel="noopener noreferrer" class="link" data-external>' + e(text) + '<span aria-hidden="true"> ↗</span></a>' : '';
}

function currentConnection(provider:string) { return connections.find(connection=>connection.provider===provider); }
const profileSources={
  github:{label:'GitHub',icon:githubIcon,description:'Import your public projects',placeholder:'@your-name'},
  linkedin:{label:'LinkedIn',icon:linkedinIcon,description:'Add your professional profile',placeholder:'https://linkedin.com/in/your-name'},
  website:{label:'Website or portfolio',icon:websiteIcon,description:'Add a site or project page',placeholder:'your-project.com'},
};

function setupOption(label:string,description:string,name:string,iconSource:string,id='') {
  return '<button class="setup-option" type="button" data-action="'+name+'" data-id="'+e(id)+'"'+(busy?' disabled':'')+'>'+icon(iconSource)+
    '<span><strong>'+e(label)+'</strong><small>'+e(description)+'</small></span>'+icon(rightIcon)+'</button>';
}

function sourcesForProvider(provider:ProfileProvider) {
  return profileSetup?.sources.filter(source=>source.provider===provider||provider==='linkedin'&&source.provider==='linkedin_archive')??[];
}

function sourceHasDetails(source:ProfileSourceStatus) {
  return Boolean(source.last_success_at||source.summary||source.projects.length);
}

function profileOptions() {
  return (Object.keys(profileSources) as ProfileProvider[]).map(provider=>{
    const item=profileSources[provider];
    const sources=sourcesForProvider(provider);
    const count=sources.reduce((total,source)=>total+source.projects.length,0);
    const pending=provider==='github'&&providerReturn?.provider==='github';
    const privateLogin=provider==='github'&&profileSetup?.github_private_login;
    const status=sources.length?(count?count+' '+(count===1?'project':'projects')+' found':
      sources.some(source=>source.provider==='linkedin_archive')?'Archive imported':sources.some(sourceHasDetails)?'Profile added':
      'No details imported'):privateLogin?'@'+privateLogin:pending?'Waiting for GitHub':item.description;
    const label=sources.length||privateLogin?item.label+' added':provider==='github'&&profileSetup?.github_oauth?'Connect GitHub':
      provider==='website'?'Add website or portfolio':'Add '+item.label;
    return setupOption(label,status,'profile-source',item.icon,provider);
  }).join('');
}

const lumaDisclosure='Luma also requests permission to manage events. BeforeHi only uses the connection to read your events.';
function setupView() {
  if(setupStep==='calendar') {
    const luma=currentConnection('luma_account'),google=currentConnection('google_calendar');
    return '<section class="onboarding">'+pageHeading('Bring in your events','See your upcoming events and meetings in BeforeHi.')+
      '<div class="setup-options">'+
      (luma?'<div class="setup-option">'+icon(lumaLogo)+'<span><strong>Luma connected</strong><small>'+e(lumaAccountStatus(luma))+'</small></span></div>':
        setupOption('Connect Luma','Sync events you’re attending or hosting','luma-account',lumaLogo))+
      (google?'<div class="setup-option">'+icon(googleCalendarLogo)+'<span><strong>Google Calendar connected</strong></span></div>':
        setupOption('Connect Google Calendar','Read-only access to upcoming meetings','calendar',googleCalendarLogo))+'</div>'+
      (!luma?'<p class="muted">'+lumaDisclosure+'</p>':'')+
      action('Add event by link','setup-luma','','quiet wide')+
      action(luma||google?'Continue':'Skip for now','setup-next','',luma||google?'primary wide':'quiet wide')+'</section>';
  }
  const about=profileAbout();
  const goalOptions=[
    ['Find customers','I’m looking for customers',customerIcon],['Find partners','I’m looking for partners',partnerIcon],
    ['Meet investors','I’m looking for investors',investorIcon],['Meet collaborators','I’m looking for collaborators',eventIcon],
  ];
  const chosenGoal=suggestedGoal||preference?.goal||'';
  const customGoal=chosenGoal&&!goalOptions.some(([,value])=>value===chosenGoal)?chosenGoal:'';
  if(setupStep==='goal')return '<section class="onboarding goal-step">'+pageHeading('What are you looking for?',
    'Choose a goal to get more relevant people and event recommendations.')+
    '<div class="setup-goals" role="group" aria-label="Your goal">'+goalOptions.map(([label,value,glyph])=>{
      const selected=!profileNoteOpen&&chosenGoal===value;
      return '<button type="button" class="button goal-choice" data-action="setup-goal" data-id="'+e(value)+'" aria-pressed="'+selected+'"'+(busy?' disabled':'')+'>'+
        icon(glyph)+(selected?'<span class="goal-check">'+icon(boldCheckIcon)+'</span>':'')+'<span class="goal-label">'+e(label)+'</span></button>';
    }).join('')+
    (!profileNoteOpen?'<button type="button" class="button goal-choice goal-custom" data-action="setup-note"'+(customGoal?' aria-current="true"':'')+(busy?' disabled':'')+'>'+
      icon(pencilIcon)+'<span class="goal-label">Write my own goal</span>'+
      (customGoal?'<span class="goal-check">'+icon(boldCheckIcon)+'</span><span class="goal-preview">'+e(customGoal)+'</span>':'')+
      '</button>':'')+'</div>'+
    (profileNoteOpen?'<div class="setup-note">'+renderComposer('','Find beta testers',false,'profile-note')+'</div>':'')+
    '<div class="setup-footer">'+(chosenGoal||profileNoteOpen?action('Continue to chat','finish-setup','','primary wide'):'')+
    action('Skip for now','skip-setup-goal','','quiet wide')+'</div></section>';
  const goal=suggestedGoal||preference?.goal||'';
  const hasProfile=Boolean(about||goal);
  const canContinue=hasProfile||Boolean(profileSetup?.sources.length);
  const canDraft=Boolean(about||profileSetup?.sources.some(source=>source.last_success_at));
  const descriptionStatus=profileSetup?.description_status;
  const updating=busy===updatingProfileDescription||descriptionStatus==='pending';
  const statusNotice=descriptionStatus==='failed'?'<p class="setup-sync" role="status">Couldn’t update your profile description. Try Update again or edit it yourself.</p>':'';
  const summary=(hasProfile||descriptionStatus==='pending'||descriptionStatus==='failed')?'<div class="setup-summary"><div><strong>Your profile</strong>'+(about?'<p>'+e(about)+'</p>':'')+
    (goal?'<p>'+e(goal)+'</p>':'')+'</div><div class="setup-summary-actions">'+action('Edit','setup-note','','secondary',pencilIcon)+
    (canDraft||descriptionStatus==='pending'||descriptionStatus==='failed'?action(updating?'Updating…':'Update','profile-description-update','','secondary',refreshIcon,updating):'')+'</div></div>'+statusNotice:'';
  const addDescription=summary?'':setupOption('Tell us in your own words','Type or dictate a short description','setup-note',microphoneIcon);
  return '<section class="onboarding">'+pageHeading('Tell us about your work','This helps BeforeHi understand your questions and tailor people and event recommendations throughout the app.')+
    (currentConnection('google_calendar')?.coverage==='pending'?'<p class="setup-sync" role="status">Importing your calendar in the background…</p>':'')+
    '<div class="setup-options">'+profileOptions()+addDescription+'</div>'+
    summary+'<div class="setup-footer">'+(canContinue?action('Continue','finish-setup','','primary wide'):
      action('Skip for now','finish-setup','','quiet wide'))+'</div></section>';
}

function profileAbout() {
  return effectiveProfileAbout(preference,profileSetup);
}

const homeContext = () => chatHome(meetings,homeEvents,homeHistory);
const icon = (svg:string) => '<span class="inline-icon" aria-hidden="true">'+svg+'</span>';
const selectControl = (select:string) => '<span class="select-control">'+select+icon(caretDownIcon)+'</span>';
const contextIcons = {person:personIcon,event:eventIcon,meeting:prepIcon,question:chatIcon};

function homeDate(stamp:Date,options:Intl.DateTimeFormatOptions,timeZone?:string) {
  try {return stamp.toLocaleString('en',{...options,timeZone});}
  catch {return stamp.toLocaleString('en',options);}
}

function eventMeta(event:NonNullable<Brief['answer']['event']>) {
  const stamp=Date.parse(event.start);
  const when=Number.isFinite(stamp)?homeDate(new Date(stamp),{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'},event.timezone):'';
  const city=event.city&&event.venue?.toLowerCase().includes(event.city.toLowerCase())?'':event.city;
  return [when,event.venue,city,eventSourceLabel(event.source ?? eventSource(event.url))].filter(Boolean).join(' · ');
}

function eventTopicSummary(event:NonNullable<Brief['answer']['event']>):OpenTopic['topic'] {
  return {kind:'event',title:event.name,starts_at:event.start||undefined,city:event.city,
    source:eventSourceLabel(event.source ?? eventSource(event.url)),url:event.url,timezone:event.timezone};
}

function upcomingAction(item:BookmarkState,event?:Brief['answer']['event']) {
  if(!item.upcoming&&(!event||!(Date.parse(event.start)>=Date.now())))return '';
  return action(item.upcoming?'Remove from Upcoming':'Add to Upcoming','event-upcoming',item.id,'quiet');
}

function eventCard(event:NonNullable<Brief['answer']['event']>,briefId:string) {
  const item=eventBookmarks.get(event.id);
  const canAdd=Date.parse(event.start)>=Date.now();
  const disabled=busy?' disabled':'';
  const saved=item?'<span class="event-card-menu"><button type="button" class="button secondary" data-action="list-actions" '+
    'aria-expanded="false" aria-controls="list-actions-menu"'+disabled+'>'+icon(checkIcon)+'<span>Saved</span>'+icon(caretDownIcon)+
    '</button><template>'+action('Remove from Saved','remove-card',item.id,'quiet danger')+'</template></span>':
    action('Save','save',briefId,'secondary',savedIcon);
  const upcoming=item?.upcoming?'<span class="event-card-menu"><button type="button" class="button secondary" data-action="list-actions" '+
    'aria-expanded="false" aria-controls="list-actions-menu"'+disabled+'>'+icon(prepIcon)+'<span>In Upcoming</span>'+icon(caretDownIcon)+
    '</button><template>'+upcomingAction(item,event)+'</template></span>':item&&canAdd?
    action('Add to Upcoming','event-upcoming',item.id,'primary',calendarIcon):'';
  return '<section class="bubble-assistant event-card" aria-label="'+e(event.name)+'"><button type="button" class="inline-card" data-action="chat-card" data-id="'+e(briefId)+
    '"'+disabled+'><span><strong>'+e(event.name)+'</strong><small>'+e(eventMeta(event))+'</small></span><span aria-hidden="true">›</span></button>'+
    (event.why?'<p class="event-card-why"><strong>Why this event</strong> '+e(event.why)+'</p>':'')+
    '<div class="event-card-actions'+(upcoming?' split':'')+'">'+saved+upcoming+'</div></section>';
}

function eventChoices(turn:ChatTurn) {
  return '<div class="chat-options">'+(turn.brief?.answer.event_choices ?? []).map((event,index)=>
    '<button type="button" class="inline-card" data-action="chat-event-choice" data-id="'+e(turn.id+'|'+index)+
    '"'+(busy||sending?' disabled':'')+'><span><strong>'+e(event.name)+'</strong><small>'+
    e([eventMeta(event),event.organizer || event.url.split('/').at(-1)].filter(Boolean).join(' · '))+
    '</small></span><span aria-hidden="true">›</span></button>').join('')+'</div>';
}

function updateScrollFade(area:HTMLElement) {
  const remaining=Math.max(0,area.scrollHeight-area.clientHeight-area.scrollTop);
  area.classList.toggle('has-more',remaining>1);
  area.style.setProperty('--scroll-remaining',`${remaining}px`);
}

function trackScrollFade(area:HTMLElement,onScroll?:()=>void) {
  updateScrollFade(area);
  area.addEventListener('scroll',()=>{
    updateScrollFade(area);
    onScroll?.();
  },{passive:true});
  scrollFadeSize?.observe(area);
  if(area.firstElementChild)scrollFadeSize?.observe(area.firstElementChild);
}

function eventRow(card:HomeCard) {
  const stamp=new Date(card.startsAt);
  const details=[card.source,card.detail,homeDate(stamp,{hour:'numeric',minute:'2-digit'},card.timeZone)].filter(Boolean).join(' · ');
  const badge='<span class="home-date"><b>'+e(homeDate(stamp,{day:'numeric'},card.timeZone))+'</b>'+
    e(homeDate(stamp,{month:'short'},card.timeZone))+'</span>';
  const bookmark=card.draft.context?.event_id&&eventBookmarks.get(card.draft.context.event_id);
  const menu=action('Use in chat','home-event',card.id,'quiet')+
    (card.eventUrl?link('Open event page',card.eventUrl):'')+
    (bookmark&&bookmark.upcoming?upcomingAction(bookmark):'')+
    action('Copy event name','copy-event-name',card.id,'quiet');
  return listEntry(card.title,details,'home-event',card.id,badge,menu);
}

function homeSourceHint(hasUpcoming:boolean) {
  if(!tabLoadedAt.settings)return '';
  const hasCalendar=Boolean(currentConnection('google_calendar'));
  const luma=currentConnection('luma_account');
  if(hasUpcoming&&(hasCalendar||luma))return '';
  const title=hasUpcoming?'Sync your upcoming events':luma?.sync_status==='syncing'||luma?.coverage==='pending'?'Checking upcoming events':'No upcoming events';
  const description=luma?lumaAccountStatus(luma):'Connect Luma to sync events you’re attending or hosting.';
  const actions=(!hasCalendar?action('Connect calendar','calendar','','secondary',googleCalendarLogo):'')+
    (luma?action('Add Luma event','source-add','','secondary',lumaLogo):
      action('Connect Luma','luma-account','','secondary',lumaLogo));
  return '<div class="home-source-slot"><div><section class="home-source-hint" aria-labelledby="home-source-title"><div class="home-source-copy">'+
    icon(calendarIcon)+'<div><h2 id="home-source-title">'+title+'</h2><p>'+description+'</p></div></div>'+
    '<div class="home-source-actions">'+actions+'</div>'+
    (!luma?'<p class="muted">'+lumaDisclosure+'</p>':'')+'</section></div></div>';
}

function renderFollowups(fallback:Followup[]=[],brief?:Brief) {
  const last=turns.at(-1);
  if(last&&last.brief?.answer.outcome!=='supported')return '';
  const covered=turns.flatMap(turn=>turn.brief?.answer.covered ?? (turn.brief?.answer.conversation?['conversation' as const]:[]));
  if(brief?.answer.conversation)covered.push('conversation');
  const suggestions=last?.brief?.answer.followups ?? brief?.answer.followups ?? fallback;
  const [firstPrompt,...extraPrompts]=selectFollowups(suggestions,turns.map(turn=>turn.question),covered).map(({text})=>
    '<button type="button" data-action="topic-suggestion" data-id="'+e(text)+'">'+icon(chatIcon)+'<span>'+e(text)+'</span></button>');
  return firstPrompt?'<div class="chat-suggestions" aria-label="Suggested questions">'+firstPrompt+
    (extraPrompts.length?'<div class="chat-suggestions-extra"><div>'+extraPrompts.join('')+'</div></div>':'')+'</div>':'';
}

function home() {
  const emptyChat=turns.length===0;
  const {cards,suggestions}=homeContext();
  const welcome=homeSourceHint(cards.length>0)+(cards.length?'<section class="home-context" aria-label="Upcoming events" tabindex="0">'+
    listEntries(cards.map(eventRow))+'</section>':'')+
    '<div class="chat-welcome">'+pageHeading('Who are you meeting?','Ask about a person, an upcoming meeting, or a public event.')+'</div>';
  const first=emptyChat&&firstWelcome&&profileStarter();
  const prompts=emptyChat?'<div class="chat-suggestions" aria-label="Suggested questions">'+(first?
    '<button type="button" data-action="profile-starter"'+(busy?' disabled':'')+'>'+icon(chatIcon)+'<span>'+e(first.text)+'</span></button>':
    suggestions.map(item=>'<button type="button" data-action="home-suggestion" data-id="'+item.id+'"'+(busy?' disabled':'')+'>'+
      icon(contextIcons[item.id])+'<span>'+e(item.label)+'</span></button>').join(''))+'</div>':renderFollowups();
  return (emptyChat?'':'<div class="chat-head">'+pageHeading(chatTitle||'Chat')+action('New chat','new-chat','','quiet')+'</div>')+
    (emptyChat?'<div class="chat-start">'+welcome+'</div>':'<div class="chat-feed">'+
      (chatCursor?action('Earlier messages','earlier-chat','','quiet'):'')+turns.map(turn=>renderChatTurn(turn,{eventCard,eventChoices})).join('')+'</div>')+
    renderComposer(prompts,'Ask BeforeHi');
}

function profileStarter() {
  const event=homeContext().cards[0];
  const profile={about:profileAbout(),goal:preference?.goal ?? '',source_about:profileSetup?.draft_about ?? preference?.source_about};
  const starter=firstProfileQuestion(profile,event,navigator.language);
  return starter&&{...starter,eventTitle:event?.title};
}

function renderComposer(prompts:string,placeholder:string,waiting=false,formMode:'chat'|'profile-note'='chat',aboutOnly=false) {
  const isNote=formMode==='profile-note';
  const workDescription=isNote&&setupStep==='profile';
  const fieldId=isNote?(setupStep==='goal'?'setup-goal-message':'setup-work-message'):'chat-message';
  const chips=formMode==='chat'&&chatAttachments.length?'<div class="composer-attachments" aria-label="Attachments">'+
    chatAttachments.map((item,index)=>'<span class="composer-chip"><button type="button" data-action="attachment-open" data-id="'+index+
      '" title="'+e(item.text)+'">'+e(attachmentLabel(item.kind))+'</button><button type="button" data-action="attachment-remove" data-id="'+index+
      '" aria-label="Remove '+e(attachmentLabel(item.kind).toLowerCase())+'">×</button></span>').join('')+'</div>':'';
  return '<div class="chat-controls">'+chips+(prompts?'<div class="chat-prompt-list">'+prompts+'</div>':'')+
    '<div class="voice-notice" role="status" hidden></div>'+
    '<form class="composer" data-form="'+formMode+'" data-waiting="'+waiting+'"'+(aboutOnly?' data-about-only':'')+
    (workDescription?' data-work-description':'')+'><label class="sr-only" for="'+fieldId+'">'+
      (isNote?(setupStep==='goal'?'Your goal':'Describe your work'):'Message BeforeHi')+'</label>'+
    '<textarea id="'+fieldId+'" name="message" rows="1" maxlength="'+(isNote?(aboutOnly||setupStep==='goal'?320:640):800)+'" placeholder="'+e(placeholder)+'" required>'+
      e(isNote?profileNote:chatDraft)+'</textarea>'+
    '<div class="voice-feedback" inert><span class="voice-dot" aria-hidden="true"></span>'+
    '<span class="voice-timer" aria-hidden="true"></span><span class="voice-status" role="status"></span>'+
    '<button class="button quiet voice-cancel" type="button" data-action="voice-cancel" aria-label="Cancel dictation">Cancel</button></div>'+
    '<div class="voice-lock-guide" aria-hidden="true">'+icon(lockIcon)+icon(caretUpIcon)+'</div>'+
    '<button class="button primary composer-action" type="button">'+
    '<span class="composer-icon" data-icon="microphone" aria-hidden="true">'+icon(microphoneIcon)+'</span>'+
    '<span class="composer-icon" data-icon="stop" aria-hidden="true">'+icon(stopIcon)+'</span>'+
    '<span class="composer-icon" data-icon="send" aria-hidden="true">'+
    (workDescription?icon(boldCheckIcon)+'<span>Save description</span>':icon(sendIcon))+'</span>'+
    '<span class="composer-icon" data-icon="busy" aria-hidden="true"><span class="voice-spinner"></span></span></button></form></div>';
}

function fitWorkDescription(field:HTMLTextAreaElement) {
  if(!field.form?.hasAttribute('data-work-description')||CSS.supports('field-sizing','content'))return;
  field.style.height='auto';
  field.style.height=(field.scrollHeight+field.offsetHeight-field.clientHeight)+'px';
}

function activeComposer() {
  return (bottomSheet.open ? bottomSheet.querySelector<HTMLElement>('.chat-controls') : null) ??
    screen.querySelector<HTMLElement>('.chat-controls');
}

function syncComposer() {
  const controls=activeComposer();
  if(!controls)return;
  const form=controls.querySelector<HTMLFormElement>('.composer')!;
  const field=form.querySelector<HTMLTextAreaElement>('textarea')!;
  const button=form.querySelector<HTMLButtonElement>('.composer-action')!;
  const feedback=controls.querySelector<HTMLElement>('.voice-feedback')!;
  const status=controls.querySelector<HTMLElement>('.voice-status')!;
  const timer=controls.querySelector<HTMLElement>('.voice-timer')!;
  const cancel=controls.querySelector<HTMLButtonElement>('.voice-cancel')!;
  const prompts=controls.querySelector<HTMLElement>('.chat-prompt-list');
  const suggestions=prompts?.querySelector<HTMLElement>('.chat-suggestions');
  const notice=controls.querySelector<HTMLElement>('.voice-notice')!;
  const {phase,seconds,error:voiceError}=phoneVoice.state();
  const active=phase!=='idle';
  const isNote=form.dataset.form==='profile-note';
  const hasDraft=Boolean(field.value.trim());
  const mode=phase==='recording'?(voiceLocked?'locked':'holding'):active?phase:hasDraft?'send':'microphone';
  const buttonLabels={send:isNote?'Save description':'Send',microphone:'Hold to dictate',opening:'Opening microphone…',
    holding:'Recording',locked:'Stop recording',transcribing:'Transcribing…'};
  const cancelZone=heldDictation?.zone==='cancel';
  if(button.dataset.mode!==mode) {
    button.dataset.mode=mode;
    button.setAttribute('aria-label',buttonLabels[mode]);
    button.title=buttonLabels[mode];
    button.type=mode==='send'?'submit':'button';
    if(mode==='microphone'||mode==='locked')button.dataset.action=mode==='microphone'?'voice-start':'voice-stop';
    else delete button.dataset.action;
  }
  button.disabled=form.dataset.waiting==='true'||mode==='transcribing'||
    (isNote?Boolean(busy):sending||mode==='send'&&turns.some(pendingTurn));
  field.inert=active;
  field.readOnly=active||isNote&&Boolean(busy);
  fitWorkDescription(field);
  if(prompts)prompts.inert=field.value.length>0;
  controls.toggleAttribute('data-voice-prompts-expanded',active&&voicePromptsExpanded);
  if(suggestions)suggestions.inert=active;
  feedback.inert=!active;
  feedback.style.setProperty('--voice-cancel-progress',String(heldDictation?.cancelProgress??0));
  form.toggleAttribute('data-voice-discard',cancelZone);
  form.toggleAttribute('data-voice-pressed',!!heldDictation&&!active);
  form.toggleAttribute('data-voice-guide',!!heldDictation&&active);
  if(active) {
    feedback.dataset.phase=phase;
    const text=cancelZone?'Release to cancel':mode==='holding'?'Swipe up to lock · Left to cancel':
      mode==='locked'?'Recording locked':buttonLabels[mode];
    if(status.textContent!==text) {
      const label=document.createElement('span');
      label.textContent=text;
      status.replaceChildren(label);
    }
    const time=phase==='recording'?'0:'+String(seconds).padStart(2,'0'):'';
    if(timer.textContent!==time)timer.textContent=time;
    cancel.hidden=!voiceLocked&&phase!=='transcribing';
  }
  notice.hidden=!voiceError&&!voiceHint;
  notice.toggleAttribute('data-error',!!voiceError);
  const message=voiceError||voiceHint;
  if(notice.textContent!==message)notice.textContent=message;
}

function sourceMenu(title:string,actions:string) {
  return '<button class="list-entry-action" type="button" data-action="list-actions" aria-expanded="false" aria-controls="list-actions-menu"'+
    ' aria-label="'+e('More actions for '+title)+'"'+(busy?' disabled':'')+'>'+icon(moreIcon)+'</button><template>'+actions+'</template>';
}

function sourceLabel(title:string,subtitle:string,svg:string) {
  return icon(svg)+'<span class="row-copy"><strong>'+e(title)+'</strong><small>'+e(subtitle)+'</small></span>';
}

function lumaAccountStatus(connection:Connection) {
  if (connection.sync_status==='syncing'||connection.coverage==='pending') return 'Syncing upcoming events…';
  if (connection.sync_status==='error'||connection.coverage==='partial') return 'Couldn’t sync with Luma. Try refreshing.';
  const count=connection.upcoming_count??0;
  return count ? count+' upcoming event'+(count===1?'':'s') : 'New registrations will appear in Upcoming';
}

function sourcesSettings() {
  const lumaAccount=currentConnection('luma_account');
  const google=currentConnection('google_calendar');
  const calendar=sourceLabel('Google Calendar',google?'Connected · Read-only':'Read-only',calendarIcon);
  const googleActions=google?sourceMenu('Google Calendar',action('Reconnect','calendar','','quiet')+
    action('Disconnect','disconnect',google.id,'quiet danger')):action('Connect','calendar','','quiet');
  const files=connections.filter(item=>item.provider!=='google_calendar'&&item.provider!=='luma'&&item.provider!=='luma_account').map(item=>{
    const name=({ics:'Calendar file',program:'Imported programme',organizer_csv:'Organizer roster'} as Record<string,string>)[item.provider]
      ?? 'Connected source';
    return '<div class="source-row">'+sourceLabel(name,item.coverage.replaceAll('_',' '),fileIcon)+
      sourceMenu(name,action('Remove','disconnect',item.id,'quiet danger'))+'</div>';
  }).join('');
  const lumaStatus=lumaAccount ? [lumaAccountStatus(lumaAccount),lumaAccount.synced_at?'Last synced '+date(lumaAccount.synced_at):''].filter(Boolean).join(' · ') : 'Sync events you’re attending or hosting';
  const lumaActions=lumaAccount ? action('Refresh','luma-sync',lumaAccount.id,'quiet',refreshIcon,lumaAccount.sync_status==='syncing')+action('Disconnect','disconnect',lumaAccount.id,'quiet danger') : action('Connect','luma-account','','quiet');
  return '<section id="settings_sources" class="group sources-group" aria-labelledby="sources-heading"><h2 id="sources-heading">Sources</h2>'+
    '<div class="panel sources-list"><div class="source-row">'+calendar+googleActions+'</div>'+
    '<div class="source-row">'+sourceLabel('Luma account',lumaStatus,lumaIcon)+'<span class="source-actions">'+lumaActions+'</span></div>'+
    '<button type="button" class="source-row source-select" data-action="source-events" aria-haspopup="dialog"'+(busy?' disabled':'')+'>'+
    sourceLabel('Luma events','Manual public links',lumaIcon)+icon(rightIcon)+'</button>'+files+'</div>'+
    (lumaAccount?'':'<p class="muted">'+lumaDisclosure+'</p>')+
    '<button type="button" class="button source-add" data-action="source-add" aria-haspopup="dialog"'+(busy?' disabled':'')+'>+ Add source</button></section>';
}

function sourceEvents() {
  const events=new Map(homeEvents.filter(event=>eventSource(event.url)==='luma').map(event=>[event.url,event]));
  const imports=new Map<string,Connection>();
  for(const connection of connections) {
    const url=connection.provider==='luma'&&connection.luma_url&&safeHref(connection.luma_url);
    if(!url)continue;
    imports.set(url,connection);
    if(!events.has(url))events.set(url,{title:url.replace(/^https:\/\//,''),url,seen_at:''});
  }
  if(!events.size)return empty('Luma events you import or add to Upcoming will appear here.')+
    action('Add Luma event','source-add','','secondary wide');
  return [...events.values()].map(event=>{
    const when=event.starts_at?homeDate(new Date(event.starts_at),{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'},event.timezone):'';
    const info=[event.city,when].filter(Boolean).join(' · ');
    const imported=imports.get(event.url);
    return '<div class="source-event-row">'+row(event.title,info,'source-event',event.url)+
      (imported?'<button class="button quiet danger" type="button" data-action="disconnect" data-id="'+e(imported.id)+
        '" aria-label="'+e('Remove import for '+event.title)+'">Remove import</button>':'')+'</div>';
  }).join('');
}

function setSourceMode(mode:'luma'|'file') {
  error='';
  for(const form of bottomSheet.querySelectorAll<HTMLFormElement>('.form'))form.hidden=form.dataset.form!==mode;
  for(const button of bottomSheet.querySelectorAll<HTMLButtonElement>('[data-action="source-mode"]'))
    button.setAttribute('aria-pressed',String(button.dataset.id===mode));
}

function syncBottomSheet() {
  if(!bottomSheet.open)return;
  if(bottomSheet.dataset.topic) {
    if(!signed||bottomSheet.dataset.topic!==JSON.stringify(topicRef))bottomSheet.close();
    return;
  }
  if(!ready||!signed||(setup?setupStep:'')!==bottomSheet.dataset.setup||tab!==bottomSheet.dataset.tab||topic) {bottomSheet.close();return;}
  const events=bottomSheet.querySelector<HTMLElement>('.source-events');
  if(events)events.innerHTML=sourceEvents();
  for(const control of bottomSheet.querySelectorAll<HTMLButtonElement|HTMLInputElement>('button,input'))control.disabled=Boolean(busy);
  const adding=busy===addingProfileSource;
  const addButton=bottomSheet.querySelector<HTMLButtonElement>('.source-add');
  if(addButton)addButton.setAttribute('aria-busy',String(adding));
  const status=bottomSheet.querySelector<HTMLElement>('.bottom-sheet-status');
  if(status) {
    status.textContent=error||(adding?'':busy);
    status.classList.toggle('bottom-sheet-error',Boolean(error));
  }
}

function showBottomSheet(title:string,content:string,topicKey='',closeLabel='Close') {
  bottomSheet.dataset.topic=topicKey;
  bottomSheet.dataset.tab=tab;
  bottomSheet.dataset.setup=setup?setupStep:'';
  bottomSheet.innerHTML='<div class="bottom-sheet-content"><div class="bottom-sheet-handle" aria-hidden="true"></div>'+
    '<div class="bottom-sheet-header"><h2 id="bottom-sheet-title">'+e(title)+'</h2>'+
    '<button type="button" class="list-entry-action" data-action="sheet-close" aria-label="'+e(closeLabel)+'" autofocus>'+
    icon(closeIcon)+'</button></div>'+
    content+'</div><p class="bottom-sheet-toast" role="status"></p>';
  if(!bottomSheet.open)bottomSheet.showModal();
  else bottomSheet.querySelector<HTMLElement>('[autofocus]')?.focus({preventScroll:true});
}

function openWorkDescription(draft?:string) {
  error='';notice='';cancelDictation();
  const generated=draft!==undefined;
  profileNoteBase=generated?preference?.about??'':
    [profileAbout(),preference?.goal].filter(Boolean).join('. ');
  profileNote=draft??profileNoteBase;
  showBottomSheet(generated?'Review profile description':'Tell us in your own words','<div class="setup-note"><p>'+
    (generated?'Review and edit the AI draft before saving.':'What are you working on?')+'</p>'+
    renderComposer('','I’m building …',false,'profile-note',generated)+'</div><p class="bottom-sheet-status" role="status"></p>'+
    '<dialog id="work-discard" class="bottom-sheet" aria-labelledby="work-discard-title" aria-describedby="work-discard-description">'+
    '<div class="bottom-sheet-content"><div class="bottom-sheet-handle" aria-hidden="true"></div>'+
    '<div class="bottom-sheet-header"><h2 id="work-discard-title">Discard changes?</h2></div>'+
    '<p id="work-discard-description">Your edits to this description will be lost.</p>'+
    '<div class="work-discard-actions">'+
    '<button class="button quiet" type="button" data-action="work-keep-editing" autofocus>Keep editing</button>'+
    action('Discard changes','work-discard','','quiet danger')+'</div></div></dialog>','','Cancel');
  syncBottomSheet();
  syncComposer();
  renderFeedback();
}

function requestSheetClose() {
  if(busy)return;
  const confirmation=bottomSheet.querySelector<HTMLDialogElement>('#work-discard');
  if(confirmation&&profileNote.trim()!==profileNoteBase.trim()) {
    if(!confirmation.open) {
      cancelDictation();
      confirmation.showModal();
    }
    return;
  }
  bottomSheet.close();
}

function openSourceSheet(view:'add'|'events') {
  error='';notice='';renderFeedback();
  const adding=view==='add';
  showBottomSheet(adding?'Add source':'Luma events',(adding?'<div class="topic-switcher" role="group" aria-label="Source type">'+
      '<button type="button" data-action="source-mode" data-id="luma" aria-controls="source-luma-form">Luma link</button>'+
      '<button type="button" data-action="source-mode" data-id="file" aria-controls="source-file-form">Import file</button></div>'+
      '<div id="source-luma-form">'+form('luma','<label for="source-url">Public event link</label>'+
        '<input id="source-url" name="url" type="url" autocomplete="off" spellcheck="false" placeholder="https://luma.com/…" maxlength="400" required>',
        'Add event')+'</div><div id="source-file-form">'+form('file','<label for="source-file">Calendar or programme file</label>'+
        '<input id="source-file" name="file" type="file" accept=".ics,.csv" required><small>.ics or .csv · Up to 1 MB</small>'+
        '<label class="check"><input name="confirmed" type="checkbox" required> I can use this file in my personal workspace</label>',
        'Import file')+'</div>':'<div class="source-events"></div>')+
    '<p class="bottom-sheet-status" role="status"></p>');
  if(adding)setSourceMode('luma');
  syncBottomSheet();
}

function profileLinkForm(provider:ProfileProvider) {
  const github = provider === 'github';
  const label = github ? 'GitHub username or profile link' : provider === 'website' ? 'Website address' : 'Public link';
  const inputType = provider === 'linkedin' ? 'url' : 'text';
  const inputMode = github ? 'text' : 'url';
  const autocomplete = github ? 'off' : 'url';
  const disabled = busy ? ' disabled' : '';
  return '<form data-form="profile-source" class="form"><input type="hidden" name="provider" value="'+provider+'">'+
    '<label for="profile-source-url">'+label+'</label><div class="source-paste"><div class="source-paste-field">'+
    '<input id="profile-source-url" name="url" type="'+inputType+'" inputmode="'+inputMode+'" autocomplete="'+autocomplete+
    '" autocapitalize="none" spellcheck="false" maxlength="500" aria-describedby="profile-source-error" placeholder="'+
    e(profileSources[provider].placeholder)+'" required'+disabled+'>'+
    '<button type="button" class="button quiet source-paste-button" data-action="profile-paste" aria-label="Paste" title="Paste"'+
    disabled+'>'+icon(clipboardIcon)+'</button></div>'+
    '<button type="submit" class="button primary source-add"'+disabled+'><span>Add</span></button></div>'+
    sourceInlineError('','profile-source-error')+'</form>';
}

function sourceInlineError(message='',id='') {
  return '<p class="source-inline-error" role="alert"'+(id?' id="'+id+'"':'')+'>'+e(message)+'</p>';
}

function setSourceError(container:Element|null,message:string) {
  const alert=container?.querySelector('.source-inline-error');
  if(!alert?.isConnected)return false;
  alert.textContent=message;
  container?.querySelector('input[aria-describedby]')?.setAttribute('aria-invalid',String(Boolean(message)));
  return true;
}

function sourceRefreshError(source:ProfileSourceStatus) {
  return sourceHasDetails(source)?'Couldn’t refresh this source. Using previously imported details.':
    'Couldn’t import details from this source.';
}

function profileSourceHeader(label:string,url:string,details:string,source?:ProfileSourceStatus,removeLabel='Remove source') {
  const name=link(label,url)||'<span class="profile-source-name">'+e(label)+'</span>';
  const disabled=busy?' disabled':'';
  const refresh=source&&source.provider!=='linkedin_archive'?
    '<button type="button" class="button quiet profile-source-refresh" data-action="source-refresh" data-id="'+e(source.id)+
    '" aria-label="'+e('Refresh '+label)+'" title="Refresh source"'+disabled+'>'+icon(refreshIcon)+'</button>':'';
  const actions=source?'<div class="profile-source-actions">'+refresh+
    '<button type="button" class="button quiet danger" data-action="profile-remove" data-id="'+e(source.id)+
    '" aria-label="'+e(removeLabel)+'" title="'+e(removeLabel)+'"'+disabled+'>'+icon(trashIcon)+'</button></div>':'';
  const status=source?sourceInlineError(source.refresh_status==='error'?sourceRefreshError(source):''):'';
  return '<div class="profile-source-header"><div><strong>'+name+'</strong>'+
    (details?'<small>'+e(details)+'</small>':'')+status+'</div>'+actions+'</div>';
}

function openGithubSheet() {
  const sources=profileSetup?.sources.filter(source=>source.provider==='github')??[];
  const privateLogin=profileSetup?.github_private_login;
  const hasPrivate=Boolean(profileSetup?.github_private);
  const manage=(login:string)=>action('Manage private repositories','github-private',login,'secondary github-button',githubIcon);
  const accountHeader=(login:string,details:string,source?:ProfileSourceStatus)=>
    profileSourceHeader('@'+login,'https://github.com/'+encodeURIComponent(login),details,source,'Remove GitHub profile @'+login);
  const rows=sources.map(source=>{
    const login=new URL(source.url).pathname.slice(1).replace(/\/$/,'');
    const count=source.projects.length;
    const repos=count===1?'1 public repo':count+' public repos';
    const details=sourceHasDetails(source)?[repos,source.last_success_at?profileUpdateLabel(source.last_success_at):''].filter(Boolean).join(' · '):
      source.refresh_status==='error'?'':'No details imported';
    const canManage=hasPrivate&&(!privateLogin||privateLogin.toLowerCase()===login.toLowerCase());
    return '<section class="profile-source-entry">'+accountHeader(login,details,source)+
      profileProjectList(source,source.url)+(canManage?manage(login):'')+'</section>';
  });
  if(hasPrivate&&privateLogin&&!sources.some(source=>source.url.toLowerCase()==='https://github.com/'+privateLogin.toLowerCase())) {
    rows.push('<section class="profile-source-entry">'+accountHeader(privateLogin,'Private repository access')+manage(privateLogin)+'</section>');
  }
  const oauth=profileSetup?.github_oauth?action('Connect with GitHub','profile-github','','primary github-button',githubIcon):'';
  const manual=profileLinkForm('github');
  const add=(oauth?oauth+'<details class="github-alternative"><summary>Enter manually</summary>'+manual+'</details>':manual);
  const connected=sources.some(source=>source.github_authorized_at);
  showBottomSheet('GitHub','<div class="github-source">'+rows.join('')+(connected?
    '<details class="github-alternative"><summary>Add another profile</summary><div class="github-add">'+add+'</div></details>':
    (!rows.length?'<p class="source-paste-hint">Import your public projects to personalize recommendations.</p>':'')+add)+
    '</div><p class="bottom-sheet-status" role="status"></p>');
  syncBottomSheet();
}

function profileProjectList(source:ProfileSourceStatus,hideExternalUrl?:string) {
  const count=source.projects.length;
  if(!count)return '';
  const sameUrl=(href:string)=>{
    if(!hideExternalUrl)return false;
    try {
      const project=new URL(href),profile=new URL(hideExternalUrl);
      return project.origin===profile.origin&&project.pathname.replace(/\/$/,'')===profile.pathname.replace(/\/$/,'')&&
        project.search===profile.search&&project.hash===profile.hash;
    } catch { return false; }
  };
  return '<details class="github-alternative" data-project-list="'+e(source.id)+'"><summary>'+count+(count===1?' imported project':' imported projects')+
    '</summary><ul class="website-projects" role="list">'+source.projects.map(project=>{
      const href=safeHref(project.url);
      const title=e(project.name);
      const description=project.description?'<details name="website-projects-'+e(source.id)+'"><summary class="website-project-title">'+title+
        '</summary><p class="website-project-description">'+e(project.description)+'</p></details>':
        '<span class="website-project-title">'+title+'</span>';
      const open=href&&!sameUrl(href)?'<a class="website-project-open" href="'+e(href)+'" target="_blank" rel="noopener noreferrer" data-external'+
        ' aria-label="'+e('Open '+project.name)+'" title="'+e('Open '+project.name)+'">'+icon(arrowUpRightIcon)+'</a>':'';
      const remove='<button type="button" class="button quiet danger website-project-remove" data-action="project-remove" data-id="'+e(source.id)+
        '" data-project-name="'+e(project.name)+'" data-project-url="'+e(project.url??'')+'" aria-label="'+e('Exclude '+project.name+' from recommendations')+'" title="Exclude from recommendations"'+(busy?' disabled':'')+'>'+icon(trashIcon)+'</button>';
      return '<li class="website-project">'+description+'<div class="website-project-actions">'+open+remove+'</div></li>';
    }).join('')+'</ul></details>';
}

function openWebsiteSheet() {
  const sources=sourcesForProvider('website');
  const rows=sources.map(source=>{
    const site=new URL(source.url);
    const address=site.hostname+site.pathname.replace(/\/$/,'');
    const details=source.last_success_at?profileUpdateLabel(source.last_success_at):
      sourceHasDetails(source)?'Site details imported':source.refresh_status==='error'?'':'No details imported';
    const summary=source.summary.replace(source.label+' — ','');
    const projectList=profileProjectList(source);
    return '<section class="profile-source-entry">'+profileSourceHeader(address,source.url,details,source,'Remove website '+address)+
      (summary&&summary!==source.label?'<p class="source-paste-hint">'+e(summary)+'</p>':'')+projectList+'</section>';
  }).join('');
  const form=profileLinkForm('website');
  showBottomSheet('Website or portfolio','<div class="profile-source-list">'+rows+
    (sources.some(source=>!source.summary&&!source.projects.length)?action('Add a description','website-description','','secondary',pencilIcon):'')+
    (sources.length?'<details class="github-alternative"><summary>Add another website</summary>'+form+'</details>':
      '<p class="source-paste-hint">Import details about your work and projects from a public site.</p>'+form)+
    '</div><p class="bottom-sheet-status" role="status"></p>');
  syncBottomSheet();
}

function openProfileSourceSheet(provider:ProfileProvider) {
  if(provider==='github') {openGithubSheet();return;}
  if(provider==='website') {openWebsiteSheet();return;}
  const item=profileSources[provider];
  const sources=sourcesForProvider(provider);
  const saved=sources.map(source=>{
    const archive=source.provider==='linkedin_archive';
    const details=source.cached?'Cached public profile':source.last_success_at?profileUpdateLabel(source.last_success_at):
      !archive&&!sourceHasDetails(source)&&source.refresh_status!=='error'?'No details imported':'';
    return '<section class="profile-source-entry">'+
      profileSourceHeader(source.label,source.url,details,source,'Remove '+(archive?'LinkedIn archive':'LinkedIn profile '+source.label))+
      profileProjectList(source,source.url)+
      '</section>';
  }).join('');
  const external='<a class="button secondary" href="https://www.linkedin.com/in/me/" data-external target="_blank" rel="noopener noreferrer">Open LinkedIn</a>';
  const guidance='Open your profile in LinkedIn, copy the public profile link and paste it here.';
  showBottomSheet(item.label,'<div class="profile-source-list">'+saved+external+'<p class="source-paste-hint">'+e(guidance)+'</p>'+profileLinkForm(provider)+
    '<details class="github-alternative"><summary>Import LinkedIn archive</summary><div class="linkedin-archive-content">'+
    '<p class="source-paste-hint">Import professional details from your LinkedIn export. Upload a newer export to update them.</p>'+
    form('linkedin-archive','<label for="linkedin-archive-file">Archive file</label><input id="linkedin-archive-file" name="file" type="file" accept=".zip" required aria-describedby="linkedin-archive-error"><small>ZIP only · Up to 20 MB</small>'+
      sourceInlineError('','linkedin-archive-error'),'Upload archive')+
    '</div></details></div><p class="bottom-sheet-status" role="status"></p>');
  syncBottomSheet();
}

function redrawProfileSourceSheet(provider:ProfileProvider) {
  const previous=bottomSheet.querySelector<HTMLInputElement>('#profile-source-url');
  const expanded=previous&&!previous.closest('details:not([open])');
  const focused=previous===document.activeElement;
  openProfileSourceSheet(provider);
  if(!previous?.value)return;
  const field=bottomSheet.querySelector<HTMLInputElement>('#profile-source-url');
  if(!field)return;
  field.value=previous.value;
  if(expanded) {
    for(const section of bottomSheet.querySelectorAll('details')) {
      if(section.contains(field))section.open=true;
    }
  }
  if(focused) {
    field.focus({preventScroll:true});
    if(previous.selectionStart!==null)field.setSelectionRange(previous.selectionStart,previous.selectionEnd,previous.selectionDirection??undefined);
  }
}

async function openPrivateRepos(login:string) {
  const content=bottomSheet.firstElementChild;
  const repos=await request<GithubPrivateRepos>('/profile/github-private/repos');
  if(!bottomSheet.open||bottomSheet.firstElementChild!==content)return;
  if(repos.login&&repos.login.toLowerCase()!==login.toLowerCase()) {
    await refresh();
    if(bottomSheet.open&&bottomSheet.firstElementChild===content)redrawProfileSourceSheet('github');
    return;
  }
  showPrivateRepos(login,repos);
}

function showPrivateRepos(login:string,repos:GithubPrivateRepos) {
  githubPrivate=repos;
  const handle='@'+e(repos.login||login);
  const sheet=bottomSheet.querySelector<HTMLElement>('[data-private-login]');
  const edited=new Map<number,boolean>();
  if(repos.connected&&sheet&&sheet.dataset.privateLogin?.toLowerCase()===(repos.login||login).toLowerCase()){
    for(const field of sheet.querySelectorAll<HTMLInputElement>('[data-private-repo]')){
      if(field.checked!==field.defaultChecked)edited.set(Number(field.dataset.privateRepo),field.checked);
    }
  }
  let body:string;
  if(!repos.connected){
    body='<p>Authorize '+handle+' to choose which private repositories BeforeHi can use.</p>'+
      action('Authorize on GitHub','github-private-connect',login,'primary github-button',githubIcon);
  } else {
    const choices=repos.repositories.map(repo=>{
      const status=repo.refresh_status==='error'?'Last update failed':repo.last_success_at?'Updated '+date(repo.last_success_at):repo.source_id?'Pending':'';
      return '<label class="github-repo"><input type="checkbox" data-private-repo="'+repo.id+'" '+(repo.selected?'checked':'')+
        '><span>'+e(repo.full_name)+(status?'<small>'+e(status)+'</small>':'')+'</span></label>';
    }).join('');
    const install=action('Choose repositories on GitHub','github-install','',choices?'quiet':'primary github-button');
    body='<strong>'+handle+'</strong>'+(choices?'<p>Allow BeforeHi to share README excerpts, descriptions and contribution dates from the repositories you select with its AI provider.</p>'+
      '<div class="github-repo-list">'+choices+'</div>'+action('Save selection','github-private-save','','primary')+install:
      '<p>Choose which private repositories the BeforeHi app can access on GitHub, then return here.</p>'+install)+
      action('Disconnect private access','github-private-disconnect','','quiet danger');
  }
  showBottomSheet('Private repositories','<div class="github-private" data-private-login="'+e(repos.login||login)+'">'+body+'</div><p class="bottom-sheet-status" role="status"></p>');
  for(const field of bottomSheet.querySelectorAll<HTMLInputElement>('[data-private-repo]')) {
    const selected=edited.get(Number(field.dataset.privateRepo));
    if(selected!==undefined)field.checked=selected;
  }
  syncBottomSheet();
}

function profileResearchSettings() {
  return structure('Personalization','<div class="setting"><div><strong>Profile memory</strong><small>Review what shapes your recommendations.</small></div>'+action('Open','memory-open','','quiet')+'</div>','settings_memory');
}

function accountSettings() {
  return structure('Account',
    '<button type="button" class="button row delete-account-button" data-action="delete-account" aria-haspopup="dialog" '+
    'aria-labelledby="delete-account-label" aria-describedby="delete-account-description"'+(busy?' disabled':'')+'>'+
    '<span class="row-copy"><strong id="delete-account-label">Delete account</strong>'+
    '<small id="delete-account-description">Erase your BeforeHi data and start over.</small></span></button>','settings_account');
}

function openDeleteAccountSheet() {
  showBottomSheet('Delete your account?',
    '<p class="delete-account-warning">Your chats, saved events, notes and profile memory will be erased. Connected sources and glasses will be disconnected. This cannot be undone.</p>'+
    '<div class="delete-account-actions">'+action('Cancel','sheet-close','','quiet')+action('Delete my account','delete-account-submit','','delete-account-button')+'</div>'+
    '<p class="bottom-sheet-status" role="status"></p>');
  syncBottomSheet();
}

async function openMemorySheet(offset=0,q='') {
  showBottomSheet('Profile memory','<form class="memory-search" data-form="memory-search"><input name="q" aria-label="Search memory" type="search" placeholder="Search memory" value="'+e(q)+'"><button class="button secondary">Search</button></form><div class="memory-list" aria-live="polite">'+empty('Loading…')+'</div><p class="bottom-sheet-status" role="status"></p>');
  const list=bottomSheet.querySelector<HTMLElement>('.memory-list')!;
  try {
    const page=await request<ProfileMemoryPage>('/profile/memory?offset='+offset+'&q='+encodeURIComponent(q));
    if(!list.isConnected||!bottomSheet.open)return;
    profileMemory=offset?[...profileMemory,...page.items]:page.items;
    profileMemoryNext=page.next;
    list.innerHTML=profileMemory.map(item=>{
      const evidenceDate=item.date||item.checkedAt;
      const meta=[item.source,item.confidence,item.historical?'Past':'',evidenceDate?date(evidenceDate):''].filter(Boolean);
      return '<article class="memory-fact"><p>'+e(item.text)+'</p><small>'+e(meta.join(' · '))+'</small><div class="memory-actions">'+
        action('Remove','memory-delete',item.id,'quiet danger')+action('Edit','memory-edit',item.id,'quiet')+'</div></article>';
    }).join('')||empty(q?'No matching memories.':'Your profile and connected sources will appear here.');
    if(page.next!==null)list.insertAdjacentHTML('beforeend',action('Load more','memory-more','','quiet'));
  } catch(err) {
    if(list.isConnected)list.textContent=err instanceof Error?err.message:'Could not load memory.';
  }
}

const settingsSections={
  settings_sources:'Sources',settings_projects:'Project sources',settings_memory:'Personalization',
  settings_profile:'Profile & research',settings_glasses:'Glasses',settings_account:'Account',
};
type SettingsSection=keyof typeof settingsSections;
function isSettingsSection(value:string|null):value is SettingsSection {
  return value!==null&&Object.hasOwn(settingsSections,value);
}

function telegramSettingsLink(section:SettingsSection) {
  return botLink?link('Open BeforeHi in Telegram',botLink+'?startapp='+section):'';
}

function pluginLinkControls() {
  if(pluginPairing?.snapshot)return '<p>Choose how to handle your saved work in Glasses.</p>';
  if(!pluginPairing||!activeInvitation(pluginPairing))return action('Link Telegram','plugin-pair','','primary');
  const url=pairingLink(pluginPairing,bot);
  const code=pluginPairing.code?'<p class="plugin-link-code">'+e(pluginPairing.code)+'</p>':'';
  if(!url)return '<p>Enter this code in Telegram under Settings → Glasses.</p>'+code;
  return '<a class="button primary pairing-launch" href="'+e(url)+'" target="_blank" rel="noopener noreferrer" data-pair-launch>Link in Telegram ↗</a>'+
    (code?'<details class="github-alternative"><summary>Use a code instead</summary><p>Enter this code in Telegram under Settings → Glasses.</p>'+code+'</details>':'');
}

async function prepareSettingsLink() {
  if(!plugin||pluginLinked||pluginPairing?.snapshot||activeInvitation(pluginPairing))return;
  try {
    const invitation=await plugin.preparePairing();
    if(pluginLinked||pluginPairing?.snapshot||tab!=='settings')return;
    pluginPairing=invitation;render();
    if(invitation.snapshot)plugin.pairing('pair');
  } catch { /* The Link Telegram button retries on demand. */ }
}

function showPairingPrompt() {
  let account='';
  try {
    const user=JSON.parse(new URLSearchParams(telegram?.initData).get('user')??'{}');
    account=typeof user.username==='string'&&user.username?'@'+user.username:
      [user.first_name,user.last_name].filter(v=>typeof v==='string').join(' ');
  } catch { /* The confirmation also works without display information. */ }
  showBottomSheet(account?'Link these glasses to '+account+'?':'Link these glasses?', '<p>Use your chats, saved briefs, notes, profile and connected sources on both devices.</p>'+
    '<div class="detail-actions">'+action('Cancel','sheet-close','','quiet')+action('Link glasses','confirm-invitation','','primary')+
    '</div><p class="bottom-sheet-status" role="status"></p>');
}

async function confirmGlasses(credential:{code:string}|{link_token:string}) {
  try { await request('/pairings/confirm','POST',credential); }
  catch(err) {
    if('link_token' in credential && err instanceof BeforehiError&&[404,410].includes(err.status)) {
      incomingTicket='';
      showBottomSheet('Get a new link','<p>This invitation is no longer active. Open BeforeHi in Even and choose Link Telegram again.</p>'+
        action('Close','sheet-close','','primary'));
      return;
    }
    if(!(err instanceof BeforehiError)||err.data.status!=='legacy_selection_required')throw err;
    pairing=err.data as unknown as Pairing;
    incomingTicket='';setup=false;tab='settings';
    if(bottomSheet.open)bottomSheet.close();
    requestAnimationFrame(()=>document.getElementById('settings_glasses')?.scrollIntoView({block:'center'}));
    return;
  }
  incomingTicket='';pairing=undefined;
  if(bottomSheet.open)bottomSheet.close();
  await refresh();notice='Glasses linked.';
}

function watchPairing(id:string,revision:string) {
  window.clearTimeout(pairingTimer);
  waitingPair=id;
  const poll=async()=>{
    if(waitingPair!==id||!signed)return;
    try {
      if(document.visibilityState==='visible') {
        const result=await request<Pairing>('/pairings/'+id);
        if(waitingPair!==id)return;
        if(result.status==='linked'||result.status==='expired') {
          waitingPair='';pairing=undefined;
          notice=result.status==='linked'?'Glasses linked.':'Link expired. Start again in Even.';
          await refresh();render();return;
        }
        if(result.snapshot&&result.snapshot.revision!==revision) {
          waitingPair='';pairing=result;render();return;
        }
      }
    } catch(err) {
      if(waitingPair!==id)return;
      if(err instanceof BeforehiError&&[401,404,410].includes(err.status)) {
        waitingPair='';notice='This link is no longer active.';render();return;
      }
    }
    if(waitingPair===id)pairingTimer=window.setTimeout(poll,2000);
  };
  void poll();
}

function glassesSettings() {
  if(plugin) {
    const body=pluginLinked?'<div class="setting"><strong>Telegram linked</strong>'+telegramSettingsLink('settings_glasses')+'</div>':
      pluginPairing?.snapshot?'<div class="pairing-box"><strong>Move your saved work to Telegram?</strong><small>Confirm on both devices to move your chats, saved briefs, notes, profile memory and connected sources.</small><div class="detail-actions">'+
        action('Keep separate','plugin-keep','','quiet')+action('Transfer','plugin-transfer','','primary')+'</div></div>':
        '<div class="pairing-box"><strong>Link Telegram</strong><small>Share your chats, saved briefs, and profile with Telegram.</small>'+pluginLinkControls()+'</div>';
    return structure('Glasses',body,'settings_glasses');
  }
  if(pairing?.snapshot)return structure('Glasses','<div class="pairing-box"><strong>Move your saved work?</strong><small>'+
    e(pairing.snapshot.bookmarks+' saved briefs · '+pairing.snapshot.conversations+' conversations')+
    '</small><small>Confirm on both devices to move your notes, profile memory and connected sources along with your chats and saved briefs.</small><div class="detail-actions">'+
    action('Keep separate','keep-separate',pairing.pairing_id,'quiet')+action('Transfer','transfer',pairing.pairing_id,'primary')+'</div></div>','settings_glasses');
  if(waitingPair)return structure('Glasses','<div class="setting"><strong>Confirm the transfer in Even to finish linking.</strong></div>','settings_glasses');
  return structure('Glasses','<div class="setting"><div><strong>' + (devices ? 'Glasses linked' : 'Link your glasses') +
    '</strong><small>To link an Even G2, open Settings in the BeforeHi plugin and tap Link Telegram.</small></div></div>' +
    '<details class="github-alternative"><summary>Enter a code from Even</summary>'+
    form('pairing','<label><span class="sr-only">Link code</span><input name="code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" placeholder="8-digit code" required></label>','Link')+'</details>','settings_glasses');
}

function settings() {
  const historySettings=structure('History','<div class="setting"><div><strong>Delete question history</strong><small>Saved briefs stay available.</small></div>' +
    action('Clear','clear-history','','quiet danger') + '</div>');
  const demoSettings=structure('Demo',row('Try the demo programme','','demo',''));
  const heading=pageHeading('Settings','Manage your profile, sources, and glasses.');
  const appearance=structure('Appearance','<div class="setting theme-setting"><div><label for="appearance-theme"><strong>Theme</strong></label>'+
    '<small>Applies on this device.</small></div>'+selectControl('<select id="appearance-theme">'+
    [['telegram','System'],['light','BeforeHi Light'],['dark','BeforeHi Dark']].map(([value,label])=>
      '<option value="'+value+'"'+(themeMode===value?' selected':'')+'>'+label+'</option>').join('')+'</select>')+'</div>');
  const profileFields='<label>What I do<textarea name="about" maxlength="320" rows="2">'+e(profileAbout())+'</textarea></label>'+
      '<label>What I’m looking for<textarea name="goal" maxlength="320" rows="2">'+e(preference?.goal ?? '')+'</textarea></label>'+
      '<label>Agent runtime'+selectControl('<select name="runtime">'+
        [['default','Automatic'],['codex','Codex CLI · Terra 6.1'],['responses','Responses API · Terra 6.1']].map(([value,text])=>
          '<option value="'+value+'"'+((preference?.runtime ?? 'default')===value?' selected':'')+'>'+text+
          (value==='codex'&&!preference?.available.codex?' (fallback available)':'')+'</option>').join('')+'</select>')+'</label>';
  return heading + appearance + sourcesSettings() + structure('Project sources','<div class="setup-options">'+profileOptions()+'</div>','settings_projects') + profileResearchSettings() +
    structure('Profile & research',form('preferences',profileFields,'Save preferences'),'settings_profile')+
    glassesSettings() + historySettings + demoSettings + accountSettings();
}

function bookRow(item:Bookmark) {
  const subtitle=item.event?eventMeta(item.event):item.pinned?'Pinned':(item.brief.answer.outcome==='supported'?'Saved brief':'Partial brief');
  const question=history.find(row=>row.latest_brief_id===item.brief_id)?.question ??
    homeHistory.find(row=>row.brief.id===item.brief_id)?.question;
  const kind=item.event?'event':historyItemKind({brief:item.brief,question});
  const menu=upcomingAction(item,item.event)+action(item.pinned?'Unpin':'Pin','pin',item.id,'quiet')+
    action('Remove from Saved','remove-card',item.id,'quiet danger');
  return listEntry(item.event?.name ?? item.brief.title,subtitle,'card',item.id,icon(contextIcons[kind]),menu);
}

function historyKind(item:ChatHistory) {
  return item.topic_kind==='talk'?'event':
    item.topic_kind&&item.topic_kind!=='brief'?item.topic_kind:historyItemKind(item);
}

function historyRow(item:ChatHistory) {
  const saved=bookmarks.some(bookmark=>bookmark.brief_id===item.brief.id)||
    Boolean(item.brief.answer.event&&eventBookmarks.has(item.brief.answer.event.id));
  const canSave=!saved&&!item.brief.answer.events&&(item.brief.answer.outcome==='supported'||item.brief.answer.outcome==='partial');
  const menu=action('Open brief','open-brief',item.thread_id,'quiet')+
    (canSave?action('Save brief','save',item.brief.id,'quiet'):'')+
    action('Copy latest question','copy-question',item.thread_id,'quiet');
  const subtitle=date(item.created_at)+' · '+(item.channel==='glasses'?'Glasses':'Telegram');
  return listEntry(item.title,subtitle,'history',item.thread_id,icon(contextIcons[historyKind(item)]),menu);
}

function list() {
  if (tab==='cards') {
    const pinned=bookmarks.filter(item=>item.pinned).map(bookRow);
    const upcoming=homeContext().upcoming.map(eventRow);
    const ordinary=bookmarks.filter(item=>!item.pinned).map(bookRow);
    return pageHeading('Saved','Revisit the briefs you’ve saved.') +
      listSection('Upcoming',upcoming,'No upcoming meetings or events.') +
      (pinned.length ? listSection('Pinned',pinned) : '') +
      (ordinary.length || !pinned.length ? listSection('Saved briefs',ordinary,'Save a brief to see it here and on your linked glasses.') : '') +
      (bookCursor ? action('Load more','more-cards') : '');
  }
  const conversations=history.map(historyRow);
  return pageHeading('History','Reopen your conversations.') +
    listSection('Recent conversations',conversations,'Conversations from this app and your linked glasses appear here.') +
    (historyCursor ? action('Load more','more-history') : '');
}

function topicRecommendations():Record<RecommendationGroup,ProgrammeItem[]> {
  const recommendations=topic?.brief?.answer.recommendations;
  return {meetings:recommendations?.meetings ?? (topicExtras.people ?? []).map(person=>({title:person.name,
    subtitle:[person.role,person.organization].filter(Boolean).join(' · '),brief_id:person.brief_id})),
    talks:recommendations?.talks ?? []};
}

function currentTopicWhy(value:OpenTopic) {
  return ['event','meeting','person'].includes(value.topic.kind)?
    value.brief?.answer.why || topicExtras.note || '':'';
}

function briefAttach(id:string,label:string) {
  return '<div class="brief-actions"><button type="button" class="button quiet brief-attach" data-action="brief-attach" data-id="'+e(id)+
    '" aria-label="'+e(label)+'">'+icon(chatIcon)+'Discuss in Ask</button></div>';
}

function topicOverview(value:OpenTopic) {
  const answer=value.brief?.answer;
  return value.topic.kind==='person'&&answer?.reply?.length?answer.detail:answer?.hud;
}

function topicBrief(value:OpenTopic,feedback:string) {
  const {brief}=value;
  const answer=brief?.answer;
  const why=currentTopicWhy(value);
  const overview=topicOverview(value);
  const preview=overview===why?'':overview || (feedback?'':'No brief available yet.');
  const {meetings,talks}=topicRecommendations();
  const sections=[{id:'meetings',label:'People to meet',items:meetings},
    {id:'talks',label:'Talks to catch',items:talks}] as const;
  const personal=topicPersonal;
  const displayedConversation=personal.conversation || answer?.conversation;
  const noteList=personal.notes.map(({id,text})=>'<li class="brief-note"><p>'+e(text)+'</p><div class="brief-actions">'+
    action('Remove','brief-remove-note',id,'quiet danger')+action('Edit','brief-edit-note',id,'quiet')+
    action('Discuss in Ask','brief-attach-note',id,'quiet brief-attach',chatIcon)+'</div></li>').join('');
  const noteEditor=topicNoteOpen?'<form class="brief-note-editor" data-form="topic-note"><label for="topic-note-input">'+
    (topicEditingNote?'Edit note':'Note')+'</label><textarea id="topic-note-input" name="note" rows="3" maxlength="1000" '+
    'placeholder="What should you remember?" required>'+e(topicNoteText)+'</textarea><div class="brief-actions">'+
    action('Cancel','brief-note-cancel','','quiet')+'<button type="submit" class="button primary">Save note</button></div></form>':'';
  const noteUi=value.thread_id?'<section class="brief-personal"><header class="brief-actions"><h2>Personal notes</h2>'+
    action('Add note','brief-add-note','','quiet brief-add-note',plusIcon)+'</header>'+noteEditor+
    (noteList?'<ul class="brief-notes">'+noteList+'</ul>':'')+'</section>':'';
  const recommendations=sections.filter(section=>section.items.length).map(({id,label,items})=>{
    const expanded=topicExpanded.has(id);
    const control=items.length>2?'<button class="button quiet disclosure-toggle" type="button" data-action="topic-expand" data-id="'+id+
      '" aria-expanded="'+expanded+'" aria-controls="topic-'+id+'">'+(expanded?'Show less':'See all '+items.length)+'</button>':'';
    return '<section class="topic-recommendations"><div class="topic-section-heading"><h2>'+label+'</h2>'+control+'</div>'+
      '<div id="topic-'+id+'"'+(expanded?'':' class="recommendation-preview"')+'>'+recommendationList(label,items,id)+'</div></section>';
  }).join('');
  const facts=answer?.facts?.length?'<section class="brief-facts"><h2>Key facts</h2>'+answer.facts.map((fact,index)=>
    '<div class="claim"><p>'+e(fact.text)+'</p>'+briefAttach('fact:'+index,'Discuss this fact in Ask')+'</div>').join('')+'</section>':'';
  return '<div class="topic-brief">'+(topicExtras.demo?'<p class="notice">Fictional demo programme</p>':'')+
    (preview?'<div class="brief-overview"><p class="topic-excerpt">'+e(preview)+'</p>'+
      (answer?.hud?briefAttach('overview','Discuss this overview in Ask'):'')+'</div>':'')+
    (why?'<section class="brief-why"><h2>Why this '+e(value.topic.kind)+'?</h2><p>'+e(why)+'</p>'+
      briefAttach('why','Discuss this recommendation in Ask')+'</section>':'')+
    (displayedConversation?'<section class="brief-conversation"><h2>Conversation starter</h2><p>'+e(displayedConversation)+'</p>'+
      briefAttach('conversation','Discuss conversation starter in Ask')+'</section>':'')+
    feedback+recommendations+facts+noteUi+'</div>';
}

function topicView() {
  const value=topic;
  if(!value) return '';
  const {brief,topic:summary,overview}=value;
  const answer=brief?.answer;
  const isBrief=topicMode==='brief';
  const marked=topicPersonal.marked;
  const markLabel=(marked?'Marked':'Mark')+(['event','talk'].includes(summary.kind)?' as attended':' as met');
  const markButton=isBrief&&value.thread_id?'<button type="button" class="button secondary topic-mark" aria-pressed="'+marked+
    '" data-action="brief-mark"'+(busy?' disabled':'')+'>'+e(markLabel)+'</button>':'';
  const status=topicProblem || (topicLoading?'Opening topic…':isBrief&&overview&&['queued','running'].includes(overview.state)?'Preparing your brief…':'');
  const feedback=status&&(isBrief||!value.thread_id)?'<div class="topic-status"><p role="status">'+e(status)+'</p>'+
    (topicProblem?action('Retry','topic-retry','','quiet'):'')+'</div>':'';
  const when=summary.starts_at?homeDate(new Date(summary.starts_at),{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'},summary.timezone):'';
  const meta=[when,summary.city,summary.source].filter(Boolean).join(' · ');
  const selectedId=topicRef?.kind==='brief'||topicRef?.kind==='thread'?topicRef.brief_id:undefined;
  const event=brief?.answer.event;
  const saved=(event&&eventBookmarks.get(event.id)) ??
    bookmarks.find(item=>item.brief_id===selectedId || item.brief_id===brief?.id);
  const details=answer&&(answer.facts?.length||answer.evidence.length||answer.conversation||answer.detail!==answer.hud)?
    action('Details & sources','topic-details','','quiet'):'';
  const source=summary.url?link(['Luma','Meetup','Eventbrite'].includes(summary.source ?? '')?
    'Open on '+summary.source:'Open event page',summary.url):'';
  const save=brief&&!answer?.events&&answer?.outcome!=='unavailable'?(saved?upcomingAction(saved,event)+action(saved.pinned?'Unpin':'Pin','pin',saved.id,'quiet')+
    action('Remove from Saved','remove-card',saved.id,'quiet danger'):action('Save brief','save',brief.id,'quiet')):'';
  const menu=details+source+save;
  const moreActions=menu?'<span><button class="list-entry-action" type="button" data-action="list-actions" aria-label="Brief actions" aria-expanded="false" aria-controls="list-actions-menu"'+
    (busy?' disabled':'')+'>'+icon(moreIcon)+'</button><template>'+menu+'</template></span>':'';
  const switcher='<div class="topic-switcher" role="group" aria-label="Topic view">'+
    '<button type="button" data-action="topic-mode" data-id="brief" aria-pressed="'+isBrief+'" aria-controls="topic-body">'+icon(briefIcon)+'Brief</button>'+
    '<button type="button" data-action="topic-mode" data-id="ask" aria-pressed="'+!isBrief+'" aria-controls="topic-body">'+icon(chatIcon)+'Ask</button></div>';
  const firstPerson=topicRecommendations().meetings[0]?.title;
  const starterPrompts:Followup[]=value.topic.kind==='event'?
    [...(firstPerson?[{intent:'logistics' as const,text:'Where could I meet '+firstPerson+' at the event?'}]:[
      {intent:'people' as const,text:'Who should I meet here?'}]),
    {intent:'talks',text:'Which talks should I prioritize?'}]:
    value.topic.kind==='meeting'?[{intent:'overview',text:'What should I know before this meeting?'},
      {intent:'intro',text:'How should I introduce myself?'}]:
    value.topic.kind==='talk'?[{intent:'conversation',text:'What should I ask the speaker?'},{intent:'overview',text:'What is this talk about?'}]:
    value.topic.kind==='person'?[{intent:'projects',text:'Which of their projects can I look at?'},
      {intent:'conversation',text:'What could I ask them?'},{intent:'intro',text:'How should I introduce myself?'}]:[];
  const prompts=renderFollowups(starterPrompts,brief);
  return '<div class="topic-screen"><div class="topic-pinned"><div class="topic-top">'+action('‹ Back','topic-back','','quiet')+moreActions+'</div>'+
    '<div class="topic-heading">'+pageHeading(summary.kind==='brief'&&chatTitle?chatTitle:summary.title,meta)+markButton+'</div>'+switcher+'</div>'+
    '<div class="topic-content" id="topic-body" role="region" tabindex="0" aria-label="'+(isBrief?'Topic brief':'Topic chat')+
    '" data-topic-ref="'+e(JSON.stringify(topicRef))+'" data-mode="'+topicMode+'">'+
    (isBrief?topicBrief(value,feedback):'<section class="chat-feed" aria-label="Conversation">'+feedback+
      (chatCursor?action('Earlier messages','earlier-chat','','quiet'):'')+
      turns.map(turn=>renderChatTurn(turn,{showBrief:false,collapseSources:true,eventCard})).join('')+'</section>')+'</div>'+
    (isBrief?'':renderComposer(prompts,'Ask about this topic',!value.thread_id))+'</div>';
}

function updateDock() {
  dock.hidden=dockGlow.hidden=!ready||!signed||setup;
  const nativeSettings=telegram?.initData?telegram.SettingsButton:undefined;
  if(nativeSettings?.isVisible===dock.hidden) {
    if(dock.hidden)nativeSettings.hide();
    else nativeSettings.show();
  }
  for(const button of tabButtons) {
    if(button.dataset.id===tab)button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
    button.disabled=Boolean(busy);
  }
}

function positionFeedback() {
  const list=feedbackStatus.textContent||feedbackError.textContent ? root.querySelector('.home-context') : null;
  const entries=list?.firstElementChild;
  const controls=list&&root.querySelector('.chat-controls');
  let top:number|undefined;
  if(list&&entries&&controls) {
    const end=Math.min(list.getBoundingClientRect().bottom,entries.getBoundingClientRect().bottom);
    const available=controls.getBoundingClientRect().top-end;
    if(end>0&&available>=feedback.offsetHeight+16)top=end+8;
  }
  feedback.toggleAttribute('data-under-events',top!==undefined);
  if(top!==undefined)feedback.style.setProperty('--feedback-top',top+'px');
}

function positionSheetToast() {
  const toast=bottomSheet.querySelector<HTMLElement>('.bottom-sheet-toast:not(:empty)');
  if(!bottomSheet.open||!toast)return;
  toast.style.setProperty('--bottom-sheet-height',bottomSheet.offsetHeight+'px');
  toast.style.setProperty('--bottom-sheet-toast-height',toast.offsetHeight+'px');
}

function renderFeedback() {
  const kind=error?'error':notice?'notice':'progress';
  const message=error||notice||busy;
  const toast=bottomSheet.querySelector<HTMLElement>('.bottom-sheet-toast');
  const toastMessage=bottomSheet.open&&kind==='notice'?notice:'';
  if(toast&&toast.textContent!==toastMessage) {
    toast.textContent=toastMessage;
    positionSheetToast();
  }
  const key=kind+'\n'+message;
  if(key!==displayedFeedback) {
    displayedFeedback=key;
    window.clearTimeout(feedbackTimer);
    feedback.dataset.kind=kind;
    feedback.classList.toggle('sr-only',kind==='progress'&&(busy===updatingProfileDescription||busy===addingProfileSource));
    feedbackStatus.textContent=kind==='notice'?message:'';
    feedbackError.textContent=kind==='error'?message:'';
    if(message) {
      if(kind==='progress') {
        feedbackTimer=window.setTimeout(()=>{
          feedbackStatus.textContent=message;
          positionFeedback();
        },200);
      } else {
        feedbackTimer=window.setTimeout(()=>{
          if(kind==='error')error='';
          else notice='';
          renderFeedback();
        },kind==='error'?8000:4000);
      }
    }
  }
  positionFeedback();
}

function animateNavigation(key:string) {
  const previous=renderedPage;
  const depth=topicOrigins.length;
  const tabIndex=ready&&signed&&!setup?tabs.findIndex(item=>item.id===tab):-1;
  renderedPage={key,depth,tabIndex,mode:topic?topicMode:undefined};
  if(!previous||reducedMotion.matches)return;
  if(key===previous.key&&depth===previous.depth) {
    if(topic&&topicMode!==previous.mode)screen.querySelector('.topic-content')?.animate?.([{opacity:.66},{opacity:1}],navigationMotion);
    return;
  }
  pageMotion?.cancel();
  const tabDirection=tabIndex>=0&&previous.tabIndex>=0?Math.sign(tabIndex-previous.tabIndex):0;
  const offset=tabDirection?tabDirection*32:Math.sign(depth-previous.depth)*12;
  const start:Keyframe={opacity:tabDirection ? 0.55 : 0.66};
  const end:Keyframe={opacity:1};
  const fixedComposer=tab==='home'&&!topic&&turns.length>0;
  if(offset&&fixedComposer) {
    // A transform on the page would move its fixed composer out of the viewport's coordinate space.
    start.left=`${offset}px`;
    end.left='0px';
  } else if(offset) {
    start.transform=`translateX(${offset}px)`;
    end.transform='none';
  }
  pageMotion=screen.animate?.([start,end],tabDirection?tabMotion:navigationMotion);
}

function disclosureKey(details:HTMLDetailsElement) {
  return details.closest<HTMLElement>('[data-turn]')?.dataset.turn ?? '';
}

function rememberTopicReading() {
  const content=screen.querySelector<HTMLElement>('.topic-content');
  if(!content||content.dataset.topicRef!==JSON.stringify(topicRef)||content.dataset.mode!==topicMode)return;
  if(topicMode==='brief'||content.querySelector('.chat-turn'))topicScrolls[topicMode]=content.scrollTop;
  for(const details of content.querySelectorAll('details')) {
    const key=disclosureKey(details);
    if(details.open)topicDisclosures.add(key);
    else topicDisclosures.delete(key);
  }
}

function keyboardChatFeed() {
  return document.documentElement.hasAttribute('data-keyboard-open')
    ? screen.querySelector<HTMLElement>(':scope > .chat-feed') : null;
}

function refreshWhileTyping(body:string,field:HTMLTextAreaElement) {
  const template=document.createElement('template');
  template.innerHTML=body;
  const nextForm=template.content.querySelector<HTMLFormElement>('.composer')!;
  const form=field.form!;
  form.dataset.waiting=nextForm.dataset.waiting;
  if(field.value!==chatDraft)field.value=chatDraft;

  // Keep the native editing session mounted as messages, suggestions and attachments change.
  let current:Element=form;
  let incoming:Element=nextForm;
  while(current!==screen) {
    const parent=current.parentElement!;
    const siblings=Array.from(incoming.parentNode!.children);
    const index=siblings.indexOf(incoming);
    for(const sibling of Array.from(parent.children))if(sibling!==current)sibling.remove();
    current.before(...siblings.slice(0,index));
    current.after(...siblings.slice(index+1));
    current=parent;
    if(current!==screen)incoming=incoming.parentElement!;
  }
}

function render() {
  closeListMenu();
  hideQuoteAction();
  rememberTopicReading();
  const chatFeedTop=keyboardChatFeed()?.scrollTop;
  const composer=document.activeElement instanceof HTMLTextAreaElement &&
    document.activeElement.form?.matches('.composer')?document.activeElement:undefined;
  const selection=composer?[composer.selectionStart,composer.selectionEnd,composer.selectionDirection] as const:undefined;
  controlsSize?.disconnect();
  scrollFadeSize?.disconnect();
  updateDock();
  syncBottomSheet();
  if (!ready || !signed) {
    screen.innerHTML = pageHeading(ready ? (plugin?'Could not open BeforeHi':'Open BeforeHi in Telegram') : 'Opening BeforeHi…','',
      ready ? (plugin?action('Retry','plugin-retry','','quiet'):botLink?link('Open the BeforeHi bot',botLink):'') : '');
    animateNavigation(ready?'signed-out':'loading');
    renderFeedback();
    return;
  }
  let body = setup ? setupView() : topic ? topicView() : tab==='settings' ? settings() : tab==='home' ? home() : list();
  const inChat=!setup&&(topic?topicMode==='ask':tab==='home');
  root.classList.toggle('chat-shell',inChat);
  root.classList.toggle('chat-home-shell',inChat&&!topic&&!turns.length);
  root.classList.toggle('topic-shell',Boolean(topic));
  root.classList.toggle('setup-shell',setup);
  const pageKey=setup?'setup:'+setupStep:topic?`topic:${JSON.stringify(topicRef)}`:tab==='home'&&turns.length?'conversation':tab;
  const keepEditor=inChat&&composer?.form?.dataset.form==='chat'&&renderedPage?.key===pageKey;
  if(keepEditor)refreshWhileTyping(body,composer);
  else screen.innerHTML=body;
  animateNavigation(pageKey);
  syncComposer();
  const topicContent=screen.querySelector<HTMLElement>('.topic-content');
  const chatFeed=keyboardChatFeed();
  if(chatFeed&&chatFeedTop!==undefined)chatFeed.scrollTop=chatFeedTop;
  if(topicContent) {
    for(const details of topicContent.querySelectorAll('details'))details.open=topicDisclosures.has(disclosureKey(details));
    topicContent.scrollTop=topicScrolls[topicMode] ?? (topicMode==='ask'?topicContent.scrollHeight:0);
    trackScrollFade(topicContent);
  }
  const controls = root.querySelector('.chat-controls');
  if (controls) controlsSize?.observe(controls);
  const homeList=root.querySelector<HTMLElement>('.home-context');
  if(homeList) {
    homeList.scrollTop=homeScrollTop;
    homeScrollTop=homeList.scrollTop;
    trackScrollFade(homeList,()=>{homeScrollTop=homeList.scrollTop;});
  }
  if(selection&&!keepEditor&&composer&&!composer.isConnected) {
    const field=screen.querySelector<HTMLTextAreaElement>('#'+composer.id);
    field?.focus({preventScroll:true});
    field?.setSelectionRange(...selection);
  }
  renderFeedback();
  if(scrollChat&&inChat) {
    scrollChat=false;
    const revision=chatRevision;
    const scrollArea=topicContent ?? chatFeed;
    requestAnimationFrame(()=>{
      if(revision!==chatRevision)return;
      if(scrollArea?.isConnected) {
        const result=turns.at(-1)?.brief?.answer.events?.length&&scrollArea.querySelector('.chat-turn:last-child');
        scrollArea.scrollTop=result?scrollArea.scrollTop+result.getBoundingClientRect().top-scrollArea.getBoundingClientRect().top:scrollArea.scrollHeight;
      }
      else if(scrollArea)return;
      else window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'});
    });
  }
}

async function refresh(apply=()=>true) {
  const [source,upcoming,session,prefs,profile] = await Promise.all([request<Page<Connection>>('/connections'),request<Page<Meeting>>('/meetings'),
    request<{devices:number;linked?:boolean}>('/session'),request<Preferences>('/preferences'),
    request<ProfileSetup>('/profile/setup')]);
  if(!apply())return;
  connections=source.items;
  meetings=upcoming.items;
  devices=session.devices;
  if(plugin)pluginLinked=session.linked===true;
  preference=prefs;
  profileSetup=profile;
  if(setup&&profile?.step&&profile.step!=='done')setupStep=profile.step;
  if(setup&&profile?.step==='done') {setup=false;firstWelcome=!turns.length;}
  tabLoadedAt.settings=Date.now();
  scheduleProfileDescriptionPoll();
}

function scheduleProfileDescriptionPoll() {
  window.clearTimeout(profileDescriptionTimer);
  profileDescriptionTimer=undefined;
  if(!signed||!profileSetup||profileSetup.description_status!=='pending')return;
  const session=token;
  profileDescriptionTimer=window.setTimeout(()=>{
    if(document.visibilityState!=='visible'||!signed||token!==session){scheduleProfileDescriptionPoll();return;}
    const previous=profileSetup;
    request<ProfileSetup>('/profile/setup').then(next=>{
      if(!signed||token!==session||profileSetup!==previous)return;
      profileSetup=next;
      if(next.description_status==='pending')scheduleProfileDescriptionPoll();
      if(next.description_status===previous?.description_status&&next.draft_about===previous?.draft_about)return;
      if(setup&&setupStep==='profile')render();
      else if(!setup&&tab==='settings') {
        const field=screen.querySelector<HTMLTextAreaElement>('textarea[name="about"]');
        if(field&&field!==document.activeElement&&field.value===field.defaultValue)field.value=field.defaultValue=profileAbout();
      }
    }).catch(()=>{if(signed&&token===session)scheduleProfileDescriptionPoll();});
  },2000);
}

async function advanceSetup(step:'profile'|'goal'|'done') {
  profileSetup=await request<ProfileSetup>('/profile/setup','PATCH',{step});
  scheduleProfileDescriptionPoll();
  if(profileSetup.step==='done') {
    setup=false;
    firstWelcome=!turns.length;
    tab='home';
  } else setupStep=profileSetup.step;
}

async function saveSetupNote() {
  if(setupStep==='goal') {
    const goal=profileNoteOpen?profileNote.trim():suggestedGoal;
    if(goal)preference=await request<Preferences>('/preferences','PATCH',{goal});
    profileNoteOpen=false;
    profileNote=profileNoteBase=suggestedGoal='';
    return;
  }
  const edited=profileNote.trim()!==profileNoteBase.trim();
  const note=edited?describeProfileNote(profileNote):undefined;
  if(note||suggestedGoal)preference=await request<Preferences>('/preferences','PATCH',{
    about:note?.about,goal:note?.goal||suggestedGoal||undefined,
  });
  profileNoteOpen=false;
  profileNote=profileNoteBase=suggestedGoal='';
}

const githubAuthorizationStamp=()=>profileSetup?.sources.filter(source=>source.provider==='github'&&source.github_authorized_at)
  .map(source=>source.id+':'+source.github_authorized_at).join(',')??'';

function scheduleProviderRefresh() {
  window.clearTimeout(providerTimer);
  if(!providerReturn)return;
  if(Date.now()>=providerReturn.expiresAt) {providerReturn=undefined;return;}
  providerTimer=window.setTimeout(()=>{
    const next=document.visibilityState==='visible'?refreshAfterProvider():undefined;
    void Promise.resolve(next).finally(scheduleProviderRefresh);
  },1500);
}

function refreshAfterProvider() {
  if(returning||!signed||busy)return returning;
  const approver=providerReturn;
  const session=token;
  const current=()=>signed&&token===session;
  const githubSheet=bottomSheet.open?bottomSheet.querySelector('.github-source'):null;
  const beforeGithub=githubAuthorizationStamp();
  const privateSheet=bottomSheet.open?bottomSheet.querySelector<HTMLElement>('[data-private-login]'):null;
  const returningFromInstall=privateSheet?.querySelector('[data-action="github-install-return"]');
  const authorizingPrivate=privateSheet?.querySelector('[data-action="github-private-connect"]');
  returning=Promise.all([refresh(current),tab==='home'||tab==='cards'?loadHomeContext(current):undefined]).then(async()=>{
    if(!current())return;
    if(approver&&providerReturn===approver) {
      const connection=currentConnection('google_calendar');
      if(approver.provider==='calendar'&&connection&&connection.coverage!=='pending') {
        notice='';providerReturn=undefined;
      } else if(approver.provider==='github'&&githubAuthorizationStamp()!==approver.previousGithub) {
        notice='';providerReturn=undefined;
      } else if(approver.provider==='github-private'&&profileSetup?.github_private_login) {
        notice='';providerReturn=undefined;
      } else if(approver.provider==='luma-account'&&currentConnection('luma_account')&&
        currentConnection('luma_account')!.coverage!=='pending'&&currentConnection('luma_account')!.sync_status!=='syncing') {
        notice='';providerReturn=undefined;
      }
    }
    if(githubSheet?.isConnected&&bottomSheet.open&&beforeGithub!==githubAuthorizationStamp())redrawProfileSourceSheet('github');
    if(privateSheet?.isConnected&&privateSheet.dataset.privateLogin&&bottomSheet.open&&
      (returningFromInstall||authorizingPrivate&&profileSetup?.github_private_login))await openPrivateRepos(privateSheet.dataset.privateLogin);
    render();
  }).catch(()=>{}).finally(()=>{returning=undefined;});
  return returning;
}

function openProvider(url:string,origin:string,provider:'calendar'|'github'|'github-private'|'luma-account') {
  const authorization=new URL(url);
  if(authorization.origin!==origin)throw Error('Unexpected authorization link.');
  providerReturn={provider,expiresAt:Date.now()+(provider==='luma-account'?600_000:120_000),previousGithub:githubAuthorizationStamp()};
  if(telegram?.openLink)telegram.openLink(authorization.href);
  else {
    const popup=window.open('about:blank','_blank');
    if(popup) {
      popup.opener=null;
      popup.location.replace(authorization.href);
    } else {
      const name=provider==='calendar'?'Google':provider==='luma-account'?'Luma':'GitHub';
      showBottomSheet('Connect with '+name,link('Continue to '+name,authorization.href));
    }
  }
  notice='Finish connecting, then return to BeforeHi.';
  scheduleProviderRefresh();
}
async function loadCards(more=false,apply=()=>true) {
  const page=await workflow.loadCards({cursor:more ? bookCursor ?? undefined : undefined});
  if(!apply())return;
  bookmarks=more?[...bookmarks,...page.items]:page.items;
  if(!more)eventBookmarks=new Map((page.events ?? []).map(item=>[item.event_id,item]));
  for(const item of page.items)if(item.event)eventBookmarks.set(item.event.id,item);
  bookCursor=page.next_cursor ?? null;
  tabLoadedAt.cards=Date.now();
}
async function loadHistory(more=false,apply=()=>true) {
  const page=await request<Page<ChatHistory>>('/chat/history'+(more&&historyCursor?'?cursor='+encodeURIComponent(historyCursor):''));
  if(!apply())return;
  const loaded=new Set(history.map(item=>item.thread_id));
  history=more?[...history,...page.items.filter(item=>!loaded.has(item.thread_id))]:page.items;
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
  if(!signed||busy||(next===tab&&!topic))return;
  cancelDictation();
  const current=()=>revision===tabRevision&&signed&&!busy;
  const needsRefresh=(data:Tab)=>Date.now()-(tabLoadedAt[data] ?? 0)>tabFreshForMs;
  const showsUpcoming=next==='home'||next==='cards';
  try {
    await Promise.all([
      next==='cards'&&needsRefresh('cards') ? loadCards(false,current) : undefined,
      next==='history'&&needsRefresh('history') ? loadHistory(false,current) : undefined,
      (showsUpcoming||next==='settings')&&needsRefresh('settings') ? refresh(current) : undefined,
      showsUpcoming&&needsRefresh('home') ? loadHomeContext(current) : undefined,
    ]);
  } catch(err) {
    if(!current())return;
    if(err instanceof BeforehiError&&err.status===401)loseSession();
    error=err instanceof Error ? err.message : 'Could not open this page. Try again.';
    render();
    return;
  }
  if(!current())return;
  leaveTopic(true);
  if(next!=='home')stopChatWatch();
  tab=next;notice='';error='';
  if(next==='settings'&&plugin)void prepareSettingsLink();
  if(next==='home'&&profileSetup&&profileSetup.step!=='done') {
    setup=true;setupStep=profileSetup.step;
  }
  render();
  if(next==='home'&&chatId)void pollChat(chatId);
}

async function runStarted(start:Started) {
  const result=await workflow.waitForBrief(start, {onProgress:item=>{busy=item.stage;render();}});
  await showBrief(result.brief,result.thread_id,tab,{people:result.people ?? [],demo:result.synthetic===true});
}

const pendingTurn=(turn:ChatTurn)=>turn.state==='queued'||turn.state==='running';
function stopChatWatch() {
  chatWatch?.abort();
  chatWatch=undefined;
}
function stopTopicWatch(){topicWatch?.abort();topicWatch=undefined;}

function stopTopicWork() {
  cancelDictation();
  stopTopicWatch();stopChatWatch();topicRevision++;chatRevision++;sending=false;scrollChat=false;
}

function topicDraftKey() {return topic?.thread_id||JSON.stringify(topicRef);}
function rememberTopicDraft() {
  if(!topic)return;
  const key=topicDraftKey();
  if(chatDraft||chatAttachments.length)topicDrafts.set(key,{text:chatDraft,attachments:[...chatAttachments]});
  else topicDrafts.delete(key);
}

function attachToAsk(attachment:ChatAttachment) {
  const index=chatAttachments.findIndex(item=>item.kind===attachment.kind&&
    (item.kind==='quote'?item.text===attachment.text:item.id===attachment.id));
  if(index>=0)chatAttachments[index]=attachment;
  else if(chatAttachments.length<maxChatAttachments)chatAttachments.push(attachment);
  else {
    error='Remove an attachment to add another.';
    renderFeedback();
    return false;
  }
  if(topic) {
    rememberTopicReading();
    topicMode='ask';
  }
  error='';notice='';
  render();
  return true;
}

function presentTopicBrief() {
  if(plugin&&showTopicOnGlasses&&topic?.brief&&topic.brief.answer.outcome!=='unavailable') {
    const brief=topic.brief;
    plugin.presentBrief(brief,topic.thread_id,bookmarks.some(card=>card.brief_id===brief.id));
  }
}

function leaveTopic(all=false) {
  const origin=all?topicOrigins[0]:topicOrigins.pop();
  if(!origin)return;
  if(all)topicOrigins.length=0;
  rememberTopicDraft();
  stopTopicWork();
  const previous=origin.topic;
  topic=previous?.value;topicRef=previous?.ref;topicMode=previous?.mode ?? 'brief';topicScrolls=previous?.scrolls ?? {};
  topicExpanded=previous?.expanded ?? new Set();topicDisclosures=previous?.disclosures ?? new Set();
  topicExtras=previous?.extras ?? {};showTopicOnGlasses=previous?.mirror ?? false;
  topicPersonal=previous?.personal ?? {version:0,marked:false,notes:[]};
  topicNoteOpen=false;topicEditingNote=undefined;topicNoteText='';
  topicProblem=previous?.problem ?? '';topicLoading=previous?.loading ?? false;
  tab=origin.tab;chatId=origin.thread;chatTitle=origin.title;turns=origin.turns;chatCursor=origin.cursor;
  chatDraft=origin.draft;chatAttachments=[...origin.attachments];chatDraftContext=origin.context;
  return origin.scroll;
}

async function watchTopicOverview(id:string,revision:number) {
  const controller=new AbortController();topicWatch=controller;
  const current=()=>topic&&revision===topicRevision&&topicWatch===controller;
  try {
    const job=await workflow.waitForJob(id,{signal:controller.signal,timeoutMs:90_000,intervalMs:900,
      retryDelayMs:attempt=>Math.min(5000,900*attempt)});
    if(!current()||!topic)return;
    const result=job.result?.brief;
    const brief=result?.answer.outcome==='supported'?result:topic.brief?.answer.outcome==='supported'?topic.brief:result ?? topic.brief;
    topic={...topic,brief,overview:{job_id:id,state:job.state,stage:job.stage}};
    if(result)presentTopicBrief();
    if(topic.brief?.answer.outcome!=='supported')topicProblem='Could not verify enough information for the brief.';
  } catch(err) {
    if(!current())return;
    if(err instanceof BeforehiError&&err.status===401)loseSession();
    else topicProblem=err instanceof Error?err.message:'Could not prepare the brief.';
  } finally {
    if(topicWatch===controller)topicWatch=undefined;
    if(revision===topicRevision||!signed)render();
  }
}

async function loadTopic(ref:TopicRef,retry=false) {
  stopTopicWatch();
  const revision=++topicRevision;
  topicProblem='';topicLoading=true;render();
  try {
    const opened=await workflow.openTopic(ref,{retry});
    if(revision!==topicRevision||!topic)return;
    if(opened.thread_id!==chatId) {
      const dialogue=await workflow.loadThread(opened.thread_id);
      if(revision!==topicRevision||!topic)return;
      chatId=dialogue.thread_id;chatTitle=dialogue.thread_title ?? '';turns=dialogue.items;chatCursor=dialogue.next_cursor ?? null;
      const draft=topicDrafts.get(chatId);
      if(draft&&!chatDraft&&!chatAttachments.length) {
        chatDraft=draft.text;
        chatAttachments=[...draft.attachments];
      }
      if(dialogue.personal&&dialogue.personal.version>=topicPersonal.version)topicPersonal=dialogue.personal;
    }
    topic={...opened,brief:opened.brief ?? topic.brief};
    if(opened.personal&&opened.personal.version>=topicPersonal.version)topicPersonal=opened.personal;
    presentTopicBrief();
    const overview=opened.overview;
    if(overview&&['queued','running'].includes(overview.state))void watchTopicOverview(overview.job_id,revision);
    else if(overview&&topic.brief?.answer.outcome!=='supported')topicProblem='Could not verify enough information for the brief.';
    if(chatId)void pollChat(chatId);
  } catch(err) {
    if(revision!==topicRevision)return;
    if(err instanceof BeforehiError&&err.status===401)loseSession();
    else topicProblem=err instanceof Error?err.message:'Could not open this topic.';
  } finally {
    if(revision===topicRevision)topicLoading=false;
    if(revision===topicRevision||!signed)render();
  }
}

function openTopic(ref:TopicRef,origin:Tab,local:Omit<OpenTopic,'thread_id'>,extras:TopicExtras={},mirror=true,mode:TopicMode='brief') {
  rememberTopicReading();
  const previous=topic&&topicRef?{value:topic,ref:topicRef,mode:topicMode,
    scrolls:topicScrolls,expanded:topicExpanded,disclosures:topicDisclosures,extras:topicExtras,personal:topicPersonal,
    mirror:showTopicOnGlasses,problem:topicProblem,loading:topicLoading}:undefined;
  rememberTopicDraft();
  topicOrigins.push({tab:previous?tab:origin,thread:chatId,title:chatTitle,turns,cursor:chatCursor,draft:chatDraft,
    attachments:[...chatAttachments],context:chatDraftContext,scroll:window.scrollY,topic:previous});
  stopTopicWork();
  topicRef=ref;topicMode=mode;topicScrolls={};topicExpanded=new Set();topicDisclosures=new Set();topicExtras=extras;
  topicPersonal={version:0,marked:false,notes:[]};topicNoteOpen=false;topicEditingNote=undefined;topicNoteText='';
  showTopicOnGlasses=mirror;
  topic={...local,thread_id:''};tab=origin;chatId=undefined;chatTitle='';turns=[];chatCursor=null;
  const draft=topicDrafts.get(topicDraftKey());
  chatDraft=draft?.text ?? '';chatAttachments=[...(draft?.attachments ?? [])];chatDraftContext=undefined;error='';notice='';
  window.scrollTo(0,0);
  return loadTopic(ref);
}

function showBrief(brief:Brief,thread:string|undefined,origin:Tab=tab,extras?:TopicExtras,mirror=true,mode:TopicMode='brief') {
  const kind=extras?.demo?'event':historyItemKind({brief});
  const event=brief.answer.event;
  return openTopic({kind:'brief',brief_id:brief.id,thread_id:thread ?? undefined},origin,
    {brief,topic:event?eventTopicSummary(event):
      {kind:kind==='question'?'brief':kind,title:brief.title}},extras,mirror,mode);
}

function loseSession() {
  incomingTicket='';pairing=undefined;waitingPair='';window.clearTimeout(pairingTimer);
  stopTopicWork();topic=undefined;topicRef=undefined;topicOrigins.length=0;topicDrafts.clear();chatAttachments=[];
  topicPersonal={version:0,marked:false,notes:[]};topicNoteOpen=false;topicEditingNote=undefined;topicNoteText='';
  tabRevision++;
  tabLoadedAt={};
  chatRevision++;
  sending=false;
  workflow.resetSession();
  ++homeContextRevision;
  homeEvents=[];homeHistory=[];homeScrollTop=0;
  profileSetup=undefined;githubPrivate=undefined;profileNoteOpen=false;profileNote=profileNoteBase=suggestedGoal='';
  firstWelcome=false;providerReturn=undefined;window.clearTimeout(providerTimer);window.clearTimeout(profileDescriptionTimer);profileDescriptionTimer=undefined;
  eventBookmarks.clear();
  sessionStorage.removeItem(sessionKey);
  sessionStorage.removeItem(pairAuthKey);
  sessionStorage.removeItem(activeChatKey);
  token='';
  signed=false;
}

async function pollChat(thread:string) {
  stopChatWatch();
  if(tab!=='home'&&!topic)return;
  const turn=turns.find(pendingTurn);
  if(!turn)return;
  const controller=new AbortController();
  chatWatch=controller;
  const active=()=>(tab==='home'||Boolean(topic))&&chatId===thread&&chatWatch===controller&&!controller.signal.aborted;
  const update=(job:Job)=>{
    if(!active())return;
    const changed=turn.stage!==job.stage||turn.state!==job.state;
    Object.assign(turn,{state:job.state,stage:job.stage,brief:job.result?.brief,runtime:job.result?.runtime,
      fallback:job.result?.fallback,reason:job.result?.reason,topic_proposal:job.result?.topic_proposal,topic_change:job.result?.topic_change});
    if(topic?.thread_id===thread&&job.result?.personal&&job.result.personal.version>=topicPersonal.version)topicPersonal=job.result.personal;
    if(job.result?.thread_title)chatTitle=job.result.thread_title;
    if(plugin&&job.id===phoneQuestionId&&!pendingTurn(turn)) {
      phoneQuestionId=undefined;
      if(turn.brief&&turn.brief.answer.outcome!=='unavailable')plugin.presentBrief(turn.brief,thread);
    }
    if(changed) {
      if(!pendingTurn(turn))delete tabLoadedAt.history;
      const content=screen.querySelector('.topic-content') ?? keyboardChatFeed();
      scrollChat=content?(!topic||topicMode==='ask')&&content.scrollHeight-content.scrollTop-content.clientHeight<160:
        document.documentElement.scrollHeight-window.scrollY-window.innerHeight<160;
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
        chatTitle=fresh.thread_title ?? chatTitle;
        const refreshed=fresh.items.find(item=>item.id===turn.id);
        if(fresh.personal&&topic?.thread_id===thread&&fresh.personal.version>=topicPersonal.version)topicPersonal=fresh.personal;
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
  chatTitle=response.thread_title ?? (older?chatTitle:'');
  turns=older?[...response.items,...turns]:response.items;
  chatCursor=response.next_cursor ?? null;
  if(topic?.thread_id===thread&&response.personal&&response.personal.version>=topicPersonal.version)topicPersonal=response.personal;
  if(!older)scrollChat=turns.length>0;
  if(!topic&&turns.length)sessionStorage.setItem(activeChatKey,chatId);
  void pollChat(response.thread_id);
}
function resetChat(keepQuestionReceipt=false) {
  stopTopicWork();
  if(!keepQuestionReceipt)workflow.resetQuestions();
  phoneQuestionId=undefined;
  chatId=undefined;chatTitle='';turns=[];chatCursor=null;chatDraft='';chatDraftContext=undefined;chatAttachments=[];
  topic=undefined;topicRef=undefined;topicOrigins.length=0;
  homeScrollTop=0;
  sessionStorage.removeItem(activeChatKey);
}
async function sendChat(message:string,context?:ChatContext) {
  if(sending||phoneVoice.state().phase!=='idle'||turns.some(pendingTurn)||!message.trim()||(topic&&!topic.thread_id))return;
  const text=message.trim();
  const revision=chatRevision;
  const topicThread=topic?.thread_id;
  if(!topic)tab='home';
  sending=true;error='';notice='';render();
  try {
    const attachments=chatAttachments.slice(0,maxChatAttachments);
    const start=await workflow.sendQuestion({message:text,attachments,context:topicThread?undefined:context,threadId:topicThread||chatId,
      timezone:Intl.DateTimeFormat().resolvedOptions().timeZone});
    if(topicThread&&topicDrafts.get(topicThread)?.text.trim()===text)topicDrafts.delete(topicThread);
    if(revision!==chatRevision)return;
    chatId=start.thread_id;
    chatTitle=start.thread_title ?? chatTitle;
    if(!topicThread)sessionStorage.setItem(activeChatKey,chatId);
    if(plugin)phoneQuestionId=start.job_id;
    delete tabLoadedAt.history;
    if(!turns.some(item=>item.id===start.job_id))turns.push({id:start.job_id,question:text,state:'queued',stage:'Starting your search',attachments});
    firstWelcome=false;
    chatDraft='';chatDraftContext=undefined;chatAttachments=[];scrollChat=true;
    void pollChat(chatId);
  } catch(err) {
    if(revision!==chatRevision)return;
    error=err instanceof Error?err.message:'Could not send the message.';
    if(err instanceof BeforehiError&&err.status===401) {loseSession();render();}
  } finally { if(revision===chatRevision){sending=false;render();} }
}

async function operation(name:string,fn:()=>Promise<void>,reportError?:(message:string)=>boolean) {
  if (busy) return;
  error='';
  notice='';
  busy=name;
  render();
  try {
    if (setup && pendingRestart) {
      const fresh=await request<{token:string}>('/auth/telegram/restart','POST',{restart_token:pendingRestart});
      token=fresh.token;
      sessionStorage.setItem(sessionKey,token);
      pendingRestart='';
      sessionStorage.removeItem(restartKey);
    }
    await fn();
  }
  catch (err) {
    const message=err instanceof Error ? err.message : 'Could not complete the request.';
    if (err instanceof BeforehiError && err.status===401) {
      error=message;
      pendingRestart='';
      sessionStorage.removeItem(restartKey);
      loseSession();
    } else if(!reportError?.(message))error=message;
  } finally { busy='';render(); }
}

function updateBriefPersonal(edit:Record<string,unknown>,done?:(change:ChatTurn['topic_change'])=>void) {
  const thread=topic?.thread_id;
  if(!thread)return;
  return operation('Saving…',async()=>{
    try {
      const {topic_change,...state}=await workflow.editTopic(thread,{version:topicPersonal.version,...edit,client_request_id:crypto.randomUUID()});
      if(topic?.thread_id===thread) {
        if(state.version>=topicPersonal.version)topicPersonal=state;
        done?.(topic_change);
      }
    } catch(error) {
      if(error instanceof BeforehiError&&error.status===409) {
        const fresh=await workflow.loadThread(thread);
        if(topic?.thread_id===thread&&fresh.personal)topicPersonal=fresh.personal;
      }
      throw error;
    }
  });
}

root.addEventListener('input',event=>{
  tabRevision++;
  if(event.target instanceof HTMLTextAreaElement&&event.target.id==='topic-note-input')topicNoteText=event.target.value;
  if(event.target instanceof HTMLTextAreaElement&&event.target.form?.matches('.composer')) {
    if(event.target.form.dataset.form==='profile-note')profileNote=event.target.value;
    else chatDraft=event.target.value;
    if(error&&bottomSheet.contains(event.target)) {error='';syncBottomSheet();renderFeedback();}
    cancelDictation();
  } else if(error&&event.target instanceof HTMLInputElement&&bottomSheet.contains(event.target)) {
    error='';syncBottomSheet();renderFeedback();
  }
  if(event.target instanceof HTMLInputElement&&event.target.matches('#profile-source-url,#linkedin-archive-file'))
    setSourceError(event.target.form,'');
});
root.addEventListener('change',event=>{
  const control=event.target;
  if(!(control instanceof HTMLSelectElement)||control.id!=='appearance-theme')return;
  themeMode=parseThemeMode(control.value);
  try {localStorage.setItem(themeKey,themeMode);} catch {}
  updateTheme();
});
root.addEventListener('submit', event => {
  const target=event.target;
  if (!(target instanceof HTMLFormElement)) return;
  event.preventDefault();
  tabRevision++;
  const values=new FormData(target);
  const mode=target.dataset.form;
  const file=values.get('file') ?? values.get('archive');
  if(mode==='topic-note'&&topic?.thread_id) {
    const text=String(values.get('note')??'').trim();
    if(!text)return;
    void updateBriefPersonal(topicEditingNote?{action:'edit_note',note_id:topicEditingNote,text}:{action:'add_note',text},()=>{
      topicNoteOpen=false;topicEditingNote=undefined;topicNoteText='';
    });
    return;
  }
  if(mode==='chat') {
    chatDraft=String(values.get('message') ?? '');
    const context=chatDraftContext&&chatDraft.includes(chatDraftContext.text) ? chatDraftContext.context : undefined;
    void sendChat(chatDraft,context);return;
  }
  if(mode==='profile-note') {
    profileNote=String(values.get('message') ?? '');
    void operation('Saving…',async()=>{
      if(target.hasAttribute('data-about-only')) {
        preference=await request<Preferences>('/preferences','PATCH',{about:profileNote.trim()});
      } else await saveSetupNote();
      profileSetup=await request<ProfileSetup>('/profile/setup');
      scheduleProfileDescriptionPoll();
      if(bottomSheet.open&&bottomSheet.contains(target))bottomSheet.close();
    });
    return;
  }
  if(mode==='memory-search') { openMemorySheet(0,String(values.get('q')||'').trim()); return; }
  const isProfileImport=mode==='profile-source'||mode==='linkedin-archive';
  if(isProfileImport)setSourceError(target,'');
  void operation(mode==='profile-source'?addingProfileSource:'Preparing…',async()=>{
    if(mode==='memory-edit-submit') { const id=String(values.get('id')||''); const text=String(values.get('text')||'').trim(); await request('/profile/memory/'+encodeURIComponent(id),'PATCH',{text}); bottomSheet.close(); notice='Memory updated.'; openMemorySheet(); return; }
    if(mode==='linkedin-archive') {
      if(!(file instanceof File)||file.size>20_000_000||!file.name.toLowerCase().endsWith('.zip'))throw new Error('Choose a .zip LinkedIn archive smaller than 20 MB.');
      const bytes=new Uint8Array(await file.arrayBuffer()); let binary=''; for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
      await request('/profile/linkedin/archive','POST',{data:btoa(binary),language:navigator.language}); await refresh(); bottomSheet.close(); notice='LinkedIn archive uploaded.'; return;
    }
    if (mode==='luma') {
      const url=String(values.get('url') ?? '').trim();
      if(!/^https:\/\/(?:luma\.com|lu\.ma)\/[\w-]+\/?(?:[?#]\S*)?$/i.test(url))throw Error('Enter a public Luma event link.');
      const started=await request<Started>('/imports','POST',{source:'luma_public',url,goal:'Show the programme',client_request_id:crypto.randomUUID()});
      if(setup) {
        await advanceSetup('profile');
        bottomSheet.close();
        const session=token;
        const current=()=>signed&&token===session;
        void workflow.waitForJob(started.job_id).then(()=>loadHomeContext(current)).then(()=>{if(current())render();}).catch(()=>{});
        return;
      }
      await runStarted(started);
      await Promise.all([refresh(),loadHomeContext()]);
    } else if(mode==='profile-source') {
      const provider=values.get('provider');
      if(provider!=='github'&&provider!=='linkedin'&&provider!=='website')return;
      await request('/profile/sources','POST',{
        provider,url:String(values.get('url') ?? '').trim(),language:navigator.language,
      });
      await refresh();
      if(bottomSheet.open&&bottomSheet.contains(target)) {
        openProfileSourceSheet(provider);
        bottomSheet.scrollTop=0;
      }
      notice=provider==='website'?'Site details imported.':'Source added.';
    } else if(mode==='preferences') {
      const about=String(values.get('about')||'').trim(),goal=String(values.get('goal')||'').trim(),runtime=values.get('runtime');
      const changes:Record<string,unknown>={goal,runtime};
      if(about!==target.querySelector<HTMLTextAreaElement>('[name="about"]')?.defaultValue.trim())changes.about=about;
      preference=await request<Preferences>('/preferences','PATCH',changes);
      profileSetup=await request<ProfileSetup>('/profile/setup');
      scheduleProfileDescriptionPoll();
      notice='Preferences saved.';
    } else if (mode==='pairing') {
      await confirmGlasses({code:String(values.get('code') ?? '').trim()});
    } else if (mode==='file' && file instanceof File) {
      if (file.size>1_000_000) throw new Error('Choose a file smaller than 1 MB.');
      const extension=file.name.toLowerCase().split('.').at(-1);
      if(extension!=='ics'&&extension!=='csv')throw new Error('Choose an .ics or .csv file.');
      await request('/imports','POST',{source:extension==='ics'?'ics':'agenda',text:await file.text(),
        confirmed:values.get('confirmed')==='on',client_request_id:crypto.randomUUID()});
      await refresh();
      bottomSheet.close();
      if(setup)await advanceSetup('profile');
      notice='File imported.';
    }
  },isProfileImport?message=>setSourceError(target,message):undefined);
});

function putChatDraft(text:string,context?:ChatContext,focus=true,anchor?:string) {
  const field=root.querySelector<HTMLTextAreaElement>('#chat-message');
  if(!field)return;
  cancelDictation();
  chatDraft=field.value=text.slice(0,field.maxLength);
  chatDraftContext=context ? {text:anchor||chatDraft,context} : undefined;
  syncComposer();
  if(focus) {
    field.focus({preventScroll:true});
    field.setSelectionRange(chatDraft.length,chatDraft.length);
  }
}

function closeListMenu(restoreFocus=false) {
  const trigger=listMenuTrigger;
  if(!trigger)return;
  listMenuTrigger=undefined;
  listMenu.hidden=true;
  trigger.setAttribute('aria-expanded','false');
  if(restoreFocus)trigger.focus({preventScroll:true});
}

function toggleListMenu(trigger:HTMLButtonElement) {
  if(listMenuTrigger===trigger) {closeListMenu(true);return;}
  closeListMenu();
  const template=trigger.parentElement?.querySelector('template');
  if(!template)return;
  listMenu.replaceChildren(template.content.cloneNode(true));
  listMenu.hidden=false;
  const anchor=trigger.getBoundingClientRect();
  const {width,height}=listMenu.getBoundingClientRect();
  const bottom=dock.getBoundingClientRect().top;
  const below=anchor.bottom+4;
  listMenu.style.left=Math.max(root.getBoundingClientRect().left+8,anchor.right-width)+'px';
  listMenu.style.top=Math.max(8,below+height>bottom?anchor.top-height-4:below)+'px';
  listMenuTrigger=trigger;
  trigger.setAttribute('aria-expanded','true');
  listMenu.querySelector<HTMLElement>('button,a')?.focus({preventScroll:true});
}

function dismissListMenuOutside(event:Event) {
  const target=event.target;
  if(listMenuTrigger&&target instanceof Node&&!listMenuTrigger.contains(target)&&!listMenu.contains(target))closeListMenu();
}

function hideQuoteAction() {
  selectedQuote='';
  quoteAction.hidden=true;
}

function selectionBubble(node:Node) {
  const element=node instanceof Element?node:node.parentElement;
  if(element?.closest('button,a,summary,input,textarea,[aria-hidden=true]'))return;
  return element?.closest('.chat-turn > :is(.bubble-user,.bubble-assistant):not(.pending,.event-card)');
}

function updateQuoteAction() {
  quoteFrame=0;
  const selection=window.getSelection();
  if(!selection?.rangeCount||selection.isCollapsed||bottomSheet.open||busy||phoneVoice.state().phase!=='idle')return hideQuoteAction();
  const range=selection.getRangeAt(0);
  const bubble=selectionBubble(range.startContainer);
  const text=selection.toString().trim();
  if(!text||!bubble||!screen.contains(bubble)||bubble!==selectionBubble(range.endContainer))return hideQuoteAction();

  const viewport=window.visualViewport;
  const padding=8;
  const shell=root.getBoundingClientRect();
  const scroller=bubble.closest('.topic-content')?.getBoundingClientRect();
  const controls=screen.querySelector('.chat-controls')?.getBoundingClientRect();
  const left=Math.max(shell.left,viewport?.offsetLeft ?? 0)+padding;
  const right=Math.min(shell.right,(viewport?.offsetLeft ?? 0)+(viewport?.width ?? innerWidth))-padding;
  const top=Math.max(scroller?.top ?? 0,viewport?.offsetTop ?? 0)+padding;
  const bottom=Math.min(scroller?.bottom ?? Infinity,controls?.top ?? Infinity,
    (viewport?.offsetTop ?? 0)+(viewport?.height ?? innerHeight))-padding;
  const rects=Array.from(range.getClientRects()).filter(rect=>rect.width&&rect.bottom>top&&rect.top<bottom);
  if(!rects.length)return hideQuoteAction();

  quoteAction.hidden=false;
  const {offsetWidth:width,offsetHeight:height}=quoteAction;
  if(right-left<width||bottom-top<height)return hideQuoteAction();
  const first=rects[0],last=rects[rects.length-1];
  const above=first.top-height-padding,below=last.bottom+padding;
  const belowSelection=below+height<=bottom&&(above<top||matchMedia('(pointer: coarse)').matches);
  quoteAction.style.left=Math.min(right-width,Math.max(left,(belowSelection?last:first).left))+'px';
  quoteAction.style.top=Math.min(bottom-height,Math.max(top,belowSelection?below:above))+'px';
  selectedQuote=text;
}

function scheduleQuoteAction() {
  if(!quoteFrame)quoteFrame=requestAnimationFrame(updateQuoteAction);
}

document.addEventListener('selectionchange',scheduleQuoteAction);
quoteAction.addEventListener('pointerdown',event=>event.preventDefault());
quoteAction.addEventListener('click',()=>{
  const text=selectedQuote;
  if(!text)return;
  if(text.length>maxAttachmentLength) {
    error='Select up to '+maxAttachmentLength.toLocaleString('en')+' characters to quote.';
    renderFeedback();
    return;
  }
  if(!attachToAsk({kind:'quote',text}))return;
  window.getSelection()?.removeAllRanges();
  const field=screen.querySelector<HTMLTextAreaElement>('#chat-message');
  field?.focus({preventScroll:true});
  field?.setSelectionRange(field.value.length,field.value.length);
});

document.addEventListener('click',dismissListMenuOutside);
document.addEventListener('focusin',dismissListMenuOutside);
const handleViewportChange=()=>{
  closeListMenu();
  positionFeedback();
  scheduleQuoteAction();
};
document.addEventListener('scroll',handleViewportChange,{capture:true,passive:true});
window.addEventListener('resize',handleViewportChange);
root.addEventListener('pointerdown',event=>{
  const target=event.target as Element;
  const mic=target.closest<HTMLButtonElement>('button[data-action="voice-start"]');
  if(mic?.form&&!mic.disabled&&event.isPrimary&&event.button===0&&!heldDictation) {
    event.preventDefault();
    closeListMenu();
    tabRevision++;
    const hold:HeldDictation={pointerId:event.pointerId,start:{x:event.clientX,y:event.clientY},
      bounds:mic.form.getBoundingClientRect(),zone:'hold',cancelProgress:0,started:false};
    heldDictation=hold;
    try {root.setPointerCapture(event.pointerId);} catch { /* Window listeners still track the gesture. */ }
    hold.timer=window.setTimeout(()=>{
      hold.timer=undefined;
      beginHeldDictation(hold);
    },160);
    syncComposer();
    return;
  }
  if(topic&&document.activeElement?.id==='chat-message'&&target.closest('.chat-suggestions button'))
    event.preventDefault();
});
window.addEventListener('pointermove',updateDictationGesture);
window.addEventListener('pointerup',event=>{
  const hold=updateDictationGesture(event);
  if(!hold)return;
  clearHeldDictation();
  if(hold.zone==='cancel')cancelDictation();
  else if(phoneVoice.state().phase==='recording')phoneVoice.stop();
  else cancelDictation(hold.started?'Hold until recording starts.':'Hold to record. Swipe up to lock.');
});
const cancelHeldDictation=(event:PointerEvent)=>{
  if(heldDictation?.pointerId===event.pointerId)cancelDictation();
};
window.addEventListener('pointercancel',cancelHeldDictation);
root.addEventListener('lostpointercapture',cancelHeldDictation);
root.addEventListener('contextmenu',event=>{
  if(heldDictation||(event.target as Element).closest('[data-mode="microphone"]'))event.preventDefault();
});
root.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  if(listMenuTrigger) {event.preventDefault();closeListMenu(true);}
  else if(heldDictation||phoneVoice.state().phase!=='idle') {event.preventDefault();cancelDictation();}
  else if(!quoteAction.hidden) {window.getSelection()?.removeAllRanges();hideQuoteAction();}
});
bottomSheet.addEventListener('cancel',event=>{
  if(event.target!==bottomSheet)return;
  event.preventDefault();
  requestSheetClose();
});
bottomSheet.addEventListener('click',event=>{if(event.target===bottomSheet)requestSheetClose();});
bottomSheet.addEventListener('close',()=>{
  if(bottomSheet.open||!bottomSheet.querySelector('#setup-work-message'))return;
  bottomSheet.querySelector<HTMLDialogElement>('#work-discard')?.close();
  bottomSheet.replaceChildren();
  profileNote=profileNoteBase='';
  error='';
  cancelDictation();
  renderFeedback();
});

root.addEventListener('click',event=>{
  const pairingAnchor=(event.target as HTMLElement).closest<HTMLAnchorElement>('a[data-pair-launch]');
  if(pairingAnchor&&plugin) {
    if(!activeInvitation(pluginPairing))event.preventDefault();
    if(bottomSheet.open)bottomSheet.close();
    plugin.pairing('pair');
    return;
  }
  const anchor=(event.target as HTMLElement).closest<HTMLAnchorElement>('a[data-external]');
  if(anchor&&listMenu.contains(anchor))closeListMenu();
  if (anchor && telegram?.initData && telegram.openLink && safeHref(anchor.href)) {
    event.preventDefault();
    telegram.openLink(anchor.href);
    return;
  }
  const button=(event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!button) return;
  const {action:kind,id=''}=button.dataset;
  if(kind==='confirm-invitation'&&incomingTicket&&!plugin) {
    void operation('Linking glasses…',()=>confirmGlasses({link_token:incomingTicket}));return;
  }
  if(kind==='list-actions') {toggleListMenu(button);return;}
  if(kind==='attachment-remove') {chatAttachments.splice(Number(id),1);render();return;}
  if(kind==='attachment-open') {
    const item=chatAttachments[Number(id)];
    if(item)showBottomSheet(attachmentLabel(item.kind),'<div class="attachment-preview"><p>'+e(item.text)+'</p></div>',topicRef?JSON.stringify(topicRef):'');
    return;
  }
  if(kind==='brief-attach'&&topic?.thread_id&&topic.brief) {
    const answer=topic.brief.answer;
    const source=id==='conversation'?(topicPersonal.conversation||answer.conversation):id==='why'?currentTopicWhy(topic):
      id==='overview'?(topicOverview(topic)||answer.detail):id.startsWith('fact:')?(answer.facts?.[Number(id.slice(5))]?.text):undefined;
    const attachmentKind=id.startsWith('fact:')?'fact':id as ChatAttachment['kind'];
    const attachmentId=id.startsWith('fact:')?id.slice(5):undefined;
    if(source)attachToAsk({kind:attachmentKind,text:source,id:attachmentId});
    return;
  }
  if(kind==='brief-attach-note'&&topic?.thread_id) {
    const note=topicPersonal.notes.find(item=>item.id===id);
    if(note)attachToAsk({kind:'note',id,text:note.text});
    return;
  }
  if(kind==='brief-mark'&&topic?.thread_id) {
    void updateBriefPersonal({action:'mark',marked:!topicPersonal.marked});return;
  }
  if(kind==='brief-add-note'&&topic?.thread_id) {
    topicEditingNote=undefined;topicNoteText='';topicNoteOpen=true;render();
    screen.querySelector<HTMLTextAreaElement>('#topic-note-input')?.focus();
    return;
  }
  if(kind==='brief-note-cancel') {topicNoteOpen=false;topicEditingNote=undefined;topicNoteText='';render();return;}
  if(kind==='brief-edit-note'&&topic?.thread_id) {
    const note=topicPersonal.notes.find(item=>item.id===id);
    if(note) {
      topicEditingNote=id;topicNoteText=note.text;topicNoteOpen=true;render();
      screen.querySelector<HTMLTextAreaElement>('#topic-note-input')?.focus();
    }
    return;
  }
  if(kind==='brief-remove-note'&&topic?.thread_id) {
    void updateBriefPersonal({action:'remove_note',note_id:id});return;
  }
  if(kind==='topic-proposal'&&topic?.thread_id) {
    const [turnId,decision]=id.split('|');
    const turn=turns.find(item=>item.id===turnId);
    if(!turn?.topic_proposal)return;
    void updateBriefPersonal({action:'confirm',job_id:turnId,approved:decision==='approve',version:turn.topic_proposal.version},change=>{
      turn.topic_proposal={...turn.topic_proposal!,resolved:true};
      turn.topic_change=change;
    });
    return;
  }
  if(kind==='topic-details'&&topic?.brief&&topicRef) {
    closeListMenu(true);
    const {brief}=topic;
    const starter=topicPersonal.conversation||brief.answer.conversation;
    showBottomSheet('Details & sources','<div class="topic-details">'+briefFacts(brief,true)+
      (starter?'<div class="talk"><strong>Conversation starter</strong><p>'+e(starter)+'</p></div>':'')+'</div>',JSON.stringify(topicRef));
    const sources=bottomSheet.querySelector<HTMLDetailsElement>('.chat-sources');
    if(sources)sources.open=true;
    return;
  }
  closeListMenu();
  if(kind==='tab') {
    const destination=tabs.find(item=>item.id===id);
    if(destination)void selectTab(destination.id);
    return;
  }
  tabRevision++;
  if(kind==='voice-start') {
    if(event.detail===0&&!heldDictation&&phoneVoice.state().phase==='idle') {
      voiceLocked=true;
      voiceHint='';
      void phoneVoice.start();
    }
    return;
  }
  if(kind==='voice-stop') {phoneVoice.stop();return;}
  if(kind==='voice-cancel') {cancelDictation();return;}
  if(kind==='setup-next') {void operation('Loading…',async()=>{if(setupStep==='profile')await advanceSetup('goal');else await advanceSetup('profile');});return;}
  if(kind==='setup-luma') {openSourceSheet('add');return;}
  if(kind==='luma-account') { void operation('Opening Luma…',async()=>{
    const auth=await request<{authorization_url:string}>('/connections/luma/start','POST',{return_to:setup?'onboarding':'settings'});
    openProvider(auth.authorization_url,'https://luma.com','luma-account');
  });return; }
  if(kind==='skip-setup-goal'&&setupStep==='goal') {
    cancelDictation();
    void operation('Saving…',async()=>{
      await advanceSetup('done');
      profileNoteOpen=false;
      profileNote=profileNoteBase=suggestedGoal='';
    });
    return;
  }
  if(kind==='finish-setup') {
    cancelDictation();
    void operation('Saving…',async()=>{
      if(setupStep==='profile') await advanceSetup('goal');
      else {
        await saveSetupNote();
        await advanceSetup('done');
      }
    });
    return;
  }
  if(kind==='setup-note') {
    if(setupStep==='profile') {openWorkDescription();return;}
    if(!profileNoteOpen) {
      profileNote=profileNoteBase='';
      profileNoteOpen=true;
      render();
      screen.querySelector<HTMLTextAreaElement>('#setup-goal-message')?.focus({preventScroll:true});
    }
    return;
  }
  if(kind==='profile-description-update'&&setup&&setupStep==='profile') {
    void operation(updatingProfileDescription,async()=>{
      const {description}=await request<{description:string}>('/profile/description','POST',{language:navigator.language});
      if(setup&&setupStep==='profile')openWorkDescription(description);
    });
    return;
  }
  if(kind==='setup-goal') {
    cancelDictation();
    profileNoteOpen=false;
    profileNote=profileNoteBase='';
    suggestedGoal=id;
    render();
    screen.querySelector<HTMLButtonElement>('.goal-choice[aria-pressed="true"]')?.focus({preventScroll:true});
    return;
  }
  if(kind==='profile-source'&&(id==='github'||id==='linkedin'||id==='website')) {
    openProfileSourceSheet(id);
    return;
  }
  if(kind==='website-description') {
    if(setup&&setupStep==='profile')openWorkDescription();
    else {
      bottomSheet.close();
      const field=screen.querySelector<HTMLTextAreaElement>('#settings_profile textarea[name="about"]');
      field?.scrollIntoView({block:'center'});
      field?.focus({preventScroll:true});
    }
    return;
  }
  if(kind==='profile-paste') {
    const field=bottomSheet.querySelector<HTMLInputElement>('#profile-source-url');
    if(!field)return;
    field.focus();
    void (async()=>{
      try {
        const clipboard=await navigator.clipboard?.readText();
        if(clipboard&&field.isConnected&&!field.disabled) {
          field.value=clipboard.trim().slice(0,field.maxLength);
          field.dispatchEvent(new Event('input',{bubbles:true}));
        }
      } catch {}
    })();
    return;
  }
  if(kind==='memory-edit') {
    const item=profileMemory.find(x=>x.id===id); if(!item)return;
    showBottomSheet('Edit profile memory',form('memory-edit-submit','<input type="hidden" name="id" value="'+e(id)+'"><label>Memory<textarea name="text" maxlength="600" required>'+e(item.text)+'</textarea></label>','Save')+'<p class="bottom-sheet-status" role="status"></p>'); return;
  }
  if(kind==='memory-delete') {
    const q=bottomSheet.querySelector<HTMLInputElement>('[name="q"]')?.value??'';
    void operation('Removing…',async()=>{
      await request('/profile/memory/'+encodeURIComponent(id),'DELETE');
      notice='Memory removed.';await openMemorySheet(0,q);
    });return;
  }
  if(kind==='memory-open') { openMemorySheet(); return; }
  if(kind==='delete-account') { openDeleteAccountSheet(); return; }
  if(kind==='delete-account-submit') {
    if(busy)return;
    void operation('Deleting…',async()=>{
      const result=await request<{restart_token?:string}>('/account','DELETE',{confirm:true});
      cancelDictation();
      loseSession();
      if(plugin)plugin.resetAccount();
      else if(result.restart_token)sessionStorage.setItem(restartKey,launchHash+':'+result.restart_token);
      try {localStorage.removeItem(themeKey);} catch {}
      // Discard old drafts, cached pages and in-flight UI callbacks together.
      window.location.reload();
    });
    return;
  }
  if(kind==='memory-more'&&profileMemoryNext!==null) { const q=bottomSheet.querySelector<HTMLInputElement>('[name="q"]')?.value||''; openMemorySheet(profileMemoryNext,q); return; }
  if(kind==='source-refresh'){
    const row=button.closest('.profile-source-entry');
    void operation('Refreshing…',async()=>{
      const source=profileSetup?.sources.find(s=>s.id===id);
      if(!source||source.provider==='linkedin_archive')return;
      const content=bottomSheet.firstElementChild;
      button.setAttribute('aria-busy','true');
      try {
        const result=await request<{status:string}>('/profile/sources/'+encodeURIComponent(id)+'/refresh','POST');
        await refresh();
        const sameSheet=bottomSheet.open&&bottomSheet.firstElementChild===content;
        if(sameSheet)redrawProfileSourceSheet(source.provider);
        if(result.status!=='error')notice=result.status==='ok'?'Source updated.':'Refresh already in progress.';
        else if(!sameSheet)error=sourceRefreshError(source);
      } finally {button.removeAttribute('aria-busy');}
    },message=>setSourceError(row,message));return;
  }
  if(kind==='project-remove') {
    const source=profileSetup?.sources.find(item=>item.id===id);
    const name=button.dataset.projectName, url=button.dataset.projectUrl;
    if(!source||name===undefined||url===undefined||busy)return;
    const content=bottomSheet.firstElementChild;
    void operation('Removing…',async()=>{
      await request('/profile/sources/'+encodeURIComponent(id)+'/projects','DELETE',{name,url});
      await refresh();
      const provider=source.provider==='linkedin_archive'?'linkedin':source.provider;
      if(bottomSheet.open&&bottomSheet.firstElementChild===content) {
        redrawProfileSourceSheet(provider);
        bottomSheet.querySelector<HTMLDetailsElement>('details[data-project-list="'+CSS.escape(id)+'"]')?.setAttribute('open','');
      }
      notice=source.provider==='linkedin_archive'?'Project excluded. Reimport the archive to restore it.':'Project excluded. Refresh the source to restore it.';
    },message=>setSourceError(button.closest('.profile-source-entry'),message));
    return;
  }
  if(kind==='github-private'||kind==='github-install-return') {
    void operation('Loading…',()=>openPrivateRepos(id));return;
  }
  if(kind==='github-install'&&githubPrivate) {
    const login=button.closest<HTMLElement>('[data-private-login]')?.dataset.privateLogin;
    const url=safeHref(githubPrivate.install_url);
    if(!login||!url||new URL(url).origin!=='https://github.com')return;
    button.dataset.action='github-install-return';button.dataset.id=login;button.textContent='Done on GitHub';
    if(telegram?.openLink)telegram.openLink(url);else window.open(url,'_blank','noopener,noreferrer');
    return;
  }
  if(kind==='github-private-connect') { void operation('Connecting…',async()=>{const result=await request<{authorization_url:string}>('/profile/github-private/connect','POST',{login:id});openProvider(result.authorization_url,'https://github.com','github-private');}); return; }
  if(kind==='github-private-disconnect') { void operation('Disconnecting…',async()=>{await request('/profile/github-private/connect','DELETE');githubPrivate=undefined;await refresh();openGithubSheet();notice='Private GitHub disconnected.';}); return; }
  if(kind==='github-private-save') { void operation('Saving…',async()=>{const ids=[...bottomSheet.querySelectorAll<HTMLInputElement>('[data-private-repo]:checked')].map(x=>Number(x.dataset.privateRepo));githubPrivate=await request<GithubPrivateRepos>('/profile/github-private/repos','POST',{ids,allow_readme:true});await refresh();bottomSheet.close();notice='Private repository selection saved.';render();}); return; }
  if(kind==='source-add'||kind==='source-events') {openSourceSheet(kind==='source-add'?'add':'events');return;}
  if(kind==='sheet-close') {requestSheetClose();return;}
  if(kind==='work-keep-editing'||kind==='work-discard') {
    const confirmation=bottomSheet.querySelector<HTMLDialogElement>('#work-discard');
    if(!confirmation?.open)return;
    confirmation.close();
    if(kind==='work-discard')bottomSheet.close();
    return;
  }
  if(kind==='source-mode'&&(id==='luma'||id==='file')) {setSourceMode(id);syncBottomSheet();renderFeedback();return;}
  if(kind==='source-event') {
    const event=homeEvents.find(item=>item.url===id);
    const name=event?.title ?? id.replace(/^https:\/\//,'');
    void openTopic({kind:'event',event_id:event?.event_id,url:id},tab,{topic:{kind:'event',title:name,source:'Luma',url:id,
      starts_at:event?.starts_at,city:event?.city,timezone:event?.timezone}});
    return;
  }
  if(plugin) {
    if(kind==='plugin-retry') { ready=false;error='';render();void boot();return; }
    if(kind==='plugin-pair'||kind==='plugin-transfer'||kind==='plugin-keep') {
      if(bottomSheet.open)bottomSheet.close();
      plugin.pairing(kind==='plugin-pair'?'pair':kind==='plugin-transfer'?'transfer':'keep');return;
    }
  }
  if(kind==='topic-back') {
    const scroll=leaveTopic();notice='';error='';render();
    if(scroll!==undefined)window.scrollTo(0,scroll);
    if(topic&&topicRef&&topicLoading)void loadTopic(topicRef);
    else {
      const overview=topic?.overview;
      if(overview&&['queued','running'].includes(overview.state))void watchTopicOverview(overview.job_id,topicRevision);
      if(topic)presentTopicBrief();
      if((topic||tab==='home')&&chatId)void pollChat(chatId);
    }
    return;
  }
  if(kind==='topic-mode'&&(id==='brief'||id==='ask')&&topic&&topicMode!==id) {
    rememberTopicReading();
    if(id==='brief')cancelDictation();
    topicMode=id;
    render();
    screen.querySelector<HTMLButtonElement>('[data-action="topic-mode"][data-id="'+id+'"]')?.focus({preventScroll:true});
    return;
  }
  if(kind==='topic-expand'&&(id==='meetings'||id==='talks')) {
    const expanded=!topicExpanded.has(id);
    if(expanded)topicExpanded.add(id);
    else topicExpanded.delete(id);
    button.setAttribute('aria-expanded',String(expanded));
    button.textContent=expanded?'Show less':'See all '+topicRecommendations()[id].length;
    screen.querySelector('#topic-'+id)?.classList.toggle('recommendation-preview',!expanded);
    return;
  }
  if(kind==='topic-recommendation'&&topic?.brief) {
    const [group,key]=id.split(':');
    if(group!=='meetings'&&group!=='talks')return;
    const index=Number(key);
    const item=topicRecommendations()[group][index];
    if(!item)return;
    const ref:TopicRef=item.brief_id?{kind:'brief',brief_id:item.brief_id}:
      {kind:'recommendation',brief_id:topic.brief.id,group,index};
    const type=group==='talks'?'talk':'person';
    void openTopic(ref,tab,{topic:{kind:type,title:item.title,source:item.subtitle}},{note:item.detail});
    return;
  }
  if(kind==='chat-person') {
    const brief=turns.flatMap(turn=>turn.brief?.answer.people ?? []).find(person=>person.brief_id===id);
    if(brief)void openTopic({kind:'brief',brief_id:id},tab,{topic:{kind:'person',title:brief.name,source:brief.organization}});
    return;
  }
  if(kind==='topic-suggestion') {putChatDraft(id);return;}
  if(kind==='retry-chat') {
    const turn=turns.find(item=>item.id===id);
    if(turn)void sendChat(turn.question);
    return;
  }
  if(kind==='topic-retry'&&topicRef) {void loadTopic(topicRef,true);return;}
  if(kind==='new-chat'&&!sending) {resetChat();render();void loadHomeContext().then(render);return;}
  if(kind==='home-suggestion') {
    const {suggestions}=homeContext();
    const item=suggestions.find(value=>value.id===id);
    if(item)putChatDraft(item.draft.text,item.draft.context);
    return;
  }
  if(kind==='profile-starter') {
    const draft=profileStarter();
    if(draft)putChatDraft(draft.text,draft.context,true,draft.eventTitle);
    return;
  }
  if(kind==='home-event') {
    const item=homeContext().upcoming.find(value=>value.id===id);
    if(item) {
      const ref:TopicRef=item.kind==='calendar'?{kind:'meeting',meeting_id:item.id.slice('meeting:'.length)}:
        {kind:'event',event_id:item.draft.context?.event_id,url:item.eventUrl};
      void openTopic(ref,tab,{topic:{kind:ref.kind,title:item.title,starts_at:item.startsAt,source:item.source,
        url:item.eventUrl,city:item.detail,timezone:item.timeZone}});
    }
    return;
  }
  if(kind==='chat-card'||kind==='open-brief'||kind==='history'||kind==='card') {
    if(kind==='chat-card') {
      const brief=turns.find(item=>item.brief?.id===id)?.brief;
      if(brief)void showBrief(brief,chatId);
      else {
        const event=turns.flatMap(turn=>turn.brief?.answer.events ?? []).find(item=>item.brief_id===id);
        if(event)void openTopic({kind:'brief',brief_id:id},tab,{topic:eventTopicSummary(event)});
      }
    } else if(kind==='card') {
      const brief=bookmarks.find(item=>item.id===id)?.brief;
      if(brief)void showBrief(brief,brief.thread_id,'cards');
    } else {
      const entry=history.find(item=>item.thread_id===id);
      if(entry) {
        const provisionalKind=historyKind(entry);
        const ref:TopicRef={kind:'thread',thread_id:entry.thread_id,brief_id:entry.brief.id};
        void openTopic(ref,'history',{brief:entry.brief,
          topic:{kind:provisionalKind==='question'?'brief':provisionalKind,title:entry.title}},undefined,true,
          kind==='history'?'ask':'brief');
      }
    }
    return;
  }
  if(kind==='chat-choice') {
    const [turn,candidate]=id.split('|');
    const choice=turns.find(row=>row.id===turn)?.brief?.answer.candidates?.find(row=>row.id===candidate);
    if(choice) void sendChat([choice.name,choice.organization].filter(Boolean).join(' at '));
    return;
  }
  if(kind==='chat-event-choice') {
    const [turnId,index]=id.split('|');
    const turn=turns.find(row=>row.id===turnId);
    const selected=turn?.brief?.answer.event_choices?.[Number(index)];
    if(turn&&selected)void sendChat(turn.question.slice(0,799-selected.url.length).trimEnd()+' '+selected.url);
    return;
  }
  void operation('Loading…',async()=>{
    if (kind==='luma-sync') {
      await request('/connections/'+encodeURIComponent(id)+'/sync','POST');
      providerReturn={provider:'luma-account',expiresAt:Date.now()+120_000,previousGithub:''};
      await refresh();scheduleProviderRefresh();
    } else if (kind==='calendar') {
      const auth=await request<{authorization_url:string}>(setup?'/calendar/connect?stay=1':'/calendar/connect');
      openProvider(auth.authorization_url,'https://accounts.google.com','calendar');
    } else if(kind==='profile-github') {
      const auth=await request<{authorization_url:string}>('/profile/github/connect','POST');
      openProvider(auth.authorization_url,'https://github.com','github');
    } else if(kind==='profile-remove') {
      const source=profileSetup?.sources.find(item=>item.id===id);
      const content=bottomSheet.firstElementChild;
      await request('/profile/sources/'+encodeURIComponent(id),'DELETE');
      await refresh();
      if(source&&bottomSheet.open&&bottomSheet.firstElementChild===content) {
        redrawProfileSourceSheet(source.provider==='linkedin_archive'?'linkedin':source.provider);
      }
      notice='Source removed.';
    } else if (kind==='disconnect') {
      await request('/connections/'+encodeURIComponent(id),'DELETE');
      await Promise.all([refresh(),loadHomeContext()]);notice='Source disconnected.';
    } else if (kind==='demo') await runStarted(await request<Started>('/demo','POST',{goal:'Show the programme',client_request_id:crypto.randomUUID()}));
    else if(kind==='earlier-chat'&&chatId) await loadChat(chatId,true);
    else if (kind==='more-cards') await loadCards(true);
    else if (kind==='more-history') await loadHistory(true);
    else if (kind==='copy-event-name'||kind==='copy-question') {
      const text=kind==='copy-event-name'?homeContext().upcoming.find(item=>item.id===id)?.title:history.find(item=>item.thread_id===id)?.question;
      if(text) {
        if(!navigator.clipboard)throw new Error('Clipboard is unavailable here.');
        await navigator.clipboard.writeText(text);
        notice=kind==='copy-event-name'?'Event name copied.':'Question copied.';
      }
    }
    else if (kind==='save') {
      await workflow.saveCard(id);await loadCards();notice='Brief saved.';
    } else if (kind==='pin'||kind==='event-upcoming') {
      const item=bookmarks.find(row=>row.id===id) ?? [...eventBookmarks.values()].find(row=>row.id===id);
      if(item) {
        const change=kind==='pin'?{pinned:!item.pinned}:{upcoming:!item.upcoming};
        try {await request('/bookmarks/'+item.id,'PATCH',change,{'if-match':'"'+item.version+'"'});}
        catch(err) {
          if(err instanceof BeforehiError&&(err.status===412||err.status===404))await Promise.all([loadCards(),loadHomeContext()]);
          throw err;
        }
        await Promise.all([loadCards(),kind==='event-upcoming'?loadHomeContext():undefined]);
        notice=kind==='pin'?(item.pinned?'Brief unpinned.':'Brief pinned.'):
          (item.upcoming?'Removed from Upcoming.':'Added to Upcoming.');
      }
    } else if (kind==='remove-card') {
      await request('/bookmarks/'+id,'DELETE');
      await Promise.all([loadCards(),loadHomeContext()]);notice='Removed from Saved.';
    }
    else if (kind==='clear-history' && window.confirm('Delete all question history? Saved briefs will stay.')) {
      await request('/history','DELETE');resetChat();homeHistory=[];
      await Promise.all([loadHistory(),loadHomeContext()]);notice='History deleted.';
    } else if ((kind==='transfer'||kind==='keep-separate') && pairing?.snapshot) {
      const revision=pairing.snapshot.revision;
      const result=await request<Pairing>('/pairings/'+id+'/legacy-choice','POST',{choice:kind==='transfer'?'transfer_all':'keep_separate',
        revision});
      pairing=result.snapshot?result:undefined;
      if(result.status==='waiting_for_other_device')watchPairing(id,revision);
      notice=result.status==='linked'?'Glasses linked.':result.status==='cancelled'?'Kept separate.':'Confirm on your glasses to finish.';
      await refresh();
    }
  },kind==='profile-remove'?message=>setSourceError(button.closest('.profile-source-entry'),message):undefined);
});

const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
function updateTheme() {
  const webApp = telegram?.initData ? telegram : undefined;
  applyTheme(document.documentElement,telegram?.themeParams,webApp,systemTheme.matches ? 'dark' : 'light',themeMode);
}
updateTheme();
systemTheme.addEventListener('change',updateTheme);
telegram?.onEvent?.('themeChanged',updateTheme);
telegram?.onEvent?.('settingsButtonClicked',()=>{if(signed&&!setup)void selectTab('settings');});
telegram?.ready();
telegram?.expand();

const viewport = window.visualViewport;
const mobileViewport=navigator.maxTouchPoints>0||telegram?.platform==='ios'||telegram?.platform==='android';
let restingViewportHeight=window.innerHeight;
let viewportWidth=window.innerWidth;
let keyboardOpen=false;
let viewportFrame=0;
let welcomeMotion:Animation|undefined;
function updateViewport() {
  viewportFrame=0;
  const layoutHeight=window.innerHeight;
  const field=document.activeElement;
  const editing=field instanceof HTMLTextAreaElement||field instanceof HTMLInputElement
    &&['text','search','email','tel','url','password','number'].includes(field.type);
  if(viewportWidth!==window.innerWidth) {
    viewportWidth=window.innerWidth;
    restingViewportHeight=layoutHeight;
    const description=bottomSheet.open&&bottomSheet.querySelector<HTMLTextAreaElement>('[data-work-description] textarea');
    if(description)fitWorkDescription(description);
  }
  const {open,height,bottom}=keyboardLayout(mobileViewport?restingViewportHeight:layoutHeight,layoutHeight,viewport,
    keyboardOpen||editing&&!field.disabled&&!field.readOnly);
  const welcome=open!==keyboardOpen&&!reducedMotion.matches?screen.querySelector<HTMLElement>('.chat-welcome'):null;
  const welcomeTop=welcome?.getBoundingClientRect().top;
  const html=document.documentElement;
  html.style.setProperty('--viewport-bottom',bottom+'px');
  if(open)html.style.setProperty('--keyboard-viewport-height',height+'px');
  html.toggleAttribute('data-keyboard-open',open);
  if(welcome&&welcomeTop!==undefined) {
    // Keep the title at its current position while the keyboard changes the shell height.
    welcomeMotion?.cancel();
    const offset=welcomeTop-welcome.getBoundingClientRect().top;
    if(Math.abs(offset)>1)welcomeMotion=welcome.animate?.(
      [{transform:`translateY(${offset}px)`},{transform:'none'}],{...navigationMotion,duration:240});
  }
  if(open&&!keyboardOpen) {
    const feed=keyboardChatFeed();
    if(feed)feed.scrollTop=feed.scrollHeight;
  }
  keyboardOpen=open;
  restingViewportHeight=!open&&!editing?layoutHeight:Math.max(restingViewportHeight,layoutHeight);
  if(!quoteAction.hidden)scheduleQuoteAction();
}
function scheduleViewportUpdate() {
  if(!viewportFrame)viewportFrame=requestAnimationFrame(updateViewport);
}
viewport?.addEventListener('resize',scheduleViewportUpdate);
viewport?.addEventListener('scroll',scheduleViewportUpdate);
window.addEventListener('resize',scheduleViewportUpdate);
document.addEventListener('focusin',scheduleViewportUpdate);
document.addEventListener('focusout',scheduleViewportUpdate);
updateViewport();

document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden')cancelDictation();
  if(document.visibilityState==='visible')void refreshAfterProvider();
});
window.addEventListener('focus',()=>{if(providerReturn||bottomSheet.open&&bottomSheet.querySelector('[data-action="github-install-return"]'))void refreshAfterProvider();});
window.addEventListener('pagehide',()=>cancelDictation());

async function followGlasses(route:GlassesRoute) {
  const revision=++tabRevision;
  try {
    if(route.kind==='error') {error=route.message;render();return;}
    if(route.kind==='link') {
      const anchor=link(route.label,route.url);
      if(anchor)showBottomSheet('From your glasses',anchor);
      return;
    }
    if(route.kind==='pairing') {
      leaveTopic(true);stopChatWatch();tab='settings';pluginPairing=route.pairing;render();
      document.getElementById('settings_glasses')?.scrollIntoView({block:'start'});return;
    }
    if(route.kind==='home') {
      pluginPairing=undefined;
      const session=await request<{linked:boolean}>('/session');
      if(revision!==tabRevision)return;
      if(session.linked!==pluginLinked) {
        resetChat();topicDrafts.clear();history=[];historyCursor=null;bookmarks=[];bookCursor=null;eventBookmarks.clear();
        homeEvents=[];homeHistory=[];tabLoadedAt={};tab='home';pluginPairing=undefined;
        await Promise.all([refresh(),loadCards(),loadHomeContext()]);
        if(revision!==tabRevision)return;
        notice=session.linked?'Telegram linked.':'';render();
      } else await selectTab('home');
    } else if(route.kind==='saved') {
      delete tabLoadedAt.cards;
      if(tab==='cards'&&!topic) {await loadCards(false,()=>revision===tabRevision);if(revision===tabRevision)render();}
      else await selectTab('cards');
    } else if(route.kind==='brief') {
      if(route.threadId&&topic?.thread_id===route.threadId) {
        if(!sending) {await loadChat(route.threadId);if(revision===tabRevision)render();}
      } else await showBrief(route.brief,route.threadId,tab,undefined,false);
    }
  } catch(err) {
    if(revision!==tabRevision)return;
    if(err instanceof BeforehiError&&err.status===401)loseSession();
    error=err instanceof Error?err.message:'Could not open the glasses view.';render();
  }
}

async function boot() {
  try {
    if(!plugin) {
      if(!telegram?.initData)return;
      const restart=sessionStorage.getItem(restartKey);
      if(restart?.startsWith(launchHash+':')) {
        pendingRestart=restart.slice(launchHash.length+1);
        signed=true;
        setup=true;
        notice='Your account was deleted.';
        return;
      }
      if(restart)sessionStorage.removeItem(restartKey);
      token=sessionStorage.getItem(sessionKey)??'';
      if(incomingTicket&&sessionStorage.getItem(pairAuthKey)!==JSON.stringify([launchHash,token.slice(-12)]))token='';
      if(token) {
        try {if ((await request<{channel:string}>('/session')).channel!=='telegram')token='';}
        catch {token='';}
      }
      if(!token) {
        token=(await request<{token:string}>('/auth/telegram','POST',{initData:telegram.initData})).token;
        sessionStorage.setItem(sessionKey,token);
        sessionStorage.setItem(pairAuthKey,JSON.stringify([launchHash,token.slice(-12)]));
      }
    }
    signed=true;
    await Promise.all([refresh(),loadCards(),loadHomeContext()]);
    if(currentConnection('luma_account')?.sync_status==='syncing'&&!providerReturn) {
      providerReturn={provider:'luma-account',expiresAt:Date.now()+120_000,previousGithub:''};
      scheduleProviderRefresh();
    }
    if(incomingTicket&&!plugin) {
      setup=false;tab='settings';ready=true;render();showPairingPrompt();return;
    }
    setup=Boolean(profileSetup&&profileSetup.step!=='done');
    setupStep=profileSetup&&profileSetup.step!=='done'?profileSetup.step:'calendar';
    const setting=new URLSearchParams(telegram?.initData).get('start_param');
    const activeChat=!setup?sessionStorage.getItem(activeChatKey):null;
    if(activeChat) {
      try {await loadChat(activeChat);}
      catch(err) {
        if(!(err instanceof BeforehiError)||err.status!==404)throw err;
        sessionStorage.removeItem(activeChatKey);
      }
    }
    if(!chatId&&!setup) {
      const recent=await workflow.loadRecentChat();
      if(recent.thread_id)await loadChat(recent.thread_id,false,true);
      else firstWelcome=true;
    }
    const saved=new URLSearchParams(location.search).get('saved');
    const matching=saved && bookmarks.find(item=>item.id===saved);
    if(!plugin&&isSettingsSection(setting)) {
      setup=false;tab='settings';
      requestAnimationFrame(()=>document.getElementById(setting)?.scrollIntoView({block:'start'}));
    } else if(matching) {setup=false;await showBrief(matching.brief,matching.brief.thread_id,'cards');}
  } catch (err) {if(plugin)signed=false;error=err instanceof Error?err.message:'Could not sign in.';}
  finally {ready=true;render();}
  if(plugin&&signed)plugin.observeGlasses(route=>void followGlasses(route));
}
render();
void boot();

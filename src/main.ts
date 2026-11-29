import conferenceStyles from './style.css?inline';
import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk';
import { connectHud } from './hud';
import { LocalConferenceRepository } from './local-repository';
import { createRepository, HttpConferenceRepository } from './http-repository';
import { GlassesAssistant } from './glasses-assistant';
import type { GlassesAction } from './glasses-assistant';
import {registerPluginHost, type GlassesRoute} from './beforehi-plugin';
import { renderPhone } from './phone';
import { ConferenceSession, type SearchCheckpoint } from './session';
import { readTabState, writeTabState } from './tab-storage';
import type { ConferenceRepository } from './domain';
import type { Act } from './view';

const root = document.querySelector<HTMLElement>('#app')!;
const repository:ConferenceRepository = createRepository() ?? new LocalConferenceRepository();
const searchKey = 'network:pending-search:' + (import.meta.env.VITE_API_BASE_URL ?? '');
const checkpoint: SearchCheckpoint = {
  read() {
    try {
      const state = JSON.parse(readTabState(searchKey) ?? 'null');
      if (typeof state?.id === 'string' && typeof state?.text === 'string') return state;
    } catch { /* An invalid checkpoint can be replaced by a new search. */ }
  },
  write(job) { writeTabState(searchKey, job ? JSON.stringify(job) : undefined); },
};
const session = new ConferenceSession(repository, draw, checkpoint);
const assistant=repository instanceof HttpConferenceRepository ? new GlassesAssistant(repository,draw,{
  available:()=>session.hasConferenceSearches(),
  open:()=>{directoryOpen=true;},
}) : undefined;
const act: Act = (action, id, value) => {
  if(action.startsWith('bh-')) void assistant?.act(action as GlassesAction,id,value);
  else void session.act(action, id, value);
};
let device = 'On phone';
let refreshHud: (() => void) | undefined;
const currentView = () => ({...session.view(device),beforehi:assistant?.snapshot()});
const directoryStyle=document.createElement('style');
directoryStyle.textContent=conferenceStyles;
directoryStyle.media=assistant?'not all':'all';
document.head.append(directoryStyle);
let directoryOpen=!assistant;
let glassesListener:((route:GlassesRoute)=>void)|undefined;
let lastGlassesRoute='';
let mirroredBrief='';

if(repository instanceof HttpConferenceRepository && assistant) {
  const http=repository, glasses=assistant;
  registerPluginHost({
    request:http.beforehi.bind(http),
    dictate:http.dictate.bind(http),
    observeGlasses(listener) {
      glassesListener=listener;
      const route=glasses.route();
      if(route && route.kind!=='home') {lastGlassesRoute='';publishGlassesRoute();}
    },
    presentBrief(brief,thread,saved) {
      mirroredBrief=brief.id;
      glasses.presentBrief(brief,thread,saved);
    },
    pairing(action) {void glasses.act('bh-select',action);},
    preparePairing() {return glasses.preparePairing();},
    resetAccount() {
      http.clearSession();
      checkpoint.write(undefined);
    },
  });
  void import('./mini');
}

function publishGlassesRoute() {
  const route=assistant?.route();
  if(!route&&!assistant?.snapshot().busy)lastGlassesRoute='';
  if(!route||!glassesListener)return;
  const key=JSON.stringify(route);
  if(lastGlassesRoute===key)return;
  lastGlassesRoute=key;
  if(route.kind==='brief'&&route.brief.id===mirroredBrief){mirroredBrief='';return;}
  mirroredBrief='';
  directoryOpen=false;
  glassesListener(route);
}

function phone() {
  publishGlassesRoute();
  const shared=document.getElementById('beforehi');
  if(shared)shared.hidden=directoryOpen;
  root.hidden=!directoryOpen;
  directoryStyle.media=directoryOpen?'all':'not all';
  if(!directoryOpen)return;
  renderPhone(root,currentView(),act);
  if(!assistant)return;
  const launch=document.createElement('button');
  launch.type='button';
  launch.textContent='‹ Back to BeforeHi';
  launch.className='quiet-button beforehi-launch';
  launch.addEventListener('click',()=>{directoryOpen=false;void assistant.act('bh-open');draw();});
  root.prepend(launch);
}

function draw(target?: 'hud') {
  if (target !== 'hud') phone();
  refreshHud?.();
}

void session.start();
void waitForEvenAppBridge().then(bridge => connectHud(bridge, currentView, act, status => {
  device = status;
  phone();
}, repository.transcribe?.bind(repository))).then(refresh => {
  refreshHud = refresh;
  refresh();
  if(assistant&&!assistant.snapshot().active&&!directoryOpen) {
    // Initialising the HUD must leave an open chat or onboarding step on the phone.
    lastGlassesRoute=JSON.stringify({kind:'home'});
    void assistant.act('bh-open');
  }
}).catch(error => {
  console.warn('Even Hub connection failed:', String(error));
  device = 'Glasses not connected';
  draw();
});

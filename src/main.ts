import './style.css';
import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk';
import { connectHud } from './hud';
import { LocalConferenceRepository } from './local-repository';
import { createRepository, HttpConferenceRepository } from './http-repository';
import { GlassesAssistant } from './glasses-assistant';
import type { GlassesAction } from './glasses-assistant';
import type { GlassesRoute } from './beforehi-plugin';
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
const assistant=repository instanceof HttpConferenceRepository ? new GlassesAssistant(repository,draw) : undefined;
const act: Act = (action, id, value) => {
  if(action.startsWith('bh-')) void assistant?.act(action as GlassesAction,id,value);
  else void session.act(action, id, value);
};
let device = 'On phone';
let refreshHud: (() => void) | undefined;
const currentView = () => ({...session.view(device),beforehi:assistant?.snapshot()});
let sharedFrame:HTMLIFrameElement|undefined;
let eventSearchOpen=false;
let glassesListener:((route:GlassesRoute)=>void)|undefined;
let lastGlassesRoute='';
let reflectingBrief=false;

if(repository instanceof HttpConferenceRepository && assistant) {
  const http=repository, glasses=assistant;
  const frame=document.createElement('iframe');
  sharedFrame=frame;
  frame.title='BeforeHi';
  frame.className='beforehi-webview';
  frame.allow='clipboard-write; microphone';
  root.hidden=true;
  window.beforeHiPluginHost=source=>{
    if(source!==frame.contentWindow)return;
    return {
      request:http.beforehi.bind(http),
      dictate:http.dictate.bind(http),
      observeGlasses(listener) {glassesListener=listener;lastGlassesRoute='';publishGlassesRoute();},
      presentBrief(brief,thread,saved) {
        reflectingBrief=true;
        try {glasses.presentBrief(brief,thread,saved);}
        finally {reflectingBrief=false;}
      },
      pairing(action) {void glasses.act('bh-select',action);},
      preparePairing() {return glasses.preparePairing();},
      openEventSearch() {eventSearchOpen=true;glasses.openEventSearch();},
    };
  };
  frame.src=new URL('./mini.html',document.baseURI).href;
  root.after(frame);
}

function publishGlassesRoute() {
  const route=assistant?.route();
  if(!route&&!assistant?.snapshot().busy)lastGlassesRoute='';
  if(!route||!glassesListener)return;
  const key=JSON.stringify(route);
  if(lastGlassesRoute===key)return;
  lastGlassesRoute=key;
  if(reflectingBrief)return;
  eventSearchOpen=false;
  glassesListener(route);
}

function phone() {
  publishGlassesRoute();
  if(sharedFrame) {
    sharedFrame.hidden=eventSearchOpen;
    root.hidden=!eventSearchOpen;
    if(!eventSearchOpen)return;
  }
  renderPhone(root,currentView(),act);
  if(!sharedFrame)return;
  const launch=document.createElement('button');
  launch.type='button';
  launch.textContent='‹ Back to BeforeHi';
  launch.className='quiet-button beforehi-launch';
  launch.addEventListener('click',()=>{eventSearchOpen=false;draw();});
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
  if(assistant&&!assistant.snapshot().active&&!eventSearchOpen)void assistant.act('bh-open');
}).catch(error => {
  console.warn('Even Hub connection failed:', String(error));
  device = 'Glasses not connected';
  draw();
});

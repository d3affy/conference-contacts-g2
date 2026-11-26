import './style.css';
import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk';
import { connectHud } from './hud';
import { LocalConferenceRepository } from './local-repository';
import { createRepository, HttpConferenceRepository } from './http-repository';
import { GlassesAssistant } from './glasses-assistant';
import type { GlassesAction } from './glasses-assistant';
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

function phone() {
  if(assistant?.snapshot().active) {assistant.render(root);return;}
  renderPhone(root,currentView(),act);
  if(!assistant) return;
  const launch=document.createElement('button');
  launch.type='button';
  launch.textContent='BeforeHi · meetings and Telegram';
  launch.className='quiet-button beforehi-launch';
  launch.addEventListener('click',()=>act('bh-open'));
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
}).catch(error => {
  console.warn('Even Hub connection failed:', String(error));
  device = 'Glasses not connected';
  draw();
});

import './style.css';
import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk';
import { connectHud } from './hud';
import { LocalConferenceRepository } from './local-repository';
import { createRepository } from './http-repository';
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
const act: Act = (action, id, value) => { void session.act(action, id, value); };
let device = 'On phone';
let refreshHud: (() => void) | undefined;
const currentView = () => session.view(device);

function draw(target?: 'hud') {
  if (target !== 'hud') renderPhone(root, currentView(), act);
  refreshHud?.();
}

void session.start();
void waitForEvenAppBridge().then(bridge => connectHud(bridge, currentView, act, status => {
  device = status;
  renderPhone(root, currentView(), act);
}, repository.transcribe?.bind(repository))).then(refresh => {
  refreshHud = refresh;
  refresh();
}).catch(error => {
  console.warn('Even Hub connection failed:', String(error));
  device = 'Glasses not connected';
  draw();
});

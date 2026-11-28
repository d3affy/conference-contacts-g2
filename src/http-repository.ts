import type { Attendee, Conference, ConferenceRepository, ConferenceResults, ContactState, SearchOptions, SearchStatus } from './domain';
import { BeforehiError, beforehiRequest,beforehiTranscribe } from './beforehi-client';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
type FetchLike = typeof fetch;

const emptyContact = (): ContactState => ({ saved: false, met: false, note: '', recipient: '' });

class HttpRequestError extends Error {
  constructor(readonly status: number) { super(`Request failed (${status})`); }
}

export class HttpConferenceRepository implements ConferenceRepository {
  readonly demo = false;
  private token?: string;
  private installing?: Promise<string>;
  constructor(private readonly baseUrl: string, private readonly fetcher: FetchLike = (input,init) => globalThis.fetch(input,init),
    private readonly storage: StorageLike = typeof localStorage === 'undefined' ? { getItem: () => null, setItem: () => {} } : localStorage) {}

  private originKey() { return `even-session-token/${this.baseUrl.replace(/\/+$/, '')}`; }
  clearSession() {
    this.token=undefined;
    this.storage.setItem(this.originKey(),'');
  }
  private async sessionToken() {
    if (this.token) return this.token;
    const cached = this.storage.getItem(this.originKey());
    if (cached) return (this.token = cached);
    this.installing ??= this.fetcher(`${this.baseUrl.replace(/\/+$/, '')}/sessions`, { method: 'POST' })
      .then(async response => { if (!response.ok) throw new Error(`Session install failed (${response.status})`); const data = await response.json(); if (!data?.token) throw new Error('Session token missing'); this.storage.setItem(this.originKey(), data.token); return this.token = data.token; }).finally(() => { this.installing = undefined; });
    return this.installing;
  }
  private async request(path: string, init: RequestInit = {}, renew = true):Promise<Response> {
    const token=await this.sessionToken();
    const headers = new Headers(init.headers); headers.set('Authorization', `Bearer ${token}`);
    const response = await this.fetcher(`${this.baseUrl.replace(/\/+$/, '')}${path}`, { ...init, headers });
    if (response.status===401 && renew) {
      if (this.token===token) {this.token=undefined;this.storage.setItem(this.originKey(),'');}
      return this.request(path,init,false);
    }
    if (!response.ok) throw new HttpRequestError(response.status);
    return response;
  }
  private async withBeforehiSession<T>(send:(token:string)=>Promise<T>,renew=true):Promise<T> {
    const token=await this.sessionToken();
    try {return await send(token);}
    catch(error) {
      if(!(error instanceof BeforehiError)||error.status!==401)throw error;
      if(this.token===token)this.clearSession();
      if(!renew)throw error;
      return this.withBeforehiSession(send,false);
    }
  }
  beforehi<T>(path:string,method='GET',data?:unknown,extra?:Record<string,string>):Promise<T> {
    const mayRenew=!(path==='/account'&&method==='DELETE');
    return this.withBeforehiSession(token=>beforehiRequest<T>(this.baseUrl,token,path,method,data,extra,this.fetcher),mayRenew);
  }
  dictate(wav:ArrayBuffer,signal:AbortSignal) {
    return this.withBeforehiSession(token=>beforehiTranscribe(this.baseUrl,token,wav,signal,this.fetcher));
  }
  async listConferences(): Promise<Conference[]> { return await (await this.request('/conferences')).json(); }
  async listAttendees(conferenceId: string, searchId?: string): Promise<Attendee[]> {
    return (await this.getResults(conferenceId, searchId)).attendees;
  }
  async getResults(conferenceId: string, searchId?: string): Promise<ConferenceResults> {
    const params = new URLSearchParams({ summary: '1' });
    if (searchId) params.set('search', searchId);
    const raw = await (await this.request(`/conferences/${encodeURIComponent(conferenceId)}/attendees?${params}`)).json();
    const rows = Array.isArray(raw) ? raw : raw?.attendees ?? raw?.people ?? [];
    const attendees = rows.map((row: any) => ({ person: row.person ?? row, savedOnly: row.savedOnly === true, contact: { ...emptyContact(), ...(row.contact ?? row.contactState ?? {}) } }));
    return { attendees, summary: raw?.summary };
  }
  async updateContact(conferenceId: string, personId: string, patch: Partial<ContactState>) {
    return await (await this.request(`/conferences/${encodeURIComponent(conferenceId)}/contacts/${encodeURIComponent(personId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })).json();
  }
  async getProfile(): Promise<string> { const data = await (await this.request('/profile')).json(); return typeof data?.text === 'string' ? data.text : ''; }
  async putProfile(text: string) { await this.request('/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }); }
  async transcribe(audio: Blob | ArrayBuffer) { return (await (await this.request('/transcriptions', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: audio as BodyInit })).json()).text as string; }
  async createSearch(text: string, options?: SearchOptions) {
    return await (await this.request('/searches', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, ...options }) })).json();
  }
  async getSearch(id: string): Promise<SearchStatus> {
    try { return await (await this.request(`/searches/${encodeURIComponent(id)}`)).json(); }
    catch (error) {
      if (error instanceof HttpRequestError && error.status === 404) {
        return { id, status: 'failed', stage: '', error: 'Search no longer available. Start a new search.' };
      }
      throw error;
    }
  }
  async cancelSearch(id:string) { await this.request('/searches/'+encodeURIComponent(id)+'/cancel',{method:'POST'}); }
  async chooseSearch(id: string, choiceId: string) { return await (await this.request(`/searches/${encodeURIComponent(id)}/choice`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: choiceId }) })).json(); }
}

export function createRepository(env: Record<string, string | undefined> = (import.meta as any).env ?? {}) {
  if (env.VITE_BEFOREHI_OFFLINE === '1') return null;
  return new HttpConferenceRepository(env.VITE_API_BASE_URL?.trim() || '/api');
}

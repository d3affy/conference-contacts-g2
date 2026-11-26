export type Source = { id:string; label:string; url:string; observed_at:string; excerpt?:string };
export type Brief = { id:string; subject:string; title:string; thread_id?:string; answer:{
  outcome:'supported'|'partial'|'ambiguous'|'unavailable'; hud:string; detail:string; evidence:Source[]; missing:string[];
  as_of?:string; contact?:{label:string;url:string}; conversation?:string;
  facts?:{text:string;evidence_id:string;kind:string;date?:string}[];
  candidates?:{id:string;name:string;organization:string;url?:string}[];
} };
export type Meeting = {id:string;title:string;starts_at:string;provider:string};
export type Connection = {id:string;provider:string;coverage:string};
export type Bookmark = {id:string;brief_id:string;pinned:boolean;version:number;brief:Brief};
export type History = {id:string;thread_id:string;question:string;created_at:string;channel:string;brief:Brief};
export type EventPerson = {brief_id:string;name:string;role:string;organization:string;attendance:string};
export type Job = {id:string;state:string;stage:string;result?:{
  brief?:Brief;thread_id?:string;people?:EventPerson[];coverage?:string;synthetic?:boolean;status?:string;
  runtime?:'codex'|'responses'|'local';requested_runtime?:'codex'|'responses';reason?:string;tools?:string[];fallback?:string;
}};
export type Choice = {candidate_id:string;label:string;qualifier:string};
export type Started = {job_id:string;thread_id?:string;resolution_id?:string;candidates?:Choice[]};
export type ChatTurn = {id:string;question:string;state:string;stage:string;runtime?:string;fallback?:string;brief?:Brief};
export type ChatThread = {thread_id:string;items:ChatTurn[];next_cursor?:string|null};
export type ChatContext = {brief_id?:string;meeting_id?:string;event_id?:string};
export type Preferences = {about:string;goal:string;runtime:'default'|'codex'|'responses';available:{codex:boolean;responses:boolean;default:'codex'|'responses'}};
export type Pairing = {pairing_id:string;status?:string;code?:string;expires_at?:string;
  snapshot?:{briefs:number;bookmarks:number;conversations:number;jobs:number;busy:boolean;revision:string}};
export type Page<T> = {items:T[];next_cursor?:string|null};

export class BeforehiError extends Error {
  readonly status:number;
  readonly data:Record<string,unknown>;
  constructor(status:number,data:Record<string,unknown>) {
    super(typeof data.error === 'string' ? data.error : 'BeforeHi could not complete the request. Try again.');
    this.status=status;
    this.data=data;
  }
}

export async function beforehiRequest<T>(base:string,token:string,path:string,method='GET',data?:unknown,extra:Record<string,string>={}) {
  const headers = new Headers(extra);
  if (token) headers.set('Authorization','Bearer '+token);
  if (data !== undefined) headers.set('Content-Type','application/json');
  const response = await fetch(base.replace(/\/+$/,'') + '/v1' + path,{
    method,headers,body:data === undefined ? undefined : JSON.stringify(data),cache:'no-store',signal:AbortSignal.timeout(15_000),
  });
  if (response.status===204) return undefined as T;
  const json = await response.json().catch(()=>({}));
  if (!response.ok) throw new BeforehiError(response.status,json);
  return json as T;
}

export async function waitForJob(load:()=>Promise<Job>, update:(job:Job)=>void=()=>{}) {
  const start=Date.now();
  while (Date.now()-start<45_000) {
    const job=await load();
    if (!['queued','running'].includes(job.state)) return job;
    update(job);
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  throw new Error('Still preparing your brief. Wait a moment and try opening it again.');
}

import type { ChatReply,Followup,FollowupIntent } from '../server/chat-followups';
import type { ChatAttachment } from '../server/chat-attachments';
import type { TopicProposal } from '../server/topic-chat';
import type { TopicEdit } from '../server/topic-personal';
import type { EventInfo,EventSource } from '../server/types';

export type Source = { id:string; label:string; url:string; observed_at:string; excerpt?:string };
export type ProgrammeItem = { title:string; subtitle?:string; detail?:string; url?:string; brief_id?:string };
export type Brief = { id:string; subject:string; title:string; thread_id?:string; answer:{
  outcome:'supported'|'partial'|'ambiguous'|'unavailable'; hud:string; detail:string; evidence:Source[]; missing:string[];
  as_of?:string; contact?:{label:string;url:string}; conversation?:string;
  why?:string;
  reply?:ChatReply[];
  followups?:Followup[];
  covered?:FollowupIntent[];
  intent?:FollowupIntent;
  facts?:{text:string;evidence_id:string;kind:string;date?:string}[];
  candidates?:{id:string;name:string;organization:string;url?:string}[];
  people?:{brief_id:string;name:string;role:string;organization:string;url?:string}[];
  recommendations?:{meetings:ProgrammeItem[];talks:ProgrammeItem[]};
  event?:EventInfo & {why?:string};
  events?:Array<EventInfo & {brief_id:string;why?:string}>;
  event_links?:Array<{url:string;label:string}>;
  event_choices?:EventInfo[];
  topic_context?:{kind:'person'|'talk';source?:string};
} };
export type Meeting = {id:string;title:string;starts_at:string;ends_at?:string;provider:string;event_url?:string|null;registration_status?:string|null;location?:string|null};
export type HomeEvent = {event_id?:string;title:string;url:string;starts_at?:string;ends_at?:string;city?:string;timezone?:string;
  source?:EventSource;venue?:string;source_urls?:string[];seen_at:string};
export type Connection = {id:string;provider:string;coverage:string;luma_url?:string|null;upcoming_count?:number;synced_at?:string|null;sync_status?:string|null};
export type BookmarkState = {id:string;brief_id:string;pinned:boolean;upcoming:boolean;version:number};
export type Bookmark = BookmarkState & {brief:Brief;event?:EventInfo};
export type BookmarkPage = Page<Bookmark> & {events?:Array<BookmarkState & {event_id:string}>};
export type History = {id:string;thread_id:string;question:string;created_at:string;channel:string;brief:Brief};
export type ChatHistory = History & {title:string;latest_brief_id:string;topic_kind:TopicSummary['kind']|null};
export type EventPerson = {brief_id:string;name:string;role:string;organization:string;attendance:string};
export type Job = {id:string;state:string;stage:string;result?:{
  brief?:Brief;thread_id?:string;thread_title?:string;people?:EventPerson[];coverage?:string;synthetic?:boolean;status?:string;
  runtime?:'codex'|'responses'|'local';requested_runtime?:'codex'|'responses';reason?:string;tools?:string[];fallback?:string;
  topic_proposal?:TopicProposal;topic_change?:TopicEdit;personal?:TopicPersonal;
}};
export type Choice = {candidate_id:string;label:string;qualifier:string};
export type Started = {job_id:string;thread_id?:string;thread_title?:string;resolution_id?:string;candidates?:Choice[]};
export type { ChatAttachment };
export type TopicPersonal = {version:number;marked:boolean;notes:{id:string;text:string}[];conversation?:string};
export type ChatTurn = {id:string;question:string;state:string;stage:string;runtime?:string;fallback?:string;reason?:string;brief?:Brief;attachments?:ChatAttachment[];topic_proposal?:TopicProposal;topic_change?:TopicEdit};
export type ChatThread = {thread_id:string;thread_title?:string;items:ChatTurn[];next_cursor?:string|null;personal?:TopicPersonal};
export type ChatContext = {brief_id?:string;meeting_id?:string;event_id?:string};
export type TopicRef =
  | {kind:'directory_person';event_id:string;person_id:string}
  | {kind:'event';event_id?:string;url?:string}
  | {kind:'meeting';meeting_id:string}
  | {kind:'brief';brief_id:string;thread_id?:string}
  | {kind:'thread';brief_id:string;thread_id:string}
  | {kind:'recommendation';brief_id:string;group:'meetings'|'talks';index:number};
export type TopicSummary = {
  kind:'event'|'meeting'|'person'|'brief'|'talk';title:string;starts_at?:string;city?:string;
  source?:string;url?:string;timezone?:string;
};
export type TopicOverview = {job_id:string;state:string;stage?:string};
export type OpenTopic = {thread_id:string;topic:TopicSummary;brief?:Brief;overview?:TopicOverview;personal?:TopicPersonal};
export type Preferences = {about:string;goal:string;source_about?:string;runtime:'default'|'codex'|'responses';available:{codex:boolean;responses:boolean;default:'codex'|'responses'}};
export type ProfileProvider='github'|'linkedin'|'website';
export type ProfileSource={id:string;provider:ProfileProvider;url:string;label:string;summary:string;
  projects:Array<{name:string;description:string;url:string}>};
export type ProfileSetup={step:'calendar'|'profile'|'goal'|'done';sources:ProfileSourceStatus[];draft_about:string;description_status?:'pending'|'ready'|'failed'|'manual';github_oauth:boolean;github_private?:boolean;github_private_login?:string|null};
export function effectiveProfileAbout(preferences?:Preferences,setup?:ProfileSetup) {
  const saved=preferences?.about||'',draft=setup?.draft_about||'';
  return setup?.description_status&&setup.description_status!=='manual'?draft||saved:saved||draft;
}
export type ProfileMemory={id:string;kind:string;text:string;source:string;confidence?:string;date?:string;checkedAt?:string;historical?:boolean};
export type ProfileMemoryPage={items:ProfileMemory[];next:number|null};
export type ProfileSourceStatus=Omit<ProfileSource,'provider'> & {provider:ProfileProvider|'linkedin_archive';last_success_at?:string;last_checked_at?:string;refresh_status?:string;github_authorized_at?:string|null;cached?:boolean};
export type GithubPrivateRepos={connected:boolean;login?:string;install_url:string;repositories:Array<{id:number;full_name:string;selected:boolean;source_id?:string;last_success_at?:string;refresh_status?:string}>};
export type Pairing = {pairing_id:string;status?:string;code?:string;expires_at?:string;link_token?:string;telegram_url?:string;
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

export async function beforehiRequest<T>(base:string,token:string,path:string,method='GET',data?:unknown,
  extra:Record<string,string>={},fetcher:typeof fetch=(input,init)=>globalThis.fetch(input,init)) {
  const headers = new Headers(extra);
  if (token) headers.set('Authorization','Bearer '+token);
  if (data !== undefined) headers.set('Content-Type','application/json');
  const response = await fetcher(base.replace(/\/+$/,'') + '/v1' + path,{
    method,headers,body:data === undefined ? undefined : JSON.stringify(data),cache:'no-store',signal:AbortSignal.timeout(15_000),
  });
  return beforehiJson<T>(response);
}

async function beforehiJson<T>(response:Response):Promise<T> {
  if (response.status===204) return undefined as T;
  const json = await response.json().catch(()=>({}));
  if (!response.ok) throw new BeforehiError(response.status,json);
  return json as T;
}

export async function beforehiTranscribe(base:string,token:string,wav:ArrayBuffer,signal:AbortSignal,
  fetcher:typeof fetch=(input,init)=>globalThis.fetch(input,init)) {
  const response=await fetcher(base.replace(/\/+$/,'')+'/v1/transcriptions',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'audio/wav'},body:wav,cache:'no-store',signal,
  });
  return (await beforehiJson<{text:string}>(response)).text;
}

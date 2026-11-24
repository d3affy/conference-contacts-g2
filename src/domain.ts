export interface ContactSource { url: string; label: string; quote?: string }
export interface MatchCriterion { dimension: 'roles' | 'topics' | 'stages' | 'geographies'; term: string }
export interface GoalMatch { supported: MatchCriterion[]; unconfirmed: MatchCriterion[] }

export interface Person {
  id: string;
  name: string;
  role: string;
  company: string;
  reason: string;
  place: string;
  locationSource: string;
  opener: string;
  socials: { telegram?: string; x?: string; linkedin?: string };
  sources?: ContactSource[];
  match?: GoalMatch;
  attendance?: 'host' | 'featured' | 'speaker' | 'announced';
}

export interface Conference {
  id: string;
  name: string;
  detail: string;
  shareUrl?: string;
  savedCount?: number;
  start?: string;
  end?: string;
  timezone?: string;
}

export interface ContactState {
  saved: boolean;
  met: boolean;
  note: string;
  recipient: string;
}

export interface Attendee {
  person: Person;
  contact: ContactState;
  savedOnly?: boolean;
}
export interface ResultsSummary {
  mode: 'match' | 'browse';
  goal: string;
  rosterSize: number;
}
export interface ConferenceResults { attendees: Attendee[]; summary?: ResultsSummary }
export interface SearchOptions { eventId: string; mode?: 'browse' }

/** A network implementation can replace the local adapter at the entry point. */
export interface ConferenceRepository {
  readonly demo: boolean;
  getProfile?():Promise<string>;
  putProfile?(text:string):Promise<void>;
  createSearch?(text:string, options?:SearchOptions):Promise<{id:string}>;
  cancelSearch?(id:string):Promise<void>;
  getSearch?(id:string):Promise<SearchStatus>;
  chooseSearch?(id:string,choice:string):Promise<{id:string}>;
  transcribe?(audio:ArrayBuffer):Promise<string>;
  listConferences(): Promise<Conference[]>;
  listAttendees(conferenceId: string, searchId?: string): Promise<Attendee[]>;
  getResults?(conferenceId: string, searchId?: string): Promise<ConferenceResults>;
  updateContact(conferenceId: string, personId: string, patch: Partial<ContactState>): Promise<ContactState>;
}
export interface SearchChoice { id: string; name: string; detail: string }
export interface SearchStatus { id: string; status: 'queued'|'working'|'choice'|'done'|'failed'; stage: string; choices?: SearchChoice[]; eventId?: string; error?: string }

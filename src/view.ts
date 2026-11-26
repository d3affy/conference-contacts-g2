import type { Conference, ContactState, GoalMatch, Person, ResultsSummary, SearchChoice } from './domain';
import type { SavedAgenda } from './saved-agenda';
import type { GlassesAction, GlassesView } from './glasses-assistant';

export type Mode = 'events' | 'people' | 'saved';
export type Handoff = 'none' | 'note' | 'telegram' | 'evidence' | 'refine';
export type Action = 'choose' | 'open-saved-conference' | 'prev' | 'next' | 'save' | 'unsave' | 'restore-saved' | 'saved' | 'open-person' | 'people' | 'events'
  | 'meet' | 'unmeet' | 'note' | 'edit-note' | 'telegram' | 'evidence' | 'recipient' | 'close-handoff' | 'retry'
  | 'search' | 'choose-search' | 'voice' | 'transcript' | 'edit-transcript' | 'dismiss-voice'
  | 'profile' | 'cancel-search' | 'dismiss-search' | 'resume-search'
  | 'refine' | 'refine-search' | 'browse-public' | 'back-to-matches' | 'agenda' | 'close-agenda' | GlassesAction;
export type Act = (action: Action, personOrEventId?: string, value?: string) => void;

export interface PhoneView extends ContactState {
  beforehi?: GlassesView;
  events: Conference[];
  eventId: string;
  person: Person | null;
  goalMatch?: GoalMatch;
  position: number;
  total: number;
  savedCount: number;
  savedAgenda?: SavedAgenda;
  agendaOpen: boolean;
  people: { id: string; name: string; identity: string; met: boolean; saved: boolean }[];
  savingContact: boolean;
  results?: ResultsSummary;
  refineText: string;
  undoRemoval?: { id: string; name: string; pending: boolean; error: string };
  mode: Mode;
  notice: string;
  device: string;
  handoff: Handoff;
  demo: boolean;
  loading: boolean;
  error: string;
  searchText: string;
  searchStage: string;
  searchError: string;
  canResumeSearch: boolean;
  searchChoices: SearchChoice[];
  transcript: string;
  reviewingTranscript: boolean;
  voiceStatus: string;
  profile: string;
  profileNotice: string;
}

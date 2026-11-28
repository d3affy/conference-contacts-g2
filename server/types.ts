export interface Facets {
  roles: string[];
  topics: string[];
  stages: string[];
  geographies: string[];
}
export interface Intent extends Facets {
  eventName: string;
  eventUrl: string;
  city: string;
  date: string;
  goal: string;
  upcoming: boolean;
  requiredRoles: string[];
}
export type EventSource='luma'|'meetup'|'eventbrite'|'organizer';
export interface EventInfo {
  id: string;
  name: string;
  detail: string;
  url: string;
  start: string;
  end: string;
  city: string;
  timezone: string;
  organizer?: string;
  venue?: string;
  source?: EventSource;
  source_urls?: string[];
  price?: 'free'|'paid';
  attendance_mode?: 'in_person'|'online'|'hybrid';
}
export interface Evidence { url: string; label: string; quote: string; retrievedAt?:string; publishedAt?:string }
export interface Candidate {
  id: string;
  name: string;
  role: string;
  company: string;
  bio: string;
  socials: { telegram?: string; x?: string; linkedin?: string };
  place: string;
  locationSource: string;
  sources: Evidence[];
  profileSources?: Evidence[];
  attendance: 'host' | 'featured' | 'speaker' | 'announced';
  facets?: Facets;
}
export interface ProfileChecks { verified: Candidate[]; deferred: string[] }
export interface MatchCriterion { dimension: keyof Facets; term: string }
export interface GoalMatch { supported: MatchCriterion[]; unconfirmed: MatchCriterion[] }
export interface Ranked { id: string; reason: string; opener: string; match?: GoalMatch }

import type { Attendee, Conference, ConferenceRepository, ContactState, ResultsSummary, SearchChoice, SearchOptions, SearchStatus } from './domain';
import type { Action, Handoff, Mode, PhoneView } from './view';
import { isTelegramRecipient } from './telegram';
import { buildSavedAgenda } from './saved-agenda';

interface PendingSearch { id: string; text: string }
export interface SearchCheckpoint {
  read(): PendingSearch | undefined;
  write(job?: PendingSearch): void;
}
interface OpenConference { searchId?: string; saved?: boolean }

export class ConferenceSession {
  private events: Conference[] = [];
  private attendees: Attendee[] = [];
  private results?: ResultsSummary;
  private refineText = '';
  private eventId = '';
  private mode: Mode = 'events';
  private handoff: Handoff = 'none';
  private peopleIndex = 0;
  private savedIndex = 0;
  private agendaOpen = false;
  private loading = true;
  private error = '';
  private notice = '';
  private removed?: { id: string; name: string; error: string };
  private loadSequence = 0;
  private openOptions: OpenConference = {};
  private lastViewed = new Map<string, { mode: 'people' | 'saved'; personId: string }>();
  // Finish pending mutations before reloading contacts. Edits to a person are applied in order.
  private writes = new Map<string, Promise<void>>();
  private searchText = '';
  private searchStage = '';
  private searchChoices: SearchChoice[] = [];
  private searchFailure = '';
  private searchSequence = 0;
  private searchId = '';
  private transcript = '';
  private reviewingTranscript = false;
  private voiceStatus = '';
  private profile = '';
  private profileNotice = '';
  private profileRevision = 0;

  constructor(private repository: ConferenceRepository, private changed: (target?: 'hud') => void, private checkpoint?: SearchCheckpoint) {}

  hasConferenceSearches() {
    return this.events.length > 0 || Boolean(this.searchId);
  }

  async start() {
    const sequence = this.searchSequence + 1;
    const job = this.repository.getSearch ? this.checkpoint?.read() : undefined;
    await this.load();
    if (job && sequence === this.searchSequence) {
      this.searchId = job.id;
      this.searchText = job.text;
      await this.resumeSearch();
    }
  }

  private peopleIn(mode: Mode) {
    return this.attendees.filter(attendee => mode === 'saved' ? attendee.contact.saved : !attendee.savedOnly);
  }

  view(device: string): PhoneView {
    const list = this.peopleIn(this.mode);
    const index = this.mode === 'saved' ? this.savedIndex : this.peopleIndex;
    const entry = this.mode === 'events' ? undefined : list[index];
    const contact = entry?.contact;
    const removed = this.removed;
    return {
      events: this.events, eventId: this.eventId, person: entry?.person ?? null,
      goalMatch: this.mode === 'people' && this.results?.mode !== 'browse' ? entry?.person.match : undefined,
      mode: this.mode, position: entry ? index + 1 : 0, total: list.length,
      savedCount: this.mode === 'saved' ? list.length : this.peopleIn('saved').length,
      agendaOpen: this.agendaOpen,
      savedAgenda: this.mode === 'saved'
        ? buildSavedAgenda(list, this.events.find(event => event.id === this.eventId), this.repository.demo) : undefined,
      results: this.results, refineText: this.refineText,
      people: this.mode !== 'events' ? list.map(({person, contact}) => ({
        id: person.id, name: person.name, identity: [person.role, person.company].filter(Boolean).join(' · '), met: contact.met,
        saved: contact.saved,
      })) : [],
      savingContact: Boolean(entry && this.writes.has(JSON.stringify([this.eventId, entry.person.id]))),
      undoRemoval: removed ? { ...removed, pending: this.writes.has(JSON.stringify([this.eventId, removed.id])) } : undefined,
      saved: contact?.saved ?? false, met: contact?.met ?? false,
      note: contact?.note ?? '', recipient: contact?.recipient || (this.repository.demo ? '' : entry?.person.socials.telegram ?? ''),
      demo: this.repository.demo, handoff: this.handoff, device,
      loading: this.loading, notice: this.notice, error: this.error,
      searchText: this.searchText, searchStage: this.searchStage, searchChoices: this.searchChoices,
      searchError: this.searchFailure, transcript: this.transcript, reviewingTranscript: this.reviewingTranscript,
      canResumeSearch: Boolean(this.searchId) && !this.searchStage && !this.loading,
      voiceStatus: this.voiceStatus, profile: this.profile, profileNotice: this.profileNotice,
    };
  }

  async load(conferenceId = '', options: OpenConference = {}) {
    if (!this.loading && this.mode !== 'events') {
      const index = this.mode === 'saved' ? this.savedIndex : this.peopleIndex;
      const personId = this.peopleIn(this.mode)[index]?.person.id;
      if (personId) this.lastViewed.set(this.eventId, { mode: this.mode, personId });
    }
    ++this.searchSequence;
    this.searchStage = this.searchFailure = this.voiceStatus = this.transcript = '';
    this.searchChoices = [];
    this.reviewingTranscript = false;
    const sequence = ++this.loadSequence;
    this.loading = true;
    this.error = this.notice = '';
    this.removed = undefined;
    this.handoff = 'none';
    this.agendaOpen = false;
    this.eventId = conferenceId;
    this.openOptions = options;
    this.mode = conferenceId ? (options.saved ? 'saved' : 'people') : 'events';
    this.attendees = [];
    this.results = undefined;
    this.refineText = '';
    this.peopleIndex = this.savedIndex = 0;
    this.changed();
    try {
      if (conferenceId) {
        await Promise.all(this.writes.values());
        const result = this.repository.getResults
          ? await this.repository.getResults(conferenceId, options.searchId)
          : { attendees: await this.repository.listAttendees(conferenceId, options.searchId), summary: undefined };
        if (sequence === this.loadSequence) {
          this.attendees = result.attendees;
          this.results = result.summary;
          this.refineText = result.summary?.mode === 'match' ? result.summary.goal : '';
          if (options.searchId && this.searchId === options.searchId) this.rememberSearch();
          const last = options.searchId ? undefined : this.lastViewed.get(conferenceId);
          if (last && (!options.saved || last.mode === 'saved')) {
            const index = this.peopleIn(last.mode).findIndex(a => a.person.id === last.personId);
            if (index >= 0) {
              this.mode = last.mode;
              if (last.mode === 'saved') this.savedIndex = index;
              else this.peopleIndex = index;
            }
          }
        }
      } else {
        void this.loadProfile();
        const events = await this.repository.listConferences();
        if (sequence === this.loadSequence) this.events = events;
      }
    } catch {
      if (sequence === this.loadSequence) this.error = conferenceId ? "Couldn't load attendees." : "Couldn't load conferences.";
    } finally {
      if (sequence === this.loadSequence) {
        this.loading = false;
        this.changed();
      }
    }
  }

  private async loadProfile() {
    if (!this.repository.getProfile) return;
    const revision = ++this.profileRevision;
    try {
      const profile = await this.repository.getProfile();
      if (revision !== this.profileRevision) return;
      this.profile = profile;
      this.profileNotice = '';
    } catch {
      if (revision !== this.profileRevision) return;
      this.profileNotice = "Couldn't load your profile. You can still search.";
    }
    this.changed();
  }

  async act(action: Action, id?: string, value = ''): Promise<void> {
    if (action === 'voice' || action === 'transcript' || action === 'edit-transcript' || action === 'dismiss-voice') {
      if (this.mode !== 'events' || this.searchStage) return;
      if (action === 'edit-transcript') {
        if (!this.reviewingTranscript) return;
        this.transcript = value;
        this.changed('hud');
        return;
      }
      if (action === 'voice') {
        this.voiceStatus = value;
        if (value) this.searchFailure = '';
      } else {
        this.transcript = action === 'transcript' ? value.trim() : '';
        this.reviewingTranscript = Boolean(this.transcript);
        this.voiceStatus = '';
      }
      this.changed();
      return;
    }
    if (action === 'profile') {
      if (!this.repository.putProfile) return;
      const revision = ++this.profileRevision;
      try {
        await this.repository.putProfile(value.trim());
        if (revision !== this.profileRevision) return;
        this.profile = value.trim();
        this.profileNotice = 'Private profile saved';
      } catch {
        if (revision !== this.profileRevision) return;
        this.profileNotice = "Couldn't save your profile. Try again.";
      }
      this.changed();
      return;
    }
    if (action==='cancel-search') {
      this.stopSearch();
      this.changed();
      return;
    }
    if (action === 'dismiss-search') { this.searchFailure = ''; this.changed(); return; }
    if (action === 'resume-search') return this.resumeSearch();
    if (action === 'events') return this.load();
    if (action === 'retry') return this.load(this.eventId, this.openOptions);
    if ((action === 'choose' || action === 'open-saved-conference') && this.events.some(event => event.id === id)) {
      return this.load(id, { saved: action === 'open-saved-conference' });
    }
    if (action === 'search' && value.trim()) return this.search(value.trim());
    if (action === 'choose-search' && id) { return this.chooseSearch(id); }
    if (this.loading || this.error) return;
    if (action === 'agenda' || action === 'close-agenda') {
      if (this.mode !== 'saved') return;
      if (action === 'agenda' && !this.peopleIn('saved').length) return;
      this.agendaOpen = action === 'agenda';
      this.handoff = 'none';
      this.changed();
      return;
    }
    if (this.eventId && this.repository.createSearch && !this.searchStage) {
      if (action === 'refine') { this.handoff = 'refine'; this.changed(); return; }
      if (action === 'refine-search' && this.handoff === 'refine' && value.trim()) {
        this.refineText = value.trim();
        return this.search(this.refineText, { eventId: this.eventId });
      }
      if (action === 'browse-public' && this.results?.mode === 'match' && this.results.rosterSize > 0) {
        this.handoff = 'none';
        return this.search('Public profiles', { eventId: this.eventId, mode: 'browse' });
      }
      if (action === 'back-to-matches' && this.results?.mode === 'browse') return this.load(this.eventId);
    }
    if (action === 'restore-saved') {
      const removed = this.removed;
      if (!removed || (id && removed.id !== id) || this.writes.has(JSON.stringify([this.eventId, removed.id]))) return;
      removed.error = '';
      return this.write(removed.id, { saved: true }, 'Contact restored', false);
    }
    if (action === 'open-person' && this.mode !== 'events') {
      const index = this.peopleIn(this.mode).findIndex(a => a.person.id === id);
      if (index < 0) return;
      if (this.mode === 'saved') this.savedIndex = index;
      else this.peopleIndex = index;
      this.agendaOpen = false;
      this.handoff = 'none';
      this.notice = '';
      this.changed();
      return;
    }

    const view = this.view('');
    const person = view.person;
    if (id && person?.id !== id) return;
    this.notice = '';
    switch (action) {
      case 'people':
      case 'saved':
        if (this.mode === action && !this.agendaOpen) return;
        if (this.mode === action) {
          this.agendaOpen = false;
          break;
        }
        this.mode = action;
        this.agendaOpen = false;
        this.handoff = 'none';
        if (action === 'saved') {
          const saved = this.peopleIn('saved');
          const index = saved.findIndex(attendee => attendee.person.id === person?.id);
          this.savedIndex = index >= 0 ? index : Math.min(this.savedIndex, Math.max(0, saved.length - 1));
        }
        break;
      case 'prev':
      case 'next': {
        if (!person) return;
        const index = Math.max(0, Math.min(view.total - 1, view.position - 1 + (action === 'next' ? 1 : -1)));
        if (this.mode === 'saved') this.savedIndex = index;
        else this.peopleIndex = index;
        this.handoff = 'none';
        break;
      }
      case 'edit-note': this.handoff = 'note'; break;
      case 'evidence': if (person) this.handoff = 'evidence'; break;
      case 'telegram': if (person && (person.socials.telegram || (!this.repository.demo && this.events.some(e=>e.id===this.eventId && e.shareUrl)))) this.handoff = 'telegram'; break;
      case 'close-handoff': this.handoff = 'none'; break;
      case 'save':
      case 'unsave':
      case 'meet':
      case 'unmeet':
      case 'note':
      case 'recipient': {
        if (!person) return;
        if (action !== 'note' && action !== 'recipient' && view.savingContact) return;
        let patch: Partial<ContactState>;
        let message: string;
        if (action === 'note') {
          patch = { saved: true, note: value.trim() };
          message = 'Note saved';
        } else if (action === 'meet') {
          patch = { saved: true, met: true };
          message = 'Marked as met';
        } else if (action === 'unmeet') {
          patch = { met: false };
          message = 'Meeting mark removed';
        } else if (action === 'unsave') {
          if (!view.saved) return;
          patch = { saved: false };
          message = '';
        } else if (action === 'recipient') {
          if (value && !isTelegramRecipient(value)) return;
          patch = { recipient: value.trim().replace(/^@/, '') };
          message = '';
        } else {
          patch = { saved: true };
          if (view.saved) return;
          message = 'Contact saved';
        }
        return this.write(person.id, patch, message, action === 'note');
      }
    }
    this.changed();
  }

  private stopSearch() {
    ++this.searchSequence;
    const id = this.searchId;
    this.rememberSearch();
    this.searchStage = this.searchFailure = '';
    this.searchChoices = [];
    if (id) void this.repository.cancelSearch?.(id).catch(() => {});
  }

  private rememberSearch(id = '', text = this.searchText) {
    this.searchId = id;
    this.checkpoint?.write(id ? { id, text } : undefined);
  }

  private async resumeSearch() {
    if (!this.searchId || this.searchStage || this.loading) return;
    const sequence = ++this.searchSequence;
    this.error = this.searchFailure = '';
    this.searchStage = 'Reconnecting to your search…';
    this.changed();
    await this.watchSearch(this.searchId, sequence);
  }

  private async watchSearch(id: string, sequence: number) {
    try { await this.poll(id, sequence); }
    catch { this.searchError(sequence, 'Connection lost. Resume this search when you’re back online.'); }
  }

  private async search(text:string, options?: SearchOptions) {
    if (!this.repository.createSearch) return;
    const sequence=++this.searchSequence;
    const previous=this.searchId;
    if (previous) void this.repository.cancelSearch?.(previous).catch(()=>{});
    this.rememberSearch();
    this.searchFailure=''; this.notice=''; this.transcript=''; this.voiceStatus=''; this.searchChoices=[];
    if (!options) this.searchText = text;
    this.reviewingTranscript = false;
    this.searchStage='Starting search…'; this.error=''; this.changed();
    try {
      const job=await this.repository.createSearch(text, options);
      if (sequence!==this.searchSequence) { void this.repository.cancelSearch?.(job.id).catch(()=>{}); return; }
      this.rememberSearch(job.id, text);
      await this.watchSearch(job.id,sequence);
    } catch {
      this.searchError(sequence, 'Could not start the search. Check the connection and try again.');
    }
  }

  private searchError(sequence:number,message:string) {
    if (sequence!==this.searchSequence) return;
    this.searchStage=''; this.searchChoices=[]; this.searchFailure=message; this.changed();
  }

  private async poll(id:string,sequence:number) {
    if (!this.repository.getSearch) return;
    const deadline=Date.now()+5*60_000;
    let failures = 0;
    while (sequence===this.searchSequence && Date.now()<deadline) {
      let state: SearchStatus;
      try {
        state = await this.repository.getSearch(id);
        failures = 0;
      } catch (error) {
        if (++failures >= 3) throw error;
        await new Promise(resolve => setTimeout(resolve, 750));
        continue;
      }
      if (sequence!==this.searchSequence) return;
      const stageChanged = this.searchStage !== state.stage;
      this.searchStage=state.stage; this.searchChoices=state.choices??[];
      if (state.status==='failed') {
        this.rememberSearch();
        this.searchError(sequence,state.error||'Search failed. Try again.');
        return;
      }
      if (state.status==='done' && state.eventId) {
        const events=await this.repository.listConferences();
        if (sequence!==this.searchSequence) return;
        this.events = events;
        await this.load(state.eventId, { searchId: id });
        return;
      }
      if (stageChanged || state.status === 'choice') this.changed();
      if (state.status==='choice') return;
      await new Promise(resolve=>setTimeout(resolve,750));
    }
    this.searchError(sequence,'This search is still running. You can resume it here.');
  }

  private async chooseSearch(choice:string) {
    if (!this.repository.chooseSearch || !this.searchChoices?.some(item=>item.id===choice)) return;
    const sequence=++this.searchSequence, id=this.searchId;
    const choices = this.searchChoices, stage = this.searchStage;
    this.searchFailure = '';
    this.searchStage='Opening your event…'; this.searchChoices=[]; this.changed();
    try {
      await this.repository.chooseSearch(id,choice);
    } catch {
      if (sequence !== this.searchSequence) return;
      this.searchStage = stage;
      this.searchChoices = choices;
      this.searchFailure = 'Could not confirm this event. Tap it again to retry.';
      this.changed();
      return;
    }
    await this.watchSearch(id, sequence);
  }

  private async write(id: string, patch: Partial<ContactState>, message: string, closeNote: boolean) {
    const eventId = this.eventId;
    const key = JSON.stringify([eventId, id]);
    const pending = (this.writes.get(key) ?? Promise.resolve()).then(async () => {
      try {
        const updated = await this.repository.updateContact(eventId, id, patch);
        if (this.eventId !== eventId) return;
        const selected = this.view('').person?.id;
        const entry = this.attendees.find(attendee => attendee.person.id === id);
        if (!entry) return;
        entry.contact = updated;
        const wasRemoved = this.removed?.id === id;
        const removed = patch.saved === false && !updated.saved;
        if (removed) this.removed = { id, name: entry.person.name, error: '' };
        if (wasRemoved && updated.saved) this.removed = undefined;
        if (this.mode === 'saved' && patch.saved !== undefined) {
          const saved = this.peopleIn('saved');
          const selectedId = wasRemoved && updated.saved ? id : selected;
          const index = saved.findIndex(attendee => attendee.person.id === selectedId);
          this.savedIndex = index >= 0 ? index : Math.min(this.savedIndex, Math.max(0, saved.length - 1));
        }
        if (this.view('').person?.id === id) {
          this.notice = message;
          if (closeNote && this.handoff === 'note') this.handoff = 'none';
        }
        if (removed && selected === id) this.handoff = 'none';
      } catch {
        if (this.eventId !== eventId) return;
        if (patch.saved && this.removed?.id === id) this.removed.error = "Couldn't restore the contact. Try again.";
        else if (this.view('').person?.id === id) this.notice = "Couldn't save changes. Try again.";
      }
    });
    this.writes.set(key, pending);
    this.changed();
    try { await pending; }
    finally {
      if (this.writes.get(key) === pending) {
        this.writes.delete(key);
        this.changed();
      }
    }
  }
}

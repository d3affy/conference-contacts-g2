import { conferences } from './data';
import type { Attendee, ConferenceRepository, ContactState } from './domain';

function keyFor(conferenceId: string, personId: string) {
  return 'conference-contacts.v2/' + encodeURIComponent(conferenceId) + '/' + encodeURIComponent(personId);
}

export class LocalConferenceRepository implements ConferenceRepository {
  readonly demo = true;

  constructor(private storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => localStorage) {}

  async listConferences() {
    return conferences.map(({ id, name, detail, people }) => ({
      id, name, detail, shareUrl: 'https://dorahacks.io/hackathon/even-realities/detail',
      savedCount: people.filter(person => this.readContact(id, person.id).saved).length,
    }));
  }

  private event(id: string) {
    const event = conferences.find(conference => conference.id === id);
    if (!event) throw new Error('Conference not found');
    return event;
  }

  private readContact(conferenceId: string, personId: string): ContactState {
    const empty: ContactState = { saved: false, met: false, note: '', recipient: '' };
    const storage = this.storage();
    const value = storage.getItem(keyFor(conferenceId, personId));
    try {
      if (value === null) {
        const legacy: unknown = JSON.parse(storage.getItem('conference-contacts.saved.v1') ?? '[]');
        return { ...empty, saved: Array.isArray(legacy) && legacy.includes(personId) };
      }
      const data = JSON.parse(value);
      if (data === null || typeof data !== 'object') return empty;
      return {
        saved: typeof data.saved === 'boolean' ? data.saved : data.met === true, met: data.met === true,
        note: typeof data.note === 'string' ? data.note : '',
        recipient: typeof data.recipient === 'string' ? data.recipient : '',
      };
    } catch (error) {
      if (error instanceof SyntaxError) return empty;
      throw error;
    }
  }

  async listAttendees(conferenceId: string): Promise<Attendee[]> {
    return this.event(conferenceId).people.map(person => ({
      person, contact: this.readContact(conferenceId, person.id),
    }));
  }

  async updateContact(conferenceId: string, personId: string, patch: Partial<ContactState>) {
    if (!this.event(conferenceId).people.some(person => person.id === personId)) {
      throw new Error('Attendee not found');
    }
    const contact = { ...this.readContact(conferenceId, personId), ...patch };
    this.storage().setItem(keyFor(conferenceId, personId), JSON.stringify(contact));
    return contact;
  }
}

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, appType: 'custom', logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());
const { ConferenceSession } = await vite.ssrLoadModule('/src/session.ts');
const { LocalConferenceRepository } = await vite.ssrLoadModule('/src/local-repository.ts');
const { telegramLink, telegramDraft, isTelegramRecipient } = await vite.ssrLoadModule('/src/telegram.ts');
const { attendanceLabel, contactEvidence, contactOpener, meetingPlace } = await vite.ssrLoadModule('/src/contact-context.ts');
const { buildSavedAgenda } = await vite.ssrLoadModule('/src/saved-agenda.ts');
const { connectHud } = await vite.ssrLoadModule('/src/hud.ts');

test('Click opens the highlighted conference after the WebView reloads with a native page still open', async () => {
  let input;
  let receivedPage;
  const retainedDisplay = {
    createStartUpPageContainer: async () => 1,
    async rebuildPageContainer(page) { receivedPage = page; return true; },
    onEvenHubEvent(listener) { input = listener; },
  };
  const session = new ConferenceSession(new LocalConferenceRepository(() => ({ getItem: () => null })), () => {});
  await session.load();
  let selection;
  await connectHud(retainedDisplay, () => session.view(''), (action, id) => {
    selection = session.act(action, id);
  }, () => {});
  assert.equal(receivedPage.listObject[0].itemContainer.itemName[1], 'Dev Systems Day');
  input({ listEvent: { containerID: 2, currentSelectItemIndex: 1 } });
  await selection;
  assert.equal(session.view('').eventId, 'dev');
  assert.equal(session.view('').person.name, 'Ilya Kim');
});

function entry(id) {
  return {
    person: { id, name: id, socials: {} },
    contact: { saved: false, met: false, note: '', recipient: '' },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('a late conference response cannot replace the active event', async () => {
  const requests = { a: deferred(), b: deferred() };
  const repo = { demo: false, listAttendees: id => requests[id].promise };
  const session = new ConferenceSession(repo, () => {});
  const a = session.load('a');
  const b = session.load('b');
  requests.b.resolve([entry('B')]);
  requests.a.resolve([entry('A')]);
  await Promise.all([a, b]);
  assert.equal(session.view('').person.id, 'B');
});

test('opening a name keeps its place when returning to a conference', async () => {
  const saved = entry('saved-only');
  saved.savedOnly = true;
  saved.contact.saved = true;
  const repo = { demo: true, listConferences: async () => [{ id: 'dev', name: 'Dev', detail: '' }],
    listAttendees: async () => [entry('first'), entry('second'), saved] };
  const session = new ConferenceSession(repo, () => {});
  await session.load('dev');
  await session.act('open-person', 'second');
  await session.act('open-person', 'saved-only');
  assert.equal(session.view('').person.id, 'second');
  await session.act('events');
  await session.act('choose', 'dev');
  assert.equal(session.view('').person.id, 'second');
  await session.act('saved');
  assert.equal(session.view('').person.id, 'saved-only');
});

test('the home shortcut opens saved contacts after a refresh', async () => {
  const matched = entry('match');
  const saved = entry('saved');
  saved.savedOnly = true;
  saved.contact.saved = true;
  const session = new ConferenceSession({
    demo: false,
    listConferences: async () => [{ id: 'dev', name: 'Dev', detail: '', savedCount: 1 }],
    listAttendees: async () => [matched, saved],
  }, () => {});
  await session.load();
  await session.act('open-saved-conference', 'dev');
  assert.equal(session.view('').mode, 'saved');
  assert.equal(session.view('').person.id, 'saved');
});

test('a delayed meeting update cannot overwrite the subsequent note', async () => {
  const gate = deferred();
  const calls = [];
  const attendee = entry('mira');
  const repo = {
    demo: true,
    listAttendees: async () => [attendee],
    async updateContact(_conference, _id, patch) {
      calls.push(patch);
      if (calls.length === 1) await gate.promise;
      return { ...attendee.contact, ...patch };
    },
  };
  const session = new ConferenceSession(repo, () => {});
  await session.load('dev');
  const meet = session.act('meet', 'mira');
  const note = session.act('note', 'mira', 'Send demo');
  await Promise.resolve();
  assert.equal(calls.length, 1);
  gate.resolve();
  await Promise.all([meet, note]);
  assert.equal(session.view('').met, true);
  assert.equal(session.view('').note, 'Send demo');
});

test('adding a note bookmarks a contact without marking them as met', async () => {
  const attendee = entry('mira');
  const session = new ConferenceSession({
    demo: true,
    listAttendees: async () => [attendee],
    updateContact: async (_conference, _id, patch) => ({ ...attendee.contact, ...patch }),
  }, () => {});
  await session.load('dev');
  await session.act('note', 'mira', 'Ask about monitoring');
  assert.equal(session.view('').saved, true);
  assert.equal(session.view('').note, 'Ask about monitoring');
  assert.equal(session.view('').met, false);
});

test('an API error can be retried; a failed save never looks successful', async () => {
  let offline = true;
  const repo = {
    demo: false,
    async listAttendees() {
      if (offline) throw Error('offline');
      return [entry('test')];
    },
    async updateContact() { throw Error('offline'); },
  };
  const session = new ConferenceSession(repo, () => {});
  await session.load('dev');
  assert.ok(session.view('').error);
  offline = false;
  await session.act('retry');
  assert.equal(session.view('').error, '');
  await session.act('meet', 'test');
  assert.equal(session.view('').met, false);
  assert.match(session.view('').notice, /Couldn't save changes/);
});

test('old bookmarks survive; meeting and note are isolated and persist after reloading the adapter', async () => {
  const store = new Map([['conference-contacts.saved.v1', JSON.stringify(['founders-anna'])]]);
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, val) => store.set(key, val) };
  const repo = new LocalConferenceRepository(() => storage);
  const founders = await repo.listAttendees('founders');
  assert.equal(founders.find(a => a.person.id === 'founders-anna').contact.saved, true);
  await repo.updateContact('dev', 'dev-mira', { saved: true, met: true, note: 'Demo 🕶️' });
  const other = new LocalConferenceRepository(() => storage);
  const dev = await other.listAttendees('dev');
  assert.equal(dev.find(a => a.person.id === 'dev-mira').contact.note, 'Demo 🕶️');
  assert.equal(dev.find(a => a.person.id === 'dev-ilya').contact.note, '');
  assert.equal((await other.listAttendees('product')).every(a => !a.contact.saved), true);
});

test('removing a bookmark survives reload without changing the meeting status or note', async () => {
  const store = new Map();
  const storage = () => ({ getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) });
  const repo = new LocalConferenceRepository(storage);
  await repo.updateContact('dev', 'dev-mira', { saved: true, met: true, note: 'Discussed monitoring' });
  await repo.updateContact('dev', 'dev-mira', { saved: false });
  const entries = await new LocalConferenceRepository(storage).listAttendees('dev');
  assert.deepEqual(entries.find(a => a.person.id === 'dev-mira').contact, {
    saved: false, met: true, note: 'Discussed monitoring', recipient: '',
  });
});

test('removing the last saved contact can be undone from the empty list', async () => {
  const attendee = entry('mira');
  attendee.contact = { ...attendee.contact, saved: true, met: true, note: 'Follow up' };
  const session = new ConferenceSession({
    demo: true,
    listAttendees: async () => [attendee],
    updateContact: async (_event, _id, patch) => ({ ...attendee.contact, ...patch }),
  }, () => {});
  await session.load('dev', { saved: true });
  await session.act('unsave', 'mira');
  assert.equal(session.view('').person, null);
  assert.equal(session.view('').savedCount, 0);
  assert.equal(session.view('').undoRemoval?.id, 'mira');
  await session.act('restore-saved', 'mira');
  assert.equal(session.view('').person.id, 'mira');
  assert.equal(session.view('').saved, true);
  assert.equal(session.view('').note, 'Follow up');
  assert.equal(session.view('').undoRemoval, undefined);
  await session.act('unmeet', 'mira');
  assert.equal(session.view('').met, false);
  assert.equal(session.view('').saved, true);
});

test('a bookmark removal in flight keeps the selected saved contact by ID', async () => {
  const gate = deferred();
  const entries = ['first', 'second', 'third'].map(id => {
    const attendee = entry(id);
    attendee.contact.saved = true;
    return attendee;
  });
  const session = new ConferenceSession({
    demo: true,
    listAttendees: async () => entries,
    updateContact: async (_event, id, patch) => {
      await gate.promise;
      return { ...entries.find(a => a.person.id === id).contact, ...patch };
    },
  }, () => {});
  await session.load('dev', { saved: true });
  const removal = session.act('unsave', 'first');
  await session.act('next');
  assert.equal(session.view('').person.id, 'second');
  gate.resolve();
  await removal;
  assert.equal(session.view('').person.id, 'second');
  assert.equal(session.view('').position, 1);
});

test('draft links keep the exact recipient and text; the picker has an actual URL', () => {
  const draft = 'Demo: C++ & R&D? #café';
  const direct = new URL(telegramLink('@demo_user', draft));
  assert.equal(direct.pathname, '/demo_user');
  assert.equal(direct.searchParams.get('text'), draft);
  const picker = new URL(telegramLink('', draft, 'https://example.org/conference'));
  assert.equal(picker.pathname, '/share/url');
  assert.equal(picker.searchParams.get('url'), 'https://example.org/conference');
  assert.equal(picker.searchParams.get('text'), draft);
  assert.equal(isTelegramRecipient('bad&handle'), false);
  assert.throws(() => telegramLink('@@demo_user', draft));
  assert.throws(() => telegramLink('', draft));
});

test('Telegram greetings do not assume the user is currently at the event', () => {
  const draft = telegramDraft('Mira Lee', 'Dev Day', false, 'What are you building?');
  assert.match(draft, /Mira.*Dev Day/s);
  assert.match(draft, /What are you building/);
  assert.doesNotMatch(draft, /I'm at Dev Day/);
});

test('agenda slots use the event time zone only when the range is unambiguous', () => {
  const event = { start: '2026-11-16T17:30:00Z', end: '2026-11-17T02:00:00Z', timezone: 'America/Los_Angeles' };
  const person = { place: '4:00 - 5:00', locationSource: 'Agenda · local time', attendance: 'speaker' };
  assert.equal(attendanceLabel(person), 'On the agenda');
  assert.deepEqual(meetingPlace(person, event), { value: '16:00–17:00', label: 'Event local time' });
  const extended = { ...event, start: '2026-11-16T08:00:00Z' };
  assert.equal(meetingPlace(person, extended).value, person.place);
  assert.equal(meetingPlace(person, { ...event, timezone: 'unknown' }).value, person.place);
  assert.equal(meetingPlace({ ...person, place: 'Hall A', locationSource: 'Booth map' }, event).value, 'Hall A');
});

test('an explicit published range can be formatted without event hours', () => {
  const person = { place: '4:00 PM – 5:00 PM', locationSource: 'Organizer agenda' };
  assert.deepEqual(meetingPlace(person), { value: '16:00–17:00', label: 'Event local time' });
  assert.equal(meetingPlace({ ...person, place: '4:00–5:00' }).value, '4:00–5:00');
});

test('saved agenda groups common slots and leaves unclear times out of the clock order', () => {
  const event = { start: '2026-11-16T17:30:00Z', end: '2026-11-17T02:00:00Z', timezone: 'America/Los_Angeles' };
  const slots = [['late', '4:00–5:00'], ['first', '10:30–11:30'], ['second', '10:30–11:30'], ['unknown', 'Hall C']];
  const entries = slots.map(([id, place]) => ({
    person: { id, name: id, place, role: 'Speaker', company: '', locationSource: 'Organizer agenda' },
    contact: { ...entry(id).contact, saved: true },
  }));
  const agenda = buildSavedAgenda(entries, event, false);
  assert.deepEqual(agenda.groups.map(g => [g.time, g.contacts.map(p => p.id)]),
    [['10:30–11:30', ['first', 'second']], ['16:00–17:00', ['late']]]);
  assert.equal(agenda.unscheduled, 1);
  assert.equal(buildSavedAgenda(entries, { ...event, end: '2026-11-18T02:00:00Z' }, false).groups.length, 0);
});

test('opening a scheduled person closes the agenda and returns to their saved card', async () => {
  const people = ['later', 'earlier'].map((id, index) => ({
    person: { ...entry(id).person, place: index ? '11:00 · Hall B' : '16:30 · Hall A', locationSource: 'Program' },
    contact: { ...entry(id).contact, saved: true },
  }));
  const session = new ConferenceSession({ demo: true, listAttendees: async () => people }, () => {});
  await session.load('demo', { saved: true });
  await session.act('agenda');
  assert.equal(session.view('').agendaOpen, true);
  assert.deepEqual(session.view('').savedAgenda.groups.map(group => group.time), ['11:00', '16:30']);
  await session.act('open-person', 'earlier');
  assert.equal(session.view('').agendaOpen, false);
  assert.equal(session.view('').mode, 'saved');
  assert.equal(session.view('').person.id, 'earlier');
});

test('legacy cards avoid date-specific demo questions and keep the source that supports the claim', () => {
  const match = { url: 'https://example.test/agenda', label: 'Organizer agenda', quote: 'Taylor presents an Acme demo.' };
  const person = { attendance: 'speaker', company: 'Acme', opener: 'What are you showing with Acme today?', reason: match.quote,
    sources: [{ url: 'https://example.test/profile', label: 'Public profile', quote: 'Taylor is an engineer.' }, match, match,
      { url: 'javascript:example', label: 'Unsupported reference', quote: match.quote }] };
  const evidence = contactEvidence(person);
  assert.deepEqual(evidence.primary, match);
  assert.equal(evidence.more.length, 1);
  assert.equal(contactOpener(person), 'What inspired your demo with Acme?');
});

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, appType: 'custom', logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
});
const luma = await vite.ssrLoadModule('/server/luma.ts');
const discovery = await vite.ssrLoadModule('/server/discovery.ts');
after(() => vite.close());

const originalFetch = globalThis.fetch;
const originalEnv = { EXA_API_KEY: process.env.EXA_API_KEY, OPENAI_API_KEY: process.env.OPENAI_API_KEY, X_BEARER_TOKEN: process.env.X_BEARER_TOKEN };
before(() => { delete process.env.EXA_API_KEY; delete process.env.OPENAI_API_KEY; delete process.env.X_BEARER_TOKEN; });
after(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
});

const eventUrl = 'https://luma.com/demo-day';
const event = {
  id: 'evt_demo', name: 'Demo Day', url: eventUrl, start: '2026-11-24T10:00:00Z',
  end: '2026-11-24T18:00:00Z', city: 'Berlin', timezone: 'Europe/Berlin', detail: '',
};

function pageData(overrides = {}) {
  return {
    event: { api_id: 'evt_demo', name: 'Demo Day', start_at: event.start, end_at: event.end,
      timezone: event.timezone, geo_address_info: { city: event.city } },
    hosts: [{ api_id: 'host-1', name: 'Ada Lovelace', bio_short: 'Acme host', linkedin_handle: 'ada', twitter_handle: '@ada' }],
    featured_guests: [{ api_id: 'guest-1', name: 'Grace Hopper', bio_short: 'Compiler pioneer', linkedin_handle: 'https://linkedin.com/in/grace', twitter_handle: 'grace_h' }],
    description_mirror: overrides.description_mirror ?? { type: 'doc', content: [
      { type: 'heading', content: [{ text: 'Demo block 10:00 - 11:00' }] },
      { type: 'paragraph', content: [{ text: 'Acme, Alan Turing' }] },
      { type: 'paragraph', content: [{ text: 'OtherCo, Ada Lovelace' }] },
      { type: 'heading', content: [{ text: 'Panellists:' }] },
      { type: 'paragraph', content: [{ text: 'Grace Hopper, Moderator' }] },
    ] },
  };
}
function html(data = pageData()) {
  return `<html><body><span>0 guests</span><script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { initialData: { data } } } })}</script></body></html>`;
}
function response(body, status = 200, headers = {}) { return new Response(body, { status, headers }); }

test('finds the verified Luma title after a spelling error and rejects unrelated titles', async t => {
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = String(input);
    if (url === 'https://api.exa.ai/search') {
      const { query } = JSON.parse(init.body);
      const results = query.includes('Daz') ? [] : [
        { url: 'https://luma.com/unrelated' }, { url: eventUrl },
      ];
      return response(JSON.stringify({ results }));
    }
    const data = pageData();
    data.event.name = url === eventUrl ? '2026 Super Demo Day' : 'Super Design Summit';
    data.event.api_id = url === eventUrl ? event.id : 'evt_unrelated';
    return response(html(data));
  });
  process.env.EXA_API_KEY = 'test-exa';
  try {
    const matches = await discovery.resolveEvents({ eventName: 'Super Demo Daz', eventUrl: '', city: 'Berlin', date: '' });
    assert.deepEqual(matches.map(match => match.name), ['2026 Super Demo Day']);
  } finally { delete process.env.EXA_API_KEY; }
});

test('parses anonymous Luma agenda plus host and featured fields, without fake hidden count', () => {
  const result = luma.parseLumaPage(html(), eventUrl);
  assert.deepEqual(result.people.map(p => p.name), ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Ada Lovelace', 'Grace Hopper']);
  assert.equal(result.people[0].attendance, 'host');
  assert.equal(result.people[1].attendance, 'featured');
  assert.equal(result.people.filter(p => p.name === 'Ada Lovelace').length, 2, 'same name with a different company stays separate');
  assert.equal(result.people.some(p => p.name === '0 guests'), false);
  assert.equal(result.people.find(p => p.name === 'Alan Turing').place, '10:00 - 11:00');
});

test('merges an agenda row only when the profile corroborates the company', () => {
  const data = pageData({ description_mirror: { type: 'doc', content: [{ type: 'heading', content: [{ text: 'Demo block 10:00 - 11:00' }] }, { type: 'paragraph', content: [{ text: 'Acme, Ada Lovelace' }] }] } });
  const result = luma.parseLumaPage(html(data), eventUrl);
  assert.equal(result.people.filter(p => p.name === 'Ada Lovelace').length, 1);
  assert.equal(result.people.find(p => p.name === 'Ada Lovelace').company, 'Acme');
  assert.equal(result.people.find(p => p.name === 'Ada Lovelace').sources.length, 2);
});

test('Luma roster descriptions complete existing profiles and support investor matching', async () => {
  const data = pageData({ description_mirror: { type: 'doc', content: [
    { type: 'heading', content: [{ text: '🎙️ Hosts' }] },
    { type: 'paragraph', content: [
      { text: 'Santiago Zavala · Managing Partner, 500 Global' }, { type: 'hard_break' },
      { text: 'Regina Zurutuza · Partner, 500 Global' }, { type: 'hard_break' },
      { text: 'Ada Lovelace — Partner at Acme Law' },
    ] },
    { type: 'heading', content: [{ text: 'About the venue' }] },
    { type: 'paragraph', content: [{ text: 'Ada Lovelace · Partner, 500 Global' }] },
  ] } });
  data.hosts.push(
    { api_id: 'host-2', name: 'Santiago Zavala', bio_short: '', linkedin_handle: 'santiago' },
    { api_id: 'host-3', name: 'Regina Zurutuza', bio_short: '' },
  );
  const { people } = luma.parseLumaPage(html(data), eventUrl);
  const hosts = people.filter(person => person.attendance === 'host');
  assert.deepEqual(hosts.map(person => [person.id, person.role, person.company]), [
    ['luma:host-1', 'Partner', 'Acme Law'],
    ['luma:host-2', 'Managing Partner', '500 Global'],
    ['luma:host-3', 'Partner', '500 Global'],
  ]);
  assert.equal(hosts[0].bio, 'Acme host');
  assert.equal(hosts[1].socials.linkedin, 'santiago');

  const { parseIntent } = await vite.ssrLoadModule('/server/models.ts');
  const { rankPeople } = await vite.ssrLoadModule('/server/ranking.ts');
  const intent = await parseIntent(eventUrl + ' Find investors', '');
  const matches = await rankPeople(people, intent, '', async () => null);
  assert.deepEqual(matches.map(match => match.id), ['luma:host-2', 'luma:host-3']);
  assert.ok(matches.every(match => match.reason.includes('500 Global')));
});

test('links a public workshop investor list to the reception named in its program', async t => {
  const reception = { ...event, name: 'Founder & Investor Reception', start: '2026-11-24T12:00:00Z', end: '2026-11-24T13:00:00Z' };
  const workshopUrl = 'https://luma.com/pitch-workshop';
  const unrelatedUrl = 'https://luma.com/other-workshop';
  const oldUrl = 'https://luma.com/last-year';
  const paragraph = (...content) => ({ type: 'paragraph', content: content.map(item => typeof item === 'string' ? { text: item } : item) });
  const link = (text, href) => ({ text, marks: [{ type: 'link', attrs: { href } }] });
  const document = (...content) => ({ type: 'doc', content });
  const buildPage = (info, description) => ({ ...pageData({ description_mirror: description }),
    event: { api_id: info.id, name: info.name, start_at: info.start, end_at: info.end,
      timezone: info.timezone, geo_address_info: { city: info.city } } });
  const target = buildPage(reception, document(paragraph('Date & Time: November 24, 2026 · 2:00pm – 3:00pm'),
    paragraph('After ', link('Pitch workshop', workshopUrl), '. Also see ',
    link('another workshop', unrelatedUrl), ' and ', link('last year', oldUrl), '. https://example.com/elsewhere')));
  const statedParticipation = 'After the rotations, the founders join our investors at the networking reception.';
  const workshop = (id, name, participation, start = '2026-11-24T11:00:00Z', end = reception.end) => buildPage(
    { ...reception, id, name: 'Pitch Workshop', start, end },
    document(paragraph('Hour 2: Founder–Investor Reception (2:00pm – 3:00pm)', { type: 'hard_break' }, participation),
      paragraph('Investor list (subject to change):'), { type: 'ordered_list', content: [
        { type: 'list_item', content: [paragraph(link(name, 'https://www.linkedin.com/in/' + id), ' (Example Ventures) Expertise on AI')] },
      ] }, paragraph(link('Other event', 'https://luma.com/third-hop'))));
  const pages = new Map([[eventUrl, target], [workshopUrl, workshop('workshop', 'Jane Doe', statedParticipation)],
    [unrelatedUrl, workshop('unrelated', 'Other Person', 'The reception is a chance to meet people.')],
    [oldUrl, workshop('old', 'Past Person', statedParticipation, '2025-11-24T11:00:00Z', '2025-11-24T13:00:00Z')]]);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(String(url));
    const headers = new Headers(options.headers);
    assert.equal(headers.has('authorization') || headers.has('cookie'), false);
    assert.ok(pages.has(String(url)), 'Only directly linked Luma events should be read');
    return response(html(pages.get(String(url))));
  });
  const people = await discovery.collectEvent(reception);
  assert.deepEqual(calls.sort(), [...pages.keys()].sort());
  assert.deepEqual(people.map(person => person.name), ['Ada Lovelace', 'Grace Hopper', 'Jane Doe']);
  const investor = people[2];
  assert.equal(investor.attendance, 'announced');
  assert.equal(investor.role, 'Investor');
  assert.equal(investor.company, 'Example Ventures');
  assert.equal(investor.socials.linkedin, 'workshop');
  assert.ok(investor.sources.some(source => source.url === workshopUrl && source.quote.includes('Jane Doe')));
  assert.ok(investor.sources.some(source => source.url === workshopUrl && source.quote.includes(statedParticipation)));
});

test('rejects explicit non-Luma URLs before making a network request', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error('network should not be called'); };
  await assert.rejects(luma.fetchLuma('https://example.com/demo-day'), /Enter a public Luma event link/);
  assert.equal(calls, 0);
});

test('requires X authorship and excludes retweets from attendance announcements', () => {
  const users = [{ id: '1', name: 'Real Person', username: 'real' }, { id: '2', name: 'Other Person', username: 'other' }];
  const people = discovery.xAnnouncements(event, [
    { id: '100', author_id: '1', text: 'I am attending Demo Day https://luma.com/demo-day', created_at: event.start },
    { id: '101', author_id: '1', text: 'RT @other I am attending Demo Day https://luma.com/demo-day', created_at: event.start },
    { id: '102', author_id: '2', text: 'I am attending Demo Day https://luma.com/demo-day', created_at: event.start, referenced_tweets: [{ type: 'retweeted' }] },
  ], users);
  assert.deepEqual(people.map(p => p.name), ['Real Person']);
});

test('keeps Luma people when X and Exa adapters fail', async () => {
  process.env.X_BEARER_TOKEN = 'test-token';
  process.env.EXA_API_KEY = 'test-exa';
  process.env.OPENAI_API_KEY = 'test-openai';
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url) === eventUrl) return response(html());
    throw Error('adapter unavailable');
  };
  const people = await discovery.collectEvent(event);
  assert.ok(people.some(p => p.name === 'Ada Lovelace' && p.attendance === 'host'));
  assert.ok(people.some(p => p.name === 'Grace Hopper' && p.attendance === 'featured'));
  assert.ok(calls.some(url => url === eventUrl));
  assert.equal(calls.some(url => url.includes('api.x.com') || url.includes('api.exa.ai')), true);
});

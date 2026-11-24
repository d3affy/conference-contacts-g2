import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());

const { normalizeFacets, shortlist, rankPeople } = await vite.ssrLoadModule('/server/ranking.ts');
const { transcribeWav } = await vite.ssrLoadModule('/server/models.ts');

const intent = (overrides = {}) => ({
  eventName: 'Demo', eventUrl: '', city: '', date: '', goal: 'Find investors', upcoming: false,
  requiredRoles: [], roles: [], topics: [], stages: [], geographies: [], ...overrides,
});

function candidate(id, overrides = {}) {
  return {
    id, name: `Person ${id}`, role: 'Founder', company: `Company ${id}`,
    bio: 'Builds useful products for startups.', socials: {}, place: 'Berlin', locationSource: 'public bio',
    sources: [{ url: `https://example.test/${id}`, label: 'Public bio', quote: 'Builds useful products for startups.' }],
    attendance: 'announced', facets: { roles: ['Founder'], topics: ['startup'], stages: [], geographies: ['Berlin'] },
    ...overrides,
  };
}

test('shortlist handles a 10,000-candidate fixture and keeps the mandatory investor match', () => {
  const people = Array.from({ length: 10_000 }, (_, n) => candidate(`person-${String(n).padStart(5, '0')}`));
  people[9876] = candidate('investor-x', {
    name: 'Ava X', role: 'Investor', company: 'X Capital', bio: 'Investor at X Capital backing early-stage AI startups.',
    facets: { roles: ['Investor'], topics: ['ai', 'startup'], stages: ['seed'], geographies: ['Berlin'] },
    sources: [{ url: 'https://x.example/bio', label: 'Public bio', quote: 'Investor at X Capital backing early-stage AI startups.' }],
  });
  const result = shortlist(people, intent({ requiredRoles: ['инвесторов'], roles: ['инвесторов'], topics: ['ai'], stages: ['seed'], geographies: ['Berlin'] }));
  assert.equal(result.length, 1);
  assert.equal(result[0].company, 'X Capital');
});

test('normalizes Russian and English investor role words', () => {
  const russian = candidate('ru', { role: 'Инвестор', facets: { roles: ['Инвестор'], topics: [], stages: [], geographies: [] } });
  const english = candidate('en', { role: 'Investor', facets: { roles: ['Investor'], topics: [], stages: [], geographies: [] } });
  const result = shortlist([russian, english], intent({ requiredRoles: ['инвесторов'] }));
  assert.deepEqual(result.map(x => x.id).sort(), ['en', 'ru']);
  assert.ok(normalizeFacets(russian).roles.some(x => x === 'investor'));
});

test('scores the four dimensions with weights 45/30/15/10', () => {
  const role = candidate('role', { facets: { roles: ['Investor'], topics: [], stages: [], geographies: [] } });
  const topic = candidate('topic', { facets: { roles: [], topics: ['ai'], stages: [], geographies: [] } });
  const stage = candidate('stage', { facets: { roles: [], topics: [], stages: ['seed'], geographies: [] } });
  const geo = candidate('geo', { facets: { roles: [], topics: [], stages: [], geographies: ['Berlin'] } });
  const result = shortlist([geo, stage, topic, role], intent({ roles: ['Investor'], topics: ['ai'], stages: ['seed'], geographies: ['Berlin'] }));
  assert.deepEqual(result.map(x => x.id), ['role', 'topic', 'stage', 'geo']);
});

test('uses deterministic id ordering for equal scores', () => {
  const result = shortlist([candidate('z'), candidate('a'), candidate('m')], intent());
  assert.deepEqual(result.map(x => x.id), ['a', 'm', 'z']);
});

test('a pre-seed profile does not get credit for seed-stage experience', () => {
  const preSeed = candidate('a-pre-seed', { facets: undefined, bio: 'Founder of a pre-seed company.' });
  const seed = candidate('z-seed', { facets: undefined, bio: 'Founder of a seed-stage company.' });
  assert.deepEqual(shortlist([preSeed, seed], intent({ stages: ['seed'] })).map(p => p.id), ['z-seed', 'a-pre-seed']);
});

test('mentioning investors does not satisfy the mandatory investor role', () => {
  const service = candidate('consultant', { facets: undefined, role: 'I help investors hire engineering teams.', bio: 'Recruiter for venture capital firms.' });
  const investor = candidate('investor', { facets: undefined, role: 'GP at Axci Capital', bio: 'GP at Axci Capital' });
  assert.deepEqual(shortlist([service, investor], intent({ requiredRoles: ['investor'] })).map(p => p.id), ['investor']);
});

test('ranked results expose supported and unconfirmed criteria together', async () => {
  const investor = candidate('gp', { facets: undefined, role: 'GP at Axci Capital', bio: 'GP at Axci Capital' });
  const [result] = await rankPeople([investor], intent({ roles: ['investor'], stages: ['seed'] }), '', async () => null);
  assert.deepEqual(result.match, {
    supported: [{ dimension: 'roles', term: 'investor' }],
    unconfirmed: [{ dimension: 'stages', term: 'seed' }],
  });
});

test('sends at most 20 candidates to the model and returns at most 10 ranked items', async () => {
  const people = Array.from({ length: 10_000 }, (_, n) => candidate(`p-${String(n).padStart(5, '0')}`));
  let input;
  const result = await rankPeople(people, intent(), 'profile', async (_instruction, payload) => {
    input = payload;
    return { items: payload.candidates.slice(0, 10).reverse().map(c => ({ id: c.id, evidenceIndex: 0 })) };
  });
  assert.equal(input.candidates.length, 20);
  assert.equal(result.length,10);
  assert.equal(result[0].id,input.candidates[9].id);
});

test('rejects malformed model output that invents facts and falls back to public bio evidence', async () => {
  const person = candidate('real', {
    bio: 'Public bio says investor in climate software.',
    sources: [{ url: 'https://example.test/real', label: 'Public bio', quote: 'Public bio says investor in climate software.' }],
  });
  const result = await rankPeople([person], intent(), 'profile', async () => ({
    items: [{ id: 'real', evidenceIndex: 99, reason: 'Invented billionaire and crypto expert.' }],
  }));
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'real');
  assert.match(result[0].reason, /available profile evidence|Public bio/i);
  assert.doesNotMatch(result[0].reason, /billionaire|crypto expert/i);
});

test('uses only supplied public bio evidence when the model returns a valid evidence index', async () => {
  const person = candidate('bio', {
    bio: 'Public bio says investor in climate software.',
    sources: [{ url: 'https://example.test/bio', label: 'Public bio', quote: 'Public bio says investor in climate software.' }],
  });
  const result = await rankPeople([person], intent(), 'profile', async () => ({ items: [{ id: 'bio', evidenceIndex: 0 }] }));
  assert.equal(result[0].id, 'bio');
  assert.match(result[0].reason, /Public bio|climate software|investor/i);
});

test('transcribeWav uses the mocked STT endpoint and returns its text', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(options.method, 'POST');
    return { ok: true, async json() { return { text: 'find investors in Berlin' }; } };
  };
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  try { assert.equal(await transcribeWav(Buffer.from('wav')), 'find investors in Berlin'); }
  finally { globalThis.fetch = originalFetch; if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey; }
});

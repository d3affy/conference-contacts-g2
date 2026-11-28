import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankEventSearch } from '../server/event-relevance.ts';

const page = (id, name, description, start) => ({
  event: { id, name, description, start, end: start, city: 'Berlin', venue: 'Factory Berlin', url: `https://events.test/${id}` },
  description,
});

const pages = [
  page('fund', 'Berlin AI Fundraising Night', 'AI founders pitch to investors and meet venture capitalists.', '2027-02-20T18:00:00Z'),
  page('robot', 'Berlin AI Robotics Lab', 'AI robotics builders demo autonomous robots and production systems.', '2027-02-10T18:00:00Z'),
];
const profile = { about: 'Berlin AI builder', goal: '', source_about: '' };

test('identical Berlin AI fixtures rank differently for two owners with different durable goals', async () => {
  const fundraising = await rankEventSearch({}, 'owner-a', 'AI Berlin events', profile, pages, '', [
    { kind: 'goal', text: 'I am looking for fundraising and venture capital investors.' },
  ]);
  const robotics = await rankEventSearch({}, 'owner-b', 'AI Berlin events', profile, pages, '', [
    { kind: 'goal', text: 'I want robotics and autonomous systems.' },
  ]);
  assert.deepEqual(fundraising.map(x => x.event.id), ['fund', 'robot']);
  assert.deepEqual(robotics.map(x => x.event.id), ['robot', 'fund']);
});

test('a current goal overrides a historical interest while preserving the same public discovery set', async () => {
  const result = await rankEventSearch({}, 'owner', 'AI Berlin events', profile, pages, '', [
    { kind: 'interest', text: 'I used to focus on fundraising and venture capital.', historical: true, date: '2023-01-01' },
    { kind: 'goal', text: 'Now I want robotics and autonomous systems.' },
  ]);
  assert.equal(result[0].event.id, 'robot');
});

test('time-only requests do not let profile memory reorder chronological results', async () => {
  const timePages = [page('later', 'Berlin Meetup', 'Community event in Berlin.', '2027-02-20T18:00:00Z'), page('earlier', 'Berlin Meetup', 'Community event in Berlin.', '2027-02-10T18:00:00Z')];
  const result = await rankEventSearch({}, 'owner', 'Berlin events', profile, timePages, 'what time does it start?', [
    { kind: 'goal', text: 'I want fundraising and venture capital.' },
  ]);
  // A topic-free request is intentionally chronological, even with profile context.
  assert.deepEqual(result.map(x => x.event.id), ['earlier', 'later']);
});

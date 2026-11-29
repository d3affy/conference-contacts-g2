import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveEventSource } from '../server/event-search.ts';

const event = (id, name, url, aliases = []) => ({ id, name, url, source_urls: aliases,
  start: '2026-12-01T10:00:00Z', end: '2026-12-01T11:00:00Z', city: 'Berlin', timezone: 'Europe/Berlin', detail: '' });

test('does not bind a redirected event index to its first unrelated candidate', () => {
  const unrelated = event('a', 'Palestinian Founders in Dubai', 'https://events.example/a');
  const target = event('b', 'AI Builders Berlin', 'https://events.example/b');
  assert.equal(resolveEventSource([unrelated, target], { url: 'https://events.example/city/berlin', title: 'AI Builders Berlin' }), target);
  assert.equal(resolveEventSource([unrelated, target], { url: 'https://events.example/city/berlin', title: 'Unrelated city listing' }), undefined);
});

test('preserves direct identity through aliases and single-event pages', () => {
  const target = event('b', 'AI Builders Berlin', 'https://events.example/b', ['https://events.example/original']);
  assert.equal(resolveEventSource([target], { url: 'https://events.example/original', title: 'AI Builders Berlin' }), target);
  assert.equal(resolveEventSource([target], { url: 'https://events.example/original' }), target);
  assert.equal(resolveEventSource([event('wrong', 'Palestinian Founders in Dubai', 'https://events.example/other')],
    { url: 'https://events.example/city/berlin', title: 'AI Builders Berlin' }), undefined);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parallelLinkedinPage } from '../server/parallel-linkedin.ts';

const target = 'https://www.linkedin.com/in/sample-person';
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('extracts the exact fetched URL row from Parallel structuredContent', async () => {
  const result = await parallelLinkedinPage(target, async () => response({ jsonrpc: '2.0', id: 1, result: { structuredContent: { results: [{ url: target, full_content: 'Synthetic Projects\n\nSynthetic project description', acquired_at: '2026-11-29T00:00:00Z' }] } } }), new AbortController().signal);
  assert.deepEqual(result, { url: target, text: 'Synthetic Projects\n\nSynthetic project description', acquiredAt: '2026-11-29T00:00:00.000Z' });
});

test('returns undefined for errors, oversized content, or a non-matching row', async () => {
  const signal = new AbortController().signal;
  assert.equal(await parallelLinkedinPage(target, async () => response({}, 429), signal), undefined);
  assert.equal(await parallelLinkedinPage(target, async () => response({ jsonrpc: '2.0', id: 1, result: { structuredContent: { results: [{ url: target, full_content: 'x'.repeat(500_001) }] } } }), signal), undefined);
  assert.equal(await parallelLinkedinPage(target, async () => response({ jsonrpc: '2.0', id: 1, result: { structuredContent: { results: [{ url: 'https://example.com', full_content: 'wrong' }] } } }), signal), undefined);
  assert.equal(await parallelLinkedinPage('http://www.linkedin.com/in/synthetic', async () => response({}), signal), undefined);
});

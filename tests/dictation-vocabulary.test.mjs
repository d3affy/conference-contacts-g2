import assert from 'node:assert/strict';
import test from 'node:test';
import { dictationTerms } from '../server/dictation-vocabulary.ts';

test('project names take priority over distinct product names in descriptions', () => {
  const terms = dictationTerms([
    {kind:'project', subject:'Atlas Lab', text:'A builder for SkyMarket.'},
    {kind:'project', subject:'echo-board', text:'Integrates with SkyMarket and Linear.'},
    {kind:'topic', text:'Solidity'},
  ]);
  assert.deepEqual(terms, ['Atlas Lab','echo-board','Solidity','SkyMarket','Linear']);
});

test('sources cannot turn a spelling hint into an instruction, URL or unbounded query', () => {
  const facts = [
    {kind:'project', subject:'https://example.test/Secrets', text:'Contact Name@PrivateExample.com or https://example.test/PrivateLink.'},
    ...Array.from({length:100}, (_,i) => ({kind:'project',subject:'Проект '+i+' '+'Я'.repeat(48),text:'A demonstration.'})),
  ];
  const terms = dictationTerms(facts);
  assert.ok(terms.length > 0 && terms.length <= 32);
  assert.ok(terms.every(term=>term.startsWith('Проект ')));
  assert.ok(terms.reduce((bytes,term)=>bytes+'&keyterm='.length+encodeURIComponent(term).length,0)<=1900);
});

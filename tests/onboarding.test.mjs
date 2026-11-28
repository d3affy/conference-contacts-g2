import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeProfileNote, firstProfileQuestion } from '../src/onboarding.ts';

const event={kind:'event',title:'Berlin Pitchathon',draft:{text:'Who should I meet?',context:{event_id:'pitchathon'}}};

test('a short profile note separates the project from the current goal',()=>{
  assert.deepEqual(describeProfileNote('Делаю визуальный редактор, ищу первых клиентов'),{
    about:'Делаю визуальный редактор',goal:'ищу первых клиентов',
  });
  assert.deepEqual(describeProfileNote('Designing for early startups'),{about:'Designing for early startups',goal:''});
});

test('the first question uses the actual upcoming event without inventing one or a city',()=>{
  const profile={about:'Делаю визуальный редактор',goal:'ищу первых клиентов'};
  const first=firstProfileQuestion(profile,event);
  assert.match(first.text,/Berlin Pitchathon/);
  assert.match(first.text,/визуальный редактор/);
  assert.match(first.text,/первых клиентов/);
  assert.deepEqual(first.context,{event_id:'pitchathon'});
  assert.match(firstProfileQuestion(profile).text,/мероприятия/);
  assert.equal(firstProfileQuestion({about:'',goal:''}),undefined);
});

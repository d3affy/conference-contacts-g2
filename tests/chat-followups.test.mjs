import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localFollowups } from '../server/chat-research.ts';
import { selectFollowups } from '../server/chat-followups.ts';

const programme={meetings:[{title:'Office hours'}],talks:[{title:'Founder session'}]};

test('local fallback stays neutral instead of inferring an organizer or investor goal',()=>{
  const followups=localFollowups('',programme,'I am looking to meet investors at this event',false);
  assert.doesNotMatch(followups.map(item=>item.text).join(' '),/organizer|организатор|investor|инвестор/i);
});

test('local fallback does not infer organizer contact from a venue question',()=>{
  const followups=localFollowups('Alex',programme,'Where is the event venue?',false);
  assert.doesNotMatch(followups.map(item=>item.text).join(' '),/contact|связаться/i);
});

test('targeted model contact step survives broad covered topics but not an exact repeat',()=>{
  const items=[
    {intent:'logistics',text:'How can I contact the event organizer about access?'} ,
    {intent:'logistics',text:'Where is the event venue?'}
  ];
  assert.deepEqual(selectFollowups(items.slice(0,1),['How can I contact the event organizer about access?'],['logistics']),[]);
  assert.deepEqual(selectFollowups(items,[],['logistics']).slice(0,1),[{...items[0],intent:'contact'}]);
});

test('a broad organizer question remains suppressed when logistics is covered',()=>{
  const followups=localFollowups('Alex',programme,'How can I contact the event organizer?',false);
  assert.equal(followups[0].intent,'logistics');
});

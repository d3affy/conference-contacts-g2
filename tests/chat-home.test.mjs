import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatHome } from '../src/chat-home.ts';

const now=Date.parse('2026-11-26T10:00:00Z');
const meeting={id:'calendar-id',title:'Demo Day',provider:'google_calendar',
  starts_at:'2026-11-27T09:00:00Z',event_url:'https://luma.com/demo'};
const event=(title,url,overrides={})=>({event_id:url,title,url,seen_at:'2026-11-26T08:00:00Z',...overrides});
const lookup=(id,subject,created_at,outcome='supported')=>({id,thread_id:'thread-'+id,created_at,question:'Who is this?',
  brief:{id:'brief-'+id,subject,title:subject,answer:{outcome,evidence:[]}}});

test('chat home keeps dated events ahead of recent lookups and deduplicates sources',()=>{
  const model=chatHome([meeting,{...meeting,id:'past',starts_at:'2026-10-25T10:00:00Z'}],[
    event('Demo Day',meeting.event_url,{starts_at:meeting.starts_at}),
    event('Design Meetup','https://luma.com/design',{starts_at:'2026-11-28T09:00:00Z'}),
    event('Previous Forum','https://luma.com/forum'),
  ],[
    lookup('mira-new','Mira Lee | Runbook','2026-11-26T09:30:00Z'),
    lookup('mira-old','mira lee | runbook','2026-11-25T09:00:00Z'),
    lookup('ignored','Old Person','2026-09-01T09:00:00Z'),
    lookup('hidden','Removed Person','2026-11-26T09:45:00Z','unavailable'),
  ],now);
  assert.deepEqual(model.cards.map(card=>card.title),['Demo Day','Design Meetup','Mira Lee','Previous Forum']);
  assert.deepEqual(model.cards.filter(card=>card.isUpcoming).map(card=>card.title),['Demo Day','Design Meetup']);
  assert.deepEqual(model.cards[2].action,{briefId:'brief-mira-new',threadId:'thread-mira-new'});
  assert.equal(model.suggestions.find(item=>item.id==='person').draft.text,'What should I know about Mira Lee from Runbook?');
  assert.deepEqual(model.suggestions.find(item=>item.id==='meeting').draft.context,{meeting_id:'calendar-id'});
});

test('an empty chat home offers editable prompts without inventing cards or context',()=>{
  const result=chatHome([],[],[],now);
  assert.deepEqual(result.cards,[]);
  assert.deepEqual(result.suggestions.map(item=>item.id),['person','event','meeting']);
  assert.ok(result.suggestions.every(item=>item.draft.text.endsWith(' ')&&item.draft.context===undefined));
});

test('chat home keeps additional events and people available after the first four cards',()=>{
  const result=chatHome([meeting,
    {...meeting,id:'review',title:'Design Review',event_url:undefined,starts_at:'2026-11-28T09:00:00Z'},
    {...meeting,id:'offsite',title:'Team Offsite',event_url:undefined,starts_at:'2026-11-30T09:00:00Z'},
  ],[event('Previous Forum','https://luma.com/forum')],[
    lookup('mira','Mira Lee | Runbook','2026-11-26T09:30:00Z'),
    lookup('alex','Alex Rivera','2026-11-26T09:00:00Z'),
  ],now);
  assert.deepEqual(result.cards.map(card=>card.title),[
    'Demo Day','Design Review','Mira Lee','Previous Forum','Team Offsite','Alex Rivera',
  ]);
});

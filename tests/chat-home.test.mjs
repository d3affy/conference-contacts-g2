import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatHome,historyItemKind } from '../src/chat-home.ts';

const now=Date.parse('2026-11-26T10:00:00Z');
const meeting={id:'calendar-id',title:'Demo Day',provider:'google_calendar',
  starts_at:'2026-11-27T09:00:00Z',event_url:'https://luma.com/demo'};
const event=(title,url,overrides={})=>({event_id:url,title,url,seen_at:'2026-11-26T08:00:00Z',...overrides});
const lookup=(id,subject,created_at,outcome='supported')=>({id,thread_id:'thread-'+id,created_at,question:'Who is this?',
  brief:{id:'brief-'+id,subject,title:subject,answer:{outcome,evidence:[]}}});

test('history categorizes person and event lookups using the same distinctions as Chat',()=>{
  const lumaEvidence={url:'https://luma.com/demo',label:'Luma · Demo Day'};
  const person=lookup('person','Mira Lee | Runbook',new Date(now).toISOString());
  person.brief.answer.evidence=[lumaEvidence];
  const event=lookup('event','',new Date(now).toISOString());
  event.brief.answer.evidence=[lumaEvidence];
  assert.equal(historyItemKind(person),'person');
  assert.equal(historyItemKind(event),'event');
  assert.equal(historyItemKind({...person,question:'Who should I meet at Demo Day?'}),'event');
  assert.equal(historyItemKind({...person,question:'Help me prep for Weekly sync.'}),'meeting');
  assert.equal(historyItemKind({...event,brief:{...event.brief,answer:{outcome:'partial',evidence:[]}}}),'question');
});

test('a saved brief reuses the History icon with or without its original question',()=>{
  const person=lookup('person','Mira Lee | Runbook',new Date(now).toISOString());
  const event=lookup('event','',new Date(now).toISOString());
  event.brief.answer.evidence=[{url:'https://luma.com/demo',label:'Luma · Demo Day'}];
  assert.equal(historyItemKind({brief:person.brief}),'person');
  assert.equal(historyItemKind({brief:event.brief}),'event');
  assert.equal(historyItemKind({brief:person.brief,question:'Help me prep for Weekly sync.'}),'meeting');
});

test('chat home deduplicates calendar and Luma events and uses recent people only for suggestions',()=>{
  const model=chatHome([{...meeting,event_url:'https://lu.ma/demo/?utm_source=calendar'},
    {...meeting,id:'past',starts_at:'2026-10-25T10:00:00Z'}],[
    event('Demo Day on Luma',meeting.event_url,{starts_at:meeting.starts_at}),
    event('Design Meetup','https://luma.com/design',{starts_at:'2026-11-28T09:00:00Z'}),
    event('Previous Forum','https://luma.com/forum'),
  ],[
    lookup('mira-new','Mira Lee | Runbook','2026-11-26T09:30:00Z'),
    lookup('mira-old','mira lee | runbook','2026-11-25T09:00:00Z'),
    lookup('ignored','Old Person','2026-09-01T09:00:00Z'),
    lookup('hidden','Removed Person','2026-11-26T09:45:00Z','unavailable'),
  ],now);
  assert.deepEqual(model.cards.map(card=>card.title),['Demo Day','Design Meetup']);
  assert.deepEqual(model.suggestions.find(item=>item.id==='person').draft,{
    text:'Which of Mira Lee’s projects can I look at?',context:{brief_id:'brief-mira-new'},
  });
  assert.deepEqual(model.suggestions.find(item=>item.id==='meeting').draft.context,{meeting_id:'calendar-id'});
});

test('an empty chat home offers editable prompts without inventing cards or context',()=>{
  const result=chatHome([],[],[],now);
  assert.deepEqual(result.cards,[]);
  assert.deepEqual(result.suggestions.map(item=>item.id),['person','event','meeting']);
  assert.ok(result.suggestions.every(item=>item.draft.text.endsWith(' ')&&item.draft.context===undefined));
});

test('chat home shows only the three nearest future events across both sources',()=>{
  const result=chatHome([meeting,
    {...meeting,id:'review',title:'Design Review',event_url:undefined,starts_at:'2026-11-28T09:00:00Z'},
    {...meeting,id:'offsite',title:'Team Offsite',event_url:undefined,starts_at:'2026-11-30T09:00:00Z'},
  ],[
    event('Past Forum','https://luma.com/forum',{starts_at:'2026-11-25T09:00:00Z'}),
    event('Design Meetup','https://luma.com/design',{starts_at:'2026-11-26T18:00:00Z'}),
    event('Future Forum','https://luma.com/future',{starts_at:'2026-11-29T09:00:00Z'}),
    event('Missing date','https://luma.com/undated',{ends_at:'2026-12-01T09:00:00Z'}),
  ],[lookup('mira','Mira Lee | Runbook','2026-11-26T09:30:00Z')],now);
  assert.deepEqual(result.cards.map(card=>card.title),[
    'Design Meetup','Demo Day','Design Review',
  ]);
  assert.deepEqual(result.upcoming.map(card=>card.title),[
    'Design Meetup','Demo Day','Design Review','Future Forum','Team Offsite',
  ]);
  assert.deepEqual(result.cards[0].draft.context,{event_id:'https://luma.com/design'});
  assert.deepEqual(result.cards[1].draft.context,{meeting_id:'calendar-id'});
});

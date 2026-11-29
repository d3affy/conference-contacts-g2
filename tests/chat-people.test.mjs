import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from 'cheerio';
import { renderChatTurn } from '../src/chat-ui.ts';

test('grounded chat people render as person brief entry points without attendance labels',()=>{
  const $=load(renderChatTurn({id:'turn',question:'Who is involved?',state:'done',brief:{id:'answer',answer:{
    outcome:'supported',hud:'A lead is listed.',detail:'A lead is listed.',evidence:[],missing:[],
    people:[{brief_id:'person-brief',name:'Alex Rivera',role:'Organizer',organization:'Example Labs',url:'https://example.test/alex'}]
  }}},{showBrief:false}));
  const button=$('[data-action="chat-person"]');
  assert.equal(button.attr('data-id'),'person-brief');
  assert.equal(button.find('strong').text(),'Alex Rivera');
  assert.match(button.text(),/Organizer · Example Labs/);
  assert.doesNotMatch(button.text(),/attending|attendee/i);
});

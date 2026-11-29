import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatTools,observedPublicLinks } from '../server/chat-tools.ts';

test('retains only followable observed official links, including linked Luma registration', () => {
  const text = 'Team page https://company.com/team and RSVP https://lu.ma/ai-night?utm_source=x ' +
    'private https://company.com/login and unrelated https://evil.com/list';
  assert.deepEqual(observedPublicLinks(text, 'https://company.com/about'), [
    'https://company.com/team', 'https://lu.ma/ai-night',
  ]);
});

test('does not invent links from non-URL text', () => {
  assert.deepEqual(observedPublicLinks('Register on the official site later.', 'https://company.com/about'), []);
});

test('team lookup requires an observed organization and retains late highlights for a follow-up read',async()=>{
  const requests=[];
  const quote='Jane Rivera is a managing partner at Meridian Ventures and previously led the payments practice.';
  const url='https://meridian.com/team';
  const budget={call:async (_provider,_cost,_tariff,run)=>run(AbortSignal.timeout(2000))};
  const tools=new ChatTools(budget,{exa:'fixture'},async (input,options)=>{
    requests.push(JSON.parse(options.body));
    return Response.json({results:[{url,title:'Our team',text:'About the firm. '.repeat(150),highlights:[quote]}]});
  });
  const listing=tools.mark({url:'https://conference.com/agenda',title:'Demo day',text:'Hosted by Meridian Ventures',channel:'web'});
  const denied=await tools.invoke('search_organization_people',{source:listing.id,organization:'Unrelated organization'});
  assert.equal(denied.status,'policy_blocked');
  assert.equal(requests.length,0);
  const found=await tools.invoke('search_organization_people',{source:listing.id,organization:'Meridian Ventures'});
  assert.match(requests[0].query,/Meridian Ventures/);
  const read=await tools.invoke('read_source',{source:found.items[0].id});
  assert.ok(read.items.some(s=>s.url===url&&s.text===quote&&!s.lead));
});

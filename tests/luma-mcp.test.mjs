import assert from 'node:assert/strict';
import {test} from 'node:test';
import {listLumaPersonalEvents} from '../server/luma-mcp.ts';

function fixture(pages,{eventsAsText=false,sse=false}={}) {
  const calls=[];
  const fetcher=async (url,opts)=>{
    assert.equal(url,'https://mcp.luma.com');
    assert.equal(opts.headers.Authorization,'Bearer sample');
    const request=JSON.parse(opts.body);
    calls.push(request);
    if(request.method==='notifications/initialized') {
      assert.equal(request.id,undefined);
      return new Response(null,{status:202});
    }
    const page=request.method==='initialize'?null:pages.shift();
    if(page instanceof Error)throw page;
    const result=request.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}}}:
      eventsAsText?{content:[{type:'text',text:JSON.stringify(page)}]}:{structuredContent:page};
    const data=JSON.stringify({jsonrpc:'2.0',id:request.id,result});
    return new Response(sse?'event: message\ndata: '+data+'\n\n':data,{headers:{
      'Content-Type':sse?'text/event-stream':'application/json','Mcp-Session-Id':'sample-session'}});
  };
  return {calls,fetcher};
}
const event={id:'evt-one',name:'Demo Night',start_at:'2026-12-01T20:00:00+01:00',url:'berlin-demo',visibility:'public'};
test('reads only personal future events, including pagination in text content over SSE',async()=>{
  const {fetcher,calls}=fixture([{entries:[{event,approval_status:'approved'}],next_cursor:'page-2'},
    {entries:[{...event,id:'other',visibility:'private',status:'waitlisted',location:'Room 5'}]}],{eventsAsText:true,sse:true});
  const [first,second]=await listLumaPersonalEvents('sample',fetcher);
  assert.equal(first.status,'confirmed');assert.equal(first.start,'2026-12-01T19:00:00.000Z');
  assert.equal(first.url,'https://luma.com/berlin-demo');assert.equal(first.publicUrl,true);
  assert.equal(second.status,'waitlisted');assert.equal(second.publicUrl,false);
  assert.deepEqual(calls.map(x=>x.method),['initialize','notifications/initialized','tools/call','tools/call']);
  assert.deepEqual(calls.slice(2).map(x=>x.params),[
    {name:'list_events',arguments:{period:'future',limit:50}},{name:'list_events',arguments:{period:'future',limit:50,cursor:'page-2'}}]);
});
test('an incomplete or malformed snapshot cannot erase a previous sync', async()=>{
  for(const pages of [[{events:[],has_more:true}],[{events:[],next_cursor:'same'},{events:[],next_cursor:'same'}],
    [{events:[{...event,start_at:'yesterday'}]}],[{}],[{events:[],next_cursor:'next'},Error('offline')]]) {
    await assert.rejects(listLumaPersonalEvents('sample',fixture(pages).fetcher));
  }
  assert.deepEqual(await listLumaPersonalEvents('sample',fixture([{events:[]}]).fetcher),[]);
});
test('unknown registration or visibility does not imply a confirmed RSVP or published event',async()=>{
  const rows=await listLumaPersonalEvents('sample',fixture([{events:[{...event,visibility:undefined},
    {...event,id:'other',canceled_at:'2026-11-30T13:00:00Z',approval_status:'approved'}]}]).fetcher);
  assert.equal(rows[0].status,'unknown');assert.equal(rows[0].publicUrl,false);assert.equal(rows[1].status,'cancelled');
});

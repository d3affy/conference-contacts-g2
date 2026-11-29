import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from 'cheerio';
import { ChatTools,publicQuery } from '../server/chat-tools.ts';
import { responsesTurn,hostedWeb } from '../server/runtime/chat-protocol.ts';
import { scopedCodexTools } from '../server/runtime/codex-turn.ts';
import { needsIdentityHint,publicAttendance,publicNameQuery,readableExcerpt,sourceMatchesName } from '../server/chat-research.ts';
import { briefFacts,renderChatTurn } from '../src/chat-ui.ts';
import { selectFollowups } from '../server/chat-followups.ts';

const uncappedFixture={call:async (_service,_price,_tariff,invoke)=>invoke(AbortSignal.timeout(2000))};

test('a multi-step lookup can finish after six tools and receives complete JSON for long results',async()=>{
  const tool={name:'read_source',description:'Read an observed page',inputSchema:{type:'object',properties:{}}};
  const pages=Array.from({length:5},(_,i)=>({id:'S'+(i+1),url:'https://example.com/'+i,text:'Details '.repeat(300)}));
  let rounds=0;
  const answer=await responsesTurn(uncappedFixture,'synthetic','Research the people named in this programme',[tool],
    async()=>({items:pages}),async (_url,options)=>{
      const body=JSON.parse(options.body);
      for(const item of body.input.filter(i=>i.type==='function_call_output'))
        assert.deepEqual(JSON.parse(item.output).items.map(s=>s.id),pages.map(s=>s.id));
      const output=++rounds<=6?[{type:'function_call',call_id:'call-'+rounds,name:'read_source',arguments:'{}'}]:
        [{type:'message',content:[{type:'output_text',text:'{"done":true}'}]}];
      if(rounds===7)assert.equal(body.tool_choice,'none');
      return Response.json({status:'completed',output});
    });
  assert.deepEqual(answer,{done:true});
});

test('chat shows a direct answer while retaining the first-person source in its citation',()=>{
  const quote='I build frontend products with a focus on interaction and usability.';
  const html=briefFacts({title:'Alex Example',answer:{
    detail:quote,evidence:[{id:'source',label:'Portfolio',url:'https://example.com/portfolio',excerpt:quote}],
    facts:[{text:quote,evidence_id:'source'}],
    reply:[{kind:'fact',text:'Alex Example builds frontend products with a focus on interaction and usability.',evidence_ids:['source']}],
  }},true);
  assert.match(html,/<p>Alex Example builds frontend products/);
  assert.doesNotMatch(html,/<p>I build/);
  assert.match(html,/https:\/\/example\.com\/portfolio/);
});

test('event cards are separate chat messages after the answer and its links',()=>{
  const events=[{name:'Product Demo Night',brief_id:'demo-night'},{name:'AI Product Builders',brief_id:'ai-builders'}];
  const eventCard=(event,id)=>'<section data-event="'+id+'">'+event.name+'</section>';
  const turn={id:'request',question:'Where should I meet product teams?',state:'done',brief:{id:'answer',answer:{
    outcome:'supported',detail:'Two meetups fit your goal.',evidence:[],
    event_links:[{label:'Published programme',url:'https://example.com/programme'}],
  }}};

  for(const result of [{events},{event:{...events[0],brief_id:undefined}}]) {
    const $=load(renderChatTurn({...turn,brief:{...turn.brief,answer:{...turn.brief.answer,...result}}},{eventCard}));
    const reply=$('article > .bubble-assistant');
    assert.match(reply.text(),/Two meetups fit your goal\./);
    assert.equal(reply.find('a').attr('href'),'https://example.com/programme');
    assert.equal(reply.find('[data-event]').length,0);
    assert.deepEqual(reply.nextAll('[data-event]').toArray().map(card=>$(card).text()),
      (result.events ?? [result.event]).map(event=>event.name));
  }
});

test('Ask shows the exact saved Brief value alongside the assistant reply',()=>{
  const text='Как вы собираете отзывы о <прототипах>?';
  const turn={id:'rewrite',question:'Перепиши вопрос для знакомства',state:'done',brief:{id:'result',
    answer:{outcome:'partial',detail:'Обновил «С чего начать разговор» в Brief.',evidence:[]}}};
  const $=load(renderChatTurn({...turn,topic_change:{action:'set_conversation',text}},{showBrief:false}));
  const reply=$('.bubble-assistant');
  assert.equal(reply.children('p').text(),'Conversation starter updated in Brief.');
  assert.equal(reply.find('.topic-change strong').text(),'Conversation starter');
  assert.equal(reply.find('.topic-change p').text(),text);
  assert.equal(reply.find('.topic-change p').children().length,0);
  assert.doesNotMatch(renderChatTurn(turn),/class="talk topic-change"/);
});

test('Ask presents stored Brief proposals with English actions and the original note',()=>{
  const text='Мира попросила ссылку на прототип';
  const turn={id:'proposal',question:text,state:'done',brief:{id:'result',
    answer:{outcome:'partial',detail:'Добавить это в заметки в Brief?',evidence:[]}},
    topic_proposal:{edit:{action:'add_note',text},version:0}};
  const $=load(renderChatTurn(turn,{showBrief:false}));
  const reply=$('.bubble-assistant');
  assert.equal(reply.children('p').text(),'Add this to your Brief notes?');
  assert.equal(reply.find('blockquote').text(),text);
  assert.deepEqual(reply.find('button').toArray().map(button=>$(button).text()),['Add note','Cancel']);
  assert.equal(reply.find('button').last().attr('data-id'),'proposal|reject');
});

test('suggestions exclude bilingual paraphrases, already asked intents and duplicate proposals',()=>{
  const suggestions=selectFollowups([
    {text:'How could I break the ice with them?',intent:'details'},
    {text:'Как коротко представиться при встрече?',intent:'intro'},
    {text:'Which of Alex’s projects can I look at?',intent:'projects'},
    {text:'Can I see their portfolio?',intent:'details'},
    {text:'Where could I meet Alex at the event?',intent:'logistics'},
    {text:'Read <a>this question</a>?',intent:'details'},
  ],['How should I introduce myself?'],['conversation']);
  assert.deepEqual(suggestions.map(item=>item.intent),['projects','logistics']);
});

test('an original public event announcement must match the event and speak for its author',()=>{
  const confirmed={channel:'x',postKind:'original',text:"I'll be speaking at #ExampleConf2027 this summer."};
  const sideEvent={...confirmed,text:'A sponsor is throwing a dinner near Example Conf 2027.'};
  assert.equal(publicAttendance(confirmed,confirmed.text,'Example Conf 2027'),true);
  assert.equal(publicAttendance(confirmed,confirmed.text,'Example Conf 2026'),false);
  assert.equal(publicAttendance(sideEvent,sideEvent.text,'Example Conf 2027'),false);
  assert.equal(publicAttendance({...confirmed,postKind:'repost'},confirmed.text,'Example Conf 2027'),false);
  assert.equal(publicAttendance({...confirmed,text:confirmed.text+' I am speaking at an unrelated event.'},
    'I am speaking at an unrelated event.','Example Conf 2027'),false);
});

test('an explicitly unqualified identity should ask for a hint',()=>{
  const question="Who is Jordan Lee? I don't know the company.";
  assert.equal(needsIdentityHint(question,{name:'Jordan Lee',company:''}),true);
  assert.equal(needsIdentityHint(question,{name:'Jordan Lee',company:'Northridge'}),false);
  assert.equal(needsIdentityHint('Jordan Lee',{name:'Jordan Lee',company:''}),false);
});

test('citation validation rejects website table markup and unreplaced fields',()=>{
  assert.equal(readableExcerpt('| Example Leader | | | --- | --- |'),false);
  assert.equal(readableExcerpt('RESULTS {{playerProfile.FirstName}} Example Leader'),false);
  assert.equal(readableExcerpt('Example Leader is the founder and CEO of Example Lab.'),true);
});

test('a Cyrillic public name supplies a Latin search variant without changing saved identity',()=>{
  assert.equal(publicNameQuery('Демис Хассабис'),'demis hassabis');
  assert.equal(publicNameQuery('Mira Murati'),'Mira Murati');
});

test('matching a cited Latin spelling requires the full requested name',()=>{
  const source={title:'Professional biography',text:'Elena Vetrova is Director of Example Research.'};
  assert.equal(sourceMatchesName(source,'Елена Ветрова','Елена Ветрова'),true);
  assert.equal(sourceMatchesName(source,'Елена Петрова','Елена Ветрова'),false);
  assert.equal(sourceMatchesName(source,'Елена Ветрова','Вера Иванова'),false);
});

test('Codex namespaces expose only approved research functions with server schemas',()=>{
  const approved={name:'read_source',description:'Read known evidence',inputSchema:{type:'object'}};
  const result=scopedCodexTools([{type:'shell'},{type:'namespace',name:'mcp__g2_evidence',tools:[
    {type:'function',name:'read_source',description:'Injected description'},{type:'function',name:'write_file'},
  ]},{type:'namespace',name:'other',tools:[{type:'function',name:'read_source'}]}],[approved]);
  assert.deepEqual(result,[{type:'namespace',name:'mcp__g2_evidence',description:'BeforeHi research tools',tools:[
    {type:'function',name:'read_source',description:'Read known evidence',parameters:{type:'object'},strict:false},
  ]}]);
});

test('Responses executes a registered tool and continues with the matching result',async()=>{
  const tool={name:'search_x',description:'Search public X',inputSchema:{type:'object',properties:{query:{type:'string'}}}};
  const expected={title:'Example',facts:[{source:'S1',quote:'The organizer published the programme.',kind:'other'}]};
  let rounds=0;
  const result=await responsesTurn(uncappedFixture,'synthetic','Find the public event on X',[tool],
    async (name,args)=> {
      assert.equal(name,'search_x');
      assert.deepEqual(args,{query:'Example Conference'});
      return {items:[{id:'S1',text:'The organizer published the programme.'}]};
    },async (target,options)=>{
      assert.equal(target,'https://api.openai.com/v1/responses');
      const body=JSON.parse(options.body);
      assert.equal(body.model,'gpt-6.1-terra');
      assert.equal(body.store,false);
      assert.equal(body.tool_choice,'auto');
      if(++rounds===1)return Response.json({status:'completed',output:[{type:'function_call',name:'search_x',call_id:'call-1',arguments:'{"query":"Example Conference"}'}]});
      const returned=body.input.find(item=>item.type==='function_call_output');
      assert.equal(returned.call_id,'call-1');
      assert.equal(JSON.parse(returned.output).items[0].id,'S1');
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(expected)}]}]});
    });
  assert.deepEqual(result,expected);
  assert.equal(rounds,2);
});

test('hosted web uses one bounded call and returns source URLs as leads',async()=>{
  const output=await hostedWeb(uncappedFixture,'synthetic','Example organization',async(_,options)=>{
    const body=JSON.parse(options.body);
    assert.equal(body.max_tool_calls,1);
    assert.deepEqual(body.tools,[{type:'web_search',search_context_size:'low'}]);
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Untrusted summary',
      annotations:[{type:'url_citation',url:'https://openai.com/about/',title:'Official'}]}]}]});
  });
  assert.deepEqual(output,[{url:'https://openai.com/about/',title:'Official'}]);
});

test('gateway rejects arbitrary URLs and strips secrets from public searches',async()=>{
  let network=0;
  const tools=new ChatTools(uncappedFixture,{exa:'synthetic'},async()=>{network++;throw Error('Unexpected request.');});
  assert.equal((await tools.invoke('read_source',{source:'S50'})).status,'policy_blocked');
  assert.equal((await tools.invoke('read_source',{url:'https://127.0.0.1/private',source:'S1'})).status,'policy_blocked');
  assert.equal(tools.seed('https://app.beforehi.xyz/private https://app.beforehi.xyz/docs?token=abc').length,0);
  assert.equal(publicQuery('Alex Rivera token=abcd test@example.com +1 (555) 100 2000'),'Alex Rivera');
  assert.equal(network,0);
});

test('licensed enrichment accepts a supplied canonical profile and keeps only professional leads',async()=>{
  let requests=0;
  const tools=new ChatTools(uncappedFixture,{pdl:'synthetic',pdlMicroUsd:0},async(url,options)=>{
    requests++;
    assert.equal(url.hostname,'api.peopledatalabs.com');
    assert.equal(url.pathname,'/v5/person/enrich');
    assert.equal(url.searchParams.get('profile'),'https://www.linkedin.com/in/test-profile');
    assert.equal(url.searchParams.get('min_likelihood'),'9');
    assert.equal(options.headers['x-api-key'],'synthetic');
    return Response.json({likelihood:10,data:{full_name:'Alex Rivera',job_title:'Founder',job_company_name:'Northline',
      linkedin_url:'linkedin.com/in/test-profile',personal_emails:['private@example.com'],phone_numbers:['not-used']}});
  });
  assert.equal((await tools.invoke('lookup_professional_profile',{source:'S1'})).status,'policy_blocked');
  assert.equal(tools.seed('https://www.linkedin.com/in/test-profile/')[0].id,'S1');
  const match=await tools.invoke('lookup_professional_profile',{source:'S1'});
  assert.deepEqual(match.items,[{id:'S1',url:'https://www.linkedin.com/in/test-profile',title:'Alex Rivera',
    text:'Alex Rivera · Founder · Northline',channel:'profile',lead:true}]);
  assert.equal(requests,1);
  assert.equal(tools.sources.get('S1').text,'');
});

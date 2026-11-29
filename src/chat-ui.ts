import { escapeHtml as e,safeHref } from './mini-ui.ts';
import { topicEditConfirmation,topicProposalPrompt } from '../server/topic-copy.ts';
import type { Brief,ChatAttachment,ChatTurn,ProgrammeItem,Source } from './beforehi-client';

export function evidenceLink(source:Pick<Source,'url'|'label'>,kind='citation') {
  const href=safeHref(source.url);
  return href?'<a class="'+kind+'" target="_blank" rel="noopener noreferrer" data-external href="'+e(href)+'">'+e(source.label)+' <span aria-hidden="true">↗</span></a>':'';
}

export function briefFacts(brief:Brief,collapseSources=false) {
  const {facts,evidence,reply}=brief.answer;
  const sources=new Map<string,number>();
  const list=collapseSources?evidence.flatMap(source=>{
    const href=safeHref(source.url);
    if(!href||sources.has(href))return [];
    sources.set(href,sources.size+1);
    const excerpt=reply?.length&&source.excerpt?'<blockquote>'+e(source.excerpt)+'</blockquote>':'';
    return ['<li>'+evidenceLink(source)+excerpt+'</li>'];
  }):[];
  const blocks=reply?.length?reply.map(item=>({...item,date:undefined})):facts?.map(fact=>({
    text:/^(?:i|we)\s|^(?:я|мы)\s/iu.test(fact.text)&&evidence.some(item=>item.id===fact.evidence_id)
      ?'“'+fact.text+'”':fact.text,evidence_ids:[fact.evidence_id],kind:'fact' as const,date:fact.date,
  }));
  const answer=blocks?.length?blocks.map(block=>{
    const origins=evidence.filter(item=>block.evidence_ids.includes(item.id));
    const linked=new Set<string>();
    const uniqueOrigins=origins.filter(origin=>{const href=safeHref(origin.url);if(!href||linked.has(href))return false;linked.add(href);return true;});
    const numbers=[...new Set(origins.map(origin=>sources.get(safeHref(origin.url))).filter(Boolean))];
    const reference=list.length>1?numbers.map(number=>'<sup class="claim-reference" aria-label="Source '+number+'">'+number+'</sup>').join(''):'';
    return '<div class="claim"><p>'+e(block.text)+reference+'</p>'+
      (!collapseSources?uniqueOrigins.map(origin=>evidenceLink(origin)).join(' '):'')+
      (block.date?'<time datetime="'+e(block.date)+'">'+e(block.date)+'</time>':'')+'</div>';
  }).join(''):'<p>'+e(brief.answer.detail)+'</p>';
  return answer+(list.length?'<details class="chat-sources"><summary>'+list.length+(list.length===1?' source':' sources')+'</summary><ol>'+list.join('')+'</ol></details>':'');
}

export function recommendationList(label:string,items:ProgrammeItem[],group:'meetings'|'talks') {
  return '<ul class="recommendation-list" aria-label="'+e(label)+'">'+items.map((item,index)=>{
    const time=group==='talks'?item.subtitle?.match(/^\d{1,2}:\d{2}\s*(?:[AP]M\b)?/i)?.[0].trim():undefined;
    const subtitle=time?item.subtitle?.slice(time.length).replace(/^[\s·–—,-]+/,''):item.subtitle;
    const copy='<strong>'+e(item.title)+'</strong>'+(subtitle?'<small>'+e(subtitle)+'</small>':'')+
      (item.detail?'<small class="recommendation-why">'+e(item.detail)+'</small>':'');
    return '<li><button type="button" class="recommendation-row" data-action="topic-recommendation" data-id="'+group+':'+index+'">'+
      (time?'<span class="recommendation-time">'+e(time)+'</span>':'')+
      '<span class="recommendation-copy">'+copy+'</span><span class="recommendation-arrow" aria-hidden="true">›</span></button></li>';
  }).join('')+'</ul>';
}

const attachmentLabels:Record<ChatAttachment['kind'],string>={
  conversation:'Conversation starter',note:'Personal note',why:'Recommendation',overview:'Brief overview',fact:'Brief fact',quote:'Quote',
};
export const attachmentLabel=(kind:ChatAttachment['kind'])=>attachmentLabels[kind];

function renderTopicChange(change:ChatTurn['topic_change']) {
  if(!change)return '';
  const label=change.action==='set_conversation'?attachmentLabel('conversation'):
    change.action==='mark'?'Brief status':attachmentLabel('note');
  const value=change.action==='mark'?(change.marked?'Marked':'Unmarked'):
    change.action==='remove_note'?'Note removed':change.text;
  return '<div class="talk topic-change"><strong>'+e(label)+'</strong><p>'+e(value)+'</p></div>';
}

function options(brief:Brief,turnId:string) {
  if (brief.answer.outcome!=='ambiguous')return '';
  return '<div class="chat-options">'+(brief.answer.candidates ?? []).map(candidate=>{
    const label=[candidate.name,candidate.organization].filter(Boolean).join(' · ');
    return '<div class="chat-option"><button type="button" class="button secondary" data-action="chat-choice" data-id="'+e(turnId+'|'+candidate.id)+'">'+e(label)+'</button>'+
      (candidate.url?evidenceLink({label:'Source',url:candidate.url}):'')+'</div>';
  }).join('')+'</div>';
}

export function renderChatTurn(turn:ChatTurn,{showBrief=true,collapseSources=false,eventCard,eventChoices}:{showBrief?:boolean;collapseSources?:boolean;
  eventCard?:(event:NonNullable<Brief['answer']['event']>,briefId:string)=>string;eventChoices?:(turn:ChatTurn)=>string}={}) {
  const {brief}=turn;
  const pending=turn.state==='queued'||turn.state==='running';
  const event=showBrief?brief?.answer.event:undefined;
  const view=showBrief && brief && !brief.answer.events && !(event&&eventCard) &&
    (brief.answer.evidence.length>0 || brief.answer.outcome==='supported');
  const events=brief?.answer.events;
  const eventMessages=brief&&eventCard?(events?.map(result=>eventCard(result,result.brief_id)).join('') ?? '')+
    (event?eventCard(event,brief.id):''):'';
  const suggestedLinks=brief?.answer.event_links?.flatMap(source=>{
    const link=evidenceLink(source);
    return link?['<li>'+link+'</li>']:[];
  }) ?? [];
  const notice=turn.topic_proposal?topicProposalPrompt(turn.topic_proposal.edit):
    turn.topic_change?topicEditConfirmation(turn.topic_change):undefined;
  const answer=notice?'<p>'+e(notice)+'</p>':brief?briefFacts(brief,collapseSources):
    '<p'+(pending?' aria-live="polite"':'')+'>'+e(turn.stage || (pending?'Preparing your answer…':'This turn could not be completed.'))+'</p>';
  const people=brief?.answer.people?.length?'<ul class="recommendation-list" aria-label="People mentioned">'+
    brief.answer.people.map(person=>'<li><button type="button" class="recommendation-row" data-action="chat-person" data-id="'+e(person.brief_id)+
      '"><span class="recommendation-copy"><strong>'+e(person.name)+'</strong><small>'+e([person.role,person.organization].filter(Boolean).join(' · '))+
      '</small></span><span class="recommendation-arrow" aria-hidden="true">›</span></button></li>').join('')+'</ul>':'';
  const attached=turn.attachments?.length?'<div class="chat-brief-attachments" aria-label="Attachments">'+turn.attachments.map(item=>
    '<details class="chat-brief-chip"><summary>'+e(attachmentLabel(item.kind))+'</summary><p>'+e(item.text)+'</p></details>').join('')+'</div>':'';
  const pendingEdit=turn.topic_proposal&&!turn.topic_proposal.resolved?turn.topic_proposal.edit:undefined;
  const proposal=pendingEdit?'<div class="topic-proposal">'+
    ('text' in pendingEdit?'<blockquote>'+e(pendingEdit.text)+'</blockquote>':'')+
    '<div><button type="button" class="button secondary" data-action="topic-proposal" data-id="'+e(turn.id)+'|approve">'+
    (pendingEdit.action==='add_note'?'Add note':'Confirm')+'</button>'+
    '<button type="button" class="button quiet" data-action="topic-proposal" data-id="'+e(turn.id)+'|reject">Cancel</button></div></div>':'';
  const ask=brief?.answer.conversation?
    '<div class="talk"><strong>Conversation starter</strong><p>'+e(brief.answer.conversation)+'</p></div>':'';
  const retry=turn.reason==='provider_unavailable'&&brief?.answer.outcome==='partial'?
    '<button type="button" class="button quiet" data-action="retry-chat" data-id="'+e(turn.id)+'">'+
    (/\p{Script=Cyrillic}/u.test(turn.question)?'Повторить':'Retry')+'</button>':'';
  return '<article class="chat-turn" data-turn="'+e(turn.id)+'" data-chat-state="'+e(turn.state)+'" data-chat-runtime="'+e(turn.runtime ?? '')+'">'+
    '<div class="bubble-user">'+attached+'<span class="sr-only">You: </span>'+e(turn.question)+'</div>'+
    '<section class="bubble-assistant'+(pending?' pending':'')+'" aria-label="BeforeHi">'+
      (pending?'<span class="search-dot" aria-hidden="true"></span>':'')+answer+people+ask+renderTopicChange(turn.topic_change)+proposal+
      (turn.fallback&&turn.runtime==='responses'?'<small>Answered by Responses API · Terra 6.1</small>':'')+
      (brief?options(brief,turn.id):'')+(brief?.answer.event_choices?.length&&eventChoices?eventChoices(turn):'')+retry+
      (suggestedLinks.length?'<details class="chat-sources"><summary>'+(/\p{Script=Cyrillic}/u.test(turn.question)?
        'Ссылки для проверки условий':'Links to check event details')+'</summary><ul>'+suggestedLinks.join('')+'</ul></details>':'')+
      (view?'<button type="button" class="inline-card" data-action="chat-card" data-id="'+e(brief.id)+'"><span><strong>'+e(brief.title)+'</strong>'+
        '<small>Open brief</small></span><span aria-hidden="true">›</span></button>':'')+'</section>'+eventMessages+'</article>';
}

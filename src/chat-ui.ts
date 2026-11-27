import { escapeHtml as e,safeHref } from './mini-ui';
import type { Brief,ChatTurn,ProgrammeItem,Source } from './beforehi-client';

export function evidenceLink(source:Pick<Source,'url'|'label'>,kind='citation') {
  const href=safeHref(source.url);
  return href?'<a class="'+kind+'" target="_blank" rel="noopener noreferrer" data-external href="'+e(href)+'">'+e(source.label)+' <span aria-hidden="true">↗</span></a>':'';
}

export function briefFacts(brief:Brief) {
  const {facts,evidence}=brief.answer;
  if(!facts?.length)return '<p>'+e(brief.answer.detail)+'</p>';
  return facts.map(fact=>{
    const origin=evidence.find(item=>item.id===fact.evidence_id);
    return '<div class="claim"><p>'+e(fact.text)+'</p>'+(origin?evidenceLink(origin):'')+
      (fact.date?'<time datetime="'+e(fact.date)+'">'+e(fact.date)+'</time>':'')+'</div>';
  }).join('');
}

export function recommendationList(label:string,items:ProgrammeItem[],group:'meetings'|'talks') {
  return '<ul class="recommendation-list" aria-label="'+e(label)+'">'+items.map((item,index)=>{
    const copy='<strong>'+e(item.title)+'</strong>'+(item.subtitle?'<small>'+e(item.subtitle)+'</small>':'');
    return '<li><button type="button" class="recommendation-row" data-action="topic-recommendation" data-id="'+group+':'+index+'">'+
      '<span class="recommendation-copy">'+copy+'</span><span class="recommendation-arrow" aria-hidden="true">›</span>'+
      (item.detail?'<span class="recommendation-detail">'+e(item.detail)+'</span>':'')+'</button></li>';
  }).join('')+'</ul>';
}

function options(brief:Brief,turnId:string) {
  if (brief.answer.outcome!=='ambiguous')return '';
  return '<div class="chat-options">'+(brief.answer.candidates ?? []).map(candidate=>{
    const label=[candidate.name,candidate.organization].filter(Boolean).join(' · ');
    return '<div class="chat-option"><button type="button" class="button secondary" data-action="chat-choice" data-id="'+e(turnId+'|'+candidate.id)+'">'+e(label)+'</button>'+
      (candidate.url?evidenceLink({label:'Source',url:candidate.url}):'')+'</div>';
  }).join('')+'</div>';
}

export function renderChatTurn(turn:ChatTurn,showBrief=true) {
  const {brief}=turn;
  const pending=turn.state==='queued'||turn.state==='running';
  const view=showBrief && brief && (brief.answer.evidence.length>0 || brief.answer.outcome==='supported');
  const answer=brief?briefFacts(brief):
    '<p'+(pending?' aria-live="polite"':'')+'>'+e(turn.stage || (pending?'Preparing your answer…':'This turn could not be completed.'))+'</p>';
  const ask=brief?.answer.conversation?
    '<div class="talk"><strong>Conversation starter</strong><p>'+e(brief.answer.conversation)+'</p></div>':'';
  return '<article class="chat-turn" data-turn="'+e(turn.id)+'" data-chat-state="'+e(turn.state)+'" data-chat-runtime="'+e(turn.runtime ?? '')+'">'+
    '<div class="bubble-user"><span class="sr-only">You: </span>'+e(turn.question)+'</div>'+
    '<section class="bubble-assistant'+(pending?' pending':'')+'" aria-label="BeforeHi">'+
      (pending?'<span class="search-dot" aria-hidden="true"></span>':'')+answer+ask+
      (turn.fallback&&turn.runtime==='responses'?'<small>Answered by Responses API · Terra 6.1</small>':'')+
      (brief?options(brief,turn.id):'')+
      (view?'<button type="button" class="inline-card" data-action="chat-card" data-id="'+e(brief.id)+'"><span><strong>'+e(brief.title)+'</strong>'+
        '<small>Open brief</small></span><span aria-hidden="true">›</span></button>':'')+'</section></article>';
}

export const followupIntents=['overview','conversation','current_work','projects','fit','intro','people','talks','logistics','contact','details'] as const;
export type FollowupIntent=typeof followupIntents[number];
export type Followup={text:string;intent:FollowupIntent};
export type ChatReply={kind:'fact'|'advice'|'clarification'|'unconfirmed'|'discussion';text:string;evidence_ids:string[]};

const intentPatterns:readonly [FollowupIntent,RegExp][]=[
  ['conversation',/\b(?:what (?:should|could|can) (?:i|we) ask|what to ask|conversation starters?|break the ice|what (?:should|could|can) (?:i|we) talk about|questions? (?:to ask|for the speaker))\b|о ч[её]м (?:его |её |их |с ним |с ней )?(?:спросить|поговорить)|что (?:мне )?(?:спросить|узнать у)|с чего начать разговор|вопросы для разговора|какие вопросы задать/iu],
  ['intro',/\b(?:introduce myself|draft an intro|how (?:should|can) i introduce|write an introduction)\b|представиться|напиши вступлен/iu],
  ['fit',/\b(?:how can i help|work together|good fit|could (?:we|i) collaborate)\b|чем (?:я могу )?помочь|как мы можем сотрудничать/iu],
  ['projects',/\b(?:portfolio|projects?|examples? of .{1,30} work|case stud(?:y|ies))\b|портфолио|проект|примеры работ|какие работы/iu],
  ['current_work',/\b(?:current (?:role|position|work)|what (?:are|is) .{1,45} working on|where (?:does|do) .{1,45} work|latest work)\b|сейчас работа|где (?:он|она|они) работа|чем (?:он |она |они )?сейчас занима/iu],
  ['logistics',/\b(?:where (?:can|should)|at what time|when (?:is|can|should)|venue|where to find)\b|где (?:найти|встретить|будет)|во сколько|когда начн/iu],
  ['contact',/\b(?:how (?:can|do) i|where can i) (?:contact|reach|find|connect with)|contact (?:the )?(?:event )?(?:organizer|organiser)|how to reach|связаться|как найти (?:организатор|контакт)/iu],
  ['people',/\b(?:who (?:should|could) i meet|who (?:is|will be) (?:attending|speaking)|find (?:people|investors|founders)|guest list)\b|с кем (?:встретиться|познакомиться)|кто (?:выступает|участвует|придёт)|найди (?:инвестор|людей)/iu],
  ['talks',/\b(?:agenda|schedule|which (?:talks|sessions)|what (?:talks|sessions)|talks to|speaker line.up)\b|расписани|какие выступл|какие доклад/iu],
  ['overview',/^(?:who is|tell me about|what is this|what should i know|give me a (?:short|concise) brief|brief me|prepare (?:me )?for)|кто (?:такой|такая)|что (?:мне )?нужно знать|расскажи о|подготовь к/iu],
];

export function followupIntent(text:string) {
  return intentPatterns.find(([,pattern])=>pattern.test(text.trim()))?.[0];
}

const questionKey=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

export function selectFollowups(items:readonly Followup[],questions:readonly string[],covered:readonly FollowupIntent[]) {
  const asked=new Set(questions.map(questionKey));
  const topics=new Set([...covered,...questions.map(followupIntent)]);
  const result:Followup[]=[];
  for(const item of items) {
    const text=item.text.trim(),key=questionKey(text);
    const intent=followupIntent(text) ?? item.intent;
    if(!key||text.length>150||!text.endsWith('?')||/[<>\r\n]|https?:/iu.test(text)||
      asked.has(key)||topics.has(intent))continue;
    result.push({text,intent});
    asked.add(key);topics.add(intent);
    if(result.length===3)break;
  }
  return result;
}

export function permittedChatText(message:string,maxLength=800) {
  return message.replace(/https?:\/\/\S+/gi,'[link]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9_-]{12,}|(?:token|secret|password|api[_ ]?key)\s*[:=]\s*\S+)/gi,'[removed]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,'[email]')
    .replace(/(?:\+\d[\d ().-]{8,}\d)/g,'[phone]').slice(0,maxLength);
}

function compactTitle(value:string) {
  const title=value.replace(/\[(?:link|removed|email|phone)\]/g,' ').replace(/[\p{Cc}\p{Cf}]/gu,' ')
    .replace(/\s+/gu,' ').trim().replace(/^[“"'«]+|[?!.:”"'»]+$/gu,'').trim();
  if(!/[\p{L}\p{N}]/u.test(title))return '';
  if(title.length<=64)return title;
  const cutoff=title.lastIndexOf(' ',63);
  return (cutoff>30?title.slice(0,cutoff):title.slice(0,63).replace(/[\uD800-\uDBFF]$/u,'')).trimEnd()+'…';
}

export function firstChatTitle(question:string) {
  const first=permittedChatText(question).split(/[\r\n]|[?!]\s+/,1)[0].trim();
  const topic=first.replace(/^(?:please\s+)?(?:help me|find|search for|show me|tell me about|look up|who is|найди|найдите|подбери|покажи|расскажи о|кто такой|кто такая)\s+/iu,'')
    .replace(/\s+(?:next week|this week|на следующей неделе|на этой неделе)[.!?]*$/iu,'');
  const title=compactTitle(topic)||compactTitle(first);
  return title?title[0].toUpperCase()+title.slice(1):/\p{Script=Cyrillic}/u.test(question)?'Разговор':'Conversation';
}

export function generatedChatTitle(value:unknown) {
  if(typeof value!=='string'||value.length>140||/[\r\n<>]/u.test(value)||permittedChatText(value)!==value)return;
  const title=compactTitle(value);
  if(title&&!/^(?:chat|new chat|conversation|research brief|untitled|чат|новый чат|разговор)$/iu.test(title))return title;
}

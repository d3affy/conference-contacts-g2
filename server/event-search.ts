import type { EventInfo, Intent } from './types.ts';

function titleWords(text: string): string[] {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
}

function oneEditApart(a: string, b: string, minLength: number) {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (longer.length < minLength || longer.length - shorter.length > 1 || /\p{N}/u.test(shorter + longer)) return false;
  let pos = 0;
  while (pos < shorter.length && shorter[pos] === longer[pos]) pos++;
  if (shorter.length !== longer.length) return shorter.slice(pos) === longer.slice(pos + 1);
  return shorter.slice(pos + 1) === longer.slice(pos + 1) ||
    (shorter[pos] === longer[pos + 1] && shorter[pos + 1] === longer[pos] && shorter.slice(pos + 2) === longer.slice(pos + 2));
}

export function matchEventTitle(query: string, title: string): 'exact' | 'close' | undefined {
  const requested = titleWords(query), actual = titleWords(title);
  if (!requested.length || requested.length > actual.length) return;
  if (requested.every(word => actual.includes(word))) return 'exact';

  // A fuzzy match must keep the surrounding title in order. Edition numbers never match fuzzily.
  for (let i = 0; i <= actual.length - requested.length; i++) {
    let typo = false;
    const matched = requested.every((word, j) => {
      if (word === actual[i + j]) return true;
      if (typo || !oneEditApart(word, actual[i + j], requested.length === 1 ? 5 : 3)) return false;
      typo = true;
      return true;
    });
    if (matched) return 'close';
  }
}

export function matchesEventEdition(event: EventInfo, intent: Pick<Intent, 'city' | 'date'>) {
  if (intent.city && event.city && !event.city.toLowerCase().includes(intent.city.toLowerCase())) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(intent.date)) return true;
  if (!Number.isFinite(Date.parse(event.start))) return false;
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: event.timezone || 'UTC' }).format(new Date(event.start)) === intent.date;
  } catch {
    return event.start.slice(0, 10) === intent.date;
  }
}

export function eventInQuestion(message: string) {
  const mention=/(?:\b(?:going to|heading to|planning to attend|want to attend|i(?: am|'m|’m) attending|who should (?:i|we) meet at|find (?:people|speakers|.{0,30}investors) at)\s+|(?:иду|еду|собираюсь|планирую пойти|хочу пойти|с кем познакомиться)\s+на\s+)([^\n?!]+?)(?=[?!]|\.\s|$)/iu.exec(message);
  if(!mention)return;
  const title=mention[1].replace(/https?:\/\/\S+/gi,'').replace(/^[«"“]|[»"”.]+$/gu,'')
    .replace(/\s+(?:on\s+)?\d{4}-\d{2}-\d{2}\s*$/u,'').trim();
  if(title.length<3||title.length>140||/^(?:an? |the )?(?:event|conference|meeting|this|that|tomorrow)$|^(?:мероприятие|конференцию|встречу)$/iu.test(title))return;
  return {title,date:message.match(/\b\d{4}-\d{2}-\d{2}\b/u)?.[0] ?? '',city:'',
    upcoming:/going to|heading to|attend|иду|еду|собираюсь|пойти/iu.test(mention[0])};
}

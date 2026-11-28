import type { EventInfo } from './types.ts';

export function publishedEventPrice(isFree:unknown,values:unknown[],description=''):EventInfo['price'] {
  const prices=values.flatMap(raw=>typeof raw==='number'&&Number.isFinite(raw)&&raw>=0?[raw]:
    typeof raw==='string'&&/^\d+(?:[.,]\d+)?$/u.test(raw.trim())?[Number(raw.trim().replace(',','.'))]:[]);
  if(prices.includes(0))return 'free';
  if(prices.length)return 'paid';
  if(isFree===true||/\b(?:free (?:admission|entry|to attend|of charge)|no entry fee|eintritt frei|kostenlose teilnahme)\b|бесплатн(?:ый вход|ое участие)/iu.test(description))return 'free';
  if(isFree===false)return 'paid';
}

export function publishedAttendanceMode(mode:string,physical:boolean,virtual:boolean,description=''):EventInfo['attendance_mode'] {
  if(/^(?:mixed|hybrid)$/i.test(mode)||mode.endsWith('MixedEventAttendanceMode')||physical&&virtual||
    /\b(?:hybrid (?:event|meetup|format)|in person or online)\b|гибридный формат/iu.test(description)||
    /\bhybrid\b/iu.test(description)&&/\bonline\b/iu.test(description))return 'hybrid';
  if(/^(?:online|virtual)$/i.test(mode)||mode.endsWith('OnlineEventAttendanceMode')||virtual||
    /\b(?:online only|virtual event)\b|только онлайн/iu.test(description))return 'online';
  if(/^(?:offline|in_person|in-person)$/i.test(mode)||mode.endsWith('OfflineEventAttendanceMode')||physical)return 'in_person';
}

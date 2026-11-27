import { httpsUrl } from './input.ts';
import type { EventSource } from './types.ts';

export function lumaUrl(raw:string) {
  try {
    const url=new URL(raw);
    if(url.protocol!=='https:'||url.username||url.password||url.port||
      !['luma.com','lu.ma'].includes(url.hostname)||!/^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname))return '';
    return 'https://luma.com'+url.pathname.replace(/\/$/,'');
  } catch {return '';}
}

export function eventSource(url:string):EventSource {
  if(lumaUrl(url))return 'luma';
  const host=httpsUrl(url)?new URL(url).hostname:'';
  if(/(^|\.)meetup\.com$/i.test(host))return 'meetup';
  if(/(^|\.)eventbrite\.(?:com(?:\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2})$/i.test(host))return 'eventbrite';
  return 'organizer';
}

export const eventSourceLabel=(source:EventSource)=>({
  luma:'Luma',meetup:'Meetup',eventbrite:'Eventbrite',organizer:'Organizer',
})[source];

export function eventPageUrl(value:string) {
  const luma=lumaUrl(value);
  if(luma)return luma;
  const href=httpsUrl(value);
  if(!href)return '';
  const url=new URL(href);
  for(const key of [...url.searchParams.keys()]) {
    if(/(?:token|secret|auth|session|password|email|signature|x-amz|oauth|^key$|^code$)/i.test(key))return '';
    if(/^(utm_.*|fbclid|gclid|aff|ref)$/i.test(key))url.searchParams.delete(key);
  }
  return url.href;
}

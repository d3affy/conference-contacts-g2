import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList } from 'node:net';
import { load } from 'cheerio';
import { eventPageUrl,eventSource } from './event-links.ts';
import { boundedBody } from './providers.ts';
import { cleanText,fingerprint } from './luma.ts';
import type { EventInfo } from './types.ts';

const maxHtml=2_500_000;
const restricted=new BlockList();
for(const [address,bits] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4],
] as const)restricted.addSubnet(address,bits,'ipv4');

async function publicPage(url:URL,signal:AbortSignal) {
  const addresses=await lookup(url.hostname,{all:true,family:4});
  signal.throwIfAborted();
  const address=addresses[0]?.address;
  if(!address||addresses.some(item=>restricted.check(item.address,'ipv4')))throw Error('Public address required.');
  // Pin the checked address for the connection while TLS still validates the original hostname.
  return new Promise<{location?:string;html?:string}>((resolve,reject)=>{
    const pending=request(url,{agent:false,family:4,signal,
      lookup:(_host,_options,callback)=>callback(null,address,4),headers:{accept:'text/html'}},res=>{
      const status=res.statusCode ?? 0;
      if(status>=300&&status<400) {
        res.destroy();
        resolve({location:res.headers.location});
        return;
      }
      if(status!==200||!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(res.headers['content-type'] ?? '')) {
        res.destroy();
        resolve({});
        return;
      }
      const chunks:Buffer[]=[];
      let length=0;
      res.on('data',(chunk:Buffer)=>{
        length+=chunk.length;
        if(length>maxHtml)res.destroy(Error('Event page is too large.'));
        else chunks.push(chunk);
      });
      res.once('end',()=>resolve({html:Buffer.concat(chunks).toString('utf8')}));
      res.once('error',reject);
    });
    pending.once('error',reject);
    pending.end();
  });
}

const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const values=(value:unknown)=>Array.isArray(value)?value:[value];
const text=(value:unknown,max=250)=>cleanText(value).slice(0,max);
const types=(record:Record<string,unknown>)=>values(record['@type']).map(value=>text(value)).map(value=>value.split('/').at(-1));
const nodeLinks=['@graph','mainEntity','itemListElement','item','subEvent'];

function eventNodes(root:unknown) {
  const todo=values(root).slice(0,50);
  const found:Record<string,unknown>[]=[];
  for(let scanned=0;todo.length&&scanned<120;scanned++) {
    const node=object(todo.shift());
    if(types(node).some(type=>type&&/^[A-Za-z]*Event$/u.test(type)))found.push(node);
    for(const key of nodeLinks)if(node[key])todo.push(...values(node[key]).slice(0,25));
  }
  return found;
}

function timestamp(value:unknown,zone:string) {
  const date=text(value);
  const parts=/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(date);
  if(!parts)return '';
  const local=parts[1]+'T'+parts[2]+':'+(parts[3] ?? '00');
  const clock=Date.parse(local+'Z');
  if(!Number.isFinite(clock)||new Date(clock).toISOString().slice(0,19)!==local)return '';
  if(parts[4]) {
    const stamp=Date.parse(date);
    return Number.isFinite(stamp)?new Date(stamp).toISOString():'';
  }
  if(!zone)return '';
  try {
    const format=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
    const wall=(stamp:number)=>Date.parse(format.format(new Date(stamp)).replace(' ','T')+'Z');
    const first=clock-(wall(clock)-clock);
    const second=first+(clock-wall(first));
    return wall(second)===clock&&wall(second-3_600_000)!==clock&&wall(second+3_600_000)!==clock?
      new Date(second).toISOString():'';
  } catch {return '';}
}

export function parsePublicEventPage(html:string,href:string,zone='') {
  const $=load(html);
  const items=$('script[type="application/ld+json"]').toArray().slice(0,16).flatMap(node=>{
    try {return eventNodes(JSON.parse($(node).text()) as unknown);}
    catch {return [];}
  }).slice(0,16);
  return items.flatMap(node=>{
    if(/(?:EventCancelled|EventPostponed)$/i.test(text(node.eventStatus)))return [];
    const location=values(node.location).map(object).find(value=>!types(value).includes('VirtualLocation'));
    const address=object(location?.address);
    const city=text(address.addressLocality);
    const venue=text(location?.name)||text(address.streetAddress);
    const name=text(node.name);
    const start=timestamp(node.startDate,city?zone:'');
    const end=timestamp(node.endDate,city?zone:'');
    const organizerNode=values(node.organizer)[0];
    const organizer=text(object(organizerNode).name)||text(organizerNode);
    let url=href;
    if(typeof node.url==='string') {
      try {
        const addressed=eventPageUrl(new URL(node.url,href).href);
        if(addressed&&new URL(addressed).origin===new URL(href).origin)url=addressed;
      } catch { /* Use the observed public page URL. */ }
    }
    if(!name||items.length>1&&url===href&&node.url!==href)return [];
    const description=text(load(text(node.description,5000),{},false).root().text(),2800);
    const source=eventSource(url);
    const path=new URL(url).pathname;
    const providerId=source==='meetup'?/\/events\/(\d+)\/?$/i.exec(path)?.[1]:
      source==='eventbrite'?/-tickets-(\d+)\/?$/i.exec(path)?.[1]:undefined;
    const id=providerId?source+':'+providerId:'web:'+fingerprint(url);
    const event:EventInfo={id,name,url,start,end,city,timezone:zone,
      detail:[city,venue].filter(Boolean).join(' · '),venue:venue||undefined,organizer:organizer||undefined,source};
    return [{event,description}];
  });
}

export async function readPublicEventPage(raw:string,zone:string,signal:AbortSignal,fetcher=fetch) {
  let href=eventPageUrl(raw);
  for(let redirects=0;href&&redirects<4;redirects++) {
    const url=new URL(href);
    let page;
    if(fetcher===fetch)page=await publicPage(url,signal);
    else {
      const response=await fetcher(url,{redirect:'manual',signal,headers:{accept:'text/html'}});
      page=response.status>=300&&response.status<400?{location:response.headers.get('location') ?? undefined}:
        response.ok?{html:await boundedBody(response,maxHtml)}:{};
    }
    if(page.location)href=eventPageUrl(new URL(page.location,url).href);
    else return page.html?parsePublicEventPage(page.html,href,zone):[];
  }
  return [];
}

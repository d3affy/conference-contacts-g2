import { inflateRawSync } from 'node:zlib';
import { permittedChatText } from './chat-title.ts';
import { parse } from 'csv-parse/sync';
import type { CheerioAPI } from 'cheerio';

export type ProfessionalFact = { kind:string; text:string; subject?:string; from?:string; to?:string; url?:string; private?:true };
const clean = (v:unknown, n=500) => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/[ \t\r]+/g, ' ').trim().slice(0,n) : '';
export function readmeExcerpts(markdown:string):string[] {
  return markdown.replace(/```[\s\S]*?```/gu,'').split(/\n\s*\n/gu)
    .map(paragraph=>permittedChatText(paragraph.replace(/<[^>]*>|!\[[^\]]*\]\([^)]*\)/gu,' ').trim(),450))
    .filter(text=>text.length>=20).slice(0,4);
}
const textOf = (el:any) => clean(el.text());
const dateParts = (el:any, $:CheerioAPI) => { const t = el.find('time').toArray().map((node:any)=>clean($(node).attr('datetime') || textOf($(node)))).filter(Boolean); return {from:t[0],to:t[1]}; };

export function publicProfessionalFacts($: CheerioAPI, person: Record<string, unknown>|undefined, url: string): ProfessionalFact[] {
  const out: ProfessionalFact[] = [];
  const add = (kind:string, root:any) => root.find('li,article,[data-section-item]').addBack('li,article,[data-section-item]').each((_i:any, node:any) => {
    const el=$(node), subject=clean(el.find('h3,h4,[class*="title"],[class*="company"]').first().text()), body=clean(el.find('p,[class*="description"]').first().text()) || clean(el.text());
    if (!body) return; const d=dateParts(el,$); const link=el.find('a[href]').toArray().map((a:any)=>$(a).attr('href')).find((x:any)=>/^https?:\/\//i.test(x||''));
    out.push({kind,text:clean([subject,body].filter(Boolean).join(' · '),700),...(subject?{subject}:{}),...(d.from?{from:d.from}:{}),...(d.to?{to:d.to}:{}),...(link?{url:link}:{}),});
  });
  const sections: [string,string[]][] = [
    ['experience',['#experience','[id*="experience"]','.experience','section[aria-label*="Experience" i]']],
    ['project',['#projects','[id*="project"]','.projects','section[aria-label*="Project" i]']],
    ['honor',['#honors','[id*="honor"]','.honors','.awards']],
    ['publication',['#publications','[id*="publication"]','.publications']],
    ['education',['#education','[id*="education"]','.education']],
    ['certification',['#certifications','[id*="certification"]','.licenses','.certifications']],
    ['volunteer',['#volunteer-experience','[id*="volunteer"]','.volunteer']],
    ['skill',['#skills','[id*="skill"]','.skills']],
    ['language',['#languages','[id*="language"]','.languages']],
    ['patent',['#patents','[id*="patent"]','.patents']],
  ];
  for (const [kind, sels] of sections) { const roots=$(sels.join(',')); if (roots.length) add(kind, roots); }
  const addJson = (kind:string, value:unknown) => { const values=Array.isArray(value)?value:[value]; for(const item of values) { const o=item&&typeof item==='object'?item as Record<string,unknown>:undefined; const s=clean(typeof item==='string'?item:o?.name||o?.title||o?.description); if(s) out.push({kind,text:s,subject:s}); } };
  if(person) { addJson('experience', person.jobTitle); addJson('honor', person.award); addJson('skill', person.knowsAbout); addJson('volunteer', person.volunteer); addJson('education', person.alumniOf); addJson('language', person.knowsLanguage); addJson('patent', person.patent); }
  const seen=new Set<string>();
  return out.filter(x=>x.text && !seen.has([x.kind,x.text,x.from,x.to,x.url].join('|')) && (seen.add([x.kind,x.text,x.from,x.to,x.url].join('|')),true)).slice(0,200);
}

const linkedinSections:Record<string,string>={
  about:'profile',experience:'experience',projects:'project',education:'education',
  'honors & awards':'honor','honors and awards':'honor',publications:'publication',
  'licenses & certifications':'certification',certifications:'certification',
  volunteering:'volunteer',skills:'skill',languages:'language',patents:'patent',
};
const plainLinkedinText=(text:string)=>text.replace(/!?\[([^\]\r\n]*)\]\([^\r\n)]*\)/gu,'$1').replace(/<[^>]*>/gu,' ');
export function boundedAbout(text:string,maxLength=320) {
  const normalized=permittedChatText(plainLinkedinText(text),4000).replace(/\[(?:link|email|removed|phone)\]/gu,' ')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim();
  let result='';
  for(const {segment} of new Intl.Segmenter(undefined,{granularity:'sentence'}).segment(normalized)) {
    const sentence=segment.trim();
    const combined=result?result+' '+sentence:sentence;
    if(combined.length>maxLength||/(?:…|\.{3})$/u.test(sentence))break;
    result=combined;
  }
  return result;
}
const linkedinPeriod=/^([\p{L}]{3,9} \d{4}|\d{4})\s+[-–—]\s+(Present|[\p{L}]{3,9} \d{4}|\d{4})(?:\s|$)/iu;

export function cachedLinkedinProfile(text:string) {
  const [intro,...sections]=text.split(/^##[ \t]+/mu);
  const [heading,tagline='']=intro.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean);
  const headline=/^(?:#|\[|https?:\/\/|\d+\s+(?:followers?|connections?))|\bcontact info\b/iu.test(tagline)?'':tagline;
  if(!heading?.startsWith('# '))return;
  const name=plainLinkedinText(heading.slice(2));
  if(!name||/^(?:linkedIn|join|sign in|log in|page not found)\b/iu.test(name))return;
  const facts:ProfessionalFact[]=[];
  let aboutBody='';
  for(const section of sections) {
    const lines=section.split(/\r?\n/u);
    const title=lines.shift()?.trim()??'';
    const normalizedTitle=title.toLowerCase();
    const kind=linkedinSections[normalizedTitle];
    if(typeof kind!=='string')continue;
    const body=lines.join('\n').trim();
    if(kind==='profile') {
      aboutBody=body;
      const sentences=new Intl.Segmenter(undefined,{granularity:'sentence'}).segment(plainLinkedinText(body.split(/\r?\n/u).filter(line=>!/^https?:\/\/\S+$/iu.test(line.trim())).join('\n')));
      for(const {segment} of sentences) {
        const value=segment.trim();
        if(value&&!/^https?:\/\//iu.test(value))facts.push({kind,text:value});
      }
      continue;
    }
    const entries=body.split(/\n(?=\s*(?:[*-]\s*)?###[ \t]+)/u);
    for(const entry of entries) {
      const match=/^\s*(?:[*-]\s*)?###[ \t]+([^\n]+)([\s\S]*)$/u.exec(entry);
      if(!match)continue;
      const subject=plainLinkedinText(match[1].trim());
      if(!subject)continue;
      const entryLines=match[2].split(/\r?\n/u).map(line=>line.trim().replace(/^#{3,6}\s+/u,'').replace(/\\-/gu,'-'))
        .filter(line=>line&&!/^[-–—]$|^Department:/iu.test(line));
      const periodLine=entryLines.find(line=>linkedinPeriod.test(line));
      const period=periodLine?.match(linkedinPeriod);
      const description=plainLinkedinText(entryLines.filter(line=>line!==periodLine).join(' '));
      facts.push({kind,subject,text:[subject,description].filter(Boolean).join(' — '),from:period?.[1],to:period?.[2]});
    }
  }
  if(!facts.length)return;
  const aboutText=boundedAbout(aboutBody);
  const summary=[plainLinkedinText(headline??''),aboutText].filter(Boolean).join(' — ');
  return {name,summary,aboutText:aboutText||undefined,facts:facts.slice(0,100)};
}

const allowed:Record<string,string> = { 'positions.csv':'experience','experience.csv':'experience','projects.csv':'project','education.csv':'education','honors.csv':'honor','honors and awards.csv':'honor','publications.csv':'publication','certifications.csv':'certification','licenses.csv':'certification','volunteer experience.csv':'volunteer','skills.csv':'skill','languages.csv':'language','patents.csv':'patent','profile.csv':'profile','summary.csv':'profile','about.csv':'profile' };
function archiveFact(kind:string,row:Record<string,unknown>):ProfessionalFact|undefined {
  const values=new Map(Object.entries(row).map(([key,value])=>[
    key.toLowerCase().replace(/[^a-z]/gu,''),clean(value,600),
  ]));
  if(kind==='profile') {
    const about=values.get('about')||values.get('summary');
    const text=about&&permittedChatText(about,600).replace(/\[(?:link|email|removed|phone)\]/gu,' ').replace(/\s+/gu,' ').trim();
    return text?{kind:'profile',text,private:true}:undefined;
  }
  const get=(...names:string[])=>names.map(name=>values.get(name)).find(Boolean)||'';
  const subject=get('companyname','schoolname','school','organizationname','organization','title','name');
  const title=get('title','degree','name');
  const description=get('description','summary','notes','publication');
  const from=get('startedon','startdate','issuedon','publicationdate');
  const to=get('finishedon','enddate');
  const link=get('url','linkedinurl','publicationurl');
  const text=permittedChatText([...new Set([subject,title,description].filter(Boolean))].join(' · '),700);
  if(!text)return;
  return {kind,text,...(subject?{subject:permittedChatText(subject,160)}:{}),...(from?{from}:{}),...(to?{to}:{}),
    ...(/^https?:\/\//iu.test(link)?{url:link}:{}),private:true};
}

export function parseLinkedinArchive(buffer:Buffer):ProfessionalFact[] {
  const invalid=()=>new Error('Invalid LinkedIn ZIP archive.');
  if(buffer.length<22||buffer.length>20_000_000)throw invalid();
  const directoryEnd=buffer.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  if(directoryEnd<0||directoryEnd+22>buffer.length)throw invalid();
  const entries=buffer.readUInt16LE(directoryEnd+10);
  const directorySize=buffer.readUInt32LE(directoryEnd+12);
  let cursor=buffer.readUInt32LE(directoryEnd+16);
  if(entries>5000||cursor+directorySize>directoryEnd)throw invalid();

  const facts:ProfessionalFact[]=[];
  let uncompressedTotal=0;
  for(let i=0;i<entries&&facts.length<1000;i++){
    if(cursor+46>directoryEnd||buffer.readUInt32LE(cursor)!==0x02014b50)throw invalid();
    const method=buffer.readUInt16LE(cursor+10);
    const compressed=buffer.readUInt32LE(cursor+20),size=buffer.readUInt32LE(cursor+24);
    const nameLength=buffer.readUInt16LE(cursor+28),extra=buffer.readUInt16LE(cursor+30),comment=buffer.readUInt16LE(cursor+32);
    const local=buffer.readUInt32LE(cursor+42);
    const name=buffer.subarray(cursor+46,cursor+46+nameLength).toString('utf8');
    cursor+=46+nameLength+extra+comment;
    if(cursor>directoryEnd)throw invalid();
    const parts=name.split(/[\\/]/u),base=parts.at(-1)!.toLowerCase();
    if(!Object.hasOwn(allowed,base)||parts.some(part=>!part||part==='..'))continue;

    uncompressedTotal+=size;
    if(size>5_000_000||compressed>5_000_000||uncompressedTotal>15_000_000)throw invalid();
    if(local+30>buffer.length||buffer.readUInt32LE(local)!==0x04034b50)throw invalid();
    const localNameLength=buffer.readUInt16LE(local+26);
    if(buffer.subarray(local+30,local+30+localNameLength).toString('utf8')!==name)throw invalid();
    const start=local+30+localNameLength+buffer.readUInt16LE(local+28);
    if(start+compressed>directoryEnd||(method!==0&&method!==8))throw invalid();

    const data=buffer.subarray(start,start+compressed);
    const csv=method===0?data:inflateRawSync(data,{maxOutputLength:Math.max(1,size)});
    if(csv.length!==size)throw invalid();
    const remaining=1000-facts.length;
    const rows=parse(csv,{bom:true,columns:true,skip_empty_lines:true,to:remaining,max_record_size:100_000}) as Record<string,unknown>[];
    for(const row of rows){
      const fact=archiveFact(allowed[base],row);
      if(fact)facts.push(fact);
    }
  }
  return facts;
}

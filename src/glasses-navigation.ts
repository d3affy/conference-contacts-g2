export type Row = {id:string;label:string};
const ordinals=[['first','первый','первое','первую','первого'],['second','второй','второе','вторую','второго'],
  ['third','третий','третье','третью','третьего'],['fourth','четвертый','четвертое','четвертую'],
  ['fifth','пятый','пятое','пятую'],['sixth','шестой'],['seventh','седьмой'],['eighth','восьмой']];
const normalize=(text:string)=>text.toLowerCase().replaceAll('ё','е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();

// These shortcuts operate displayed controls. Free-form research stays in the shared chat agent.
export function spokenControl(text:string,rows:readonly Row[]) {
  const key=normalize(text).replace(/^(?:open|show|открой|покажи) (?:мне )?/u,'');
  const aliases:Record<string,string[]>={
    new:['новый чат'],saved:['сохраненные','сохраненное'],history:['история','историю'],
    upcoming:['предстоящие','ближайшие','добавь в предстоящие'],profile:['профиль','мой профиль','обо мне'],
    notes:['заметки','мои заметки'],add:['добавить заметку'],ask:['спросить'],save:['сохрани','сохранить'],
    brief:['бриф'],read:['прочитай ответ','весь ответ'],messages:['переписка','переписку'],sources:['источники'],
    goal:['моя цель','цель'],about:['о себе'],attach:['обсудить'],next:['дальше'],prev:['назад'],
  };
  return rows.find(r=>normalize(r.label)===key || aliases[r.id]?.includes(key));
}
export const isBriefWrite=(text:string)=>/^(?:please\s+)?(?:add (?:a |this )?note|save (?:a |this )?note|mark (?:as|this|that|them|it)|запиши\s|добавь (?:заметку|в заметки)|сохрани (?:заметку|в заметки)|отметь[, ]|пометь[, ])/iu.test(text.trim());

export function spokenDecision(text:string) {
  const words=normalize(text);
  if(/^(?:yes|yeah|confirm|save it|yes (?:please|save(?: it)?)|да|подтверди|подтверждаю|сохрани|да (?:сохрани|запиши|добавь|подтверди|давай))$/u.test(words))return true;
  if(/^(?:no|no thanks|no cancel|cancel|отмена|отмени|нет|нет (?:отмени|не надо)|не надо)$/u.test(words))return false;
}

export function spokenSelection(text:string,items:readonly Row[]) {
  const words=normalize(text);
  const direct=items.filter(row=>normalize(row.label)===words);
  if(direct.length===1)return {row:direct[0],save:false,upcoming:false};
  const match=/^(?:(open|select|show|save|открой|покажи|выбери|сохрани|добавь) )?(?:the |мне )?(.+?)(?: (?:to|в) (upcoming|предстоящие|ближайшие))?$/u.exec(words);
  if(!match)return;
  const [,verb,target,upcoming]=match;
  const ordinal=target.replace(/^(?:event|result|number|номер|событие|евент) /u,'')
    .replace(/ (?:one|event|result|meetup|человека|событие|ивент|евент|митап|результат)$/u,'');
  const index=/^[1-9]\d?$/u.test(ordinal)?Number(ordinal)-1:ordinals.findIndex(options=>options.includes(ordinal));
  const named=items.filter(item=>normalize(item.label.replace(/^\d+\. /,''))===target);
  const row=index>=0?items[index]:verb&&named.length===1?named[0]:undefined;
  if(!row||verb==='добавь'&&!upcoming)return;
  return {row,save:verb==='save'||verb==='сохрани'||Boolean(upcoming),upcoming:Boolean(upcoming)};
}

// Each page fits the G2 text area, including double-width characters.
export function lensTextPages(text:string) {
  const lines:string[]=[];
  for(const raw of text.split(/\r?\n/)) {
    let line='',width=0;
    for(const word of raw.trim().split(/\s+/u)) {
      const cells=(ch:string)=>/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u.test(ch)?2:1;
      const size=Array.from(word).reduce((n,ch)=>n+cells(ch),0);
      if(line&&width+1+size>40){lines.push(line);line='';width=0;}
      if(line){line+=' ';width++;}
      for(const ch of word) {
        if(width+cells(ch)>40){lines.push(line);line='';width=0;}
        line+=ch;width+=cells(ch);
      }
    }
    lines.push(line);
  }
  const pages:string[]=[];
  for(let i=0;i<lines.length;i+=3)pages.push(lines.slice(i,i+3).join('\n'));
  return pages;
}

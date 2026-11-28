import { field,fields,idField,problem } from './input.ts';

export const maxChatAttachments=4;
export const maxAttachmentLength=1000;
const attachmentKinds=['overview','conversation','note','fact','why','quote'] as const;
export type ChatAttachment={kind:typeof attachmentKinds[number];text:string;id?:string};

export function readChatAttachments(value:unknown):ChatAttachment[]|undefined {
  if(value===undefined)return;
  if(!Array.isArray(value)||value.length>maxChatAttachments)throw problem(400,'Attach up to four items.');
  return value.length?value.map(item=>{
    const {kind,text,id}=fields(item);
    if(!attachmentKinds.includes(kind as ChatAttachment['kind']))throw problem(400,'Invalid attachment.');
    return {kind:kind as ChatAttachment['kind'],text:field(text,maxAttachmentLength,'attachment text'),
      ...(id!==undefined?{id:kind==='note'?idField(id):field(id,100,'attachment ID')}:{})};
  }):undefined;
}

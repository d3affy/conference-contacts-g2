import { BeforehiError } from './beforehi-client.ts';
import type { Brief, ChatAttachment, ChatThread, ChatTurn, TopicPersonal } from './beforehi-client.ts';
import type { GlassesRequest } from './glasses-library.ts';
import type { TopicEdit } from '../server/topic-personal.ts';

export type PendingBriefAction = {jobId:string;proposal:NonNullable<ChatTurn['topic_proposal']>};
export type Section = {label:string;attachment:ChatAttachment};

export function briefSections(brief:Brief,personal:TopicPersonal):Section[] {
  const answer=brief.answer;
  const sections:Section[]=[];
  const add=(label:string,kind:ChatAttachment['kind'],text?:string,id?:string)=>{
    if(text)sections.push({label,attachment:{kind,text,...(id?{id}:{})}});
  };
  add('Overview','overview',answer.detail || answer.hud);
  add('Why this recommendation','why',answer.why || answer.event?.why);
  add('Conversation starter','conversation',personal.conversation || answer.conversation);
  for(const [index,fact] of (answer.facts ?? []).entries())add('Fact '+(index+1),'fact',fact.text,String(index));
  for(const [index,note] of personal.notes.entries())add('Note '+(index+1),'note',note.text,note.id);
  return sections;
}

export class GlassesBriefLens {
  private receipts=new Map<string,string>();
  constructor(private readonly request:GlassesRequest,readonly threadId:string,public personal:TopicPersonal) {}

  private async mutate(body:Record<string,unknown>) {
    const scope=JSON.stringify(body);
    const key=this.receipts.get(scope) ?? crypto.randomUUID();
    this.receipts.set(scope,key);
    try {
      this.personal=await this.request<TopicPersonal>('/chat/topics/'+encodeURIComponent(this.threadId)+'/brief','POST',
        {...body,client_request_id:key});
      this.receipts.delete(scope);
    } catch(error) {
      if(error instanceof BeforehiError && error.status<500 && ![408,429].includes(error.status)) {
        this.receipts.delete(scope);
        if(error.status===409) {
          const fresh=await this.request<ChatThread>('/chat/threads/'+encodeURIComponent(this.threadId));
          if(fresh.personal)this.personal=fresh.personal;
        }
      }
      throw error;
    }
  }
  edit(change:TopicEdit) {return this.mutate({...change,version:this.personal.version});}
  confirm(pending:PendingBriefAction,approved:boolean) {
    return this.mutate({action:'confirm',job_id:pending.jobId,approved,version:pending.proposal.version});
  }
}

import type { GlassesRequest } from './glasses-library.ts';
import type { Preferences } from './beforehi-client.ts';

export class GlassesProfileClient {
  constructor(private readonly request:GlassesRequest) {}
  read() {return this.request<Preferences>('/preferences');}
  set(field:'about'|'goal',text:string) {
    return this.request<Preferences>('/preferences','PATCH',{[field]:text.trim()});
  }
}

import type { GlassesRequest } from './glasses-library.ts';
import { effectiveProfileAbout,type Preferences,type ProfileSetup } from './beforehi-client.ts';

export class GlassesProfileClient {
  constructor(private readonly request:GlassesRequest) {}
  async read() {
    const [preferences,setup]=await Promise.all([this.request<Preferences>('/preferences'),this.request<ProfileSetup>('/profile/setup')]);
    return {...preferences,about:effectiveProfileAbout(preferences,setup)};
  }
  set(field:'about'|'goal',text:string) {
    return this.request<Preferences>('/preferences','PATCH',{[field]:text.trim()});
  }
}

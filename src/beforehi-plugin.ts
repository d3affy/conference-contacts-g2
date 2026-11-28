import type { Brief, Pairing } from './beforehi-client';

export type GlassesRoute = { kind:'home'|'saved' } | { kind:'pairing'; pairing?:Pairing } |
  { kind:'brief'; brief:Brief; threadId?:string } | {kind:'link';label:string;url:string} | {kind:'error';message:string};

export interface BeforeHiPluginHost {
  request<T>(path:string,method?:string,data?:unknown,extra?:Record<string,string>):Promise<T>;
  dictate(wav:ArrayBuffer,signal:AbortSignal):Promise<string>;
  observeGlasses(listener:(route:GlassesRoute)=>void):void;
  presentBrief(brief:Brief,threadId?:string,saved?:boolean):void;
  preparePairing():Promise<Pairing>;
  pairing(action:'pair'|'transfer'|'keep'):void;
  openEventSearch():void;
}

declare global {
  interface Window { beforeHiPluginHost?: (frame:Window)=>BeforeHiPluginHost|undefined }
}

export function connectPluginHost() {
  if(window.parent===window)return undefined;
  try {return window.parent.beforeHiPluginHost?.(window);}
  catch {return undefined;}
}

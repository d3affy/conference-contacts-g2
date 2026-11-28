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
  resetAccount():void;
}

let host:BeforeHiPluginHost|undefined;

export function registerPluginHost(plugin:BeforeHiPluginHost) {
  host=plugin;
}

export function connectPluginHost() {
  return host;
}

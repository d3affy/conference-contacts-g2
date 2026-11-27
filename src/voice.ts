import { AudioInputSource, type EvenAppBridge } from '@evenrealities/even_hub_sdk';

import { pcm16MonoWav } from './wav.ts';
export { pcm16MonoWav } from './wav.ts';

/** A release can arrive while the native permission request is still pending. */
export function createVoiceCapture(bridge:Pick<EvenAppBridge,'audioControl'>, onState:(text:string)=>void, onAudio:(wav:ArrayBuffer)=>void, limitMs=20000) {
  let phase:'idle'|'opening'|'recording'|'closing'='idle', chunks:Uint8Array[]=[], length=0;
  let opened:Promise<boolean>|undefined, timer:ReturnType<typeof setTimeout>|undefined, cancelled=false;
  const reset=()=>{chunks.forEach(chunk=>chunk.fill(0)); chunks=[]; length=0; phase='idle'; opened=undefined; clearTimeout(timer);};
  async function finish(discard=false) {
    if (discard) cancelled=true;
    if (phase==='idle' || phase==='closing') return;
    phase='closing'; clearTimeout(timer);
    const ok=await opened;
    if (ok) { try {await bridge.audioControl(false);} catch { /* native transport disconnected */ } }
    const wasCancelled=cancelled;
    if (wasCancelled) {reset();onState('');return;}
    const bytes=new Uint8Array(length-length%2);
    let pos=0;
    for (const chunk of chunks) {
      const size=Math.min(bytes.length-pos,chunk.length);
      bytes.set(chunk.subarray(0,size),pos); pos+=size;
    }
    reset();
    if (!ok || !bytes.length) {onState('No audio captured. Hold to retry or type on your phone.'); return;}
    const wav=pcm16MonoWav(bytes);
    bytes.fill(0);
    onState('Transcribing…'); onAudio(wav);
  }
  function start() {
    if (phase!=='idle') return;
    cancelled=false; phase='opening'; onState('Opening microphone…');
    opened=bridge.audioControl(true,AudioInputSource.Glasses).catch(()=>false);
    void opened.then(ok=>{
      if (phase!=='opening') return;
      if (!ok) {reset();onState('Microphone unavailable. Type your request on the phone.');return;}
      phase='recording';onState('Listening… release to finish');
      timer=setTimeout(()=>void finish(),limitMs);
    });
  }
  function append(bytes:Uint8Array) {
    if ((phase!=='opening' && phase!=='recording') || !bytes.length) return;
    const chunk=bytes.slice(0,Math.max(0,32000*limitMs/1000-length));
    chunks.push(chunk); length+=chunk.length;
    if (length>=32000*limitMs/1000) void finish();
  }
  return {start,finish,append,isActive:()=>phase!=='idle'};
}

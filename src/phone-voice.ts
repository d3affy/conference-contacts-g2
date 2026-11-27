import { pcm16MonoWav } from './wav.ts';

export type VoiceState = {phase:'idle'|'opening'|'recording'|'transcribing';seconds:number;error?:string};
const sampleRate=16_000;
const maxSeconds=30;

async function microphoneWav(chunks:Blob[],type:string) {
  const encoded=await new Blob(chunks,{type}).arrayBuffer();
  if(!encoded.byteLength)throw new Error('No speech captured. Hold the microphone to try again.');
  // Decoding also resamples the browser recording to the service's sample rate.
  const audio=await new OfflineAudioContext(1,1,sampleRate).decodeAudioData(encoded);
  const channels=Array.from({length:audio.numberOfChannels},(_,index)=>audio.getChannelData(index));
  const length=Math.min(audio.length,sampleRate*maxSeconds);
  const pcm=new Uint8Array(length*2);
  const samples=new DataView(pcm.buffer);
  for(let index=0;index<length;index++) {
    let sample=0;
    for(const channel of channels)sample+=channel[index];
    sample=Math.max(-1,Math.min(1,sample/channels.length));
    samples.setInt16(index*2,sample*(sample<0?32768:32767),true);
  }
  const wav=pcm16MonoWav(pcm);
  pcm.fill(0);
  for(const channel of channels)channel.fill(0);
  return wav;
}

type Capture = {controller:AbortController;stream?:MediaStream;recorder?:MediaRecorder;chunks:Blob[];
  ticker?:ReturnType<typeof setInterval>;deadline?:ReturnType<typeof setTimeout>};

function releaseMicrophone(stream?:MediaStream) {
  stream?.getTracks().forEach(track=>track.stop());
}

export function createPhoneVoice(transcribe:(wav:ArrayBuffer,signal:AbortSignal)=>Promise<string>,
  onState:(state:VoiceState)=>void,onDraft:(text:string)=>void) {
  let state:VoiceState={phase:'idle',seconds:0};
  let active:Capture|undefined;
  function update(phase:VoiceState['phase'],seconds=0,error?:string) {
    state={phase,seconds,error};
    onState(state);
  }
  function cancel(error?:string) {
    const capture=active;
    active=undefined;
    if(capture) {
      capture.controller.abort();
      clearInterval(capture.ticker);
      clearTimeout(capture.deadline);
      if(capture.recorder?.state==='recording')capture.recorder.stop();
      releaseMicrophone(capture.stream);
      capture.chunks.length=0;
    }
    if(capture||state.error!==error)update('idle',0,error);
  }
  async function complete(capture:Capture,recorder:MediaRecorder) {
    if(active!==capture)return;
    clearInterval(capture.ticker);
    releaseMicrophone(capture.stream);
    update('transcribing');
    capture.deadline=setTimeout(()=>cancel('Transcription timed out. Try again or type.'),18_000);
    let wav:ArrayBuffer|undefined;
    try {
      wav=await microphoneWav(capture.chunks,recorder.mimeType);
      if(active!==capture)return;
      const text=(await transcribe(wav,capture.controller.signal)).trim();
      if(active!==capture)return;
      cancel(text?undefined:'No speech captured. Hold the microphone to try again.');
      if(text)onDraft(text);
    } catch(error) {
      if(active!==capture)return;
      const message=wav||!(error instanceof DOMException)?(error as {message?:string})?.message:undefined;
      cancel(message||'Could not transcribe this recording. Try again or type.');
    } finally {if(wav)new Uint8Array(wav).fill(0);}
  }
  function stop() {
    if(active?.recorder?.state!=='recording')return;
    clearInterval(active.ticker);
    update('transcribing');
    active.recorder.stop();
    releaseMicrophone(active.stream);
  }
  async function start() {
    if(active)return;
    if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'||typeof OfflineAudioContext==='undefined') {
      cancel('Microphone unavailable here. You can type or use keyboard dictation.');
      return;
    }
    const capture:Capture={controller:new AbortController(),chunks:[]};
    active=capture;
    update('opening');
    try {
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(active!==capture) {releaseMicrophone(stream);return;}
      capture.stream=stream;
      const recorder=new MediaRecorder(stream);
      capture.recorder=recorder;
      recorder.addEventListener('dataavailable',event=>{
        if(active===capture&&event.data.size)capture.chunks.push(event.data);
      });
      recorder.addEventListener('stop',()=>void complete(capture,recorder),{once:true});
      recorder.addEventListener('error',()=>{
        if(active===capture)cancel('Recording interrupted. Try again or type.');
      },{once:true});
      recorder.start();
      const started=Date.now();
      capture.ticker=setInterval(()=>{
        const seconds=Math.floor((Date.now()-started)/1000);
        if(seconds>=maxSeconds)stop();
        else update('recording',seconds);
      },1000);
      update('recording');
    } catch(error) {
      if(active!==capture)return;
      cancel((error as {name?:string})?.name==='NotAllowedError'?
        'Microphone access is needed for dictation. Allow access or type your message.':
        'Could not open the microphone. Try again or type.');
    }
  }
  return {start,stop,cancel,state:()=>state};
}

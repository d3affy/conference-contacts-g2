import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { ResearchBudget } from './budget.ts';
import { dictationVocabulary } from './dictation-vocabulary.ts';

export function meteredStt(db:Pool,fetcher=fetch) {
  return async (audio:Buffer,account?:string) => {
    const key=process.env.DEEPGRAM_API_KEY;
    if ((!key || process.env.BEFOREHI_PAID!=='1')) throw Error('Voice unavailable.');
    const seconds=(audio.length-44)/32_000;
    if(seconds<=0||seconds>60) throw Error('Voice capture is out of range.');
    const url = new URL('https://api.deepgram.com/v1/listen');
    url.search = new URLSearchParams([
      ['model', 'nova-3'], ['language', 'multi'], ['language_hint', 'ru'], ['language_hint', 'en'],
      ['smart_format', 'true'], ['mip_opt_out', 'true'], ['redact_usage', 'true'],
    ]).toString();
    if (account) {
      const terms = await dictationVocabulary(db, account).catch((): string[] => []);
      for (const term of terms) url.searchParams.append('keyterm', term);
    }
    const budget=new ResearchBudget(db,randomUUID(),Date.now()+12_000);
    const transcript=await budget.call('deepgram',Math.max(7000,Math.ceil(500*seconds)),'deepgram-nova-3-test-2026-11',async signal=>{
      const copy=new Uint8Array(audio);
      try {
        const response=await fetcher(url,{
          method:'POST',redirect:'error',signal,headers:{Authorization:'Token '+key,'content-type':'audio/wav'},body:copy,
        });
        if(!response.ok) throw Error('Transcription unavailable.');
        const data=await response.json() as {results?:{channels?:{alternatives?:{transcript?:string}[]}[]}};
        const text=data.results?.channels?.[0]?.alternatives?.[0]?.transcript;
        if(typeof text!=='string' || !text.trim()) throw Error('No speech recognized.');
        return text.trim().slice(0,1200);
      } finally {copy.fill(0);}
    });
    if(!transcript) throw Error('Transcription unavailable.');
    return transcript;
  };
}

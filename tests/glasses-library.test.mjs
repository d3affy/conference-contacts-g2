import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { lensTextPages, spokenSelection } from '../src/glasses-navigation.ts';
const vite=await createServer({configFile:false,appType:'custom',logLevel:'silent',server:{middlewareMode:true,hmr:false,watch:null}});
after(()=>vite.close());
const {GlassesLibrary,answerRows}=await vite.ssrLoadModule('/src/glasses-library.ts');
const {GlassesBriefLens}=await vite.ssrLoadModule('/src/glasses-brief.ts');

test('lens result selection keeps candidate questions and individual event IDs distinct',()=>{
  const brief={id:'answer',answer:{events:[{id:'event',name:'Builders Berlin',brief_id:'builders'}],
    event_choices:[{url:'https://luma.com/pitch',name:'Pitch night'}],candidates:[{name:'Mira',organization:'Frame'}]}};
  const rows=answerRows(brief,'Who is presenting?');
  assert.equal(rows[0].ref.brief_id,'builders');
  assert.equal(rows[1].question,'Who is presenting? https://luma.com/pitch');
  assert.equal(rows[2].question,'Mira at Frame');
  const menu=rows.map((row,i)=>({id:String(i),label:(i+1)+'. '+row.label}));
  assert.equal(spokenSelection('сохрани первый евент',menu).row.id,'0');
  assert.equal(spokenSelection('добавь второй в предстоящие',menu).upcoming,true);
  assert.equal(spokenSelection('во сколько будет первый евент?',menu),undefined);
  assert.equal(lensTextPages('Long excerpt '.repeat(90)).length>5,true);
});

test('glasses bookmark toggles send the version read from the server',async()=>{
  const calls=[]; const lib=new GlassesLibrary(async(...args)=>{calls.push(args);return {};});
  await lib.update({id:'b',version:4},{upcoming:false});
  assert.deepEqual(calls,[['/bookmarks/b','PATCH',{upcoming:false},{'if-match':'"4"'}]]);
});

test('retrying a lost Brief receipt is idempotent and confirmation uses the proposal version',async()=>{
  const calls=[];const lens=new GlassesBriefLens(async(path,method,body)=>{
    calls.push(body);if(calls.length===1)throw new TypeError('Connection lost');return {version:3,notes:[],marked:true};
  },'thread',{version:2,notes:[],marked:false});
  await assert.rejects(lens.edit({action:'mark',marked:true}));
  await lens.edit({action:'mark',marked:true});
  assert.equal(calls[0].client_request_id,calls[1].client_request_id);
  await lens.confirm({jobId:'job',proposal:{version:1,edit:{action:'add_note',text:'Draft'}}},false);
  assert.equal(calls[2].version,1);
  assert.equal(calls[2].job_id,'job');
});

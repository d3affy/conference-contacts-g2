import assert from 'node:assert/strict';
import { test } from 'node:test';
import { europeDeal } from '../server/europe.ts';
import { decideIdentity } from '../server/identity.ts';
import { relevantFacts, independentEvidence } from '../server/evidence.ts';
import { applyPublicAnnouncements } from '../server/beforehi-work.ts';

test('continental geography does not turn an office into an investment and respects EU accession', () => {
  const base = {actor:'Fund',recipient:'Target',instrument:'equity',deal_status:'closed',source:'primary'};
  assert.deepEqual(europeDeal({...base,geography_kind:'investor_hq',country:'DE'}),{bucket:'insufficient',reason:'investor_office_only'});
  assert.equal(europeDeal({...base,geography_kind:'deployment_country',country:'CY',on:'2004-04-30'}).bucket,'outside');
  assert.equal(europeDeal({...base,geography_kind:'deployment_country',country:'CY',on:'2004-05-01'}).bucket,'strict_match');
  assert.equal(europeDeal({...base,geography_kind:'deployment_country',country:'GB',on:'2026-07-01'}).bucket,'strict_match');
});

test('public X quotes and unrelated handles do not become attendance evidence',()=>{
  const person={id:'public',name:'Alex Test',socials:{x:'alex_test'},sources:[]};
  const post={id:'42',url:'https://x.com/alex_test/status/42',handle:'alex_test',title:'Alex',date:'2026-11-25T00:00:00Z',
    text:"I am speaking at Founders Forum",kind:'original'};
  assert.deepEqual(applyPublicAnnouncements([person],'Founders Forum',[{...post,kind:'quote'},{...post,handle:'unrelated'}]),[person]);
  assert.equal(applyPublicAnnouncements([person],'Founders Forum',[post])[0].sources[0].url,post.url);
});

test('control of the same username is insufficient and conflicts force a review', () => {
  assert.deepEqual(decideIdentity({same_handle:true}),{state:'candidate',auto_merge:false});
  assert.deepEqual(decideIdentity({verified_ids_conflict:true,official_org_bio_links_profile:true}),{state:'review',auto_merge:false});
  assert.deepEqual(decideIdentity({verified_did_handle:true,person_anchor:false}),{state:'account_control_only',auto_merge:false});
});

test('the newer appointing issuer can explicitly supersede a role; copied evidence is one group', () => {
  const evidence = (id, url, label, excerpt) => ({id,claim_id:id,url,label,excerpt,observed_at:'2026-11-26T00:00:00Z'});
  const prior = {id:'old',predicate:'role_at',value:'Alex Morgan',effective_on:'2024-01-01',until_on:null,
    evidence:evidence('old','https://issuer.example/2024','Issuer','Appoints Alex Morgan as CEO')};
  const current = {id:'new',predicate:'role_at',value:'Casey Ruiz',effective_on:'2026-03-26',until_on:null,
    evidence:evidence('new','https://issuer.example/2026','Issuer','Casey Ruiz succeeds Alex Morgan as CEO')};
  const future = {...current,id:'future',effective_on:'2027-01-01',value:'Future Name'};
  const result = relevantFacts([prior,current,future], '2026-11-26');
  assert.deepEqual(result.current.map(row=>row.id), ['new']);
  assert.deepEqual(result.historical.map(row=>row.id), ['old']);
  const syndicated = {...current,evidence:evidence('copy','https://copy.example/same','Syndicated announcement',
    'Casey Ruiz succeeds Alex Morgan as CEO')};
  assert.equal(independentEvidence([current, syndicated]).length, 1);
});

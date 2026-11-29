import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { load } from 'cheerio';
import { boundedAbout, cachedLinkedinProfile, publicProfessionalFacts, parseLinkedinArchive } from '../server/professional-profile.ts';

test('parses Parallel LinkedIn markdown without contact and formatting residue', () => {
  const profile = cachedLinkedinProfile(`# Morgan Sample

### Sample City, Germany Contact Info

## About

https://example.com
I build things for technical teams.

## Experience & Education

* ### ExampleCo

2021 \\- 2025

 #### \

## Projects

* ### Example Studio Tool

  #### Jan 2026 \\- Jul 2026

  Project description.

## Honors & Awards

* ### Title
  #### Organization
  #### Aug 2025
 description

## Explore more posts
...`);
  assert.equal(profile.name, 'Morgan Sample');
  assert.ok(profile.summary.includes('I build things for technical teams.'));
  assert.ok(profile.facts.some(f => f.kind === 'project' && f.subject === 'Example Studio Tool' && f.text.includes('Project description.')));
  assert.ok(profile.facts.some(f => f.kind === 'honor' && f.subject === 'Title' && f.text.includes('Organization')));
  assert.ok(!profile.facts.some(f => f.kind === 'experience' && f.subject === 'ExampleCo'));
  assert.ok(profile.facts.some(f => f.kind === 'project' && f.subject === 'Example Studio Tool' && f.from === 'Jan 2026' && f.to === 'Jul 2026'));
  assert.ok(profile.facts.every(f => !f.text.includes('#') && !f.text.includes('\\')));
  assert.ok(!JSON.stringify(profile).includes('Sample City'));
  assert.ok(!JSON.stringify(profile).includes('Jan 2026 - Jul 2026'));
});

function zip(entries) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, text] of entries) {
    const n = Buffer.from(name), raw = Buffer.from(text), body = deflateRawSync(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50,0); h.writeUInt16LE(20,4); h.writeUInt16LE(8,8); h.writeUInt32LE(body.length,18); h.writeUInt32LE(raw.length,22); h.writeUInt16LE(n.length,26);
    locals.push(Buffer.concat([h,n,body]));
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50,0); c.writeUInt16LE(20,4); c.writeUInt16LE(20,6); c.writeUInt16LE(8,10); c.writeUInt32LE(body.length,20); c.writeUInt32LE(raw.length,24); c.writeUInt16LE(n.length,28); c.writeUInt32LE(offset,42);
    centrals.push(Buffer.concat([c,n])); offset += h.length+n.length+body.length;
  }
  const cd = Buffer.concat(centrals), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50,0); e.writeUInt16LE(entries.length,8); e.writeUInt16LE(entries.length,10); e.writeUInt32LE(cd.length,12); e.writeUInt32LE(offset,16); return Buffer.concat([...locals,cd,e]);
}

test('extracts only the subject LinkedIn professional sections and preserves dates and links', () => {
  const $ = load(`<section id="experience"><li><h3>Engineer</h3><span>Acme</span><time>Jan 2020</time><time>Mar 2022</time></li></section><section id="projects"><li><h3>Open Tool</h3><p>Built it</p><a href="https://example.com/tool">demo</a></li></section><section id="recommendations"><p>Someone else said this</p></section>`);
  const facts = publicProfessionalFacts($, { name: 'Alex' }, 'https://www.linkedin.com/in/alex');
  assert.equal(facts.length, 2); assert.equal(facts[0].kind, 'experience'); assert.equal(facts[0].from, 'Jan 2020'); assert.equal(facts[0].to, 'Mar 2022'); assert.equal(facts[1].url, 'https://example.com/tool');
  assert.ok(facts.every(x => !x.text.includes('Someone else')));
});

test('parses official deflated CSVs with quoted multiline cells and ignores sensitive/unapproved files', () => {
  const archive = zip([
    ['Positions.csv', 'Company Name,Title,Started On,Finished On,Description\n"Acme, Inc.",Engineer,2020-01,2022-03,"Built\nplatform"\n'],
    ['Recommendations Received.csv', 'Recommender,Text\nBob,secret\n'],
    ['Contacts.csv', 'Name,Email\nBob,bob@example.com\n'],
  ]);
  const facts = parseLinkedinArchive(archive);
  assert.deepEqual(facts, [{kind:'experience', text:'Acme, Inc. · Engineer · Built\nplatform', subject:'Acme, Inc.', from:'2020-01', to:'2022-03', private:true}]);
});

test('rejects malformed and traversal ZIP archives', () => {
  assert.throws(() => parseLinkedinArchive(Buffer.from('not zip')), /archive|ZIP/i);
  assert.deepEqual(parseLinkedinArchive(zip([['../Positions.csv','Company Name,Title\nAcme,Engineer\n']])), []);
});

test('supports common class sections, datetime dates, and JSON-LD professional fields', () => {
  const $ = load('<div class="experience"><ul><li><h3>Builder</h3><time datetime="2021-01">Jan 2021</time><time datetime="2023-02">Feb 2023</time><p>Shipped products</p></li></ul></div><div class="skills"><li>TypeScript</li></div>');
  const facts = publicProfessionalFacts($, { jobTitle: 'Builder', award: 'Top Builder', knowsLanguage: ['English'] }, 'https://www.linkedin.com/in/alex');
  assert.ok(facts.some(x => x.kind === 'experience' && x.from === '2021-01' && x.to === '2023-02'));
  assert.ok(facts.some(x => x.kind === 'honor' && x.text === 'Top Builder'));
  assert.ok(facts.some(x => x.kind === 'language' && x.text === 'English'));
});

test('keeps complete cached About sentences and archives only explicit About columns', () => {
  const profile = cachedLinkedinProfile(`# Alex Example\n\n## About\n\nI build useful tools. I care about clarity. This third sentence is deliberately long but still should be excluded when it would exceed the safe limit ${'x'.repeat(400)}\n\n## Experience\n\n### Acme\n\n2020 - 2022`);
  assert.equal(profile.aboutText, 'I build useful tools. I care about clarity.');
  const archive = zip([['Profile.csv', 'First Name,Last Name,Occupation,Summary,Contact Info\nAlex,Example,Engineer,"I build useful tools.",secret\n']]);
  assert.deepEqual(parseLinkedinArchive(archive), [{kind:'profile', text:'I build useful tools.', private:true}]);
});

test('bounds About at a complete sentence prefix', () => {
  const first = 'I build useful tools for people who need clear workflows and thoughtful collaboration '.repeat(3).trim();
  const second = 'I also mentor engineers and write about product design for curious teams.';
  const result = boundedAbout(`${first}. ${second}`);
  assert.equal(result, first + '.');
  assert.ok(result.length <= 320);
});

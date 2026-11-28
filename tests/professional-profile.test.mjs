import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { load } from 'cheerio';
import { publicProfessionalFacts, parseLinkedinArchive } from '../server/professional-profile.ts';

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

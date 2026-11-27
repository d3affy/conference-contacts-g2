import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseIcs,parseRoster } from '../server/imports.ts';
import { escapeHtml,safeHref,themeTokens } from '../src/mini-ui.ts';

test('private ICS supports a cancelled instance and a moved instance in an IANA time zone',()=>{
  const content=[
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//BeforeHi//Synthetic//EN',
    'BEGIN:VEVENT','UID:fixture-recurrence','DTSTAMP:20261125T090000Z',
    'DTSTART;TZID=Europe/Berlin:20261127T093000','DTEND;TZID=Europe/Berlin:20261127T100000',
    'RRULE:FREQ=DAILY;COUNT=3','SUMMARY:Fixture follow-up','END:VEVENT',
    'BEGIN:VEVENT','UID:fixture-recurrence','DTSTAMP:20261125T090000Z','SEQUENCE:1',
    'RECURRENCE-ID;TZID=Europe/Berlin:20261128T093000','STATUS:CANCELLED','END:VEVENT',
    'BEGIN:VEVENT','UID:fixture-recurrence','DTSTAMP:20261125T090000Z','SEQUENCE:1',
    'RECURRENCE-ID;TZID=Europe/Berlin:20261129T093000','DTSTART;TZID=Europe/Berlin:20261129T103000',
    'DTEND;TZID=Europe/Berlin:20261129T110000','SUMMARY:Moved fixture follow-up','END:VEVENT','END:VCALENDAR','',
  ].join('\r\n');
  const result=parseIcs(content,Date.parse('2026-11-26T00:00:00Z'));
  assert.deepEqual(result.map(row=>row.start),['2026-11-27T08:30:00.000Z','2026-11-29T09:30:00.000Z']);
  assert.ok(result.every(row=>row.subject===undefined));
  assert.equal(result[1].title,'Moved fixture follow-up');
});

test('CSV preserves approved professional metadata and drops private registration fields',()=>{
  const roster=parseRoster('name,company,role,status,email,phone,public_url\nAlex Fixture,Test Labs,CEO,approved,<test@example.test>,+100,https://example.test/about\nRejected User,Test Labs,CEO,pending,another@example.test,42,\n','organizer_csv');
  assert.deepEqual(roster,[{name:'Alex Fixture',organization:'Test Labs',role:'CEO',slot:'',
    url:'https://example.test/about',attendance:'registration_confirmed'}]);
});

test('only Telegram color tokens and safe source links reach the renderer',()=>{
  assert.deepEqual(themeTokens({bg_color:'#ffffff',button_color:'#504ec8',accent_text_color:'red; background: url(example)'}),
    [['--app-theme-bg-color','#ffffff'],['--app-theme-button-color','#504ec8']]);
  assert.deepEqual(themeTokens({bg_color:'#15191a',button_color:'#d8a238'}),
    [['--app-theme-bg-color','#15191a'],['--app-theme-button-color','#d8a238']]);
  assert.equal(safeHref('javascript:alert(1)'),'');
  assert.equal(safeHref('https://user:pw@example.test/'),'');
  assert.equal(escapeHtml('<a x="y">'), '&lt;a x=&quot;y&quot;&gt;');
});

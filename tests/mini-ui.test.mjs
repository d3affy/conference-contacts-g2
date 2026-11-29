import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { applyTheme,keyboardLayout,profileUpdateLabel } from '../src/mini-ui.ts';
import { launchTicket,pairingLink } from '../src/telegram-pairing.ts';

test('the mini surface keeps onboarding and profile controls shared across hosts',()=>{
  const source=readFileSync(new URL('../src/mini.ts',import.meta.url),'utf8');
  assert.match(source,/setup=Boolean\(profileSetup&&profileSetup\.step!=='done'\)/);
  assert.doesNotMatch(source,/setup=!plugin&&Boolean\(profileSetup&&profileSetup\.step!=='done'\)/);
  assert.doesNotMatch(source,/textarea name="about" maxlength="320" rows="2"'\+\(plugin\?' readonly'/);
  assert.doesNotMatch(source,/select name="runtime"'\+\(plugin\?' disabled'/);
});

test('profile updates use concise relative time and switch to a date after seven days', () => {
  const updated = new Date(2026, 10, 29, 12).toISOString();
  const start = Date.parse(updated);
  const cases = [
    [0, 'Updated recently'],
    [5, 'Updated 5 minutes ago'],
    [60, 'Updated 1 hour ago'],
    [2 * 1440, 'Updated 2 days ago'],
    [7 * 1440, 'Updated Nov 29, 2026'],
  ];
  for (const [minutes, label] of cases) {
    assert.equal(profileUpdateLabel(updated, start + minutes * 60_000), label);
  }
});

test('a pairing link round-trips the complete ticket through Telegram startapp',()=>{
  const ticket='0123456789abcdef'.repeat(2)+'_'+'_-'.repeat(11);
  const link='https://t.me/BeforeHiBot?startapp=pair_'+ticket;
  assert.equal(pairingLink({link_token:ticket,telegram_url:link},''),link);
  assert.equal(pairingLink({link_token:ticket,telegram_url:'https://example.com/?startapp=pair_'+ticket},'@BeforeHiBot'),link);
  assert.equal(launchTicket(new URLSearchParams({start_param:new URL(link).searchParams.get('startapp')}).toString()),ticket);
  assert.equal(launchTicket('start_param=settings_glasses'),'');
  assert.equal(launchTicket('start_param=pair_12345678'),'');
});

test('the keyboard is detected whether it covers the page or resizes the WebView', () => {
  assert.deepEqual(keyboardLayout(720,720,{height:390,offsetTop:22,scale:1},true),
    {open:true,height:390,bottom:308});
  assert.deepEqual(keyboardLayout(720,390,{height:390,offsetTop:0,scale:1},true),
    {open:true,height:390,bottom:0});
});

test('normal resizing, desktop focus and zoom do not activate keyboard layout', () => {
  assert.equal(keyboardLayout(720,480,{height:480,offsetTop:0,scale:1},false).open,false);
  assert.equal(keyboardLayout(720,720,{height:720,offsetTop:0,scale:1},true).open,false);
  assert.equal(keyboardLayout(720,720,{height:390,offsetTop:0,scale:1.5},true).open,false);
});

test('Telegram chrome follows the Mini App surface when the theme changes', () => {
  const properties = new Map();
  const root = { dataset: {}, style: {
    setProperty: (name, value) => properties.set(name, value),
    removeProperty: name => properties.delete(name),
  } };
  const applied = [];
  const telegram = {
    setHeaderColor: color => applied.push(['header', color]),
    setBackgroundColor: color => applied.push(['background', color]),
  };

  applyTheme(root, { bg_color: '#191a22', secondary_bg_color: '#252631' }, telegram);
  assert.equal(properties.get('--app-theme-secondary-bg-color'), '#252631');
  assert.deepEqual(applied.splice(0), [
    ['header', 'secondary_bg_color'],
    ['background', 'secondary_bg_color'],
  ]);

  applyTheme(root, { bg_color: '#ffffff' }, telegram);
  assert.equal(properties.has('--app-theme-secondary-bg-color'), false);
  assert.deepEqual(applied.splice(0), [
    ['header', 'bg_color'],
    ['background', 'bg_color'],
  ]);

  applyTheme(root, { secondary_bg_color: 'invalid' }, telegram);
  assert.deepEqual(applied, [['header','#ffffff'],['background','#ffffff']]);
  assert.doesNotThrow(() => applyTheme(root, { bg_color: '#ffffff' }, {}));
});

test('BeforeHi palettes ignore Telegram colors and switching back restores the current Telegram theme', () => {
  const properties = new Map([['--tg-theme-bg-color','#191a22']]);
  const root = { dataset: {}, style: {
    setProperty: (name, value) => properties.set(name, value),
    removeProperty: name => properties.delete(name),
  } };
  const chrome = [];
  const telegram = {
    colorScheme: 'dark',
    setHeaderColor: color => chrome.push(['header',color]),
    setBackgroundColor: color => chrome.push(['background',color]),
    setBottomBarColor: color => chrome.push(['bottom',color]),
  };
  const theme = { bg_color:'#191a22', text_color:'#ffffff', button_color:'#82a0ff', bottom_bar_bg_color:'#191a21' };
  applyTheme(root,theme,telegram,'dark');
  chrome.length=0;

  applyTheme(root,theme,telegram,'dark','light');
  assert.equal(root.dataset.colorScheme,'light');
  assert.equal(properties.has('--app-theme-button-color'),false);
  assert.equal(properties.get('--tg-theme-bg-color'),'#191a22');
  assert.deepEqual(chrome.splice(0),[['header','#ffffff'],['background','#ffffff'],['bottom','#ffffff']]);

  telegram.colorScheme='light';
  applyTheme(root,{ ...theme, button_color:'#1648a0' },telegram,'light','dark');
  assert.equal(root.dataset.colorScheme,'dark');
  assert.equal(properties.has('--app-theme-button-color'),false);
  assert.deepEqual(chrome.splice(0),[['header','#1c1c1c'],['background','#1c1c1c'],['bottom','#1c1c1c']]);

  applyTheme(root,{ ...theme, button_color:'#1648a0' },telegram,'dark','telegram');
  assert.equal(root.dataset.colorScheme,'light');
  assert.equal(properties.get('--app-theme-button-color'),'#1648a0');
  assert.deepEqual(chrome,[['header','bg_color'],['background','bg_color'],['bottom','bottom_bar_bg_color']]);
});

test('older Telegram clients use a supported header color when a BeforeHi theme is selected', () => {
  const root = { dataset: {}, style: { setProperty() {}, removeProperty() {} } };
  const colors = [];
  applyTheme(root,{ bg_color:'#191a22' },{
    isVersionAtLeast: () => false,
    setHeaderColor: color => colors.push(color),
  },'dark','light');
  assert.equal(root.dataset.colorScheme,'light');
  assert.deepEqual(colors,['bg_color']);
});

test('the Web App scheme takes precedence over the system without color tokens', () => {
  const root = { dataset: {}, style: { setProperty() {}, removeProperty() {} } };
  const telegram = { colorScheme: 'light' };
  applyTheme(root, {}, telegram, 'dark');
  assert.equal(root.dataset.colorScheme, 'light');

  telegram.colorScheme = 'dark';
  applyTheme(root, {}, telegram, 'light');
  assert.equal(root.dataset.colorScheme, 'dark');

  applyTheme(root, undefined, undefined, 'light');
  assert.equal(root.dataset.colorScheme, 'light');
});

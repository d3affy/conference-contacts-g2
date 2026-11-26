import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyTheme } from '../src/mini-ui.ts';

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
  assert.equal(properties.get('--tg-theme-secondary-bg-color'), '#252631');
  assert.deepEqual(applied.splice(0), [
    ['header', 'secondary_bg_color'],
    ['background', 'secondary_bg_color'],
  ]);

  applyTheme(root, { bg_color: '#ffffff' }, telegram);
  assert.equal(properties.has('--tg-theme-secondary-bg-color'), false);
  assert.deepEqual(applied.splice(0), [
    ['header', 'bg_color'],
    ['background', 'bg_color'],
  ]);

  applyTheme(root, { secondary_bg_color: 'invalid' }, telegram);
  assert.deepEqual(applied, []);
  assert.doesNotThrow(() => applyTheme(root, { bg_color: '#ffffff' }, {}));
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

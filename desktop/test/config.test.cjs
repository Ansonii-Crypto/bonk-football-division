const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULT_URL, normalizeServerUrl, isServerNavigation, isExternalLink, readConfig, writeConfig } = require('../config.cjs');

test('local development and HTTPS addresses normalize to origins', () => {
  for (const [input, expected] of [
    [' http://localhost:3000/ ', 'http://localhost:3000'],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
    ['https://CHAT.example.com:443/', 'https://chat.example.com']
  ]) assert.equal(normalizeServerUrl(input), expected);
});

test('unsafe schemes, public HTTP, credentials and ambiguous base URLs are rejected', () => {
  for (const input of [null, {}, '', 'localhost:3000', 'file:///etc/passwd',
    'javascript:alert(1)', 'data:text/html,test', 'http://example.com',
    'http://localhost.example.com:3000', 'https://user:password@example.com',
    'https://example.com/path', 'https://example.com/?key=secret', 'https://example.com/#fragment']) {
    assert.throws(() => normalizeServerUrl(input), undefined, String(input));
  }
});

test('chat navigation is confined to its configured server origin', () => {
  const origin = 'https://chat.example.com';
  assert.ok(isServerNavigation(`${origin}/home.html?view=dm#latest`, origin));
  for (const url of ['https://chat.example.com.evil.test', 'https://other.test',
    'http://chat.example.com', 'https://chat.example.com:444', 'file:///tmp/test', 'invalid']) {
    assert.equal(isServerNavigation(url, origin), false, url);
  }
});

test('external links allow browser and mail handlers without arbitrary local protocols', () => {
  for (const url of ['https://example.com/path', 'http://localhost:3000', 'mailto:test@example.com']) {
    assert.ok(isExternalLink(url), url);
  }
  for (const url of ['file:///C:/Windows', 'javascript:alert(1)', 'ms-settings:privacy',
    'discord://join/test', 'https://name:secret@example.com', 'invalid']) {
    assert.equal(isExternalLink(url), false, url);
  }
});

test('preferences survive restart and corrupt/unsafe configuration falls back safely', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omexi-config-'));
  try {
    assert.deepEqual(readConfig(dir), { url: DEFAULT_URL });
    const saved = { url: 'https://chat.example.com', bounds: { width: 1280, height: 800, x: 30, y: 60 }, maximized: true };
    writeConfig(dir, saved);
    assert.deepEqual(readConfig(dir), saved);
    assert.equal(fs.existsSync(path.join(dir, 'desktop.json.tmp')), false);
    fs.writeFileSync(path.join(dir, 'desktop.json'), '{broken');
    assert.deepEqual(readConfig(dir), { url: DEFAULT_URL });
    writeConfig(dir, { url: 'file:///tmp', bounds: saved.bounds });
    assert.deepEqual(readConfig(dir), { url: DEFAULT_URL });
    writeConfig(dir, { url: DEFAULT_URL, bounds: { width: -2, height: 999999, x: 'bad', y: null } });
    assert.deepEqual(readConfig(dir).bounds, { width: 960, height: 4320 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

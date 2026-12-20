// Real Electron integration test: run with npm run test:desktop.
const { app, BrowserWindow, webContents } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omexi-desktop-smoke-'));
app.setPath('userData', profile);
let appAvailable = true;
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(appAvailable
    ? '<!doctype html><title>Omexi smoke</title><h1 id="loaded">Omexi test server</h1><script>window.omexiApi = { me() {} };</script>'
    : '<!doctype html><title>Hosting placeholder</title><h1>Welcome to your Railway VM</h1>');
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label) {
  for (let i = 0; i < 200; i++) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

server.listen(0, '127.0.0.1', async () => {
  const url = `http://127.0.0.1:${server.address().port}`;
  process.env.OMEXI_SERVER_URL = url;
  require('../main.cjs');
  try {
    await app.whenReady();
    const window = await until(() => BrowserWindow.getAllWindows()[0], 'desktop window');
    assert.equal(window.isVisible(), true, 'desktop window opens before waiting for the server');
    const shell = window.webContents;
    const getState = () => shell.executeJavaScript('window.omexiDesktop?.getState()');
    await until(async () => (await getState())?.status === 'connected', 'server connection');
    const chat = webContents.getAllWebContents().find((contents) => contents.getURL().startsWith(url));
    assert.ok(chat, 'chat view exists');
    const isolation = await chat.executeJavaScript('({node:typeof require,bridge:typeof window.omexiDesktop})');
    assert.deepEqual(isolation, { node: 'undefined', bridge: 'undefined' });
    assert.equal(chat.getLastWebPreferences().sandbox, true);
    assert.equal(chat.getLastWebPreferences().contextIsolation, true);
    assert.deepEqual(await chat.executeJavaScript(`Promise.all(['clipboard-write', 'clipboard-read'].map(async (name) =>
      (await navigator.permissions.query({name})).state))`), ['granted', 'denied']);
    assert.equal(await chat.executeJavaScript('document.getElementById("loaded").textContent'), 'Omexi test server');
    assert.equal(await shell.executeJavaScript('document.getElementById("connection-screen").hidden'), true);
    await shell.executeJavaScript('window.omexiDesktop.openConnection()');
    assert.equal((await getState()).status, 'settings');
    await shell.executeJavaScript('window.omexiDesktop.openConnection()');
    assert.equal((await getState()).status, 'connected');
    const invalid = await shell.executeJavaScript('window.omexiDesktop.connect("file:///C:/Windows")');
    assert.equal(invalid.ok, false);
    assert.equal((await getState()).status, 'connected');
    appAvailable = false;
    chat.reload();
    const wrongPage = await until(async () => {
      const state = await getState();
      return state.status === 'disconnected' && state;
    }, 'placeholder fallback');
    assert.match(wrongPage.error, /did not load Omexi/);
    assert.equal(await shell.executeJavaScript('document.getElementById("connection-screen").hidden'), false);
    appAvailable = true;
    await shell.executeJavaScript(`window.omexiDesktop.connect(${JSON.stringify(url)})`);
    await until(async () => (await getState()).status === 'connected', 'reconnect after placeholder');
    window.close();
    assert.equal(window.isDestroyed(), false, 'closing keeps the client in the tray');
    assert.equal(window.isVisible(), false);
    window.show();
    await new Promise((resolve) => server.close(resolve));
    await shell.executeJavaScript(`window.omexiDesktop.connect(${JSON.stringify(url)})`);
    await until(async () => (await getState()).status === 'disconnected', 'offline fallback');
    assert.equal(await shell.executeJavaScript('document.getElementById("connection-screen").hidden'), false);
    await shell.executeJavaScript('window.omexiDesktop.openConnection()');
    await shell.executeJavaScript('window.omexiDesktop.openConnection()');
    assert.equal((await getState()).status, 'settings', 'failed chat cannot be promoted to connected');
    const screenshotDir = path.resolve(__dirname, '../../.desktop-test');
    fs.mkdirSync(screenshotDir, { recursive: true });
    await delay(300);
    try {
      fs.writeFileSync(path.join(screenshotDir, 'connection.png'), (await window.capturePage()).toPNG());
    } catch (error) { console.log(`Screenshot unavailable: ${error.message}`); }
    await new Promise((resolve) => server.listen(Number(new URL(url).port), '127.0.0.1', resolve));
    await shell.executeJavaScript(`window.omexiDesktop.connect(${JSON.stringify(url)})`);
    await until(async () => (await getState()).status === 'connected', 'retry recovery');
    assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'desktop.json'), 'utf8')).url, url);
    console.log('PASS: real Electron connection, isolation, settings, URL validation, tray, placeholder and offline fallback, retry and persistence');
    server.close();
    app.exit(0);
  } catch (error) {
    console.error(error);
    server.close();
    app.exit(1);
  }
});

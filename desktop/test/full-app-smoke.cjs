// Run: node desktop/run.cjs desktop/test/full-app-smoke.cjs
// Uses copied sources, temporary SQLite databases, and a temporary Electron profile.
const { app, BrowserWindow, desktopCapturer, webContents } = require('electron');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'omexi-full-app-smoke-'));
const profile = path.join(temporary, 'profile');
const sessionData = path.join(profile, 'sessions');
const serverDirectory = path.join(temporary, 'server');
const sourceDirectory = path.join(serverDirectory, 'src');
fs.mkdirSync(sessionData, { recursive: true });
fs.mkdirSync(sourceDirectory, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', sessionData);

let backend;
let backendOutput = '';
let finishing = false;
let signedIn = false;
const rendererErrors = [];
const expectedNetworkErrors = [];
const signedOutNavigations = [];
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function until(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) { lastError = error; }
    await delay(75);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function request(url, method = 'GET', payload) {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? null : JSON.stringify(payload);
    const req = http.request(url, {
      method, headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        resolve({ status: res.statusCode, data });
      });
    });
    req.setTimeout(4000, () => req.destroy(new Error('HTTP request timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

async function unusedPort() {
  const reservation = net.createServer();
  await new Promise((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  return port;
}

async function finish(code, error) {
  if (finishing) return;
  finishing = true;
  clearTimeout(watchdog);
  if (error) {
    console.error(error.stack || error);
    if (backendOutput) console.error(`Backend output:\n${backendOutput}`);
    if (rendererErrors.length) console.error('Renderer errors:', JSON.stringify(rendererErrors, null, 2));
  }
  if (backend && backend.exitCode === null && backend.signalCode === null) {
    const stopped = new Promise((resolve) => backend.once('exit', resolve));
    backend.kill();
    await Promise.race([stopped, delay(2500)]);
    if (backend.exitCode === null && backend.signalCode === null) {
      backend.kill('SIGKILL');
      await Promise.race([stopped, delay(2500)]);
    }
  }
  // Chromium can still hold profile files until app.exit; remove everything unlocked.
  try { fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 1, retryDelay: 100 }); }
  catch { console.log(`Temporary profile retained until Chromium exits: ${temporary}`); }
  app.exit(code);
}

const watchdog = setTimeout(() => void finish(1, new Error('Full app smoke exceeded 60 seconds')), 60000);
process.once('uncaughtException', (error) => void finish(1, error));
process.once('unhandledRejection', (error) => void finish(1, error instanceof Error ? error : new Error(String(error))));
app.on('will-quit', () => { if (backend && backend.exitCode === null) backend.kill(); });

// Attach before loading the real main process so initial renderer errors are visible.
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-navigate', (_navigation, url) => {
    if (!signedIn) signedOutNavigations.push(url);
  });
  contents.on('console-message', (details) => {
    if (details.level !== 'error') return;
    const entry = { message: details.message, source: details.sourceId, line: details.lineNumber };
    const expected401 = /Failed to load resource:.*401/.test(entry.message) && /\/api\//.test(entry.source || '');
    const expectedSignedOutSocket = !signedIn && /WebSocket connection .*\/ws.*failed/.test(entry.message);
    if (expected401 || expectedSignedOutSocket) expectedNetworkErrors.push(entry);
    else rendererErrors.push(entry);
  });
});

async function run() {
  const node = process.env.OMEXI_TEST_NODE || path.join(root, '.tools', 'node-v26.13.1-win-x64', 'node.exe');
  assert.ok(fs.existsSync(node), 'Set OMEXI_TEST_NODE to a Node executable if the local portable Node is unavailable');
  for (const name of fs.readdirSync(path.join(root, 'server', 'src'))) {
    if (name.endsWith('.js') && !name.includes('.bak.')) {
      fs.copyFileSync(path.join(root, 'server', 'src', name), path.join(sourceDirectory, name));
    }
  }
  fs.cpSync(path.join(root, 'frontend'), path.join(temporary, 'frontend'), {
    recursive: true,
    filter: (source) => {
      const name = path.basename(source);
      return !name.includes('.bak.') && !name.startsWith('__') && !name.endsWith('.ps1');
    }
  });
  const port = await unusedPort();
  const url = `http://127.0.0.1:${port}`;
  const environment = {
    ...process.env, PORT: String(port), NODE_ENV: 'development',
    NODE_PATH: path.join(root, 'server', 'node_modules'),
    SESSION_SECRET: randomBytes(32).toString('hex'), SESSION_NAME: 'omexi.smoke.sid'
  };
  for (const name of Object.keys(environment)) if (name.startsWith('SMTP_')) delete environment[name];
  delete environment.ELECTRON_RUN_AS_NODE;
  backend = spawn(node, [path.join(sourceDirectory, 'index.js')], {
    cwd: serverDirectory, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  backend.on('error', (error) => void finish(1, error));
  const collect = (chunk) => { backendOutput = (backendOutput + chunk).slice(-12000); };
  backend.stdout.on('data', collect);
  backend.stderr.on('data', collect);
  await until(async () => {
    if (backend.exitCode !== null) throw new Error(`Backend exited with ${backend.exitCode}`);
    return (await request(`${url}/api/me`)).status === 401;
  }, 'isolated backend startup', 12000);
  assert.ok(fs.existsSync(path.join(serverDirectory, 'omexi.db')), 'SQLite database must be created in the temporary server');

  process.env.OMEXI_SERVER_URL = url;
  require('../main.cjs');
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], 'desktop window');
  const chat = await until(() => webContents.getAllWebContents().find((contents) => contents.getURL().startsWith(url)), 'real chat view');
  await until(async () => chat.getURL() === `${url}/login.html` && await chat.executeJavaScript('Boolean(document.getElementById("signin") && window.omexiApi)'), 'signed-out authentication redirect');
  assert.ok(signedOutNavigations.includes(`${url}/login.html`), 'the signed-out launch commits the sign-in page');
  assert.ok(signedOutNavigations.every((navigation) => !navigation.startsWith(`${url}/home.html`)),
    'the signed-out launch never commits the chat page');
  assert.equal((await request(`${url}/home.html?view=dm`)).status, 302, 'guest DM deep links redirect before serving chat');
  const shellState = () => window.webContents.executeJavaScript('window.omexiDesktop.getState()');
  await until(async () => (await shellState()).status === 'connected', 'native shell connection');
  assert.equal(await chat.executeJavaScript('typeof require'), 'undefined');
  assert.equal(await chat.executeJavaScript('typeof window.omexiDesktop'), 'undefined');
  await chat.executeJavaScript('console.error("OMEXI_SMOKE_CONSOLE_PROBE")');
  await until(() => rendererErrors.some((entry) => entry.message === 'OMEXI_SMOKE_CONSOLE_PROBE'), 'renderer console error recorder', 3000);
  rendererErrors.splice(rendererErrors.findIndex((entry) => entry.message === 'OMEXI_SMOKE_CONSOLE_PROBE'), 1);
  console.log('PASS: signed-out launch reached the real login page in the isolated desktop view');

  const account = {
    username: 'zimble', discriminator: '0000',
    email: `smoke-${randomBytes(4).toString('hex')}@example.test`, password: randomBytes(20).toString('hex')
  };
  const registration = await request(`${url}/api/register`, 'POST', account);
  assert.equal(registration.status, 200, `Temporary account registration: ${JSON.stringify(registration.data)}`);
  assert.equal(registration.data.user.username, account.username);
  await chat.executeJavaScript(`(() => {
    const form = document.getElementById('signin');
    form.querySelector('[name="handle"]').value = ${JSON.stringify(account.username)};
    form.querySelector('[name="discriminator"]').value = ${JSON.stringify(account.discriminator)};
    form.querySelector('[name="password"]').value = ${JSON.stringify(account.password)};
    form.querySelector('[name="remember"]').checked = true;
    form.requestSubmit();
  })()`);
  await until(async () => chat.getURL() === `${url}/home.html` && await chat.executeJavaScript(`Boolean(document.querySelector('.page.home') && [...document.querySelectorAll('[data-user-name]')].some((label) => label.textContent === ${JSON.stringify(account.username)}))`), 'authenticated home after UI sign-in');
  signedIn = true;
  const identity = await chat.executeJavaScript('window.omexiApi.me().then((result) => result.user)');
  assert.equal(identity.username, account.username);
  assert.equal(identity.discriminator, account.discriminator);
  assert.equal((await shellState()).status, 'connected');
  console.log('PASS: real UI sign-in, HTTP-only session authentication, and authenticated home');

  const evaluate = (script) => chat.executeJavaScript(script);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const checkComposer = async (label) => {
    const view = window.contentView.children.find(item => item.webContents === chat);
    const original = view.getBounds();
    const fits = () => evaluate(`(() => {
      const input = document.querySelector('.dm-input');
      const bar = input.getBoundingClientRect();
      const send = input.querySelector('[data-dm-send]').getBoundingClientRect();
      return bar.height === 44 && bar.bottom <= innerHeight && bar.top > 0 &&
        bar.right <= innerWidth && input.scrollWidth <= input.clientWidth + 1 &&
        Math.abs(send.y - bar.y) < 1 && Math.abs(send.bottom - bar.bottom) < 1;
    })()`);
    try {
      for (const width of [760, 420]) {
        view.setBounds({ ...original, width });
        await until(() => evaluate('innerWidth === ' + width), 'resizing ' + label);
        await evaluate(`Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition)
          .map(a => a.finished.catch(() => {}))).then(() => true)`);
        await until(fits, label + ' single-line composer fits at ' + width);
      }
    } finally {
      view.setBounds(original);
    }
    await until(() => evaluate('innerWidth === ' + original.width), 'restoring ' + label);
    await until(fits, label + ' composer after resize');
  };
  const verifyChatPanes = async (detailsName) => {
    const navigationToggle = '.dm-chat > .dm-header [data-dm-pane-toggle="navigation"]';
    const detailToggle = '[data-dm-pane-toggle="details"]';
    const railState = () => evaluate(`(() => {
      const rail = document.querySelector('.view[data-view="dm"] .server-rail');
      const { x, width, height } = rail.getBoundingClientRect();
      return [x, width, height, getComputedStyle(rail).opacity, rail.inert];
    })()`);
    const visibleRail = await railState();
    assert.equal(await evaluate(`(() => {
      const title = document.querySelector('.dm-chat [data-dm-title]').getBoundingClientRect();
      const toggle = document.querySelector(${JSON.stringify(navigationToggle)}).getBoundingClientRect();
      return Math.abs(title.y + title.height / 2 - toggle.y - toggle.height / 2) < 1;
    })()`), true, 'the title and sidebar toggle have the same vertical centre');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(detailToggle)}).getAttribute('aria-label')`), `Hide ${detailsName}`);
    await click(navigationToggle);
    await click(detailToggle);
    await until(() => evaluate(`(() => {
      const panel = document.querySelector('.dm-panel').getBoundingClientRect();
      const chat = document.querySelector('.dm-chat').getBoundingClientRect();
      return document.querySelector('#dm-navigation').inert && document.querySelector('#dm-details').inert &&
        chat.width >= panel.width - 1;
    })()`), `${detailsName} and DM list slide away`);
    assert.deepEqual(await railState(), visibleRail, 'the server rail stays visible and usable');
    await click(detailToggle);
    await click(navigationToggle);
    await until(() => evaluate(`(() => {
      const panel = document.querySelector('.dm-panel').getBoundingClientRect();
      const navigation = document.querySelector('#dm-navigation');
      const details = document.querySelector('#dm-details');
      return !navigation.inert && !details.inert && navigation.getBoundingClientRect().left >= panel.left - 1 &&
        details.getBoundingClientRect().right <= panel.right + 1;
    })()`), `${detailsName} and DM list slide back in`);
  };
  await until(() => evaluate(`[...document.querySelectorAll('.server-orb--dm img')].filter(
    (icon) => icon.getAttribute('src') === '/images/direct-messages.svg' && icon.naturalWidth > 0
  ).length === 3`), 'custom DMs SVG loads in the welcome, chat, and server rails');
  await evaluate(`window.omexiApi.createServer({ name: 'Menu test' }).then(() => {
    window.dispatchEvent(new CustomEvent('omexi:server-membership-changed'));
  })`);
  const openAnchoredMenu = (selector, overlay = false) => evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    const anchor = (target.closest('.server-channel-row') || target).getBoundingClientRect();
    return [1, innerWidth - 1].every((clientX) => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY: 1 });
      target.dispatchEvent(event);
      const [menu, extra] = document.querySelectorAll('.dm-message-action-panel.is-open');
      if (!menu || extra || !event.defaultPrevented) return false;
      const box = menu.getBoundingClientRect();
      const centre = anchor.top + (anchor.height - box.height) / 2;
      const top = Math.max(8, Math.min(centre, innerHeight - 8 - box.height));
      const aligned = ${overlay}
        ? Math.abs(box.left + box.right - anchor.left - anchor.right) <= 2
        : box.left >= anchor.right && box.left - anchor.right <= 12;
      return aligned && Math.abs(box.top - top) <= 1 && box.right <= innerWidth && box.bottom <= innerHeight;
    });
  })()`);
  await until(() => evaluate(`Boolean(document.querySelector('.view.is-active [data-server-id]'))`), 'menu test server');
  assert.ok(await openAnchoredMenu('.view.is-active [data-server-id]'), 'server actions follow the icon');
  await click('#server-actions [data-action="open-server"]');
  await until(() => evaluate(`Boolean(document.querySelector('.server-chat .dm-thread .server-channel-welcome'))`), 'menu test channel');
  assert.ok(await openAnchoredMenu('[data-server-channel]'), 'channel actions sit beside the entire row');
  assert.ok(await evaluate(`(() => {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return !document.querySelector('.dm-message-action-panel.is-open') && document.activeElement.matches('[data-server-channel]');
  })()`), 'Escape returns focus to the channel');
  assert.ok(await openAnchoredMenu('.server-chat .dm-thread', true), 'history actions centre on the visible conversation');
  await click('#message-actions [data-action="write-message"]');
  assert.ok(await evaluate(`document.activeElement.matches('.server-chat .dm-input textarea')`), 'history action focuses the channel composer');
  console.log('PASS: server, channel and history menus follow their targets independently of pointer coordinates');
  await checkComposer('server');
  await click('[data-server-rules-open]');
  const readingRules = () => evaluate(`!document.getElementById("server-rules").hidden &&
    document.querySelector("[data-server-rules-open]").getAttribute("aria-current") === "page" &&
    document.querySelector(".server-chat").hidden && document.getElementById("server-overview").hidden &&
    !document.getElementById("server-settings-dialog").open`);
  await until(readingRules, 'owner sees the same rules page as a member');
  await until(() => evaluate("document.querySelector('[data-server-rules-copy]').classList.contains('is-empty')"), 'empty rules');
  await click('[data-server-settings]');
  await click('[data-server-settings-tab="rules"]');
  await until(() => evaluate("!!document.querySelector('[data-mod-rules]')?.getClientRects().length"), 'server rule editor');
  const serverRules = '1. Ask before sharing spoilers.\n2. Credit artists.';
  await evaluate(`(() => {
    const field = document.querySelector('[data-mod-rules]');
    field.value = ${JSON.stringify(serverRules)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  // A solitary box can occupy empty canvas space with no drop target.
  for (let i = 0; i < 24; i++) await click('[data-rule-right]');
  await click('[data-rule-down]');
  await click('[data-rule-down]');
  const onRight = selector => evaluate(`(() => {
    const grid = document.querySelector(${JSON.stringify(selector)});
    if (!grid?.firstElementChild) return false;
    const outer = grid.getBoundingClientRect();
    const box = grid.firstElementChild.getBoundingClientRect();
    return outer.width && Math.abs(box.right - outer.right) < 1 &&
      Math.abs(box.left - outer.left - outer.width / 2) < 1 &&
      Math.abs(box.top - outer.top - outer.width * 2 / 48) < 1 &&
      Math.abs(box.height - outer.width * 7 / 48) < 1;
  })()`);
  assert.ok(await onRight('.rule-grid'), 'move a single box to the right with space above');
  await click('[data-rule-preview]');
  assert.ok(await onRight('.rule-preview .rule-layout'), 'manual placement in preview');
  await click('[data-rule-left]');
  assert.equal(await onRight('.rule-preview .rule-layout'), false, 'live preview moves immediately');
  await click('[data-rule-undo]');
  assert.ok(await onRight('.rule-preview .rule-layout'), 'undo moves the visible preview back');
  await evaluate(`document.querySelector('[data-rule-resize="height"]').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
  assert.ok(await evaluate("!document.querySelector('[data-rule-fit]').disabled"), 'manual row resizing enables Auto height');
  await click('[data-rule-fit]');
  await click('[data-rule-preview]');
  const settingsTab = name => click('[data-server-settings-tab="' + name + '"]');
  const closeSettings = async () => {
    assert.ok(await evaluate(`(() => {
      const button = document.querySelector('[data-server-settings-close]');
      const r = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })()`), 'settings close button receives pointer input');
    await click('[data-server-settings-close]');
    await until(() => evaluate("!document.querySelector('#server-settings-dialog').open"), 'closing server settings');
  };
  await settingsTab('overview');
  await settingsTab('rules');
  assert.equal(await evaluate("document.querySelector('[data-mod-rules]').value"), serverRules);
  await click('[data-mod-save]');
  await until(() => evaluate("!document.querySelector('[data-mod-save]').getClientRects().length && !document.querySelector('.mod-panel').inert"), 'publishing server rules');
  await settingsTab('members');
  await until(() => evaluate("!!document.querySelector('[data-mod-member]')?.disabled"), 'owner protected from moderation');
  await click('[data-mod-filters-toggle]');
  const filterMessages = (minimum) => evaluate(`(() => {
    const min = document.querySelector('[data-mod-filter="min_messages"]');
    min.value = ${JSON.stringify(minimum)};
    min.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await filterMessages('1');
  await until(() => evaluate("!document.querySelector('[data-mod-member]') && document.querySelector('[data-mod-total]').textContent.includes('0')"), 'members with no posts excluded');
  await click('[data-mod-reset]');
  await until(() => evaluate("!!document.querySelector('.mod-member-stats')?.textContent.includes('0 messages')"), 'reset restores zero-message members');
  await closeSettings();
  const published = () => evaluate(`document.querySelector('[data-server-rules-copy]').textContent === ${JSON.stringify(serverRules)}`);
  await until(published, 'updated rules reach open reader');
  assert.ok(await onRight('[data-server-rules-copy] .rule-layout'), 'member-facing position and auto height use the same cells as preview');
  await click('[data-server-channel]');
  await until(() => evaluate("!!document.querySelector('[data-server-channel-action=rules]')?.getClientRects().length"), 'channel welcome');
  await click('[data-server-channel-action="rules"]');
  await until(readingRules, 'channel link opens the read-only page');
  await until(published, 'channel link shows persisted rules');
  console.log('PASS: shared Rules page, separate editing in settings, member filters and protected owner');
  await click('[data-server-channel]');
  await until(() => evaluate("!!document.querySelector('.server-chat .dm-input textarea')?.getClientRects().length"), 'channel for importing a draft');
  await click('[data-chat-attachment-toggle]');
  await click('[data-chat-attachment-add-code]');
  const draftSample = 'const snippet = "<img> **sample**";';
  await evaluate(`(() => {
    const field = document.querySelector('[data-chat-code-input]');
    field.value = ${JSON.stringify(draftSample)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('[data-chat-code-use]');
  await click('[data-server-settings]');
  await settingsTab('rules');
  await until(() => evaluate("!!document.querySelector('[data-mod-rules]')?.getClientRects().length"), 'editable rules');
  assert.ok(await onRight('.rule-grid'), 'manual coordinates survive reopening');
  await evaluate("document.querySelector('[data-mod-rules]').setSelectionRange(3, 6)");
  await click('[data-rule-format="bold"]');
  await evaluate("document.querySelector('[data-mod-rules]').setSelectionRange(9999, 9999)");
  await click('[data-rule-import]');
  await click('[data-rule-source="draft"]');
  await click('[data-rule-add-text]');
  await evaluate(`(() => {
    const field = document.querySelector('[data-rule-box][data-selected] textarea');
    field.value = 'Community guidelines';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('[data-rule-align="center"]');
  await click('[data-rule-left]');
  await click('[data-rule-up]');
  await click('[data-rule-columns="2"]');
  const boxSpans = () => evaluate(`Array.from(document.querySelectorAll('[data-rule-box]'),
    box => Number(box.style.getPropertyValue('--rule-span')))`);
  assert.deepEqual(await boxSpans(), [24, 24, 48], 'last row fills the remaining width');
  await evaluate(`document.querySelector('[data-rule-resize]').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))`);
  assert.deepEqual(await boxSpans(), [23, 24, 48], 'resize one box independently');
  await click('[data-rule-remove]');
  assert.deepEqual(await boxSpans(), [24, 48]);
  await click('[data-rule-undo]');
  await click('[data-rule-undo]');
  assert.deepEqual(await boxSpans(), [24, 24, 48], 'undo restores the removed box and its width');
  await click('[data-rule-preview]');
  const checkRules = selector => evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(selector)});
    const title = Array.from(root.querySelectorAll('.rule-text')).find(el => el.textContent === 'Community guidelines');
    return title?.style.textAlign === 'center' &&
      root.querySelector('.rule-layout > :first-child')?.style.getPropertyValue('--rule-span') === '24' &&
      root.querySelector('strong')?.textContent === 'Ask' &&
      root.querySelector('pre code')?.textContent === ${JSON.stringify(draftSample)} && !root.querySelector('img');
  })()`);
  assert.ok(await checkRules('[data-rule-preview-body]'), 'preview escapes code and formats the prose');
  await click('[data-mod-save]');
  await until(() => evaluate("document.querySelector('.mod-footer').hidden && !document.querySelector('.mod-panel').inert"), 'saving formatted rules');
  await closeSettings();
  assert.ok(await evaluate("document.querySelector('[data-chat-code-draft]').getClientRects().length > 0"), 'draft remains attached in chat');
  await click('[data-server-rules-open]');
  await until(() => checkRules('[data-server-rules-copy]'), 'published rules match preview');
  await click('[data-server-settings]');
  await settingsTab('rules');
  await until(() => evaluate("!!document.querySelector('[data-rule-code]')?.getClientRects().length"), 'saved code box reopens');
  assert.deepEqual(await boxSpans(), [24, 24, 48], 'layout survives reopening');
  await click('[data-rule-columns="1"]');
  assert.deepEqual(await boxSpans(), [48, 48, 48]);
  await click('[data-mod-discard]');
  assert.deepEqual(await boxSpans(), [24, 24, 48], 'discard restores the published layout');
  await closeSettings();
  console.log('PASS: place, arrange, resize, undo, preview, publish and discard server rule boxes with formatted text and a chat draft');
  const createChannel = async (name, expected, trigger = '[data-server-channel-create]') => {
    await click(trigger);
    await evaluate(`(() => {
      const input = document.querySelector('#server-channel-name');
      input.value = ${JSON.stringify(name)};
      input.form.requestSubmit();
    })()`);
    await until(() => evaluate(`document.querySelector('[data-server-space-channel]').textContent === ${JSON.stringify(expected)} &&
      Boolean(document.querySelector('.server-chat .dm-input'))`), 'opening ' + expected);
  };
  const deleteCurrentChannel = async (remaining) => {
    await click('.server-channel-row:has([aria-current]) [data-server-channel-actions]');
    await click('#server-actions [data-action="delete-channel"]');
    assert.equal(await evaluate("document.querySelector('#server-delete-title').textContent"), 'Delete channel?');
    await click('#server-delete-dialog [type="submit"]');
    await until(() => evaluate(`!document.querySelector('#server-delete-dialog').open &&
      document.querySelectorAll('[data-server-channel]').length === ${remaining}`), 'deleting the selected channel');
  };
  await createChannel('Team News', '#team-news');
  await click('[data-server-overview-open]');
  const channelCount = '#server-overview [data-overview-stat="channels"] dd';
  await until(() => evaluate(`document.querySelector(${JSON.stringify(channelCount)})?.textContent === '2'`), 'server statistics');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#server-overview [data-overview-stat]'), tile => {
    tile.focus();
    return [tile.dataset.overviewStat, document.querySelector('[data-server-stat-bar] .is-current')?.textContent];
  })`), [
    ['created_at', await evaluate(`'You joined on ' + new Date().toLocaleDateString([], {day:'numeric', month:'long', year:'numeric'}) + '.'`)],
    ['members', 'You’re friends with 0 members.'], ['online', '0 of your friends are online.'],
    ['channels', 'You’ve posted in 0 channels.'], ['messages', 'You’ve sent 0 messages.']
  ], 'each statistic reveals a personal detail with keyboard focus');
  await click('[data-server-settings]');
  await until(() => evaluate("!document.querySelector('[data-server-settings-panel]').hidden"), 'loading overview settings');
  const openRoles = async () => {
    await settingsTab('roles');
    await until(() => evaluate("!!document.querySelector('.roles-list [aria-current]')"), 'loading server roles');
  };
  const setRoleField = (field, value) => evaluate(`(() => {
    const input = document.querySelector('[data-role-' + ${JSON.stringify(field)} + ']');
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await openRoles();
  assert.equal(await evaluate("document.querySelector('[data-role-permission]').dataset.rolePermission"), 'delete_channels');
  for (const key of ['warn_members', 'timeout_members', 'kick_members', 'ban_members', 'view_mod_log']) {
    assert.equal(await evaluate(`document.querySelector('[data-role-permission="${key}"] input:checked').value`), '-1');
  }
  assert.equal(await evaluate("document.querySelectorAll('[data-role-icon]').length"), 13);
  await click('[data-role-create]');
  await setRoleField('name', 'Developers');
  await click('[data-role-colour-mode="gradient"]');
  assert.equal(await evaluate("document.querySelector('[data-role-icons]').hidden"), true);
  await click('[data-role-icon-toggle]');
  assert.equal(await evaluate("document.querySelector('[data-role-icons]').hidden"), false);
  await click('[data-role-icon="code"]');
  assert.ok(await evaluate(`document.querySelector('[data-role-icons]').hidden &&
    document.querySelector('[data-role-icon-current]').dataset.roleIconCurrent === 'code'`), 'closed picker shows selected icon');
  await setRoleField('color', '#6A39AE');
  await setRoleField('end-color', '#316EA2');
  await setRoleField('angle', '135');
  await setRoleField('priority', 12);
  await click('[data-role-create]');
  assert.equal(await evaluate("document.querySelector('[data-role-priority]').value"), '1', 'new role fills the lowest unsaved gap');
  await setRoleField('name', 'Helpers');
  const roleRows = () => evaluate("Array.from(document.querySelectorAll('.roles-list strong bdi'), n => n.textContent)");
  assert.deepEqual(await roleRows(), ['Developers', 'Helpers', 'Everyone']);
  await setRoleField('priority', 13);
  assert.deepEqual(await roleRows(), ['Helpers', 'Developers', 'Everyone'], 'priority edits reorder drafts immediately');
  await settingsTab('overview');
  await openRoles();
  assert.ok(await evaluate(`document.querySelectorAll("dialog[open]").length === 1 &&
    document.querySelector('#server-settings-dialog [data-role-name]').value === 'Helpers'`), 'one settings panel retains role drafts');
  await click('[data-role-icon-toggle]');
  await click('[data-role-icon="heart"]');
  await click('.roles-list button:last-child');
  assert.equal(await evaluate("document.querySelectorAll('.roles-list [data-modified]').length"), 2);
  await click('[data-role-save]');
  await until(() => evaluate("document.querySelector('.roles-apply').hidden && !document.querySelector('.roles-body').inert"), 'saving all role drafts');
  await closeSettings();
  await click('[data-server-settings]');
  await openRoles();
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.roles-list strong bdi'), n => n.textContent)`),
    ['Helpers', 'Developers', 'Everyone']);
  await click('.roles-list button:nth-child(2)');
  assert.deepEqual(await evaluate(`['color', 'end-color', 'angle'].map(key => document.querySelector('[data-role-' + key + ']').value)`),
    ['#6A39AE', '#316EA2', '135']);
  assert.ok(await evaluate("document.querySelector('[data-role-icon=code]').matches('[aria-pressed=true]')"));
  await setRoleField('color', '#12345688');
  assert.ok(await evaluate("document.querySelector('[data-role-save]').disabled"), 'role colours reject alpha channels');
  await click('[data-role-discard]');
  await settingsTab('overview');
  await until(() => evaluate("!document.querySelector('[data-server-settings-panel]').hidden"), 'overview after roles');
  console.log('PASS: multiple role drafts, gradient, icon, validation and persistence');
  await click('[data-server-overview-form] input[value="messages"]');
  await evaluate(`(() => {
    const field = document.querySelector('#server-overview-pattern');
    field.value = 'gradient';
    field.dispatchEvent(new Event('change'));
  })()`);
  await settingsTab('rules');
  await until(() => evaluate("!!document.querySelector('[data-rule-preview]')?.getClientRects().length"), 'rules editor shows preview');
  await click('[data-rule-preview]');
  assert.ok(await evaluate(`document.querySelector('.rule-preview').style.backgroundImage.startsWith('linear-gradient')
    && !document.getElementById('server-overview').hasAttribute('data-custom-background')
    && !document.getElementById('server-rules').hasAttribute('data-custom-background')`),
    'Rules Preview uses the unsaved pattern while both member pages use the saved appearance');
  await click('[data-rule-background]');
  assert.ok(await evaluate("document.activeElement.id === 'server-overview-pattern'"),
    'Rules Background opens the shared controls');
  await click('[data-server-overview-form] [type="submit"]');
  await until(() => evaluate(`(() => {
    const page = document.getElementById('server-overview');
    return document.querySelector('#server-settings-dialog').open &&
      !document.querySelector('[data-server-settings-tab][data-unsaved]') &&
      !page.querySelector('[data-overview-stat="messages"]') &&
      page.style.backgroundImage.startsWith('linear-gradient') && getComputedStyle(page).backgroundSize === 'auto' &&
      page.style.backgroundImage === document.getElementById('server-rules').style.backgroundImage;
  })()`), 'custom overview statistics and shared background applied to both pages');
  await closeSettings();
  await click('[data-server-channel]');
  await deleteCurrentChannel(1);
  await deleteCurrentChannel(0);
  await until(() => evaluate(`!document.getElementById('server-overview').hidden &&
    !document.querySelector('[data-server-overview-empty]').hidden &&
    !document.querySelector('.server-chat .dm-input') &&
    document.querySelector(${JSON.stringify(channelCount)})?.textContent === '0'`), 'the overview replaces the last channel');
  await createChannel('Welcome', '#welcome', '[data-server-overview-empty] [data-server-channel-create]');
  console.log('PASS: owner channel management, permanent server overview, custom settings and empty server recovery');
  const waitForProfileImages = () => until(() => evaluate(`Boolean(
    document.querySelector('[data-user-media-upload="avatar"]:enabled')
  )`), 'profile image controls');
  const gifBytes = Buffer.from([
    '47494638396101000100800000eac1a5edceb5',
    '21ff0b4e45545343415045322e300301000000',
    '21f90400140000002c0000000001000100000202440100',
    '21f90400140000002c00000000010001000002024c0100',
    '3b'
  ].join(''), 'hex').toString('base64');
  const chooseImage = (kind, gif = false) => evaluate(`(async () => {
    let file;
    if (${gif}) {
      const bytes = Uint8Array.from(atob(${JSON.stringify(gifBytes)}), (character) => character.charCodeAt(0));
      file = new File([bytes], 'avatar.gif', { type: 'image/gif' });
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = 40;
      canvas.height = 32;
      const context = canvas.getContext('2d');
      context.fillStyle = '${kind === 'avatar' ? '#b66347' : '#e9b38f'}';
      context.fillRect(0, 0, 40, 32);
      const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      file = new File([png], '${kind}.png', { type: png.type });
    }
    const transfer = new DataTransfer();
    transfer.items.add(file);
    document.querySelector('[data-user-media-upload="${kind}"]').click();
    const input = document.querySelector('[data-profile-crop-dialog][open] input[type=file]');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const paint = (selector) => evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundImage`);
  const visibleSettings = () => evaluate(`document.querySelector('[data-user-settings-modal]').classList.contains('is-open')`);
  const footerAvatar = '.dm-user-meta [data-account-avatar]';
  const messageAvatar = '.dm-thread .dm-message-group.is-self .dm-message-avatar .dm-user-avatar-mini';
  const avatarPreview = '.user-settings-media-avatar';
  const bannerPreview = '.user-settings-media-banner';
  const settingsAvatar = '[data-user-settings-avatar-image]';
  const shownAvatar = (selector) => evaluate(`(() => {
    const image = document.querySelector(${JSON.stringify(selector)});
    return image && !image.hidden && image.naturalWidth > 0 ? image.getAttribute('src') : '';
  })()`);
  const profileImages = () => evaluate('window.omexiApi.getProfileImages().then(({ images }) => images)');
  const openExampleContact = async () => {
    const selector = '[data-dm-user-button][data-dm-focus="user-avery"]';
    await until(() => evaluate(`Boolean(document.querySelector('${selector}'))`), 'example contacts are ready');
    await click(selector);
  };
  await click('.view.is-active .server-orb--dm');
  await openExampleContact();
  await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(messageAvatar)}))`), 'outgoing example avatar');
  await verifyChatPanes('profile');
  assert.equal(await evaluate(`(() => {
    document.activeElement.blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    return document.activeElement === document.querySelector('.dm-input textarea');
  })()`), true, 'Enter focuses the composer when nothing else is focused');
  const oldMessageAvatar = await paint(messageAvatar);
  const oldFooterAvatar = await paint(footerAvatar);
  await click('[data-user-settings-open]');
  await waitForProfileImages();
  const chooseDraftImage = async (kind, selector, gif = false, cornerRadius = 50) => {
    await chooseImage(kind, gif);
    await until(() => evaluate(`Boolean(document.querySelector('[data-profile-crop-dialog][open] [data-profile-crop-use]:enabled'))`), `crop editor for ${kind}`);
    const aspect = await evaluate(`(() => {
      const box = document.querySelector('.profile-crop-box').getBoundingClientRect();
      return box.width / box.height;
    })()`);
    assert.ok(Math.abs(aspect - (kind === 'avatar' ? 1 : 4)) < 0.08, `the ${kind} crop has a fixed aspect ratio`);
    assert.deepEqual(await evaluate(`(() => {
      const input = document.querySelector('[data-profile-crop-size]');
      const style = getComputedStyle(input);
      const max = [input.value, input.style.getPropertyValue('--profile-crop-progress')];
      input.value = input.min;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const min = [input.value, input.style.getPropertyValue('--profile-crop-progress')];
      input.value = input.max;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return [style.paddingLeft, style.paddingRight, max, min];
    })()`), ['0px', '0px', ['100', '100%'], ['2', '0%']], 'the crop range track reaches both ends');
    if (kind === 'avatar') {
      assert.equal(await evaluate(`(() => {
        const radius = document.querySelector('[data-profile-crop-radius]');
        radius.value = ${JSON.stringify(String(cornerRadius))};
        radius.dispatchEvent(new Event('input', { bubbles: true }));
        return document.querySelector('.profile-crop-box').style.borderRadius;
      })()`), `${cornerRadius}%`, 'the crop preview reflects its corner radius');
    } else {
      assert.equal(await evaluate(`document.querySelector('[data-profile-crop-radius-control]').hidden`), true);
    }
    if (!gif) {
      assert.equal(await evaluate(`(() => {
        const size = document.querySelector('[data-profile-crop-size]');
        const box = document.querySelector('.profile-crop-box');
        size.value = '70';
        size.dispatchEvent(new Event('input', { bubbles: true }));
        const x = parseFloat(box.style.left);
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
        return parseFloat(box.style.left) > x;
      })()`), true, 'the crop can be resized and repositioned');
    }
    await click('[data-profile-crop-use]');
    await until(() => evaluate(`(() => {
      const status = document.querySelector('[data-user-media-status][data-error]');
      if (status) throw new Error(status.textContent);
      const target = document.querySelector(${JSON.stringify(selector)});
      const avatar = target.querySelector('img');
      const source = avatar ? (!avatar.hidden && avatar.naturalWidth ? avatar.src : '') : getComputedStyle(target).backgroundImage;
      return source.includes('blob:') &&
        Boolean(document.querySelector('[data-user-media-remove="${kind}"]:enabled:not([hidden])'));
    })()`), `staged profile ${kind}`);
  };
  await chooseDraftImage('avatar', avatarPreview);
  assert.equal(await paint(messageAvatar), oldMessageAvatar, 'the message avatar stays saved while previewing');
  assert.equal(await paint(footerAvatar), oldFooterAvatar, 'the footer avatar stays saved while previewing');
  assert.deepEqual(await profileImages(), { avatar: '', banner: '' }, 'selecting an image does not upload it');
  await click('.user-settings-dialog-close');
  await click('[data-user-settings-open]');
  assert.equal(await shownAvatar('[data-user-settings-avatar-preview]'), '', 'closing settings discards the image preview');
  await chooseDraftImage('avatar', avatarPreview);
  await chooseDraftImage('banner', bannerPreview);
  await click('[data-user-settings-save]');
  await until(async () => !(await visibleSettings()), 'saving profile image drafts');
  assert.ok((await paint(messageAvatar)).includes('/api/me/profile-images/avatar'), 'the message avatar updates after Save');
  assert.match(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(messageAvatar)})).clipPath`), /^circle/);
  assert.match(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(footerAvatar)})).clipPath`), /^circle/);
  assert.equal(await evaluate(`(async () => {
    const { images } = await window.omexiApi.getProfileImages();
    return (await Promise.all(Object.values(images).map(async (url) => {
      const response = await fetch(url);
      return response.ok && response.headers.get('content-type') === 'image/png';
    }))).every(Boolean);
  })()`), true, 'both saved images are served with the correct content type');
  const guestImages = await request(`${url}/api/me/profile-images`);
  assert.equal(guestImages.status, 401, 'saved profile image metadata requires authentication');
  await chat.loadURL(`${url}/home.html`);
  await waitForProfileImages();
  await click('[data-view-target="dm"]');
  await openExampleContact();
  await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(messageAvatar)}))`), 'example messages after reload');
  await click('[data-user-settings-open]');
  assert.ok((await paint(footerAvatar)).includes('/api/me/profile-images/avatar'), 'the saved avatar reappears outside settings');
  await until(async () => (await shownAvatar(settingsAvatar)).includes('/api/me/profile-images/avatar'), 'the saved avatar loads in the Settings header');
  await until(async () => (await shownAvatar('[data-user-settings-avatar-preview]')).includes('/api/me/profile-images/avatar'), 'the saved avatar loads in the Profile preview');
  assert.ok((await paint(bannerPreview)).includes('/api/me/profile-images/banner'), 'the saved banner preview survives reload');
  const stagedCrops = await evaluate(`window.omexiApi.getProfileImages().then(({ crops }) => crops)`);
  assert.ok(stagedCrops.avatar.w < 1 && stagedCrops.banner.h < 1, 'both crop regions persist alongside the original images');
  const pngAvatar = await paint(footerAvatar);
  await chooseDraftImage('avatar', avatarPreview, true, 0);
  assert.equal(await paint(footerAvatar), pngAvatar, 'choosing a GIF leaves the saved avatar intact until Save');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.user-settings-media-avatar')).borderRadius`), '0%');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(footerAvatar)})).borderRadius`), '50%');
  await click('[data-user-settings-save]');
  await until(async () => !(await visibleSettings()), 'saving the cropped GIF avatar');
  await until(() => evaluate(`document.body.dataset.chatAvatar === 'gif' &&
    document.body.style.getPropertyValue('--chat-avatar-frame').includes('blob:')`), 'the GIF still frame is decoded');
  assert.equal(await evaluate(`window.omexiApi.getProfileImages().then(({ crops }) => crops.avatar.radius)`), 0);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(messageAvatar)})).borderRadius`), '0%', 'the square crop is applied in chat after Save');
  chat.debugger.attach();
  try {
    await chat.debugger.sendCommand('DOM.enable');
    await chat.debugger.sendCommand('CSS.enable');
    const { root: node } = await chat.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await chat.debugger.sendCommand('DOM.querySelector', {
      nodeId: node.nodeId, selector: '.dm-thread .dm-message-group.is-self'
    });
    assert.match(await paint(messageAvatar), /blob:/, 'chat initially paints a static frame');
    await chat.debugger.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
    assert.match(await paint(messageAvatar), /\/api\/me\/profile-images\/avatar/, 'the GIF paints while the message group is hovered');
    await chat.debugger.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
    assert.match(await paint(messageAvatar), /blob:/, 'leaving the group restores the static frame');
  } finally {
    chat.debugger.detach();
  }
  await click('[data-user-settings-open]');
  await click('[data-user-media-crop="avatar"]');
  await until(() => evaluate(`Boolean(document.querySelector('[data-profile-crop-dialog][open]'))`), 'existing avatar crop editor');
  assert.equal(await evaluate(`document.querySelector('[data-profile-crop-radius]').value`), '0', 'the saved crop radius is restored');
  await click('.profile-crop-actions [data-profile-crop-cancel]');
  for (const kind of ['avatar', 'banner']) {
    await click(`[data-user-media-remove="${kind}"]`);
    assert.ok(await evaluate(`document.querySelector('[data-user-media-remove="${kind}"]').hidden &&
      document.body.classList.contains('has-account-${kind}')`), `removing ${kind} is a draft until Save`);
  }
  await click('[data-user-settings-save]');
  await until(async () => !(await visibleSettings()), 'saving profile image removal');
  assert.deepEqual(await profileImages(), { avatar: '', banner: '' });
  assert.match(await evaluate(`document.querySelector('[data-user-settings-avatar]').textContent`), /\S/);
  console.log('PASS: profile crop drafts, saved images, and hover-only GIF avatars');

  await click('[data-user-settings-open]');
  assert.equal(await evaluate('document.querySelector("[data-user-settings-actions]").hidden'), true);
  for (const page of ['overview', 'security', 'appearance', 'profile-backgrounds', 'mentions', 'friend-code', 'blocked']) {
    await click(`[data-user-settings-tab="${page}"]`);
    assert.ok(await evaluate(`(() => {
      const current = document.querySelectorAll('[data-user-settings-panel]:not([hidden])');
      const scroller = document.querySelector('.user-settings-content');
      const bounds = scroller.getBoundingClientRect();
      const { top, bottom } = current[0].querySelector('h3').getBoundingClientRect();
      return current.length === 1 && current[0].dataset.userSettingsPanel === ${JSON.stringify(page)} &&
        document.querySelector('[data-user-settings-mobile]').value === ${JSON.stringify(page)} &&
        scroller.scrollTop === 0 && top >= bounds.top && bottom <= bounds.bottom;
    })()`), `only the ${page} settings page is visible and starts at its heading`);
  }
  await click('[data-user-settings-tab="security"]');
  await click('[data-security-open="password"]');
  assert.ok(await evaluate(`!!document.querySelector('[data-account-security] input[type=password]')`));
  await click('[data-user-settings-tab="mentions"]');
  assert.equal(await evaluate(`document.querySelector('[data-account-security] input[type=password]')`), null);
  await click('#mention-highlight-toggle');
  await click('[data-user-settings-tab="appearance"]');
  await evaluate(`(() => {
    const gap = document.querySelector('[data-user-settings-message-gap]');
    gap.value = 17;
    gap.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  assert.equal(await evaluate(`document.querySelectorAll('[data-user-settings-tab][data-modified]').length`), 2);
  assert.equal(await evaluate(`document.querySelector('[data-user-settings-actions]').hidden`), false);
  await click('[data-user-settings-discard]');
  assert.equal(await evaluate(`document.querySelector('[data-user-settings-actions]').hidden`), true);
  assert.equal(await evaluate(`document.querySelector('#mention-highlight-toggle').checked`), false);
  assert.notEqual(await evaluate(`document.querySelector('[data-user-settings-message-gap]').value`), '17');
  console.log('PASS: seven focused settings pages, security reset, shared drafts and discard');
  await click('[data-user-settings-tab="appearance"]');
  const baseSwatch = '[data-user-settings-surface-color-input="1"]';
  const baseText = '[data-user-settings-surface-color-text="1"]';
  const selectedColour = '#DAAC8B';
  const setPickerColour = () => evaluate(`(() => {
    const input = document.getElementById('omexi-colour-hex');
    input.value = ${JSON.stringify(selectedColour)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const baseColour = () => evaluate(`document.querySelector(${JSON.stringify(baseText)}).value`);
  const savedColour = await baseColour();
  const split = () => evaluate(`document.querySelector('[data-surface-comparison-slider]').value`);
  const comparison = () => evaluate(`['saved', 'draft'].map((side) => {
    const stack = document.querySelector('[data-surface-comparison-' + side + ']');
    return [stack.dataset.messageGroupPattern, getComputedStyle(stack).getPropertyValue('--message-group-surface-color-hex').trim().toUpperCase()];
  })`);
  assert.equal(await split(), '50', 'the comparison divider starts centered');
  assert.deepEqual(await comparison(), [['none', savedColour], ['none', savedColour]]);
  await evaluate(`(() => {
    const slider = document.querySelector('[data-surface-comparison-slider]');
    slider.value = '34';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('[data-user-settings-tab="overview"]');
  await click('[data-user-settings-tab="appearance"]');
  assert.equal(await split(), '34', 'the comparison keeps its manually moved divider');
  await evaluate(`[...document.querySelectorAll('.user-settings-palette-option')].find((button) => button.textContent.trim() === 'Ocean').click()`);
  assert.deepEqual(await comparison(), [['none', savedColour], ['none', '#EEF7FA']], 'presets update only the draft surface');
  await evaluate(`[...document.querySelectorAll('.user-settings-palette-option')].find((button) => button.textContent.trim() === 'Omexi').click()`);
  await click('[data-user-settings-pattern="glass"]');
  await click(baseSwatch);
  assert.equal(await evaluate(`document.querySelector('.omexi-colour-dialog').open`), true);
  await setPickerColour();
  assert.equal(await evaluate(`document.querySelector('[data-colour-preview]').style.backgroundColor`), 'rgb(218, 172, 139)');
  assert.equal(await baseColour(), savedColour, 'the picker has an independent preview');
  await click('.omexi-colour-actions [data-colour-dismiss]');
  assert.equal(await baseColour(), savedColour);
  await click(baseSwatch);
  await setPickerColour();
  await click('.omexi-colour-use');
  assert.equal(await baseColour(), selectedColour, 'Use colour stages the selected swatch');
  await until(async () => (await comparison())[1][1] === selectedColour, 'the custom colour repaints the draft surface');
  assert.deepEqual(await comparison(), [['none', savedColour], ['glass', selectedColour]], 'style and custom colour changes stay in the draft pane');
  assert.ok(await evaluate(`(() => {
    const style = getComputedStyle(document.querySelector('[data-surface-comparison-draft]'));
    return style.opacity === '1' && /, 0\\.1\\d?\\)$/.test(style.backgroundColor) && style.backdropFilter.includes('blur');
  })()`), 'the Glass tint shows the background without reducing text opacity');
  assert.equal(await split(), '34');
  assert.equal(await evaluate(`window.omexiApi.me().then(({ user }) => user.message_surface_color)`), savedColour);
  await click('[data-user-settings-save]');
  await until(async () => !(await visibleSettings()), 'saving the custom message colour');
  assert.equal(await evaluate(`window.omexiApi.me().then(({ user }) => user.message_surface_color)`), selectedColour);
  console.log('PASS: custom colour picker previews, cancels, stages, and saves a message colour');

  await chat.executeJavaScript(`(() => {
    document.querySelector('[data-view-target="dm"]').click();
    document.querySelector('[data-dm-focus="notes"]').click();
  })()`);
  await until(() => chat.executeJavaScript(`Boolean(document.querySelector('.view[data-view="dm"].is-active') && [...document.querySelectorAll('[data-dm-title]')].some((node) => node.textContent === 'Notes'))`), 'notes UI');
  await verifyChatPanes('profile');
  await checkComposer('notes');
  assert.ok(await evaluate(`Math.abs(document.querySelector('[data-dm-send]').getBoundingClientRect().top -
    document.querySelector('.dm-input').getBoundingClientRect().top) < 0.25`), 'Send fills the composer to its top edge');
  const note = 'Hello from the Omexi desktop smoke test.';
  await click('[data-chat-format-toggle]');
  await click('[data-chat-format-action="bold"]');
  assert.deepEqual(await evaluate(`(() => {
    const field = document.querySelector('.dm-input textarea');
    return [field.value, field.selectionStart, field.selectionEnd, document.activeElement === field];
  })()`), ['****', 2, 2, true], 'the formatting menu puts the cursor inside the markers');
  await chat.executeJavaScript(`(() => {
    const input = document.querySelector('.dm-input textarea');
    input.setRangeText(${JSON.stringify(note)}, input.selectionStart, input.selectionEnd, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.dm-input [data-dm-send]').click();
  })()`);
  const formattedNote = '**' + note + '**';
  await until(() => chat.executeJavaScript(`window.omexiApi.getNotes().then((result) => result.notes.some((entry) => entry.text === ${JSON.stringify(formattedNote)}))`), 'formatted note persisted in isolated SQLite');
  assert.equal(await chat.executeJavaScript(`document.querySelector('.dm-thread .dm-text strong').textContent`), note);
  assert.equal(await evaluate(`(() => {
    const message = document.querySelector('.dm-thread .dm-text');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: innerWidth - 1, clientY: innerHeight - 1 });
    message.dispatchEvent(event);
    return event.defaultPrevented;
  })()`), true, 'right-clicking a message opens the Omexi menu');
  assert.equal(await evaluate(`document.querySelector('#message-actions [data-action="personalise"]').hidden`), false);
  assert.equal(await evaluate(`document.querySelectorAll('#message-actions [role="separator"]:not([hidden])').length`), 2);
  await click('#message-actions [data-action="personalise"]');
  await until(async () => await visibleSettings(), 'Personalise opens user settings');
  assert.equal(await evaluate(`document.querySelector('[data-user-settings-tab="appearance"]').getAttribute('aria-selected')`), 'true');
  await click('[data-user-settings-modal] .user-settings-dialog-close');
  console.log('PASS: composer formatting inserts markers and renders in the sent message');

  await delay(350);
  const output = path.join(root, '.desktop-test');
  fs.mkdirSync(output, { recursive: true });
  fs.rmSync(path.join(output, 'app.png'), { force: true });
  try {
    // BrowserWindow.capturePage only captures the shell, excluding WebContentsView.
    // Capture this native window so the image includes the actual chat and titlebar.
    const capture = await Promise.race([(async () => {
      try {
        const [width, height] = window.getSize();
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width, height } });
        const ownWindow = sources.find((source) => source.id === window.getMediaSourceId());
        if (ownWindow && !ownWindow.thumbnail.isEmpty()) return ownWindow.thumbnail;
      } catch { /* Fall back to the actual chat surface if native capture is unavailable. */ }
      return chat.capturePage();
    })(), delay(5000).then(() => { throw new Error('Screenshot capture timed out'); })]);
    fs.writeFileSync(path.join(output, 'app.png'), capture.toPNG());
    console.log(`Screenshot: ${path.join(output, 'app.png')}`);
  } catch (error) { console.log(`Screenshot unavailable: ${error.message}`); }
  await chat.executeJavaScript(`(() => {
    const row = [...document.querySelectorAll('.dm-message-line')]
      .find((entry) => entry.querySelector('.dm-text')?.textContent === ${JSON.stringify(note)});
    row.querySelector('.dm-message-actions').click();
    document.querySelector('.dm-message-action-panel [data-action="delete"]').click();
  })()`);
  await until(() => chat.executeJavaScript(`window.omexiApi.getNotes().then((result) =>
    !result.notes.some((entry) => entry.text === ${JSON.stringify(formattedNote)}) &&
    ![...document.querySelectorAll('.dm-message-line .dm-text')].some((entry) => entry.textContent === ${JSON.stringify(note)})
  )`), 'note removed from storage and the visible conversation');
  console.log('PASS: Notes UI deletes the saved note');

  const composerHeight = () => evaluate(`document.querySelector('.dm-input').getBoundingClientRect().height`);
  const setMessageDraft = (value, caret = value.length) => evaluate(`(() => {
    const input = document.querySelector('.dm-input textarea');
    input.value = ${JSON.stringify(value)};
    input.setSelectionRange(${caret}, ${caret});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const setCodeDraft = (value) => evaluate(`(() => {
    const input = document.querySelector('[data-chat-code-input]');
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const slot = (name) => `[data-chat-caption-slot="${name}"]`;
  const noteToggle = (name) => slot(name) + ' .chat-side-note-toggle';
  const activeSlot = () => evaluate(`document.activeElement.closest('[data-chat-caption-slot]')?.dataset.chatCaptionSlot`);
  const pressComposerArrow = (key, offset, options = {}) => evaluate(`(() => {
    const input = document.querySelector('.chat-draft-fields textarea');
    input.setSelectionRange(${offset}, ${options.selectionEnd ?? offset});
    const event = new KeyboardEvent('keydown', {
      key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, ...${JSON.stringify(options)}
    });
    input.dispatchEvent(event);
    return [input.closest('[data-chat-caption-slot]').dataset.chatCaptionSlot, input.selectionStart, event.defaultPrevented];
  })()`);
  const visibleNotes = () => evaluate(`Array.from(document.querySelectorAll('.chat-side-note:not([hidden])'),
    (section) => section.dataset.chatCaptionSlot)`);
  const codeNote = 'This text shares the message with code.';
  await setMessageDraft(codeNote);
  const initialComposerHeight = await composerHeight();
  await click('[data-chat-attachment-toggle]');
  assert.equal(await evaluate(`document.querySelector('[data-chat-attachment-toggle]').getBoundingClientRect().right <=
    document.querySelector('.dm-input textarea').getBoundingClientRect().left`), true, 'the attachment menu is on the left');
  assert.deepEqual(await evaluate(`(() => {
    const plus = document.querySelector('[data-chat-attachment-toggle]');
    return ['::before', '::after'].map((part) => {
      const style = getComputedStyle(plus, part);
      return [style.width, style.height, style.gridArea];
    });
  })()`), [['14px', '2px', '1 / 1'], ['2px', '14px', '1 / 1']], 'the plus strokes share the same centre');
  await click('[data-chat-attachment-add-code]');
  const code = ['a = 1;', 'b = 2;', 'const tag = "<example>&</example>";', 'd = 4;',
    'const wideLine = "' + 'x'.repeat(140) + '";', 'return e;'].join('\n');
  assert.equal(await evaluate(`document.querySelector('[data-chat-code-width]').textContent`), '50%');
  await evaluate(`(() => {
    const select = document.querySelector('[data-chat-code-language]');
    select.value = 'html';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  assert.deepEqual(await evaluate(`(() => {
    const field = document.querySelector('[data-chat-code-input]');
    const caret = document.querySelector('[data-chat-code-caret]');
    field.value = '<ul';
    field.focus();
    field.setSelectionRange(3, 3);
    field.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: '>', cancelable: true }));
    const completed = [field.value, field.selectionStart];
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    const indented = [field.value, caret.textContent];
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
    return [completed, indented, [field.value, caret.textContent]];
  })()`), [['<ul></ul>', 4], ['<ul>\n    \n</ul>', 'Line 2, column 5'],
    ['<ul>\n        \n</ul>', 'Line 2, column 9']], 'HTML tag pairing, newline indentation, Tab spaces and cursor position');
  assert.equal(await evaluate(`(() => {
    const field = document.querySelector('[data-chat-code-input]');
    return ['<img', '<br /', '<div title="<ul', '<!-- <ul', '<script>const s="<ul', '<ul</ul>'].every((text) => {
      field.value = text;
      const offset = text === '<ul</ul>' ? 3 : text.length;
      field.setSelectionRange(offset, offset);
      const key = new InputEvent('beforeinput', { inputType: 'insertText', data: '>', cancelable: true });
      return field.dispatchEvent(key) && field.value === text;
    });
  })()`), true, 'HTML completion skips void elements, quotes, comments, script text and existing closing tags');
  await setCodeDraft(code);
  assert.ok(await evaluate(`(() => {
    const editor = document.querySelector('[data-chat-code-editor]');
    const percent = editor.querySelector('[data-chat-code-width]').getBoundingClientRect();
    const align = editor.querySelector('[data-chat-code-position=right]').parentElement.getBoundingClientRect();
    const input = editor.querySelector('[data-chat-code-input]').getBoundingClientRect();
    return editor.scrollWidth <= editor.clientWidth + 1 && Math.abs(align.right - input.right) < 1 &&
      percent.right <= align.left && align.left - percent.right < 12 && Math.abs(align.y - percent.y) < 2;
  })()`), 'alignment and percentage stay together on the right edge of the code editor');
  assert.ok(Math.abs((await composerHeight()) - initialComposerHeight) <= 1, 'editing more lines of code does not enlarge the composer');
  const widthsSeen = await evaluate(`(() => {
    const width = document.querySelector('[data-chat-code-width]');
    const result = Array.from({ length: 4 }, () => {
      width.click();
      return width.textContent;
    });
    width.click();
    return result;
  })()`);
  assert.deepEqual(widthsSeen, ['75%', '100%', '25%', '50%']);
  for (const position of ['center', 'right', 'left']) {
    await click(`[data-chat-code-position="${position}"]`);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-chat-code-position][aria-pressed="true"]'),
      (button) => button.dataset.chatCodePosition)`), [position]);
  }
  await click('[data-chat-code-use]');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(slot('above') + ' .chat-caption-mirror span')}).textContent`), codeNote);
  assert.equal(await activeSlot(), 'below', 'Done keeps writing in the message below the code');
  assert.deepEqual(await visibleNotes(), ['right']);
  assert.deepEqual(await pressComposerArrow('ArrowUp', 0), ['above', codeNote.length, true], 'Up skips the closed note');
  assert.deepEqual(await pressComposerArrow('ArrowDown', codeNote.length), ['below', 0, true], 'Down reaches text below the code');
  assert.equal(await evaluate(`(() => {
    const above = document.querySelector('[data-chat-caption-slot="above"]').getBoundingClientRect();
    const code = document.querySelector('[data-chat-code-draft]').getBoundingClientRect();
    const right = document.querySelector('[data-chat-caption-slot="right"]').getBoundingClientRect();
    return code.left - above.left < 5 && code.right <= right.left && Math.abs(code.top - above.bottom) < 1 && code.height === 20;
  })()`), true, 'left-aligned draft code starts on the left, directly below the ordinary text');
  const inlineComposerHeight = await composerHeight();
  const previewOpen = () => evaluate(`document.querySelector('[data-chat-code-preview]').matches(':popover-open')`);
  await evaluate(`document.querySelector('[data-chat-code-draft]').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))`);
  assert.equal(await previewOpen(), true, 'hovering the composer chip opens a preview');
  assert.equal(await evaluate(`document.querySelector('[data-chat-code-preview-text]').textContent`), code);
  assert.ok(Math.abs((await composerHeight()) - inlineComposerHeight) <= 1, 'previewing full code does not enlarge the composer');
  await evaluate(`document.querySelector('[data-chat-code-draft]').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))`);
  await until(async () => !(await previewOpen()), 'moving away closes the composer preview');
  await click('[data-chat-code-draft]');
  assert.equal(await evaluate(`document.querySelector('[data-chat-code-editor]').hidden`), false, 'clicking the chip still opens the editor');
  await click('[data-chat-code-use]');
  await click('[data-dm-send]');
  const savedCodeNote = await until(() => evaluate(`window.omexiApi.getNotes().then(({ notes }) =>
    notes.find((entry) => entry.text === ${JSON.stringify(codeNote)}))`), 'text and code saved as one Notes message');
  assert.deepEqual(savedCodeNote.code_block, {
    text: code, width: 75, position: 'left', language: 'html', caption_lengths: [codeNote.length, 0, 0, 0]
  });
  const codeRow = `[data-message-id="note:${savedCodeNote.id}"]`;
  await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(codeRow + ' [data-message-code]')}))`), 'the sent message renders a code block');
  assert.equal(await evaluate(`(() => {
    const block = document.querySelector(${JSON.stringify(codeRow + ' [data-message-code]')});
    return block.dataset.codeLanguage === 'html' && Boolean(block.querySelector('.token.tag')) && !block.querySelector('example');
  })()`), true, 'HTML highlights inside the block and stays literal text');
  assert.deepEqual(await evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(codeRow)});
    const surface = row.querySelector('.chat-code-message');
    const layout = surface.getBoundingClientRect();
    const padding = getComputedStyle(surface);
    const contentWidth = layout.width - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
    const cluster = row.closest('.dm-message-stack').getBoundingClientRect();
    const options = row.querySelector('.dm-message-actions').getBoundingClientRect();
    const text = row.querySelector('.dm-text').getBoundingClientRect();
    const block = row.querySelector('[data-message-code]');
    const code = block.getBoundingClientRect();
    return {
      width: Math.round(100 * code.width / contentWidth),
      belowTextAtLeft: Math.abs(code.left - layout.left - parseFloat(padding.paddingLeft)) < 1 && Math.abs(code.top - text.bottom) < 1,
      inset: code.left > layout.left && code.bottom < layout.bottom,
      equalGutters: Math.abs(layout.left - cluster.left - (cluster.right - options.right)) < 1 &&
        Math.abs(options.left - layout.right - (cluster.right - options.right)) < 2,
      contents: block.querySelector('code').textContent,
      fullHeight: block.scrollHeight <= block.clientHeight + 1 && code.height >= 100,
      horizontalScroll: block.scrollWidth > block.clientWidth
    };
  })()`), { width: 75, belowTextAtLeft: true, inset: true, equalGutters: true, contents: code, fullHeight: true, horizontalScroll: true },
  'the sent message displays every code line at 75% on the left and preserves long lines');
  chat.debugger.attach();
  try {
    await chat.debugger.sendCommand('DOM.enable');
    await chat.debugger.sendCommand('CSS.enable');
    const { root } = await chat.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await chat.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: codeRow });
    await chat.debugger.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
    await until(() => evaluate(`(() => {
      const row = document.querySelector(${JSON.stringify(codeRow)});
      const surface = getComputedStyle(row.querySelector('.chat-code-message'));
      const text = getComputedStyle(row.querySelector('.dm-text'));
      return surface.backgroundColor !== 'rgba(0, 0, 0, 0)' && text.backgroundColor === 'rgba(0, 0, 0, 0)';
    })()`), 'hover paints one background behind the sent text and code');
  } finally {
    chat.debugger.detach();
  }
  await evaluate(`document.querySelector(${JSON.stringify(codeRow + ' [data-message-code]')}).focus()`);
  assert.equal(await previewOpen(), false, 'focusing a sent block does not open the composer preview');
  const aboveText = 'Walkthrough above the code.';
  const belowText = 'Regular text continues underneath.';
  const leftNote = Array.from({ length: 7 }, (_, index) => 'Left note ' + (index + 1)).join('\n');
  const rightNote = 'Right note one\nRight note two\nRight note three';
  await setMessageDraft(`${aboveText}\n${belowText}`, aboveText.length);
  await click('[data-chat-attachment-toggle]');
  await click('[data-chat-attachment-add-code]');
  await setCodeDraft('line one\nline two');
  await click('[data-chat-code-position="center"]');
  await click('[data-chat-code-use]');
  assert.deepEqual(await visibleNotes(), ['left', 'right']);
  assert.deepEqual(await evaluate(`(() => {
    const width = (selector) => document.querySelector(selector).getBoundingClientRect().width;
    const total = width('.chat-draft-fields');
    return ['[data-chat-caption-slot="left"]', '.chat-code-lane', '[data-chat-caption-slot="right"]']
      .map((selector) => Math.round(100 * width(selector) / total));
  })()`), [25, 50, 25], 'draft slots use the actual sent proportions for centered 50% code');
  assert.equal(await evaluate(`document.querySelector('.dm-input textarea').value`), belowText, 'an inline attachment keeps the text after its insertion line');
  assert.ok(await evaluate(`[...document.querySelectorAll('.chat-side-note-toggle')].every((button) => button.getAttribute('aria-expanded') === 'false')`));
  await click(noteToggle('left'));
  assert.equal(await activeSlot(), 'left');
  await setMessageDraft(leftNote);
  await click(noteToggle('right'));
  assert.equal(await activeSlot(), 'right');
  await setMessageDraft(rightNote);
  await evaluate(`document.querySelector(${JSON.stringify(slot('below') + ' .chat-caption-mirror')}).focus()`);
  assert.equal(await activeSlot(), 'below', 'focusing the lower region moves the shared text input there');
  assert.equal(await evaluate(`document.querySelectorAll('.chat-draft-fields textarea').length`), 1, 'notes share one text input');
  assert.ok(await evaluate(`(() => {
    const bounds = (region) => document.querySelector('[data-chat-caption-slot="' + region + '"] .chat-caption-editor').getBoundingClientRect();
    const above = bounds('above');
    const left = bounds('left');
    const right = bounds('right');
    const below = bounds('below');
    return left.height > right.height && Math.abs(right.top - above.bottom) < 1 &&
      Math.abs(below.top - left.bottom) < 1;
  })()`), 'both draft side notes start at the top and the lower text clears the taller note');
  assert.deepEqual(await pressComposerArrow('ArrowUp', 1), ['below', 1, false], 'ordinary caret movement stays native within a section');
  assert.deepEqual(await pressComposerArrow('ArrowUp', 0, { shiftKey: true }), ['below', 0, false], 'Shift+Up can still extend a selection');
  assert.deepEqual(await pressComposerArrow('ArrowUp', 0, { isComposing: true }), ['below', 0, false], 'IME keystrokes stay in the current section');
  assert.deepEqual(await pressComposerArrow('ArrowUp', 0, { selectionEnd: 2 }), ['below', 0, false], 'an existing selection stays native');
  assert.deepEqual(await pressComposerArrow('ArrowUp', 0), ['left', leftNote.length, true], 'Up from below enters the open left note');
  assert.ok(await evaluate(`document.activeElement.scrollTop > 0`), 'the caret at the end of a long note scrolls into view');
  assert.deepEqual(await pressComposerArrow('ArrowRight', leftNote.length), ['right', 0, true], 'Right crosses to the other open note');
  assert.deepEqual(await pressComposerArrow('ArrowLeft', 0), ['left', leftNote.length, true], 'Left crosses back to the first note');
  assert.deepEqual(await pressComposerArrow('ArrowUp', 0), ['above', aboveText.length, true], 'Up from the note enters the upper text');
  assert.deepEqual(await pressComposerArrow('ArrowDown', aboveText.length), ['left', 0, true], 'Down enters the note at its start');
  assert.deepEqual(await pressComposerArrow('ArrowDown', leftNote.length), ['below', 0, true], 'Down from the note enters the lower text');
  await click(noteToggle('left'));
  assert.deepEqual(await pressComposerArrow('ArrowUp', 0), ['right', rightNote.length, true], 'Up enters the right note when it is the only open note');
  assert.deepEqual(await pressComposerArrow('ArrowDown', rightNote.length), ['below', 0, true]);
  await click(noteToggle('left'));
  assert.equal(await evaluate(`document.querySelector('.dm-input textarea').value`), leftNote, 'collapsing and reopening a side note preserves its text');
  await click(noteToggle('left'));
  const allParts = [aboveText, leftNote, rightNote, belowText];
  const combinedText = allParts.join('\n');
  await click('[data-dm-send]');
  const annotated = await until(() => evaluate(`window.omexiApi.getNotes().then(({ notes }) =>
    notes.find((entry) => entry.text === ${JSON.stringify(combinedText)}))`), 'both notes are stored as part of the same message');
  assert.deepEqual(annotated.code_block.caption_lengths, allParts.map((part) => part.length));
  assert.equal(await evaluate(`(() => {
    const message = document.querySelector('[data-message-id="note:${annotated.id}"] .chat-code-message');
    const bounds = (selector) => message.querySelector(selector).getBoundingClientRect();
    const above = bounds('.chat-code-caption-above');
    const left = bounds('.chat-code-caption-left');
    const right = bounds('.chat-code-caption-right');
    const code = bounds('.chat-code-block');
    const below = bounds('.chat-code-caption-below');
    return left.right <= code.left && right.left >= code.right && left.height > code.height && right.height > code.height &&
      Math.abs(above.bottom - code.top) < 1 && Math.abs(below.top - Math.max(left.bottom, code.bottom, right.bottom)) < 1 &&
      Math.abs(left.top - code.top) < 1 && Math.abs(right.top - code.top) < 1 &&
      below.width === above.width;
  })()`), true, 'side notes start at the top and the text below waits for the tallest column');

  const annotatedRow = `[data-message-id="note:${annotated.id}"]`;
  await click(`${annotatedRow} .dm-message-actions`);
  await click('#message-actions [data-action="edit"]');
  const activeEdit = '.dm-message-edit';
  assert.equal(await evaluate(`document.querySelector('.dm-message-edit-label').textContent`), 'Editing message');
  assert.equal(await evaluate(`Boolean(document.querySelector('.dm-message-line.is-editing .dm-message-actions'))`), false);
  assert.equal(await evaluate(`(() => {
    const layout = document.querySelector('.chat-edit-fields');
    const code = layout.querySelector('[data-message-code]').getBoundingClientRect();
    const left = layout.querySelector('[data-chat-caption-slot="left"] .chat-side-note-toggle').getBoundingClientRect();
    const right = layout.querySelector('[data-chat-caption-slot="right"] .chat-side-note-toggle').getBoundingClientRect();
    return Math.abs(left.left - code.left - 5) < 1 && Math.abs(code.right - right.right - 5) < 1 &&
      Math.abs(left.top - code.top - 5) < 1 && Math.abs(right.top - code.top - 5) < 1;
  })()`), true, 'side note controls use matching corner insets in the message editor');
  assert.equal(await evaluate(`document.querySelector('.dm-message-edit [data-edit-textarea]').value`), aboveText);
  assert.equal(await evaluate(`document.querySelector('.dm-message-edit [data-message-code]').textContent`), 'line one\nline two');
  const editedRight = 'Revised note on the right';
  await click(`${activeEdit} [data-chat-caption-slot="right"] .chat-caption-mirror`);
  await evaluate(`(() => {
    const field = document.querySelector('.dm-message-edit [data-edit-textarea]');
    field.value = ${JSON.stringify(editedRight)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click(`${activeEdit} [data-edit-action="save"]`);
  const editedParts = [aboveText, leftNote, editedRight, belowText];
  const editedNote = await until(() => evaluate(`window.omexiApi.getNotes().then(({notes}) =>
    notes.find((note) => note.id === ${annotated.id} && note.text === ${JSON.stringify(editedParts.join('\n'))}))`),
    'editing side notes saves the individual sections to the server');
  assert.deepEqual(editedNote.code_block, { ...annotated.code_block, caption_lengths: editedParts.map((part) => part.length) });
  await until(() => evaluate(`document.querySelector(${JSON.stringify(annotatedRow + ' .chat-code-caption-right')})?.textContent === ${JSON.stringify(editedRight)}`),
    'saving keeps the right note beside the code');

  await click('[data-chat-attachment-toggle]');
  await click('[data-chat-attachment-add-code]');
  await setCodeDraft('uncommitted code');
  await click('[data-chat-code-position="center"]');
  await click('[data-chat-code-use]');
  await click(noteToggle('right'));
  await setMessageDraft('Kept when code becomes full width');
  await click('[data-chat-code-draft]');
  await click('[data-chat-code-width]');
  await click('[data-chat-code-width]');
  await click('[data-chat-code-use]');
  assert.deepEqual(await visibleNotes(), [], '100% code provides no side notes');
  assert.equal(await evaluate(`document.querySelector('.dm-input textarea').value`), 'Kept when code becomes full width');
  await click('[data-chat-attachment-toggle]');
  await click('[data-chat-attachment-add-code]');
  await click('[data-chat-code-remove]');
  await setMessageDraft('');
  const otherWidths = [25, 50, 100];
  const widthNotes = await evaluate(`Promise.all(${JSON.stringify(otherWidths)}.map(async (width) => {
    const block = { text: 'Line one\\nLine two', width };
    if (width === 50) block.position = 'center';
    const { note } = await window.omexiApi.addNote({ text: 'Caption at ' + width, code_block: block });
    return note.id;
  }))`);
  await click('[data-dm-focus="notes"]');
  await until(() => evaluate(`Boolean(document.querySelector('[data-message-id="note:${widthNotes.at(-1)}"] [data-message-code]'))`), 'remaining sent widths render from saved history');
  const widths = await evaluate(`${JSON.stringify(widthNotes)}.map((id) => {
    const row = document.querySelector('[data-message-id="note:' + id + '"]');
    const surface = row.querySelector('.chat-code-message');
    const layout = surface.getBoundingClientRect();
    const padding = getComputedStyle(surface);
    const contentWidth = layout.width - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
    const block = row.querySelector('[data-message-code]').getBoundingClientRect();
    const caption = row.querySelector('.dm-text').getBoundingClientRect();
    return [
      Math.round(100 * block.width / contentWidth),
      block.top >= caption.bottom - 1,
      block.left >= caption.right - 1,
      Math.abs(block.left + block.width / 2 - layout.left - layout.width / 2) < 1
    ];
  })`);
  assert.deepEqual(widths, [[25, false, true, false], [50, true, false, true], [100, true, false, true]]);
  console.log('PASS: inline code preserves surrounding text, supports arrow navigation, and keeps legacy code layouts');

  const openExample = (name) => chat.executeJavaScript(
    `document.querySelector('[data-dm-user-button][data-dm-focus="user-${name}"]').click()`
  );
  const messageSide = (body) => chat.executeJavaScript(`(() => {
    const message = [...document.querySelectorAll('.dm-thread .dm-text')]
      .find((entry) => entry.textContent === ${JSON.stringify(body)});
    if (!message) return null;
    return message.closest('.dm-message-group').classList.contains('is-self') ? 'outgoing' : 'incoming';
  })()`);
  await openExample('avery');
  await until(async () => await messageSide("Got it. I'll review after lunch.") === 'outgoing', 'the first example reply is on the outgoing side');
  assert.equal(await messageSide('Quick heads up: I sent the draft over.'), 'incoming');
  await checkComposer('direct message');
  assert.equal(await evaluate(`(() => {
    const incoming = [...document.querySelectorAll('.dm-thread .dm-text')]
      .find((message) => message.textContent === 'Quick heads up: I sent the draft over.');
    const trigger = incoming.closest('.dm-message-line').querySelector('.dm-message-actions');
    trigger.click();
    const action = document.querySelector('.dm-message-action-panel [data-action="delete"]');
    const hidden = action.hidden && getComputedStyle(action).display === 'none';
    action.click();
    if (trigger.getAttribute('aria-expanded') === 'true') trigger.click();
    return hidden;
  })()`), true, 'another person\'s example message never offers Delete');
  assert.equal(await messageSide('Quick heads up: I sent the draft over.'), 'incoming', 'an action cannot force deletion of the incoming example');
  assert.equal(await evaluate(`(() => {
    const incoming = [...document.querySelectorAll('.dm-thread .dm-text')]
      .find((message) => message.textContent === 'Quick heads up: I sent the draft over.');
    incoming.closest('.dm-message-line').querySelector('.dm-message-actions').click();
    const menu = document.getElementById('message-actions');
    const hasCopy = !menu.querySelector('[data-action="copy-text"]').hidden;
    const demoIdsHidden = menu.querySelector('[data-action="copy-id"]').hidden && menu.querySelector('[data-action="copy-author-id"]').hidden;
    menu.querySelector('[data-action="reply"]').click();
    return hasCopy && demoIdsHidden && !document.querySelector('[data-chat-reply]').hidden &&
      document.querySelector('[data-chat-reply-title]').textContent.includes('Avery');
  })()`), true, 'incoming example messages offer copy text and reply');
  await click('[data-chat-reply-cancel]');
  assert.equal(await evaluate(`document.querySelector('[data-chat-reply]').hidden`), true);

  const cacheKey = `omexi_mock_threads:id:${identity.id}`;
  const unrelatedDraft = 'A locally sent message from before the update.';
  await chat.executeJavaScript(`(() => {
    const key = ${JSON.stringify(cacheKey)};
    const drafts = JSON.parse(localStorage.getItem(key));
    const prefix = 'Yes ÃƒÆ’Ã†â€™';
    const suffix = " I'll bring the latest comps.";
    const brokenReply = prefix + 'Ã'.repeat(390835 - prefix.length - suffix.length) + suffix;
    drafts['user-kai'] = { title: 'Kai Bennett', messages: [
      { username: 'Kai', body: 'An earlier edit to the example contact.', created_at: 1 },
      { username: 'You', body: brokenReply, created_at: 2 },
      { username: 'You', body: ${JSON.stringify(unrelatedDraft)}, created_at: 3 }
    ] };
    localStorage.setItem(key, JSON.stringify(drafts));
  })()`);
  await openExample('kai');
  const repairedReply = "Yes — I'll bring the latest comps.";
  await until(async () => await messageSide(repairedReply) === 'outgoing', 'cached corrupt reply is repaired');
  assert.equal(await messageSide(unrelatedDraft), 'outgoing');
  assert.equal(await messageSide('An earlier edit to the example contact.'), 'incoming');
  assert.equal(await chat.executeJavaScript(`JSON.parse(localStorage.getItem(${JSON.stringify(cacheKey)}))['user-kai'].messages[1].body`), repairedReply);

  const sendExample = (body) => chat.executeJavaScript(`(() => {
    const input = document.querySelector('.dm-input textarea');
    input.value = ${JSON.stringify(body)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.dm-input [data-dm-send]').click();
  })()`);
  const sentDraft = 'A newly sent example message.';
  const updatedDraft = 'A newly sent example message with an edit.';
  await sendExample(sentDraft);
  await until(async () => await messageSide(sentDraft) === 'outgoing', 'newly sent example reply');
  await chat.executeJavaScript(`(() => {
    const message = [...document.querySelectorAll('.dm-thread .dm-text')]
      .find((entry) => entry.textContent === ${JSON.stringify(sentDraft)});
    message.closest('.dm-message-line').querySelector('.dm-message-actions').click();
    document.querySelector('.dm-message-action-panel [data-action="edit"]').click();
    const editor = document.querySelector('.dm-thread .dm-message-edit');
    editor.querySelector('textarea').value = ${JSON.stringify(updatedDraft)};
    editor.querySelector('[data-edit-action="save"]').click();
  })()`);
  await sendExample('Another message after the edit.');
  assert.equal(await messageSide(sentDraft), null);
  assert.equal(await messageSide(updatedDraft), 'outgoing');
  await evaluate(`(() => {
    const original = [...document.querySelectorAll('.dm-thread .dm-text')]
      .find((message) => message.textContent === 'An earlier edit to the example contact.');
    original.closest('.dm-message-line').querySelector('.dm-message-actions').click();
    document.querySelector('#message-actions [data-action="reply"]').click();
  })()`);
  await sendExample('Reply with a persistent reference.');
  await chat.loadURL(`${url}/home.html?view=dm`);
  await until(() => chat.executeJavaScript('Boolean(document.querySelector(\'[data-dm-user-button][data-dm-focus="user-kai"]\'))'), 'example contacts after reload');
  await openExample('kai');
  await until(async () => await messageSide(updatedDraft) === 'outgoing', 'example edit persisted after reload');
  assert.equal(await evaluate(`document.querySelector('.dm-thread [data-message-reply] .dm-reply-excerpt').textContent`), 'An earlier edit to the example contact.');
  assert.equal(await messageSide(unrelatedDraft), 'outgoing');
  console.log('PASS: example message alignment, old cache repair, and persistent example edits');

  await click('[data-dm-focus="friends"]');
  assert.equal(await evaluate(`(() => {
    const button = document.querySelector('[data-dm-focus="friends"]');
    return button.classList.contains('is-active') && getComputedStyle(button).outlineStyle === 'none';
  })()`), true, 'the selected navigation button uses a fill without a keyboard ring');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-groups-side]')).display`), 'none');
  assert.deepEqual(await evaluate(`[
    ...Array.from(document.querySelectorAll('[data-friends-side-directory]'), (list) => list.dataset.friendsSideDirectory),
    ...Array.from(document.querySelectorAll('[data-friends-side-list]'), (list) => list.dataset.friendsSideList)
  ]`), ['online', 'offline', 'incoming', 'outgoing']);
  await verifyChatPanes('friend activity');
  console.log('PASS: DMs, Notes and Friends provide collapsible navigation and context panels');

  const peer = { username: 'gifpeer', discriminator: '3909' };
  const registered = await fetch(`${url}/api/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...peer, email: 'peer@example.test', password: randomBytes(20).toString('hex') })
  });
  assert.equal(registered.status, 200);
  const peerId = (await registered.json()).user.id;
  const uploadPeerAvatar = async () => {
    const response = await fetch(`${url}/api/me/profile-images/avatar`, {
      method: 'PUT', body: Buffer.from(gifBytes, 'base64'),
      headers: { 'Content-Type': 'image/gif', Cookie: registered.headers.get('set-cookie').split(';')[0] }
    });
    assert.equal(response.status, 200);
    return new URL((await response.json()).url, url).searchParams.get('v');
  };
  const revision = await uploadPeerAvatar();
  const peerButton = `[data-dm-user-button][data-profile-id="${peerId}"]`;
  const peerAvatar = peerButton + ' [data-directory-avatar]';
  const openPeer = () => evaluate(`window.omexiOpenDirectMessage(${JSON.stringify(peer)})`);
  assert.ok(await openPeer());
  await until(async () => (await paint(peerAvatar)).includes(revision), 'the selected DM plays its avatar');
  await evaluate(`window.savedDmAvatar = document.querySelector('${peerAvatar}'); void 0`);
  await click('[data-dm-focus="groups"]');
  await until(async () => (await paint(peerAvatar)).includes('blob:'), 'leaving a DM loads its still frame');
  const stillAvatar = await paint(peerAvatar);
  for (const destination of ['friends', 'notes', 'groups']) {
    await click(`[data-dm-focus="${destination}"]`);
    await until(() => evaluate(`document.querySelector('[data-dm-focus="${destination}"]').classList.contains('is-active')`), destination);
    assert.equal(await evaluate(`window.savedDmAvatar === document.querySelector('${peerAvatar}')`), true);
    assert.equal(await paint(peerAvatar), stillAvatar, 'switching panels keeps the same painted frame');
  }
  const pointer = (event) => evaluate(`window.savedDmAvatar.dispatchEvent(new PointerEvent('${event}', { bubbles: true, pointerType: 'mouse' }))`);
  await pointer('pointerover');
  assert.ok((await paint(peerAvatar)).includes(revision), 'hover plays a GIF on an inactive row');
  await pointer('pointerout');
  await until(async () => (await paint(peerAvatar)) === stillAvatar, 'leaving the row restores its frame');
  const nextRevision = await uploadPeerAvatar();
  await click(peerButton);
  await until(async () => (await paint(peerAvatar)).includes(nextRevision), 'an updated avatar replaces the previous revision');
  assert.equal(await evaluate(`window.savedDmAvatar === document.querySelector('${peerAvatar}')`), true);
  await click(peerButton + ' + [data-dm-close]');
  await until(() => evaluate(`!document.querySelector('${peerButton}') && document.querySelector('[data-dm-focus="friends"]').classList.contains('is-active')`), 'closing the active DM returns to Friends');
  console.log('PASS: DM navigation reuses avatars, hover and active GIF playback, new revisions, close and return to Friends');

  await click('[data-user-settings-open]');
  await evaluate(`(() => {
    const field = document.querySelector('[data-user-settings-discriminator-input]');
    field.value = '0042';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('[data-user-settings-save]');
  await until(() => evaluate(`JSON.parse(localStorage.getItem('omexi_remembered_handle'))?.discriminator === '0042'`),
    'saved handle follows the new discriminator');
  signedIn = false;
  await click('a.ghost[href="/login.html"]');
  await until(async () => chat.getURL() === `${url}/login.html` && await evaluate(
    `document.getElementById('signin')?.elements.discriminator.value === '0042'`), 'remembered discriminator after sign-out');
  assert.deepEqual(await evaluate(`(() => {
    const fields = document.getElementById('signin').elements;
    return [fields.handle.value, fields.discriminator.value, fields.remember.checked, fields.password.value];
  })()`), [account.username, '0042', true, ''], 'remembered details restore all four digits and leave password empty');
  console.log('PASS: remembered sign-in details follow discriminator changes after sign-out');

  assert.deepEqual(rendererErrors, [], 'Unexpected renderer JavaScript or resource errors');
  console.log(`PASS: no unexpected renderer errors (${expectedNetworkErrors.length} expected signed-out network errors)`);
  await finish(0);
}

void run().catch((error) => finish(1, error));

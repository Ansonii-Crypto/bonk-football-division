// Run: node desktop/run.cjs desktop/test/groups-smoke.cjs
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
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'omexi-groups-smoke-'));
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

const watchdog = setTimeout(() => void finish(1, new Error('Groups smoke exceeded 90 seconds')), 90000);
process.once('uncaughtException', (error) => void finish(1, error));
process.once('unhandledRejection', (error) => void finish(1, error instanceof Error ? error : new Error(String(error))));
app.on('will-quit', () => { if (backend && backend.exitCode === null) backend.kill(); });

// Attach before loading the real main process so initial renderer errors are visible.
app.on('web-contents-created', (_event, contents) => {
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
  const shellState = () => window.webContents.executeJavaScript('window.omexiDesktop.getState()');
  await until(async () => (await shellState()).status === 'connected', 'native shell connection');
  assert.equal(await chat.executeJavaScript('typeof require'), 'undefined');
  assert.equal(await chat.executeJavaScript('typeof window.omexiDesktop'), 'undefined');
  await chat.executeJavaScript('console.error("OMEXI_SMOKE_CONSOLE_PROBE")');
  await until(() => rendererErrors.some((entry) => entry.message === 'OMEXI_SMOKE_CONSOLE_PROBE'), 'renderer console error recorder', 3000);
  rendererErrors.splice(rendererErrors.findIndex((entry) => entry.message === 'OMEXI_SMOKE_CONSOLE_PROBE'), 1);
  console.log('PASS: signed-out launch reached the real login page in the isolated desktop view');

  const account = {
    username: `smoke${randomBytes(4).toString('hex')}`, discriminator: '0042',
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
    form.requestSubmit();
  })()`);
  await until(async () => chat.getURL() === `${url}/home.html` && await chat.executeJavaScript(`Boolean(document.querySelector('.page.home') && [...document.querySelectorAll('[data-user-name]')].some((label) => label.textContent === ${JSON.stringify(account.username)}))`), 'authenticated home after UI sign-in');
  signedIn = true;
  const identity = await chat.executeJavaScript('window.omexiApi.me().then((result) => result.user)');
  assert.equal(identity.username, account.username);
  assert.equal(identity.discriminator, account.discriminator);
  assert.equal((await shellState()).status, 'connected');
  console.log('PASS: real UI sign-in, HTTP-only session authentication, and authenticated home');

  const output = path.join(root, '.desktop-test');
  fs.mkdirSync(output, { recursive: true });
  const capture = async (name, rendererOnly = false) => {
    await delay(200);
    try {
      const image = await Promise.race([(async () => {
      if (rendererOnly) return chat.capturePage();
      try {
        const [width, height] = window.getSize();
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width, height } });
        const ownWindow = sources.find((source) => source.id === window.getMediaSourceId());
        if (ownWindow && !ownWindow.thumbnail.isEmpty()) return ownWindow.thumbnail;
      } catch { /* Fall back to the actual chat surface if native capture is unavailable. */ }
      return chat.capturePage();
      })(), delay(5000).then(() => { throw new Error('Screenshot capture timed out'); })]);
      fs.writeFileSync(path.join(output, name), image.toPNG());
      console.log(`Screenshot: ${path.join(output, name)}`);
    } catch (error) { console.log(`Screenshot ${name} unavailable: ${error.message}`); }
  };
  const evaluate = (code) => chat.executeJavaScript(code);
  const click = (selector) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error('Missing control: ' + ${JSON.stringify(selector)});
    // Anchored menus close as soon as their trigger leaves the viewport.
    // A programmatic click can otherwise target a message several screens away.
    if (element.matches('.dm-message-actions')) element.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    element.click();
  })()`);
  const readGroups = () => evaluate('window.omexiApi.getGroups().then((result) => result.groups)');
  const byId = async (id) => (await readGroups()).find((group) => String(group.id) === String(id));
  const modalOpen = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.classList.contains('is-open')`);
  const waitForEditor = (label) => until(() => evaluate(`Boolean(
    document.querySelector('[data-group-layout-modal].is-open') &&
    document.querySelector('[data-group-layer-select="name"]')?.getAttribute('aria-pressed') === 'true'
  )`), label).catch(async (error) => {
    console.error('Editor state:', await evaluate(`({
      settings:document.querySelector('[data-group-settings-modal]').className,
      modal:document.querySelector('[data-group-layout-modal]').className,
      selected:document.querySelector('[data-group-layer-select="name"]')?.getAttribute('aria-pressed'),
      selectedRows:[...document.querySelectorAll('[data-group-layer].is-selected')].map((row)=>row.dataset.groupLayer),
      target:document.querySelector('[data-group-layout-props-target]')?.textContent,
      tab:document.querySelector('[data-group-settings-tab].is-active')?.dataset.groupSettingsTab,
      visibility:document.visibilityState,
      dmActive:document.querySelector('[data-view="dm"]')?.className,
      canvasWidth:document.querySelector('[data-group-layout-canvas]')?.getBoundingClientRect().width,
      inspectorHidden:document.querySelector('[data-group-layout-props-panel]')?.hidden
    })`));
    throw error;
  });
  const cardSelector = (id) => `[data-groups-grid] [data-group-id="${id}"]`;
  const favoriteSelector = (id) => `[data-groups-favorites] [data-group-id="${id}"]`;
  const queryCount = (selector) => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const layerGeometry = (frame, canvas, layer) => evaluate(`(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
    return { frame: rect(${JSON.stringify(frame)}), canvas: rect(${JSON.stringify(canvas)}),
      layer: rect(${JSON.stringify(layer)}) };
  })()`);
  const previewGeometry = (layer) => layerGeometry('.group-preview-card', '.group-preview-hero', layer);
  const editorGeometry = (name) => layerGeometry(
    '.group-layout-stage', '[data-group-layout-canvas]', `[data-layout-item="${name}"]`);
  const near = (actual, expected, tolerance, label) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected} ± ${tolerance}, got ${actual}`);
  const layerFractions = ({ canvas, layer }) => [
    (layer.left - canvas.left) / canvas.width, (layer.top - canvas.top) / canvas.height,
    layer.width / canvas.width, layer.height / canvas.height
  ];
  const assertMatchingLayer = (preview, editor, label) => {
    const before = layerFractions(preview);
    const after = layerFractions(editor);
    after.forEach((fraction, index) => near(fraction, before[index], 0.03, `${label}: normalized ${['x', 'y', 'width', 'height'][index]}`));
  };

  // An existing custom layout must survive first navigation and a clean-page reload.
  const other = await evaluate(`window.omexiApi.createGroup({name:'Preserved design'}).then((result) => result.group)`);
  const tileFills = await evaluate(`[...document.querySelectorAll('.home-nav .nav-card')].map((tile) => getComputedStyle(tile).backgroundColor)`);
  assert.equal(tileFills.length, 4);
  assert.ok(tileFills.every((fill) => fill !== 'transparent' && fill !== 'rgba(0, 0, 0, 0)'), 'the four homepage tiles have visible fills');
  const sentinel = JSON.stringify({
    banner: { x: 0, y: 0, w: 1, h: 1 }, icon: { x: .02, y: .1, w: .1, h: .3 },
    name: { x: .35, y: .16, w: .4, h: .16 }, members: { x: .35, y: .45, w: .3, h: .16 },
    invite: { x: .7, y: .7, w: .25, h: .15 }, description: { x: 0, y: 1, w: 1, h: .35 },
    styles: {}, templateId: 'existing-design', baseWidth: 720, baseHeight: 150,
    layerOrder: ['banner', 'members', 'invite', 'icon', 'name', 'description'],
    hiddenLayers: ['members'], lockedLayers: ['banner'], showMembers: false,
    showInvite: true, showDescription: true
  });
  await evaluate(`window.omexiApi.updateGroup(${other.id}, {layout_json:${JSON.stringify(sentinel)}})`);
  await click('[data-view-target="dm"]');
  const headingStyle = () => evaluate(`(() => {
    const chat = document.querySelector('.dm-chat').getBoundingClientRect();
    const heading = document.querySelector('.dm-chat > .dm-header [data-dm-title]');
    const bounds = heading.getBoundingClientRect();
    const style = getComputedStyle(heading);
    return { offsetX: Math.round(bounds.left - chat.left), offsetY: Math.round(bounds.top - chat.top),
      fontSize: style.fontSize, fontWeight: style.fontWeight };
  })()`);
  await click('[data-dm-focus="friends"]');
  await until(() => evaluate(`document.querySelector('.dm-chat [data-dm-title]').textContent === 'Friends'`), 'Friends heading');
  const friendsHeading = await headingStyle();
  await click('[data-dm-focus="notes"]');
  await until(() => evaluate(`document.querySelector('.dm-chat [data-dm-title]').textContent === 'Notes'`), 'Notes heading');
  assert.deepEqual(await headingStyle(), friendsHeading, 'Notes and Friends share the same title position and type');
  await click('[data-dm-focus="groups"]');
  await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(cardSelector(other.id))}))`), 'existing group card');
  assert.equal(await evaluate(`document.querySelector('.dm-chat > .dm-header [data-dm-title]').textContent`), 'Groups');
  assert.deepEqual(await headingStyle(), friendsHeading, 'the Groups directory title matches the Friends and Notes headings');
  assert.equal((await byId(other.id)).layout_json, sentinel, 'initial group navigation must not overwrite saved layouts');

  await click('[data-group-add]');
  await click('[data-group-create]');
  await evaluate(`document.querySelector('[data-group-create-modal] input').value = 'Design club'`);
  await click('[data-group-create-submit]');
  await until(() => evaluate(`document.querySelector('.dm-panel')?.classList.contains('is-groups-chat') && [...document.querySelectorAll('[data-dm-title]')].some((node) => node.textContent === 'Design club')`), 'UI-created group chat');
  const group = (await readGroups()).find((entry) => entry.name === 'Design club');
  assert.ok(group, 'group created through the interface');
  const animatedGif = 'data:image/gif;base64,' + Buffer.from([
    '47494638396101000100800000eac1a5edceb5',
    '21ff0b4e45545343415045322e300301000000',
    '21f90400140000002c0000000001000100000202440100',
    '21f90400140000002c00000000010001000002024c0100',
    '3b'
  ].join(''), 'hex').toString('base64');
  const media = JSON.stringify({ banner_url: animatedGif, icon_url: animatedGif });
  await evaluate(`window.omexiApi.updateGroup(${group.id}, ${media})`);
  await chat.loadURL(`${url}/home.html?view=dm`);
  await until(() => evaluate(`Boolean(document.querySelector('[data-dm-focus="groups"]') && window.omexiApi)`), 'reloaded application with animated media');
  await click('[data-dm-focus="groups"]');
  await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(cardSelector(group.id))}))`), 'new group card');
  assert.equal(await evaluate(`document.querySelectorAll('[data-groups-grid] .groups-card--static').length`), 2);
  assert.equal(await evaluate(`document.querySelectorAll('[data-groups-grid] .groups-card-flip, [data-groups-grid] .groups-card-face--back').length`), 0);
  await evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(cardSelector(group.id))});
    const description = card.querySelector('.groups-card-summary') || card.querySelector('.groups-card-description');
    description?.dispatchEvent(new Event('pointerover', {bubbles:true}));
    description?.dispatchEvent(new Event('focusin', {bubbles:true}));
  })()`);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(cardSelector(group.id))}).classList.contains('is-flipped')`), false);
  await click(`${cardSelector(group.id)} .groups-card-summary`);
  assert.equal(await evaluate(`document.querySelector('.dm-panel').classList.contains('is-groups-chat')`), false, 'card summary does not unexpectedly enter a group');
  await click(`${cardSelector(other.id)} [data-group-card-favorite]`);
  assert.equal(await queryCount(favoriteSelector(other.id)), 1, 'favoriting moves the card into Favorites');
  assert.equal(await queryCount(cardSelector(other.id)), 0, 'the same group is no longer shown in the generic list');
  assert.equal(await queryCount(`[data-group-id="${other.id}"]`), 1, 'each group has just one card');
  const search = (value) => evaluate(`(() => {
    const input = document.querySelector('.groups-search');
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await search('Preserved');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(favoriteSelector(other.id))}).getClientRects().length > 0`), true,
    'search still finds a matching favorite');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(cardSelector(group.id))}).getClientRects().length`), 0,
    'search hides non-matching generic cards');
  await search('');
  await capture('groups.png');
  console.log('PASS: group creation and static cards; existing saved design is preserved');

  await until(() => queryCount(`${favoriteSelector(other.id)} [data-group-card-settings]`), 'owner settings after refresh');
  await click(`${favoriteSelector(other.id)} [data-group-card-settings]`);
  await until(() => modalOpen('[data-group-settings-modal]'), 'settings for a group without media');
  assert.equal(await evaluate(`document.querySelector('.group-settings-hero-name').textContent`), 'Preserved design');
  assert.equal(await evaluate(`document.querySelector('.group-settings-hero-icon').textContent`), 'P');
  assert.match(await evaluate(`document.querySelector('.group-settings-hero').style.backgroundImage`), /linear-gradient/);
  await click('[data-group-settings-dismiss]');

  await until(() => queryCount(`${cardSelector(group.id)} [data-group-card-settings]`), 'owner settings for the new group');
  await click(`${cardSelector(group.id)} [data-group-card-settings]`);
  await until(() => modalOpen('[data-group-settings-modal]'), 'settings from group card');
  const headingState = await evaluate(`(() => {
    const hero = document.querySelector('.group-settings-hero');
    const name = hero.querySelector('.group-settings-hero-name');
    const icon = hero.querySelector('.group-settings-hero-icon');
    const banner = hero.querySelector('.group-settings-hero-banner');
    const bounds = banner.getBoundingClientRect();
    const iconBounds = icon.getBoundingClientRect();
    const nameBounds = name.getBoundingClientRect();
    return {
      name: name.textContent,
      firstInDetails: hero.parentElement.dataset.groupSettingsPanel === 'overview' && hero.parentElement.firstElementChild === hero,
      matchesDetailsWidth: Math.abs(hero.getBoundingClientRect().width -
        document.querySelector('.group-settings-details-grid').getBoundingClientRect().width) < 2,
      modalTitle: document.querySelector('#group-settings-heading').textContent,
      accessibleTitle: hero.closest('[role="dialog"]').getAttribute('aria-labelledby'),
      iconMedia: icon.style.backgroundImage.includes(${JSON.stringify(animatedGif)}),
      bannerMedia: banner.style.backgroundImage.includes(${JSON.stringify(animatedGif)}),
      iconAboveName: iconBounds.top >= bounds.top && iconBounds.bottom < nameBounds.top && nameBounds.bottom <= bounds.bottom
    };
  })()`);
  assert.deepEqual(headingState, {
    name: 'Design club',
    firstInDetails: true,
    matchesDetailsWidth: true,
    modalTitle: 'Group settings',
    accessibleTitle: 'group-settings-heading',
    iconMedia: true,
    bannerMedia: true,
    iconAboveName: true
  });
  await capture('group-settings.png');
  assert.equal(await evaluate(`document.querySelector('[data-group-settings-tab="overview"]').textContent`), 'Details');
  await click('[data-group-settings-tab="roles"]');
  await until(() => evaluate(`!!document.querySelector('[data-group-settings-panel="roles"] [data-role-name]')?.getClientRects().length`), 'group roles tab');
  assert.equal(await evaluate(`document.querySelectorAll('dialog[open]').length`), 0, 'roles stay inside group settings');
  await click('[data-role-create]');
  await click('[data-group-settings-tab="appearance"]');
  await click('[data-group-settings-tab="roles"]');
  assert.ok(await evaluate(`document.querySelector('[data-group-settings-tab="roles"]').hasAttribute('data-unsaved')`));
  await click('[data-group-settings-dismiss]');
  await click('[data-group-settings-modal] [data-settings-keep]');
  await click('[data-role-discard]');
  await click('[data-group-settings-tab="overview"]');
  const description = 'A space to share designs and get feedback.';
  const toolbar = '[data-group-settings-toolbar]';
  const applySettings = '[data-group-settings-apply]';
  const discardSettings = '[data-group-settings-discard]';
  const toolbarVisible = () => evaluate(`document.querySelector(${JSON.stringify(toolbar)}).getClientRects().length > 0`);
  const setDetails = (name, copy = description) => evaluate(`(() => {
    for (const [field, value] of Object.entries(${JSON.stringify({ name, description: copy })})) {
      const input = document.querySelector('[data-group-settings-' + field + '-input]');
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`);
  const setBackground = (patternName, degrees) => evaluate(`(() => {
    const pattern = document.querySelector('[data-group-chat-pattern]');
    pattern.value = ${JSON.stringify(patternName)};
    pattern.dispatchEvent(new Event('change', { bubbles: true }));
    const angle = document.querySelector('[data-group-chat-angle]');
    angle.value = ${JSON.stringify(String(degrees))};
    angle.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const setPickerHex = (value) => evaluate(`(() => {
    const input = document.getElementById('omexi-colour-hex');
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const backgroundImage = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).style.backgroundImage`);
  const stageIcon = async (dataUrl) => {
    await click('[data-group-media-open="icon"]');
    await until(() => modalOpen('[data-group-media-modal]'), 'image picker opens');
    await evaluate(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(dataUrl.split(',')[1])}), (character) => character.charCodeAt(0));
      const selection = new DataTransfer();
      selection.items.add(new File([bytes], 'icon.gif', { type: 'image/gif' }));
      const field = document.querySelector('[data-group-media-file]');
      field.files = selection.files;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(() => evaluate(`(() => {
      const preview = document.querySelector('[data-group-media-preview]');
      return preview.getAttribute('src') === ${JSON.stringify(dataUrl)} && preview.naturalWidth > 0;
    })()`), 'new icon preview loads');
    // The cropper encodes and measures the selected GIF after the preview loads.
    await until(() => evaluate('!document.querySelector("[data-group-media-apply]").disabled'), 'icon crop is ready');
    await click('[data-group-media-apply]');
    await until(async () => !(await modalOpen('[data-group-media-modal]')), 'using the image returns to settings');
    assert.ok((await backgroundImage('.group-settings-hero-icon')).includes(dataUrl));
  };

  assert.equal(await toolbarVisible(), false, 'unchanged settings do not show the toolbar');
  await click('[data-group-preview-remove-icon]');
  assert.equal(await toolbarVisible(), true, 'removing an icon creates a pending edit');
  assert.equal(await evaluate(`document.querySelector('.group-settings-hero-icon').textContent`), 'D');
  assert.equal((await byId(group.id)).icon_url, animatedGif, 'draft removal leaves the saved icon intact');
  await click(discardSettings);
  assert.equal(await toolbarVisible(), false);
  assert.ok((await backgroundImage('.group-settings-hero-icon')).includes(animatedGif), 'Discard restores the icon preview');

  const nextIconBytes = Buffer.from(animatedGif.split(',')[1], 'base64');
  nextIconBytes[13] -= 24;
  const nextIcon = 'data:image/gif;base64,' + nextIconBytes.toString('base64');
  await stageIcon(nextIcon);
  assert.equal((await byId(group.id)).icon_url, animatedGif, 'using a replacement stages it for Apply');
  await setDetails('Design club revised');
  assert.equal(await toolbarVisible(), true, 'editing Details reveals the toolbar');
  const toolbarLayout = await evaluate(`(() => {
    const toolbar = document.querySelector(${JSON.stringify(toolbar)});
    const content = document.querySelector('.group-settings-content');
    const card = toolbar.closest('.group-settings-card');
    const cardArea = content.querySelector('.group-details-card-section');
    const discard = document.querySelector(${JSON.stringify(discardSettings)});
    const apply = document.querySelector(${JSON.stringify(applySettings)});
    const before = toolbar.getBoundingClientRect();
    content.scrollTop = content.scrollHeight;
    return toolbar.textContent.includes('Apply changes?') && apply.textContent.trim() === 'Save changes' &&
      Boolean(cardArea.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      apply.getBoundingClientRect().left > discard.getBoundingClientRect().left &&
      before.bottom <= card.getBoundingClientRect().bottom &&
      Math.abs(toolbar.getBoundingClientRect().bottom - before.bottom) < 1;
  })()`);
  assert.equal(toolbarLayout, true, 'the toolbar stays below the card content, with Save changes on the right');
  await click('[data-group-settings-tab="appearance"]');
  assert.equal(await evaluate(`document.querySelector('.group-settings-hero').getClientRects().length`), 0, 'the hero is only visible in Details');
  await setBackground('gradient', 37);
  assert.match(await backgroundImage('[data-group-chat-preview]'), /linear-gradient\(37deg/);
  await capture('group-settings-appearance.png');
  assert.equal((await byId(group.id)).chat_background, null, 'appearance changes remain a draft until Apply');
  await click(applySettings);
  await until(async () => {
    const saved = await byId(group.id);
    return saved.name === 'Design club revised' && saved.description === description &&
      saved.icon_url === nextIcon && saved.chat_background?.angle === 37;
  }, 'Details, media, and Appearance are applied together');
  await until(async () => !(await toolbarVisible()), 'successful Apply hides the toolbar');
  await click('[data-group-settings-tab="overview"]');
  assert.equal(await evaluate(`document.querySelector('.group-settings-hero-name').textContent`), 'Design club revised');
  await setDetails('Discarded name', 'Discarded description');
  await click('[data-group-settings-tab="appearance"]');
  await setBackground('stripes', 72);
  assert.match(await backgroundImage('[data-group-chat-preview]'), /repeating-linear-gradient\(162deg/);
  await click('[data-group-settings-dismiss]');
  assert.equal(await modalOpen('[data-group-settings-modal]'), true, 'closing with pending changes keeps the toolbar available');
  await click(discardSettings);
  assert.equal(await toolbarVisible(), false);
  assert.match(await backgroundImage('[data-group-chat-preview]'), /linear-gradient\(37deg/);
  await click('[data-group-settings-tab="overview"]');
  assert.equal(await evaluate(`document.querySelector('[data-group-settings-name-input]').value`), 'Design club revised');
  assert.equal(await evaluate(`document.querySelector('[data-group-settings-description-input]').value`), description);
  await setDetails('Design club');
  await stageIcon(animatedGif);
  await click('[data-group-settings-tab="appearance"]');
  await setBackground('stripes', 72);
  await click('#group-chat-base');
  assert.equal(await evaluate(`document.querySelector('.omexi-colour-dialog').open`), true);
  await setPickerHex('#D4BFAC');
  await click('.omexi-colour-use');
  assert.equal(await evaluate(`document.getElementById('group-chat-base-hex').value`), '#D4BFAC');
  await click(applySettings);
  await until(async () => (await byId(group.id)).name === 'Design club', 'original group name restored');
  await until(async () => !(await toolbarVisible()), 'applied line direction is no longer a draft');
  assert.equal((await byId(group.id)).chat_background.angle, 72);
  assert.equal((await byId(group.id)).chat_background.base, '#D4BFAC');
  await click('[data-group-settings-tab="overview"]');
  assert.equal((await byId(group.id)).description, description);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(cardSelector(group.id) + ' .groups-card-summary')}).textContent.trim()`), description);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(cardSelector(group.id) + ' .groups-card-artwork')}).textContent.includes(${JSON.stringify(description)})`),
    false, 'the description only appears in the details');
  assert.ok(await evaluate(`document.querySelector('.group-preview-card').getBoundingClientRect().height > 0`), 'Details contains the group card preview');
  assert.equal(await evaluate(`document.querySelector('[data-group-preview-thumb-banner]').closest('[data-group-settings-panel]').dataset.groupSettingsPanel`), 'overview');
  assert.equal(await evaluate(`document.querySelector('[data-group-preview-thumb-icon]').closest('[data-group-settings-panel]').dataset.groupSettingsPanel`), 'overview');
  assert.equal(await evaluate(`['banner', 'icon'].every((kind) =>
    document.querySelector('[data-group-preview-thumb-' + kind + ']').style.backgroundImage.includes(${JSON.stringify(animatedGif)}))`),
  true, 'Details shows the saved banner and icon images');
  console.log('PASS: Details hero, shared Apply/Discard toolbar, and saved chat background angles');
  const bannerPreview = await previewGeometry('[data-group-preview-banner]');
  await click('[data-group-layout-open]');
  await waitForEditor('layout editor and settled initial layer selection');
  const savedBeforeTemplate = (await byId(group.id)).layout_json;
  const iconBeforeTemplate = await editorGeometry('icon');
  await click('[data-group-layout-templates]');
  const presetSelector = '[data-group-layout-template-id^="builtin-"]';
  await until(() => queryCount(presetSelector), 'built-in template gallery');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(presetSelector)}), (card) => card.querySelector('h3').textContent)`),
    ['Terracotta', 'Harbour', 'After Hours', 'Field Notes']);
  await capture('group-card-templates.png', true);
  await click('[data-group-layout-template-id="builtin-harbour"] [data-group-layout-template-apply]');
  assert.equal(await modalOpen('[data-group-layout-template-panel]'), false, 'applying a template returns to the editor');
  await until(async () => Math.abs((await editorGeometry('icon')).layer.width - iconBeforeTemplate.layer.width) > 2, 'template updates the geometry');
  assert.equal((await byId(group.id)).layout_json, savedBeforeTemplate, 'evaluating a template does not overwrite the card');
  await click('[data-group-layout-dismiss]');
  await click('[data-group-layout-open]');
  await waitForEditor('opening the saved card after cancelling the template');
  assertMatchingLayer(iconBeforeTemplate, await editorGeometry('icon'), 'cancelling restores the saved icon geometry');
  console.log('PASS: four built-in group card templates preview without overwriting saved cards');
  const layerSwatch = '[data-group-layout-props-color-preview-key="fill"][data-group-layout-props-color-stop="start"]';
  assert.ok(await evaluate(`(() => {
    const swatch = document.querySelector(${JSON.stringify(layerSwatch)});
    swatch.closest('details').open = true;
    return swatch.getClientRects().length > 0 && !swatch.disabled;
  })()`), 'the visible selected layer offers a fill swatch');
  await click(layerSwatch);
  assert.equal(await evaluate(`document.querySelector('.omexi-colour-dialog').open`), true);
  await setPickerHex('#B88465');
  await capture('colour-picker.png');
  await click('.omexi-colour-use');
  assert.equal(await evaluate(`document.querySelector('[data-group-layout-props-fill-picker]').value.toUpperCase()`), '#B88465');
  assert.equal(await modalOpen('[data-group-layout-modal]'), true, 'using a colour returns to the card editor');
  assert.equal(await queryCount('[data-group-editor-layers] [data-group-layer]'), 5, 'only artwork layers are editable');
  assert.equal(await queryCount('[data-group-layer-select="description"]'), 0, 'description is no longer an artwork layer');
  const bannerEditor = await editorGeometry('banner');
  assert.equal(await evaluate(`['banner', 'icon'].every((kind) =>
    document.querySelector('[data-layout-item="' + kind + '"]').style.backgroundImage.includes(${JSON.stringify(animatedGif)}))`),
  true, 'the editor uses the animated images during drag');
  assertMatchingLayer(bannerPreview, bannerEditor, 'banner matches Details preview');
  near(bannerEditor.canvas.height / bannerEditor.canvas.width, bannerPreview.canvas.height / bannerPreview.canvas.width,
    0.015, 'preview and editor use the same canvas aspect ratio');
  near(bannerEditor.frame.height, bannerEditor.canvas.height, 3, 'editor frame does not reserve a description strip');
  near(bannerEditor.layer.left, bannerEditor.canvas.left, 2, 'banner starts at the canvas left edge');
  near(bannerEditor.layer.top, bannerEditor.canvas.top, 2, 'banner starts at the canvas top edge');
  near(bannerEditor.layer.right, bannerEditor.canvas.right, 2, 'default banner ends at the canvas right edge');
  near(bannerEditor.layer.bottom, bannerEditor.canvas.bottom, 2, 'default banner ends at the canvas bottom edge');
  await click('[data-group-layer-select="banner"]');
  assert.equal(await evaluate(`(() => {
    const canvas = document.querySelector('[data-group-layout-canvas]').getBoundingClientRect();
    const outline = document.querySelector('[data-group-layout-selection]').getBoundingClientRect();
    return outline.width > 0 && outline.left >= canvas.left - 1 && outline.top >= canvas.top - 1 &&
      outline.right <= canvas.right + 1 && outline.bottom <= canvas.bottom + 1;
  })()`), true, 'banner selection outline stays within the artwork');
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-group-editor-layers]').closest('.group-editor-sidebar') &&
    document.querySelector('[data-group-layout-props-panel]').closest('.group-editor-inspector'))`), true, 'layers and inspector have dedicated panes');
  assert.equal(await evaluate(`(() => {
    const rect = document.querySelector('.group-layout-card').getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth + 2 && rect.top >= 0 && rect.bottom <= innerHeight + 2;
  })()`), true, 'editor fits inside the application window');
  const initialLayerOrder = await evaluate(`Array.from(document.querySelectorAll('[data-group-editor-layers] [data-group-layer]'), (row) => row.getAttribute('data-group-layer')).reverse()`);

  await click('[data-group-layer-select="icon"]');
  assert.match(await evaluate(`document.querySelector('[data-group-layout-props-target]').textContent`), /Icon/i);
  const overlappingPoint = await evaluate(`(() => {
    const icon = document.querySelector('[data-layout-item="icon"]').getBoundingClientRect();
    const name = document.querySelector('[data-layout-item="name"]').getBoundingClientRect();
    const left = Math.max(icon.left, name.left), right = Math.min(icon.right, name.right);
    const top = Math.max(icon.top, name.top), bottom = Math.min(icon.bottom, name.bottom);
    return right - left > 8 && bottom - top > 8
      ? {x:Math.round((left + right) / 2), y:Math.round((top + bottom) / 2)} : null;
  })()`);
  if (overlappingPoint) {
    for (let count = 0; count < 2; count++) {
      chat.sendInputEvent({type:'mouseMove', ...overlappingPoint});
      chat.sendInputEvent({type:'mouseDown', button:'left', clickCount:1, ...overlappingPoint});
      chat.sendInputEvent({type:'mouseUp', button:'left', clickCount:1, ...overlappingPoint});
      await delay(40);
      assert.match(await evaluate(`document.querySelector('[data-group-layout-props-target]').textContent`), /Icon/i,
        'repeated canvas selection must not cycle away from the selected overlapping layer');
    }
  }
  await click('[data-group-layer-move="icon"][data-direction="up"]');
  const reordered = await evaluate(`Array.from(document.querySelectorAll('[data-group-editor-layers] [data-group-layer]'), (row) => row.getAttribute('data-group-layer')).reverse()`);
  assert.equal(reordered.indexOf('icon'), initialLayerOrder.indexOf('icon') + 1, 'up moves the selected layer toward the front');
  await click('[data-group-layer-visibility="members"]');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-layout-item="members"]')).display`), 'none');
  await click('[data-group-layer-select="members"]');
  assert.equal(await evaluate(`document.querySelector('[data-group-layout-props-panel]').hidden`), true, 'hidden layers cannot edit any layer properties');
  await click('[data-group-editor-undo]');
  assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('[data-layout-item="members"]')).display`), 'none', 'Undo restores the previous layer visibility');
  await click('[data-group-editor-redo]');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-layout-item="members"]')).display`), 'none', 'Redo reapplies the layer visibility change');
  await click('[data-group-layer-select="name"]');
  await click(layerSwatch);
  assert.equal(await evaluate(`document.querySelector('.omexi-colour-dialog').open`), true);
  await click('[data-group-layer-lock="name"]');
  assert.equal(await evaluate(`document.querySelector('.omexi-colour-dialog').open`), false, 'locking a layer dismisses its pending colour choice');
  assert.ok(await evaluate(`(() => {
    const panel = document.querySelector('[data-group-layout-props-panel]');
    return panel.hidden && panel.inert;
  })()`), 'locked layer properties are unavailable');
  assert.match(await evaluate(`document.querySelector('[data-group-editor-empty]').textContent`), /locked/i);
  await click('[data-group-layer-select="icon"]');
  const oldX = await evaluate(`Number(document.querySelector('[data-group-layout-props-x]').value)`);
  await evaluate(`(() => {
    const input = document.querySelector('[data-group-layout-props-x]');
    input.focus();
    input.value = String(${oldX} + 40);
    input.dispatchEvent(new Event('input', {bubbles:true}));
    input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true}));
  })()`);
  const inspectorX = await evaluate(`Number(document.querySelector('[data-group-layout-props-x]').value)`);
  assert.notEqual(inspectorX, oldX, 'selected layer position changes through inspector');
  const iconBefore = await editorGeometry('icon');
  const grab = { x: Math.round(iconBefore.layer.left + iconBefore.layer.width * .36),
    y: Math.round(iconBefore.layer.top + iconBefore.layer.height * .62) };
  const offset = { x: grab.x - iconBefore.layer.left, y: grab.y - iconBefore.layer.top };
  const drop = { x: Math.round(iconBefore.canvas.left - 8), y: Math.round(iconBefore.canvas.bottom + 8) };
  await evaluate(`(() => {
    let contentChanges = 0;
    const observer = new MutationObserver((records) => { contentChanges += records.length; });
    observer.observe(document.querySelector('[data-group-layout-art]'), { childList: true, subtree: true });
    window.readGroupDragContentChanges = () => {
      const total = contentChanges + observer.takeRecords().length;
      observer.disconnect();
      delete window.readGroupDragContentChanges;
      return total;
    };
  })()`);
  // Use a distinct touch pointer so hardware mouse input cannot interrupt the
  // gesture while this renderer is under test on an interactive Windows desktop.
  chat.debugger.attach();
  const touch = (type, position) => chat.debugger.sendCommand('Input.dispatchTouchEvent', {
    type, touchPoints: position ? [{ ...position, id: 17 }] : []
  });
  let iconAfter;
  try {
    await touch('touchStart', grab);
    await touch('touchMove', drop);
    iconAfter = await until(async () => {
      const geometry = await editorGeometry('icon');
      return geometry.layer.left < geometry.canvas.left - 4 && geometry.layer.bottom > geometry.canvas.bottom + 4 && geometry;
    }, 'drag places the layer partly outside both canvas edges', 3000);
  } finally {
    try { await touch('touchEnd'); }
    finally { chat.debugger.detach(); }
  }
  assert.equal(await evaluate('window.readGroupDragContentChanges()'), 0,
    'dragging paints the rectangle without rebuilding the artwork contents');
  near(iconAfter.layer.width, iconBefore.layer.width, 1, 'dragging does not resize layer width');
  near(iconAfter.layer.height, iconBefore.layer.height, 1, 'dragging does not resize layer height');
  const studTolerance = Math.max(iconAfter.canvas.width / 192, iconAfter.canvas.height / 40) + 1;
  near(iconAfter.layer.left + offset.x, iconAfter.canvas.left, studTolerance, 'horizontal drag clamps the grab point to the edge');
  near(iconAfter.layer.top + offset.y, iconAfter.canvas.bottom, studTolerance, 'vertical drag clamps the grab point to the edge');
  const outsideHit = await evaluate(`Boolean(document.elementFromPoint(${iconAfter.canvas.left - 3}, ${iconAfter.canvas.bottom - 3})
    ?.closest('[data-layout-item="icon"]'))`);
  assert.equal(outsideHit, false, 'the off-canvas artwork itself is clipped at the canvas edge');
  const draggedX = await evaluate(`Number(document.querySelector('[data-group-layout-props-x]').value)`);
  assert.ok(draggedX < 0, 'the inspector represents off-canvas positions');
  assert.equal((await byId(group.id)).layout_json, '', 'unsaved layer edits stay local');
  await capture('group-editor.png');
  await click('[data-group-layout-apply]');
  await until(async () => !(await modalOpen('[data-group-layout-modal]')), 'saved editor closes');
  const savedGroup = await byId(group.id);
  const saved = JSON.parse(savedGroup.layout_json);
  assert.match(saved.styles.name.fillColor, /^rgba?\(184,\s*132,\s*101\b/, 'card fill colour is saved with the layout');
  assert.deepEqual(saved.layerOrder, reordered);
  assert.ok(saved.hiddenLayers.includes('members'));
  assert.ok(saved.lockedLayers.includes('name'));
  assert.ok(saved.icon.x < 0, 'off-canvas coordinates are saved');
  assert.ok(!saved.layerOrder.includes('description'), 'saved artwork metadata excludes the old description layer');
  assert.equal(savedGroup.description, description, 'saving an artwork layout preserves the group details');
  assert.equal(saved.showMembers, false);
  assert.equal((await byId(other.id)).layout_json, sentinel);
  console.log('PASS: named layer selection, ordering, visibility, locking, position editing and persisted save');

  await click('[data-group-settings-dismiss]');
  assert.equal(await modalOpen('[data-group-settings-modal]'), false, 'the close icon dismisses settings');
  await chat.loadURL(`${url}/dm.html`);
  await until(() => evaluate(`Boolean(document.querySelector('[data-dm-focus="groups"]') && window.omexiApi)`), 'reloaded application');
  assert.equal(chat.getURL(), `${url}/home.html?view=dm`, 'legacy DM URL redirects to the canonical maintained interface');
  assert.equal(await evaluate(`document.querySelector('[data-view="dm"]').classList.contains('is-active')`), true);
  await click('[data-view-target="dm"]');
  await click('[data-dm-focus="groups"]');
  await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(cardSelector(group.id))}))`), 'reloaded group cards');
  assert.equal(await queryCount(favoriteSelector(other.id)), 1, 'favorite placement persists across reload');
  assert.equal(await queryCount(cardSelector(other.id)), 0, 'a persisted favorite is still excluded from the generic list');
  await click(`${favoriteSelector(other.id)} [data-group-card-favorite]`);
  assert.equal(await queryCount(favoriteSelector(other.id)), 0, 'unfavoriting removes the card from Favorites');
  assert.equal(await queryCount(cardSelector(other.id)), 1, 'unfavoriting returns the card to the generic list');
  assert.equal((await byId(other.id)).layout_json, sentinel, 'page reload must not reset another group');
  await until(() => queryCount(`${cardSelector(group.id)} [data-group-card-settings]`), 'owner control returns after the list reloads');
  await click(`${cardSelector(group.id)} [data-group-card-settings]`);
  await until(() => modalOpen('[data-group-settings-modal]'), 'reloaded settings');
  const iconPreview = await previewGeometry('[data-group-preview-icon]');
  await click('[data-group-layout-open]');
  await waitForEditor('reloaded editor and restored layer state');
  const reloadedOrder = await evaluate(`Array.from(document.querySelectorAll('[data-group-editor-layers] [data-group-layer]'), (row) => row.getAttribute('data-group-layer')).reverse()`);
  assert.deepEqual(reloadedOrder, saved.layerOrder);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-layout-item="members"]')).display`), 'none');
  await click('[data-group-layer-select="icon"]');
  assert.equal(await evaluate(`Number(document.querySelector('[data-group-layout-props-x]').value)`), draggedX);
  const restoredIcon = await editorGeometry('icon');
  assertMatchingLayer(iconPreview, restoredIcon, 'partly off-canvas icon matches Details preview after reload');
  assertMatchingLayer(iconAfter, restoredIcon, 'dragged layer geometry survives reload');
  await click('[data-group-layer-visibility="invite"]');
  await click('[data-group-layout-dismiss]');
  await until(async () => !(await modalOpen('[data-group-layout-modal]')), 'cancel discards draft');
  assert.equal((await byId(group.id)).layout_json, savedGroup.layout_json, 'cancel must not persist a changed draft');
  console.log('PASS: saved layers survive reload; Cancel discards an unsaved change');

  await click('[data-group-layout-open]');
  await waitForEditor('editor before current-group reset');
  await click('[data-group-layout-reset]');
  assert.equal((await byId(group.id)).layout_json, savedGroup.layout_json, 'Reset changes the current draft only until Save');
  assert.equal((await byId(other.id)).layout_json, sentinel, 'Reset must never change another group');
  await click('[data-group-layout-apply]');
  await until(async () => !(await modalOpen('[data-group-layout-modal]')), 'reset draft saved');
  const reset = JSON.parse((await byId(group.id)).layout_json);
  assert.equal((await byId(group.id)).chat_background.pattern, 'stripes', 'resetting the card layout preserves the chat background');
  assert.deepEqual(reset.hiddenLayers, []);
  assert.deepEqual(reset.lockedLayers, []);
  assert.equal(reset.showMembers, true);
  assert.equal((await byId(other.id)).layout_json, sentinel);
  console.log('PASS: Reset is scoped to the current draft and applies only after Save');

  await click('[data-group-settings-close]');
  await click('[data-groups-back]');
  await capture('groups.png');
  const chatToggle = '.dm-chat > .dm-header [data-dm-pane-toggle="navigation"]';
  const detailToggle = '[data-dm-pane-toggle="details"]';
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(detailToggle)}).getClientRects().length`), 0);
  assert.equal(await evaluate(`document.querySelector('[data-groups-actions]').getClientRects().length`), 0, 'group directory hides chat-only actions');
  await click(chatToggle);
  await until(() => evaluate(`(() => {
    const navigation = document.querySelector('#dm-navigation');
    return navigation.inert && navigation.getBoundingClientRect().right <=
      document.querySelector('.dm-panel').getBoundingClientRect().left + 1;
  })()`), 'DM list slides off the groups directory');
  await click(`${cardSelector(group.id)} [data-group-card-enter]`);
  await until(() => evaluate(`document.querySelector('.dm-panel')?.classList.contains('is-groups-chat') && [...document.querySelectorAll('[data-dm-title]')].some((node) => node.textContent === 'Design club')`), 'Open group enters the expected conversation');
  await until(() => evaluate(`document.querySelector('[data-groups-member-count]').textContent === '1 of 50'`), 'group member count and capacity');
  assert.equal(await evaluate(`(() => {
    const direct = getComputedStyle(document.querySelector('.dm-users .eyebrow'));
    const members = getComputedStyle(document.querySelector('.groups-side-header .eyebrow'));
    return ['fontSize', 'fontWeight', 'letterSpacing', 'textTransform', 'backgroundColor', 'borderRadius']
      .every((property) => direct[property] === members[property]);
  })()`), true, 'Members uses the same label treatment as Direct Messages');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(chatToggle)}).getAttribute('aria-expanded')`), 'false', 'the DM list stays collapsed when opening a group');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(detailToggle)}).getAttribute('aria-label')`), 'Hide member list');
  await click(detailToggle);
  await until(() => evaluate(`(() => {
    const panel = document.querySelector('.dm-panel').getBoundingClientRect();
    const details = document.querySelector('#dm-details');
    const chat = document.querySelector('.dm-chat').getBoundingClientRect();
    return details.inert && details.getBoundingClientRect().left >= panel.right - 1 && chat.width >= panel.width - 1;
  })()`), 'group chat fills the panel when both lists are collapsed');
  await click(detailToggle);
  await click(chatToggle);
  await until(() => evaluate(`(() => {
    const navigation = document.querySelector('#dm-navigation');
    const details = document.querySelector('#dm-details');
    const panel = document.querySelector('.dm-panel').getBoundingClientRect();
    return !navigation.inert && navigation.getBoundingClientRect().left >= panel.left - 1 &&
      !details.inert && details.getBoundingClientRect().right <= panel.right + 1;
  })()`), 'both group chat panels slide back into view');
  console.log('PASS: group directory and group chat controls slide out their own panels');
  assert.match(await backgroundImage('.dm-thread'), /repeating-linear-gradient\(162deg/, 'the saved line angle applies to the chat history');
  assert.equal(await evaluate(`document.querySelector('.dm-input').style.backgroundImage`), '', 'composer styling stays separate');
  assert.ok(await evaluate(`Math.abs(document.querySelector('.dm-input').getBoundingClientRect().top -
    document.querySelector('.dm-thread').getBoundingClientRect().bottom) <= 1`), 'the chat history meets the composer without a gap');
  assert.ok(await evaluate(`(() => {
    const input = document.querySelector('.dm-input');
    const bar = input.getBoundingClientRect();
    const send = input.querySelector('[data-dm-send]').getBoundingClientRect();
    return bar.height === 44 && bar.bottom <= innerHeight && input.scrollWidth <= input.clientWidth + 1 &&
      Math.abs(send.top - bar.top) < 1 && Math.abs(send.bottom - bar.bottom) < 1;
  })()`), 'the empty group composer and Send button share a single row');
  const message = 'Hello from the redesigned group card.';
  await evaluate(`(() => {
    const input = document.querySelector('.dm-input textarea');
    input.value = ${JSON.stringify(message)};
    input.dispatchEvent(new Event('input', {bubbles:true}));
    document.querySelector('.dm-input [data-dm-send]').click();
  })()`);
  const sent = await until(() => evaluate(`window.omexiApi.getChannelMessages(${group.channel_id}).then((result) => result.messages.find((entry) => entry.body === ${JSON.stringify(message)}))`), 'group message persisted in the correct conversation');
  const messageSelector = `.dm-message-line[data-message-id="message:${sent.id}"]`;
  await until(() => queryCount(`${messageSelector} .dm-message-actions`), 'sent group message actions');
  await click(`${messageSelector} .dm-message-actions`);
  await click('.dm-message-action-panel [data-action="delete"]');
  await until(() => evaluate(`window.omexiApi.getChannelMessages(${group.channel_id}).then((result) => result.messages.every((entry) => entry.id !== ${sent.id}))`), 'deleted group message is gone from history');
  await until(async () => !(await queryCount(messageSelector)), 'deleted group message disappears from the chat');
  console.log('PASS: group chat background, send and persistent delete');

  await click('[data-groups-back]');
  const cachedGroups = await until(() => evaluate(`window.omexiGroupMemberships.read(${identity.id}).then((groups) =>
    groups?.some((entry) => entry.id === ${group.id}) && groups)`), 'account-scoped group memberships saved locally');
  assert.equal(cachedGroups.length, 2);
  assert.ok(cachedGroups.every((entry) => !Object.hasOwn(entry, 'invite_code')), 'invites are left out of the saved snapshot');
  assert.ok(cachedGroups.every((entry) => !Object.hasOwn(entry, 'is_owner')), 'cached data cannot grant management controls');
  assert.equal(await evaluate(`window.omexiGroupMemberships.read(${identity.id + 1})`), null, 'another account has its own cache');
  let groupRequests = 0;
  let releaseGroupRequest;
  const network = chat.session.webRequest;
  network.onBeforeRequest({ urls: [`${url}/api/groups`] }, (details, callback) => {
    if (details.method !== 'GET') {
      callback({});
      return;
    }
    groupRequests += 1;
    releaseGroupRequest = () => callback({});
  });
  try {
    await chat.loadURL(`${url}/home.html?view=dm`);
    await until(() => evaluate(`Boolean(document.querySelector('[data-dm-focus="groups"]') && window.omexiApi)`), 'reloaded application before opening cached groups');
    await click('[data-dm-focus="groups"]');
    await until(() => releaseGroupRequest, 'background group list request');
    const card = JSON.stringify(cardSelector(group.id));
    await until(() => evaluate(`Boolean(document.querySelector(${card}))`), 'cached group visible before server responds');
    assert.equal(await evaluate(`document.querySelector('[data-groups-loading]').hidden`), true, 'cached groups stay usable while refreshing');
    assert.equal(await evaluate(`document.querySelector(${card}).dataset.groupInvite`), '');
    assert.equal(await queryCount(`${cardSelector(group.id)} [data-group-card-settings]`), 0);
    releaseGroupRequest();
    releaseGroupRequest = null;
    await until(() => evaluate(`document.querySelector(${card})?.dataset.groupInvite`), 'fresh membership details replace the cached snapshot');
    await click('[data-dm-focus="groups"]');
    await delay(180);
    assert.equal(groupRequests, 1, 'reopening a fresh group list does not fetch it again');
  } finally {
    releaseGroupRequest?.();
    network.onBeforeRequest(null);
  }
  console.log('PASS: cached memberships render before refresh and are scoped to the signed-in account');

  const inviteCode = (await byId(group.id)).invite_code;
  const originalCopy = 'A message from the group owner.';
  const filler = Array.from({ length: 42 }, (_, index) => `History line ${index + 1}`).join('\n');
  const ownerLogin = await fetch(`${url}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      username: account.username, discriminator: account.discriminator, password: account.password
    })
  });
  assert.equal(ownerLogin.status, 200, 'create an independent owner session for live avatar updates');
  const ownerCookie = ownerLogin.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ');
  const uploadOwnerImage = async (kind, dataUrl, crop) => {
    const [prefix, bytes] = dataUrl.split(',', 2);
    const response = await fetch(`${url}/api/me/profile-images/${kind}`, {
      method: 'PUT', headers: {
        Cookie: ownerCookie, 'Content-Type': prefix.slice('data:'.length, -';base64'.length),
        'x-omexi-image-crop': JSON.stringify(crop)
      },
      body: Buffer.from(bytes, 'base64')
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const profilePng = (width, height, color) => evaluate(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = ${width};
    canvas.height = ${height};
    const context = canvas.getContext('2d');
    context.fillStyle = ${JSON.stringify(color)};
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  })()`);
  const bannerCrop = { x: .125, y: .125, w: .75, h: .75 };
  await uploadOwnerImage('avatar', await profilePng(24, 24, '#af5137'), { x: 0, y: 0, w: 1, h: 1, radius: 18 });
  await uploadOwnerImage('banner', await profilePng(160, 40, '#2c7587'), bannerCrop);
  const original = await evaluate(`(async () => {
    const channel = ${group.channel_id};
    await window.omexiApi.sendChannelMessage(channel, { body: ${JSON.stringify(filler)} });
    return (await window.omexiApi.sendChannelMessage(channel, { body: ${JSON.stringify(originalCopy)} })).message;
  })()`);
  const memberAccount = {
    username: 'member' + randomBytes(4).toString('hex'), discriminator: '0000',
    email: `member-${randomBytes(4).toString('hex')}@example.test`, password: randomBytes(20).toString('hex')
  };
  assert.equal((await request(`${url}/api/register`, 'POST', memberAccount)).status, 200, 'register an isolated member account');
  const secondGroup = await evaluate(`(async () => {
    const api = window.omexiApi;
    await api.logout();
    await api.login(${JSON.stringify(memberAccount)});
    await api.joinGroup({ invite_code: ${JSON.stringify(inviteCode)} });
    return (await api.createGroup({ name: 'Member-owned group' })).group;
  })()`);
  await chat.loadURL(`${url}/home.html?view=dm`);
  await until(() => evaluate(`Boolean(document.querySelector('[data-dm-focus="groups"]') && window.omexiApi)`), 'member home');
  await click('[data-dm-focus="groups"]');
  await until(() => queryCount(`${cardSelector(secondGroup.id)} [data-group-card-settings]`), 'member can manage their own group');
  assert.equal(await queryCount(cardSelector(group.id)), 1, 'the joined group is visible');
  assert.equal(await queryCount(`${cardSelector(group.id)} [data-group-card-settings]`), 0, 'joined group has no management action');
  await click(`${cardSelector(group.id)} [data-group-card-enter]`);
  await until(() => evaluate(`document.querySelector('.dm-panel').classList.contains('is-groups-chat')`), 'member opens the joined group chat');
  assert.equal(await evaluate(`document.querySelector('[data-groups-settings]').getClientRects().length`), 0, 'joined chat has no settings button');
  await click('[data-groups-settings]');
  assert.equal(await modalOpen('[data-group-settings-modal]'), false, 'direct invocation still cannot open management');
  console.log('PASS: the same account can manage its own group and chat in a joined group without management access');

  const originalRow = `.dm-message-line[data-message-id="message:${original.id}"]`;
  const action = (name) => `#message-actions [data-action="${name}"]`;
  await until(() => queryCount(`${originalRow} .dm-message-actions`), 'incoming group message actions');
  const ownerTile = `.groups-member[data-profile-id="${identity.id}"]`;
  const memberPreview = '[data-group-member-profile]';
  const previewAvatar = `${memberPreview} [data-profile-image="avatar"]`;
  const previewBanner = `${memberPreview} [data-profile-image="banner"]`;
  const previewOpen = () => evaluate(`!document.querySelector(${JSON.stringify(memberPreview)}).hidden`);
  const profileAvatar = '.profile-modal .profile-modal-avatar';
  const profileBanner = '.profile-modal .profile-modal-banner';
  const imagePaint = (selector) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    return element ? getComputedStyle(element).backgroundImage : '';
  })()`);
  const peerProfileUrl = `/api/users/${identity.id}/profile-images`;
  await until(async () => (await imagePaint(`${ownerTile} .groups-member-avatar`)).includes(`${peerProfileUrl}/avatar`),
    'the group roster paints the peer avatar');
  assert.equal(await queryCount(`${ownerTile} [data-profile-media="banner"]`), 0);
  await click(ownerTile);
  await until(async () => (await previewOpen()) &&
    (await imagePaint(previewAvatar)).includes(`${peerProfileUrl}/avatar`) &&
    (await imagePaint(previewBanner)).includes(`${peerProfileUrl}/banner`),
  'a member click opens the side profile with both saved images');
  assert.equal(await modalOpen('[data-profile-modal]'), false);
  await click(`${memberPreview} [data-group-member-profile-expand]`);
  await until(async () => (await modalOpen('[data-profile-modal]')) &&
    (await imagePaint(profileAvatar)).includes(`${peerProfileUrl}/avatar`) &&
    (await imagePaint(profileBanner)).includes(`${peerProfileUrl}/banner`),
  'the expanded member profile shows both saved images');
  assert.equal(await evaluate(`document.querySelector('[data-profile-message]').hidden`), false, 'a peer full profile offers Message');
  assert.equal(await previewOpen(), false);
  await click('[data-profile-close]');
  const viewerId = await evaluate('window.omexiApi.me().then(({user}) => user.id)');
  await click(`.groups-member[data-profile-id="${viewerId}"]`);
  assert.equal(await previewOpen(), true);
  assert.ok(!(await imagePaint(previewAvatar)).includes(peerProfileUrl) && !(await imagePaint(previewBanner)).includes(peerProfileUrl),
    'opening a different account restores its own image placeholders');
  await click(`${memberPreview} [data-group-member-profile-close]`);
  assert.equal(await previewOpen(), false);
  const avatarCheck = (selector, expression) => evaluate(`(() => {
    const avatar = document.querySelector(${JSON.stringify(selector)})?.closest('.dm-message-group')
      .querySelector('.dm-message-avatar .dm-user-avatar-mini');
    return avatar ? (${expression}) : null;
  })()`);
  await avatarCheck(originalRow, "avatar.scrollIntoView({ block: 'center' })");
  await until(() => avatarCheck(originalRow, `getComputedStyle(avatar).backgroundImage.includes(${JSON.stringify(original.avatar.url)})`),
    'the viewer sees the owner’s saved avatar');
  assert.equal(await avatarCheck(originalRow, 'getComputedStyle(avatar).borderRadius'), '18%');
  assert.equal(await avatarCheck(originalRow, `(() => {
    const image = new Image();
    image.src = ${JSON.stringify(original.avatar.url)};
    return image.decode().then(() => true, () => false);
  })()`), true, 'the peer avatar image really loads');

  const rosterAvatar = await uploadOwnerImage('avatar', await profilePng(24, 24, '#388675'), { x: 0, y: 0, w: 1, h: 1, radius: 24 });
  const rosterBanner = await uploadOwnerImage('banner', await profilePng(160, 40, '#9e6b61'), bannerCrop);
  await evaluate(`document.querySelector(${JSON.stringify(ownerTile)}).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))`);
  await until(async () => (await imagePaint(`${ownerTile} .groups-member-avatar`)).includes(rosterAvatar.url.split('?')[1]),
    'hovering a member refreshes its avatar without reopening the group');
  await click(ownerTile);
  await until(async () => (await imagePaint(previewBanner)).includes(rosterBanner.url.split('?')[1]),
    'the compact profile shows the refreshed banner');
  await click(`${memberPreview} [data-group-member-profile-close]`);

  const nextAvatar = await uploadOwnerImage('avatar', animatedGif, { x: 0, y: 0, w: 1, h: 1, radius: 36 });
  const nextBanner = await uploadOwnerImage('banner', await profilePng(160, 40, '#6e729a'), bannerCrop);
  assert.equal(await avatarCheck(originalRow, `getComputedStyle(avatar).backgroundImage.includes(${JSON.stringify(original.avatar.url)})`), true,
    'updating a profile does not repaint messages already open for a peer');
  await evaluate(`document.querySelector(${JSON.stringify(originalRow)}).closest('.dm-message-group').querySelector('.dm-name-trigger').click()`);
  await until(async () => (await imagePaint(profileAvatar)).includes(nextAvatar.url.split('?')[1]) &&
    (await imagePaint(profileBanner)).includes(nextBanner.url.split('?')[1]),
    'opening an expanded profile from a message picks up freshly saved media');
  await click('[data-profile-close]');
  console.log('PASS: the member list shows saved avatars and profile cards show saved banners');
  const newMessage = await fetch(`${url}/api/channels/${group.channel_id}/messages`, {
    method: 'POST', headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: 'Same sender, newly saved avatar' })
  });
  assert.equal(newMessage.status, 200);
  const { message: avatarMessage } = await newMessage.json();
  const avatarMessageRow = `.dm-message-line[data-message-id="message:${avatarMessage.id}"]`;
  assert.notEqual(avatarMessage.avatar.revision, original.avatar.revision);
  await until(() => avatarCheck(avatarMessageRow, "avatar.style.getPropertyValue('--peer-avatar-frame').includes('blob:')"),
    'new incoming GIF avatar has a still frame');
  assert.equal(await avatarCheck(avatarMessageRow, 'getComputedStyle(avatar).borderRadius'), '36%');
  assert.equal(await avatarCheck(avatarMessageRow, `!avatar.closest('.dm-message-group').querySelector(${JSON.stringify(originalRow)})`), true,
    'an updated avatar starts a separate cluster for the same sender');
  await avatarCheck(originalRow, "avatar.scrollIntoView({ block: 'center' })");
  await until(() => avatarCheck(originalRow, `getComputedStyle(avatar).backgroundImage.includes(${JSON.stringify(original.avatar.url)})`),
    'the preceding cluster keeps its original avatar after new messages arrive');
  assert.equal(await avatarCheck(originalRow, `(() => {
    const image = new Image();
    image.src = ${JSON.stringify(original.avatar.url)};
    return image.decode().then(() => true, () => false);
  })()`), true, 'the previous avatar stays available from the viewer cache');
  console.log('PASS: incoming avatars preserve old revisions and show a changed avatar on newer messages');
  await evaluate(`(() => {
    navigator.clipboard.writeText = async (value) => { window.testCopied = value; };
  })()`);
  for (const [name, expected] of [['copy-text', originalCopy], ['copy-id', String(original.id)], ['copy-author-id', String(identity.id)]]) {
    await click(`${originalRow} .dm-message-actions`);
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(action('delete'))}).hidden`), true, 'an incoming message cannot be deleted');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(action('edit'))}).hidden`), true, 'an incoming message cannot be edited');
    await click(action(name));
    assert.equal(await evaluate('window.testCopied'), expected);
  }
  await click(`${originalRow} .dm-message-actions`);
  await click(action('reply'));
  assert.equal(await evaluate(`document.querySelector('[data-chat-reply-excerpt]').textContent`), originalCopy);
  await until(() => evaluate(`document.querySelector('.dm-panel').getAnimations().length === 0`), 'group chat panes finish resizing');
  const composerReplyBounds = () => evaluate(`Array.from(document.querySelectorAll('.dm-composer-reply'),
    (item) => item.getBoundingClientRect().toJSON())`);
  const [firstReply] = await composerReplyBounds();
  const additionalTargets = await evaluate(`(async () => {
    const targets = [];
    for (let index = 1; index <= 4; index++) {
      const { message } = await window.omexiApi.sendChannelMessage(${group.channel_id}, { body: 'Additional reply target ' + index });
      targets.push(message.id);
    }
    return targets;
  })()`);
  const rowFor = (id) => `[data-message-id="message:${id}"]`;
  const selectReply = async (id) => {
    const selector = `${rowFor(id)} .dm-message-actions`;
    await until(() => queryCount(selector), 'reply target appears in chat');
    await click(selector);
    await click(action('reply'));
  };
  await selectReply(original.id);
  assert.equal(await queryCount('.dm-composer-reply'), 1, 'selecting the same target twice does not duplicate a reply');
  for (const id of additionalTargets) await selectReply(id);
  assert.equal(await queryCount('.dm-composer-reply'), 4, 'the fifth target is refused');
  const replies = await composerReplyBounds();
  assert.ok(replies.every((item, index) => Math.abs(item.width - firstReply.width) < 1 && item.top === replies[0].top &&
    (index === 0 || item.left >= replies[index - 1].right)),
  `the four composer replies sit side by side at their original width (${firstReply.width} then ${JSON.stringify(replies)})`);
  await click(`[data-chat-reply-cancel="message:${additionalTargets[0]}"]`);
  assert.equal(await queryCount('.dm-composer-reply'), 3, 'removing one reply keeps the other three');
  await selectReply(additionalTargets[3]);
  const replyCopy = 'Reply from the second account.';
  await evaluate(`(() => {
    const input = document.querySelector('.dm-input textarea');
    input.value = ${JSON.stringify(replyCopy)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-dm-send]').click();
  })()`);
  const reply = await until(() => evaluate(`window.omexiApi.getChannelMessages(${group.channel_id}).then(({messages}) =>
    messages.find((entry) => entry.body === ${JSON.stringify(replyCopy)}) )`), 'stored group reply');
  assert.equal(reply.reply_to_id, original.id);
  assert.equal(reply.reply_to.body, originalCopy);
  assert.deepEqual(reply.reply_to_ids, [original.id, ...additionalTargets.slice(1)]);
  assert.equal(reply.replies.length, 4);
  await until(() => queryCount(`${rowFor(reply.id)} [data-message-reply]:nth-child(4)`), 'four sent reply references');
  assert.ok(await evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(rowFor(reply.id))});
    const dots = row.querySelector('.dm-message-actions').getBoundingClientRect();
    const quotes = Array.from(row.querySelectorAll('[data-message-reply]'), (item) => item.getBoundingClientRect());
    return quotes.every((quote, index) => quote.top === quotes[0].top && quote.bottom <= dots.top &&
      (index === 0 || quote.left >= quotes[index - 1].right));
  })()`), 'sent reply references stay in one row above the message options');
  await until(() => evaluate(`document.querySelector('.dm-thread [data-message-reply] .dm-reply-excerpt')?.textContent === ${JSON.stringify(originalCopy)}`), 'reply reference displays in chat');
  const latest = await evaluate(`(async () => {
    const channel = ${group.channel_id};
    await window.omexiApi.sendChannelMessage(channel, { body: ${JSON.stringify(filler)} });
    const target = (await window.omexiApi.sendChannelMessage(channel, { body: 'Latest original' })).message;
    const reply = (await window.omexiApi.sendChannelMessage(channel, { body: 'Reply to the latest original', reply_to_id: target.id })).message;
    return { target: target.id, reply: reply.id };
  })()`);
  const { request: pendingFriend } = await evaluate(`window.omexiApi.createFriendRequest(${JSON.stringify({
    username: account.username, discriminator: account.discriminator
  })})`);
  const acceptance = await fetch(`${url}/api/friends/requests/${pendingFriend.id}/accept`, {
    method: 'POST', headers: { Cookie: ownerCookie }
  });
  assert.equal(acceptance.status, 200, 'connect the viewer to the owner for the DM navigation check');
  await chat.loadURL(`${url}/home.html?view=dm`);
  await until(() => evaluate(`Boolean(document.querySelector('[data-dm-focus="groups"]') && window.omexiApi)`), 'reloaded member home');
  if (!(await evaluate(`document.querySelector('.dm-panel').classList.contains('is-groups-chat')`))) {
    await click('[data-dm-focus="groups"]');
    await until(() => queryCount(`${cardSelector(group.id)} [data-group-card-enter]`), 'reloaded joined group');
    await click(`${cardSelector(group.id)} [data-group-card-enter]`);
  }
  await until(() => evaluate(`document.querySelector('.dm-thread [data-message-reply] .dm-reply-excerpt')?.textContent === ${JSON.stringify(originalCopy)}`), 'reply reference survives reload');
  await until(() => avatarCheck(originalRow, `(() => {
    avatar.scrollIntoView({ block: 'center' });
    return avatar.style.getPropertyValue('--peer-avatar-frame').includes('blob:') &&
      avatar.style.getPropertyValue('--peer-avatar-image').includes(${JSON.stringify(avatarMessage.avatar.url)});
  })()`), 'reloading the conversation applies the latest avatar to earlier messages');
  const jump = (replyId, targetId, atBottom = false) => evaluate(`(() => {
    const thread = document.querySelector('.dm-thread');
    const reply = thread.querySelector('[data-message-id="message:${replyId}"]');
    const link = reply.querySelector('[data-reply-target="message:${targetId}"]');
    const original = thread.querySelector('[data-message-id="message:${targetId}"]');
    const cluster = reply.closest('.dm-message-stack');
    const inMessage = reply.contains(link) && reply.contains(reply.querySelector('.dm-text')) &&
      cluster.querySelectorAll('.dm-message-line').length > 1;
    if (${atBottom}) thread.scrollTop = thread.scrollHeight;
    else link.scrollIntoView({ block: 'nearest' });
    const before = thread.scrollTop;
    link.click();
    const viewport = thread.getBoundingClientRect();
    const bounds = original.getBoundingClientRect();
    return {
      inMessage,
      focused: document.activeElement === original,
      flashing: original.getAnimations().some((animation) => animation.playState === 'running'),
      top: thread.scrollTop,
      before,
      max: thread.scrollHeight - thread.clientHeight,
      centerDistance: Math.abs(bounds.top + bounds.height / 2 - viewport.top - thread.clientTop - thread.clientHeight / 2)
    };
  })()`);
  const centered = await jump(reply.id, original.id);
  assert.ok(centered.inMessage && centered.focused && centered.flashing, 'the quote belongs to its own clustered row and highlights the original');
  assert.ok(centered.centerDistance <= 2 && centered.top > 0 && centered.top < centered.max, 'older reply targets center within the thread');
  assert.ok((await jump(reply.id, additionalTargets[2])).focused, 'each quote jumps to its own message');
  await capture('group-message-reply.png', true);
  const clamped = await jump(latest.reply, latest.target, true);
  assert.ok(clamped.inMessage && clamped.focused && clamped.flashing, 'recent originals still receive focus and the fade');
  assert.ok(Math.abs(clamped.top - clamped.before) <= 1 && Math.abs(clamped.top - clamped.max) <= 1, 'clicking a recent reply at the bottom does not add empty space');
  console.log('PASS: incoming message copy actions and up to four independently linked group replies');

  const ownerDm = `[data-dm-user-button][data-username="${account.username}"]`;
  const rightClick = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 180 }))`);
  await rightClick(originalRow + ' .dm-text');
  assert.equal(await evaluate(`document.querySelector('#message-actions [data-action="reply"]').hidden`), false);
  assert.equal(await evaluate(`document.querySelector('#message-actions [data-action="personalise"]').hidden`), true,
    'incoming messages show action permissions without Personalise');
  const ownerAuthor = `.dm-message-group[data-profile-user-id="${identity.id}"]`;
  for (const target of ['.dm-name-trigger', '.dm-message-avatar']) {
    await rightClick(`${ownerAuthor} ${target}`);
    assert.equal(await evaluate(`document.querySelector('#message-actions [data-action="direct-message"]').hidden`), false);
  }
  assert.equal(await queryCount('.dm-nav [data-dm-focus="groups"].is-active'), 1);
  await rightClick(ownerTile);
  assert.equal(await evaluate(`document.querySelector('#message-actions [data-action="direct-message"]').hidden`), false);
  await click(action('direct-message'));
  await until(() => queryCount(`${ownerDm}.is-active`), 'the selected contact is marked active');
  assert.equal(await queryCount('.dm-nav [data-dm-focus="groups"].is-active'), 0, 'opening a DM clears the Groups highlight');

  const historyText = "This DM survives closing the conversation.";
  await evaluate(`(() => {
    const composer = document.querySelector('.dm-input textarea');
    composer.value = ${JSON.stringify(historyText)};
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-dm-send]').click();
  })()`);
  const preserved = () => evaluate(`[...document.querySelectorAll('.dm-thread .dm-text')].some(
    (message) => message.textContent === ${JSON.stringify(historyText)})`);
  await until(preserved, 'new conversation message');
  const closeOwnerDm = `${ownerDm} + [data-dm-close]`;
  await evaluate(`document.querySelector(${JSON.stringify(closeOwnerDm)}).focus()`);
  await click(closeOwnerDm);
  await until(async () => !(await queryCount(ownerDm)), 'closed conversation is removed from the sidebar');
  await until(() => queryCount('.dm-panel.is-friends'), 'closing the active DM opens Friends');
  assert.equal(await queryCount('[data-toast].is-error.is-visible'), 0, 'closing a DM does not show an error');
  assert.equal(await evaluate(`document.activeElement?.getAttribute('data-dm-focus')`), 'friends');
  await click('[data-friends-tab="all"]');
  const friendHandle = `[data-friend-handle="${account.username}#${account.discriminator}"] [data-friend-profile]`;
  await click(`[data-friends-panel-view="all"] ${friendHandle}`);
  await until(() => modalOpen('[data-profile-modal]'), 'friends list opens the full profile');
  await click('[data-profile-message]');
  await until(() => queryCount(`${ownerDm}.is-active`), 'Message reopens the conversation from the full profile');
  await until(preserved, 'reopened conversation preserves the original chat');

  assert.deepEqual(rendererErrors, [], 'Unexpected renderer JavaScript or resource errors');
  console.log(`PASS: no unexpected renderer errors (${expectedNetworkErrors.length} expected signed-out network errors)`);
  await finish(0);
}

void run().catch((error) => finish(1, error));

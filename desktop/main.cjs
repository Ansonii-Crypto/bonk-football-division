const { app, BrowserWindow, WebContentsView, Menu, Tray, dialog, ipcMain, nativeImage, screen, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { normalizeServerUrl, isServerNavigation, isExternalLink, readConfig, writeConfig } = require('./config.cjs');

const HEADER_HEIGHT = 44;
const shellFile = path.join(__dirname, 'ui', 'index.html');
const shellUrl = pathToFileURL(shellFile).href;
let window;
let chatView;
let tray;
let quitting = false;
let config;
let state;
let connectionId = 0;
let failureTimer;
let externalPromptOpen = false;
let chatReady = false;

app.setName('Omexi');
app.setAppUserModelId('com.omexi.desktop');

function sendState(changes = {}) {
  state = { ...state, ...changes };
  if (window && !window.isDestroyed()) {
    window.webContents.send('desktop:state-changed', state);
  }
}

function layoutChat() {
  if (!window || window.isDestroyed() || !chatView) return;
  const { width, height } = window.getContentBounds();
  chatView.setBounds({ x: 0, y: HEADER_HEIGHT, width, height: Math.max(0, height - HEADER_HEIGHT) });
}

function hideChat() {
  if (chatView && window && !window.isDestroyed()) window.contentView.removeChildView(chatView);
}

function showChat() {
  if (!chatView || chatView.webContents.isDestroyed()) return;
  window.contentView.addChildView(chatView);
  layoutChat();
  chatView.webContents.focus();
}

function openConnection() {
  if (state.status === 'settings' && chatReady && chatView && !chatView.webContents.isDestroyed()) {
    showChat();
    sendState({ status: 'connected', error: '' });
  } else {
    hideChat();
    sendState({ status: 'settings', error: '' });
    window.webContents.focus();
  }
}

function saveConfig() {
  try { writeConfig(app.getPath('userData'), config); }
  catch (error) { console.error('Could not save desktop preferences:', error.message); }
}

async function openExternal(value) {
  if (!isExternalLink(value) || externalPromptOpen || !window || window.isDestroyed()) return;
  externalPromptOpen = true;
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: 'question', title: 'Open external link?',
      message: 'Open this link in your default application?', detail: value.slice(0, 2048),
      buttons: ['Cancel', 'Open link'], defaultId: 0, cancelId: 0, noLink: true
    });
    if (response === 1) await shell.openExternal(value);
  } catch (error) { console.error('Could not open link:', error.message); }
  finally { externalPromptOpen = false; }
}

function connectionFailed(id, message) {
  if (id !== connectionId || !window || window.isDestroyed()) return;
  chatReady = false;
  clearTimeout(failureTimer);
  hideChat();
  sendState({ status: 'disconnected', error: message });
}

function connect(value) {
  let serverUrl;
  try { serverUrl = normalizeServerUrl(value); }
  catch (error) { return { ok: false, error: error.message }; }
  const id = ++connectionId;
  chatReady = false;
  clearTimeout(failureTimer);
  hideChat();
  if (chatView && !chatView.webContents.isDestroyed()) chatView.webContents.close();
  sendState({ url: serverUrl, status: 'connecting', error: '' });
  const partition = `persist:omexi-${createHash('sha256').update(serverUrl).digest('hex').slice(0, 24)}`;
  chatView = new WebContentsView({
    webPreferences: {
      partition, nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
      backgroundThrottling: false
    }
  });
  const contents = chatView.webContents;
  let loadFailed = false;
  let navigationId = 0;
  chatView.setBackgroundColor('#f8f5ef');
  contents.session.setPermissionRequestHandler((sender, permission, callback, details) => {
    callback(sender === contents && permission === 'clipboard-sanitized-write' &&
      isServerNavigation(details.requestingUrl || contents.getURL(), serverUrl));
  });
  contents.session.setPermissionCheckHandler((sender, permission, requestingOrigin) => {
    return sender === contents && permission === 'clipboard-sanitized-write' && isServerNavigation(requestingOrigin, serverUrl);
  });
  contents.setWindowOpenHandler(({ url }) => {
    void openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) {
      navigationId += 1;
      loadFailed = false;
    }
  });
  contents.on('will-navigate', (event, url) => {
    if (!isServerNavigation(url, serverUrl)) {
      event.preventDefault();
      void openExternal(url);
    }
  });
  contents.on('will-redirect', (event, url) => {
    if (!isServerNavigation(url, serverUrl)) {
      event.preventDefault();
      connectionFailed(id, 'The server redirected outside its address. Check the server address and try again.');
    }
  });
  contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      loadFailed = true;
      connectionFailed(id, 'Cannot reach your Omexi server. Make sure it is running, then try again.');
    }
  });
  contents.on('render-process-gone', () => {
    connectionFailed(id, 'The chat window stopped responding. Reconnect to continue.');
  });
  contents.on('did-finish-load', async () => {
    if (id !== connectionId || loadFailed || !isServerNavigation(contents.getURL(), serverUrl)) return;
    const loadedNavigation = navigationId;
    // A hosting placeholder can return a successful response without serving the app.
    const isOmexi = await contents.executeJavaScript('typeof window.omexiApi?.me === "function"').catch(() => false);
    if (id !== connectionId || contents.isDestroyed() || loadFailed || navigationId !== loadedNavigation) return;
    if (!isOmexi) {
      connectionFailed(id, 'This address did not load Omexi. Check that the address points to a running Omexi site.');
      return;
    }
    clearTimeout(failureTimer);
    if (!chatReady) {
      config.url = serverUrl;
      saveConfig();
    }
    chatReady = true;
    if (state.status !== 'settings' && state.status !== 'connected') {
      showChat();
      sendState({ status: 'connected', error: '' });
    }
  });
  failureTimer = setTimeout(() => {
    loadFailed = true;
    connectionFailed(id, 'The server is taking too long to respond. Check the address and try again.');
    if (!contents.isDestroyed()) contents.stop();
  }, 15000);
  void contents.loadURL(`${serverUrl}/home.html`).catch((error) => {
    if (error.code !== 'ERR_ABORTED' && error.errno !== -3) {
      loadFailed = true;
      connectionFailed(id, 'Cannot reach your Omexi server. Make sure it is running, then try again.');
    }
  });
  return { ok: true };
}

function restoreWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function validShellSender(event) {
  return window && !window.isDestroyed() && event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === shellUrl;
}

function registerIpc() {
  const handle = (name, callback) => ipcMain.handle(name, (event, ...args) => {
    if (!validShellSender(event)) throw new Error('Untrusted desktop request');
    return callback(...args);
  });
  handle('desktop:state', () => state);
  handle('desktop:connect', connect);
  handle('desktop:connection', openConnection);
}

function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Omexi', submenu: [
      { label: 'Connection settings', accelerator: 'CmdOrCtrl+,', click: openConnection },
      { type: 'separator' }, { label: 'Quit Omexi', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() }
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [
      { label: 'Reload chat', accelerator: 'CmdOrCtrl+R', click: () => {
        if (chatView && !chatView.webContents.isDestroyed()) chatView.webContents.reload();
      } },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' },
      ...(!app.isPackaged ? [{ label: 'Chat developer tools', accelerator: 'CmdOrCtrl+Shift+I', click: () => {
        chatView?.webContents.openDevTools({ mode: 'detach' });
      } }] : [])
    ] }
  ]));
}

function createWindow() {
  let bounds = config.bounds || { width: 1360, height: 900 };
  if (Number.isInteger(bounds.x) && !screen.getAllDisplays().some(({ workArea }) =>
    bounds.x + bounds.width > workArea.x + 80 && bounds.x < workArea.x + workArea.width - 80 &&
    bounds.y + bounds.height > workArea.y + 80 && bounds.y < workArea.y + workArea.height - 80)) {
    const { x, y, ...size } = bounds;
    bounds = size;
  }
  window = new BrowserWindow({
    ...bounds, minWidth: 960, minHeight: 640, show: true, title: 'Omexi',
    icon: path.join(__dirname, 'assets', 'omexi.png'), backgroundColor: '#f8f5ef',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#f8f5ef', symbolColor: '#1b1c1f', height: HEADER_HEIGHT },
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false,
      contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false
    }
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('resize', layoutChat);
  window.on('close', (event) => {
    config.bounds = window.getNormalBounds();
    config.maximized = window.isMaximized();
    saveConfig();
    if (!quitting && tray) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on('closed', () => {
    clearTimeout(failureTimer);
    if (chatView && !chatView.webContents.isDestroyed()) chatView.webContents.close();
    chatView = undefined;
    window = undefined;
  });
  if (config.maximized) window.maximize();
  window.webContents.once('did-finish-load', () => connect(state.url));
  void window.loadFile(shellFile).catch((error) => {
    dialog.showErrorBox('Omexi could not open its window', error.message);
    app.quit();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', restoreWindow);
  app.whenReady().then(() => {
    config = readConfig(app.getPath('userData'));
    let url = config.url;
    if (process.env.OMEXI_SERVER_URL) {
      try { url = normalizeServerUrl(process.env.OMEXI_SERVER_URL); }
      catch (error) { console.error(error.message); }
    }
    state = { url, status: 'connecting', error: '', version: app.getVersion() };
    registerIpc();
    installMenu();
    createWindow();
    try {
      const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'omexi.png')).resize({ width: 20, height: 20 });
      tray = new Tray(icon);
      tray.setToolTip('Omexi — close to tray; use Quit to exit');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Omexi', click: restoreWindow },
        { label: 'Connection settings', click: () => { restoreWindow(); openConnection(); } },
        { type: 'separator' }, { label: 'Quit Omexi', click: () => app.quit() }
      ]));
      tray.on('double-click', restoreWindow);
    } catch (error) { console.error('System tray unavailable:', error.message); }
  }).catch((error) => {
    dialog.showErrorBox('Omexi could not start', error.message);
    app.quit();
  });
  app.on('activate', restoreWindow);
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { clearTimeout(failureTimer); tray?.destroy(); });
  app.on('window-all-closed', () => app.quit());
}

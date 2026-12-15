const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const flushPromises = async () => {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
};

function createHarness(html) {
  const start = html.indexOf('        let socketReconnectTimer = null;');
  const end = html.indexOf('        const showEmptyDmState = () => {', start);
  assert.ok(start !== -1 && end > start, 'The actual frontend reconnect handlers must be present');
  const source = html.slice(start, end);
  const sockets = [];
  const timers = new Map();
  const events = new Map();
  const notifications = [];
  const requests = [];
  const friendRefreshes = [];
  const codeRefreshes = [];
  const dmRefreshes = [];
  let timerId = 0;
  let failConstructor = false;
  const navigator = { onLine: true };

  class MockSocket {
    constructor(url) {
      if (failConstructor) throw new Error('Network unavailable');
      this.url = url;
      this.readyState = 0;
      this.handlers = new Map();
      this.sent = [];
      sockets.push(this);
    }
    addEventListener(name, listener) {
      const listeners = this.handlers.get(name) || [];
      listeners.push(listener);
      this.handlers.set(name, listeners);
    }
    emit(name, event = {}) {
      if (name === 'open') this.readyState = 1;
      if (name === 'close') this.readyState = 3;
      for (const listener of this.handlers.get(name) || []) listener(event);
    }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.emit('close'); }
  }

  const api = {
    getChannelMessages: (channelId) => new Promise((resolve, reject) => {
      requests.push({ channelId, resolve, reject });
    })
  };
  const window = {
    dispatchEvent(event) { notifications.push(event); },
    WebSocket: MockSocket,
    location: { protocol: 'https:', host: 'omexi.test' },
    addEventListener: (name, listener) => {
      const listeners = events.get(name) || [];
      listeners.push(listener);
      events.set(name, listeners);
    }
  };
  const math = Object.create(Math);
  math.random = () => 0.5;
  const control = new Function('window', 'navigator', 'WebSocket', 'api', 'setTimeout',
    'clearTimeout', 'renderMessages', 'loadFriendRequestState', 'loadDmConversations', 'friendCode', 'Math', `
      let socket = null, subscribedChannelId = null, pendingChannelId = null;
      let currentChannelId = 42;
      let permissionRevision = 0;
      const canChat = () => true;
      let currentFocus = "";
      const NOTES_KEY = "notes";
      let currentMessages = [{ id: 1, channel_id: 42, body: 'old' }];
      const removeVisibleMessage = (uid) => {
        currentMessages = currentMessages.filter((item) => 'message:' + item.id !== uid);
      };
      const addMessage = (message) => {
        if (!currentMessages.some((item) => item.id === message.id)) currentMessages.push(message);
      };
      ${source}
      return {
        connectSocket,
        setChannel: (id) => { currentChannelId = id; },
        state: () => ({ socket, subscribedChannelId, currentMessages, socketStopped })
      };
    `)(window, navigator, MockSocket, api,
    (callback, delay) => {
      const id = ++timerId;
      timers.set(id, { callback, delay });
      return id;
    }, (id) => timers.delete(id), () => {}, () => friendRefreshes.push(true), () => dmRefreshes.push(true),
    { sync: () => codeRefreshes.push(true) }, math);

  return {
    control, sockets, timers, requests, friendRefreshes, codeRefreshes, dmRefreshes, navigator, notifications,
    event: (name) => { for (const listener of events.get(name) || []) listener(); },
    runTimer: () => {
      assert.equal(timers.size, 1);
      const [id, timer] = [...timers][0];
      timers.delete(id);
      timer.callback();
    },
    failConstructor: () => { failConstructor = true; }
  };
}

test('home.html: friend and DM state refresh on (re)connection and on their events', () => {
  const html = fs.readFileSync(path.join(root, 'frontend', 'home.html'), 'utf8');
  const harness = createHarness(html);
  harness.control.setChannel(null);
  harness.control.connectSocket();
  harness.sockets[0].emit('open');
  assert.equal(harness.friendRefreshes.length, 1);
  assert.equal(harness.codeRefreshes.length, 1);
  harness.sockets[0].emit('message', { data: JSON.stringify({ type: 'friend_code_changed' }) });
  assert.equal(harness.codeRefreshes.length, 2);
  assert.equal(harness.dmRefreshes.length, 1);
  harness.sockets[0].emit('message', { data: JSON.stringify({ type: 'friends_changed' }) });
  assert.equal(harness.friendRefreshes.length, 2);
  assert.equal(harness.dmRefreshes.length, 1);
  harness.sockets[0].emit('message', { data: JSON.stringify({ type: 'dm_list_changed' }) });
  assert.equal(harness.dmRefreshes.length, 2);
  harness.sockets[0].emit('close');
  harness.runTimer();
  harness.sockets[1].emit('open');
  assert.equal(harness.friendRefreshes.length, 3);
  assert.equal(harness.codeRefreshes.length, 3);
  assert.equal(harness.dmRefreshes.length, 3);
});

test('channel and overview changes reach the server view, including after reconnect', () => {
  const harness = createHarness(fs.readFileSync(path.join(root, 'frontend', 'home.html'), 'utf8'));
  harness.control.setChannel(null);
  harness.control.connectSocket();
  const socket = harness.sockets[0];
  socket.emit('open');
  for (const type of ['server_channels_changed', 'server_overview_changed']) {
    socket.emit('message', { data: JSON.stringify({ type, serverId: 12 }) });
  }
  socket.emit('close');
  harness.runTimer();
  harness.sockets[1].emit('open');
  assert.deepEqual(harness.notifications.map(event => [event.type, event.detail?.serverId]), [
    ['omexi:socket-open', undefined], ['omexi:server-channels-changed', 12],
    ['omexi:server-overview-changed', 12], ['omexi:socket-open', undefined]
  ]);
});

for (const file of ['home.html', 'dm.html']) {
  const html = fs.readFileSync(path.join(root, 'frontend', file), 'utf8');

  test(`${file}: all inline scripts parse`, () => {
    let count = 0;
    for (const [, source] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (source.trim()) {
        new vm.Script(source, { filename: file });
        count += 1;
      }
    }
    assert.ok(count > 0);
  });

  test(`${file}: resubscription catches up history without losing or duplicating live messages`, async () => {
    const h = createHarness(html);
    h.control.connectSocket();
    h.control.connectSocket();
    assert.equal(h.sockets.length, 1);
    const socket = h.sockets[0];
    assert.equal(socket.url, 'wss://omexi.test/ws');
    socket.emit('open');
    h.control.connectSocket();
    assert.equal(h.sockets.length, 1);
    assert.deepEqual(socket.sent, [{ type: 'subscribe', channelId: 42 }]);
    assert.equal(h.requests.length, 1);
    socket.emit('message', { data: JSON.stringify({ type: 'message', message: { id: 3, channel_id: 42 } }) });
    h.requests[0].resolve({ messages: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    await flushPromises();
    assert.deepEqual(h.control.state().currentMessages.map((message) => message.id), [1, 2, 3]);
    h.event('pagehide');
  });

  if (file === 'home.html') {
    test('a live message edit wins over older reconnect history and edit events', async () => {
      const h = createHarness(html);
      h.control.connectSocket();
      const socket = h.sockets[0];
      socket.emit('open');
      socket.emit('message', {
        data: JSON.stringify({ type: 'message_edited', message: { id: 1, channel_id: 42, body: 'latest edit', updated_at: 102 } })
      });
      h.requests[0].resolve({ messages: [{ id: 1, channel_id: 42, username: 'sender', body: 'older body', updated_at: 101 }] });
      await flushPromises();
      socket.emit('message', {
        data: JSON.stringify({ type: 'message_edited', message: { id: 1, channel_id: 42, body: 'older edit', updated_at: 101 } })
      });
      assert.deepEqual(h.control.state().currentMessages.map(({ body, username, updated_at }) => [body, username, updated_at]),
        [['latest edit', 'sender', 102]]);
      h.event('pagehide');
    });

    test('a message deleted during a reconnect is not restored by stale history', async () => {
      const h = createHarness(html);
      h.control.connectSocket();
      const socket = h.sockets[0];
      socket.emit('open');
      socket.emit('message', { data: JSON.stringify({ type: 'subscribed', channelId: 42 }) });
      assert.equal(h.requests.length, 2);
      socket.emit('message', {
        data: JSON.stringify({ type: 'message_deleted', channelId: 42, messageId: 1 })
      });
      h.requests[1].resolve({ messages: [{ id: 1 }, { id: 2 }] });
      h.requests[0].resolve({ messages: [{ id: 1 }] });
      await flushPromises();
      assert.deepEqual(h.control.state().currentMessages.map((message) => message.id), [2]);
      h.event('pagehide');
    });
  }

  test(`${file}: retry backoff is capped, has one timer, and resets after success`, () => {
    const h = createHarness(html);
    h.control.connectSocket();
    h.sockets[0].emit('close');
    h.sockets[0].emit('close');
    assert.equal(h.control.state().subscribedChannelId, null);
    for (const expected of [875, 1750, 3500, 7000, 14000, 26250, 26250]) {
      assert.equal(h.timers.size, 1);
      assert.equal([...h.timers.values()][0].delay, expected);
      h.runTimer();
      h.sockets.at(-1).emit('close');
    }
    h.event('online');
    assert.equal(h.timers.size, 0);
    const count = h.sockets.length;
    h.event('online');
    assert.equal(h.sockets.length, count);
    h.control.setChannel(null);
    h.sockets.at(-1).emit('open');
    h.sockets.at(-1).emit('close');
    assert.equal([...h.timers.values()][0].delay, 875);
    h.event('pagehide');
    assert.equal(h.timers.size, 0);
  });

  test(`${file}: offline pauses retries and online resumes without duplicates`, () => {
    const h = createHarness(html);
    h.control.connectSocket();
    h.navigator.onLine = false;
    h.sockets[0].emit('close');
    assert.equal(h.timers.size, 0);
    h.control.connectSocket();
    assert.equal(h.sockets.length, 1);
    h.navigator.onLine = true;
    h.event('online');
    h.event('online');
    assert.equal(h.sockets.length, 2);
    h.event('pagehide');
  });

  test(`${file}: stale sockets and resync requests cannot overwrite a new connection or channel`, async () => {
    const h = createHarness(html);
    h.control.connectSocket();
    const first = h.sockets[0];
    first.emit('open');
    const staleRequest = h.requests[0];
    first.emit('close');
    h.runTimer();
    const second = h.sockets[1];
    second.emit('open');
    first.emit('close');
    first.emit('message', { data: JSON.stringify({ type: 'message', message: { id: 99, channel_id: 42 } }) });
    assert.equal(h.control.state().socket, second);
    assert.equal(h.control.state().subscribedChannelId, 42);
    assert.equal(h.timers.size, 0);
    staleRequest.resolve({ messages: [{ id: 99 }] });
    await flushPromises();
    assert.deepEqual(h.control.state().currentMessages.map((message) => message.id), [1]);
    h.control.setChannel(43);
    h.requests[1].resolve({ messages: [{ id: 100 }] });
    await flushPromises();
    assert.deepEqual(h.control.state().currentMessages.map((message) => message.id), [1]);
    h.event('pagehide');
  });

  test(`${file}: pagehide stops the socket and pageshow restores it`, async () => {
    const h = createHarness(html);
    h.control.connectSocket();
    h.sockets[0].emit('open');
    h.event('pagehide');
    assert.equal(h.control.state().socketStopped, true);
    assert.equal(h.control.state().socket, null);
    assert.equal(h.sockets[0].readyState, 3);
    assert.equal(h.timers.size, 0);
    h.event('online');
    assert.equal(h.sockets.length, 1);
    h.requests[0].resolve({ messages: [{ id: 99 }] });
    await flushPromises();
    assert.deepEqual(h.control.state().currentMessages.map((message) => message.id), [1]);
    h.event('pageshow');
    assert.equal(h.sockets.length, 2);
    assert.equal(h.control.state().socketStopped, false);
    h.event('pagehide');
  });

  test(`${file}: resync errors preserve history and constructor errors schedule retry`, async () => {
    const h = createHarness(html);
    h.control.connectSocket();
    h.sockets[0].emit('open');
    h.requests[0].reject(new Error('Network changed'));
    await flushPromises();
    assert.deepEqual(h.control.state().currentMessages.map((message) => message.id), [1]);
    h.event('pagehide');
    const failing = createHarness(html);
    failing.failConstructor();
    failing.control.connectSocket();
    assert.equal(failing.timers.size, 1);
    failing.event('pagehide');
    assert.equal(failing.timers.size, 0);
  });

  test(`${file}: empty views do not resubscribe to a stale channel`, () => {
    const h = createHarness(html);
    h.control.setChannel(null);
    h.control.connectSocket();
    h.sockets[0].emit('open');
    assert.deepEqual(h.sockets[0].sent, []);
    assert.equal(h.requests.length, 0);
    h.event('pagehide');
  });
}

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { Database } = require("sqlite3");
const WebSocket = require("ws");

async function startFixture(t) {
    const serverRoot = path.resolve(__dirname, "..");
    const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "omexi-message-delete-"));
    const source = path.join(serverRoot, "src");
    let child;
    t.after(async () => {
        if (child && child.exitCode === null && child.signalCode === null) {
            const exited = once(child, "exit");
            child.kill();
            await exited;
        }
        await fs.rm(fixture, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    });
    const reservation = net.createServer();
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const { port } = reservation.address();
    await new Promise((resolve) => reservation.close(resolve));
    child = spawn(process.execPath, [path.join(source, "index.js")], {
        cwd: fixture,
        env: {
            ...process.env,
            OMEXI_DATA_DIR: fixture,
            PORT: String(port),
            NODE_ENV: "test",
            NODE_PATH: path.join(serverRoot, "node_modules"),
            SESSION_SECRET: randomBytes(32).toString("hex")
        },
        windowsHide: true
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    for (let attempt = 0; attempt < 150; attempt += 1) {
        if (output.includes(`Omexi server running on http://localhost:${port}`)) {
            return { url: `http://127.0.0.1:${port}`, databasePath: path.join(fixture, "omexi.db") };
        }
        if (child.exitCode !== null || child.signalCode !== null) break;
        await delay(50);
    }
    assert.fail(`Fixture server failed to start: ${output}`);
}

async function socketFor(t, url, cookie) {
    const ws = new WebSocket(url.replace(/^http/, "ws") + "/ws", { headers: { Cookie: cookie } });
    t.after(() => ws.terminate());
    await once(ws, "open", { signal: AbortSignal.timeout(5000) });
    const events = [];
    ws.on("message", (message) => events.push(JSON.parse(message)));
    return {
        events,
        async waitFor(predicate) {
            for (let attempt = 0; attempt < 100; attempt += 1) {
                const found = events.find(predicate);
                if (found) return found;
                await delay(25);
            }
            assert.fail("Expected a live event");
        },
        subscribe(channelId) { ws.send(JSON.stringify({ type: "subscribe", channelId })); }
    };
}

test("conversations preserve history and replies while only senders can delete", { timeout: 30000 }, async (t) => {
    const { url, databasePath } = await startFixture(t);
    async function request(endpoint, { method = "GET", data, cookie } = {}) {
        const response = await fetch(`${url}/api/${endpoint}`, {
            method,
            headers: { ...(data && { "Content-Type": "application/json" }), ...(cookie && { Cookie: cookie }) },
            body: data && JSON.stringify(data),
            signal: AbortSignal.timeout(5000)
        });
        return {
            status: response.status,
            body: await response.json(),
            cookie: response.headers.get("set-cookie")?.split(";")[0]
        };
    }
    const post = (endpoint, cookie, data) => request(endpoint, { method: "POST", cookie, data });
    const patch = (endpoint, cookie, data) => request(endpoint, { method: "PATCH", cookie, data });
    const remove = (endpoint, cookie) => request(endpoint, { method: "DELETE", cookie });
    async function register(username) {
        const result = await post("register", undefined, {
            username, email: `${username}@example.test`, password: "fixture-password"
        });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.ok(result.cookie);
        return result.cookie;
    }
    const owner = await register("message-owner");
    const member = await register("message-member");
    const outsider = await register("message-outsider");
    const senderWindow = await socketFor(t, url, owner);
    const otherWindow = await socketFor(t, url, member);

    await t.test("username casing is preserved while handles match case-insensitively", async () => {
        const password = "fixture-password";
        const first = await post("register", undefined, {
            username: "  zCaseTest  ", discriminator: "1704", email: "case-first@example.test", password
        });
        assert.equal(first.status, 200, JSON.stringify(first.body));
        const firstId = first.body.user.id;
        assert.equal(first.body.user.username, "zCaseTest");
        assert.equal(first.body.user.display_name, "zCaseTest");
        assert.equal(first.body.user.discriminator, "1704");
        const profile = await request("me", { cookie: first.cookie });
        assert.equal(profile.body.user.username, "zCaseTest");

        const signIn = await post("login", undefined, { username: "ZCASETEST", password });
        assert.equal(signIn.status, 200, JSON.stringify(signIn.body));
        assert.equal(signIn.body.user.id, firstId);
        assert.equal(signIn.body.user.username, "zCaseTest");

        const second = await post("register", undefined, {
            username: "ZCASETEST#1704", email: "case-second@example.test", password
        });
        assert.equal(second.status, 200, JSON.stringify(second.body));
        assert.equal(second.body.user.username, "ZCASETEST");
        assert.notEqual(second.body.user.discriminator, "1704");

        const rename = await request("me/handle", {
            method: "PUT", cookie: first.cookie, data: { username: "ZCaseTest", discriminator: "1704" }
        });
        assert.equal(rename.status, 200, JSON.stringify(rename.body));
        assert.equal(rename.body.user.username, "ZCaseTest");
        assert.equal(rename.body.user.discriminator, "1704");
        const signInAfterRename = await post("login", undefined, { username: "zcasetest#1704", password });
        assert.equal(signInAfterRename.status, 200, JSON.stringify(signInAfterRename.body));
        assert.equal(signInAfterRename.body.user.id, firstId);
        assert.equal(signInAfterRename.body.user.username, "ZCaseTest");

        const conflictingHandle = await request("me/handle", {
            method: "PUT", cookie: second.cookie, data: { username: "zCASETEST", discriminator: "1704" }
        });
        assert.equal(conflictingHandle.status, 409);

        const ownFriendRequest = await post("friends/requests", first.cookie, { username: "zcasetest#1704" });
        assert.equal(ownFriendRequest.status, 400);
        assert.match(ownFriendRequest.body.error, /yourself/);
        const ownDm = await post("channels/dm", first.cookie, { username: "ZCASETEST", discriminator: "1704" });
        assert.equal(ownDm.status, 400);
        assert.match(ownDm.body.error, /yourself/);

        const friendRequest = await post("friends/requests", outsider, { username: "zcasetest#1704" });
        assert.equal(friendRequest.status, 201, JSON.stringify(friendRequest.body));
        assert.equal(friendRequest.body.request.user_id, firstId);
        assert.equal(friendRequest.body.request.username, "ZCaseTest");
        const accept = await post(
            `friends/requests/${friendRequest.body.request.id}/accept`, first.cookie
        );
        assert.equal(accept.status, 200, JSON.stringify(accept.body));
        const friends = await request("friends", { cookie: outsider });
        assert.equal(friends.body.friends.find((friend) => friend.user_id === firstId)?.username, "ZCaseTest");

        const dm = await post("channels/dm", outsider, { username: "zcASEtEST", discriminator: "1704" });
        assert.equal(dm.status, 200, JSON.stringify(dm.body));
        assert.equal(dm.body.other_user.id, firstId);
        assert.equal(dm.body.other_user.username, "ZCaseTest");
        const conversationList = await request("channels/dm", { cookie: outsider });
        assert.equal(conversationList.body.conversations.find((dm) => dm.id === firstId)?.username, "ZCaseTest");
    });

    await t.test("concurrent registrations share a discriminator pool across username casing", async () => {
        const usernames = ["ConcurrentZ", "concurrentz"];
        const results = await Promise.all(usernames.map((username, index) => post("register", undefined, {
            username, discriminator: "3204", email: `case-concurrent-${index}@example.test`, password: "fixture-password"
        })));
        for (const result of results) assert.equal(result.status, 200, JSON.stringify(result.body));
        const accounts = results.map(({ body }) => body.user);
        assert.deepEqual(accounts.map(({ username }) => username), usernames);
        const discriminators = new Set(accounts.map(({ discriminator }) => discriminator));
        assert.equal(discriminators.size, 2);
        assert.ok(discriminators.has("3204"));

        const renameLowercase = await request("me/handle", {
            method: "PUT", cookie: results[1].cookie,
            data: { username: "ConcurrentZ", discriminator: accounts[1].discriminator }
        });
        assert.equal(renameLowercase.status, 200, JSON.stringify(renameLowercase.body));
        assert.equal(renameLowercase.body.user.username, "ConcurrentZ");
        assert.equal(renameLowercase.body.user.discriminator, accounts[1].discriminator);
    });

    await t.test("server channel history and live updates are shared only with current members", async (t) => {
        const created = await post("servers", owner, { name: "Shared workspace", channel_name: "Workshop" });
        assert.equal(created.status, 201);
        const server = created.body.server;
        const channelId = server.channel.channel_id;
        const channels = `servers/${server.id}/channels`;
        const messages = `channels/${channelId}/messages`;
        const outsiderWindow = await socketFor(t, url, outsider);
        assert.deepEqual((await request(channels, { cookie: owner })).body.channels, [server.channel]);
        assert.equal((await request(channels, { cookie: outsider })).status, 404);
        assert.equal((await request(messages, { cookie: outsider })).status, 403);
        assert.equal((await post(messages, outsider, { body: "Blocked" })).status, 403);
        outsiderWindow.subscribe(channelId);
        await outsiderWindow.waitFor((event) => event.type === "error" && event.message === "Forbidden");

        const join = () => post("servers/join", member, { invite_code: server.invite_code });
        assert.equal((await join()).status, 200);
        for (const socket of [senderWindow, otherWindow]) {
            socket.subscribe(channelId);
            await socket.waitFor((event) => event.type === "subscribed" && event.channelId === channelId);
        }

        const sent = await post(messages, owner, { body: "First server message" });
        assert.equal(sent.status, 200);
        const originalId = sent.body.message.id;
        await otherWindow.waitFor((event) => event.type === "message" && event.message.id === originalId);
        const reply = await post(messages, member, { body: "Reply from a member", reply_to_id: originalId });
        assert.equal(reply.status, 200);
        const replyId = reply.body.message.id;
        const received = await senderWindow.waitFor((event) => event.type === "message" && event.message.id === replyId);
        assert.deepEqual(received.message.reply_to_ids, [originalId]);
        assert.equal(received.message.reply_to.body, "First server message");
        assert.equal((await patch(`${messages}/${replyId}`, owner, { body: "Other author" })).status, 404);
        assert.equal((await remove(`${messages}/${replyId}`, owner)).status, 404);
        assert.equal((await patch(`${messages}/${replyId}`, member, { body: "Edited by its author" })).status, 200);
        await senderWindow.waitFor((event) => event.type === "message_edited" && event.message.id === replyId);
        assert.equal((await remove(`${messages}/${replyId}`, member)).status, 200);
        await senderWindow.waitFor((event) => event.type === "message_deleted" && event.messageId === replyId);

        assert.equal((await remove(`servers/${server.id}/membership`, member)).status, 200);
        const isMembershipNotice = (event) => event.type === "server_membership_changed" && event.serverId === server.id;
        await otherWindow.waitFor(isMembershipNotice);
        assert.equal((await request(messages, { cookie: member })).status, 403);
        const afterLeave = await post(messages, owner, { body: "Sent after a member left" });
        assert.equal(afterLeave.status, 200);
        const afterLeaveId = afterLeave.body.message.id;
        await senderWindow.waitFor((event) => event.type === "message" && event.message.id === afterLeaveId);
        otherWindow.subscribe(channelId);
        await otherWindow.waitFor((event) => event.type === "error" && event.message === "Forbidden");
        assert.ok(!otherWindow.events.some((event) => event.type === "message" && event.message.id === afterLeaveId));

        assert.equal((await join()).status, 200);
        const history = await request(messages, { cookie: member });
        assert.equal(history.body.has_older, false);
        assert.deepEqual(history.body.messages.map(({ id }) => id), [originalId, afterLeaveId]);
        const recentHistory = await request(`${messages}?limit=1`, { cookie: member });
        assert.equal(recentHistory.body.has_older, true);
        assert.deepEqual(recentHistory.body.messages.map(({ id }) => id), [afterLeaveId]);
        const beforeDelete = otherWindow.events.length;
        assert.equal((await remove(`servers/${server.id}`, owner)).status, 200);
        await senderWindow.waitFor(isMembershipNotice);
        await otherWindow.waitFor((event, index) => index >= beforeDelete && isMembershipNotice(event));
        assert.equal((await request(messages, { cookie: member })).status, 403);
        assert.equal((await join()).status, 404);
        const deletedRows = await new Promise((resolve, reject) => {
            const database = new Database(databasePath);
            database.get(`SELECT (SELECT COUNT(*) FROM channels WHERE id = ?) AS channels,
                (SELECT COUNT(*) FROM messages WHERE channel_id = ?) AS messages`, [channelId, channelId], (error, row) => {
                database.close((closeError) => {
                    if (error || closeError) reject(error || closeError);
                    else resolve(row);
                });
            });
        });
        assert.deepEqual(deletedRows, { channels: 0, messages: 0 });
    });

    await t.test("channel and overview changes are owner-only and reach all connected server members", async (t) => {
        const server = (await post("servers", owner, { name: "Live channels" })).body.server;
        const endpoint = `servers/${server.id}`;
        const channels = endpoint + "/channels";
        const overview = endpoint + "/overview";
        const stranger = await socketFor(t, url, outsider);
        const getOverview = (cookie) => request(overview, { cookie });
        const configure = (cookie, data) => request(overview, { cookie, data, method: "PUT" });
        const readRules = cookie => request(endpoint + "/rules", { cookie });
        const settings = { visible: ["members", "messages"], background: {
            pattern: "gradient", angle: 233, base: "#CCEEFF", accent: "#001122"
        } };
        const create = (cookie, name) => post(channels, cookie, { name });
        const waitForMembers = async (type, matches = () => true) => {
            const isEvent = (event) => event.type === type && event.serverId === server.id && matches(event);
            await Promise.all([senderWindow, otherWindow].map((client) => client.waitFor(isEvent)));
            assert.equal(stranger.events.some(isEvent), false);
        };
        assert.equal((await post("servers/join", member, { invite_code: server.invite_code })).status, 200);
        assert.equal((await create(outsider, "Room")).status, 404);
        assert.equal((await create(member, "Room")).status, 403);
        assert.equal((await create(owner, "#invalid")).status, 400);
        assert.equal((await create(owner, "a".repeat(49))).status, 400);
        assert.equal((await getOverview(outsider)).status, 404);
        assert.equal((await readRules()).status, 401);
        assert.equal((await readRules(outsider)).status, 404);
        assert.deepEqual((await readRules(member)).body, { rules: "", background: null });
        const rules = "Please keep bot commands in their own channel.\nManual review by moderators.";
        assert.equal((await patch(endpoint + "/moderation", owner, { rules })).status, 200);
        assert.equal((await configure(outsider, settings)).status, 404);
        assert.equal((await configure(member, settings)).status, 403);
        assert.equal((await configure(owner, { ...settings, background: "url(image)" })).status, 400);
        assert.equal((await configure(owner, { ...settings, visible: ["token"] })).status, 400);
        assert.equal((await configure(owner, { ...settings, visible: ["members", "members"] })).status, 400);
        const result = await create(owner, "New room");
        assert.equal(result.status, 201);
        const channel = result.body.channel;
        await waitForMembers("server_channels_changed", (event) => event.createdChannelId === channel.id);
        assert.deepEqual((await request(channels, { cookie: member })).body.channels, [server.channel, channel]);
        const messages = `channels/${channel.channel_id}/messages`;
        otherWindow.subscribe(channel.channel_id);
        await otherWindow.waitFor((event) => event.type === "subscribed" && event.channelId === channel.channel_id);
        assert.equal((await post(messages, member, { body: "Only here" })).status, 200);
        const original = `channels/${server.channel.channel_id}/messages`;
        assert.deepEqual((await request(original, { cookie: member })).body.messages, []);
        const allStats = (await getOverview(member)).body.stats;
        assert.ok(allStats.created_at > 0);
        assert.deepEqual(allStats, { members: 2, online: 2, channels: 2, messages: 1, created_at: allStats.created_at });
        const changed = await configure(owner, settings);
        assert.deepEqual(changed.body, {
            settings, stats: allStats,
            personal: { members: 0, online: 0, channels: 0, messages: 0, created_at: allStats.created_at }
        });
        await waitForMembers("server_overview_changed");
        assert.deepEqual((await getOverview(member)).body, {
            settings, stats: { members: 2, messages: 1 }, personal: { members: 0, messages: 1 }
        });
        for (const viewer of [owner, member]) {
            assert.deepEqual((await readRules(viewer)).body, { rules, background: settings.background });
        }
        const target = `${channels}/${channel.id}`;
        const invite = (await post(target + "/invites", owner)).body.invite_code;
        assert.equal((await remove(target, outsider)).status, 404);
        assert.equal((await remove(target, member)).status, 403);
        assert.equal((await remove(channels + "/overview", owner)).status, 404);
        assert.equal((await remove(target, owner)).status, 200);
        await waitForMembers("server_channels_changed", (event) => event.deletedChannelId === channel.id);
        assert.equal((await remove(target, owner)).status, 404);
        assert.equal((await post("servers/join", outsider, { invite_code: invite })).status, 404);
        assert.equal((await request(messages, { cookie: member })).status, 403);
        assert.equal((await post(messages, owner, { body: "Gone" })).status, 403);
        const beforeResubscribe = otherWindow.events.length;
        otherWindow.subscribe(channel.channel_id);
        await otherWindow.waitFor((event, index) => index >= beforeResubscribe && event.type === "error" && event.message === "Forbidden");
        assert.equal((await getOverview(member)).body.stats.messages, 0);
        assert.equal((await getOverview(member)).body.personal.messages, 0);
        assert.equal((await post(original, member, { body: "Still here" })).status, 200);
        assert.equal((await remove(endpoint, owner)).status, 200);
    });

    await t.test("personal overview counts current friends and posts in this server and uses the latest join", async (t) => {
        const host = await register("StatsHost");
        const viewer = await register("StatsViewer");
        const peer = await register("StatsPeer");
        const { server } = (await post("servers", host, { name: "Statistics" })).body;
        const endpoint = "servers/" + server.id;
        const overview = async () => (await request(endpoint + "/overview", { cookie: viewer })).body;
        const join = cookie => post("servers/join", cookie, { invite_code: server.invite_code });
        const leave = cookie => remove(endpoint + "/membership", cookie);
        const send = async (cookie, channel) => {
            const result = await post("channels/" + channel.channel_id + "/messages", cookie, { body: "Hello" });
            assert.equal(result.status, 200);
            return result.body.message.id;
        };
        // Both directions of a friendship, with one online friend, one offline
        // friend, and one online non-friend on the same roster.
        const { code } = (await post("me/friend-code", viewer)).body;
        for (const friend of [host, peer]) assert.equal((await post("friends/code", friend, { code })).status, 201);
        await socketFor(t, url, host);
        for (const cookie of [viewer, peer, member]) assert.equal((await join(cookie)).status, 200);
        const { channel } = (await post(endpoint + "/channels", host, { name: "More" })).body;
        await send(viewer, server.channel);
        await send(viewer, server.channel);
        await send(host, channel);
        const last = await send(viewer, channel);
        const other = (await post("servers", viewer, { name: "Elsewhere" })).body.server;
        await send(viewer, other.channel);
        const dm = (await post("channels/dm", viewer, { username: "StatsPeer" })).body.channel;
        await send(viewer, { channel_id: dm.id });

        const { stats, personal } = await overview();
        assert.deepEqual(stats, { members: 4, online: 3, channels: 2, messages: 4, created_at: stats.created_at });
        assert.ok(personal.created_at >= stats.created_at && personal.created_at <= Date.now());
        assert.deepEqual(personal, { members: 2, online: 1, channels: 2, messages: 3, created_at: personal.created_at });
        assert.equal((await remove("channels/" + channel.channel_id + "/messages/" + last, viewer)).status, 200);
        await socketFor(t, url, peer);
        assert.equal((await overview()).personal.online, 2);
        assert.equal((await leave(peer)).status, 200);
        assert.equal((await join(viewer)).status, 200);
        assert.deepEqual((await overview()).personal, {
            members: 1, online: 1, channels: 1, messages: 2, created_at: personal.created_at
        });
        assert.equal((await leave(viewer)).status, 200);
        assert.equal((await request(endpoint + "/overview", { cookie: viewer })).status, 404);
        assert.equal((await request(endpoint + "/rules", { cookie: viewer })).status, 404);
        assert.equal((await join(viewer)).status, 200);
        assert.ok((await overview()).personal.created_at > personal.created_at);
        assert.equal((await remove(endpoint, host)).status, 200);
    });

    await t.test("friend request changes notify only the accounts involved", async (t) => {
        const senderName = "friend-sender";
        const recipientName = "friend-recipient";
        const sender = await register(senderName);
        const recipient = await register(recipientName);
        const outsiderWindow = await socketFor(t, url, outsider);
        const requests = "friends/requests";
        const participants = await Promise.all([socketFor(t, url, sender), socketFor(t, url, recipient)]);
        const image = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGfkAAAAASUVORK5CYII=", "base64"
        );
        const avatarCrop = { x: 0, y: 0, w: 1, h: 1, radius: 24 };
        async function uploadImage(cookie, kind, crop) {
            const response = await fetch(`${url}/api/me/profile-images/${kind}`, {
                method: "PUT",
                headers: { Cookie: cookie, "Content-Type": "image/png", "x-omexi-image-crop": JSON.stringify(crop) },
                body: image
            });
            assert.equal(response.status, 200);
            return (await response.json()).url;
        }
        await uploadImage(sender, "avatar", avatarCrop);
        await uploadImage(recipient, "avatar", avatarCrop);
        const senderBanner = await uploadImage(sender, "banner", { x: 0, y: 0, w: 1, h: 0.25 });
        async function mutate(action, actionStatus, pending) {
            const offsets = participants.map(({ events }) => events.length);
            const checkedAction = action().then((result) => {
                assert.equal(result.status, actionStatus, JSON.stringify(result.body));
                return result;
            });
            const notified = Promise.all(participants.map((client, i) =>
                client.waitFor((event, index) => index >= offsets[i] && event.type === "friends_changed")
            )).then(async (events) => {
                assert.deepEqual(events, [{ type: "friends_changed" }, { type: "friends_changed" }]);
                const [senderState, recipientState] = await Promise.all([
                    request(requests, { cookie: sender }), request(requests, { cookie: recipient })
                ]);
                assert.deepEqual(senderState.body.outgoing.map(({ username }) => username), pending ? [recipientName] : []);
                assert.deepEqual(recipientState.body.incoming.map(({ username }) => username), pending ? [senderName] : []);
                return recipientState.body.incoming[0]?.id;
            });
            const [result, requestId] = await Promise.all([checkedAction, notified]);
            if (pending) assert.equal(result.body.request.id, requestId);
            return requestId;
        }

        const send = () => mutate(() => post(requests, sender, { username: recipientName }), 201, true);
        const cancelled = await send();
        const senderRequests = await request(requests, { cookie: sender });
        const recipientRequests = await request(requests, { cookie: recipient });
        const { avatar: incomingAvatar, user_id: senderId } = recipientRequests.body.incoming[0];
        const { avatar: outgoingAvatar } = senderRequests.body.outgoing[0];
        for (const [avatar, cookie] of [[incomingAvatar, recipient], [outgoingAvatar, sender]]) {
            assert.deepEqual(avatar.crop, avatarCrop);
            const display = await fetch(url + avatar.url, { headers: { Cookie: cookie } });
            assert.equal(display.status, 200);
            assert.equal(display.headers.get("cache-control"), "private, no-store");
            assert.deepEqual(Buffer.from(await display.arrayBuffer()), image);
            assert.equal((await fetch(url + avatar.url, { headers: { Cookie: outsider } })).status, 403);
        }
        assert.equal((await fetch(url + senderBanner.replace("/me/", `/users/${senderId}/`), {
            headers: { Cookie: recipient }
        })).status, 403, "a pending request only permits avatars");
        await mutate(() => remove(`${requests}/${cancelled}`, sender), 200, false);
        assert.equal((await fetch(url + incomingAvatar.url, { headers: { Cookie: recipient } })).status, 403);
        assert.equal((await fetch(url + outgoingAvatar.url, { headers: { Cookie: sender } })).status, 403);
        const rejected = await send();
        await mutate(() => post(`${requests}/${rejected}/reject`, recipient), 200, false);
        const accepted = await send();
        await mutate(() => post(`${requests}/${accepted}/accept`, recipient), 200, false);
        const senderFriends = await request("friends", { cookie: sender });
        const recipientFriends = await request("friends", { cookie: recipient });
        assert.deepEqual(senderFriends.body.friends.map(({ username }) => username), [recipientName]);
        assert.deepEqual(recipientFriends.body.friends.map(({ username }) => username), [senderName]);
        assert.deepEqual(senderFriends.body.friends[0].avatar, outgoingAvatar);
        assert.deepEqual(recipientFriends.body.friends[0].avatar, incomingAvatar);
        assert.ok(!outsiderWindow.events.some(({ type }) => type === "friends_changed"));
    });

    await t.test("friend codes respect private blocks, rotation and revocation and add both accounts live", async (t) => {
        const host = await register("CodeHost");
        const guest = await register("CodeGuest");
        const guestId = (await request("me", { cookie: guest })).body.user.id;
        const hostId = (await request("me", { cookie: host })).body.user.id;
        const settings = "me/friend-code";
        const blockPath = settings + "/blocked/" + guestId;
        const redeem = (code, cookie = guest) => post("friends/code", cookie, { code });
        const lookup = () => request(settings + "/people?q=cOdeg", { cookie: host });
        const load = (cookie = host) => request(settings, { cookie });

        assert.equal((await request(settings)).status, 401);
        assert.deepEqual((await load()).body, { code: null, blocked: [] });
        assert.deepEqual((await lookup()).body.people, []);
        const initial = (await post(settings, host)).body.code;
        assert.match(initial, /^[A-Za-z0-9]{12}$/);
        assert.equal((await redeem(initial, host)).status, 400);
        assert.equal((await redeem(42)).status, 400);
        assert.equal((await request(settings + "/blocked/" + hostId, { method: "PUT", cookie: host })).status, 400);
        assert.equal((await request(blockPath, { method: "PUT", cookie: host })).status, 200);
        assert.equal((await load()).body.blocked[0].username, null);
        assert.deepEqual((await load(guest)).body, { code: null, blocked: [] });
        const rotated = (await post(settings, host, { previous: initial })).body.code;
        assert.notEqual(rotated, initial);
        assert.equal((await post(settings, host, { previous: initial })).status, 409);
        assert.equal((await redeem(initial, outsider)).status, 404);
        assert.equal((await redeem(rotated)).status, 404);
        assert.equal((await remove(blockPath, outsider)).status, 200);
        assert.equal((await redeem(rotated)).status, 404, "another account cannot lift this block");
        assert.equal((await remove(blockPath, host)).status, 200);
        assert.equal((await post("friends/requests", guest, { username: "CodeHost" })).status, 201);
        const [person] = (await lookup()).body.people;
        assert.equal(person.username, "CodeGuest");
        assert.equal(person.id, guestId);
        assert.equal(person.email, undefined);
        const screens = await Promise.all([socketFor(t, url, host), socketFor(t, url, guest)]);
        const results = await Promise.all([redeem(rotated), redeem(rotated)]);
        assert.deepEqual(results.map(({ status }) => status).sort(), [200, 201]);
        assert.ok(results.every(({ body }) => body.friend.id === hostId));
        await Promise.all(screens.map((screen) => screen.waitFor((event) => event.type === "friends_changed")));
        for (const [cookie, otherId] of [[host, guestId], [guest, hostId]]) {
            assert.deepEqual((await request("friends/requests", { cookie })).body, { incoming: [], outgoing: [] });
            const { friends } = (await request("friends", { cookie })).body;
            assert.deepEqual(friends.map((friend) => friend.user_id), [otherId]);
        }
        assert.equal((await request(settings, { method: "DELETE", cookie: host, data: { previous: rotated } })).status, 200);
        assert.equal((await load()).body.code, null);
        assert.equal((await redeem(rotated, outsider)).status, 404);
    });

    await t.test("closing a DM hides only that member's sidebar item and reopening preserves history", async (t) => {
        const sender = await register("dm-list-sender");
        const recipient = await register("dm-list-recipient");
        const senderClient = await socketFor(t, url, sender);
        const recipientClient = await socketFor(t, url, recipient);
        const list = async (cookie) => {
            const response = await request("channels/dm", { cookie });
            assert.equal(response.status, 200);
            return response.body.conversations.map((conversation) => conversation.channel_id);
        };
        const targetId = (await request("me", { cookie: recipient })).body.user.id;
        assert.deepEqual(await list(sender), []);
        assert.equal((await post("channels/dm", sender, { user_id: targetId })).status, 403);
        const launch = () => post("channels/dm", sender, { username: "dm-list-recipient" });
        const [firstOpen, secondOpen] = await Promise.all([launch(), launch()]);
        assert.equal(firstOpen.status, 200);
        assert.equal(secondOpen.status, 200);
        const id = firstOpen.body.channel.id;
        assert.equal(secondOpen.body.channel.id, id);
        await senderClient.waitFor((event) => event.type === "dm_list_changed");
        assert.deepEqual(await list(sender), [id]);
        assert.deepEqual(await list(recipient), [], "a new DM is visible to the recipient after the first message");

        const endpoint = `channels/${id}/messages`;
        assert.equal((await post(endpoint, sender, { body: "Existing history" })).status, 200);
        await recipientClient.waitFor((event) => event.type === "dm_list_changed");
        assert.deepEqual(await list(recipient), [id]);

        const sidebar = `channels/dm/${id}/sidebar`;
        const beforeClose = senderClient.events.length;
        assert.equal((await remove(sidebar, outsider)).status, 404);
        assert.equal((await remove(sidebar, sender)).status, 200);
        await senderClient.waitFor((event, index) => index >= beforeClose && event.type === "dm_list_changed");
        assert.deepEqual(await list(sender), []);
        assert.deepEqual(await list(recipient), [id]);
        assert.equal((await post(endpoint, recipient, { body: "While this DM was closed" })).status, 200);
        assert.deepEqual(await list(sender), [], "incoming messages preserve a deliberate close");

        const reopened = await post("channels/dm", sender, { user_id: targetId });
        assert.equal(reopened.status, 200);
        assert.equal(reopened.body.channel.id, id);
        const history = await request(endpoint, { cookie: sender });
        assert.deepEqual(history.body.messages.map((message) => message.body), ["Existing history", "While this DM was closed"]);
        assert.deepEqual(await list(sender), [id]);
    });

    const dmResult = await post("channels/dm", owner, { username: "message-member" });
    assert.equal(dmResult.status, 200);
    const groupResult = await post("groups", owner, { name: "Deletion test group" });
    assert.equal(groupResult.status, 200);
    const joined = await post("groups/join", member, { invite_code: groupResult.body.group.invite_code });
    assert.equal(joined.status, 200);
    const dmId = dmResult.body.channel.id;
    const groupId = groupResult.body.group.channel_id;

    for (const channelId of [dmId, groupId]) {
        const endpoint = `channels/${channelId}/messages`;
        otherWindow.subscribe(channelId);
        await otherWindow.waitFor((event) => event.type === "subscribed" && event.channelId === channelId);
        const first = await post(endpoint, owner, { body: "Older message" });
        const second = await post(endpoint, owner, { body: "Latest message" });
        assert.equal(first.status, 200);
        assert.equal(second.status, 200);
        const id = second.body.message.id;
        const latest = await request(`${endpoint}?limit=1`, { cookie: member });
        assert.deepEqual(latest.body.messages.map((message) => message.id), [id], "a history limit still returns the latest message");

        assert.equal((await remove(`${endpoint}/${id}`, member)).status, 404, "a participant cannot delete someone else's message");
        assert.equal((await remove(`${endpoint}/${id}`, outsider)).status, 403, "a nonmember cannot delete messages");
        const wrongChannel = channelId === dmId ? groupId : dmId;
        assert.equal((await remove(`channels/${wrongChannel}/messages/${id}`, owner)).status, 404);
        assert.equal((await remove(`${endpoint}/${id}`, owner)).status, 200);
        await otherWindow.waitFor((event) => event.type === "message_deleted" && event.channelId === channelId && event.messageId === id);
        const history = await request(endpoint, { cookie: member });
        assert.deepEqual(history.body.messages.map((message) => message.id), [first.body.message.id]);
    }

    const groupMessages = `channels/${groupId}/messages`;
    const memberMessage = await post(groupMessages, member, { body: "Written by a group member" });
    assert.equal(memberMessage.status, 200);
    const originalId = memberMessage.body.message.id;
    const memberMessageEndpoint = `${groupMessages}/${originalId}`;
    const reply = await post(groupMessages, owner, { body: "Reply to the member", reply_to_id: originalId });
    assert.equal(reply.status, 200);
    const replyId = reply.body.message.id;
    const sentReply = await otherWindow.waitFor((event) => event.type === "message" && event.message.id === replyId);
    assert.deepEqual(sentReply.message.reply_to, { body: "Written by a group member", author: "message-member" });
    assert.deepEqual(sentReply.message.reply_to_ids, [originalId]);
    assert.deepEqual(sentReply.message.replies, [sentReply.message.reply_to]);
    const crossChannel = await post(`channels/${dmId}/messages`, owner, { body: "Wrong group", reply_to_id: originalId });
    assert.equal(crossChannel.status, 404, "a reply cannot link to another conversation");
    assert.equal((await remove(memberMessageEndpoint, owner)).status, 404, "group owners cannot delete another author's message");
    assert.equal((await remove(memberMessageEndpoint, member)).status, 200);
    const replyHistory = await request(groupMessages, { cookie: owner });
    const orphanedReply = replyHistory.body.messages.find((message) => message.id === replyId);
    assert.equal(orphanedReply.reply_to_id, originalId);
    assert.equal(orphanedReply.reply_to, null, "deleting an original removes its quoted content");
    assert.deepEqual(orphanedReply.replies, [null]);

    const note = await post("notes", owner, { text: "Private note" });
    assert.equal(note.status, 200);
    const noteEndpoint = `notes/${note.body.note.id}`;
    assert.equal((await post("notes", member, { text: "Wrong account", reply_to_id: note.body.note.id })).status, 404);
    const noteReply = await post("notes", owner, { text: "Private reply", reply_to_id: note.body.note.id });
    assert.equal(noteReply.status, 200);
    assert.equal(noteReply.body.note.reply_to.body, "Private note");
    assert.equal((await remove(noteEndpoint, member)).status, 404, "notes are owned by their author");
    assert.equal((await remove(noteEndpoint, owner)).status, 200);
    await senderWindow.waitFor((event) => event.type === "note_deleted" && event.noteId === note.body.note.id);
    const privateReply = (await request("notes", { cookie: owner })).body.notes[0];
    assert.equal(privateReply.text, "Private reply");
    assert.equal(privateReply.reply_to, null);
    assert.equal((await remove(`notes/${privateReply.id}`, owner)).status, 200);
    assert.deepEqual((await request("notes", { cookie: owner })).body.notes, []);
    assert.ok(!otherWindow.events.some((event) => event.type === "note_deleted"), "other accounts do not receive private note events");

    await t.test("conversation avatars update on new messages or a fresh history load", async () => {
        const image = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGfkAAAAASUVORK5CYII=", "base64"
        );
        const crop = { x: 0, y: 0, w: 1, h: 1, radius: 25 };
        const upload = await fetch(`${url}/api/me/profile-images/avatar`, {
            method: "PUT",
            headers: { Cookie: owner, "Content-Type": "image/png", "x-omexi-image-crop": JSON.stringify(crop) },
            body: image
        });
        assert.equal(upload.status, 200);
        otherWindow.subscribe(groupId);
        await otherWindow.waitFor((event) => event.type === "subscribed" && event.channelId === groupId);
        const first = (await post(groupMessages, owner, { body: "First saved avatar" })).body.message;
        assert.deepEqual(first.avatar, {
            revision: first.avatar.revision, type: "image/png", crop,
            url: `/api/channels/${groupId}/avatars/${first.user_id}?v=${first.avatar.revision}`
        });
        const live = await otherWindow.waitFor((event) => event.type === "message" && event.message.id === first.id);
        assert.deepEqual(live.message.avatar, first.avatar);
        const imageUrl = url + first.avatar.url;
        const avatar = await fetch(imageUrl, { headers: { Cookie: member } });
        assert.equal(avatar.status, 200);
        assert.equal(avatar.headers.get("content-type"), "image/png");
        assert.match(avatar.headers.get("cache-control"), /private, max-age=\d+, immutable/);
        assert.equal(avatar.headers.get("vary"), "Cookie");
        assert.deepEqual(Buffer.from(await avatar.arrayBuffer()), image);
        assert.equal((await fetch(imageUrl, { headers: { Cookie: outsider } })).status, 403);
        assert.equal((await fetch(imageUrl)).status, 401);
        assert.equal((await fetch(imageUrl, {
            cache: "force-cache", headers: { Cookie: member, "If-None-Match": avatar.headers.get("etag") }
        })).status, 304);

        const newCrop = { ...crop, radius: 50 };
        const changed = await request("me/profile-images/avatar", {
            method: "PATCH", cookie: owner, data: { crop: newCrop, revision: first.avatar.revision }
        });
        assert.equal(changed.status, 200);
        const second = (await post(groupMessages, owner, { body: "New avatar crop" })).body.message;
        assert.notEqual(second.avatar.url, first.avatar.url);
        assert.deepEqual(second.avatar.crop, newCrop);
        assert.equal(live.message.avatar.url, first.avatar.url, "the earlier live message keeps its avatar revision");
        const refreshed = await request(groupMessages, { cookie: member });
        assert.deepEqual(refreshed.body.messages.find((message) => message.id === first.id).avatar, second.avatar);
        const dm = (await post(`channels/${dmId}/messages`, owner, { body: "Same avatar in a DM" })).body.message;
        assert.equal(dm.avatar.revision, second.avatar.revision);
        assert.equal((await fetch(url + dm.avatar.url, { headers: { Cookie: member } })).status, 200);

        assert.equal((await remove("me/profile-images/avatar", owner)).status, 200);
        assert.equal((await post(groupMessages, owner, { body: "No avatar" })).body.message.avatar, null);
        const withoutAvatar = await request(groupMessages, { cookie: member });
        assert.equal(withoutAvatar.body.messages.find((message) => message.id === first.id).avatar, null);
    });

    await t.test("profile backgrounds persist independently and peers see the public surfaces", async () => {
        const ownerId = (await request("me", { cookie: owner })).body.user.id;
        const update = (cookie, profile_surfaces) => request("me/profile-surfaces", {
            method: "PUT", cookie, data: { profile_surfaces }
        });
        const privateSurfaces = {
            nameplate: { pattern: "solid", base: "#112233", accent: "#112233" },
            notes_profile: { pattern: "solid", base: "#665544", accent: "#665544" }
        };
        const peerSurfaces = {
            full_profile: { pattern: "gradient", base: "#AABBCC", accent: "#DDEEFF", angle: 90 },
            compact_profile: { pattern: "solid", base: "#FFDD99", accent: "#FFDD99" },
            member_row: { pattern: "solid", base: "#CC8844", accent: "#CC8844" },
            dm_profile: { pattern: "gradient", base: "#CC8080", accent: "#8800FF", angle: 270 }
        };
        assert.deepEqual((await request("me", { cookie: owner })).body.user.profile_surfaces, {});
        assert.equal((await update(undefined, privateSurfaces)).status, 401);
        assert.equal((await update(owner, { unsupported: peerSurfaces.full_profile })).status, 400);
        assert.equal((await update(owner, { nameplate: { pattern: "solid", base: "url(test)", accent: "#AA0000" } })).status, 400);
        assert.equal((await update(owner, { dm_profile: { ...peerSurfaces.dm_profile, angle: 360 } })).status, 400);
        const updates = await Promise.all([update(owner, privateSurfaces), update(owner, peerSurfaces)]);
        assert.ok(updates.every(({ status }) => status === 200));
        assert.deepEqual((await request("me", { cookie: owner })).body.user.profile_surfaces, { ...privateSurfaces, ...peerSurfaces });
        assert.deepEqual((await request("me", { cookie: member })).body.user.profile_surfaces, {});

        const profileEndpoint = `users/${ownerId}/profile-images`;
        const denied = await fetch(`${url}/api/${profileEndpoint}`, { headers: { Cookie: outsider } });
        assert.equal(denied.status, 403);
        const profile = await request(profileEndpoint, { cookie: member });
        assert.deepEqual(profile.body.profile_surfaces, peerSurfaces);
        const roster = await request(`groups/${groupResult.body.group.id}/members`, { cookie: member });
        assert.deepEqual(roster.body.members.find((entry) => entry.id === ownerId).profile_surfaces, peerSurfaces);
        const { body: { server } } = await post("servers", owner, { name: "Profile surfaces roster" });
        assert.equal((await post("servers/join", member, { invite_code: server.invite_code })).status, 200);
        const serverRoster = await request(`servers/${server.id}/members`, { cookie: member });
        assert.deepEqual(serverRoster.body.members.find((entry) => entry.id === ownerId).profile_surfaces, peerSurfaces);
        const dm = await post("channels/dm", member, { username: "message-owner" });
        assert.deepEqual(dm.body.other_user.profile_surfaces, peerSurfaces);
        const list = await request("channels/dm", { cookie: member });
        assert.deepEqual(list.body.conversations.find((entry) => entry.id === ownerId).profile_surfaces, peerSurfaces);

        const reset = await update(owner, { compact_profile: null });
        const remaining = { ...peerSurfaces };
        delete remaining.compact_profile;
        assert.deepEqual(reset.body.user.profile_surfaces, { ...privateSurfaces, ...remaining });
        assert.deepEqual((await request(profileEndpoint, { cookie: member })).body.profile_surfaces, remaining);
    });

    await t.test("expanded profiles and rosters show current media to connected accounts", async () => {
        const image = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGfkAAAAASUVORK5CYII=", "base64"
        );
        const crops = {
            avatar: { x: 0, y: 0, w: 1, h: 1, radius: 25 },
            banner: { x: 0, y: 0, w: 1, h: 0.5 }
        };
        for (const kind of Object.keys(crops)) {
            const uploaded = await fetch(`${url}/api/me/profile-images/${kind}`, {
                method: "PUT",
                headers: { Cookie: owner, "Content-Type": "image/png", "x-omexi-image-crop": JSON.stringify(crops[kind]) },
                body: image
            });
            assert.equal(uploaded.status, 200);
        }
        const rosterPeer = await register("roster-profile-peer");
        const joinedProfileGroup = await post("groups/join", rosterPeer, { invite_code: groupResult.body.group.invite_code });
        assert.equal(joinedProfileGroup.status, 200);
        const rosterEndpoint = `groups/${groupResult.body.group.id}/members`;
        const roster = await request(rosterEndpoint, { cookie: rosterPeer });
        const ownerProfile = roster.body.members.find((entry) => entry.public_username === "message-owner");
        const profileEndpoint = `users/${ownerProfile.id}/profile-images`;
        assert.equal(roster.status, 200);
        assert.deepEqual(roster.body.members.find((entry) => entry.public_username === "roster-profile-peer").media,
            { avatar: null, banner: null });
        assert.deepEqual((await request(profileEndpoint, { cookie: rosterPeer })).body.media, ownerProfile.media);
        assert.deepEqual((await request(profileEndpoint, { cookie: owner })).body.media, ownerProfile.media);
        const dm = await post("channels/dm", member, { username: "message-owner" });
        assert.deepEqual(dm.body.other_user.media, ownerProfile.media);

        const createdServer = await post("servers", owner, { name: "Avatar roster" });
        assert.equal(createdServer.status, 201);
        const { server } = createdServer.body;
        const serverRosterEndpoint = `servers/${server.id}/members`;
        assert.equal((await request(serverRosterEndpoint, { cookie: rosterPeer })).status, 404);
        assert.equal((await post("servers/join", rosterPeer, { invite_code: server.invite_code })).status, 200);
        const serverRoster = await request(serverRosterEndpoint, { cookie: rosterPeer });
        assert.equal(serverRoster.status, 200);
        assert.equal(serverRoster.body.member_count, 2);
        assert.ok(serverRoster.body.members.every((entry) => entry.is_online));
        const ownerServerRoster = await request(serverRosterEndpoint, { cookie: owner });
        assert.equal(ownerServerRoster.body.members.find((entry) => entry.username === "roster-profile-peer").is_online, false);
        assert.deepEqual(serverRoster.body.members.find((entry) => entry.id === ownerProfile.id).media,
            { avatar: ownerProfile.media.avatar });
        assert.deepEqual(serverRoster.body.members.find((entry) => entry.username === "roster-profile-peer").media,
            { avatar: null });

        for (const [kind, metadata] of Object.entries(ownerProfile.media)) {
            assert.deepEqual(metadata, {
                url: `/api/${profileEndpoint}/${kind}?v=${metadata.revision}`,
                revision: metadata.revision, type: "image/png", crop: crops[kind]
            });
            const display = await fetch(url + metadata.url, { headers: { Cookie: rosterPeer } });
            assert.equal(display.status, 200);
            assert.equal(display.headers.get("content-type"), "image/png");
            assert.match(display.headers.get("cache-control"), /private, max-age=\d+, immutable/);
            assert.deepEqual(Buffer.from(await display.arrayBuffer()), image);
            assert.equal((await fetch(url + metadata.url, { headers: { Cookie: outsider } })).status, 403);
            assert.equal((await fetch(url + metadata.url)).status, 401);
        }
        assert.equal((await fetch(`${url}/api/${profileEndpoint}?channel=${groupId}`, { headers: { Cookie: outsider } })).status, 403);

        assert.equal((await remove("me/profile-images/banner", owner)).status, 200);
        assert.equal((await request(profileEndpoint, { cookie: rosterPeer })).body.media.banner, null);
        assert.equal((await remove("me/profile-images/avatar", owner)).status, 200);
    });

    await t.test("plain text and attached code persist together through HTTP and WebSocket", async () => {
        const code = { text: "  const value = '<text>';\n\tconsole.log(value);\n", width: 75, position: "left" };
        for (const endpoint of [`channels/${dmId}/messages`, groupMessages]) {
            const saved = await post(endpoint, owner, { body: "Two words", code_block: code });
            assert.equal(saved.status, 200);
            assert.deepEqual(saved.body.message.code_block, code);
            const history = await request(endpoint, { cookie: member });
            const entry = history.body.messages.find((message) => message.id === saved.body.message.id);
            assert.equal(entry.body, "Two words");
            assert.deepEqual(entry.code_block, code);
            if (endpoint === groupMessages) {
                const live = await otherWindow.waitFor((event) => event.type === "message" && event.message.id === entry.id);
                assert.deepEqual(live.message.code_block, code);
            }
        }

        const attachmentOnly = { text: "  code without a caption", width: 100 };
        const saved = await post("notes", owner, { code_block: attachmentOnly });
        assert.equal(saved.status, 200);
        assert.equal(saved.body.note.text, "");
        assert.deepEqual((await request("notes", { cookie: owner })).body.notes[0].code_block, attachmentOnly);
        const noteResponse = await post("notes", owner, { text: "Answer", reply_to_id: saved.body.note.id });
        assert.equal(noteResponse.body.note.reply_to.body, "Code block");
        assert.deepEqual((await request("notes", { cookie: member })).body.notes, []);
        assert.equal((await post(groupMessages, owner, { body: "Bad width", code_block: { ...code, width: 33 } })).status, 400);
        assert.equal((await post(groupMessages, owner, { code_block: { ...code, position: "diagonal" } })).status, 400);
        assert.equal((await post("notes", owner, { code_block: { ...code, text: " \n\t" } })).status, 400);
    });

    await t.test("only the owner can page through this server's code attachments for rules", async () => {
        const { server } = (await post("servers", owner, { name: "Rule sources" })).body;
        const endpoint = `servers/${server.id}/rule-attachments`;
        const channels = `servers/${server.id}/channels`;
        const second = (await post(channels, owner, { name: "Workshop" })).body.channel;
        const messages = channel => `channels/${channel.channel_id}/messages`;
        assert.equal((await post("servers/join", member, { invite_code: server.invite_code })).status, 200);
        assert.equal((await request(endpoint)).status, 401);
        assert.equal((await request(endpoint, { cookie: outsider })).status, 404);
        assert.equal((await request(endpoint, { cookie: member })).status, 403);
        for (const value of ["", "0", "-1", "1.5", "9007199254740992", "4&before=5"]) {
            assert.equal((await request(endpoint + "?before=" + value, { cookie: owner })).status, 400);
        }

        const other = (await post("servers", owner, { name: "Other server" })).body.server;
        const foreign = { text: "Only in the other server", width: 50 };
        assert.equal((await post(messages(other.channel), owner, { code_block: foreign })).status, 200);
        assert.equal((await post(messages(server.channel), owner, { body: "Ordinary message" })).status, 200);
        assert.deepEqual((await request(endpoint, { cookie: owner })).body, { attachments: [], next_cursor: null });

        const expected = [];
        for (let i = 0; i < 14; i++) {
            const channel = i % 2 ? second : server.channel;
            const text = `  print(${i})\n`;
            const code = { text, width: 50, caption_lengths: [4, 4, 0, 0] };
            if (i % 2) code.language = "python";
            const sent = await post(messages(channel), i % 2 ? member : owner, { body: "Body\nNote", code_block: code });
            assert.equal(sent.status, 200);
            const { id, created_at } = sent.body.message;
            expected.unshift({ id, created_at, channel_name: channel.name, language: code.language || "text",
                username: i % 2 ? "message-member" : "message-owner", text });
        }
        const page = await fetch(`${url}/api/${endpoint}`, { headers: { Cookie: owner } });
        assert.equal(page.status, 200);
        assert.equal(page.headers.get("cache-control"), "private, no-store");
        const cursor = expected[11].id;
        assert.deepEqual(await page.json(), { attachments: expected.slice(0, 12), next_cursor: cursor });
        assert.equal((await remove(`${messages(server.channel)}/${cursor}`, owner)).status, 200);
        const older = await request(`${endpoint}?before=${cursor}`, { cookie: owner });
        assert.deepEqual(older.body, { attachments: expected.slice(12), next_cursor: null });
        assert.equal((await remove(`${channels}/${second.id}`, owner)).status, 200);
        assert.deepEqual((await request(endpoint, { cookie: owner })).body, {
            attachments: expected.filter(row => row.channel_name === server.channel.name && row.id !== cursor), next_cursor: null
        });
        assert.equal((await remove(`servers/${server.id}`, owner)).status, 200);
        assert.equal((await request(endpoint, { cookie: owner })).status, 404);
    });

    await t.test("inline code persists the caption and side notes as one message", async () => {
        const parts = ["Above \u{1F44B}", "Left\nMore left", "Right\nMore right", "Below"];
        const body = parts.join("\n");
        const code = {
            text: "run();",
            width: 50,
            position: "center",
            caption_lengths: parts.map((part) => part.length)
        };
        const saved = await post(groupMessages, owner, { body: ` ${body}\n`, code_block: code });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        const id = saved.body.message.id;
        assert.equal(saved.body.message.body, body);
        assert.deepEqual(saved.body.message.code_block, code);

        const live = await otherWindow.waitFor((event) => event.type === "message" && event.message.id === id);
        assert.equal(live.message.body, body);
        assert.deepEqual(live.message.code_block, code);
        const messageHistory = async () => (await request(groupMessages, { cookie: member }))
            .body.messages.find((message) => message.id === id);
        assert.deepEqual((await messageHistory()).code_block, code);

        const noteCode = { ...code, width: 100, caption_lengths: [parts[0].length, 0, 0, parts[3].length] };
        const noteText = [parts[0], parts[3]].join("\n");
        const note = await post("notes", owner, { text: noteText, code_block: noteCode });
        assert.equal(note.status, 200, JSON.stringify(note.body));
        const notes = await request("notes", { cookie: owner });
        const noteEntry = notes.body.notes.find((entry) => entry.id === note.body.note.id);
        assert.equal(noteEntry.text, noteText);
        assert.deepEqual(noteEntry.code_block, noteCode);

        assert.equal((await post(groupMessages, owner, { body: parts.join(" "), code_block: code })).status, 400,
            "caption offsets must end at the newline separating two sections");
        assert.equal((await post(groupMessages, owner, { body, code_block: { ...code, position: "left" } })).status, 400,
            "a left-aligned block has no space for a left side note");
        assert.equal((await post(groupMessages, owner, { body, code_block: { ...code, position: "right" } })).status, 400,
            "a right-aligned block has no space for a right side note");
        assert.equal((await post(groupMessages, owner, { body, code_block: { ...code, width: 100 } })).status, 400,
            "a full-width block has no space for side notes");
        const malformed = { ...code, caption_lengths: [0, 0, -1, 0] };
        assert.equal((await post("notes", owner, { text: noteText, code_block: malformed })).status, 400);

        const leftCode = { ...code, position: "left", caption_lengths: [0, 0, parts[2].length, 0] };
        const leftNote = await post("notes", owner, { text: parts[2], code_block: leftCode });
        assert.equal(leftNote.status, 200, JSON.stringify(leftNote.body));
        assert.deepEqual(leftNote.body.note.code_block, leftCode);

        const defaultCode = { text: code.text, width: 50, caption_lengths: [0, parts[1].length, 0, 0] };
        const defaultNote = await post("notes", owner, { text: parts[1], code_block: defaultCode });
        assert.equal(defaultNote.status, 200, JSON.stringify(defaultNote.body));
        assert.deepEqual(defaultNote.body.note.code_block, defaultCode);

        await new Promise((resolve, reject) => {
            const database = new Database(databasePath);
            database.run("UPDATE messages SET code_block = ? WHERE id = ?", [JSON.stringify(malformed), id], (error) => {
                database.close((closeError) => {
                    if (error || closeError) reject(error || closeError);
                    else resolve();
                });
            });
        });
        const recovered = await messageHistory();
        assert.equal(recovered.body, body);
        assert.deepEqual(recovered.code_block, { text: code.text, width: code.width, position: code.position });
    });

    await t.test("edit saves inline captions with stable code and ordered revisions", async () => {
        const firstCaption = ["Above", "Left", "Right", "Below"];
        const code = {
            text: "  alert('hello');\n",
            width: 50,
            position: "center",
            language: "javascript",
            caption_lengths: firstCaption.map((part) => part.length)
        };
        const original = (await post(groupMessages, member, { body: "Message being replied to" })).body.message;
        const sent = await post(groupMessages, owner, {
            body: firstCaption.join("\n"), code_block: code, reply_to_id: original.id
        });
        assert.equal(sent.status, 200);
        assert.deepEqual(sent.body.message.code_block, code);
        assert.equal((await post(groupMessages, owner, {
            body: firstCaption.join("\n"), code_block: { ...code, language: "executable" }
        })).status, 400);

        const messageId = sent.body.message.id;
        const endpoint = `${groupMessages}/${messageId}`;
        const editedCaption = ["Above", "New left text", "Right \u{1F44B}", "Below"];
        const body = editedCaption.join("\n");
        const expectedCode = { ...code, caption_lengths: editedCaption.map((part) => part.length) };
        const payload = { body, caption_lengths: expectedCode.caption_lengths };
        assert.equal((await patch(endpoint, member, payload)).status, 404, "only the sender may edit a message");
        assert.equal((await patch(endpoint, outsider, payload)).status, 403);
        assert.equal((await patch(endpoint, owner, { body })).status, 400, "a body edit cannot accidentally flatten the saved caption layout");
        assert.equal((await patch(endpoint, owner, { ...payload, caption_lengths: [body.length, 0, 0, 2] })).status, 400);

        const edited = await patch(endpoint, owner, payload);
        assert.equal(edited.status, 200, JSON.stringify(edited.body));
        const firstRevision = edited.body.message.updated_at;
        assert.ok(Number.isSafeInteger(firstRevision));
        assert.deepEqual(edited.body.message, {
            id: messageId, channel_id: groupId, body, code_block: expectedCode, updated_at: firstRevision
        });
        const live = await otherWindow.waitFor((event) => event.type === "message_edited" && event.message.id === messageId);
        assert.deepEqual(live.message, edited.body.message);

        const second = await patch(endpoint, owner, { ...payload, body: body.replace("New left text", "Now left text") });
        assert.equal(second.status, 200);
        assert.ok(second.body.message.updated_at > firstRevision, "every successful edit gets a newer revision");
        const history = await request(groupMessages, { cookie: member });
        const stored = history.body.messages.find(({ id }) => id === messageId);
        assert.deepEqual(stored.code_block, expectedCode);
        assert.equal(stored.body, second.body.message.body);
        assert.equal(stored.updated_at, second.body.message.updated_at);
        assert.equal(stored.created_at, sent.body.message.created_at);
        assert.deepEqual(stored.reply_to_ids, [original.id]);

        const noteCode = { text: "print(1)", width: 100, language: "python", caption_lengths: [4, 0, 0, 0] };
        const note = await post("notes", owner, { text: "Note", code_block: noteCode });
        assert.equal(note.status, 200);
        const noteId = note.body.note.id;
        const noteEndpoint = `notes/${noteId}`;
        const nextNote = { text: "Revised", caption_lengths: [7, 0, 0, 0] };
        assert.equal((await patch(noteEndpoint, member, nextNote)).status, 404);
        const updatedNote = await patch(noteEndpoint, owner, nextNote);
        assert.equal(updatedNote.status, 200);
        assert.deepEqual(updatedNote.body.note.code_block, { ...noteCode, caption_lengths: nextNote.caption_lengths });
        const noteUpdate = await senderWindow.waitFor((event) => event.type === "note_edited" && event.note.id === noteId);
        assert.deepEqual(noteUpdate.note, updatedNote.body.note);
        assert.ok(!otherWindow.events.some((event) => event.type === "note_edited"));
        const notes = await request("notes", { cookie: owner });
        const storedNote = notes.body.notes.find(({ id }) => id === noteId);
        assert.equal(storedNote.text, nextNote.text);
        assert.equal(storedNote.updated_at, updatedNote.body.note.updated_at);
        assert.equal(storedNote.created_at, note.body.note.created_at);
    });

    await t.test("mentions resolve only channel participants and survive edits, history and live delivery", async () => {
        const profile = async (cookie) => (await request("me", { cookie })).body.user;
        const recipient = await profile(member);
        const unrelated = await profile(outsider);
        const { server } = (await post("servers", owner, { name: "Mentions" })).body;
        await post("servers/join", member, { invite_code: server.invite_code });
        for (const id of [dmId, groupId, server.channel.channel_id]) {
            const search = `channels/${id}/mentions`;
            const endpoint = `channels/${id}/messages`;
            assert.equal((await request(search, { cookie: outsider })).status, 403);
            assert.equal((await request(search)).status, 401);
            const result = await request(search + "?q=" + encodeURIComponent(recipient.username.toUpperCase()), { cookie: owner });
            assert.deepEqual(result.body.people.map(person => person.id), [recipient.id]);
            const raw = `<@${recipient.id}> <!@${recipient.id}> <@${unrelated.id}>`;
            const sent = await post(endpoint, owner, { body: raw });
            const message = sent.body.message;
            assert.equal(message.body, raw);
            assert.deepEqual(message.mentions, result.body.people);
            if (id === groupId) {
                const live = await otherWindow.waitFor(e => e.type === "message" && e.message.id === message.id);
                assert.deepEqual(live.message.mentions, result.body.people);
            }
            const edited = await patch(endpoint + "/" + message.id, owner, { body: `<!@${recipient.id}>` });
            assert.deepEqual(edited.body.message.mentions, result.body.people);
            const history = await request(endpoint + "?limit=1", { cookie: member });
            assert.deepEqual(history.body.messages[0].mentions, result.body.people);
            const cleared = await patch(endpoint + "/" + message.id, owner, { body: "No more tags" });
            assert.deepEqual(cleared.body.message.mentions, []);
        }
        const highlight = { pattern: "solid", base: "#DDCCFF", accent: "#DDCCFF" };
        const change = (value) => request("me/profile-surfaces", { cookie: member, method: "PUT",
            data: { profile_surfaces: { mention_highlight: value } } });
        assert.equal((await change(highlight)).status, 200);
        assert.deepEqual((await profile(member)).profile_surfaces.mention_highlight, highlight);
        const roster = (await request(`groups/${groupResult.body.group.id}/members`, { cookie: owner })).body.members;
        assert.equal(roster.find(person => person.id === recipient.id).profile_surfaces.mention_highlight, undefined);
        assert.equal((await change(null)).status, 200);
        assert.equal((await profile(member)).profile_surfaces.mention_highlight, undefined);
    });

    await t.test("role changes enforce individual chat permissions and revoke live reads in both kinds of space", async (t) => {
        const ownerId = (await request("me", { cookie: owner })).body.user.id;
        const memberId = (await request("me", { cookie: member })).body.user.id;
        const viewer = await socketFor(t, url, member);
        const unrelated = await socketFor(t, url, outsider);
        const ping = `<@${ownerId}>`;
        const silent = `<!@${ownerId}>`;
        const code = { text: "print(1)", width: 50, position: "left" };

        for (const scope of ["groups", "servers"]) {
            const created = await post(scope, owner, { name: "Permission checks" });
            const space = created.body.group || created.body.server;
            const channelId = space.channel_id || space.channel.channel_id;
            const messages = `channels/${channelId}/messages`;
            const roles = `${scope}/${space.id}/roles`;
            const join = () => post(scope + "/join", member, { invite_code: space.invite_code });
            assert.equal((await join()).status, 200);
            const everyone = (await request(roles, { cookie: owner })).body.roles[0];
            const isChange = (event) => event.type === "roles_changed" && event.scope === scope && event.id === space.id;
            const publicRole = async () => {
                const roster = await request(`${scope}/${space.id}/members`, { cookie: member });
                const entry = roster.body.members.find((row) => row.id === memberId);
                assert.equal(entry.role_ids, undefined);
                assert.equal(entry.permissions, undefined);
                return entry.display_role;
            };
            assert.equal(await publicRole(), null);
            const changeDefault = async (permissions) => {
                const before = viewer.events.length;
                const result = await patch(roles + "/" + everyone.id, owner, { permissions });
                assert.equal(result.status, 200);
                const live = await viewer.waitFor((event, i) => i >= before && isChange(event));
                for (const [key, value] of Object.entries(permissions)) assert.equal(live.permissions[key], value === 1);
            };
            const subscribe = async (allowed) => {
                const before = viewer.events.length;
                viewer.subscribe(channelId);
                await viewer.waitFor((event, i) => i >= before && (allowed
                    ? event.type === "subscribed" && event.channelId === channelId
                    : event.type === "error" && event.message === "Forbidden"));
            };
            await subscribe(true);
            await changeDefault({ reply: -1, attach_code: -1, edit_own: -1, delete_own: -1, ping: -1, invite: -1 });
            if (scope === "groups") {
                const listed = async (cookie) => (await request(scope, { cookie })).body.groups.find((item) => item.id === space.id);
                assert.equal((await listed(member)).invite_code, null);
                assert.equal((await join()).body.group.invite_code, null);
                assert.equal((await listed(owner)).invite_code, space.invite_code);
            }
            const original = (await post(messages, owner, { body: ping, code_block: code })).body.message;
            await viewer.waitFor((event) => event.type === "message" && event.message.id === original.id);
            const mine = (await post(messages, member, { body: silent })).body.message;
            const path = messages + "/" + mine.id;
            assert.equal((await post(messages, member, { body: "Reply", reply_to_id: original.id })).status, 403);
            assert.equal((await post(messages, member, { body: "Code", code_block: code })).status, 403);
            assert.equal((await post(messages, member, { body: "**" + ping + "**" })).status, 403);
            assert.equal((await post(messages, member, { body: "`" + ping + "`" })).status, 200);
            assert.equal((await patch(path, member, { body: "Changed" })).status, 403);
            assert.equal((await remove(path, member)).status, 403);
            await changeDefault({ edit_own: 1 });
            assert.equal((await patch(path, member, { body: ping })).status, 403);
            assert.equal((await patch(path, member, { body: "Silent " + silent })).status, 200);
            await changeDefault({ send_messages: -1 });
            assert.equal((await post(messages, member, { body: "Blocked" })).status, 403);
            assert.equal((await request(messages, { cookie: member })).status, 200);

            await changeDefault({ read_messages: -1, send_messages: 1 });
            assert.equal((await request(messages, { cookie: member })).status, 403);
            assert.equal((await request(`channels/${channelId}/mentions`, { cookie: member })).status, 403);
            assert.equal((await post(messages, member, { body: "Blind send" })).status, 403);
            assert.equal((await patch(path, member, { body: "Blind edit" })).status, 403);
            const hidden = (await post(messages, owner, { body: "Only readers see this" })).body.message;
            assert.equal((await patch(messages + "/" + hidden.id, owner, { body: "Changed while revoked" })).status, 200);
            assert.equal((await remove(messages + "/" + hidden.id, owner)).status, 200);
            // The failed subscription is a barrier after all three broadcasts.
            await subscribe(false);
            assert.ok(!viewer.events.some((event) => event.message?.id === hidden.id || event.messageId === hidden.id));
            const dm = "channels/" + dmId + "/messages";
            const privateMessage = await post(dm, member, { body: ping, code_block: code });
            assert.equal(privateMessage.status, 200);
            assert.equal((await remove(dm + "/" + privateMessage.body.message.id, member)).status, 200);

            const appearance = { icon: "bolt", color: "#90145E", endColor: "#128471", angle: 195 };
            const permissions = { read_messages: 1, attach_code: 1, reply: 1, delete_own: 1, ping: 1, invite: -1 };
            const styled = await patch(roles, owner, { roles: [
                { id: everyone.id, appearance: { icon: "heart" } },
                { name: "Contributor", priority: 14, appearance,
                    permissions: { ...permissions, edit_own: 0 } },
                { name: "No style", priority: 255 }
            ] });
            assert.equal(styled.status, 200);
            const [base, role, higher] = styled.body.roles;
            const fallback = {
                name: "Everyone", priority: 0, appearance: base.appearance, permissions: base.permissions
            };
            assert.deepEqual(await publicRole(), fallback);
            assert.equal((await request(`${roles}/${higher.id}/members/${memberId}`, {
                method: "PUT", cookie: owner, data: { assigned: true }
            })).status, 200);
            const before = viewer.events.length;
            const grant = await request(`${roles}/${role.id}/members/${memberId}`, {
                method: "PUT", cookie: owner, data: { assigned: true }
            });
            assert.equal(grant.status, 200);
            await viewer.waitFor((event, i) => i >= before && isChange(event) && event.permissions.read_messages);
            const badge = { name: "Contributor", priority: 14, appearance, permissions };
            const event = await senderWindow.waitFor((event) => isChange(event) && event.memberId === memberId);
            assert.equal(event.refreshMembers, true);
            assert.deepEqual(event.display_role, badge);
            assert.deepEqual(await publicRole(), badge);
            const prior = viewer.events.length;
            assert.equal((await patch(roles + "/" + role.id, owner, { name: "Editor" })).status, 200);
            await viewer.waitFor((event, i) => i >= prior && isChange(event) && event.refreshMembers);
            assert.deepEqual(await publicRole(), { ...badge, name: "Editor" });
            const beforePermissionEdit = viewer.events.length;
            assert.equal((await patch(roles + "/" + role.id, owner, { permissions: { invite: 0 } })).status, 200);
            await viewer.waitFor((event, i) => i >= beforePermissionEdit && isChange(event) && event.refreshMembers);
            const { invite, ...remainingPermissions } = permissions;
            assert.deepEqual(await publicRole(), { ...badge, name: "Editor", permissions: remainingPermissions });
            await subscribe(true);
            const restored = await post(messages, member, { body: ping, code_block: code, reply_to_id: original.id });
            assert.equal(restored.status, 200);
            await viewer.waitFor((event) => event.type === "message" && event.message.id === restored.body.message.id);
            assert.equal((await remove(path, owner)).status, 404);
            assert.equal((await remove(path, member)).status, 200);
            const beforeDelete = viewer.events.length;
            assert.equal((await remove(roles + "/" + role.id, owner)).status, 200);
            await viewer.waitFor((event, i) => i >= beforeDelete && isChange(event) && !event.permissions.read_messages);
            assert.equal((await request(messages, { cookie: member })).status, 403);
            assert.deepEqual(await publicRole(), fallback);
            assert.ok(!unrelated.events.some(isChange));
        }
    });

    await t.test("up to four replies persist in selection order and survive deletion of an original", async () => {
        const dmMessages = `channels/${dmId}/messages`;
        const foreign = (await post(dmMessages, owner, { body: "Private DM target" })).body.message.id;
        for (const endpoint of [dmMessages, groupMessages]) {
            const originals = [];
            for (const body of ["First target", "Second target", "Third target", "Fourth target"]) {
                const response = await post(endpoint, owner, { body });
                assert.equal(response.status, 200);
                originals.push(response.body.message);
            }
            const selected = [originals[2], originals[0], originals[3], originals[1]];
            const ids = selected.map(({ id }) => id);
            const quotes = selected.map(({ body }) => ({ body, author: "message-owner" }));

            const multiple = await post(endpoint, member, { body: "Four replies", reply_to_ids: ids });
            assert.equal(multiple.status, 200);
            const { message } = multiple.body;
            assert.deepEqual(message.reply_to_ids, ids);
            assert.deepEqual(message.replies, quotes);
            assert.equal(message.reply_to_id, ids[0], "legacy clients receive the first target");
            assert.deepEqual(message.reply_to, quotes[0]);

            if (endpoint === groupMessages) {
                const live = await otherWindow.waitFor((event) => event.type === "message" && event.message.id === message.id);
                assert.deepEqual(live.message.reply_to_ids, ids);
                assert.deepEqual(live.message.replies, quotes);
                assert.equal((await post(endpoint, member, { body: "Across channels", reply_to_ids: [ids[0], foreign] })).status, 404);
            }
            assert.equal((await post(endpoint, owner, { body: "Too many targets", reply_to_ids: [...ids, Number.MAX_SAFE_INTEGER] })).status, 400);
            assert.equal((await post(endpoint, owner, { body: "Duplicate target", reply_to_ids: [ids[0], ids[0]] })).status, 400);

            assert.equal((await remove(`${endpoint}/${ids[1]}`, owner)).status, 200);
            const history = await request(`${endpoint}?limit=1`, { cookie: owner });
            const recorded = history.body.messages[0];
            assert.equal(recorded.id, message.id, "rejected requests did not create partial messages");
            assert.deepEqual(recorded.reply_to_ids, ids);
            assert.deepEqual(recorded.replies, [quotes[0], null, quotes[2], quotes[3]]);
        }

        const note1 = (await post("notes", owner, { text: "First note target" })).body.note;
        const note2 = (await post("notes", owner, { text: "Second note target" })).body.note;
        const foreignNote = (await post("notes", member, { text: "Other account's note" })).body.note;
        const ids = [note2.id, note1.id];
        const note = await post("notes", owner, { text: "Two note replies", reply_to_ids: ids });
        assert.equal(note.status, 200);
        assert.deepEqual(note.body.note.reply_to_ids, ids);
        assert.deepEqual(note.body.note.replies.map(({ body }) => body), [note2.text, note1.text]);
        assert.equal((await post("notes", owner, { text: "Wrong account", reply_to_ids: [note1.id, foreignNote.id] })).status, 404);
        assert.equal((await remove(`notes/${note2.id}`, owner)).status, 200);
        const notes = (await request("notes", { cookie: owner })).body.notes;
        assert.equal(notes.at(-1).id, note.body.note.id);
        assert.deepEqual(notes.at(-1).reply_to_ids, ids);
        assert.deepEqual(notes.at(-1).replies, [null, { body: note1.text, author: "" }]);
    });
});

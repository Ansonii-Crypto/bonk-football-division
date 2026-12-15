const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const sqlite = require("sqlite3");
const WebSocket = require("ws");

async function startFixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omexi-moderation-"));
    const reservation = net.createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const { port } = reservation.address();
    await new Promise(resolve => reservation.close(resolve));
    const server = spawn(process.execPath, [path.resolve(__dirname, "../src/index.js")], {
        cwd: directory, windowsHide: true,
        env: { ...process.env, OMEXI_DATA_DIR: directory, NODE_ENV: "test", PORT: String(port),
            SESSION_SECRET: randomBytes(32).toString("hex"), TRUST_PROXY_HOPS: "0" }
    });
    t.after(async () => {
        if (server.exitCode === null && server.signalCode === null) {
            const exited = once(server, "exit");
            server.kill();
            await exited;
        }
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    let output = "";
    server.stdout.on("data", data => { output += data; });
    server.stderr.on("data", data => { output += data; });
    for (let i = 0; i < 150 && server.exitCode === null; i++) {
        if (output.includes("Omexi server running")) return { url: "http://127.0.0.1:" + port, directory };
        await delay(50);
    }
    assert.fail("Could not start moderation fixture. " + output);
}

// Exercise normal expiry without making the suite wait for the one-minute minimum.
async function expireTimeout(directory, serverId, userId) {
    const db = new sqlite.Database(path.join(directory, "omexi.db"), sqlite.OPEN_READWRITE);
    try {
        await new Promise((resolve, reject) => {
            db.run("UPDATE server_timeouts SET until = ? WHERE server_id = ? AND user_id = ?",
                [Date.now() - 1000, serverId, userId], function (error) {
                    if (error) reject(error);
                    else if (this.changes !== 1) reject(new Error("Expected one active timeout"));
                    else resolve();
                });
        });
    } finally {
        await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
    }
}

test("server moderation is local to each server and governed by its owner", { timeout: 30000 }, async t => {
    const { url, directory } = await startFixture(t);
    async function api(user, route, method = "GET", data, expected = 200) {
        const response = await fetch(url + "/api/" + route, {
            method, headers: { "Content-Type": "application/json", ...(user && { Cookie: user.cookie }) },
            body: JSON.stringify(data), signal: AbortSignal.timeout(5000)
        });
        const body = await response.json();
        assert.equal(response.status, expected, `${method} ${route} as ${user?.username || "guest"}: ${JSON.stringify(body)}`);
        if (route === "register") {
            const cookie = response.headers.get("set-cookie")?.split(";")[0];
            assert.ok(cookie);
            return { ...body.user, cookie };
        }
        return body;
    }
    const register = username => api(null, "register", "POST", {
        username, email: username + "@example.test", password: "fixture-password"
    });
    const owner = await register("Owner");
    const moderator = await register("Moderator");
    const peer = await register("Peer");
    const senior = await register("Senior");
    const member = await register("Member");
    const outsider = await register("Outsider");
    const { server } = await api(owner, "servers", "POST", { name: "First community" }, 201);
    const { server: other } = await api(outsider, "servers", "POST", { name: "Another community" }, 201);
    const root = "servers/" + server.id;
    const mod = root + "/moderation";
    const elsewhere = "servers/" + other.id + "/moderation";
    const join = (user, code = server.invite_code, status) => api(user, "servers/join", "POST", { invite_code: code }, status);
    for (const user of [moderator, peer, senior, member]) await join(user);
    for (const user of [member, moderator]) await join(user, other.invite_code);
    const second = (await api(owner, root + "/channels", "POST", { name: "second" }, 201)).channel;
    const messages = channel => "channels/" + channel.channel_id + "/messages";
    const chat = messages(server.channel);
    const act = (user, action, target, details, status) =>
        api(user, mod + "/actions", "POST", { action, user_id: target.id, ...details }, status);
    const roles = root + "/roles";
    const everyone = (await api(owner, roles)).roles[0];
    const assign = (role, user, assigned = true) =>
        api(owner, roles + "/" + role.id + "/members/" + user.id, "PUT", { assigned });
    const permissions = { warn_members: 1, timeout_members: 1, kick_members: 1, ban_members: 1, view_mod_log: 1 };
    const { roles: [staff, high, helper] } = await api(owner, roles, "PATCH", { roles: [
        { name: "Staff", priority: 20, permissions },
        { name: "Senior", priority: 255 },
        { name: "Helpers", priority: 3, permissions: { warn_members: 1 } }
    ] });
    await assign(staff, moderator);
    await assign(staff, peer);
    await assign(high, senior);
    await assign(helper, senior);

    await t.test("rules are set by the owner and readable only in that server", async () => {
        await api(null, mod, "GET", undefined, 401);
        await api(outsider, mod, "GET", undefined, 404);
        await api(outsider, mod + "/log", "GET", undefined, 404);
        await api(moderator, mod, "PATCH", { rules: "Override" }, 403);
        await api(owner, mod, "PATCH", { rules: "x".repeat(4001) }, 400);
        const fenced = text => "**Examples**\n```html\n" + text + "\n```";
        await api(owner, mod, "PATCH", { rules: fenced("x".repeat(8001)) }, 400);
        const sample = fenced("<p>".padEnd(8000, "x"));
        await api(owner, mod, "PATCH", { rules: sample });
        assert.equal((await api(member, mod)).rules, sample);
        await api(owner, mod, "PATCH", { rules: "x".repeat(4001) + "\n" + sample }, 400);
        assert.equal((await api(member, mod)).rules, sample);
        const rules = "1. Keep spoilers in their own channel.\n2. Be kind.";
        assert.equal((await api(owner, mod, "PATCH", { rules })).rules, rules);
        const view = await api(member, mod);
        assert.equal(view.rules, rules);
        assert.equal(view.priority, 0);
        for (const key of Object.keys(permissions)) {
            assert.equal(view.permissions[key], false, key);
            assert.notEqual(everyone.permissions[key], 1, key);
        }
        assert.equal((await api(member, elsewhere)).rules, "");
        await api(moderator, elsewhere + "/actions", "POST",
            { action: "kick", user_id: member.id }, 403);
        await api(moderator, elsewhere + "/log", "GET", undefined, 403);
        assert.equal((await api(owner, mod)).priority, 256);
        assert.equal((await api(moderator, mod)).priority, 20);
        const rows = (await api(owner, root + "/members")).members;
        assert.equal(rows.find(person => person.id === owner.id).is_owner, true);
        assert.equal(rows.find(person => person.id === senior.id).priority, 255);
        assert.equal(rows.find(person => person.id === member.id).priority, 0);
    });

    await t.test("only owners can publish, replace and clear a layout, including through legacy clients", async () => {
        const page = root + "/rules";
        const heading = { type: "text", text: "**Getting started**", width: 3, align: "center" };
        const example = { type: "code", text: "  <p>Hi!</p>\n", width: 9, language: "html" };
        const note = { type: "text", text: "Be kind.", width: 12, align: "right" };
        const blocks = [heading, example, note];
        const rules = heading.text + "\n```html\n" + example.text + "\n```\n" + note.text;
        await api(null, mod, "PATCH", { blocks }, 401);
        await api(outsider, mod, "PATCH", { blocks }, 404);
        await api(moderator, mod, "PATCH", { blocks }, 403);
        await api(member, mod, "PATCH", { blocks }, 403);
        const saved = await api(owner, mod, "PATCH", { blocks: [...blocks, { ...heading, text: " " }] });
        assert.deepEqual(saved, { rules, blocks });
        assert.deepEqual(await api(member, page), { rules, blocks, background: null });
        assert.deepEqual((await api(owner, mod)).blocks, blocks);
        assert.deepEqual((await api(member, mod)).blocks, blocks);
        assert.equal((await api(member, elsewhere)).blocks, undefined);
        await api(outsider, page, "GET", undefined, 404);

        const before = (await api(owner, mod + "/log")).entries;
        for (const invalid of [null, {}, [null], [heading, {}], [{ ...heading, width: 2 }], [{ ...heading, width: 13 }],
            [{ ...heading, width: 4.5 }], [{ ...heading, width: "6" }], [{ ...heading, align: "justify" }],
            [{ ...heading, id: "draft" }], [{ ...heading, type: "embed" }], [{ ...heading, text: "bad\0text" }],
            [{ ...heading, text: 42 }], [{ ...example, language: "constructor" }], [{ ...example, language: "js" }],
            [{ ...example, text: "x".repeat(8001) }], [{ ...heading, text: "x".repeat(4001) }]]) {
            await api(owner, mod, "PATCH", { blocks: invalid }, 400);
        }
        await api(owner, mod, "PATCH", { rules: "conflict", blocks }, 400);
        assert.deepEqual(await api(member, page), { rules, blocks, background: null });
        assert.deepEqual((await api(owner, mod + "/log")).entries, before);

        const placed = [{ ...heading, x: 9, y: 0 }, { ...example, x: 0, y: 12 }, { ...note, x: 0, y: 28 }];
        assert.deepEqual(await api(owner, mod, "PATCH", { blocks: placed }), { rules, blocks: placed });
        assert.deepEqual((await api(owner, mod)).blocks, placed);
        assert.deepEqual(await api(member, page), { rules, blocks: placed, background: null });
        await api(owner, mod, "PATCH", { blocks: [{ ...example, x: 4, y: 0 }] }, 400);
        await api(owner, mod, "PATCH", { blocks: [{ ...heading, x: 0 }] }, 400);
        await api(owner, mod, "PATCH", { blocks: [{ ...heading, x: 0, y: 65536 }] }, 400);
        assert.deepEqual((await api(member, page)).blocks, placed);

        const canvas = [
            { ...heading, grid: 48, width: 42, height: 8, x: 6, y: 3 },
            { ...example, grid: 48, width: 23, x: 25, y: 12 },
            { ...note, grid: 48, width: 48, height: 4 }
        ];
        await api(member, mod, "PATCH", { blocks: canvas }, 403);
        assert.deepEqual(await api(owner, mod, "PATCH", { blocks: canvas }), { rules, blocks: canvas });
        assert.deepEqual((await api(owner, mod)).blocks, canvas);
        assert.deepEqual(await api(member, page), { rules, blocks: canvas, background: null });
        for (const change of [{ width: 43 }, { x: 7 }, { height: 0 }, { height: 7.5 }, { grid: 49 }]) {
            await api(owner, mod, "PATCH", { blocks: [{ ...canvas[0], ...change }] }, 400);
        }
        assert.deepEqual((await api(member, page)).blocks, canvas);

        assert.deepEqual(await api(owner, mod, "PATCH", { blocks: [] }), { rules: "", blocks: [] });
        assert.deepEqual(await api(member, page), { rules: "", blocks: [], background: null });
        assert.deepEqual((await api(member, mod)).blocks, []);
        await api(owner, mod, "PATCH", { blocks });
        const legacy = { rules: "Text only" };
        assert.deepEqual(await api(owner, mod, "PATCH", legacy), legacy);
        assert.deepEqual(await api(member, page), { ...legacy, background: null });
        assert.equal((await api(member, mod)).blocks, undefined);
    });

    await t.test("delegates need both a grant and higher priority, and the owner is protected", async () => {
        const before = (await api(owner, mod + "/log")).entries;
        for (const target of [owner, moderator, peer, senior]) {
            await act(moderator, "warn", target, { reason: "Invalid warning" }, 403);
        }
        await act(owner, "ban", owner, {}, 403);
        await act(owner, "kick", outsider, {}, 404);
        await act(senior, "ban", moderator, {}, 403);
        await act(senior, "kick", member, {}, 403);
        await act(senior, "timeout", member, { duration_minutes: 1 }, 403);
        await api(senior, mod + "/bans", "GET", undefined, 403);
        await api(senior, mod + "/log", "GET", undefined, 403);
        await assign(staff, moderator, false);
        await act(moderator, "warn", member, { reason: "Revoked" }, 403);
        await assign(staff, moderator);
        assert.deepEqual((await api(owner, mod + "/log")).entries, before);
    });

    await t.test("granting a permission to Everyone does not allow equal-ranked members to moderate one another", async () => {
        await assign(staff, peer, false);
        const defaults = roles + "/" + everyone.id;
        await api(owner, defaults, "PATCH", { permissions: { warn_members: 1 } });
        assert.equal((await api(member, mod)).permissions.warn_members, true);
        await act(member, "warn", peer, { reason: "Equal priority" }, 403);
        await api(owner, defaults, "PATCH", { permissions: { warn_members: -1 } });
        await assign(staff, peer);
    });

    await t.test("invalid actions, durations and reasons cannot alter a member or create log entries", async () => {
        const before = (await api(owner, mod + "/log")).entries;
        for (const duration_minutes of [0, 1.1, -1, 40321, "5", null, undefined]) {
            await act(owner, "timeout", member, { duration_minutes }, 400);
        }
        await act(owner, "unknown", member, {}, 400);
        await act(owner, "warn", member, { reason: "   " }, 400);
        await act(owner, "ban", member, { reason: "x".repeat(501) }, 400);
        assert.equal((await api(member, mod)).timeout_until, null);
        assert.deepEqual((await api(owner, mod + "/log")).entries, before);
    });

    await t.test("private warnings can only be acknowledged by their recipient in the issuing server", async () => {
        const reason = "Private warning about #second";
        await act(moderator, "warn", member, { reason });
        const [warning] = (await api(member, mod)).warnings;
        assert.equal(warning.reason, reason);
        assert.ok(warning.created_at > 0);
        assert.deepEqual((await api(member, elsewhere)).warnings, []);
        assert.deepEqual((await api(peer, mod)).warnings, []);
        assert.ok(!JSON.stringify(await api(senior, root + "/members")).includes(reason));
        await api(peer, mod + "/ack", "POST", { id: warning.id }, 404);
        await api(member, elsewhere + "/ack", "POST", { id: warning.id }, 404);
        assert.equal((await api(member, mod)).warnings.length, 1);
        await api(member, mod + "/ack", "POST", { id: warning.id });
        assert.deepEqual((await api(member, mod)).warnings, []);
        const [entry] = (await api(moderator, mod + "/log")).entries;
        assert.equal(entry.action, "warn");
        assert.equal(entry.user_id, member.id);
        assert.equal(entry.reason, reason);
        assert.ok(entry.actor_name.includes(moderator.username));
        assert.equal((await api(outsider, elsewhere + "/log")).entries.length, 0);
    });

    await t.test("timeouts follow the account across channels and rejoining, never into DMs or other servers", async () => {
        const { message } = await api(member, chat, "POST", { body: "Before timeout" });
        const original = chat + "/" + message.id;
        const reason = "Please pause";
        const start = Date.now();
        await act(owner, "timeout", member, { duration_minutes: 10, reason });
        const state = await api(member, mod);
        assert.ok(state.timeout_until >= start + 600000 && state.timeout_until <= Date.now() + 600000);
        assert.equal(state.timeout_reason, reason);
        assert.equal((await api(member, elsewhere)).timeout_until, null);
        const find = async (viewer, q) => (await api(viewer, root + "/members?q=" + encodeURIComponent(q))).members;
        const [entry] = await find(owner, member.username.toUpperCase());
        assert.equal(entry.timeout_until, state.timeout_until);
        assert.equal(entry.can_clear_timeout, true);
        assert.equal((await find(moderator, member.id))[0].can_clear_timeout, false);
        assert.equal((await find(senior, member.id))[0].timeout_until, null);
        assert.deepEqual(await find(owner, outsider.id), []);
        const history = await api(member, chat);
        assert.equal(history.messages.at(-1).body, message.body);
        assert.equal(history.permissions.timeout_until, state.timeout_until);
        assert.equal(history.permissions.send_messages, false);
        assert.equal(history.permissions.edit_own, false);
        await api(member, chat, "POST", { body: "Blocked" }, 403);
        await api(member, messages(second), "POST", { body: "Blocked too" }, 403);
        await api(member, original, "PATCH", { body: "Edit while paused" }, 403);
        await api(member, original, "DELETE");
        await api(member, messages(other.channel), "POST", { body: "Outside the server" });
        const dm = await api(member, "channels/dm", "POST", { user_id: owner.id, channel_id: server.channel.channel_id });
        await api(member, "channels/" + dm.channel.id + "/messages", "POST", { body: "Private chat" });
        await act(moderator, "clear_timeout", member, {}, 403);
        await act(moderator, "timeout", member, { duration_minutes: 1 }, 403);
        await api(member, root + "/membership", "DELETE");
        await join(member);
        assert.equal((await api(member, mod)).timeout_until, state.timeout_until);
        await api(member, chat, "POST", { body: "Still blocked" }, 403);
        await act(owner, "clear_timeout", member);
        assert.equal((await api(member, mod)).timeout_until, null);
        await api(member, chat, "POST", { body: "Allowed again" });
    });

    await t.test("expired timeouts release posting and editing without a manual override", async () => {
        const { message } = await api(member, chat, "POST", { body: "Edit later" });
        await act(moderator, "timeout", member, { duration_minutes: 1 });
        await act(peer, "clear_timeout", member, {}, 403);
        await api(member, chat, "POST", { body: "Not yet" }, 403);
        await expireTimeout(directory, server.id, member.id);
        await api(member, chat, "POST", { body: "Expired" });
        await api(member, chat + "/" + message.id, "PATCH", { body: "Edited" });
        assert.equal((await api(member, mod)).timeout_until, null);
        await act(moderator, "clear_timeout", member, {}, 404);
    });

    await t.test("a kick revokes a live subscription and clears assigned roles but permits rejoining", async t => {
        await assign(helper, member);
        const ws = new WebSocket(url.replace(/^http/, "ws") + "/ws", { headers: { Cookie: member.cookie } });
        t.after(() => ws.terminate());
        const events = [];
        ws.on("message", data => events.push(JSON.parse(data)));
        await once(ws, "open", { signal: AbortSignal.timeout(5000) });
        const subscribe = () => ws.send(JSON.stringify({ type: "subscribe", channelId: server.channel.channel_id }));
        async function waitForEvent(predicate) {
            for (let i = 0; i < 100 && !events.some(predicate); i++) await delay(25);
            assert.ok(events.some(predicate), JSON.stringify(events));
        }
        subscribe();
        await waitForEvent(e => e.type === "subscribed" && e.channelId === server.channel.channel_id);
        await act(moderator, "kick", member);
        await waitForEvent(e => e.type === "server_membership_changed" && e.serverId === server.id);
        await api(member, chat, "GET", undefined, 403);
        await api(member, mod, "GET", undefined, 404);
        const { message } = await api(owner, chat, "POST", { body: "Only current members" });
        subscribe();
        await waitForEvent(e => e.type === "error" && e.message === "Forbidden");
        assert.ok(!events.some(e => e.type === "message" && e.message.id === message.id));
        await join(member);
        assert.equal((await api(member, mod)).priority, 0);
    });

    await t.test("bans cover all channel invites in one server until an authorised moderator lifts them", async () => {
        const invite = await api(owner, root + "/channels/" + second.id + "/invites", "POST");
        const reason = "A server-specific ban";
        await act(owner, "ban", member, { reason });
        await join(member, server.invite_code, 403);
        await join(member, invite.invite_code, 403);
        await api(member, chat, "POST", { body: "After ban" }, 403);
        await api(member, messages(other.channel), "POST", { body: "Unaffected" });
        await api(member, mod + "/bans", "GET", undefined, 404);
        assert.equal((await api(outsider, elsewhere + "/bans")).entries.length, 0);
        const [ban] = (await api(moderator, mod + "/bans")).entries;
        assert.equal(ban.user_id, member.id);
        assert.equal(ban.can_unban, false);
        await act(moderator, "unban", member, {}, 403);
        await act(owner, "unban", member);
        await api(member, chat, "GET", undefined, 403);
        await join(member, invite.invite_code);
        await act(moderator, "ban", member);
        await act(peer, "unban", member, {}, 403);
        await act(moderator, "unban", member);
        await join(member);
        assert.equal((await api(owner, mod + "/bans")).entries.length, 0);
        const { entries } = await api(moderator, mod + "/log");
        const logged = entries.find(e => e.action === "ban" && e.reason === reason);
        assert.equal(logged.user_id, member.id);
        const older = await api(owner, mod + "/log?before=" + logged.id);
        assert.ok(older.entries.length && older.entries.every(e => e.id < logged.id));
        assert.equal((await api(outsider, elsewhere + "/log")).entries.length, 0);
    });
});
